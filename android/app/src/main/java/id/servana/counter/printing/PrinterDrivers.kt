package id.servana.counter.printing

import android.content.Context
import id.servana.counter.printing.epson.EpsonDrivers
import id.servana.counter.printing.escpos.EscPosDriver

/** The drivers this build carries. Epson is left out when the app was built without its SDK. */
object PrinterDrivers {
    fun create(context: Context, permissions: PermissionGate): List<PrinterDriver> = listOfNotNull(
        EscPosDriver(context, permissions),
        EpsonDrivers.create(context, permissions),
    )
}
