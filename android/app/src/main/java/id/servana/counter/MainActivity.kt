package id.servana.counter

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.core.net.toUri
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import id.servana.counter.bridge.BRIDGE_SHIM
import id.servana.counter.bridge.HOST_OBJECT
import id.servana.counter.bridge.KeyValueStore
import id.servana.counter.bridge.LegacyCallGate
import id.servana.counter.bridge.NativeBridge
import id.servana.counter.bridge.bridgeShim
import id.servana.counter.printing.PermissionGate
import id.servana.counter.printing.PrinterDrivers
import id.servana.counter.storage.SecureStore
import id.servana.counter.telemetry.Telemetry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject

/**
 * The whole app: a full-screen WebView on <server>/counter with window.ServanaCounterNative injected
 * (ADR-022). The bridge is only exposed to the Counter server's origin.
 */
class MainActivity : ComponentActivity() {
    private lateinit var webView: WebView
    private lateinit var errorView: View
    private lateinit var bridge: NativeBridge
    private val legacyGate = LegacyCallGate()

    private val counterUrl: Uri = (BuildConfig.SERVER_URL.trimEnd('/') + "/counter").toUri()
    private val counterOrigin: String = "${counterUrl.scheme}://${counterUrl.encodedAuthority}"

    private val permissionMutex = Mutex()
    private var permissionResult: CompletableDeferred<Boolean>? = null
    private val permissionLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        permissionResult?.complete(granted.values.all { it })
    }

    /** Printing asks for Bluetooth permission here, the first time it needs it. */
    private val permissionGate = PermissionGate { permissions ->
        if (permissions.isEmpty()) return@PermissionGate true
        permissionMutex.withLock {
            val result = CompletableDeferred<Boolean>()
            permissionResult = result
            runOnUiThread { permissionLauncher.launch(permissions.toTypedArray()) }
            result.await()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        val secure = SecureStore(applicationContext)
        bridge = NativeBridge(
            shellVersion = BuildConfig.VERSION_NAME,
            drivers = PrinterDrivers.create(applicationContext, permissionGate),
            store = object : KeyValueStore {
                override fun get(key: String) = secure.get(key)
                override fun set(key: String, value: String?) = secure.set(key, value)
            },
            reporter = { error, tags -> Telemetry.report(error, tags) },
            onDeviceId = Telemetry::setDeviceId,
        )

        webView = CounterWebView(this)
        errorView = buildErrorView()
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
            addView(webView, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.MATCH_PARENT))
            addView(errorView, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.MATCH_PARENT))
        }
        setContentView(root)
        // Android 15+ draws apps edge to edge: keep Counter clear of the status bar, the navigation bar,
        // a display cutout and the keyboard (adjustResize no longer does this for us).
        WindowCompat.getInsetsController(window, root).isAppearanceLightStatusBars = true
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboard.bottom))
            WindowInsetsCompat.CONSUMED
        }

        configureWebView()
        keepRunningInBackground()
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack() else moveTaskToBack(true)
            }
        })
        if (savedInstanceState == null || webView.restoreState(savedInstanceState) == null) webView.loadUrl(counterUrl.toString())
    }

    /**
     * Orders and printing continue with the screen off or locked: a foreground service holds the CPU and
     * Wi-Fi awake, the WebView's renderer stays important while hidden, and (once) Android is asked to
     * leave the app out of battery optimisation. Notifications are needed for the service's notice.
     */
    private fun keepRunningInBackground() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            KeepAliveService.start(this)
        }
        val power = getSystemService(PowerManager::class.java)
        val prefs = getSharedPreferences("servana_shell", MODE_PRIVATE)
        if (power != null && !power.isIgnoringBatteryOptimizations(packageName) && !prefs.getBoolean("asked_battery", false)) {
            prefs.edit { putBoolean("asked_battery", true) }
            @SuppressLint("BatteryLife")
            val ask = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, "package:$packageName".toUri())
            runCatching { startActivity(ask) }
        }
    }

    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        // The service runs either way; without the permission its notice is just not shown.
        KeepAliveService.start(this)
    }

    @SuppressLint("SetJavaScriptEnabled", "RequiresFeature")
    private fun configureWebView() {
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString = "$userAgentString ServanaCounter/${BuildConfig.VERSION_NAME}"
        }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)

        val originRules = setOf(counterOrigin)
        val legacy = !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
        if (!legacy) {
            WebViewCompat.addWebMessageListener(webView, HOST_OBJECT, originRules) { _, message, _, isMainFrame, reply ->
                val data = message.data
                if (isMainFrame && data != null) answer(data) { reply.postMessage(it) }
            }
        } else {
            // WebView older than 83: the interface is visible to every frame, iframes of other origins
            // included, so each call must carry the token only the Counter main frame's shim holds.
            webView.addJavascriptInterface(LegacyHost(), HOST_OBJECT)
        }
        // The legacy shim carries a per-page token, so it is always evaluated at page start instead.
        val documentStartShim = !legacy && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        if (documentStartShim) {
            WebViewCompat.addDocumentStartJavaScript(webView, BRIDGE_SHIM, originRules)
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if ("${url.scheme}://${url.encodedAuthority}" == counterOrigin) return false
                // Links away from Counter (help pages, payment receipts) open in the browser.
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, url)) }
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                errorView.visibility = View.GONE
                webView.visibility = View.VISIBLE
                if (legacy) legacyGate.revoke()
                if (!documentStartShim && isCounter(url)) {
                    // evaluateJavascript runs in the main frame only, so no iframe gets the legacy token.
                    view.evaluateJavascript(if (legacy) bridgeShim(legacyGate.issue()) else BRIDGE_SHIM, null)
                }
            }

            override fun onPageFinished(view: WebView, url: String?) {
                // The onPageStarted injection can land in the outgoing document, leaving the new page without
                // a bridge. Inject again, main frame only as before, with the token issued at page start (not a
                // new one, which would break a shim that did land); the shim does nothing where it already ran.
                if (!documentStartShim && isCounter(url)) {
                    view.evaluateJavascript(if (legacy) bridgeShim(legacyGate.current() ?: legacyGate.issue()) else BRIDGE_SHIM, null)
                }
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                // Counter works offline through its service worker; only show the error when the page itself failed.
                if (request.isForMainFrame) {
                    webView.visibility = View.GONE
                    errorView.visibility = View.VISIBLE
                }
            }
        }
    }

    private fun isCounter(url: String?): Boolean {
        val uri = url?.toUri() ?: return false
        return "${uri.scheme}://${uri.encodedAuthority}" == counterOrigin
    }

    /** Runs one bridge call and posts `{id, result}` back. */
    private fun answer(data: String, post: (String) -> Unit) {
        val call = runCatching { JSONObject(data) }.getOrNull() ?: return
        answer(call, post)
    }

    private fun answer(call: JSONObject, post: (String) -> Unit) {
        val id = call.opt("id")
        val method = call.optString("method")
        val arg = call.optJSONObject("arg")
        lifecycleScope.launch {
            val result = bridge.handle(method, arg)
            post("{\"id\":${JSONObject.wrap(id)},\"result\":$result}")
        }
    }

    /**
     * The JavascriptInterface for WebView before 83. webView.url is the main frame's, so it cannot tell an
     * iframe's call from the page's: a call is only answered when it carries the token [legacyGate] gave
     * the Counter main frame's shim at page start (see [LegacyCallGate]); anything else is dropped.
     */
    private inner class LegacyHost {
        @JavascriptInterface
        fun postMessage(data: String) {
            runOnUiThread {
                if (!isCounter(webView.url)) return@runOnUiThread
                val call = runCatching { JSONObject(data) }.getOrNull() ?: return@runOnUiThread
                if (!legacyGate.accepts(call)) return@runOnUiThread
                answer(call) { reply ->
                    webView.evaluateJavascript("window.__servanaNativeReply && window.__servanaNativeReply(${JSONObject.quote(reply)})", null)
                }
            }
        }
    }

    private fun buildErrorView(): View = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        visibility = View.GONE
        val pad = (24 * resources.displayMetrics.density).toInt()
        setPadding(pad, pad, pad, pad)
        gravity = android.view.Gravity.CENTER
        addView(TextView(context).apply {
            setText(R.string.offline_title)
            textSize = 20f
        })
        addView(TextView(context).apply {
            setText(R.string.offline_body)
            textSize = 16f
            setPadding(0, pad / 2, 0, pad)
        })
        addView(Button(context).apply {
            setText(R.string.retry)
            setOnClickListener { webView.loadUrl(counterUrl.toString()) }
        })
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
    }

    // No webView.onPause(): it would stop the page's timers and socket work while the screen is off, and
    // Counter must keep taking orders and printing then (KeepAliveService keeps the process running).

    override fun onDestroy() {
        if (isFinishing) KeepAliveService.stop(this)
        webView.destroy()
        super.onDestroy()
    }
}
