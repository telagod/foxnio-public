package dev.foxnio.client

import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.google.android.material.navigation.NavigationBarView
import java.io.IOException
import org.json.JSONException
import org.json.JSONObject
import kotlin.math.roundToInt

class MainActivity : TauriActivity() {
    override val handleBackNavigation = true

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

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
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

        val icons = intArrayOf(R.drawable.nav_chat, R.drawable.nav_workspaces, R.drawable.nav_tools, R.drawable.nav_settings)
        val navigation = BottomNavigationView(this).apply {
            visibility = View.GONE
            labelVisibilityMode = NavigationBarView.LABEL_VISIBILITY_LABELED
            isItemHorizontalTranslationEnabled = false
            itemIconSize = dp(22)
            elevation = 0f
            icons.forEachIndexed { index, icon -> menu.add(0, index + 1, index, "").setIcon(icon) }
            setOnItemSelectedListener { item ->
                val index = item.itemId - 1
                webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('foxnio:navigate',{detail:$index}))", null)
                false // AppShell confirms the selected destination on the next render.
            }
        }
        // Wry sets the content view immediately after onWebViewCreate.
        webView.post {
            val parent = findViewById<FrameLayout>(android.R.id.content)
            parent.addView(navigation, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, dp(64), Gravity.BOTTOM))
        }

        // The gateway chooses its port at launch. Only its top frame may set
        // labels, colors and selection. No URL, script or app action crosses in.
        WebViewCompat.addWebMessageListener(webView, "foxnioNavigation", setOf("*")) { view, message, origin, main, _ ->
            if (!isAppFrame(view, origin, main)) return@addWebMessageListener
            if (message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
            val data = message.data ?: return@addWebMessageListener
            if (data.length > 1024) return@addWebMessageListener
            val state = try { JSONObject(data) } catch (_: JSONException) { return@addWebMessageListener }
            if (state.has("background")) {
                val background = state.optInt("background") or Color.BLACK
                findViewById<View>(android.R.id.content).setBackgroundColor(background)
                navigation.setBackgroundColor(background)
                WindowCompat.getInsetsController(window, view).apply {
                    isAppearanceLightStatusBars = !state.optBoolean("dark")
                    isAppearanceLightNavigationBars = !state.optBoolean("dark")
                }
            }
            if (!state.optBoolean("visible")) {
                navigation.visibility = View.GONE
                return@addWebMessageListener
            }
            val labels = state.optJSONArray("labels") ?: return@addWebMessageListener
            val selected = state.optInt("selected", -1)
            if (labels.length() != icons.size || selected !in icons.indices) return@addWebMessageListener
            val colors = ColorStateList(
                arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf()),
                intArrayOf(state.optInt("accent") or Color.BLACK, state.optInt("foreground") or Color.BLACK)
            )
            navigation.itemIconTintList = colors
            navigation.itemTextColor = colors
            icons.indices.forEach { i -> navigation.menu.getItem(i).title = labels.optString(i) }
            navigation.menu.getItem(selected).isChecked = true
            navigation.visibility = View.VISIBLE
        }
    }

    private fun isAppFrame(view: WebView, origin: Uri, main: Boolean): Boolean {
        if (!main || origin.scheme != "http" || origin.host != "127.0.0.1" || origin.port <= 0) return false
        val page = Uri.parse(view.url ?: return false)
        return page.scheme == origin.scheme && page.authority == origin.authority
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).roundToInt()
}
