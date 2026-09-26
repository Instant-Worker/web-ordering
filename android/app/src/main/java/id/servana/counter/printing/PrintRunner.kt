package id.servana.counter.printing

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull

/**
 * print, status and openDrawer on top of the driver steps, the same way for every printer
 * (docs/COUNTER_PRINTING.md, "One driver interface"):
 *
 *   connect throws                         -> failed with its code
 *   status() has a blocking problem        -> failed with that problem; nothing is sent
 *   send Confirmed                         -> printed, with the warnings
 *   send NotSent                           -> failed
 *   send Unconfirmed, throws or times out  -> uncertain
 *   always                                 -> close() in a finally
 *
 * Each call opens and closes its own connection.
 */
class PrintRunner(private val driver: PrinterDriver) {

    suspend fun print(request: PrintRequest): PrintOutcome = withSession(request.target, ::failed) { session ->
        val status = try {
            session.status()
        } catch (e: PrinterException) {
            return@withSession PrintOutcome.Failed(e.code, e.message.orEmpty())
        }
        status.blocking?.let { return@withSession PrintOutcome.Failed(it, "Printer belum siap.") }
        outcome(sending { session.send(request.job) }, status.warnings)
    }

    /** A send with an empty job and openDrawer set. The drawer opens even when the paper is out, so no status check. */
    suspend fun openDrawer(target: PrinterTarget): PrintOutcome = withSession(target, ::failed) { session ->
        outcome(sending { session.send(PrintJob.DRAWER_ONLY) }, emptyList())
    }

    suspend fun status(target: PrinterTarget): PrinterStatus = withSession(target, { code, _ -> PrinterStatus.notReady(code) }) { session ->
        try {
            session.status()
        } catch (e: PrinterException) {
            PrinterStatus.notReady(e.code)
        }
    }

    private suspend fun <T> withSession(target: PrinterTarget, onConnectFailure: (String, String) -> T, block: suspend (PrinterSession) -> T): T {
        val session = try {
            driver.connect(target)
        } catch (e: CancellationException) {
            throw e
        } catch (e: PrinterException) {
            return onConnectFailure(e.code, e.message.orEmpty())
        } catch (e: Exception) {
            return onConnectFailure(ErrorCodes.PRINTER_OFFLINE, e.message ?: e.javaClass.simpleName)
        }
        try {
            return block(session)
        } finally {
            runCatching { session.close() }
        }
    }

    /** Once send starts, bytes may be out: a timeout or a throw is Unconfirmed. */
    private suspend fun sending(send: suspend () -> SendResult): SendResult = try {
        withTimeoutOrNull(PRINT_TIMEOUT_MS) { send() }
            ?: SendResult.Unconfirmed(ErrorCodes.TIMEOUT, "Printer tidak mengonfirmasi dalam batas waktu. Periksa apakah kertasnya keluar.")
    } catch (e: CancellationException) {
        throw e
    } catch (e: PrinterException) {
        SendResult.Unconfirmed(e.code, e.message.orEmpty())
    } catch (e: Exception) {
        SendResult.Unconfirmed(ErrorCodes.UNKNOWN, e.message ?: e.javaClass.simpleName)
    }

    private fun outcome(result: SendResult, statusWarnings: List<String>): PrintOutcome = when (result) {
        is SendResult.Confirmed -> PrintOutcome.Printed((statusWarnings + result.warnings).distinct())
        is SendResult.NotSent -> PrintOutcome.Failed(result.code, result.detail)
        is SendResult.Unconfirmed -> PrintOutcome.Uncertain(result.code, result.detail)
    }

    private fun failed(code: String, detail: String) = PrintOutcome.Failed(code, detail)
}
