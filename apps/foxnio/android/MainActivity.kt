package dev.foxnio.client

import android.content.res.ColorStateList
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.google.android.material.navigation.NavigationBarView
import org.json.JSONException
import org.json.JSONObject
import kotlin.math.roundToInt

class MainActivity : TauriActivity() {
    override val handleBackNavigation = true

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
            val content = findViewById<FrameLayout>(android.R.id.content)
            content.addView(navigation, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, dp(64), Gravity.BOTTOM))
        }

        // The gateway chooses its port at launch. Only its top frame may set
        // labels, colors and selection. No URL, script or app action crosses in.
        WebViewCompat.addWebMessageListener(webView, "foxnioNavigation", setOf("*")) { view, message, origin, main, _ ->
            if (!main || origin.scheme != "http" || origin.host != "127.0.0.1" || origin.port <= 0) return@addWebMessageListener
            val page = Uri.parse(view.url ?: return@addWebMessageListener)
            if (page.scheme != origin.scheme || page.authority != origin.authority) return@addWebMessageListener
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

    private fun dp(value: Int) = (value * resources.displayMetrics.density).roundToInt()
}
