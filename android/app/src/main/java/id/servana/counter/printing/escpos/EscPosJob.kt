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
        val problems = mutableListOf<String>()
        for (n in 1..4) {
            transport.write(EscPosProtocol.statusQuery(n))
            val reply = readStatusByte(if (n == 1) firstReplyTimeoutMs else replyTimeoutMs)
            if (reply == null) {
                if (n == 1) return null
                continue
            }
            problems += EscPosProtocol.parseStatus(n, reply)
        }
        return PrinterStatus.of(EscPosProtocol.combine(problems))
    }

    private fun readStatusByte(timeoutMs: Int): Int? {
        val deadline = clock() + timeoutMs
        while (true) {
            val left = (deadline - clock()).toInt()
            if (left <= 0) return null
            val bytes = transport.read(left)
            // Skip anything that is not a status reply, such as automatic status (ASB) blocks.
            bytes.map { it.toInt() and 0xff }.lastOrNull(EscPosProtocol::isStatusByte)?.let { return it }
        }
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
