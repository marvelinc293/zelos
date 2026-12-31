package com.marvelinc.zelos

import android.app.Activity
import android.content.Context
import androidx.core.content.ContextCompat
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.os.Bundle
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import io.livekit.android.LiveKit
import io.livekit.android.room.Room
import io.livekit.android.room.track.screencapture.ScreenCaptureParams
import kotlinx.coroutines.launch

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private var projectionResult: Intent? = null
    private var liveRoom: Room? = null

    private val capturePermissionLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val granted = result.resultCode == Activity.RESULT_OK && result.data != null
            projectionResult = if (granted) result.data else null
            notifyPage("window.__zelosCapturePermissionResult && window.__zelosCapturePermissionResult($granted)")
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        webView = WebView(this)
        setContentView(webView)
        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true
        webView.settings.mediaPlaybackRequiresUserGesture = false
        webView.settings.allowFileAccess = false
        webView.settings.allowContentAccess = false
        webView.webChromeClient = WebChromeClient()
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url
                return if (uri.scheme == "https" && uri.host == "zelos-platform-rebuild.onrender.com") false
                else { startActivity(Intent(Intent.ACTION_VIEW, uri)); true }
            }
        }
        webView.addJavascriptInterface(AndroidScreenShareBridge(), "ZelosAndroidScreenShare")
        webView.loadUrl("https://zelos-platform-rebuild.onrender.com")
    }

    private fun notifyPage(script: String) {
        runOnUiThread { if (::webView.isInitialized) webView.evaluateJavascript(script, null) }
    }

    inner class AndroidScreenShareBridge {
        @JavascriptInterface
        fun requestCapturePermission() {
            runOnUiThread {
                val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                capturePermissionLauncher.launch(manager.createScreenCaptureIntent())
            }
        }

        @JavascriptInterface
        fun connectAndPublish(serverUrl: String, token: String) {
            val projectionData = projectionResult
            if (projectionData == null) {
                notifyPage("window.__zelosNativeStreamResult && window.__zelosNativeStreamResult(false,'Screen capture permission was not granted.')")
                return
            }
            val normalizedServerUrl = serverUrl.trim().removePrefix("\uFEFF").trim()
            if (!normalizedServerUrl.startsWith("wss://") && !normalizedServerUrl.startsWith("ws://")) {
                notifyPage("window.__zelosNativeStreamResult && window.__zelosNativeStreamResult(false,'Invalid LiveKit server address. Please check the streaming configuration.')")
                return
            }
            lifecycleScope.launch {
                try {
                    liveRoom?.disconnect()
                    ContextCompat.startForegroundService(this@MainActivity, Intent(this@MainActivity, ScreenShareForegroundService::class.java))
                    val room = LiveKit.create(applicationContext)
                    liveRoom = room
                    room.connect(normalizedServerUrl, token)
                    room.localParticipant.setScreenShareEnabled(true, ScreenCaptureParams(projectionData))
                    notifyPage("window.__zelosNativeStreamResult && window.__zelosNativeStreamResult(true,'')")
                } catch (error: Exception) {
                    try { liveRoom?.disconnect() } catch (_: Exception) {}
                    liveRoom = null
                    stopService(Intent(this@MainActivity, ScreenShareForegroundService::class.java))
                    val message = jsString(error.message ?: "Could not start Android screen sharing.")
                    notifyPage("window.__zelosNativeStreamResult && window.__zelosNativeStreamResult(false,$message)")
                }
            }
        }

        @JavascriptInterface
        fun stopSharing() {
            lifecycleScope.launch {
                try {
                    liveRoom?.localParticipant?.setScreenShareEnabled(false)
                    liveRoom?.disconnect()
                } catch (_: Exception) {
                } finally {
                    liveRoom = null
                    stopService(Intent(this@MainActivity, ScreenShareForegroundService::class.java))
                    projectionResult = null
                }
            }
        }
    }

    private fun jsString(value: String): String =
        "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ") + "\""

    override fun onDestroy() {
        lifecycleScope.launch { try { liveRoom?.disconnect() } catch (_: Exception) {}; stopService(Intent(this@MainActivity, ScreenShareForegroundService::class.java)) }
        if (::webView.isInitialized) {
            webView.removeJavascriptInterface("ZelosAndroidScreenShare")
            webView.destroy()
        }
        super.onDestroy()
    }
}
