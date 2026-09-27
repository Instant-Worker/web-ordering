package id.servana.counter.printing.imin

import android.content.Context
import android.os.Build
import com.imin.printer.INeoPrinterCallback
import com.imin.printer.InitPrinterCallback
import com.imin.printer.PrinterHelper
import id.servana.counter.printing.Connections
import id.servana.counter.printing.DiscoveredPrinter
import id.servana.counter.printing.Drivers
import id.servana.counter.printing.ErrorCodes
import id.servana.counter.printing.PRINT_TIMEOUT_MS
import id.servana.counter.printing.SendResult
import id.servana.counter.printing.PrintJob
import id.servana.counter.printing.PrinterSession
import id.servana.counter.printing.PrinterDriver
import id.servana.counter.printing.PrinterException
import id.servana.counter.printing.PrinterStatus
import id.servana.counter.printing.PrinterTarget
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The printer built into iMin devices (IminPrinterLibrary, printer SDK 2.0). Jobs are raw ESC/POS in
 * the transaction buffer; commitPrinterBuffer's callback confirms them. PrinterHelper swallows
 * RemoteException, so only that callback counts (docs/COUNTER_PRINTING.md).
 */
class IminDriver(private val context: Context) : PrinterDriver {
    override val name = Drivers.IMIN
    override val connections = listOf(Connections.IMIN_BUILTIN)

    private val helper get() = PrinterHelper.getInstance()
    private val connectLock = Mutex()
    private var connected = false

    private suspend fun connect(): Boolean = connectLock.withLock {
        if (connected) return true
        if (!Build.MANUFACTURER.equals("imin", ignoreCase = true)) return false
        val ready = CompletableDeferred<Boolean>()
        val bound = runCatching {
            helper.initPrinterService(context, object : InitPrinterCallback {
                override fun onConnected() {
                    connected = true
                    ready.complete(true)
                }

                override fun onDisconnected() {
                    connected = false
                    ready.complete(false)
                }
            })
        }.getOrDefault(false)
        bound && withTimeoutOrNull(5_000) { ready.await() } == true
    }

    override suspend fun hasBuiltinPrinter() = connect() && helper.getPrinterStatus() != -1

    override suspend fun discover(connection: String, timeoutMs: Long): List<DiscoveredPrinter> =
        if (hasBuiltinPrinter()) listOf(DiscoveredPrinter(Drivers.IMIN, Connections.IMIN_BUILTIN, null, "Printer iMin")) else emptyList()

    override suspend fun connect(target: PrinterTarget): PrinterSession {
        if (!connect()) throw PrinterException(ErrorCodes.SERVICE_DISCONNECTED, "Layanan printer iMin tidak tersambung.")
        return IminConnection(helper)
    }

    /** The print service stays bound for the app's lifetime, so close only leaves the buffer mode. */
    private class IminConnection(private val helper: PrinterHelper) : PrinterSession {
        override suspend fun status(): PrinterStatus = withContext(Dispatchers.IO) { mapStatus(helper.getPrinterStatus()) }

        override suspend fun send(job: PrintJob): SendResult = if (job.isDrawerOnly) openDrawer() else print(job)

        private suspend fun print(job: PrintJob): SendResult = withContext(Dispatchers.IO) {
            val result = CompletableDeferred<Pair<Int, String?>>()
            val callback = object : INeoPrinterCallback() {
                override fun onRunResult(isSuccess: Boolean) = Unit
                override fun onReturnString(result: String?) = Unit
                override fun onRaiseException(code: Int, msg: String?) {
                    result.complete(-1 to "exception $code: ${msg.orEmpty()}")
                }

                override fun onPrintResult(code: Int, msg: String?) {
                    result.complete(code to msg)
                }
            }
            helper.enterPrinterBuffer(true)
            repeat(job.copies) { helper.sendRAWData(job.escpos, null) }
            helper.commitPrinterBuffer(callback)
            val (code, message) = withTimeoutOrNull(PRINT_TIMEOUT_MS) { result.await() }
                ?: return@withContext SendResult.Unconfirmed(ErrorCodes.TIMEOUT, "Printer iMin tidak mengonfirmasi cetakan.")
            // [A] IPrinterCallback in SDK 2.0 documents onPrintResult as 1 = success, 0 = failure.
            if (code == PRINT_SUCCESS) {
                SendResult.Confirmed()
            } else {
                val after = mapStatus(helper.getPrinterStatus()).blocking
                SendResult.Unconfirmed(after ?: ErrorCodes.UNKNOWN, "iMin onPrintResult $code: ${message.orEmpty()}")
            }
        }

        private suspend fun openDrawer(): SendResult = withContext(Dispatchers.IO) {
            if (!helper.supportCashBox()) return@withContext SendResult.NotSent(ErrorCodes.UNSUPPORTED, "Perangkat iMin ini tidak punya laci kasir.")
            // openDrawer has no result; the service accepted the call.
            helper.openDrawer()
            SendResult.Confirmed()
        }

        override suspend fun close() = withContext(Dispatchers.IO) {
            runCatching { helper.exitPrinterBuffer(false) }
            Unit
        }
    }

    companion object {
        private const val PRINT_SUCCESS = 1

        /** getPrinterStatus per docs/COUNTER_PRINTING.md, "iMin". */
        fun mapStatus(value: Int): PrinterStatus = when (value) {
            0 -> PrinterStatus(true, emptyList())
            8 -> PrinterStatus.of(listOf(ErrorCodes.PAPER_NEAR_END))
            -1 -> PrinterStatus.notReady(ErrorCodes.NOT_FOUND)
            1 -> PrinterStatus.notReady(ErrorCodes.PRINTER_OFFLINE)
            2 -> PrinterStatus.notReady(ErrorCodes.UNSUPPORTED)
            3 -> PrinterStatus.notReady(ErrorCodes.COVER_OPEN)
            4 -> PrinterStatus.notReady(ErrorCodes.CUTTER_ERROR)
            5 -> PrinterStatus.notReady(ErrorCodes.OVERHEATED)
            6 -> PrinterStatus.notReady(ErrorCodes.INVALID_JOB)
            7 -> PrinterStatus.notReady(ErrorCodes.PAPER_OUT)
            else -> PrinterStatus.notReady(ErrorCodes.UNKNOWN)
        }
    }
}
