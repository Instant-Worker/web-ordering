package id.servana.counter.telemetry

import android.content.Context
import id.servana.counter.BuildConfig
import io.sentry.Sentry
import io.sentry.SentryLevel
import io.sentry.android.core.SentryAndroid
import androidx.core.content.edit

/**
 * Native crash, ANR and printer-driver error reporting to Sentry. The WebView UI reports through the
 * web SDK; this covers what happens outside it.
 *
 * Privacy: no default PII, no screenshots, view hierarchy or session replay (the replay module is not
 * even a dependency), and no print payloads, receipt text or bridge arguments are ever attached; they
 * carry customer names. Reports carry only the exception and tags such as driver and connection.
 */
object Telemetry {
    private const val PREFS = "servana_telemetry"
    private const val DEVICE_ID = "device_id"

    @Volatile
    private var enabled = false
    private lateinit var appContext: Context

    /** Starts Sentry when the build has a DSN (-Pservana.sentryDsn); an empty DSN leaves it off. */
    fun init(context: Context) {
        appContext = context.applicationContext
        if (BuildConfig.SENTRY_DSN.isEmpty()) return
        SentryAndroid.init(appContext) { options ->
            options.dsn = BuildConfig.SENTRY_DSN
            options.environment = BuildConfig.BUILD_TYPE
            options.release = "servana-counter@${BuildConfig.VERSION_NAME}+${BuildConfig.VERSION_CODE}"
            options.isSendDefaultPii = false
            options.isAttachScreenshot = false
            options.isAttachViewHierarchy = false
            options.isAnrEnabled = true
            options.isEnableUserInteractionBreadcrumbs = false
            options.setTag("service", "counter")
        }
        enabled = true
        deviceId()?.let { Sentry.setTag(DEVICE_ID, it) }
    }

    /** The paired device's id (not its token), set by the web app once paired; null after unpairing. */
    fun setDeviceId(id: String?) {
        if (!::appContext.isInitialized) return
        appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit {
            if (id == null) remove(DEVICE_ID) else putString(DEVICE_ID, id)
        }
        if (!enabled) return
        if (id == null) Sentry.removeTag(DEVICE_ID) else Sentry.setTag(DEVICE_ID, id)
    }

    private fun deviceId(): String? = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(DEVICE_ID, null)

    /** An unexpected exception the app recovered from. [tags] must never hold job content. */
    fun report(error: Throwable, tags: Map<String, String>) {
        if (!enabled) return
        Sentry.captureException(error) { scope ->
            scope.level = SentryLevel.ERROR
            tags.forEach { (key, value) -> scope.setTag(key, value) }
        }
    }
}
