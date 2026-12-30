package com.ejaaz.alter.phone

import android.content.Context
import android.os.SystemClock
import computer.iroh.BiStream
import computer.iroh.Connection
import computer.iroh.Endpoint
import computer.iroh.EndpointAddr
import computer.iroh.EndpointId
import computer.iroh.EndpointOptions
import computer.iroh.IrohAndroid
import computer.iroh.RelayMode
import computer.iroh.SecretKey
import computer.iroh.presetMinimal
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.io.IOException
import java.nio.ByteBuffer

class Removed : IOException("removed")

class Wire private constructor(private val end: Endpoint, private val connection: Connection, stream: BiStream) {
    private val out = stream.send()
    private val into = stream.recv()
    private val writing = Mutex()
    @Volatile var heard = SystemClock.elapsedRealtime()
        private set

    suspend fun send(text: String) {
        val body = text.toByteArray()
        if (body.size > 262_144) throw IOException("too long")
        writing.withLock { out.writeAll(ByteBuffer.allocate(4 + body.size).putInt(body.size).put(body).array()) }
    }

    private suspend fun take(size: Int): ByteArray {
        val all = ByteArray(size)
        var have = 0
        while (have < size) {
            val part = into.read(minOf(size - have, 16_384).toUInt())
            if (part.isEmpty()) throw IOException("closed")
            part.copyInto(all, have)
            have += part.size
            heard = SystemClock.elapsedRealtime()
        }
        return all
    }

    suspend fun next(): JSONObject {
        val size = ByteBuffer.wrap(take(4)).int
        if (size !in 0..2_097_152) throw IOException("too long")
        return JSONObject(String(take(size)))
    }

    fun removed() = removed(connection)

    suspend fun close(why: Long = 0) = withContext(NonCancellable) {
        withTimeoutOrNull(1500) {
            runCatching { connection.close(why, ByteArray(0)) }
            runCatching { end.shutdown() }
        }
        Unit
    }

    companion object {
        const val PAIR = "alter/pair/1"
        const val TALK = "alter/1"
        const val QUIT = 5L
        @Volatile private var ready = false

        @Synchronized
        fun prepare(context: Context) {
            if (ready) return
            System.loadLibrary("iroh_ffi")
            IrohAndroid.installAndroidContext(context.applicationContext)
            ready = true
        }

        private fun removed(c: Connection) = c.closeReason()?.let { "removed" in it } == true

        fun newKey(): ByteArray = SecretKey.generate().toBytes()
        fun publicKey(secret: ByteArray): ByteArray = SecretKey.fromBytes(secret).public().toBytes()

        suspend fun open(context: Context, relay: String, mac: String, secret: ByteArray, name: String): Wire {
            prepare(context)
            val end = Endpoint.bind(EndpointOptions(preset = presetMinimal(), secretKey = secret, relayMode = RelayMode.customFromUrls(listOf(relay))))
            try {
                val connection = end.connect(EndpointAddr(EndpointId.fromString(mac), relay, emptyList()), name.toByteArray())
                val stream = try {
                    connection.openBi()
                } catch (e: Throwable) {
                    throw if (removed(connection)) Removed() else e
                }
                return Wire(end, connection, stream)
            } catch (e: Throwable) {
                withContext(NonCancellable) { withTimeoutOrNull(1500) { runCatching { end.shutdown() } } }
                throw if (e is CancellationException || e is Removed) e else IOException(e.toString())
            }
        }
    }
}
