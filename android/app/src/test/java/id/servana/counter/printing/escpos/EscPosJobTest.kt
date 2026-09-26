package id.servana.counter.printing.escpos

import id.servana.counter.printing.ErrorCodes
import id.servana.counter.printing.PrintOutcome
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.IOException

private val JOB_ID = "1234".toByteArray()

/** A printer on the other end of a transport, driven by a fake clock. */
private class FakePrinter(
    /** Replies to DLE EOT 1..4, or null for a printer that never talks back. */
    val status: IntArray? = intArrayOf(0x16, 0x12, 0x12, 0x12),
    val confirms: Boolean = true,
    val failWriteAfterStatus: Boolean = false,
) : Transport {
    var now = 0L
    val written = ByteArrayOutputStream()
    private val inbox = ArrayDeque<ByteArray>()

    override fun open() = Unit
    override fun close() = Unit

    override fun write(bytes: ByteArray) {
        if (bytes.size == 3 && bytes[0] == 0x10.toByte() && bytes[1] == 0x04.toByte()) {
            status?.let { inbox.addLast(byteArrayOf(it[bytes[2] - 1].toByte())) }
            return
        }
        if (failWriteAfterStatus) throw IOException("broken pipe")
        written.write(bytes)
        if (confirms) inbox.addLast(byteArrayOf(0x37, 0x22) + JOB_ID + byteArrayOf(0x00))
    }

    override fun read(timeoutMs: Int): ByteArray {
        inbox.removeFirstOrNull()?.let { return it }
        now += timeoutMs
        return ByteArray(0)
    }
}

class EscPosJobTest {
    private fun job(printer: FakePrinter) = EscPosJob(printer, clock = { printer.now }, jobId = { JOB_ID })

    @Test
    fun `confirmed job is printed and carries every copy plus the completion request`() {
        val printer = FakePrinter()
        val result = job(printer).print(byteArrayOf(1, 2, 3), copies = 2, confirmWaitMs = 60_000)
        assertEquals(PrintOutcome.Printed(emptyList()), result.outcome)
        assertArrayEquals(byteArrayOf(1, 2, 3, 1, 2, 3) + EscPosProtocol.completionRequest(JOB_ID), printer.written.toByteArray())
    }

    @Test
    fun `paper out before sending fails without sending anything`() {
        val printer = FakePrinter(status = intArrayOf(0x1e, 0x32, 0x12, 0x72))
        val result = job(printer).print(byteArrayOf(1), 1, 60_000)
        assertEquals(PrintOutcome.Failed(ErrorCodes.PAPER_OUT, "Printer belum siap."), result.outcome)
        assertEquals(0, printer.written.size())
    }

    @Test
    fun `paper near end prints with a warning`() {
        val printer = FakePrinter(status = intArrayOf(0x16, 0x12, 0x12, 0x1e))
        val result = job(printer).print(byteArrayOf(1), 1, 60_000)
        assertEquals(PrintOutcome.Printed(listOf(ErrorCodes.PAPER_NEAR_END)), result.outcome)
    }

    @Test
    fun `no confirmation is uncertain, never failed`() {
        val printer = FakePrinter(confirms = false)
        val result = job(printer).print(byteArrayOf(1), 1, 60_000)
        assertTrue(result.outcome is PrintOutcome.Uncertain)
        assertEquals(ErrorCodes.TIMEOUT, (result.outcome as PrintOutcome.Uncertain).code)
        assertTrue(result.talksBack)
    }

    @Test
    fun `a printer that cannot talk back gets the short wait`() {
        val printer = FakePrinter(status = null, confirms = false)
        val result = job(printer).print(byteArrayOf(1), 1, confirmWaitMs = 60_000, silentWaitMs = 5_000)
        assertTrue(result.outcome is PrintOutcome.Uncertain)
        assertTrue("waited ${printer.now} ms", printer.now < 10_000)
    }

    @Test
    fun `a write error after the status check is uncertain`() {
        val printer = FakePrinter(failWriteAfterStatus = true)
        val result = job(printer).print(byteArrayOf(1), 1, 60_000)
        assertEquals(ErrorCodes.DISCONNECTED, (result.outcome as PrintOutcome.Uncertain).code)
    }

    @Test
    fun `drawer skips the status check`() {
        val printer = FakePrinter(status = intArrayOf(0x1e, 0x32, 0x12, 0x72))
        val result = job(printer).print(EscPosProtocol.DRAWER_PULSE, 1, 8_000, checkStatus = false)
        assertTrue(result.outcome is PrintOutcome.Printed)
    }
}
