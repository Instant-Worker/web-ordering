package id.servana.counter.printing.escpos

import id.servana.counter.printing.ErrorCodes
import id.servana.counter.printing.decodeBase64
import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EscPosProtocolTest {
    @Test
    fun `status bytes follow the DLE EOT format`() {
        assertTrue(EscPosProtocol.isStatusByte(0x12))
        assertTrue(EscPosProtocol.isStatusByte(0x16))
        assertFalse(EscPosProtocol.isStatusByte(0x37))
        assertFalse(EscPosProtocol.isStatusByte(0x00))
    }

    @Test
    fun `status bytes need bits 1 and 4 set and bits 0 and 7 clear`() {
        // The variable bits (2, 3, 5, 6) may take any value.
        for (variable in listOf(0x00, 0x04, 0x08, 0x20, 0x40, 0x6c)) assertTrue(EscPosProtocol.isStatusByte(0x12 or variable))
        assertFalse(EscPosProtocol.isStatusByte(0x02)) // bit 4 clear
        assertFalse(EscPosProtocol.isStatusByte(0x10)) // bit 1 clear
        assertFalse(EscPosProtocol.isStatusByte(0x13)) // bit 0 set
        assertFalse(EscPosProtocol.isStatusByte(0x92)) // bit 7 set
    }

    @Test
    fun `maps each DLE EOT bit to its code`() {
        assertEquals(listOf(ErrorCodes.PRINTER_OFFLINE), EscPosProtocol.parseStatus(1, 0x1e))
        assertEquals(listOf(ErrorCodes.COVER_OPEN, ErrorCodes.PAPER_OUT), EscPosProtocol.parseStatus(2, 0x36))
        assertEquals(listOf(ErrorCodes.CUTTER_ERROR), EscPosProtocol.parseStatus(3, 0x1a))
        assertEquals(listOf(ErrorCodes.PAPER_OUT), EscPosProtocol.parseStatus(4, 0x72))
        assertEquals(listOf(ErrorCodes.PAPER_NEAR_END), EscPosProtocol.parseStatus(4, 0x1e))
    }

    @Test
    fun `offline is dropped when a cause is known`() {
        assertEquals(listOf(ErrorCodes.PAPER_OUT), EscPosProtocol.combine(listOf(ErrorCodes.PRINTER_OFFLINE, ErrorCodes.PAPER_OUT)))
        assertEquals(listOf(ErrorCodes.PRINTER_OFFLINE), EscPosProtocol.combine(listOf(ErrorCodes.PRINTER_OFFLINE)))
    }

    @Test
    fun `matcher finds the completion reply across reads and among other bytes`() {
        val id = "0042".toByteArray()
        val matcher = StreamMatcher(EscPosProtocol.completionReply(id))
        assertFalse(matcher.feed(byteArrayOf(0x14, 0x00, 0x37, 0x22)))
        assertFalse(matcher.feed("004".toByteArray()))
        assertTrue(matcher.feed(byteArrayOf('2'.code.toByte(), 0x00)))
    }

    @Test
    fun `lan addresses default to port 9100`() {
        assertEquals("192.168.1.50" to 9100, TcpTransport.parse("192.168.1.50"))
        assertEquals("192.168.1.50" to 9101, TcpTransport.parse(" 192.168.1.50:9101 "))
        assertEquals("printer-dapur.local" to 9100, TcpTransport.parse("printer-dapur.local"))
        assertEquals("10.0.0.2" to 80, TcpTransport.parse("10.0.0.2:00080"))
    }

    /**
     * tests/fixtures/lan-printer-addresses.json is also read by tests/printing-rules.test.ts: an address
     * Studio saved must parse here, and one Studio refuses must not. Unit tests run from android/app.
     */
    @Test
    fun `lan addresses follow the rules Studio saves them by`() {
        val fixture = JSONObject(File("../../tests/fixtures/lan-printer-addresses.json").readText())
        fun list(name: String) = fixture.getJSONArray(name).let { array -> List(array.length()) { array.getString(it) } }
        val good = list("good")
        val bad = list("bad")
        assertTrue("fixture lists are empty", good.isNotEmpty() && bad.isNotEmpty())
        for (address in good) assertNotNull("\"$address\"", TcpTransport.parse(address))
        for (address in bad) assertNull("\"$address\"", TcpTransport.parse(address))
    }

    @Test
    fun `decodes Base64 as btoa writes it`() {
        assertArrayEquals(byteArrayOf(0x1b, 0x40, 0x0a), decodeBase64("G0AK"))
        assertArrayEquals("hello".toByteArray(), decodeBase64("aGVsbG8="))
        assertArrayEquals(ByteArray(0), decodeBase64(""))
    }
}
