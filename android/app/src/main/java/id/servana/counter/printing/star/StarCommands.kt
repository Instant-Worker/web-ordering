package id.servana.counter.printing.star

import android.graphics.Bitmap
import android.graphics.Color
import com.starmicronics.stario10.starxpandcommand.DocumentBuilder
import com.starmicronics.stario10.starxpandcommand.DrawerBuilder
import com.starmicronics.stario10.starxpandcommand.MagnificationParameter
import com.starmicronics.stario10.starxpandcommand.PrinterBuilder
import com.starmicronics.stario10.starxpandcommand.StarXpandCommandBuilder
import com.starmicronics.stario10.starxpandcommand.drawer.OpenParameter
import com.starmicronics.stario10.starxpandcommand.printer.Alignment
import com.starmicronics.stario10.starxpandcommand.printer.CutType
import com.starmicronics.stario10.starxpandcommand.printer.FontType
import com.starmicronics.stario10.starxpandcommand.printer.ImageParameter
import com.starmicronics.stario10.starxpandcommand.printer.QRCodeLevel
import com.starmicronics.stario10.starxpandcommand.printer.QRCodeParameter
import id.servana.counter.printing.Block
import id.servana.counter.printing.Connections

/** StarXpand commands from the layout blocks (src/lib/printing/layout.ts), so Star prints the same ticket. */
object StarCommands {
    /** Characters per line in Font A: 32 on 58 mm paper, 48 on 80 mm, as layout.ts assumes. */
    private fun columns(paperWidthMm: Int) = if (paperWidthMm >= 80) 48 else 32

    fun build(blocks: List<Block>, paperWidthMm: Int, copies: Int, openDrawer: Boolean): String {
        val document = DocumentBuilder()
        if (openDrawer) document.addDrawer(DrawerBuilder().actionOpen(OpenParameter()))
        repeat(copies.coerceIn(1, 5)) {
            val printer = PrinterBuilder()
            for (block in blocks) addBlock(printer, block, paperWidthMm)
            document.addPrinter(printer)
        }
        return StarXpandCommandBuilder().addDocument(document).getCommands()
    }

    fun drawer(): String = StarXpandCommandBuilder()
        .addDocument(DocumentBuilder().addDrawer(DrawerBuilder().actionOpen(OpenParameter())))
        .getCommands()

    private fun addBlock(printer: PrinterBuilder, block: Block, paperWidthMm: Int) {
        when (block) {
            is Block.Text -> printer.add(
                PrinterBuilder()
                    .styleAlignment(alignment(block.align))
                    .styleBold(block.bold)
                    .styleFont(if (block.size == "small") FontType.B else FontType.A)
                    .styleMagnification(magnification(block.size))
                    .actionPrintText(block.text + "\n"),
            )
            is Block.Image -> printer.add(
                PrinterBuilder()
                    .styleAlignment(Alignment.Center)
                    .actionPrintImage(ImageParameter(bitmap(block), block.width)),
            )
            is Block.Rule -> printer.actionPrintText(block.char.take(1).repeat(columns(paperWidthMm)) + "\n")
            is Block.Qr -> printer.add(
                PrinterBuilder()
                    .styleAlignment(Alignment.Center)
                    .actionPrintQRCode(QRCodeParameter(block.data).setLevel(QRCodeLevel.M).setCellSize(block.moduleSize.coerceIn(1, 16))),
            )
            is Block.Feed -> printer.actionFeedLine(block.lines.coerceIn(1, 20))
            Block.Cut -> printer.actionCut(CutType.Partial)
        }
    }

    /** The packed one-colour rows as a black-on-white bitmap. */
    private fun bitmap(image: Block.Image): Bitmap {
        val rowBytes = image.width / 8
        val pixels = IntArray(image.width * image.height) { i ->
            val x = i % image.width
            val y = i / image.width
            val bit = (image.data[y * rowBytes + x / 8].toInt() shr (7 - x % 8)) and 1
            if (bit == 1) Color.BLACK else Color.WHITE
        }
        return Bitmap.createBitmap(pixels, image.width, image.height, Bitmap.Config.ARGB_8888)
    }

    private fun alignment(align: String) = when (align) {
        "center" -> Alignment.Center
        "right" -> Alignment.Right
        else -> Alignment.Left
    }

    /** layout.ts sizes: small is Font B at normal size, tall doubles the height, large doubles both. */
    private fun magnification(size: String) = when (size) {
        "tall" -> MagnificationParameter(1, 2)
        "large" -> MagnificationParameter(2, 2)
        else -> MagnificationParameter(1, 1)
    }

    /**
     * StarXpand identifiers: an IP or MAC for LAN (the port in "host:9100" is not used), a MAC for
     * Bluetooth, the serial or USB identifier as discovered for USB.
     */
    fun identifier(connection: String, address: String): String =
        if (connection == Connections.LAN && address.count { it == ':' } == 1) address.substringBefore(':') else address
}
