package id.servana.counter.printing

import android.content.Context
import android.os.Build
import id.servana.counter.printing.epson.EpsonDrivers
import id.servana.counter.printing.escpos.EscPosDriver
import id.servana.counter.printing.imin.IminDriver
import id.servana.counter.printing.star.StarDriver
import id.servana.counter.printing.sunmi.SunmiDriver

/**
 * The drivers this device can use. Epson is left out when the app was built without its SDK, Star
 * below Android 8 (StarXpand's minimum).
 */
object PrinterDrivers {
    fun create(context: Context, permissions: PermissionGate): List<PrinterDriver> = listOfNotNull(
        EscPosDriver(context, permissions),
        SunmiDriver(context),
        EpsonDrivers.create(context, permissions),
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) StarDriver(context, permissions) else null,
        IminDriver(context),
    )
}
