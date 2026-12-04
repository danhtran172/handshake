package app.handshake.android

import android.util.Base64
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.Closeable
import java.io.DataInputStream
import java.io.EOFException
import java.io.IOException
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.security.SecureRandom

/**
 * The smallest WebSocket client the hub needs (RFC 6455, ws:// only): text and binary frames out,
 * text frames in, pings answered. The screen cast sends its H.264 frames on it, next to the page's own
 * socket, so the video never goes through the WebView. Writes block when the link is full; the cast's
 * ack window keeps that from piling up.
 */
class HubSocket(private val url: String) : Closeable {
    private val socket = Socket()
    private lateinit var input: DataInputStream
    private lateinit var output: OutputStream
    private val random = SecureRandom()
    @Volatile private var closed = false

    fun connect() {
        val uri = URI(url)
        val host = uri.host ?: throw IOException("bad url $url")
        val port = if (uri.port > 0) uri.port else 80
        socket.tcpNoDelay = true
        socket.sendBufferSize = 512 * 1024
        socket.connect(InetSocketAddress(host, port), 4000)
        input = DataInputStream(BufferedInputStream(socket.getInputStream()))
        output = BufferedOutputStream(socket.getOutputStream(), 64 * 1024)
        val key = Base64.encodeToString(ByteArray(16).also(random::nextBytes), Base64.NO_WRAP)
        val path = uri.rawPath?.ifEmpty { null } ?: "/"
        output.write(
            ("GET $path HTTP/1.1\r\nHost: $host:$port\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
                "Sec-WebSocket-Key: $key\r\nSec-WebSocket-Version: 13\r\n\r\n").toByteArray()
        )
        output.flush()
        val status = readLine()
        if (!status.contains(" 101")) throw IOException("PC từ chối: $status")
        while (readLine().isNotEmpty()) Unit
    }

    private fun readLine(): String {
        val sb = StringBuilder()
        while (true) {
            val b = input.read()
            if (b < 0) throw EOFException("closed during handshake")
            if (b == '\n'.code) return sb.toString()
            if (b != '\r'.code) sb.append(b.toChar())
        }
    }

    fun sendText(text: String) = send(OP_TEXT, text.toByteArray())

    /** One binary message made of [parts] (header, codec config, frame), without copying them together first. */
    fun sendBinary(vararg parts: ByteArray) = send(OP_BINARY, *parts)

    @Synchronized
    private fun send(opcode: Int, vararg parts: ByteArray) {
        if (closed) throw IOException("closed")
        val length = parts.sumOf { it.size }
        output.write(0x80 or opcode)
        when {
            length < 126 -> output.write(0x80 or length)
            length < 65536 -> {
                output.write(0x80 or 126)
                output.write(length ushr 8)
                output.write(length and 0xff)
            }
            else -> {
                output.write(0x80 or 127)
                for (shift in 56 downTo 0 step 8) output.write(((length.toLong() ushr shift) and 0xff).toInt())
            }
        }
        // Client frames must be masked
        val mask = ByteArray(4).also(random::nextBytes)
        output.write(mask)
        var offset = 0
        for (part in parts) {
            val masked = ByteArray(part.size)
            for (i in part.indices) masked[i] = (part[i].toInt() xor mask[(offset + i) and 3].toInt()).toByte()
            offset += part.size
            output.write(masked)
        }
        output.flush()
    }

    /** Blocks, handing every text message to [onText], until the hub or [close] ends the connection. */
    fun readLoop(onText: (String) -> Unit) {
        while (!closed) {
            val b0 = input.readUnsignedByte()
            val b1 = input.readUnsignedByte()
            var length = (b1 and 0x7f).toLong()
            if (length == 126L) length = input.readUnsignedShort().toLong()
            else if (length == 127L) length = input.readLong()
            if (length > 16L * 1024 * 1024) throw IOException("message too large")
            val mask = if (b1 and 0x80 != 0) ByteArray(4).also { input.readFully(it) } else null
            val data = ByteArray(length.toInt())
            input.readFully(data)
            if (mask != null) for (i in data.indices) data[i] = (data[i].toInt() xor mask[i and 3].toInt()).toByte()
            when (b0 and 0x0f) {
                OP_TEXT -> onText(String(data))
                OP_PING -> send(OP_PONG, data)
                OP_CLOSE -> return
            }
        }
    }

    override fun close() {
        closed = true
        runCatching { socket.close() }
    }

    private companion object {
        const val OP_TEXT = 0x1
        const val OP_BINARY = 0x2
        const val OP_CLOSE = 0x8
        const val OP_PING = 0x9
        const val OP_PONG = 0xA
    }
}
