package id.servana.counter.printing.sunmi

import android.content.Context
import android.os.Build
import com.sunmi.printerx.PrinterSdk
import com.sunmi.printerx.SdkException
import com.sunmi.printerx.api.PrintResult
import com.sunmi.printerx.enums.PrinterInfo
import com.sunmi.printerx.enums.Status
import id.servana.counter.printing.Connections
import id.servana.counter.printing.DiscoveredPrinter
import id.servana.counter.printing.Drivers
import id.servana.counter.printing.ErrorCodes
import id.servana.counter.printing.PRINT_TIMEOUT_MS
import id.servana.counter.printing.PrintOutcome
import id.servana.counter.printing.PrintRequest
import id.servana.counter.printing.PrinterDriver
import id.servana.counter.printing.PrinterStatus
import id.servana.counter.printing.PrinterTarget
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The printer built into Sunmi devices, through printerx. Jobs go through transaction mode so the
 * service confirms them (docs/COUNTER_PRINTING.md, "Completion signals"); line mode never confirms.
 */
class SunmiDriver(private val context: Context) : PrinterDriver {
    override val name = Drivers.SUNMI
    override val connections = listOf(Connections.SUNMI_BUILTIN)

    private val connectLock = Mutex()
    private var printer: PrinterSdk.Printer? = null

    /** Binds to the Sunmi print service once; null on devices without it. */
    private suspend fun printer(): PrinterSdk.Printer? = connectLock.withLock {
        printer?.let { return it }
        if (!Build.MANUFACTURER.equals("SUNMI", ignoreCase = true)) return null
        val found = CompletableDeferred<PrinterSdk.Printer?>()
        try {
            PrinterSdk.getInstance().getPrinter(context, object : PrinterSdk.PrinterListen {
                override fun onDefPrinter(printer: PrinterSdk.Printer?) {
                    found.complete(printer)
                }

                override fun onPrinters(printers: MutableList<PrinterSdk.Printer>?) = Unit
            })
        } catch (_: SdkException) {
            return null
        }
        withTimeoutOrNull(5_000) { found.await() }.also { printer = it }
    }

    override suspend fun hasBuiltinPrinter() = printer() != null

    override suspend fun discover(connection: String, timeoutMs: Long): List<DiscoveredPrinter> {
        val p = printer() ?: return emptyList()
        val label = runCatching { p.queryApi().getInfo(PrinterInfo.NAME) }.getOrNull()?.takeIf { it.isNotBlank() }
        return listOf(DiscoveredPrinter(Drivers.SUNMI, Connections.SUNMI_BUILTIN, null, label ?: "Printer Sunmi"))
    }

    override suspend fun status(target: PrinterTarget): PrinterStatus {
        val p = printer() ?: return PrinterStatus.notReady(ErrorCodes.NOT_FOUND)
        return withContext(Dispatchers.IO) {
            try {
                PrinterStatus.of(listOfNotNull(mapStatus(p.queryApi().status)))
            } catch (e: SdkException) {
                PrinterStatus.notReady(mapException(e))
            }
        }
    }

    override suspend fun print(request: PrintRequest): PrintOutcome {
        val p = printer() ?: return PrintOutcome.Failed(ErrorCodes.NOT_FOUND, "Printer Sunmi tidak ditemukan.")
        return withContext(Dispatchers.IO) {
            val status = try {
                PrinterStatus.of(listOfNotNull(mapStatus(p.queryApi().status)))
            } catch (e: SdkException) {
                return@withContext PrintOutcome.Failed(mapException(e), e.message.orEmpty())
            }
            status.blocking?.let { return@withContext PrintOutcome.Failed(it, "Printer belum siap.") }

            val result = CompletableDeferred<Pair<Int, String?>>()
            val line = try {
                p.lineApi().also { it.enableTransMode(true) }
            } catch (e: SdkException) {
                return@withContext PrintOutcome.Failed(mapException(e), e.message.orEmpty())
            }
            try {
                // [A] In transaction mode the raw commands are buffered until printTrans.
                try {
                    repeat(request.copies) { p.commandApi().sendEscCommand(request.escpos) }
                } catch (e: SdkException) {
                    return@withContext PrintOutcome.Failed(mapException(e), e.message.orEmpty())
                }
                try {
                    line.printTrans(object : PrintResult() {
                        override fun onResult(resultCode: Int, message: String?) {
                            result.complete(resultCode to message)
                        }
                    })
                } catch (e: SdkException) {
                    return@withContext PrintOutcome.Uncertain(mapException(e), e.message.orEmpty())
                }
                // printerx drops onRaiseException, so a missing callback is the only sign of trouble.
                val (code, message) = withTimeoutOrNull(PRINT_TIMEOUT_MS) { result.await() }
                    ?: return@withContext PrintOutcome.Uncertain(ErrorCodes.TIMEOUT, "Printer Sunmi tidak mengonfirmasi cetakan.")
                if (code == 0) {
                    PrintOutcome.Printed(status.warnings)
                } else {
                    val after = runCatching { mapStatus(p.queryApi().status) }.getOrNull()
                    PrintOutcome.Uncertain(after ?: ErrorCodes.UNKNOWN, "Sunmi printTrans $code: ${message.orEmpty()}")
                }
            } finally {
                runCatching { line.enableTransMode(false) }
            }
        }
    }

    override suspend fun openDrawer(target: PrinterTarget): PrintOutcome {
        val p = printer() ?: return PrintOutcome.Failed(ErrorCodes.NOT_FOUND, "Printer Sunmi tidak ditemukan.")
        return withContext(Dispatchers.IO) {
            val result = CompletableDeferred<Int>()
            try {
                p.cashDrawerApi().open(object : PrintResult() {
                    override fun onResult(resultCode: Int, message: String?) {
                        result.complete(resultCode)
                    }
                })
            } catch (e: SdkException) {
                return@withContext PrintOutcome.Failed(mapException(e), e.message.orEmpty())
            }
            when (withTimeoutOrNull(10_000) { result.await() }) {
                0 -> PrintOutcome.Printed()
                null -> PrintOutcome.Uncertain(ErrorCodes.TIMEOUT, "Laci kasir tidak menjawab.")
                else -> PrintOutcome.Uncertain(ErrorCodes.UNKNOWN, "Laci kasir tidak terbuka.")
            }
        }
    }

    companion object {
        /** printerx Status per docs/COUNTER_PRINTING.md, "Sunmi printerx". Null when ready. */
        fun mapStatus(status: Status?): String? = when (status) {
            Status.READY -> null
            Status.OFFLINE, Status.COMM -> ErrorCodes.PRINTER_OFFLINE
            Status.ERR_PAPER_OUT -> ErrorCodes.PAPER_OUT
            Status.ERR_PAPER_JAM, Status.ERR_STEP -> ErrorCodes.MECHANICAL_ERROR
            Status.ERR_PAPER_MISMATCH -> ErrorCodes.INVALID_JOB
            Status.ERR_PRINTER_HOT, Status.ERR_MOTOR_HOT -> ErrorCodes.OVERHEATED
            Status.ERR_COVER, Status.ERR_COVER_INCOMPLETE -> ErrorCodes.COVER_OPEN
            Status.ERR_CUTTER -> ErrorCodes.CUTTER_ERROR
            // Warnings about paper type and cartridges do not stop a thermal receipt.
            Status.WARN_CARTRIDGE, Status.WARN_SPECIAL_PAPER, Status.WARN_STANDARD_PAPER,
            Status.WARN_PICK_PAPER, Status.WARN_THERMAL_PAPER -> null
            else -> ErrorCodes.UNKNOWN
        }

        fun mapException(e: SdkException): String = when (e.message) {
            SdkException.NOT_FOUND -> ErrorCodes.NOT_FOUND
            SdkException.NOT_CONNECT, SdkException.NOT_INIT -> ErrorCodes.SERVICE_DISCONNECTED
            SdkException.NOT_FUNC -> ErrorCodes.UNSUPPORTED
            else -> ErrorCodes.UNKNOWN
        }
    }
}
