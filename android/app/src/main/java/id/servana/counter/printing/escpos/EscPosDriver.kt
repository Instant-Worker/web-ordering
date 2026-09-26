package id.servana.counter.printing.escpos

import android.annotation.SuppressLint
import android.bluetooth.BluetoothClass
import android.bluetooth.BluetoothManager
import android.content.Context
import android.hardware.usb.UsbManager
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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap

/** Raw ESC/POS over LAN (TCP 9100), Bluetooth SPP or USB: Xprinter, Rongta, Gprinter, Panda and others. */
class EscPosDriver(private val context: Context, private val permissions: PermissionGate) : PrinterDriver {
    override val name = Drivers.ESCPOS
    override val connections = listOf(Connections.BLUETOOTH, Connections.LAN, Connections.USB)

    /**
     * Printers that answered the status query but never GS ( H (many non-Epson models). After one
     * unconfirmed print the shell stops waiting the full minute for them; the outcome is still uncertain.
     */
    private val noCompletionReply = ConcurrentHashMap.newKeySet<String>()

    private fun transportFor(target: PrinterTarget): Transport? {
        val address = target.address ?: return null
        return when (target.connection) {
            Connections.LAN -> TcpTransport.parse(address).let { (host, port) -> TcpTransport(host, port) }
            Connections.BLUETOOTH -> BluetoothTransport(context, address)
            Connections.USB -> UsbTransport(context, address)
            else -> null
        }
    }

    private suspend fun ensurePermissions(target: PrinterTarget) {
        if (target.connection == Connections.BLUETOOTH && !BluetoothTransport.hasBluetoothPermission(context)) {
            permissions.request(BluetoothTransport.permissions())
        }
    }

    override suspend fun print(request: PrintRequest): PrintOutcome {
        val target = request.target
        val transport = transportFor(target)
            ?: return PrintOutcome.Failed(ErrorCodes.INVALID_JOB, "Alamat atau jenis sambungan printer tidak valid.")
        ensurePermissions(target)
        val key = "${target.connection}:${target.address}"
        return withContext(Dispatchers.IO) {
            withTransport(transport, { PrintOutcome.Failed(it.code, it.message.orEmpty()) }) { t ->
                val confirmWait = if (key in noCompletionReply) SHORT_CONFIRM_WAIT_MS else PRINT_TIMEOUT_MS
                val result = EscPosJob(t).print(request.escpos, request.copies, confirmWait)
                when {
                    result.confirmed -> noCompletionReply.remove(key)
                    result.talksBack && result.outcome is PrintOutcome.Uncertain &&
                        (result.outcome as PrintOutcome.Uncertain).code == ErrorCodes.TIMEOUT -> noCompletionReply.add(key)
                }
                result.outcome
            }
        }
    }

    override suspend fun status(target: PrinterTarget): PrinterStatus {
        val transport = transportFor(target) ?: return PrinterStatus.notReady(ErrorCodes.INVALID_JOB)
        ensurePermissions(target)
        return withContext(Dispatchers.IO) {
            withTransport(transport, { PrinterStatus.notReady(it.code) }) { t ->
                // A printer that cannot talk back but accepted the connection is as ready as we can tell.
                runCatching { EscPosJob(t).readStatus() }.getOrElse { return@withTransport PrinterStatus.notReady(ErrorCodes.DISCONNECTED) }
                    ?: PrinterStatus(true, emptyList())
            }
        }
    }

    override suspend fun openDrawer(target: PrinterTarget): PrintOutcome {
        val transport = transportFor(target)
            ?: return PrintOutcome.Failed(ErrorCodes.INVALID_JOB, "Alamat atau jenis sambungan printer tidak valid.")
        ensurePermissions(target)
        return withContext(Dispatchers.IO) {
            withTransport(transport, { PrintOutcome.Failed(it.code, it.message.orEmpty()) }) { t ->
                EscPosJob(t).print(EscPosProtocol.DRAWER_PULSE, 1, SHORT_CONFIRM_WAIT_MS, checkStatus = false).outcome
            }
        }
    }

    override suspend fun discover(connection: String, timeoutMs: Long): List<DiscoveredPrinter> = when (connection) {
        Connections.LAN -> discoverLan(timeoutMs)
        Connections.BLUETOOTH -> discoverBluetooth()
        Connections.USB -> discoverUsb()
        else -> emptyList()
    }

    /** Paired devices that look like printers. Pairing itself happens in Android's Bluetooth settings. */
    @SuppressLint("MissingPermission") // checked by hasBluetoothPermission
    private suspend fun discoverBluetooth(): List<DiscoveredPrinter> {
        if (!BluetoothTransport.hasBluetoothPermission(context) && !permissions.request(BluetoothTransport.permissions())) return emptyList()
        val adapter = context.getSystemService(BluetoothManager::class.java)?.adapter ?: return emptyList()
        if (!adapter.isEnabled) return emptyList()
        return adapter.bondedDevices.orEmpty()
            .filter {
                val major = it.bluetoothClass?.majorDeviceClass
                major == null || major == BluetoothClass.Device.Major.IMAGING || major == BluetoothClass.Device.Major.UNCATEGORIZED
            }
            .map { DiscoveredPrinter(Drivers.ESCPOS, Connections.BLUETOOTH, it.address, it.name ?: it.address) }
    }

    private fun discoverUsb(): List<DiscoveredPrinter> {
        val manager = context.getSystemService(UsbManager::class.java) ?: return emptyList()
        return manager.deviceList.values
            .filter { UsbTransport.printerEndpoints(it) != null }
            .onEach { if (!manager.hasPermission(it)) UsbTransport.requestUsbPermission(context, manager, it) }
            .map { DiscoveredPrinter(Drivers.ESCPOS, Connections.USB, it.deviceName, it.productName ?: "Printer USB") }
    }

    /** Hosts on this device's /24 that accept connections on port 9100. */
    private suspend fun discoverLan(timeoutMs: Long): List<DiscoveredPrinter> = withContext(Dispatchers.IO) {
        val own = localIpv4() ?: return@withContext emptyList()
        val prefix = own.hostAddress!!.substringBeforeLast('.')
        val hosts = (1..254).map { "$prefix.$it" }.filter { it != own.hostAddress }
        val gate = Semaphore(64)
        val found = ConcurrentHashMap.newKeySet<String>()
        withTimeoutOrNull(timeoutMs) {
            coroutineScope {
                hosts.map { host ->
                    async {
                        gate.withPermit {
                            runCatching {
                                Socket().use { it.connect(InetSocketAddress(host, TcpTransport.DEFAULT_PORT), 400) }
                                found += host
                            }
                        }
                    }
                }.awaitAll()
            }
        }
        found.sortedBy { it.substringAfterLast('.').toInt() }
            .map { DiscoveredPrinter(Drivers.ESCPOS, Connections.LAN, "$it:${TcpTransport.DEFAULT_PORT}", "Printer LAN $it") }
    }

    private fun localIpv4(): Inet4Address? = NetworkInterface.getNetworkInterfaces().toList()
        .filter { it.isUp && !it.isLoopback && !it.isVirtual }
        .flatMap { it.inetAddresses.toList() }
        .filterIsInstance<Inet4Address>()
        .firstOrNull { it.isSiteLocalAddress }

    companion object {
        private const val SHORT_CONFIRM_WAIT_MS = 8_000L
    }
}
