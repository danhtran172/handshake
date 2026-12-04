package app.handshake.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.DisplayMetrics
import android.view.Display
import android.view.Surface
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Phone screen to the PC (Phone Cast, mirror mode): MediaProjection -> hardware H.264 (MediaCodec) -> its own
 * socket to the hub, as a "feed" of the phone the page is connected as. Same frames and acks as the browser's
 * "stream" transport (src/shared/wsvideo.js), so the PC's cast window shows both the same way, over Wi-Fi
 * or the USB cable alike.
 *
 * Flow control: at most a few frames wait for the PC's ack. Frames out of the encoder cannot simply be skipped
 * (the next ones depend on them), so when the window is full the cast drops until a fresh key frame it asked for.
 */
class ScreenCastService : Service() {
    private class Params(val url: String, val token: String, val device: String, val fps: Int, val kbps: Int)

    private val main by lazy { Handler(Looper.getMainLooper()) }
    private val displays by lazy { getSystemService(DisplayManager::class.java) }
    private var params: Params? = null
    private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    @Volatile private var encoder: CastEncoder? = null
    @Volatile private var hub: HubSocket? = null
    private var finished = false

    // Flow control, guarded by `lock`
    private val lock = Any()
    private var seq = 0L
    private var acked = 0L
    private var lastAckAt = 0L
    private var waitKey = true
    private var config = ByteArray(0)

    private val rotation = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(id: Int) = Unit
        override fun onDisplayRemoved(id: Int) = Unit
        override fun onDisplayChanged(id: Int) {
            if (id == Display.DEFAULT_DISPLAY) resizeIfTurned()
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            finish("stopped", null)
            return START_NOT_STICKY
        }
        if (projection != null || intent == null) return START_NOT_STICKY
        instance = this
        // The foreground service has to be up before the projection is taken (Android 14)
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        else startForeground(NOTIFICATION_ID, notification())

        val p = Params(
            intent.getStringExtra(EXTRA_URL) ?: "",
            intent.getStringExtra(EXTRA_TOKEN) ?: "",
            intent.getStringExtra(EXTRA_DEVICE) ?: "",
            intent.getIntExtra(EXTRA_FPS, 60).coerceIn(10, 60),
            intent.getIntExtra(EXTRA_KBPS, 8000).coerceIn(1000, 40000),
        )
        params = p
        @Suppress("DEPRECATION")
        val data: Intent? = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(EXTRA_DATA, Intent::class.java) else intent.getParcelableExtra(EXTRA_DATA)
        val mpm = getSystemService(MediaProjectionManager::class.java)
        val mp = data?.let { runCatching { mpm.getMediaProjection(intent.getIntExtra(EXTRA_CODE, 0), it) }.getOrNull() }
        if (mp == null) {
            finish("error", "Không lấy được quyền ghi màn hình")
            return START_NOT_STICKY
        }
        projection = mp
        mp.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() = finish("stopped", null)
        }, main)
        Thread({ connect(p) }, "cast-hub").start()
        return START_NOT_STICKY
    }

    private fun connect(p: Params) {
        val socket = HubSocket(p.url)
        try {
            socket.connect()
            socket.sendText(JSONObject().put("t", "hello").put("role", "feed").put("token", p.token).put("device", p.device).toString())
        } catch (e: Exception) {
            socket.close()
            main.post { finish("error", "Không nối được tới PC (${e.message})") }
            return
        }
        hub = socket
        main.post { startCapture() }
        try {
            socket.readLoop(::onHubText)
        } catch (_: Exception) {
        }
        // The hub closed the feed: session over, phone page gone, or PC gone
        main.post { finish("stopped", null) }
    }

    private fun startCapture() {
        val mp = projection ?: return
        val p = params ?: return
        val (w, h, dpi) = screenSize()
        val enc = runCatching { CastEncoder(w, h, p.fps, p.kbps) }.getOrElse {
            return finish("error", "Không mở được bộ nén H.264 (${it.message})")
        }
        synchronized(lock) {
            lastAckAt = SystemClock.elapsedRealtime()
            waitKey = true
        }
        encoder = enc
        display = mp.createVirtualDisplay("Handshake", enc.width, enc.height, dpi, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, enc.surface, null, null)
        displays.registerDisplayListener(rotation, main)
        listener?.invoke("live", null)
    }

    /** Turning the phone swaps width and height: a new encoder of the new shape, same virtual display. */
    private fun resizeIfTurned() {
        val old = encoder ?: return
        val p = params ?: return
        val (w, h, dpi) = screenSize()
        if ((w > h) == (old.width > old.height)) return
        val enc = runCatching { CastEncoder(w, h, p.fps, p.kbps) }.getOrNull() ?: return
        synchronized(lock) { waitKey = true }
        encoder = enc
        display?.resize(enc.width, enc.height, dpi)
        display?.surface = enc.surface
        old.stop()
    }

    /** Real screen size, long side at most [MAX_LONG] (the encoder may lower it further), multiples of 16. */
    private fun screenSize(): Triple<Int, Int, Int> {
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        displays.getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(metrics)
        val scale = minOf(1.0, MAX_LONG.toDouble() / maxOf(metrics.widthPixels, metrics.heightPixels))
        val w = (metrics.widthPixels * scale).toInt() / 16 * 16
        val h = (metrics.heightPixels * scale).toInt() / 16 * 16
        return Triple(w, h, metrics.densityDpi)
    }

    // ------------------------------------------------------------------ hub

    private fun signal(data: JSONObject) {
        runCatching { hub?.sendText(JSONObject().put("t", "signal").put("to", "pc").put("data", data).toString()) }
    }

    /** Signals the cast window sent the phone: { ack: n }, { key: 1 }, { failed: "…" } */
    private fun onHubText(text: String) {
        val msg = runCatching { JSONObject(text) }.getOrNull() ?: return
        if (msg.optString("t") != "signal") return
        val data = msg.optJSONObject("data") ?: return
        if (data.has("ack")) synchronized(lock) {
            acked = maxOf(acked, minOf(data.optLong("ack"), seq))
            lastAckAt = SystemClock.elapsedRealtime()
        }
        if (data.optInt("key") == 1) {
            synchronized(lock) { acked = seq }
            encoder?.requestKey()
        }
        if (data.has("failed")) main.post { finish("error", data.optString("failed")) }
    }

    private fun onConfig(enc: CastEncoder, csd: ByteArray) {
        if (enc !== encoder) return
        synchronized(lock) { config = csd }
        signal(JSONObject().put("stream", JSONObject().put("codec", codecString(csd)).put("width", enc.width).put("height", enc.height)))
    }

    private fun onFrame(enc: CastEncoder, frame: ByteArray, key: Boolean, timeMs: Long) {
        if (enc !== encoder) return
        val socket = hub ?: return
        val maxInflight = (params?.fps ?: 60).let { (it / 16).coerceIn(2, 7) }
        val header: ByteArray
        val csd: ByteArray
        synchronized(lock) {
            val now = SystemClock.elapsedRealtime()
            // Nothing acknowledged for a while: the window on the PC started over
            if (seq > acked && now - lastAckAt > ACK_TIMEOUT_MS) {
                acked = seq
                waitKey = true
            }
            if (waitKey && !key || seq - acked >= maxInflight) {
                waitKey = true
                enc.requestKey()
                return
            }
            waitKey = false
            seq++
            header = ByteBuffer.allocate(HEADER).order(ByteOrder.LITTLE_ENDIAN)
                .put(MAGIC).put((if (key) 1 else 0).toByte()).putShort(0).putInt(seq.toInt()).putInt(timeMs.toInt()).array()
            // SPS/PPS go with every key frame, so the PC can start from any of them
            csd = if (key) config else EMPTY
        }
        try {
            socket.sendBinary(header, csd, frame)
        } catch (_: Exception) {
            socket.close()
        }
    }

    // ------------------------------------------------------------------ lifecycle

    private fun finish(status: String, text: String?) {
        if (finished) return
        finished = true
        if (instance === this) instance = null
        runCatching { displays.unregisterDisplayListener(rotation) }
        encoder?.stop()
        encoder = null
        display?.release()
        display = null
        hub?.close()
        hub = null
        projection?.stop()
        projection = null
        listener?.invoke(status, text)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        finish("stopped", null)
        super.onDestroy()
    }

    private fun notification(): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Phát màn hình lên PC", NotificationManager.IMPORTANCE_LOW))
        val stop = PendingIntent.getService(this, 1, Intent(this, ScreenCastService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        val open = PendingIntent.getActivity(this, 2, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.presence_video_online)
            .setContentTitle("Đang phát màn hình lên PC")
            .setContentText("Handshake · Phone Cast")
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, "Dừng", stop).build())
            .build()
    }

    // ------------------------------------------------------------------ encoder

    /** Hardware H.264 fed by a Surface; its output thread hands config and frames to the service. */
    private inner class CastEncoder(maxW: Int, maxH: Int, fps: Int, kbps: Int) {
        private val codec = MediaCodec.createEncoderByType(MIME)
        val width: Int
        val height: Int
        val surface: Surface
        @Volatile private var running = true
        private var lastKeyAsk = 0L
        private val thread: Thread

        init {
            val caps = codec.codecInfo.getCapabilitiesForType(MIME).videoCapabilities
            var w = maxW
            var h = maxH
            // Older encoders top out at 1920×1088 in one orientation: shrink until the size is accepted
            while (!caps.isSizeSupported(w, h) && w > 320 && h > 320) {
                w = (w * 0.85).toInt() / 16 * 16
                h = (h * 0.85).toInt() / 16 * 16
            }
            width = w
            height = h
            val format = MediaFormat.createVideoFormat(MIME, w, h).apply {
                setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
                setInteger(MediaFormat.KEY_BIT_RATE, caps.bitrateRange.clamp(kbps * 1000))
                setInteger(MediaFormat.KEY_FRAME_RATE, fps)
                // A TCP link loses nothing: key frames only when the PC asks for one
                setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 10)
                // A still screen produces no frames; repeat the last one so it sharpens up on the PC
                setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 250_000)
                setInteger(MediaFormat.KEY_PRIORITY, 0)
                if (Build.VERSION.SDK_INT >= 29) setFloat(MediaFormat.KEY_MAX_FPS_TO_ENCODER, fps.toFloat())
                if (Build.VERSION.SDK_INT >= 30) setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
            }
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            surface = codec.createInputSurface()
            codec.start()
            thread = Thread({ drain() }, "cast-encoder").apply {
                priority = Thread.MAX_PRIORITY
                start()
            }
        }

        private fun drain() {
            val info = MediaCodec.BufferInfo()
            while (running) {
                val index = try {
                    codec.dequeueOutputBuffer(info, 100_000)
                } catch (_: IllegalStateException) {
                    return
                }
                if (index < 0) continue
                val buffer = codec.getOutputBuffer(index)
                val bytes = ByteArray(info.size)
                buffer?.position(info.offset)
                buffer?.get(bytes)
                codec.releaseOutputBuffer(index, false)
                if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) onConfig(this, bytes)
                else if (bytes.isNotEmpty()) onFrame(this, bytes, info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME != 0, info.presentationTimeUs / 1000)
            }
        }

        fun requestKey() {
            val now = SystemClock.elapsedRealtime()
            if (now - lastKeyAsk < 200) return
            lastKeyAsk = now
            runCatching { codec.setParameters(Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0) }) }
        }

        fun stop() {
            running = false
            runCatching { thread.join(500) }
            runCatching { codec.stop() }
            runCatching { codec.release() }
            surface.release()
        }
    }

    companion object {
        const val ACTION_STOP = "app.handshake.android.CAST_STOP"
        const val EXTRA_CODE = "code"
        const val EXTRA_DATA = "data"
        const val EXTRA_URL = "url"
        const val EXTRA_TOKEN = "token"
        const val EXTRA_DEVICE = "device"
        const val EXTRA_FPS = "fps"
        const val EXTRA_KBPS = "kbps"
        private const val CHANNEL = "cast"
        private const val NOTIFICATION_ID = 7
        private const val MIME = MediaFormat.MIMETYPE_VIDEO_AVC
        private const val MAX_LONG = 1920
        private const val ACK_TIMEOUT_MS = 2000L
        // Same header as src/shared/wsvideo.js
        private const val HEADER = 12
        private const val MAGIC: Byte = 0x48
        private val EMPTY = ByteArray(0)

        /** Status for the page: "live", "stopped", "error" (with a message). Called on the main thread. */
        var listener: ((String, String?) -> Unit)? = null

        /** The running cast, so the page can stop it without starting the service again. */
        @Volatile var instance: ScreenCastService? = null
            private set

        fun stopRunning() {
            instance?.let { s -> s.main.post { s.finish("stopped", null) } }
        }

        /** "avc1.PPCCLL" from the SPS in the codec config (Annex B), what WebCodecs needs to set up its decoder. */
        fun codecString(csd: ByteArray): String {
            for (i in 0 until csd.size - 7) {
                val start = csd[i].toInt() == 0 && csd[i + 1].toInt() == 0 && csd[i + 2].toInt() == 1
                if (start && csd[i + 3].toInt() and 0x1f == 7) {
                    return "avc1.%02x%02x%02x".format(csd[i + 4].toInt() and 0xff, csd[i + 5].toInt() and 0xff, csd[i + 6].toInt() and 0xff)
                }
            }
            return "avc1.42e01f"
        }
    }
}
