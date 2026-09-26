package id.servana.counter.printing

/** A failure with its contract code, thrown inside drivers and turned into an outcome at their edge. */
class PrinterException(val code: String, message: String, cause: Throwable? = null) : Exception(message, cause)

/** Asks the cashier for Android permissions through the activity; answers false when refused. */
fun interface PermissionGate {
    suspend fun request(permissions: List<String>): Boolean
}

/**
 * Where unexpected exceptions go (Sentry in the app, nothing in tests). Tags name the driver, the
 * connection or the bridge method; never the job content, which carries customer names.
 */
fun interface ErrorReporter {
    fun report(error: Throwable, tags: Map<String, String>)

    companion object {
        val NONE = ErrorReporter { _, _ -> }
    }
}
