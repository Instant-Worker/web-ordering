package id.servana.counter.bridge

import id.servana.counter.printing.DiscoveredPrinter
import id.servana.counter.printing.ErrorCodes
import id.servana.counter.printing.ErrorReporter
import id.servana.counter.printing.PRINT_TIMEOUT_MS
import id.servana.counter.printing.PrintRunner
import id.servana.counter.printing.PrintOutcome
import id.servana.counter.printing.PrintRequest
import id.servana.counter.printing.PrinterDriver
import id.servana.counter.printing.PrinterStatus
import id.servana.counter.printing.PrinterTarget
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

/** Storage behind secureGet/secureSet. */
interface KeyValueStore {
    fun get(key: String): String?
    fun set(key: String, value: String?)
}

/**
 * Answers the calls the JS shim (Shim.kt) makes for window.ServanaCounterNative. Every call resolves
 * with a JSON value matching src/lib/printing/bridge.ts; nothing here throws back to the page.
 */
class NativeBridge(
    private val shellVersion: String,
    drivers: List<PrinterDriver>,
    private val store: KeyValueStore,
    private val reporter: ErrorReporter = ErrorReporter.NONE,
    /** Receives the paired device's id for telemetry tags; null after unpairing. */
    private val onDeviceId: (String?) -> Unit = {},
) {
    private val drivers = drivers.associateBy { it.name }
    private val runners = drivers.associate { it.name to PrintRunner(it, reporter) }

    /** One job at a time per printer, so two tickets never interleave on the paper. */
    private val printerLocks = ConcurrentHashMap<String, Mutex>()

    private fun lockFor(target: PrinterTarget) =
        printerLocks.getOrPut("${target.driver}|${target.connection}|${target.address}") { Mutex() }

    /** Returns the JSON text the promise resolves with. */
    suspend fun handle(method: String, arg: JSONObject?): String = try {
        dispatch(method, arg ?: JSONObject())
    } catch (e: Exception) {
        reporter.report(e, mapOf("bridge_method" to method))
        fallback(method, e)
    }

    private suspend fun dispatch(method: String, arg: JSONObject): String = when (method) {
        "capabilities" -> capabilities().toString()
        "discoverPrinters" -> discover(arg).toString()
        "print" -> print(arg).toJson().toString()
        "status" -> status(PrinterTarget.fromJson(arg)).toJson().toString()
        "openDrawer" -> openDrawer(PrinterTarget.fromJson(arg)).toJson().toString()
        "secureGet" -> store.get(arg.getString("key"))?.let(JSONObject::quote) ?: "null"
        // bridge.ts tagNativeDevice: the paired device's id after pairing or a restart, null on the pairing screen.
        "setDeviceId" -> {
            onDeviceId(arg.optNullableStringOrEmpty("deviceId"))
            "null"
        }
        "secureSet" -> {
            store.set(arg.getString("key"), arg.optNullableStringOrEmpty("value"))
            "null"
        }
        else -> throw IllegalArgumentException("Unknown method $method")
    }

    /** What a call answers when it failed before reaching a printer. */
    private fun fallback(method: String, e: Exception): String {
        val detail = e.message ?: e.javaClass.simpleName
        return when (method) {
            "capabilities" -> JSONObject().put("shellVersion", shellVersion).put("drivers", JSONArray())
                .put("connections", JSONArray()).put("builtin", JSONObject.NULL).toString()
            "discoverPrinters" -> "[]"
            // A request that cannot be read was never sent to a printer.
            "print", "openDrawer" -> PrintOutcome.Failed(ErrorCodes.INVALID_JOB, detail).toJson().toString()
            "status" -> PrinterStatus.notReady(ErrorCodes.UNKNOWN).toJson().toString()
            else -> "null"
        }
    }

    private suspend fun capabilities(): JSONObject {
        val builtin = drivers.values.firstOrNull { runCatching { it.hasBuiltinPrinter() }.getOrDefault(false) }
        return JSONObject()
            .put("shellVersion", shellVersion)
            .put("drivers", JSONArray(drivers.keys.toList()))
            .put("connections", JSONArray(drivers.values.flatMap { it.connections }.distinct()))
            .put("builtin", builtin?.name ?: JSONObject.NULL)
    }

    private suspend fun discover(arg: JSONObject): JSONArray {
        val driver = drivers[arg.getString("driver")] ?: return JSONArray()
        val connection = arg.getString("connection")
        if (connection !in driver.connections) return JSONArray()
        val timeoutMs = arg.optLong("timeoutMs", 8_000).coerceIn(1_000, 30_000)
        val found: List<DiscoveredPrinter> = withTimeoutOrNull(timeoutMs + 2_000) { driver.discover(connection, timeoutMs) }.orEmpty()
        return JSONArray(found.map { it.toJson() })
    }

    private suspend fun print(arg: JSONObject): PrintOutcome {
        val request = try {
            PrintRequest.fromJson(arg)
        } catch (e: Exception) {
            return PrintOutcome.Failed(ErrorCodes.INVALID_JOB, "Permintaan cetak tidak valid: ${e.message}")
        }
        val driver = drivers[request.target.driver]
            ?: return PrintOutcome.Failed(ErrorCodes.UNSUPPORTED, "Driver ${request.target.driver} tidak tersedia di aplikasi ini.")
        if (request.target.connection !in driver.connections) {
            return PrintOutcome.Failed(ErrorCodes.UNSUPPORTED, "Driver ${driver.name} tidak mendukung sambungan ${request.target.connection}.")
        }
        return lockFor(request.target).withLock {
            // PrintRunner times out on its own; this is the backstop. Once the driver was called, bytes may be out.
            withTimeoutOrNull(PRINT_TIMEOUT_MS + 20_000) { runners.getValue(driver.name).print(request) }
                ?: PrintOutcome.Uncertain(ErrorCodes.TIMEOUT, "Printer tidak menjawab dalam batas waktu.")
        }
    }

    private suspend fun status(target: PrinterTarget): PrinterStatus {
        val runner = runners[target.driver] ?: return PrinterStatus.notReady(ErrorCodes.UNSUPPORTED)
        return lockFor(target).withLock {
            withTimeoutOrNull(30_000) { runner.status(target) } ?: PrinterStatus.notReady(ErrorCodes.TIMEOUT)
        }
    }

    private suspend fun openDrawer(target: PrinterTarget): PrintOutcome {
        val runner = runners[target.driver]
            ?: return PrintOutcome.Failed(ErrorCodes.UNSUPPORTED, "Driver ${target.driver} tidak tersedia di aplikasi ini.")
        return lockFor(target).withLock {
            withTimeoutOrNull(40_000) { runner.openDrawer(target) }
                ?: PrintOutcome.Uncertain(ErrorCodes.TIMEOUT, "Laci kasir tidak menjawab.")
        }
    }

    private fun JSONObject.optNullableStringOrEmpty(key: String): String? =
        if (!has(key) || isNull(key)) null else getString(key)
}
