package id.servana.counter.printing

/**
 * One printer SDK behind the bridge. Implementations never throw: every failure becomes an outcome or
 * a status, following docs/COUNTER_PRINTING.md.
 */
interface PrinterDriver {
    val name: String
    val connections: List<String>

    /** The built-in printer this device has for this driver (Sunmi, iMin), checked once at start. */
    suspend fun hasBuiltinPrinter(): Boolean = false

    suspend fun discover(connection: String, timeoutMs: Long): List<DiscoveredPrinter>

    /** Prints every copy as one job. Reads the status first and answers `Failed` when not ready. */
    suspend fun print(request: PrintRequest): PrintOutcome

    suspend fun status(target: PrinterTarget): PrinterStatus

    suspend fun openDrawer(target: PrinterTarget): PrintOutcome
}

/** Printing gives up well inside the server's two-minute lease on a job. */
const val PRINT_TIMEOUT_MS = 60_000L
