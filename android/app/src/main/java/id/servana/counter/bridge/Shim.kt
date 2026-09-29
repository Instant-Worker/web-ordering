package id.servana.counter.bridge

import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * Defines window.ServanaCounterNative on the Counter page. Each method posts {id, method, arg, token}
 * to the native host object and resolves when the host answers {id, result}. The host object is either
 * the one androidx.webkit injects for addWebMessageListener (only into the Counter origin; token is
 * null), or, on WebView versions without it, a JavascriptInterface whose answers arrive through
 * window.__servanaNativeReply and whose calls must carry the token [LegacyCallGate] issued.
 */
internal const val HOST_OBJECT = "ServanaCounterHost"

/** The shim for the addWebMessageListener path, where the WebView itself limits who can call. */
internal val BRIDGE_SHIM: String = bridgeShim(null)

/** [token] is null or lowercase hex, as [LegacyCallGate.issue] makes it; it is written into the script as is. */
internal fun bridgeShim(token: String?): String {
    require(token == null || token.matches(Regex("[0-9a-f]+"))) { "token must be hex" }
    val tokenLiteral = if (token == null) "null" else "\"$token\""
    return """
(function () {
  if (window.ServanaCounterNative || !window.$HOST_OBJECT) return;
  var host = window.$HOST_OBJECT;
  var token = $tokenLiteral;
  var pending = {};
  var next = 0;
  function receive(data) {
    var message = JSON.parse(data);
    var resolve = pending[message.id];
    if (!resolve) return;
    delete pending[message.id];
    resolve(message.result);
  }
  window.__servanaNativeReply = receive;
  host.onmessage = function (event) { receive(event.data); };
  function call(method, arg) {
    return new Promise(function (resolve) {
      var id = ++next;
      pending[id] = resolve;
      host.postMessage(JSON.stringify({ id: id, method: method, arg: arg === undefined ? null : arg, token: token }));
    });
  }
  window.ServanaCounterNative = Object.freeze({
    capabilities: function () { return call("capabilities"); },
    discoverPrinters: function (input) { return call("discoverPrinters", input); },
    print: function (request) { return call("print", request); },
    status: function (target) { return call("status", target); },
    openDrawer: function (target) { return call("openDrawer", target); },
    secureGet: function (key) { return call("secureGet", { key: key }); },
    secureSet: function (key, value) { return call("secureSet", { key: key, value: value === undefined ? null : value }); },
    setDeviceId: function (deviceId) { return call("setDeviceId", { deviceId: deviceId === undefined ? null : deviceId }); }
  });
  window.dispatchEvent(new Event("servana-native-ready"));
})();
""".trimIndent()
}

/**
 * The origin proof for the JavascriptInterface fallback (WebView before 83). That interface is injected
 * into every frame, iframes of other origins included, and the host cannot tell which frame called:
 * webView.url is only the main frame's. So each Counter page load gets a fresh random token, written into
 * the shim MainActivity evaluates in the main frame (evaluateJavascript never runs in an iframe). The
 * token lives in the shim's closure, which a frame of another origin cannot read, and a call without it
 * is dropped unanswered: no secure storage, printing, drawer or any other method.
 */
class LegacyCallGate(private val random: SecureRandom = SecureRandom()) {
    @Volatile
    private var token: String? = null

    /** A new token for the page that is starting; the previous page's token stops working. */
    fun issue(): String {
        val bytes = ByteArray(32).also(random::nextBytes)
        return bytes.joinToString("") { "%02x".format(it.toInt() and 0xff) }.also { token = it }
    }

    /** The token of the page now loading or loaded, to inject the shim again without retiring it. */
    fun current(): String? = token

    /** No page may call, e.g. while the main frame is not on the Counter origin. */
    fun revoke() {
        token = null
    }

    fun accepts(call: JSONObject): Boolean {
        val expected = token ?: return false
        if (!call.has("token") || call.isNull("token")) return false
        return MessageDigest.isEqual(call.optString("token").toByteArray(), expected.toByteArray())
    }
}
