package com.marvelinc.zelos

import android.animation.ObjectAnimator
import android.animation.PropertyValuesHolder
import android.app.Activity
import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.content.Intent
import android.net.Uri
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.projection.MediaProjectionManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.animation.AccelerateDecelerateInterpolator
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import io.livekit.android.LiveKit
import io.livekit.android.audio.ScreenAudioCapturer
import io.livekit.android.room.Room
import io.livekit.android.room.track.LocalAudioTrack
import io.livekit.android.room.track.LocalVideoTrack
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.screencapture.ScreenCaptureParams
import kotlinx.coroutines.launch

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private lateinit var splashView: View
    private val mainHandler = Handler(Looper.getMainLooper())
    private var splashDelayFinished = false
    private var pageFinishedLoading = false
    private var splashDismissed = false
    private var logoPulse: ObjectAnimator? = null
    private var projectionResult: Intent? = null
    private var liveRoom: Room? = null
    private var screenAudioCapturer: ScreenAudioCapturer? = null
    private var screenAudioPermissionGranted = false
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var pendingWebPermissionResources: Array<String> = emptyArray()

    private val webMediaPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { results ->
            val request = pendingWebPermissionRequest
            val resources = pendingWebPermissionResources
            pendingWebPermissionRequest = null
            pendingWebPermissionResources = emptyArray()
            if (request != null) {
                val audioNeeded = PermissionRequest.RESOURCE_AUDIO_CAPTURE in resources
                val videoNeeded = PermissionRequest.RESOURCE_VIDEO_CAPTURE in resources
                val audioGranted = !audioNeeded || (
                    results[Manifest.permission.RECORD_AUDIO] == true &&
                    ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                )
                val videoGranted = !videoNeeded || (
                    results[Manifest.permission.CAMERA] == true &&
                    ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
                )
                if (audioGranted && videoGranted) request.grant(resources) else request.deny()
            }
        }

    private val filePickerLauncher = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        filePathCallback?.onReceiveValue(if (uri != null) arrayOf(uri) else null)
        filePathCallback = null
    }

    private val dismissSplashRunnable = Runnable {
        splashDelayFinished = true
        dismissSplashWhenReady()
    }

    private val screenAudioPermissionLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        screenAudioPermissionGranted = granted
        launchScreenCapturePermission()
    }

    private val capturePermissionLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val granted = result.resultCode == Activity.RESULT_OK && result.data != null
            projectionResult = if (granted) result.data else null
            notifyPage("window.__zelosCapturePermissionResult && window.__zelosCapturePermissionResult($granted)")
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = FrameLayout(this)
        webView = WebView(this)
        root.addView(webView, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        ))
        splashView = createZelosSplash()
        root.addView(splashView, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        ))
        setContentView(root)

        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true
        webView.settings.mediaPlaybackRequiresUserGesture = false
        webView.settings.allowFileAccess = false
        // Android's image picker returns content:// URIs. WebView must be allowed
        // to read the user-selected content URI for HTML file inputs to work.
        webView.settings.allowContentAccess = true
        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    val requested = request.resources.filter {
                        it == PermissionRequest.RESOURCE_AUDIO_CAPTURE || it == PermissionRequest.RESOURCE_VIDEO_CAPTURE
                    }.toTypedArray()
                    if (requested.isEmpty()) { request.deny(); return@runOnUiThread }
                    val needed = mutableListOf<String>()
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE in requested && ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) needed.add(Manifest.permission.RECORD_AUDIO)
                    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE in requested && ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) needed.add(Manifest.permission.CAMERA)
                    if (needed.isEmpty()) request.grant(requested)
                    else {
                        pendingWebPermissionRequest?.deny()
                        pendingWebPermissionRequest = request
                        pendingWebPermissionResources = requested
                        webMediaPermissionLauncher.launch(needed.toTypedArray())
                    }
                }
            }
            override fun onShowFileChooser(
                webView: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback
                filePickerLauncher.launch("image/*")
                return true
            }
        }
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url
                return if (uri.scheme == "https" && uri.host == "zelos-platform-rebuild.onrender.com") false
                else { startActivity(Intent(Intent.ACTION_VIEW, uri)); true }
            }

            override fun onPageCommitVisible(view: WebView, url: String) {
                super.onPageCommitVisible(view, url)
                pageFinishedLoading = true
                dismissSplashWhenReady()
            }

            override fun onPageFinished(view: WebView, url: String) {
                super.onPageFinished(view, url)
                pageFinishedLoading = true
                dismissSplashWhenReady()
            }
        }
        webView.addJavascriptInterface(AndroidScreenShareBridge(), "ZelosAndroidScreenShare")

        // Load the ZELOS home page behind the branded screen. Reveal it as soon as
        // the browser has committed visible page content, without waiting for every asset.
        webView.loadUrl("https://zelos-platform-rebuild.onrender.com")
        mainHandler.postDelayed(dismissSplashRunnable, 700)
    }

    private fun createZelosSplash(): View {
        val overlay = FrameLayout(this).apply {
            setBackgroundColor(Color.rgb(9, 12, 18))
            elevation = dp(12).toFloat()
        }
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
        }
        val logo = ImageView(this).apply {
            setImageResource(R.drawable.ic_zelos_mark)
            scaleType = ImageView.ScaleType.FIT_CENTER
            contentDescription = "ZELOS logo"
        }
        val logoSize = dp(116)
        content.addView(logo, LinearLayout.LayoutParams(logoSize, logoSize).apply {
            bottomMargin = dp(24)
        })

        val title = TextView(this).apply {
            text = "ZELOS"
            setTextColor(Color.WHITE)
            textSize = 30f
            letterSpacing = 0.24f
            typeface = Typeface.create("sans-serif-black", Typeface.BOLD)
            gravity = Gravity.CENTER
        }
        content.addView(title)

        val subtitle = TextView(this).apply {
            text = "COMPETITIVE GAMING"
            setTextColor(Color.rgb(212, 175, 55))
            textSize = 10f
            letterSpacing = 0.24f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            gravity = Gravity.CENTER
        }
        content.addView(subtitle, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(8) })

        val progress = ProgressBar(this).apply {
            isIndeterminate = true
            indeterminateTintList = android.content.res.ColorStateList.valueOf(Color.rgb(212, 175, 55))
        }
        content.addView(progress, LinearLayout.LayoutParams(dp(34), dp(34)).apply {
            topMargin = dp(34)
        })

        val loading = TextView(this).apply {
            text = "GETTING THINGS READY"
            setTextColor(Color.rgb(145, 153, 169))
            textSize = 9f
            letterSpacing = 0.16f
            gravity = Gravity.CENTER
        }
        content.addView(loading, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(12) })

        overlay.addView(content, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.CENTER
        ))

        logoPulse = ObjectAnimator.ofPropertyValuesHolder(
            logo,
            PropertyValuesHolder.ofFloat(View.SCALE_X, 0.94f, 1.06f),
            PropertyValuesHolder.ofFloat(View.SCALE_Y, 0.94f, 1.06f)
        ).apply {
            duration = 850
            repeatCount = ObjectAnimator.INFINITE
            repeatMode = ObjectAnimator.REVERSE
            interpolator = AccelerateDecelerateInterpolator()
            start()
        }
        return overlay
    }

    private fun dismissSplashWhenReady() {
        if (splashDismissed || !splashDelayFinished || !pageFinishedLoading) return
        splashDismissed = true
        logoPulse?.cancel()
        splashView.animate()
            .alpha(0f)
            .setDuration(280)
            .withEndAction {
                (splashView.parent as? FrameLayout)?.removeView(splashView)
            }
            .start()
    }

    private fun launchScreenCapturePermission() {
        val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        capturePermissionLauncher.launch(manager.createScreenCaptureIntent())
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun notifyPage(script: String) {
        runOnUiThread { if (::webView.isInitialized) webView.evaluateJavascript(script, null) }
    }

    inner class AndroidScreenShareBridge {
        @JavascriptInterface
        fun requestCapturePermission() {
            runOnUiThread {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
                    ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                    screenAudioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                } else {
                    screenAudioPermissionGranted = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    launchScreenCapturePermission()
                }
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
                    val captureAudio = screenAudioPermissionGranted && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    val serviceIntent = Intent(this@MainActivity, ScreenShareForegroundService::class.java).putExtra("capture_audio", captureAudio)
                    ContextCompat.startForegroundService(this@MainActivity, serviceIntent)
                    val room = LiveKit.create(applicationContext)
                    liveRoom = room
                    room.connect(normalizedServerUrl, token)
                    room.localParticipant.setScreenShareEnabled(true, ScreenCaptureParams(projectionData))
                    if (captureAudio) {
                        try {
                            room.localParticipant.setMicrophoneEnabled(true)
                            val screenTrack = room.localParticipant.getTrackPublication(Track.Source.SCREEN_SHARE)?.track as? LocalVideoTrack
                            val audioTrack = room.localParticipant.getTrackPublication(Track.Source.MICROPHONE)?.track as? LocalAudioTrack
                            if (screenTrack != null && audioTrack != null) {
                                screenAudioCapturer = ScreenAudioCapturer.createFromScreenShareTrack(screenTrack)
                                screenAudioCapturer?.gain = 0.7f
                                screenAudioCapturer?.let { audioTrack.setAudioBufferCallback(it) }
                            }
                        } catch (_: Exception) {
                            screenAudioCapturer?.releaseAudioResources()
                            screenAudioCapturer = null
                            try { room.localParticipant.setMicrophoneEnabled(false) } catch (_: Exception) {}
                        }
                    }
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
                    val audioTrack = liveRoom?.localParticipant?.getTrackPublication(Track.Source.MICROPHONE)?.track as? LocalAudioTrack
                    audioTrack?.setAudioBufferCallback(null)
                    liveRoom?.localParticipant?.setMicrophoneEnabled(false)
                    screenAudioCapturer?.releaseAudioResources()
                    screenAudioCapturer = null
                    liveRoom?.localParticipant?.setScreenShareEnabled(false)
                    liveRoom?.disconnect()
                } catch (_: Exception) {
                } finally {
                    liveRoom = null
                    screenAudioCapturer?.releaseAudioResources()
                    screenAudioCapturer = null
                    screenAudioPermissionGranted = false
                    stopService(Intent(this@MainActivity, ScreenShareForegroundService::class.java))
                    projectionResult = null
                }
            }
        }
    }

    private fun jsString(value: String): String =
        "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ") + "\""

    override fun onDestroy() {
        mainHandler.removeCallbacks(dismissSplashRunnable)
        logoPulse?.cancel()
        lifecycleScope.launch {
            try {
                val audioTrack = liveRoom?.localParticipant?.getTrackPublication(Track.Source.MICROPHONE)?.track as? LocalAudioTrack
                audioTrack?.setAudioBufferCallback(null)
                screenAudioCapturer?.releaseAudioResources()
                screenAudioCapturer = null
                liveRoom?.disconnect()
            } catch (_: Exception) {}
            stopService(Intent(this@MainActivity, ScreenShareForegroundService::class.java))
        }
        pendingWebPermissionRequest?.deny()
        pendingWebPermissionRequest = null
        if (::webView.isInitialized) {
            webView.removeJavascriptInterface("ZelosAndroidScreenShare")
            webView.destroy()
        }
        super.onDestroy()
    }
}
