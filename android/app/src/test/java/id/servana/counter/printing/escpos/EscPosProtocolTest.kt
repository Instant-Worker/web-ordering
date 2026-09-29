package id.servana.counter.printing.escpos

import id.servana.counter.printing.ErrorCodes
import id.servana.counter.printing.decodeBase64
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
        assertEquals("192.168.1.20" to 9100, TcpTransport.parse("192.168.1.20"))
        assertEquals("192.168.1.20" to 9101, TcpTransport.parse("192.168.1.20:9101"))
        assertEquals("printer.local" to 9100, TcpTransport.parse(" printer.local "))
        assertEquals("fe80::1" to 9100, TcpTransport.parse("fe80::1"))
        assertEquals("fe80::1" to 9101, TcpTransport.parse("[fe80::1]:9101"))
    }

    @Test
    fun `a malformed lan address is not read as a host`() {
        for (bad in listOf(
            "", "192.168.1.20:", "192.168.1.20:abc", "192.168.1.20:0", "192.168.1.20:65536", ":9100",
            "192.168.1.20 :9100", "192.168.1.20:9100/x", "[fe80::1", "[fe80::1]9100", "[printer]:9100", "x:y:z",
        )) {
            assertNull("\"$bad\"", TcpTransport.parse(bad))
        }
    }

    @Test
    fun `decodes Base64 as btoa writes it`() {
        assertArrayEquals(byteArrayOf(0x1b, 0x40, 0x0a), decodeBase64("G0AK"))
        assertArrayEquals("hello".toByteArray(), decodeBase64("aGVsbG8="))
        assertArrayEquals(ByteArray(0), decodeBase64(""))
    }
}
