package id.servana.counter.printing.epson

import android.content.Context
import id.servana.counter.printing.PermissionGate
import id.servana.counter.printing.PrinterDriver

/** Built with -Pservana.withoutEpson=true: the epson driver is not offered. */
object EpsonDrivers {
    @Suppress("UNUSED_PARAMETER")
    fun create(context: Context, permissions: PermissionGate): PrinterDriver? = null
}
