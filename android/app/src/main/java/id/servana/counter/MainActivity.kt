package id.servana.counter

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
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
import id.servana.counter.bridge.NativeBridge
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

        webView = WebView(this)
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
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack() else moveTaskToBack(true)
            }
        })
        if (savedInstanceState == null || webView.restoreState(savedInstanceState) == null) webView.loadUrl(counterUrl.toString())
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
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(webView, HOST_OBJECT, originRules) { _, message, _, isMainFrame, reply ->
                val data = message.data
                if (isMainFrame && data != null) answer(data) { reply.postMessage(it) }
            }
        } else {
            // WebView older than 83: the interface is visible to every page, so each call checks the origin.
            webView.addJavascriptInterface(LegacyHost(), HOST_OBJECT)
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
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
                if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) && isCounter(url)) {
                    view.evaluateJavascript(BRIDGE_SHIM, null)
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
        val id = call.opt("id")
        val method = call.optString("method")
        val arg = call.optJSONObject("arg")
        lifecycleScope.launch {
            val result = bridge.handle(method, arg)
            post("{\"id\":${JSONObject.wrap(id)},\"result\":$result}")
        }
    }

    private inner class LegacyHost {
        @JavascriptInterface
        fun postMessage(data: String) {
            runOnUiThread {
                if (!isCounter(webView.url)) return@runOnUiThread
                answer(data) { reply ->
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

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }
}
