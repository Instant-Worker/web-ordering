package id.servana.counter

import android.content.Context
import android.view.View
import android.webkit.WebView

/**
 * A WebView that stays "visible" to its page when the screen is off or the app is behind the lock
 * screen. A hidden WebView lets Chromium throttle and freeze the page, which would hold back guest
 * orders and printing until someone wakes the tablet; Counter must keep working (KeepAliveService).
 */
class CounterWebView(context: Context) : WebView(context) {
    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(View.VISIBLE)
    }
}
