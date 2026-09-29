package id.servana.counter.printing.escpos

import android.Manifest
import android.annotation.SuppressLint
import android.app.PendingIntent
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.os.Build
import androidx.core.content.ContextCompat
import id.servana.counter.printing.ErrorCodes
import id.servana.counter.printing.PrinterException
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.UUID

/** A byte pipe to one printer. Blocking; callers run it on Dispatchers.IO. */
interface Transport {
    /** Throws [PrinterException] with the reason it could not connect. Nothing is sent before this returns. */
    fun open()

    fun write(bytes: ByteArray)

    /** Whatever the printer sent within [timeoutMs]; empty when it sent nothing. */
    fun read(timeoutMs: Int): ByteArray

    fun close()
}

class TcpTransport(private val host: String, private val port: Int) : Transport {
    private var socket: Socket? = null

    override fun open() {
        val s = Socket()
        try {
            s.connect(InetSocketAddress(host, port), CONNECT_TIMEOUT_MS)
            s.tcpNoDelay = true
            socket = s
        } catch (e: SocketTimeoutException) {
            s.close()
            throw PrinterException(ErrorCodes.PRINTER_OFFLINE, "Printer $host:$port tidak menjawab.", e)
        } catch (e: IOException) {
            s.close()
            throw PrinterException(ErrorCodes.PRINTER_OFFLINE, "Tidak bisa tersambung ke $host:$port.", e)
        }
    }

    override fun write(bytes: ByteArray) {
        val out = checkNotNull(socket).getOutputStream()
        out.write(bytes)
        out.flush()
    }

    override fun read(timeoutMs: Int): ByteArray {
        val s = checkNotNull(socket)
        s.soTimeout = timeoutMs.coerceAtLeast(1)
        val buffer = ByteArray(256)
        return try {
            val n = s.getInputStream().read(buffer)
            if (n < 0) throw IOException("Printer closed the connection") else buffer.copyOf(n)
        } catch (_: SocketTimeoutException) {
            ByteArray(0)
        }
    }

    override fun close() {
        runCatching { socket?.close() }
        socket = null
    }

    companion object {
        const val DEFAULT_PORT = 9100
        /** LAN printers answer in milliseconds; a slow connect is an offline printer, and PrintRunner retries. */
        const val CONNECT_TIMEOUT_MS = 1_500

        private val HOST = Regex("[A-Za-z0-9._-]+")
        private val IPV6 = Regex("[0-9A-Fa-f:.]+(%[A-Za-z0-9._-]+)?")

        /**
         * "192.168.1.20", "192.168.1.20:9100", "printer.local:9100", "fe80::1" or "[fe80::1]:9100". Null
         * for anything else, such as a port that is not 1–65535, so a typo is reported as a bad address
         * instead of a printer that does not answer.
         */
        fun parse(address: String): Pair<String, Int>? {
            val trimmed = address.trim()
            if (trimmed.startsWith("[")) {
                val close = trimmed.indexOf(']')
                if (close < 0) return null
                val host = trimmed.substring(1, close).takeIf { it.contains(':') && IPV6.matches(it) } ?: return null
                val rest = trimmed.substring(close + 1)
                return when {
                    rest.isEmpty() -> host to DEFAULT_PORT
                    rest.startsWith(":") -> port(rest.substring(1))?.let { host to it }
                    else -> null
                }
            }
            return when (trimmed.count { it == ':' }) {
                0 -> if (HOST.matches(trimmed)) trimmed to DEFAULT_PORT else null
                1 -> {
                    val host = trimmed.substringBefore(':').takeIf { HOST.matches(it) } ?: return null
                    port(trimmed.substringAfter(':'))?.let { host to it }
                }
                // A bare IPv6 literal has no room for a port.
                else -> if (IPV6.matches(trimmed)) trimmed to DEFAULT_PORT else null
            }
        }

        private fun port(text: String): Int? =
            text.takeIf { it.isNotEmpty() && it.all { c -> c in '0'..'9' } }?.toIntOrNull()?.takeIf { it in 1..65535 }
    }
}

class BluetoothTransport(private val context: Context, private val mac: String) : Transport {
    private var socket: BluetoothSocket? = null

    @SuppressLint("MissingPermission") // checked by hasBluetoothPermission
    override fun open() {
        if (!hasBluetoothPermission(context)) {
            throw PrinterException(ErrorCodes.PERMISSION_DENIED, "Izin Bluetooth belum diberikan.")
        }
        val adapter = context.getSystemService(BluetoothManager::class.java)?.adapter
            ?: throw PrinterException(ErrorCodes.UNSUPPORTED, "Perangkat ini tidak punya Bluetooth.")
        if (!adapter.isEnabled) throw PrinterException(ErrorCodes.BLUETOOTH_OFF, "Bluetooth mati.")
        val device = try {
            adapter.getRemoteDevice(mac.uppercase())
        } catch (e: IllegalArgumentException) {
            throw PrinterException(ErrorCodes.NOT_FOUND, "Alamat Bluetooth $mac tidak valid.", e)
        }
        runCatching { adapter.cancelDiscovery() }
        val s = device.createRfcommSocketToServiceRecord(SPP_UUID)
        try {
            s.connect()
            socket = s
        } catch (e: IOException) {
            runCatching { s.close() }
            throw PrinterException(ErrorCodes.PRINTER_OFFLINE, "Tidak bisa tersambung ke printer Bluetooth $mac.", e)
        }
    }

    override fun write(bytes: ByteArray) {
        val out = checkNotNull(socket).outputStream
        out.write(bytes)
        out.flush()
    }

    override fun read(timeoutMs: Int): ByteArray {
        // Bluetooth streams have no read timeout, so poll what has arrived.
        val input = checkNotNull(socket).inputStream
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            val available = input.available()
            if (available > 0) {
                val buffer = ByteArray(minOf(available, 256))
                val n = input.read(buffer)
                if (n < 0) throw IOException("Printer closed the connection")
                return buffer.copyOf(n)
            }
            Thread.sleep(20)
        }
        return ByteArray(0)
    }

    override fun close() {
        runCatching { socket?.close() }
        socket = null
    }

    companion object {
        /** Serial Port Profile, which Bluetooth receipt printers speak. */
        val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")

        fun permissions(): List<String> =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) listOf(Manifest.permission.BLUETOOTH_CONNECT)
            else emptyList()

        fun hasBluetoothPermission(context: Context): Boolean = permissions().all {
            ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED
        }
    }
}

class UsbTransport(private val context: Context, private val deviceName: String) : Transport {
    private var connection: UsbDeviceConnection? = null
    private var claimed: UsbInterface? = null
    private var output: UsbEndpoint? = null
    private var input: UsbEndpoint? = null

    override fun open() {
        val manager = context.getSystemService(UsbManager::class.java)
            ?: throw PrinterException(ErrorCodes.UNSUPPORTED, "Perangkat ini tidak mendukung USB host.")
        val device = manager.deviceList[deviceName] ?: manager.deviceList.values.firstOrNull { it.serialOrNull() == deviceName }
            ?: throw PrinterException(ErrorCodes.NOT_FOUND, "Printer USB tidak tercolok.")
        if (!manager.hasPermission(device)) {
            requestUsbPermission(context, manager, device)
            throw PrinterException(ErrorCodes.PERMISSION_DENIED, "Izinkan akses USB untuk printer ini, lalu coba lagi.")
        }
        val (intf, outEp, inEp) = printerEndpoints(device)
            ?: throw PrinterException(ErrorCodes.UNSUPPORTED, "Perangkat USB ini bukan printer.")
        val conn = manager.openDevice(device)
            ?: throw PrinterException(ErrorCodes.PRINTER_OFFLINE, "Tidak bisa membuka printer USB.")
        if (!conn.claimInterface(intf, true)) {
            conn.close()
            throw PrinterException(ErrorCodes.BUSY, "Printer USB sedang dipakai aplikasi lain.")
        }
        connection = conn
        claimed = intf
        output = outEp
        input = inEp
    }

    override fun write(bytes: ByteArray) {
        val conn = checkNotNull(connection)
        val ep = checkNotNull(output)
        var offset = 0
        while (offset < bytes.size) {
            val length = minOf(CHUNK, bytes.size - offset)
            val sent = conn.bulkTransfer(ep, bytes, offset, length, WRITE_TIMEOUT_MS)
            if (sent <= 0) throw IOException("USB write failed")
            offset += sent
        }
    }

    override fun read(timeoutMs: Int): ByteArray {
        val ep = input ?: return ByteArray(0).also { Thread.sleep(timeoutMs.toLong()) }
        val buffer = ByteArray(ep.maxPacketSize.coerceAtLeast(64))
        val n = checkNotNull(connection).bulkTransfer(ep, buffer, buffer.size, timeoutMs.coerceAtLeast(1))
        return if (n > 0) buffer.copyOf(n) else ByteArray(0)
    }

    override fun close() {
        runCatching { claimed?.let { connection?.releaseInterface(it) } }
        runCatching { connection?.close() }
        connection = null
    }

    companion object {
        private const val CHUNK = 16 * 1024
        private const val WRITE_TIMEOUT_MS = 10_000
        const val ACTION_USB_PERMISSION = "id.servana.counter.USB_PERMISSION"

        /** The printer-class interface (or the first one with a bulk OUT endpoint) and its bulk endpoints. */
        fun printerEndpoints(device: UsbDevice): Triple<UsbInterface, UsbEndpoint, UsbEndpoint?>? {
            val interfaces = (0 until device.interfaceCount).map { device.getInterface(it) }
                .sortedBy { if (it.interfaceClass == UsbConstants.USB_CLASS_PRINTER) 0 else 1 }
            for (intf in interfaces) {
                val endpoints = (0 until intf.endpointCount).map { intf.getEndpoint(it) }
                    .filter { it.type == UsbConstants.USB_ENDPOINT_XFER_BULK }
                val out = endpoints.firstOrNull { it.direction == UsbConstants.USB_DIR_OUT } ?: continue
                return Triple(intf, out, endpoints.firstOrNull { it.direction == UsbConstants.USB_DIR_IN })
            }
            return null
        }

        fun requestUsbPermission(context: Context, manager: UsbManager, device: UsbDevice) {
            val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
            val intent = PendingIntent.getBroadcast(context, 0, Intent(ACTION_USB_PERMISSION).setPackage(context.packageName), flags)
            manager.requestPermission(device, intent)
        }

        private fun UsbDevice.serialOrNull(): String? = runCatching { serialNumber }.getOrNull()
    }
}
