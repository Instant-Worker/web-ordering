package id.servana.counter.printing.escpos

import id.servana.counter.printing.ErrorCodes
import id.servana.counter.printing.PRINT_TIMEOUT_MS
import id.servana.counter.printing.PrintOutcome
import id.servana.counter.printing.PrinterException
import id.servana.counter.printing.PrinterStatus
import java.io.IOException

/**
 * The print sequence for a raw ESC/POS printer, independent of how bytes travel (TCP, Bluetooth, USB),
 * so it can be tested with a fake transport. Follows docs/COUNTER_PRINTING.md:
 * status first, all copies as one job, then wait for the GS ( H answer.
 */
class EscPosJob(
    private val transport: Transport,
    private val clock: () -> Long = System::currentTimeMillis,
    private val jobId: () -> ByteArray = { EscPosProtocol.newJobId() },
) {
    /**
     * DLE EOT 1..4. Null when the printer does not talk back at all (write-only Bluetooth or USB
     * printers); then nothing is known about its state.
     */
    fun readStatus(firstReplyTimeoutMs: Int = 1_500, replyTimeoutMs: Int = 1_000): PrinterStatus? {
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
     * Sends [payload] [copies] times as one job and waits for the printer to confirm it.
     *
     * @param confirmWaitMs how long to wait for the GS ( H answer after the last byte went out.
     * @param silentWaitMs the shorter wait for a printer that did not answer the status query either:
     *   it cannot talk back, so no confirmation is coming and the outcome will be uncertain.
     * @param checkStatus false for the drawer, which should open even when the paper is out.
     */
    fun print(payload: ByteArray, copies: Int, confirmWaitMs: Long, silentWaitMs: Long = 5_000, checkStatus: Boolean = true): Result {
        val started = clock()
        val status = if (!checkStatus) PrinterStatus(true, emptyList()) else try {
            readStatus()
        } catch (e: IOException) {
            return Result(PrintOutcome.Failed(ErrorCodes.PRINTER_OFFLINE, "Printer memutus sambungan: ${e.message}"), talksBack = false)
        }
        status?.blocking?.let { return Result(PrintOutcome.Failed(it, "Printer belum siap."), talksBack = true) }
        val warnings = status?.warnings.orEmpty()

        val id = jobId()
        val job = java.io.ByteArrayOutputStream()
        repeat(copies.coerceIn(1, 5)) { job.write(payload) }
        job.write(EscPosProtocol.completionRequest(id))

        try {
            transport.write(job.toByteArray())
        } catch (e: IOException) {
            // Some bytes may already be on the paper.
            return Result(PrintOutcome.Uncertain(ErrorCodes.DISCONNECTED, "Sambungan terputus saat mengirim: ${e.message}"), status != null)
        }

        val matcher = StreamMatcher(EscPosProtocol.completionReply(id))
        val wait = if (status == null) minOf(confirmWaitMs, silentWaitMs) else confirmWaitMs
        val deadline = minOf(clock() + wait, started + PRINT_TIMEOUT_MS)
        try {
            while (clock() < deadline) {
                val bytes = transport.read((deadline - clock()).toInt().coerceAtLeast(1))
                if (matcher.feed(bytes)) return Result(PrintOutcome.Printed(warnings), talksBack = true, confirmed = true)
            }
        } catch (e: IOException) {
            return Result(PrintOutcome.Uncertain(ErrorCodes.DISCONNECTED, "Sambungan terputus sebelum printer menjawab: ${e.message}"), status != null)
        }
        return Result(
            PrintOutcome.Uncertain(ErrorCodes.TIMEOUT, "Printer tidak mengonfirmasi cetakan. Periksa apakah kertasnya keluar."),
            talksBack = status != null,
        )
    }

    data class Result(val outcome: PrintOutcome, val talksBack: Boolean, val confirmed: Boolean = false)
}

/** Runs [block] against an opened transport and always closes it. Open failures become [PrintOutcome.Failed]. */
inline fun <T> withTransport(transport: Transport, onOpenFailure: (PrinterException) -> T, block: (Transport) -> T): T {
    try {
        transport.open()
    } catch (e: PrinterException) {
        return onOpenFailure(e)
    } catch (e: Exception) {
        return onOpenFailure(PrinterException(ErrorCodes.PRINTER_OFFLINE, e.message ?: "Tidak bisa tersambung.", e))
    }
    try {
        return block(transport)
    } finally {
        transport.close()
    }
}
