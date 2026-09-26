package id.servana.counter.printing

/** A failure with its contract code, thrown inside drivers and turned into an outcome at their edge. */
class PrinterException(val code: String, message: String, cause: Throwable? = null) : Exception(message, cause)

/** Asks the cashier for Android permissions through the activity; answers false when refused. */
fun interface PermissionGate {
    suspend fun request(permissions: List<String>): Boolean
}
