package id.servana.counter.printing

import org.json.JSONArray
import org.json.JSONObject

/*
 * Kotlin side of the contract in src/lib/printing/bridge.ts (ADR-022). Field names and string values
 * match the TypeScript types exactly, because they cross the bridge as JSON.
 */

object Drivers {
    const val ESCPOS = "escpos"
    const val SUNMI = "sunmi"
    const val EPSON = "epson"
    const val STAR = "star"
    const val IMIN = "imin"
}

object Connections {
    const val BLUETOOTH = "bluetooth"
    const val LAN = "lan"
    const val USB = "usb"
    const val SUNMI_BUILTIN = "sunmi_builtin"
    const val IMIN_BUILTIN = "imin_builtin"
}

/** The codes in src/lib/printing/errors.ts. */
object ErrorCodes {
    const val PRINTER_OFFLINE = "printer_offline"
    const val NOT_FOUND = "not_found"
    const val BUSY = "busy"
    const val TIMEOUT = "timeout"
    const val DISCONNECTED = "disconnected"
    const val SERVICE_DISCONNECTED = "service_disconnected"
    const val BLUETOOTH_OFF = "bluetooth_off"
    const val PERMISSION_DENIED = "permission_denied"
    const val PAPER_OUT = "paper_out"
    const val PAPER_NEAR_END = "paper_near_end"
    const val COVER_OPEN = "cover_open"
    const val CUTTER_ERROR = "cutter_error"
    const val OVERHEATED = "overheated"
    const val MECHANICAL_ERROR = "mechanical_error"
    const val AUTO_RECOVER_ERROR = "auto_recover_error"
    const val UNRECOVERABLE_ERROR = "unrecoverable_error"
    const val BATTERY_LOW = "battery_low"
    const val WAIT_REMOVAL = "wait_removal"
    const val BAD_RESPONSE = "bad_response"
    const val MEMORY = "memory"
    const val UNSUPPORTED = "unsupported"
    const val INVALID_JOB = "invalid_job"

    /** The printer's saved address cannot be read (a typo in Studio); fixing it in Studio is the only cure. */
    const val INVALID_ADDRESS = "invalid_address"

    /** Every byte was written but the printer cannot confirm, and the store did not accept that as printed. */
    const val UNCONFIRMED = "unconfirmed"
    const val UNKNOWN = "unknown"

    /** Problems that still let the printer print; everything else means "not ready". */
    val WARNINGS = setOf(PAPER_NEAR_END)
}

data class PrinterTarget(
    val driver: String,
    val connection: String,
    /** MAC for Bluetooth, host:port for LAN, the USB device name; null for built-in printers. */
    val address: String?,
    val paperWidthMm: Int,
) {
    companion object {
        fun fromJson(json: JSONObject) = PrinterTarget(
            driver = json.getString("driver"),
            connection = json.getString("connection"),
            address = json.optNullableString("address"),
            paperWidthMm = if (json.optInt("paperWidthMm", 80) >= 80) 80 else 58,
        )
    }
}

/** A print call from the web app: where to print, and what. */
data class PrintRequest(val target: PrinterTarget, val job: PrintJob) {
    companion object {
        fun fromJson(json: JSONObject): PrintRequest {
            val blocks = json.optJSONArray("blocks") ?: JSONArray()
            return PrintRequest(
                target = PrinterTarget.fromJson(json),
                job = PrintJob(
                    copies = json.optInt("copies", 1).coerceIn(1, 5),
                    escpos = decodeBase64(json.getString("escpos")),
                    blocks = (0 until blocks.length()).mapNotNull { Block.fromJson(blocks.getJSONObject(it)) },
                    openDrawer = json.optBoolean("openDrawer", false),
                    acceptUnconfirmed = json.optBoolean("acceptUnconfirmed", false),
                ),
            )
        }
    }
}

/** A layout block from src/lib/printing/layout.ts, for SDKs that build their own commands (Star). */
sealed class Block {
    data class Text(val text: String, val align: String, val bold: Boolean, val size: String) : Block()
    data class Rule(val char: String) : Block()
    data class Qr(val data: String, val moduleSize: Int) : Block()

    /** One-colour bitmap: [width] dots (a multiple of 8), rows packed 8 dots a byte, MSB first, 1 = black. */
    class Image(val width: Int, val height: Int, val data: ByteArray) : Block()
    data class Feed(val lines: Int) : Block()
    data object Cut : Block()

    companion object {
        fun fromJson(json: JSONObject): Block? = when (json.optString("type")) {
            "text" -> Text(json.optString("text"), json.optString("align", "left"), json.optBoolean("bold"), json.optString("size", "normal"))
            "rule" -> Rule(json.optString("char", "-"))
            "qr" -> Qr(json.optString("data"), json.optInt("moduleSize", 6))
            "image" -> {
                val width = json.optInt("width")
                val height = json.optInt("height")
                val data = runCatching { decodeBase64(json.optString("data")) }.getOrNull()
                // A malformed image is left out, as a driver that cannot print images would.
                if (width > 0 && width % 8 == 0 && height > 0 && data != null && data.size == width / 8 * height) Image(width, height, data) else null
            }
            "feed" -> Feed(json.optInt("lines", 1))
            "cut" -> Cut
            else -> null
        }
    }
}

/** What happened to one print. See docs/COUNTER_PRINTING.md, "The one rule". */
sealed class PrintOutcome {
    data class Printed(val warnings: List<String> = emptyList()) : PrintOutcome()

    /** Nothing reached the paper. */
    data class Failed(val code: String, val detail: String) : PrintOutcome()

    /** Bytes may have reached the printer without a confirmation. */
    data class Uncertain(val code: String, val detail: String) : PrintOutcome()

    fun toJson(): JSONObject = when (this) {
        is Printed -> JSONObject().put("outcome", "printed").put("warnings", JSONArray(warnings))
        is Failed -> JSONObject().put("outcome", "failed").put("code", code).put("detail", detail)
        is Uncertain -> JSONObject().put("outcome", "uncertain").put("code", code).put("detail", detail)
    }
}

data class PrinterStatus(
    val ready: Boolean,
    val problems: List<String>,
    /** Why, in words the cashier can act on (e.g. the bad address and an example); null when the code says it all. */
    val detail: String? = null,
) {
    /** The first problem that stops printing, if any. */
    val blocking: String? get() = problems.firstOrNull { it !in ErrorCodes.WARNINGS }
    val warnings: List<String> get() = problems.filter { it in ErrorCodes.WARNINGS }

    /** `detail` is left out when null, as older web apps expect only ready and problems. */
    fun toJson(): JSONObject = JSONObject().put("ready", ready).put("problems", JSONArray(problems))
        .apply { if (!detail.isNullOrEmpty()) put("detail", detail) }

    companion object {
        fun of(problems: List<String>) = PrinterStatus(problems.none { it !in ErrorCodes.WARNINGS }, problems.distinct())
        fun notReady(code: String, detail: String? = null) = PrinterStatus(false, listOf(code), detail?.takeIf { it.isNotEmpty() })
    }
}

data class DiscoveredPrinter(val driver: String, val connection: String, val address: String?, val name: String) {
    fun toJson(): JSONObject = JSONObject()
        .put("driver", driver)
        .put("connection", connection)
        .put("address", address ?: JSONObject.NULL)
        .put("name", name)
}

internal fun JSONObject.optNullableString(key: String): String? =
    if (!has(key) || isNull(key)) null else getString(key).takeIf { it.isNotEmpty() }

private const val BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

/**
 * Standard Base64 with padding, as toBase64 in escpos.ts writes it. Own code because java.util.Base64
 * needs API 26 and android.util.Base64 is unavailable in JVM unit tests.
 */
fun decodeBase64(input: String): ByteArray {
    val clean = input.filter { !it.isWhitespace() }.trimEnd('=')
    val out = java.io.ByteArrayOutputStream(clean.length * 3 / 4)
    var buffer = 0
    var bits = 0
    for (c in clean) {
        val value = BASE64_ALPHABET.indexOf(c)
        require(value >= 0) { "Invalid Base64 character" }
        buffer = (buffer shl 6) or value
        bits += 6
        if (bits >= 8) {
            bits -= 8
            out.write((buffer shr bits) and 0xff)
        }
    }
    return out.toByteArray()
}
