package id.servana.counter.printing.escpos

import id.servana.counter.printing.ErrorCodes
import id.servana.counter.printing.SendResult
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
    /** Bytes already waiting on the line when the connection opens, one read each. */
    pending: List<ByteArray> = emptyList(),
) : Transport {
    var now = 0L
    val written = ByteArrayOutputStream()
    private val inbox = ArrayDeque(pending)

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
        val result = job(printer).send(byteArrayOf(1, 2, 3), copies = 2, confirmWaitMs = 60_000)
        assertEquals(SendResult.Confirmed(), result.outcome)
        assertTrue(result.confirmed)
        assertArrayEquals(byteArrayOf(1, 2, 3, 1, 2, 3) + EscPosProtocol.completionRequest(JOB_ID), printer.written.toByteArray())
    }

    @Test
    fun `status reads paper out`() {
        val status = job(FakePrinter(status = intArrayOf(0x1e, 0x32, 0x12, 0x72))).readStatus()!!
        assertEquals(ErrorCodes.PAPER_OUT, status.blocking)
    }

    @Test
    fun `status reads paper near end as a warning`() {
        val status = job(FakePrinter(status = intArrayOf(0x16, 0x12, 0x12, 0x1e))).readStatus()!!
        assertTrue(status.ready)
        assertEquals(listOf(ErrorCodes.PAPER_NEAR_END), status.warnings)
    }

    @Test
    fun `a stale GS ( H answer on the line is not read as status`() {
        // An earlier job's answer, id "2626": its digits 0x32 and 0x36 have the shape of status bytes.
        // Read as the n=1 reply, it would push every real reply one query late (0x16 read for n=2 is cover open).
        val stale = byteArrayOf(0x37, 0x22) + "2626".toByteArray() + byteArrayOf(0x00)
        val status = job(FakePrinter(pending = listOf(stale))).readStatus()!!
        assertTrue(status.ready)
        assertEquals(emptyList<String>(), status.problems)
    }

    @Test
    fun `status filter skips a GS ( H answer split across reads but keeps real status of the same value`() {
        val filter = StatusFilter()
        assertNull(filter.lastStatus(byteArrayOf(0x37, 0x22, '2'.code.toByte())))
        assertEquals(0x12, filter.lastStatus("626".toByteArray() + byteArrayOf(0x00, 0x12)))
        // 0x32 on its own is DLE EOT 2 with the paper-out bit, not an id digit.
        assertEquals(0x32, StatusFilter().lastStatus(byteArrayOf(0x32)))
        assertEquals(0x36, StatusFilter().lastStatus(byteArrayOf(0x37, 0x36)))
    }

    @Test
    fun `a printer that never answers has no status`() {
        assertNull(job(FakePrinter(status = null)).readStatus())
    }

    @Test
    fun `no confirmation is uncertain, never failed`() {
        val printer = FakePrinter(confirms = false)
        val result = job(printer).send(byteArrayOf(1), 1, confirmWaitMs = 5_000)
        assertEquals(ErrorCodes.TIMEOUT, (result.outcome as SendResult.Unconfirmed).code)
        assertTrue("waited ${printer.now} ms", printer.now in 5_000..6_000)
    }

    @Test
    fun `a write error is uncertain`() {
        val result = job(FakePrinter(failWriteAfterStatus = true)).send(byteArrayOf(1), 1, 60_000)
        assertEquals(ErrorCodes.DISCONNECTED, (result.outcome as SendResult.Unconfirmed).code)
    }

    @Test
    fun `silence after every byte went out is Written when asked`() {
        val result = job(FakePrinter(confirms = false)).send(byteArrayOf(1), 1, confirmWaitMs = 3_000, writtenOnSilence = true)
        assertEquals(SendResult.Written(), result.outcome)
    }
}
