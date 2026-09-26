package id.servana.counter.printing.epson

import android.content.Context
import com.epson.epos2.Epos2CallbackCode
import com.epson.epos2.Epos2Exception
import com.epson.epos2.discovery.DeviceInfo
import com.epson.epos2.discovery.Discovery
import com.epson.epos2.discovery.FilterOption
import com.epson.epos2.printer.Printer
import com.epson.epos2.printer.PrinterStatusInfo
import id.servana.counter.printing.Connections
import id.servana.counter.printing.DiscoveredPrinter
import id.servana.counter.printing.Drivers
import id.servana.counter.printing.ErrorCodes
import id.servana.counter.printing.PRINT_TIMEOUT_MS
import id.servana.counter.printing.PermissionGate
import id.servana.counter.printing.PrintOutcome
import id.servana.counter.printing.PrintRequest
import id.servana.counter.printing.PrinterDriver
import id.servana.counter.printing.PrinterStatus
import id.servana.counter.printing.PrinterTarget
import id.servana.counter.printing.escpos.BluetoothTransport
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Collections

object EpsonDrivers {
    fun create(context: Context, permissions: PermissionGate): PrinterDriver? = EpsonDriver(context, permissions)
}

/**
 * Epson TM printers through the ePOS SDK for Android (Epos2). The job is the ESC/POS the web app
 * encoded, sent with addCommand; the SDK confirms it through onPtrReceive. Mapping per
 * docs/COUNTER_PRINTING.md, "Epson ePOS2".
 */
class EpsonDriver(private val context: Context, private val permissions: PermissionGate) : PrinterDriver {
    override val name = Drivers.EPSON
    override val connections = listOf(Connections.LAN, Connections.BLUETOOTH, Connections.USB)

    /** Epos2 runs one discovery at a time per process. */
    private val discoveryLock = Mutex()

    override suspend fun print(request: PrintRequest): PrintOutcome = run(request.target) { printer ->
        val status = EpsonMapping.status(printer.status)
        status.blocking?.let { return@run PrintOutcome.Failed(it, "Printer belum siap.") }
        repeat(request.copies) { printer.addCommand(request.escpos) }
        send(printer, status.warnings)
    }

    override suspend fun openDrawer(target: PrinterTarget): PrintOutcome = run(target) { printer ->
        printer.addPulse(Printer.PARAM_DEFAULT, Printer.PARAM_DEFAULT)
        send(printer, emptyList())
    }

    override suspend fun status(target: PrinterTarget): PrinterStatus {
        val epsonTarget = epsonTarget(target) ?: return PrinterStatus.notReady(ErrorCodes.INVALID_JOB)
        ensurePermissions(target)
        return withContext(Dispatchers.IO) {
            val printer = try {
                newPrinter()
            } catch (e: Epos2Exception) {
                return@withContext PrinterStatus.notReady(EpsonMapping.exception(e.errorStatus))
            }
            try {
                printer.connect(epsonTarget, CONNECT_TIMEOUT_MS)
            } catch (e: Epos2Exception) {
                return@withContext PrinterStatus.notReady(EpsonMapping.exception(e.errorStatus))
            }
            try {
                EpsonMapping.status(printer.status)
            } finally {
                disconnect(printer)
            }
        }
    }

    /** Connects, lets [block] build and send a job, and always disconnects. Connection failures are `failed`. */
    private suspend fun run(target: PrinterTarget, block: suspend (Printer) -> PrintOutcome): PrintOutcome {
        val epsonTarget = epsonTarget(target)
            ?: return PrintOutcome.Failed(ErrorCodes.INVALID_JOB, "Alamat atau jenis sambungan printer tidak valid.")
        ensurePermissions(target)
        return withContext(Dispatchers.IO) {
            val printer = try {
                newPrinter()
            } catch (e: Epos2Exception) {
                return@withContext PrintOutcome.Failed(EpsonMapping.exception(e.errorStatus), "Epos2 Printer: ${e.errorStatus}")
            }
            try {
                printer.connect(epsonTarget, CONNECT_TIMEOUT_MS)
            } catch (e: Epos2Exception) {
                return@withContext PrintOutcome.Failed(EpsonMapping.exception(e.errorStatus), "Tidak bisa tersambung ke $epsonTarget (${e.errorStatus}).")
            }
            try {
                block(printer)
            } catch (e: Epos2Exception) {
                // addCommand or addPulse refused the job before anything was sent.
                PrintOutcome.Failed(EpsonMapping.exception(e.errorStatus), "Epos2 menolak cetakan (${e.errorStatus}).")
            } finally {
                disconnect(printer)
            }
        }
    }

    /** sendData returns at once; the outcome arrives in onPtrReceive. */
    private suspend fun send(printer: Printer, warnings: List<String>): PrintOutcome {
        val received = CompletableDeferred<Pair<Int, PrinterStatusInfo?>>()
        printer.setReceiveEventListener { _, code, status, _ -> received.complete(code to status) }
        try {
            printer.sendData(SEND_TIMEOUT_MS)
        } catch (e: Epos2Exception) {
            return PrintOutcome.Uncertain(EpsonMapping.exception(e.errorStatus), "sendData gagal (${e.errorStatus}).")
        }
        val (code, status) = withTimeoutOrNull(PRINT_TIMEOUT_MS) { received.await() }
            ?: return PrintOutcome.Uncertain(ErrorCodes.TIMEOUT, "Printer Epson tidak mengonfirmasi cetakan.")
        val extra = status?.let { EpsonMapping.status(it).warnings }.orEmpty()
        return EpsonMapping.receive(code, status?.autoRecoverError, (warnings + extra).distinct())
    }

    private fun newPrinter(): Printer = Printer(DEFAULT_SERIES, Printer.MODEL_ANK, context)

    private fun disconnect(printer: Printer) {
        printer.setReceiveEventListener(null)
        printer.clearCommandBuffer()
        // disconnect answers ERR_PROCESSING while the printer is still busy with the job.
        repeat(20) {
            try {
                printer.disconnect()
                return
            } catch (e: Epos2Exception) {
                if (e.errorStatus != Epos2Exception.ERR_PROCESSING) return
                Thread.sleep(250)
            }
        }
    }

    private suspend fun ensurePermissions(target: PrinterTarget) {
        if (target.connection == Connections.BLUETOOTH && !BluetoothTransport.hasBluetoothPermission(context)) {
            permissions.request(BluetoothTransport.permissions())
        }
    }

    override suspend fun discover(connection: String, timeoutMs: Long): List<DiscoveredPrinter> {
        val portType = when (connection) {
            Connections.LAN -> Discovery.PORTTYPE_TCP
            Connections.BLUETOOTH -> Discovery.PORTTYPE_BLUETOOTH
            Connections.USB -> Discovery.PORTTYPE_USB
            else -> return emptyList()
        }
        if (connection == Connections.BLUETOOTH && !BluetoothTransport.hasBluetoothPermission(context) &&
            !permissions.request(BluetoothTransport.permissions())
        ) return emptyList()

        return discoveryLock.withLock {
            val found = Collections.synchronizedList(mutableListOf<DeviceInfo>())
            val filter = FilterOption().apply {
                setPortType(portType)
                setDeviceType(Discovery.TYPE_PRINTER)
                setEpsonFilter(Discovery.FILTER_NAME)
                setUsbDeviceName(Discovery.TRUE)
            }
            val started = withContext(Dispatchers.Main) {
                runCatching { Discovery.start(context, filter) { found += it } }.isSuccess
            }
            if (!started) return@withLock emptyList()
            delay(timeoutMs)
            withContext(Dispatchers.Main) {
                repeat(10) {
                    try {
                        Discovery.stop()
                        return@withContext
                    } catch (e: Epos2Exception) {
                        if (e.errorStatus != Epos2Exception.ERR_PROCESSING) return@withContext
                        delay(100)
                    }
                }
            }
            found.toList().distinctBy { it.target }.mapNotNull { toDiscovered(connection, it) }
        }
    }

    private fun toDiscovered(connection: String, info: DeviceInfo): DiscoveredPrinter? {
        val address = when (connection) {
            Connections.LAN -> info.ipAddress?.takeIf { it.isNotEmpty() }
            Connections.BLUETOOTH -> info.bdAddress?.takeIf { it.isNotEmpty() }
            else -> info.target?.removePrefix("USB:")?.takeIf { it.isNotEmpty() }
        } ?: return null
        return DiscoveredPrinter(Drivers.EPSON, connection, address, info.deviceName?.takeIf { it.isNotEmpty() } ?: info.target)
    }

    companion object {
        private const val CONNECT_TIMEOUT_MS = 10_000
        private const val SEND_TIMEOUT_MS = 50_000

        /**
         * The web contract carries no model, so every printer is opened as a TM-m30. Jobs are raw
         * ESC/POS through addCommand, which does not depend on the series. [A] Check on a real
         * TM-T82/TM-T88 that status and pulse behave the same.
         */
        private const val DEFAULT_SERIES = Printer.TM_M30

        /** Our addresses to Epos2 targets: "TCP:192.168.1.20", "BT:00:11:22:33:44:55", "USB:/dev/bus/usb/001/002". */
        fun epsonTarget(target: PrinterTarget): String? {
            val address = target.address?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            return when (target.connection) {
                Connections.LAN -> "TCP:" + address.substringBefore(':')
                Connections.BLUETOOTH -> "BT:" + address.uppercase()
                Connections.USB -> if (address.startsWith("USB:")) address else "USB:$address"
                else -> null
            }
        }
    }
}

/** Epos2 codes onto the contract. Kept apart from the driver so it can be tested with the SDK present. */
object EpsonMapping {
    /** Epos2Exception from Printer(), connect, addCommand or sendData. */
    fun exception(code: Int): String = when (code) {
        Epos2Exception.ERR_CONNECT -> ErrorCodes.PRINTER_OFFLINE
        Epos2Exception.ERR_TIMEOUT -> ErrorCodes.TIMEOUT
        Epos2Exception.ERR_NOT_FOUND -> ErrorCodes.NOT_FOUND
        Epos2Exception.ERR_IN_USE, Epos2Exception.ERR_PROCESSING -> ErrorCodes.BUSY
        Epos2Exception.ERR_MEMORY -> ErrorCodes.MEMORY
        Epos2Exception.ERR_PARAM, Epos2Exception.ERR_ILLEGAL, Epos2Exception.ERR_TYPE_INVALID -> ErrorCodes.INVALID_JOB
        Epos2Exception.ERR_UNSUPPORTED -> ErrorCodes.UNSUPPORTED
        Epos2Exception.ERR_DISCONNECT -> ErrorCodes.DISCONNECTED
        else -> ErrorCodes.UNKNOWN
    }

    /** onPtrReceive: printed, or failed/uncertain with a code. */
    fun receive(code: Int, autoRecoverError: Int?, warnings: List<String>): PrintOutcome {
        fun uncertain(c: String) = PrintOutcome.Uncertain(c, "Epos2 onPtrReceive $code")
        fun failed(c: String) = PrintOutcome.Failed(c, "Epos2 onPtrReceive $code")
        return when (code) {
            Epos2CallbackCode.CODE_SUCCESS -> PrintOutcome.Printed(warnings)
            Epos2CallbackCode.CODE_ERR_DEVICE_BUSY, Epos2CallbackCode.CODE_ERR_IN_USE,
            Epos2CallbackCode.CODE_ERR_TOO_MANY_REQUESTS -> failed(ErrorCodes.BUSY)
            Epos2CallbackCode.CODE_ERR_CONNECT -> failed(ErrorCodes.PRINTER_OFFLINE)
            Epos2CallbackCode.CODE_ERR_BATTERY_LOW -> failed(ErrorCodes.BATTERY_LOW)
            Epos2CallbackCode.CODE_ERR_EMPTY -> uncertain(ErrorCodes.PAPER_OUT)
            Epos2CallbackCode.CODE_ERR_COVER_OPEN -> uncertain(ErrorCodes.COVER_OPEN)
            Epos2CallbackCode.CODE_ERR_CUTTER -> uncertain(ErrorCodes.CUTTER_ERROR)
            Epos2CallbackCode.CODE_ERR_MECHANICAL, Epos2CallbackCode.CODE_ERR_PAPER_JAM -> uncertain(ErrorCodes.MECHANICAL_ERROR)
            Epos2CallbackCode.CODE_ERR_AUTORECOVER -> uncertain(if (isOverheat(autoRecoverError)) ErrorCodes.OVERHEATED else ErrorCodes.AUTO_RECOVER_ERROR)
            Epos2CallbackCode.CODE_ERR_UNRECOVERABLE -> uncertain(ErrorCodes.UNRECOVERABLE_ERROR)
            Epos2CallbackCode.CODE_ERR_WAIT_REMOVAL -> uncertain(ErrorCodes.WAIT_REMOVAL)
            Epos2CallbackCode.CODE_ERR_TIMEOUT -> uncertain(ErrorCodes.TIMEOUT)
            Epos2CallbackCode.CODE_ERR_DISCONNECT -> uncertain(ErrorCodes.DISCONNECTED)
            Epos2CallbackCode.CODE_ERR_SYSTEM, Epos2CallbackCode.CODE_ERR_PORT -> uncertain(ErrorCodes.BAD_RESPONSE)
            else -> uncertain(ErrorCodes.UNKNOWN)
        }
    }

    private fun isOverheat(autoRecoverError: Int?) = autoRecoverError == Printer.HEAD_OVERHEAT ||
        autoRecoverError == Printer.MOTOR_OVERHEAT || autoRecoverError == Printer.BATTERY_OVERHEAT

    /** getStatus before printing, and the status that comes with onPtrReceive. */
    fun status(info: PrinterStatusInfo): PrinterStatus {
        val problems = buildList {
            if (info.connection == Printer.FALSE) add(ErrorCodes.PRINTER_OFFLINE)
            if (info.coverOpen == Printer.TRUE) add(ErrorCodes.COVER_OPEN)
            if (info.paper == Printer.PAPER_EMPTY) add(ErrorCodes.PAPER_OUT)
            when (info.errorStatus) {
                Printer.MECHANICAL_ERR -> add(ErrorCodes.MECHANICAL_ERROR)
                Printer.AUTOCUTTER_ERR -> add(ErrorCodes.CUTTER_ERROR)
                Printer.UNRECOVER_ERR -> add(ErrorCodes.UNRECOVERABLE_ERROR)
                Printer.AUTORECOVER_ERR -> add(if (isOverheat(info.autoRecoverError)) ErrorCodes.OVERHEATED else ErrorCodes.AUTO_RECOVER_ERROR)
            }
            if (info.paperTakenSensor == Printer.REMOVAL_DETECT_PAPER) add(ErrorCodes.WAIT_REMOVAL)
            // Offline with no other cause: the feed button is held or the printer is still starting.
            if (isEmpty() && info.online == Printer.FALSE) add(ErrorCodes.PRINTER_OFFLINE)
            if (info.paper == Printer.PAPER_NEAR_END) add(ErrorCodes.PAPER_NEAR_END)
        }
        return PrinterStatus.of(problems)
    }
}
