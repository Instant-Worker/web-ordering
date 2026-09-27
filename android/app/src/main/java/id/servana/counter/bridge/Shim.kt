package id.servana.counter.bridge

/**
 * Defines window.ServanaCounterNative on the Counter page. Each method posts {id, method, arg} to the
 * native host object and resolves when the host answers {id, result}. The host object is either the
 * one androidx.webkit injects for addWebMessageListener (only into the Counter origin), or, on WebView
 * versions without it, a JavascriptInterface whose answers arrive through window.__servanaNativeReply.
 */
internal const val HOST_OBJECT = "ServanaCounterHost"

internal val BRIDGE_SHIM = """
(function () {
  if (window.ServanaCounterNative || !window.$HOST_OBJECT) return;
  var host = window.$HOST_OBJECT;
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
      host.postMessage(JSON.stringify({ id: id, method: method, arg: arg === undefined ? null : arg }));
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
