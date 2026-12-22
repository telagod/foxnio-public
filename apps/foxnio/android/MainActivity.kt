package dev.foxnio.client

import android.graphics.Color
import android.os.Bundle
import android.view.View
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
    override val handleBackNavigation = true

    override fun onCreate(savedInstanceState: Bundle?) {
        val bars = SystemBarStyle.dark(Color.TRANSPARENT)
        enableEdgeToEdge(statusBarStyle = bars, navigationBarStyle = bars)
        super.onCreate(savedInstanceState)

        // Older system WebViews keep the full layout viewport when the IME opens.
        // Size the content once here and pass only unused insets to the WebView.
        val content = findViewById<View>(android.R.id.content)
        content.setBackgroundColor(Color.rgb(20, 20, 22))
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            val safe = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
            )
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            insets.inset(safe.left, safe.top, safe.right, safe.bottom)
        }
        ViewCompat.requestApplyInsets(content)
    }
}
