package id.servana.counter.bridge

import id.servana.counter.printing.Block
import id.servana.counter.printing.DiscoveredPrinter
import id.servana.counter.printing.ErrorCodes
import id.servana.counter.printing.PrinterSession
import id.servana.counter.printing.PrintJob
import id.servana.counter.printing.SendResult
import id.servana.counter.printing.PrinterDriver
import id.servana.counter.printing.PrinterStatus
import id.servana.counter.printing.PrinterTarget
import kotlinx.coroutines.test.runTest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private class RecordingDriver(private val result: SendResult) : PrinterDriver {
    override val name = "escpos"
    override val connections = listOf("lan", "bluetooth", "usb")
    val sent = mutableListOf<PrintJob>()

    override suspend fun discover(connection: String, timeoutMs: Long) =
        listOf(DiscoveredPrinter("escpos", connection, "10.0.0.9:9100", "Printer LAN 10.0.0.9"))

    override suspend fun connect(target: PrinterTarget) = object : PrinterSession {
        override suspend fun status() = PrinterStatus.of(listOf(ErrorCodes.PAPER_NEAR_END))
        override suspend fun send(job: PrintJob): SendResult = result.also { sent += job }
        override suspend fun close() = Unit
    }
}

private class MemoryStore : KeyValueStore {
    val values = mutableMapOf<String, String>()
    override fun get(key: String) = values[key]
    override fun set(key: String, value: String?) {
        if (value == null) values.remove(key) else values[key] = value
    }
}

class NativeBridgeTest {
    private val request = JSONObject()
        .put("driver", "escpos").put("connection", "lan").put("address", "10.0.0.9").put("paperWidthMm", 58)
        .put("copies", 2).put("escpos", "G0AK").put("openDrawer", false)
        .put("acceptUnconfirmed", true)
        .put(
            "blocks",
            JSONArray()
                .put(JSONObject().put("type", "text").put("text", "Halo").put("align", "center").put("bold", true).put("size", "small"))
                .put(JSONObject().put("type", "image").put("width", 8).put("height", 2).put("data", "gP8="))
                .put(JSONObject().put("type", "image").put("width", 7).put("height", 1).put("data", "gA==")),
        )

    @Test
    fun `print passes the decoded job to the driver and returns its outcome`() = runTest {
        val driver = RecordingDriver(SendResult.Confirmed())
        val bridge = NativeBridge("0.1.0", listOf(driver), MemoryStore())
        val result = JSONObject(bridge.handle("print", request))
        assertEquals("printed", result.getString("outcome"))
        assertEquals("paper_near_end", result.getJSONArray("warnings").getString(0))
        assertEquals(2, driver.sent.single().copies)
        assertEquals(3, driver.sent.single().escpos.size)
        assertTrue(driver.sent.single().acceptUnconfirmed)
        // The malformed image (width not a multiple of 8) is left out.
        assertEquals(2, driver.sent.single().blocks.size)
        assertArrayEquals(byteArrayOf(0x80.toByte(), 0xff.toByte()), (driver.sent.single().blocks[1] as Block.Image).data)
    }

    @Test
    fun `a driver the app does not have fails without printing`() = runTest {
        val bridge = NativeBridge("0.1.0", listOf(RecordingDriver(SendResult.Confirmed())), MemoryStore())
        val result = JSONObject(bridge.handle("print", JSONObject(request.toString()).put("driver", "star")))
        assertEquals("failed", result.getString("outcome"))
        assertEquals(ErrorCodes.UNSUPPORTED, result.getString("code"))
    }

    @Test
    fun `an unreadable request fails as invalid_job`() = runTest {
        val bridge = NativeBridge("0.1.0", listOf(RecordingDriver(SendResult.Confirmed())), MemoryStore())
        val result = JSONObject(bridge.handle("print", JSONObject().put("driver", "escpos")))
        assertEquals("failed", result.getString("outcome"))
        assertEquals(ErrorCodes.INVALID_JOB, result.getString("code"))
    }

    @Test
    fun `capabilities list drivers and connections`() = runTest {
        val bridge = NativeBridge("0.1.0", listOf(RecordingDriver(SendResult.Confirmed())), MemoryStore())
        val caps = JSONObject(bridge.handle("capabilities", null))
        assertEquals("0.1.0", caps.getString("shellVersion"))
        assertEquals("escpos", caps.getJSONArray("drivers").getString(0))
        assertEquals(3, caps.getJSONArray("connections").length())
        assertTrue(caps.isNull("builtin"))
    }

    @Test
    fun `status and discovery answer in the contract shape`() = runTest {
        val bridge = NativeBridge("0.1.0", listOf(RecordingDriver(SendResult.Confirmed())), MemoryStore())
        val status = JSONObject(bridge.handle("status", request))
        assertTrue(status.getBoolean("ready"))
        val found = JSONArray(bridge.handle("discoverPrinters", JSONObject().put("driver", "escpos").put("connection", "lan").put("timeoutMs", 3000)))
        assertEquals("10.0.0.9:9100", found.getJSONObject(0).getString("address"))
    }

    @Test
    fun `secure storage round-trips and deletes with null`() = runTest {
        val store = MemoryStore()
        val bridge = NativeBridge("0.1.0", emptyList(), store)
        assertEquals("null", bridge.handle("secureGet", JSONObject().put("key", "servana.counter.device")))
        bridge.handle("secureSet", JSONObject().put("key", "servana.counter.device").put("value", "tok\"en"))
        assertEquals("tok\"en", JSONArray("[" + bridge.handle("secureGet", JSONObject().put("key", "servana.counter.device")) + "]").getString(0))
        bridge.handle("secureSet", JSONObject().put("key", "servana.counter.device").put("value", JSONObject.NULL))
        assertTrue(store.values.isEmpty())
    }

    @Test
    fun `unexpected errors are reported with the method only, and device ids reach telemetry`() = runTest {
        val reports = mutableListOf<Map<String, String>>()
        var deviceId: String? = "unset"
        val bridge = NativeBridge("0.1.0", emptyList(), MemoryStore(), { _, tags -> reports += tags }, { deviceId = it })
        bridge.handle("secureGet", JSONObject())
        assertEquals(listOf(mapOf("bridge_method" to "secureGet")), reports)
        bridge.handle("setDeviceId", JSONObject().put("deviceId", "dev_123"))
        assertEquals("dev_123", deviceId)
    }
}
