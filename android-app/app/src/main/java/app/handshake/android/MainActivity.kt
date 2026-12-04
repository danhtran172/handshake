package app.handshake.android

import android.Manifest
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.Activity
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.speech.tts.TextToSpeech
import android.util.Base64
import android.util.Log
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.OrientationEventListener
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale

/**
 * Handshake for Android: a WebView around the phone client that the PC serves
 * (src/ios on the PC, the same pages as on iPhone), plus what a web page cannot do:
 * find PCs on the Wi-Fi, remember the pairing, keep the screen on, haptics, and
 * turn the PC volume with the phone's volume buttons while the remote is open, and record the
 * microphone for Butz (a page served over http may not use getUserMedia in a WebView) and read
 * Butz's answers out loud (a WebView has no speechSynthesis), and tell the touchpad how the phone is
 * held (a WebView page over http gets no deviceorientation events).
 *
 * Always on, like a Stream Deck: while the app is in front the screen stays on at 30 % brightness, dims to
 * 5 % after a minute without a touch or a key, and comes back to 30 % on the next one. The PC's
 * "Giữ màn hình điện thoại sáng" setting (src/ios/wake.js -> setAlwaysOn) turns it off.
 *
 * USB cable: with USB debugging on, the PC tunnels its hub to 127.0.0.1:7420 here (`adb reverse`) and opens
 * this app with http://127.0.0.1:7420/?k=<code>&lan=<ip:port>. The app keeps the Wi-Fi address apart, goes
 * back to it when the cable comes out, and checks the cable first when it starts while plugged in.
 */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private val prefs by lazy { getSharedPreferences("handshake", MODE_PRIVATE) }

    @Volatile private var captureVolume = false
    @Volatile private var recording = false
    private var recorder: Thread? = null
    private var tts: TextToSpeech? = null
    @Volatile private var ttsReady = false
    @Volatile private var lastError: String? = null
    private var currentHost: String? = null
    private var usbActive = false
    private var turnWanted = false
    private var pendingCast: JSONObject? = null
    private var lastTurn = -1

    // ---- always on + idle dim
    private val main = Handler(Looper.getMainLooper())
    /** The PC's keepAwake setting, remembered so the app is already right before the page loads. */
    private var alwaysOn = true
    /** The page asked for the screen on (remote, second screen, streaming), see src/ios/wake.js. */
    private var pageAwake = false
    private var dimmed = false
    private var brightness: ValueAnimator? = null
    private val dimLater = Runnable { setDimmed(true) }

    // ---- haptics
    private val vibrator: Vibrator? by lazy {
        if (Build.VERSION.SDK_INT >= 31) getSystemService(VibratorManager::class.java)?.defaultVibrator
        else getSystemService(Vibrator::class.java)
    }
    private val detents: Map<String, VibrationEffect> by lazy { buildDetents() }
    private val turnListener by lazy {
        object : OrientationEventListener(this) {
            override fun onOrientationChanged(deg: Int) {
                // Lying flat reports UNKNOWN; the page keeps its last answer then
                if (deg == ORIENTATION_UNKNOWN) return
                val diff = Math.abs(deg - lastTurn).let { minOf(it, 360 - it) }
                if (lastTurn >= 0 && diff < 5) return
                lastTurn = deg
                web.evaluateJavascript("window.hsPhoneTurn && hsPhoneTurn($deg)", null)
            }
        }
    }
    private val usbReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val connected = intent.getBooleanExtra("connected", false)
            if (!connected && usbActive) {
                if (prefs.contains("host")) openSaved() else showConnect("Đã rút cáp USB.")
            } else if (connected && !usbActive && prefs.contains("usbToken")) {
                // The PC needs a moment to see the phone and set up the tunnel
                web.postDelayed({ tryUsb() }, 2000)
                web.postDelayed({ tryUsb() }, 5000)
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled", "AddJavascriptInterface")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Always sideways (also set in the manifest), either way round
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_USER_LANDSCAPE
        if (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) WebView.setWebContentsDebuggingEnabled(true)
        alwaysOn = prefs.getBoolean("alwaysOn", true)

        web = WebView(this)
        web.setBackgroundColor(GLASS_BG)
        setContentView(web)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            userAgentString = "$userAgentString HandshakeAndroid/${BuildInfo.VERSION}"
        }
        web.addJavascriptInterface(Bridge(), "HandshakeAndroid")
        ScreenCastService.listener = { status, text -> castStatus(status, text) }
        web.webChromeClient = WebChromeClient()
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (url.scheme == "file" || url.host == currentHost) return false
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, url)) }
                return true
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (!request.isForMainFrame || request.url.scheme != "http") return
                if (usbActive && prefs.contains("host")) return openSaved()
                showConnect("Không mở được ${request.url.host}:${request.url.port}. PC có đang mở Handshake và cùng Wi‑Fi với điện thoại không?")
            }
        }

        val sticky = if (Build.VERSION.SDK_INT >= 33) registerReceiver(usbReceiver, IntentFilter(USB_STATE), Context.RECEIVER_EXPORTED)
        else registerReceiver(usbReceiver, IntentFilter(USB_STATE))
        val cable = sticky?.getBooleanExtra("connected", false) == true

        if (savedInstanceState != null) {
            web.restoreState(savedInstanceState)
            usbActive = savedInstanceState.getBoolean("usbActive")
            currentHost = savedInstanceState.getString("currentHost")
        } else if (!openFromIntent(intent)) {
            if (cable && prefs.contains("usbToken")) tryUsb { if (prefs.contains("host")) openSaved() else showConnect(null) }
            else if (prefs.contains("host")) openSaved() else showConnect(null)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        openFromIntent(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
        outState.putBoolean("usbActive", usbActive)
        outState.putString("currentHost", currentHost)
    }

    private fun openFromIntent(intent: Intent?): Boolean {
        val data = intent?.data ?: return false
        return open(savePcUrl(data.toString()))
    }

    private fun open(saved: String?): Boolean {
        when (saved) {
            "usb" -> openUsb()
            "lan" -> openSaved()
            else -> return false
        }
        return true
    }

    // ------------------------------------------------------------------ pairing

    /**
     * Accepts the QR link (http://ip:port/?k=code) or "ip[:port]" plus a separate code.
     * Returns "lan", "usb" (127.0.0.1: the PC behind the cable, kept apart from the Wi-Fi address)
     * or null when the address or the code is not valid.
     */
    private fun savePcUrl(text: String, code: String? = null): String? {
        val raw = text.trim()
        val uri = Uri.parse(if (raw.contains("://")) raw else "http://$raw")
        val host = uri.host?.takeIf { it.isNotEmpty() } ?: return null
        val port = if (uri.port > 0) uri.port else DEFAULT_PORT
        val token = (code ?: uri.getQueryParameter("k") ?: "").trim().lowercase()
        if (!TOKEN.matches(token)) return null
        if (host != "127.0.0.1" && host != "localhost") {
            prefs.edit().putString("host", host).putInt("port", port).putString("token", token).apply()
            return "lan"
        }
        val edit = prefs.edit().putInt("usbPort", port).putString("usbToken", token)
        // The PC's Wi-Fi address, for when the cable comes out
        val lan = Uri.parse("http://" + (uri.getQueryParameter("lan") ?: ""))
        if (!lan.host.isNullOrEmpty() && lan.port > 0) edit.putString("host", lan.host).putInt("port", lan.port).putString("token", token)
        edit.apply()
        return "usb"
    }

    /**
     * Google's code scanner (Play services): it shows its own camera screen, so the app needs no camera
     * permission. The QR on the PC is the same link the phone's camera app would open.
     */
    private fun scanPairingQr() {
        val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        GmsBarcodeScanning.getClient(this, options).startScan()
            .addOnSuccessListener { code ->
                val saved = code.rawValue?.let { savePcUrl(it) }
                if (!open(saved)) qrError("Mã QR này không phải của Handshake. Quét mã ở trang Tổng quan trên PC.")
            }
            .addOnFailureListener { e ->
                Log.w(TAG, "QR scan failed", e)
                qrError("Không mở được trình quét QR (máy cần Google Play services). Hãy quét bằng app Camera hoặc nhập địa chỉ và mã.")
            }
    }

    private fun qrError(text: String) =
        web.evaluateJavascript("window.onQrError && onQrError(${JSONObject.quote(text)})", null)

    private fun openUsb() {
        usbActive = true
        currentHost = "127.0.0.1"
        web.loadUrl("http://127.0.0.1:${prefs.getInt("usbPort", DEFAULT_PORT)}/?k=${prefs.getString("usbToken", "")}")
    }

    /** Opens the PC behind the cable when the tunnel answers, else runs [otherwise]. */
    private fun tryUsb(otherwise: (() -> Unit)? = null) {
        val port = prefs.getInt("usbPort", DEFAULT_PORT)
        Thread {
            val ok = probe("127.0.0.1", port) != null
            runOnUiThread {
                if (ok && !usbActive) openUsb() else if (!ok) otherwise?.invoke()
            }
        }.start()
    }

    private fun openSaved() {
        val host = prefs.getString("host", null) ?: return showConnect(null)
        val port = prefs.getInt("port", DEFAULT_PORT)
        val token = prefs.getString("token", "") ?: ""
        usbActive = false
        currentHost = host
        web.loadUrl("http://$host:$port/?k=$token")
    }

    private fun showConnect(error: String?) {
        lastError = error
        usbActive = false
        currentHost = null
        captureVolume = false
        pageAwake = false
        updateKeepOn()
        web.loadUrl("file:///android_asset/connect.html")
    }

    // ------------------------------------------------------------------ always on + idle dim

    /** Screen on while the app is in front when the PC setting allows it, or while the page needs it. */
    private fun updateKeepOn() {
        if (alwaysOn || pageAwake) {
            // Only when it turns on: the page calls this again on its own, and that is not a touch
            if (keptOn()) return
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            poke()
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            main.removeCallbacks(dimLater)
            brightness?.cancel()
            dimmed = false
            setBrightness(WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE)
        }
    }

    private fun keptOn() = window.attributes.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON != 0

    /** A touch or a key: back to [ACTIVE_LEVEL], and dim again after [DIM_AFTER_MS] without one. */
    private fun poke() {
        main.removeCallbacks(dimLater)
        if (!keptOn()) return
        setDimmed(false)
        main.postDelayed(dimLater, DIM_AFTER_MS)
    }

    /** Fades slowly down and quickly back up, so the screen never seems to blink. */
    private fun setDimmed(dim: Boolean) {
        val from = window.attributes.screenBrightness
        if (dim == dimmed && from >= 0f) return
        dimmed = dim
        val to = if (dim) DIM_LEVEL else ACTIVE_LEVEL
        Log.d(TAG, "${if (dim) "idle" else "active"}: brightness ${(to * 100).toInt()} %")
        brightness?.cancel()
        if (from < 0f) return setBrightness(to)
        brightness = ValueAnimator.ofFloat(from, to).apply {
            duration = if (dim) 900 else 180
            addUpdateListener { setBrightness(it.animatedValue as Float) }
            start()
        }
    }

    private fun setBrightness(value: Float) {
        window.attributes = window.attributes.apply { screenBrightness = value }
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) poke()
        return super.dispatchTouchEvent(event)
    }

    // ------------------------------------------------------------------ hardware keys

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) poke()
        val code = event.keyCode
        if (captureVolume && (code == KeyEvent.KEYCODE_VOLUME_UP || code == KeyEvent.KEYCODE_VOLUME_DOWN)) {
            if (event.action == KeyEvent.ACTION_DOWN) {
                val name = if (code == KeyEvent.KEYCODE_VOLUME_UP) "volume_up" else "volume_down"
                web.evaluateJavascript("window.hsHardwareKey && hsHardwareKey('$name')", null)
            }
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    @Deprecated("Back is routed to the page first; targetSdk 34 still delivers it here")
    override fun onBackPressed() {
        web.evaluateJavascript("window.hsBack ? hsBack() : false") { handled ->
            if (handled != "true") {
                @Suppress("DEPRECATION")
                super.onBackPressed()
            }
        }
    }

    // ------------------------------------------------------------------ microphone (Butz)

    /** 16 kHz mono PCM16 in 100 ms chunks to window.hsMicData(base64) until stopMic(). */
    @SuppressLint("MissingPermission")
    private fun startRecording(): Boolean {
        if (recording) return true
        val rate = 16000
        val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val rec = runCatching {
            AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, rate))
        }.getOrNull() ?: return false
        if (rec.state != AudioRecord.STATE_INITIALIZED) return false.also { rec.release() }
        recording = true
        recorder = Thread {
            val buf = ByteArray(rate / 10 * 2)
            rec.startRecording()
            while (recording) {
                val n = rec.read(buf, 0, buf.size)
                if (n <= 0) continue
                val b64 = Base64.encodeToString(buf, 0, n, Base64.NO_WRAP)
                runOnUiThread { web.evaluateJavascript("window.hsMicData && hsMicData('$b64')", null) }
            }
            rec.stop()
            rec.release()
        }.also { it.start() }
        return true
    }

    private fun stopRecording() {
        recording = false
        recorder = null
    }

    // ------------------------------------------------------------------ screen cast (Phone Cast)

    /** Asks Android for the screen (its own consent dialog); the service starts once the user allows it. */
    private fun requestScreenCast(json: String) {
        pendingCast = runCatching { JSONObject(json) }.getOrNull() ?: return
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            // Only for the "Dừng" notification; casting works without it
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIFY_REQUEST)
        }
        val mpm = getSystemService(MediaProjectionManager::class.java)
        @Suppress("DEPRECATION")
        startActivityForResult(mpm.createScreenCaptureIntent(), CAST_REQUEST)
    }

    @Deprecated("Activity result API needs androidx; this app has no dependencies")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != CAST_REQUEST) return
        val cast = pendingCast
        pendingCast = null
        if (resultCode != RESULT_OK || data == null || cast == null) return castStatus("denied", null)
        val intent = Intent(this, ScreenCastService::class.java)
            .putExtra(ScreenCastService.EXTRA_CODE, resultCode)
            .putExtra(ScreenCastService.EXTRA_DATA, data)
            .putExtra(ScreenCastService.EXTRA_URL, cast.optString("url"))
            .putExtra(ScreenCastService.EXTRA_TOKEN, cast.optString("token"))
            .putExtra(ScreenCastService.EXTRA_DEVICE, cast.optString("device"))
            .putExtra(ScreenCastService.EXTRA_FPS, cast.optInt("fps", 60))
            .putExtra(ScreenCastService.EXTRA_KBPS, cast.optInt("kbps", 8000))
        runCatching { startForegroundService(intent) }.onFailure { castStatus("error", it.message) }
    }

    private fun castStatus(status: String, text: String?) {
        web.evaluateJavascript("window.hsCast && hsCast('$status', ${JSONObject.quote(text ?: "")})", null)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != MIC_REQUEST) return
        val granted = grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED
        web.evaluateJavascript("window.hsMicPermission && hsMicPermission($granted)", null)
    }

    override fun onPause() {
        super.onPause()
        stopRecording()
        turnListener.disable()
        main.removeCallbacks(dimLater)
    }

    override fun onResume() {
        super.onResume()
        if (turnWanted) turnListener.enable()
        updateKeepOn()
        hideSystemBars()
        // Back in front counts as using it: active brightness, and the idle minute starts over
        poke()
    }

    // The bars come back after a swipe from the edge, the keyboard or a dialog: hide them again
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars()
    }

    // ------------------------------------------------------------------ full screen

    /** Full screen: no status bar or navigation bar; a swipe from the edge shows them for a moment. */
    @Suppress("DEPRECATION")
    private fun hideSystemBars() {
        if (Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.apply {
                hide(WindowInsets.Type.systemBars())
                systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE
        }
    }

    override fun onDestroy() {
        main.removeCallbacks(dimLater)
        brightness?.cancel()
        ScreenCastService.listener = null
        unregisterReceiver(usbReceiver)
        tts?.shutdown()
        super.onDestroy()
    }

    // ------------------------------------------------------------------ haptics

    /**
     * Knob and slider detents, built once. Best first: the crisp composition primitives (Pixel and
     * other phones with a good linear motor), then a short pulse at a set strength, then a plain
     * pulse. Not the predefined EFFECT_TICK: on many phones (Samsung among them) it is too faint to
     * feel, or silent when the system touch-feedback setting is off.
     */
    private fun buildDetents(): Map<String, VibrationEffect> {
        val v = vibrator
        val kinds = listOf("tick", "major", "stop")
        if (Build.VERSION.SDK_INT >= 30 && v != null &&
            v.areAllPrimitivesSupported(VibrationEffect.Composition.PRIMITIVE_TICK, VibrationEffect.Composition.PRIMITIVE_CLICK)
        ) {
            return kinds.associateWith { kind ->
                val c = VibrationEffect.startComposition()
                when (kind) {
                    "stop" -> c.addPrimitive(VibrationEffect.Composition.PRIMITIVE_CLICK, 1f)
                        .addPrimitive(VibrationEffect.Composition.PRIMITIVE_TICK, 0.6f, 40)
                    "major" -> c.addPrimitive(VibrationEffect.Composition.PRIMITIVE_CLICK, 0.7f)
                    else -> c.addPrimitive(VibrationEffect.Composition.PRIMITIVE_TICK, 1f)
                }
                c.compose()
            }
        }
        val amp = v?.hasAmplitudeControl() == true
        return kinds.associateWith { kind ->
            // [ms, strength 1..255]: short enough to read as a click, not a buzz
            val (ms, strength) = when (kind) { "stop" -> 28L to 255; "major" -> 14L to 200; else -> 8L to 130 }
            if (amp) VibrationEffect.createOneShot(ms, strength)
            else VibrationEffect.createOneShot(ms + 4, VibrationEffect.DEFAULT_AMPLITUDE)
        }
    }

    /** Created on first use; in the language Butz answered in ("vi" or "en") when the phone has that voice, else the default one. */
    private fun speakText(text: String, lang: String = "vi") {
        val locale = if (lang == "en") Locale.US else Locale("vi", "VN")
        if (tts == null) {
            tts = TextToSpeech(this) { status ->
                if (status != TextToSpeech.SUCCESS) return@TextToSpeech
                ttsReady = true
                speakNow(text, locale)
            }
            return
        }
        if (ttsReady) speakNow(text, locale)
    }

    private fun speakNow(text: String, locale: Locale) {
        val engine = tts ?: return
        if (engine.isLanguageAvailable(locale) >= TextToSpeech.LANG_AVAILABLE) engine.language = locale
        engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, "dex")
    }

    // ------------------------------------------------------------------ JS bridge

    /** window.HandshakeAndroid in the page. Called on a WebView binder thread. */
    inner class Bridge {
        @JavascriptInterface
        fun deviceName(): String =
            Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() } ?: Build.MODEL

        @JavascriptInterface
        fun setCaptureVolumeKeys(on: Boolean) {
            captureVolume = on
        }

        /**
         * Called by src/ios/wake.js while the remote, the second screen or streaming is on and
         * the synced "keepAwake" setting allows it. Only while this app is in front, as with
         * any FLAG_KEEP_SCREEN_ON window.
         */
        @JavascriptInterface
        fun setKeepScreenOn(on: Boolean) = runOnUiThread {
            pageAwake = on
            updateKeepOn()
        }

        /** The PC's "Giữ màn hình điện thoại sáng" setting: always on (dimmed when idle) or only while in use. */
        @JavascriptInterface
        fun setAlwaysOn(on: Boolean) = runOnUiThread {
            if (alwaysOn == on) return@runOnUiThread
            alwaysOn = on
            prefs.edit().putBoolean("alwaysOn", on).apply()
            updateKeepOn()
        }

        /** Remote open: report how the phone is held to window.hsPhoneTurn (degrees clockwise, 0..359). */
        @JavascriptInterface
        fun setPhoneTurn(on: Boolean) = runOnUiThread {
            turnWanted = on
            lastTurn = -1
            if (on && turnListener.canDetectOrientation()) turnListener.enable() else turnListener.disable()
        }

        @JavascriptInterface
        fun vibrate(ms: Int) {
            val vibrator = vibrator ?: return
            vibrator.vibrate(VibrationEffect.createOneShot(ms.coerceIn(1, 200).toLong(), VibrationEffect.DEFAULT_AMPLITUDE))
        }

        /**
         * Detents of the knob and the sliders: "tick" (every 2 %), "major" (every 10 %), "stop" (0 or 100).
         * Straight to the motor (see [buildDetents]), so they are felt even when the system
         * touch-feedback setting is off (performHapticFeedback goes silent then).
         */
        @JavascriptInterface
        fun haptic(kind: String) {
            val vibrator = vibrator ?: return
            if (!vibrator.hasVibrator()) return
            vibrator.vibrate(detents[kind] ?: detents.getValue("tick"))
        }

        @JavascriptInterface
        fun discover() {
            Thread {
                val found = JSONArray()
                probe("127.0.0.1", prefs.getInt("usbPort", DEFAULT_PORT))?.let { found.put(it) }
                for (pc in Discovery.scan(this@MainActivity)) found.put(pc)
                runOnUiThread { web.evaluateJavascript("window.onDiscovered && onDiscovered($found)", null) }
            }.start()
        }

        /** Returns false when the address or the 8-character code is not valid. */
        @JavascriptInterface
        fun connect(address: String, code: String): Boolean {
            val saved = savePcUrl(address, code.ifBlank { null }) ?: return false
            runOnUiThread { open(saved) }
            return true
        }

        /** Opens the camera on the PC's QR code; a bad code or a failure goes back to the page's onQrError. */
        @JavascriptInterface
        fun scanQr() = runOnUiThread { scanPairingQr() }

        @JavascriptInterface
        fun reconnect() = runOnUiThread { openSaved() }

        @JavascriptInterface
        fun chooseServer() = runOnUiThread { showConnect(null) }

        @JavascriptInterface
        fun saved(): String {
            val host = prefs.getString("host", null) ?: return "null"
            return JSONObject().put("host", host).put("port", prefs.getInt("port", DEFAULT_PORT)).put("token", prefs.getString("token", ""))
                .put("usbToken", prefs.getString("usbToken", "")).toString()
        }

        @JavascriptInterface
        fun lastError(): String? = lastError.also { lastError = null }

        /** Returns false (and asks for the permission) when the app may not use the microphone yet. */
        @JavascriptInterface
        fun startMic(): Boolean {
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                runOnUiThread { requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MIC_REQUEST) }
                return false
            }
            return startRecording()
        }

        @JavascriptInterface
        fun stopMic() = stopRecording()

        /**
         * Phone Cast with the real screen: { url (ws://…/ws), token, device (the page's client id), fps, kbps }.
         * Answers through window.hsCast(status, text): "live", "stopped", "denied", "error".
         */
        @JavascriptInterface
        fun startScreenCast(json: String) = runOnUiThread { requestScreenCast(json) }

        @JavascriptInterface
        fun stopScreenCast() = ScreenCastService.stopRunning()

        @JavascriptInterface
        fun speak(text: String) = runOnUiThread { speakText(text.take(2000)) }

        @JavascriptInterface
        fun speakIn(text: String, lang: String) = runOnUiThread { speakText(text.take(2000), lang) }

        @JavascriptInterface
        fun stopSpeaking() = runOnUiThread { tts?.stop() }

        /** Text Butz sent from the PC ("gửi sang điện thoại") onto the phone's clipboard. */
        @JavascriptInterface
        fun copyText(text: String) = runOnUiThread {
            getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("Butz", text))
        }

        /**
         * A link Butz sent from the PC, in the phone's browser; a call or a message ("gọi cho mẹ",
         * "nhắn anh Nam là…") in the dialer or the messaging app, filled in. Nothing is called or
         * sent until the user taps there, so no phone or SMS permission is needed.
         */
        @JavascriptInterface
        fun openUrl(url: String) = runOnUiThread {
            val uri = Uri.parse(url)
            when (uri.scheme) {
                "http", "https" -> runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
                "tel" -> runCatching { startActivity(Intent(Intent.ACTION_DIAL, uri)) }
                "sms" -> runCatching {
                    val number = uri.schemeSpecificPart.substringBefore('?')
                    val body = uri.schemeSpecificPart.substringAfter("?body=", "")
                    startActivity(Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:" + Uri.encode(number))).putExtra("sms_body", body))
                }
            }
        }
    }

    /** { handshake, name, usb, host, port } from the PC's /hello.json, or null when nothing answers quickly. */
    private fun probe(host: String, port: Int): JSONObject? = runCatching {
        val conn = URL("http://$host:$port/hello.json").openConnection() as HttpURLConnection
        conn.connectTimeout = 600
        conn.readTimeout = 600
        try {
            val reply = JSONObject(conn.inputStream.bufferedReader().readText())
            if (reply.optInt("handshake") != 1) null else reply.put("host", host).put("port", port)
        } finally {
            conn.disconnect()
        }
    }.getOrNull()

    companion object {
        /** Sticky system broadcast with a "connected" extra: a USB cable to a computer is in. */
        const val USB_STATE = "android.hardware.usb.action.USB_STATE"
        const val DEFAULT_PORT = 7420
        const val MIC_REQUEST = 1
        const val CAST_REQUEST = 2
        const val NOTIFY_REQUEST = 3
        val TOKEN = Regex("^[0-9a-f]{8}$")
        const val GLASS_BG = 0xFFE8ECF2.toInt()
        /** Always-on screen: dim after this long without a touch or a key, to this brightness (0..1). */
        const val DIM_AFTER_MS = 60_000L
        const val DIM_LEVEL = 0.05f
        /** Always-on screen while in use (a touch or a key within [DIM_AFTER_MS]), 0..1. */
        const val ACTIVE_LEVEL = 0.3f
        const val TAG = "Handshake"
    }
}

object BuildInfo {
    const val VERSION = "0.3.0"
}
