package app.handshake.android

import android.content.Context
import android.net.ConnectivityManager
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.SocketTimeoutException

/**
 * Finds Handshake PCs on the LAN: broadcasts "HANDSHAKE?" to the ports the PC may listen on
 * (it moves up from 7420 when the port is taken) and collects the JSON replies:
 * { handshake: 1, name, port, addresses } plus the address the reply came from.
 */
object Discovery {
    private val PORTS = 7420..7425
    private const val WAIT_MS = 1500L

    fun scan(context: Context): List<JSONObject> {
        val found = LinkedHashMap<String, JSONObject>()
        try {
            DatagramSocket().use { socket ->
                socket.broadcast = true
                socket.soTimeout = 250
                val message = "HANDSHAKE?".toByteArray()
                val targets = listOfNotNull(InetAddress.getByName("255.255.255.255"), subnetBroadcast(context)).distinct()
                for (port in PORTS) for (target in targets) {
                    runCatching { socket.send(DatagramPacket(message, message.size, target, port)) }
                }
                val buffer = ByteArray(4096)
                val deadline = System.currentTimeMillis() + WAIT_MS
                while (System.currentTimeMillis() < deadline) {
                    val packet = DatagramPacket(buffer, buffer.size)
                    try {
                        socket.receive(packet)
                    } catch (_: SocketTimeoutException) {
                        continue
                    }
                    val reply = runCatching { JSONObject(String(packet.data, 0, packet.length, Charsets.UTF_8)) }.getOrNull() ?: continue
                    if (reply.optInt("handshake") != 1) continue
                    val host = packet.address.hostAddress ?: continue
                    reply.put("host", host)
                    found["$host:${reply.optInt("port")}"] = reply
                }
            }
        } catch (_: Exception) {
            // No network: return whatever was found
        }
        return found.values.toList()
    }

    /** Broadcast address of the Wi-Fi subnet (some routers drop 255.255.255.255). */
    private fun subnetBroadcast(context: Context): InetAddress? {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return null
        val link = cm.getLinkProperties(cm.activeNetwork) ?: return null
        val la = link.linkAddresses.firstOrNull { it.address is Inet4Address } ?: return null
        val ip = la.address.address
        val prefix = la.prefixLength
        val value = ((ip[0].toInt() and 0xff) shl 24) or ((ip[1].toInt() and 0xff) shl 16) or
            ((ip[2].toInt() and 0xff) shl 8) or (ip[3].toInt() and 0xff)
        val mask = if (prefix == 0) 0 else -1 shl (32 - prefix)
        val bcast = value or mask.inv()
        return InetAddress.getByAddress(
            byteArrayOf((bcast ushr 24).toByte(), (bcast ushr 16).toByte(), (bcast ushr 8).toByte(), bcast.toByte())
        )
    }
}
