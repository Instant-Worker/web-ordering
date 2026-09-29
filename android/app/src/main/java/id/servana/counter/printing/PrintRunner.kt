package id.servana.counter.printing

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull

/**
 * print, status and openDrawer on top of the driver steps, the same way for every printer
 * (docs/COUNTER_PRINTING.md, "One driver interface"):
 *
 *   connect throws                         -> failed with its code
 *   status() has a blocking problem        -> failed with that problem; nothing is sent
 *   send Confirmed                         -> printed, with the warnings
 *   send NotSent                           -> failed
 *   send Written                           -> printed when the job accepts unconfirmed, else uncertain "unconfirmed"
 *   send Unconfirmed, throws or times out  -> uncertain
 *   always                                 -> close() in a finally
 *
 * Each call opens and closes its own connection. A connect that fails for a transient reason is
 * retried within a short budget; a send is never retried here, so a job cannot print twice.
 */
class PrintRunner(
    private val driver: PrinterDriver,
    private val reporter: ErrorReporter = ErrorReporter.NONE,
    private val clock: () -> Long = System::currentTimeMillis,
) {

    suspend fun print(request: PrintRequest): PrintOutcome = withSession(request.target, ::failed) { session ->
        val status = try {
            session.status()
        } catch (e: PrinterException) {
            return@withSession PrintOutcome.Failed(e.code, e.message.orEmpty())
        }
        status.blocking?.let { return@withSession PrintOutcome.Failed(it, status.detail ?: "Printer belum siap.") }
        outcome(sending(request.target) { session.send(request.job) }, status.warnings, request.job.acceptUnconfirmed)
    }

    /** A send with an empty job and openDrawer set. The drawer opens even when the paper is out, so no status check. */
    suspend fun openDrawer(target: PrinterTarget): PrintOutcome = withSession(target, ::failed) { session ->
        outcome(sending(target) { session.send(PrintJob.DRAWER_ONLY) }, emptyList(), acceptUnconfirmed = true)
    }

    suspend fun status(target: PrinterTarget): PrinterStatus = withSession(target, { code, detail -> PrinterStatus.notReady(code, detail) }) { session ->
        try {
            session.status()
        } catch (e: PrinterException) {
            PrinterStatus.notReady(e.code, e.message)
        }
    }

    private suspend fun <T> withSession(target: PrinterTarget, onConnectFailure: (String, String) -> T, block: suspend (PrinterSession) -> T): T {
        val session = try {
            connect(target)
        } catch (e: PrinterException) {
            return onConnectFailure(e.code, e.message.orEmpty())
        }
        try {
            return block(session)
        } finally {
            runCatching { session.close() }
        }
    }

    /**
     * Connects, retrying a transient failure while there is time. Safe against double printing:
     * nothing has been sent before connect returns.
     */
    private suspend fun connect(target: PrinterTarget): PrinterSession {
        val started = clock()
        var attempt = 0
        while (true) {
            attempt++
            val error = try {
                return driver.connect(target)
            } catch (e: CancellationException) {
                throw e
            } catch (e: PrinterException) {
                e
            } catch (e: Exception) {
                reporter.report(e, tags(target, "connect"))
                PrinterException(ErrorCodes.PRINTER_OFFLINE, e.message ?: e.javaClass.simpleName, e)
            }
            val backoff = CONNECT_BACKOFF_MS.getOrNull(attempt - 1)
            if (error.code !in RETRYABLE || backoff == null || clock() - started + backoff > CONNECT_BUDGET_MS) throw error
            delay(backoff)
        }
    }

    /** Once send starts, bytes may be out: a timeout or a throw is Unconfirmed. */
    private suspend fun sending(target: PrinterTarget, send: suspend () -> SendResult): SendResult = try {
        withTimeoutOrNull(PRINT_TIMEOUT_MS) { send() }
            ?: SendResult.Unconfirmed(ErrorCodes.TIMEOUT, "Printer tidak mengonfirmasi dalam batas waktu. Periksa apakah kertasnya keluar.")
    } catch (e: CancellationException) {
        throw e
    } catch (e: PrinterException) {
        SendResult.Unconfirmed(e.code, e.message.orEmpty())
    } catch (e: Exception) {
        reporter.report(e, tags(target, "send"))
        SendResult.Unconfirmed(ErrorCodes.UNKNOWN, e.message ?: e.javaClass.simpleName)
    }

    private fun tags(target: PrinterTarget, step: String) =
        mapOf("driver" to target.driver, "connection" to target.connection, "print_step" to step)

    private fun outcome(result: SendResult, statusWarnings: List<String>, acceptUnconfirmed: Boolean): PrintOutcome = when (result) {
        is SendResult.Confirmed -> PrintOutcome.Printed((statusWarnings + result.warnings).distinct())
        is SendResult.Written ->
            if (acceptUnconfirmed) {
                PrintOutcome.Printed((statusWarnings + result.warnings).distinct())
            } else {
                PrintOutcome.Uncertain(ErrorCodes.UNCONFIRMED, "Semua data terkirim, tetapi printer ini tidak bisa mengonfirmasi cetakan.")
            }
        is SendResult.NotSent -> PrintOutcome.Failed(result.code, result.detail)
        is SendResult.Unconfirmed -> PrintOutcome.Uncertain(result.code, result.detail)
    }

    private fun failed(code: String, detail: String) = PrintOutcome.Failed(code, detail)

    companion object {
        /** Codes where a second try a moment later often connects: the printer or radio was busy. */
        private val RETRYABLE = setOf(ErrorCodes.PRINTER_OFFLINE, ErrorCodes.BUSY, ErrorCodes.TIMEOUT, ErrorCodes.DISCONNECTED, ErrorCodes.SERVICE_DISCONNECTED)
        private val CONNECT_BACKOFF_MS = listOf(150L, 400L)

        /** Retries stop once connecting has taken this long, to keep a print under 5 seconds. */
        private const val CONNECT_BUDGET_MS = 2_500L
    }
}
