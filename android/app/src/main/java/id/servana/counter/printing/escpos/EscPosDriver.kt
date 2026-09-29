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
import id.servana.counter.printing.SendResult
import id.servana.counter.printing.PrinterSession
import id.servana.counter.printing.PrinterException
import id.servana.counter.printing.PrintJob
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
import java.io.IOException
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
     * Printers that have answered GS ( H before (Epson TM and compatibles). For them a missing answer is
     * a real problem and the shell waits the full minute. Any other printer is probed for 3 s: no answer
     * by then means it has no completion signal, and a job whose bytes all went out is Written
     * (docs/COUNTER_PRINTING.md, "Completion signals").
     */
    private val confirmsCompletion = ConcurrentHashMap.newKeySet<String>()

    private fun transportFor(target: PrinterTarget): Transport? {
        val address = target.address ?: return null
        return when (target.connection) {
            Connections.LAN -> TcpTransport.parse(address)?.let { (host, port) -> TcpTransport(host, port) }
                // A typo in the address is not an offline printer: retrying cannot fix it.
                ?: throw PrinterException(ErrorCodes.INVALID_ADDRESS, "Alamat printer LAN \"$address\" tidak valid. Contoh: 192.168.1.50 atau 192.168.1.50:9100.")
            Connections.BLUETOOTH -> BluetoothTransport(context, address)
            Connections.USB -> UsbTransport(context, address)
            else -> null
        }
    }

    override suspend fun connect(target: PrinterTarget): PrinterSession {
        val transport = transportFor(target)
            ?: throw PrinterException(ErrorCodes.INVALID_JOB, "Alamat atau jenis sambungan printer tidak valid.")
        if (target.connection == Connections.BLUETOOTH && !BluetoothTransport.hasBluetoothPermission(context)) {
            permissions.request(BluetoothTransport.permissions())
        }
        withContext(Dispatchers.IO) { transport.open() }
        return EscPosConnection(transport, "${target.connection}:${target.address}")
    }

    private inner class EscPosConnection(private val transport: Transport, private val key: String) : PrinterSession {
        private val protocol = EscPosJob(transport)

        /** Null until status() ran; false when the printer did not answer DLE EOT. */
        private var talksBack: Boolean? = null

        override suspend fun status(): PrinterStatus = withContext(Dispatchers.IO) {
            val status = try {
                protocol.readStatus()
            } catch (e: IOException) {
                throw PrinterException(ErrorCodes.DISCONNECTED, "Printer memutus sambungan: ${e.message}", e)
            }
            talksBack = status != null
            // A printer that cannot talk back but accepted the connection is as ready as we can tell.
            status ?: PrinterStatus(true, emptyList())
        }

        override suspend fun send(job: PrintJob): SendResult = withContext(Dispatchers.IO) {
            val payload = if (job.isDrawerOnly) EscPosProtocol.DRAWER_PULSE else job.escpos
            val copies = if (job.isDrawerOnly) 1 else job.copies
            val result = when {
                // It did not even answer the status query, so no answer is coming: only let the data drain.
                talksBack == false -> protocol.send(payload, copies, SILENT_DRAIN_MS, writtenOnSilence = true)
                key in confirmsCompletion -> protocol.send(payload, copies, PRINT_TIMEOUT_MS)
                else -> protocol.send(payload, copies, PROBE_WAIT_MS, writtenOnSilence = true)
            }
            if (result.confirmed) confirmsCompletion += key
            result.outcome
        }

        override suspend fun close() = withContext(Dispatchers.IO) { transport.close() }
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
        /** How long a printer not yet known to answer GS ( H gets to answer it. */
        private const val PROBE_WAIT_MS = 3_000L

        /**
         * For a printer that cannot talk back: lets the data drain before the socket closes (some SPP
         * stacks drop the tail otherwise).
         */
        private const val SILENT_DRAIN_MS = 1_000L
    }
}
