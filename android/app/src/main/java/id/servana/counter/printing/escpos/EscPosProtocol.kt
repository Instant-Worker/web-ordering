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
     * 0, 1, 4, 7; expected 0x12 = bits 1 and 4). The shape alone is not proof: the ASCII digits '2' and
     * '6' in a GS ( H answer match it too, so EscPosJob drains old input first and [StatusFilter] skips
     * GS ( H answers. [A] Per the ESC/POS reference; not yet checked against a real printer's replies.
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

/**
 * Picks DLE EOT replies out of input that arrives in pieces. A GS ( H answer (`37 22 id id id id 00`) is
 * skipped whole, because its ASCII id digits '2' (0x32) and '6' (0x36) pass [EscPosProtocol.isStatusByte];
 * the same values sent on their own are real status (e.g. 0x32 is "paper out" for n=2) and are kept.
 */
class StatusFilter {
    private var afterMarker = false
    private var skip = 0

    /** The last status byte in [bytes], or null. */
    fun lastStatus(bytes: ByteArray): Int? {
        var found: Int? = null
        for (raw in bytes) {
            val b = raw.toInt() and 0xff
            when {
                skip > 0 -> skip--
                afterMarker && b == 0x22 -> {
                    afterMarker = false
                    skip = 5 // four id bytes and the NUL
                }
                else -> {
                    afterMarker = b == 0x37
                    if (EscPosProtocol.isStatusByte(b)) found = b
                }
            }
        }
        return found
    }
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
