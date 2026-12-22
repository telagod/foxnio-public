package dev.foxnio.client

import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.view.View
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.IOException
import kotlin.math.roundToInt
import org.json.JSONException
import org.json.JSONObject

class MainActivity : TauriActivity() {
    override val handleBackNavigation = true
    private var webSettings: WebSettings? = null

    // The system grants access to the single document chosen by the user.
    private var pendingImage: Pair<ByteArray, JavaScriptReplyProxy>? = null
    private val saveDocument = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val (image, reply) = pendingImage ?: return@registerForActivityResult
        pendingImage = null
        val uri = result.data?.data
        if (result.resultCode != RESULT_OK || uri == null) {
            reply.postMessage("cancelled")
            return@registerForActivityResult
        }
        Thread {
            val status = try {
                val stream = contentResolver.openOutputStream(uri, "wt") ?: throw IOException("Cannot open document")
                stream.use { it.write(image) }
                "saved"
            } catch (_: IOException) {
                "failed"
            } catch (_: SecurityException) {
                "failed"
            }
            runOnUiThread { reply.postMessage(status) }
        }.start()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // WebView reads the system font scale only when it is created.
        webSettings?.textZoom = (newConfig.fontScale * 100).roundToInt()
    }

    override fun onWebViewHistoryChanged(webView: WebView) {
        super.onWebViewHistoryChanged(webView)
        // Android can recreate the WebView with its original single-use launch URL.
        // Only a failed exchange commits that URL. Let the gateway check the
        // existing session at the normal entry point without adding a Back entry.
        val page = Uri.parse(webView.url ?: return)
        if (page.scheme == "http" && page.host == "127.0.0.1" && page.path == "/_foxnio/bootstrap") {
            webView.evaluateJavascript("location.replace('/')", null)
        }
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        webSettings = webView.settings
        // Older system WebViews keep the full layout viewport when the IME opens.
        // Size the content once here and pass only unused insets to the WebView.
        val content = findViewById<View>(android.R.id.content)
        var keyboardOpen = false
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            val bars = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            val safe = insets.getInsets(bars or WindowInsetsCompat.Type.ime())
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            // Back dismisses the IME without blurring the focused editor.
            val open = safe.bottom > insets.getInsets(bars).bottom
            if (open != keyboardOpen) {
                keyboardOpen = open
                webView.evaluateJavascript("document.documentElement.toggleAttribute('data-foxnio-ime',$open)", null)
            }
            insets.inset(safe.left, safe.top, safe.right, safe.bottom)
        }
        ViewCompat.requestApplyInsets(content)

        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return

        WebViewCompat.addWebMessageListener(webView, "foxnioSaveImage", setOf("*")) { view, message, origin, main, reply ->
            if (!isAppFrame(view, origin, main) || message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
            val data = message.data ?: return@addWebMessageListener
            if (pendingImage != null || data.length > 7 * 1024 * 1024) {
                reply.postMessage("failed")
                return@addWebMessageListener
            }
            val mime = data.substringBefore(',')
            if (mime !in setOf("image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/bmp", "image/heic", "image/heif")) {
                reply.postMessage("failed")
                return@addWebMessageListener
            }
            val image = try {
                Base64.decode(data.substringAfter(','), Base64.NO_WRAP)
            } catch (_: IllegalArgumentException) {
                reply.postMessage("failed")
                return@addWebMessageListener
            }
            if (image.isEmpty() || image.size > 5 * 1024 * 1024) {
                reply.postMessage("failed")
                return@addWebMessageListener
            }
            pendingImage = image to reply
            try {
                saveDocument.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = mime
                    putExtra(Intent.EXTRA_TITLE, "FOXNIO.${mime.substringAfter('/')}")
                })
            } catch (_: ActivityNotFoundException) {
                pendingImage = null
                reply.postMessage("failed")
            }
        }

        // Only the gateway's top frame may change the system bar colors.
        WebViewCompat.addWebMessageListener(webView, "foxnioSystemBars", setOf("*")) { view, message, origin, main, _ ->
            if (!isAppFrame(view, origin, main) || message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
            val data = message.data ?: return@addWebMessageListener
            if (data.length > 128) return@addWebMessageListener
            val state = try { JSONObject(data) } catch (_: JSONException) { return@addWebMessageListener }
            if (!state.has("background") || !state.has("dark")) return@addWebMessageListener
            content.setBackgroundColor(state.optInt("background") or Color.BLACK)
            WindowCompat.getInsetsController(window, view).apply {
                isAppearanceLightStatusBars = !state.optBoolean("dark")
                isAppearanceLightNavigationBars = !state.optBoolean("dark")
            }
        }
    }

    private fun isAppFrame(view: WebView, origin: Uri, main: Boolean): Boolean {
        if (!main || origin.scheme != "http" || origin.host != "127.0.0.1" || origin.port <= 0) return false
        val page = Uri.parse(view.url ?: return false)
        return page.scheme == origin.scheme && page.authority == origin.authority
    }
}
