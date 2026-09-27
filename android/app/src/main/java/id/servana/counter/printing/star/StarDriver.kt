package id.servana.counter.printing.star

import android.Manifest
import android.content.Context
import android.os.Build
import com.starmicronics.stario10.InterfaceType
import com.starmicronics.stario10.StarConnectionSettings
import com.starmicronics.stario10.StarDeviceDiscoveryManager
import com.starmicronics.stario10.StarDeviceDiscoveryManagerFactory
import com.starmicronics.stario10.StarIO10ArgumentException
import com.starmicronics.stario10.StarIO10BadResponseException
import com.starmicronics.stario10.StarIO10CommunicationException
import com.starmicronics.stario10.StarIO10ErrorCode
import com.starmicronics.stario10.StarIO10IllegalHostDeviceStateException
import com.starmicronics.stario10.StarIO10InUseException
import com.starmicronics.stario10.StarIO10InvalidOperationException
import com.starmicronics.stario10.StarIO10NotFoundException
import com.starmicronics.stario10.StarIO10UnprintableException
import com.starmicronics.stario10.StarIO10UnsupportedModelException
import com.starmicronics.stario10.StarPrinter
import com.starmicronics.stario10.StarPrinterStatus
import id.servana.counter.printing.Connections
import id.servana.counter.printing.DiscoveredPrinter
import id.servana.counter.printing.Drivers
import id.servana.counter.printing.ErrorCodes
import id.servana.counter.printing.PermissionGate
import id.servana.counter.printing.SendResult
import id.servana.counter.printing.PrintJob
import id.servana.counter.printing.PrinterSession
import id.servana.counter.printing.PrinterDriver
import id.servana.counter.printing.PrinterException
import id.servana.counter.printing.PrinterStatus
import id.servana.counter.printing.PrinterTarget
import id.servana.counter.printing.escpos.BluetoothTransport
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Collections

/**
 * Star Micronics printers through StarXpand (stario10). Star printers in StarPRNT mode do not speak
 * ESC/POS, so the job is built from the layout blocks (StarCommands.kt). Mapping per
 * docs/COUNTER_PRINTING.md, "Star StarXpand".
 */
class StarDriver(private val context: Context, private val permissions: PermissionGate) : PrinterDriver {
    override val name = Drivers.STAR
    override val connections = listOf(Connections.LAN, Connections.BLUETOOTH, Connections.USB)

    private fun settings(target: PrinterTarget): StarConnectionSettings? {
        val address = target.address?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val type = when (target.connection) {
            Connections.LAN -> InterfaceType.Lan
            Connections.BLUETOOTH -> InterfaceType.Bluetooth
            Connections.USB -> InterfaceType.Usb
            else -> return null
        }
        return StarConnectionSettings(type, StarCommands.identifier(target.connection, address))
    }

    private suspend fun ensurePermissions(connection: String, scan: Boolean = false) {
        if (connection != Connections.BLUETOOTH || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        val needed = BluetoothTransport.permissions() + if (scan) listOf(Manifest.permission.BLUETOOTH_SCAN) else emptyList()
        permissions.request(needed)
    }

    override suspend fun connect(target: PrinterTarget): PrinterSession {
        val settings = settings(target)
            ?: throw PrinterException(ErrorCodes.INVALID_JOB, "Alamat atau jenis sambungan printer tidak valid.")
        ensurePermissions(target.connection)
        return withContext(Dispatchers.IO) {
            val printer = StarPrinter(settings, context)
            try {
                printer.openAsync().await()
            } catch (e: Exception) {
                throw PrinterException(openCode(e), e.message.orEmpty(), e)
            }
            StarConnection(printer, target.paperWidthMm)
        }
    }

    private class StarConnection(private val printer: StarPrinter, private val paperWidthMm: Int) : PrinterSession {
        override suspend fun status(): PrinterStatus = withContext(Dispatchers.IO) {
            try {
                mapStatus(printer.getStatusAsync().await())
            } catch (e: Exception) {
                throw PrinterException(openCode(e), e.message.orEmpty(), e)
            }
        }

        override suspend fun send(job: PrintJob): SendResult = print(
            if (job.isDrawerOnly) StarCommands.drawer() else StarCommands.build(job.blocks, paperWidthMm, job.copies, job.openDrawer),
        )

        private suspend fun print(commands: String): SendResult = withContext(Dispatchers.IO) {
            try {
                printer.printAsync(commands).await()
                SendResult.Confirmed()
            } catch (e: Exception) {
                printFailure(e)
            }
        }

        /** A failure from printAsync: bytes may have reached the printer unless the SDK refused up front. */
        private suspend fun printFailure(e: Exception): SendResult {
            val detail = e.message.orEmpty()
            return when (e) {
                is StarIO10InUseException -> SendResult.NotSent(ErrorCodes.BUSY, detail)
                is StarIO10IllegalHostDeviceStateException -> SendResult.NotSent(ErrorCodes.BLUETOOTH_OFF, detail)
                is StarIO10UnsupportedModelException -> SendResult.NotSent(ErrorCodes.UNSUPPORTED, detail)
                is StarIO10ArgumentException, is StarIO10InvalidOperationException -> SendResult.NotSent(ErrorCodes.INVALID_JOB, detail)
                is StarIO10NotFoundException -> SendResult.Unconfirmed(ErrorCodes.NOT_FOUND, detail)
                is StarIO10CommunicationException -> SendResult.Unconfirmed(ErrorCodes.DISCONNECTED, detail)
                is StarIO10BadResponseException -> SendResult.Unconfirmed(ErrorCodes.BAD_RESPONSE, detail)
                is StarIO10UnprintableException -> SendResult.Unconfirmed(
                    when (e.errorCode) {
                        StarIO10ErrorCode.PrinterHoldingPaper -> ErrorCodes.WAIT_REMOVAL
                        StarIO10ErrorCode.PrintingTimeout -> ErrorCodes.TIMEOUT
                        else -> runCatching { mapStatus(printer.getStatusAsync().await()).blocking }.getOrNull() ?: ErrorCodes.UNKNOWN
                    },
                    detail,
                )
                else -> SendResult.Unconfirmed(ErrorCodes.UNKNOWN, detail)
            }
        }

        override suspend fun close() {
            withContext(Dispatchers.IO) { runCatching { printer.closeAsync().await() } }
        }
    }

    override suspend fun discover(connection: String, timeoutMs: Long): List<DiscoveredPrinter> {
        val type = when (connection) {
            Connections.LAN -> InterfaceType.Lan
            Connections.BLUETOOTH -> InterfaceType.Bluetooth
            Connections.USB -> InterfaceType.Usb
            else -> return emptyList()
        }
        ensurePermissions(connection, scan = true)
        val found = Collections.synchronizedList(mutableListOf<DiscoveredPrinter>())
        val finished = CompletableDeferred<Unit>()
        val manager = try {
            StarDeviceDiscoveryManagerFactory.create(listOf(type), context)
        } catch (_: Exception) {
            return emptyList()
        }
        manager.discoveryTime = timeoutMs.toInt().coerceIn(1_000, 30_000)
        manager.callback = object : StarDeviceDiscoveryManager.Callback {
            override fun onPrinterFound(printer: StarPrinter) {
                val id = printer.connectionSettings.identifier
                val model = printer.information?.model?.toString()
                found += DiscoveredPrinter(Drivers.STAR, connection, id, listOfNotNull("Star", model).joinToString(" ") + " ($id)")
            }

            override fun onDiscoveryFinished() {
                finished.complete(Unit)
            }
        }
        try {
            manager.startDiscovery()
        } catch (_: Exception) {
            return emptyList()
        }
        withTimeoutOrNull(timeoutMs + 2_000) { finished.await() }
        runCatching { manager.stopDiscovery() }
        return found.toList().distinctBy { it.address }
    }

    companion object {
        /** Why open (or a status read) failed; nothing was printed. */
        fun openCode(e: Exception): String = when (e) {
            is StarIO10NotFoundException -> ErrorCodes.NOT_FOUND
            is StarIO10CommunicationException -> ErrorCodes.PRINTER_OFFLINE
            is StarIO10InUseException -> ErrorCodes.BUSY
            is StarIO10IllegalHostDeviceStateException -> ErrorCodes.BLUETOOTH_OFF
            is StarIO10UnsupportedModelException -> ErrorCodes.UNSUPPORTED
            is StarIO10ArgumentException, is StarIO10InvalidOperationException -> ErrorCodes.INVALID_JOB
            is StarIO10BadResponseException -> ErrorCodes.BAD_RESPONSE
            else -> ErrorCodes.UNKNOWN
        }

        fun mapStatus(status: StarPrinterStatus): PrinterStatus {
            val detail = status.detail
            return PrinterStatus.of(buildList {
                if (status.paperEmpty) add(ErrorCodes.PAPER_OUT)
                if (status.coverOpen || detail.printUnitOpen == true) add(ErrorCodes.COVER_OPEN)
                if (detail.cutterError == true) add(ErrorCodes.CUTTER_ERROR)
                if (detail.paperJamError == true) add(ErrorCodes.MECHANICAL_ERROR)
                if (detail.printHeadOverTemperature == true) add(ErrorCodes.OVERHEATED)
                if (detail.unrecoverableError == true || detail.voltageError == true) add(ErrorCodes.UNRECOVERABLE_ERROR)
                if (isEmpty() && status.hasError) add(ErrorCodes.UNKNOWN)
                if (status.paperNearEmpty) add(ErrorCodes.PAPER_NEAR_END)
            })
        }
    }
}
