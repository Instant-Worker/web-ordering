package id.servana.counter.printing

/*
 * The one driver interface (docs/COUNTER_PRINTING.md, "One driver interface"). Every printer brand is
 * driven the same way: connect, read the status, send, close. A driver implements only those steps for
 * its SDK; PrintRunner turns them into print, status and openDrawer, so the printed/failed/uncertain
 * rule is written once.
 *
 * Adding a printer: write a PrinterDriver, map its SDK errors onto ErrorCodes, add it to
 * PrinterDrivers.create, and add it to PRINTER_DRIVERS and DRIVER_CONNECTIONS in bridge.ts.
 */

interface PrinterDriver {
    val name: String
    val connections: List<String>

    /** The built-in printer this device has for this driver (Sunmi, iMin). */
    suspend fun hasBuiltinPrinter(): Boolean = false

    suspend fun discover(connection: String, timeoutMs: Long): List<DiscoveredPrinter>

    /** Opens the printer. Throws [PrinterException] with the reason when it cannot; nothing has been sent yet. */
    suspend fun connect(target: PrinterTarget): PrinterSession
}

interface PrinterSession {
    /** Reads the printer's status now. Throws [PrinterException] when it cannot be read. */
    suspend fun status(): PrinterStatus

    /**
     * Sends one job (every copy, and the drawer kick when asked) and waits for the SDK's completion
     * signal. [SendResult.Confirmed] when the printer confirmed it, [SendResult.NotSent] when the SDK
     * refused it before any byte went out, [SendResult.Written] when every byte was written and flushed
     * but this printer has no way to confirm (plain ESC/POS without a GS ( H answer),
     * [SendResult.Unconfirmed] otherwise. Throwing counts as Unconfirmed.
     */
    suspend fun send(job: PrintJob): SendResult

    /** Releases the connection. Called once, always, even after a failure. */
    suspend fun close()
}

/**
 * One job for one printer. A drawer-only job has no content and [openDrawer] set. [acceptUnconfirmed]
 * is the store's "Anggap tercetak begitu terkirim" setting (ADR-027): a Written job counts as printed.
 */
class PrintJob(
    val copies: Int,
    val escpos: ByteArray,
    val blocks: List<Block>,
    val openDrawer: Boolean,
    val acceptUnconfirmed: Boolean = false,
) {
    val isDrawerOnly: Boolean get() = openDrawer && escpos.isEmpty() && blocks.isEmpty()

    companion object {
        val DRAWER_ONLY = PrintJob(1, ByteArray(0), emptyList(), true)
    }
}

sealed class SendResult {
    data class Confirmed(val warnings: List<String> = emptyList()) : SendResult()
    data class NotSent(val code: String, val detail: String) : SendResult()
    data class Written(val warnings: List<String> = emptyList()) : SendResult()
    data class Unconfirmed(val code: String, val detail: String) : SendResult()
}

/** Printing gives up well inside the server's two-minute lease on a job. */
const val PRINT_TIMEOUT_MS = 60_000L
