package id.servana.counter.printing.escpos

import id.servana.counter.printing.ErrorCodes

/**
 * The few ESC/POS commands the shell adds around the job the web app encoded: real-time status
 * (DLE EOT), the completion request (GS ( H fn 48) and the drawer pulse. Mapping per
 * docs/COUNTER_PRINTING.md, "Generic ESC/POS".
 */
object EscPosProtocol {
    fun statusQuery(n: Int): ByteArray = byteArrayOf(0x10, 0x04, n.toByte())

    /**
     * Every DLE EOT n reply has the fixed bits 1 and 4 set and bits 0 and 7 clear (mask 0x93 = bits
     * 0, 1, 4, 7; expected 0x12 = bits 1 and 4). Other bytes on the line, such as a GS ( H reply, are not
     * status. [A] Per the ESC/POS reference; not yet checked against a real printer's replies.
     */
    fun isStatusByte(b: Int): Boolean = (b and 0x93) == 0x12

    /** Problems in one DLE EOT n reply. */
    fun parseStatus(n: Int, b: Int): List<String> = buildList {
        when (n) {
            1 -> if (b and 0x08 != 0) add(ErrorCodes.PRINTER_OFFLINE)
            2 -> {
                if (b and 0x04 != 0) add(ErrorCodes.COVER_OPEN)
                if (b and 0x20 != 0) add(ErrorCodes.PAPER_OUT)
            }
            3 -> {
                if (b and 0x08 != 0) add(ErrorCodes.CUTTER_ERROR)
                if (b and 0x04 != 0) add(ErrorCodes.MECHANICAL_ERROR)
                if (b and 0x20 != 0) add(ErrorCodes.UNRECOVERABLE_ERROR)
                if (b and 0x40 != 0) add(ErrorCodes.AUTO_RECOVER_ERROR)
            }
            4 -> {
                if (b and 0x60 != 0) add(ErrorCodes.PAPER_OUT)
                else if (b and 0x0C != 0) add(ErrorCodes.PAPER_NEAR_END)
            }
        }
    }

    /**
     * Offline (n=1) is only the summary of the other replies; when a specific cause is known the
     * summary adds nothing, so it is dropped.
     */
    fun combine(problems: List<String>): List<String> {
        val distinct = problems.distinct()
        val causes = distinct.filter { it != ErrorCodes.PRINTER_OFFLINE && it != ErrorCodes.PAPER_NEAR_END }
        return if (causes.isNotEmpty()) distinct - ErrorCodes.PRINTER_OFFLINE else distinct
    }

    /** GS ( H fn 48: the printer answers `37 22 id 00` once everything sent before it has printed. */
    fun completionRequest(id: ByteArray): ByteArray {
        require(id.size == 4)
        return byteArrayOf(0x1d, 0x28, 0x48, 0x06, 0x00, 0x30, 0x30) + id
    }

    fun completionReply(id: ByteArray): ByteArray = byteArrayOf(0x37, 0x22) + id + byteArrayOf(0x00)

    /** Four printable ASCII characters ("0".."9"), as GS ( H requires 0x20–0x7E. */
    fun newJobId(random: kotlin.random.Random = kotlin.random.Random.Default): ByteArray =
        ByteArray(4) { (0x30 + random.nextInt(10)).toByte() }

    /** ESC p 0: pulse drawer pin 2 for 50 ms on, 500 ms off. */
    val DRAWER_PULSE: ByteArray = byteArrayOf(0x1b, 0x70, 0x00, 0x19, 0xfa.toByte())
}

/** Finds a byte pattern in a stream that arrives in pieces. */
class StreamMatcher(private val pattern: ByteArray) {
    private val window = ArrayDeque<Byte>()

    fun feed(bytes: ByteArray): Boolean {
        for (b in bytes) {
            window.addLast(b)
            if (window.size > pattern.size) window.removeFirst()
            if (window.size == pattern.size && window.toByteArray().contentEquals(pattern)) return true
        }
        return false
    }
}
