package id.servana.counter.printing.escpos

import id.servana.counter.printing.ErrorCodes
import id.servana.counter.printing.PRINT_TIMEOUT_MS
import id.servana.counter.printing.SendResult
import id.servana.counter.printing.PrinterStatus
import java.io.IOException

/**
 * The ESC/POS protocol over an open transport (TCP, Bluetooth, USB alike), so it can be tested with a
 * fake transport: DLE EOT for status, the job followed by GS ( H, then wait for the answer.
 */
class EscPosJob(
    private val transport: Transport,
    private val clock: () -> Long = System::currentTimeMillis,
    private val jobId: () -> ByteArray = { EscPosProtocol.newJobId() },
) {
    /**
     * DLE EOT 1..4. Null when the printer does not talk back at all (write-only Bluetooth or USB
     * printers); then nothing is known about its state. Real-time status is answered ahead of queued
     * data, within tens of milliseconds, so the short timeouts only cost time on silent printers.
     */
    fun readStatus(firstReplyTimeoutMs: Int = 800, replyTimeoutMs: Int = 500): PrinterStatus? {
        drainInput()
        val filter = StatusFilter()
        val problems = mutableListOf<String>()
        for (n in 1..4) {
            transport.write(EscPosProtocol.statusQuery(n))
            val reply = readStatusByte(if (n == 1) firstReplyTimeoutMs else replyTimeoutMs, filter)
            if (reply == null) {
                if (n == 1) return null
                continue
            }
            problems += EscPosProtocol.parseStatus(n, reply)
        }
        return PrinterStatus.of(EscPosProtocol.combine(problems))
    }

    /**
     * Throws away whatever the printer sent before the status queries: a late GS ( H answer to an earlier
     * job, whose ASCII id digits '2' (0x32) and '6' (0x36) have the shape of a status byte, or ASB blocks.
     * Only bytes that arrive after DLE EOT is sent are read as its answer.
     */
    private fun drainInput() {
        repeat(DRAIN_MAX_READS) {
            if (transport.read(DRAIN_READ_MS).isEmpty()) return
        }
    }

    private fun readStatusByte(timeoutMs: Int, filter: StatusFilter): Int? {
        val deadline = clock() + timeoutMs
        while (true) {
            val left = (deadline - clock()).toInt()
            if (left <= 0) return null
            // Skip anything that is not a status reply: ASB blocks, and a GS ( H answer arriving late.
            filter.lastStatus(transport.read(left))?.let { return it }
        }
    }

    private companion object {
        const val DRAIN_READ_MS = 30
        /** Enough for a stale answer and a few ASB blocks; a printer that never stops talking is not waited on. */
        const val DRAIN_MAX_READS = 10
    }

    /**
     * Sends [payload] [copies] times as one job, then GS ( H, and waits up to [confirmWaitMs] for the
     * printer to answer it. Any byte may already be on the paper, so every failure is unconfirmed. When
     * the wait ends without an answer but every byte was written, the result is [SendResult.Written] if
     * [writtenOnSilence], else [SendResult.Unconfirmed].
     */
    fun send(payload: ByteArray, copies: Int, confirmWaitMs: Long, writtenOnSilence: Boolean = false): Result {
        val id = jobId()
        val job = java.io.ByteArrayOutputStream()
        repeat(copies.coerceIn(1, 5)) { job.write(payload) }
        job.write(EscPosProtocol.completionRequest(id))

        try {
            transport.write(job.toByteArray())
        } catch (e: IOException) {
            return Result(SendResult.Unconfirmed(ErrorCodes.DISCONNECTED, "Sambungan terputus saat mengirim: ${e.message}"))
        }

        val matcher = StreamMatcher(EscPosProtocol.completionReply(id))
        val deadline = clock() + minOf(confirmWaitMs, PRINT_TIMEOUT_MS)
        try {
            while (clock() < deadline) {
                val bytes = transport.read((deadline - clock()).toInt().coerceAtLeast(1))
                if (matcher.feed(bytes)) return Result(SendResult.Confirmed(), confirmed = true)
            }
        } catch (e: IOException) {
            return Result(SendResult.Unconfirmed(ErrorCodes.DISCONNECTED, "Sambungan terputus sebelum printer menjawab: ${e.message}"))
        }
        if (writtenOnSilence) return Result(SendResult.Written())
        return Result(SendResult.Unconfirmed(ErrorCodes.TIMEOUT, "Printer tidak mengonfirmasi cetakan. Periksa apakah kertasnya keluar."))
    }

    data class Result(val outcome: SendResult, val confirmed: Boolean = false)
}
