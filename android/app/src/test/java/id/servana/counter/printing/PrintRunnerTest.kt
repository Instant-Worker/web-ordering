package id.servana.counter.printing

import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A driver whose connection does whatever the test says, and records the steps PrintRunner took. */
private class ScriptedDriver(
    val connectError: PrinterException? = null,
    /** How many connects fail with [connectError] before one succeeds; all of them when null. */
    val failingConnects: Int? = null,
    val status: PrinterStatus = PrinterStatus(true, emptyList()),
    val send: suspend () -> SendResult = { SendResult.Confirmed() },
) : PrinterDriver {
    override val name = "escpos"
    override val connections = listOf("lan")
    val steps = mutableListOf<String>()

    override suspend fun discover(connection: String, timeoutMs: Long) = emptyList<DiscoveredPrinter>()

    override suspend fun connect(target: PrinterTarget): PrinterSession {
        steps += "connect"
        val attempts = steps.count { it == "connect" }
        if (connectError != null && (failingConnects == null || attempts <= failingConnects)) throw connectError
        return object : PrinterSession {
            override suspend fun status() = status.also { steps += "status" }
            override suspend fun send(job: PrintJob) = send().also { steps += if (job.isDrawerOnly) "drawer" else "send" }
            override suspend fun close() {
                steps += "close"
            }
        }
    }
}

class PrintRunnerTest {
    private val target = PrinterTarget("escpos", "lan", "10.0.0.9", 80)
    private val request = PrintRequest(target, PrintJob(1, byteArrayOf(1), emptyList(), false))

    @Test
    fun `every print connects, checks status, sends and closes`() = runTest {
        val driver = ScriptedDriver(status = PrinterStatus.of(listOf(ErrorCodes.PAPER_NEAR_END)))
        assertEquals(PrintOutcome.Printed(listOf(ErrorCodes.PAPER_NEAR_END)), PrintRunner(driver).print(request))
        assertEquals(listOf("connect", "status", "send", "close"), driver.steps)
    }

    @Test
    fun `a printer that is not ready fails without sending`() = runTest {
        val driver = ScriptedDriver(status = PrinterStatus.notReady(ErrorCodes.COVER_OPEN))
        assertEquals(ErrorCodes.COVER_OPEN, (PrintRunner(driver).print(request) as PrintOutcome.Failed).code)
        assertEquals(listOf("connect", "status", "close"), driver.steps)
    }

    @Test
    fun `NotSent fails and Unconfirmed is uncertain`() = runTest {
        val refused = ScriptedDriver(send = { SendResult.NotSent(ErrorCodes.BUSY, "busy") })
        assertEquals(ErrorCodes.BUSY, (PrintRunner(refused).print(request) as PrintOutcome.Failed).code)
        val unconfirmed = ScriptedDriver(send = { SendResult.Unconfirmed(ErrorCodes.PAPER_OUT, "mid-job") })
        assertEquals(ErrorCodes.PAPER_OUT, (PrintRunner(unconfirmed).print(request) as PrintOutcome.Uncertain).code)
    }

    @Test
    fun `a connection that cannot open fails`() = runTest {
        val driver = ScriptedDriver(connectError = PrinterException(ErrorCodes.BLUETOOTH_OFF, "off"))
        assertEquals(ErrorCodes.BLUETOOTH_OFF, (PrintRunner(driver).print(request) as PrintOutcome.Failed).code)
    }

    @Test
    fun `an error while sending is uncertain and still closes`() = runTest {
        val driver = ScriptedDriver(send = { throw IllegalStateException("socket gone") })
        assertTrue(PrintRunner(driver).print(request) is PrintOutcome.Uncertain)
        assertEquals("close", driver.steps.last())
    }

    @Test
    fun `a send that never confirms times out as uncertain`() = runTest {
        val driver = ScriptedDriver(send = { delay(10 * PRINT_TIMEOUT_MS); SendResult.Confirmed() })
        assertEquals(ErrorCodes.TIMEOUT, (PrintRunner(driver).print(request) as PrintOutcome.Uncertain).code)
    }

    @Test
    fun `the drawer skips the status check`() = runTest {
        val driver = ScriptedDriver(status = PrinterStatus.notReady(ErrorCodes.PAPER_OUT))
        assertTrue(PrintRunner(driver).openDrawer(target) is PrintOutcome.Printed)
        assertEquals(listOf("connect", "drawer", "close"), driver.steps)
    }

    @Test
    fun `a transient connect failure is retried, and the job is sent once`() = runTest {
        val driver = ScriptedDriver(connectError = PrinterException(ErrorCodes.PRINTER_OFFLINE, "busy radio"), failingConnects = 1)
        assertTrue(PrintRunner(driver).print(request) is PrintOutcome.Printed)
        assertEquals(listOf("connect", "connect", "status", "send", "close"), driver.steps)
    }

    @Test
    fun `connect retries stop after three attempts`() = runTest {
        val driver = ScriptedDriver(connectError = PrinterException(ErrorCodes.PRINTER_OFFLINE, "off"))
        assertTrue(PrintRunner(driver).print(request) is PrintOutcome.Failed)
        assertEquals(3, driver.steps.count { it == "connect" })
    }

    @Test
    fun `a bad address reaches the status and the print with its detail, and is not retried`() = runTest {
        val detail = "Alamat printer LAN \"10.0.0.300\" tidak valid. Contoh: 192.168.1.50 atau 192.168.1.50:9100."
        val driver = ScriptedDriver(connectError = PrinterException(ErrorCodes.INVALID_ADDRESS, detail))
        val status = PrintRunner(driver).status(target)
        assertEquals(PrinterStatus(false, listOf(ErrorCodes.INVALID_ADDRESS), detail), status)
        assertEquals(detail, status.toJson().getString("detail"))
        assertEquals(PrintOutcome.Failed(ErrorCodes.INVALID_ADDRESS, detail), PrintRunner(driver).print(request))
        assertEquals(2, driver.steps.count { it == "connect" })
    }

    @Test
    fun `a status without detail sends none, as older web apps expect`() {
        val json = PrinterStatus.notReady(ErrorCodes.COVER_OPEN).toJson()
        assertFalse(json.has("detail"))
        assertEquals(ErrorCodes.COVER_OPEN, json.getJSONArray("problems").getString(0))
    }

    @Test
    fun `a problem a retry cannot fix is not retried`() = runTest {
        val driver = ScriptedDriver(connectError = PrinterException(ErrorCodes.BLUETOOTH_OFF, "off"))
        PrintRunner(driver).print(request)
        assertEquals(1, driver.steps.count { it == "connect" })
    }

    @Test
    fun `Written is printed only when the store accepts unconfirmed jobs`() = runTest {
        val written = ScriptedDriver(send = { SendResult.Written() })
        val accepting = PrintRequest(target, PrintJob(1, byteArrayOf(1), emptyList(), false, acceptUnconfirmed = true))
        assertTrue(PrintRunner(written).print(accepting) is PrintOutcome.Printed)
        assertEquals(ErrorCodes.UNCONFIRMED, (PrintRunner(written).print(request) as PrintOutcome.Uncertain).code)
    }
}
