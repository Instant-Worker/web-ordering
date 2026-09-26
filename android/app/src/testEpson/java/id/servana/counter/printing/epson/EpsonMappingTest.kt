package id.servana.counter.printing.epson

import com.epson.epos2.Epos2CallbackCode
import com.epson.epos2.Epos2Exception
import id.servana.counter.printing.ErrorCodes
import id.servana.counter.printing.PrintOutcome
import id.servana.counter.printing.PrinterTarget
import org.junit.Assert.assertEquals
import org.junit.Test

/** Runs only when the Epson SDK is installed (the source set is added by app/build.gradle.kts). */
class EpsonMappingTest {
    @Test
    fun `SDK constants match the values in docs COUNTER_PRINTING`() {
        assertEquals(0, Epos2CallbackCode.CODE_SUCCESS)
        assertEquals(7, Epos2CallbackCode.CODE_ERR_EMPTY)
        assertEquals(4, Epos2CallbackCode.CODE_ERR_COVER_OPEN)
        assertEquals(32, Epos2CallbackCode.CODE_ERR_WAIT_REMOVAL)
        assertEquals(33, Epos2CallbackCode.CODE_ERR_DEVICE_BUSY)
        assertEquals(35, Epos2CallbackCode.CODE_ERR_CONNECT)
        assertEquals(36, Epos2CallbackCode.CODE_ERR_DISCONNECT)
        assertEquals(2, Epos2Exception.ERR_CONNECT)
        assertEquals(6, Epos2Exception.ERR_PROCESSING)
        assertEquals(255, Epos2Exception.ERR_FAILURE)
    }

    @Test
    fun `success prints, busy fails, paper out mid-job is uncertain`() {
        assertEquals(PrintOutcome.Printed(listOf(ErrorCodes.PAPER_NEAR_END)), EpsonMapping.receive(0, null, listOf(ErrorCodes.PAPER_NEAR_END)))
        assertEquals(ErrorCodes.BUSY, (EpsonMapping.receive(33, null, emptyList()) as PrintOutcome.Failed).code)
        assertEquals(ErrorCodes.PAPER_OUT, (EpsonMapping.receive(7, null, emptyList()) as PrintOutcome.Uncertain).code)
        assertEquals(ErrorCodes.UNKNOWN, (EpsonMapping.receive(999, null, emptyList()) as PrintOutcome.Uncertain).code)
    }

    @Test
    fun `connect exceptions map to their codes`() {
        assertEquals(ErrorCodes.PRINTER_OFFLINE, EpsonMapping.exception(Epos2Exception.ERR_CONNECT))
        assertEquals(ErrorCodes.BUSY, EpsonMapping.exception(Epos2Exception.ERR_IN_USE))
        assertEquals(ErrorCodes.UNKNOWN, EpsonMapping.exception(Epos2Exception.ERR_FAILURE))
    }

    @Test
    fun `addresses become Epos2 targets`() {
        fun target(connection: String, address: String) = EpsonDriver.epsonTarget(PrinterTarget("epson", connection, address, 80))
        assertEquals("TCP:192.168.1.20", target("lan", "192.168.1.20:9100"))
        assertEquals("BT:00:11:22:AA:BB:CC", target("bluetooth", "00:11:22:aa:bb:cc"))
        assertEquals("USB:/dev/bus/usb/001/002", target("usb", "/dev/bus/usb/001/002"))
    }
}
