package com.ejaaz.alter.phone

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.SystemClock
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

class Reply(val ok: JSONObject?, val code: String = "", val error: String = "", val more: JSONObject? = null) {
    val lost get() = code == LOST || code == "no_answer" || code == "again"

    companion object {
        const val LOST = "lost"
        const val CANCELLED = "cancelled_here"
        val lost = Reply(null, LOST, "The connection to your Mac was cut.")
        val cancelled = Reply(null, CANCELLED)
    }
}

object Link {
    enum class State { OFF, CONNECTING, UP, AWAY, NO_INTERNET, OLD }

    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate + CoroutineExceptionHandler { _, _ -> Main.now?.let { it.runOnUiThread { it.say(FAILED) } } })
    var state = State.OFF
        private set
    val busy get() = held > 0
    val away get() = state == State.AWAY || state == State.NO_INTERNET || state == State.OLD
    val unreachable get() = if (state == State.NO_INTERNET) "There is no internet on this phone." else "Your Mac is not reachable."
    var since = 0L
        private set
    var nonce = ""
        private set
    var oldText = ""
        private set
    var leaving = false
    var pairing: Job? = null
    private var wanted = false
    private var held = 0
    private var job: Job? = null
    private var wire: Wire? = null
    private var trying: Wire? = null
    private val waiting = ConcurrentHashMap<String, CompletableDeferred<Reply>>()
    private val kick = Channel<Unit>(Channel.CONFLATED)
    private var network: Network? = null
    private var watching = false

    private fun set(next: State) {
        if (state == next) return
        state = next
        since = SystemClock.elapsedRealtime()
        Store.changed()
    }

    private fun watch(context: Context) {
        if (watching) return
        watching = true
        val manager = context.getSystemService(ConnectivityManager::class.java)
        network = manager.activeNetwork?.takeIf { manager.getNetworkCapabilities(it)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true }
        manager.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(n: Network) = move(n)
            override fun onLost(n: Network) = move(null)
        })
    }

    private fun move(next: Network?) {
        scope.launch {
            if (network == next) return@launch
            network = next
            val old = wire ?: trying
            wire = null
            if (old != null) launch(Dispatchers.IO) { old.close() }
            kick.trySend(Unit)
        }
    }

    fun start(context: Context) {
        val app = context.applicationContext
        wanted = true
        watch(app)
        if (job?.isActive == true) return
        set(if (network == null) State.NO_INTERNET else State.CONNECTING)
        while (kick.tryReceive().isSuccess) Unit
        job = scope.launch { loop(app) }
    }

    fun stop() {
        wanted = false
        if (held == 0) end()
    }

    fun hold(yes: Boolean) {
        held += if (yes) 1 else -1
        if (held == 0 && !wanted) end()
    }

    private fun end() {
        job?.cancel()
        job = null
        set(State.OFF)
    }

    fun retry() {
        if (state != State.AWAY && state != State.NO_INTERNET && state != State.OLD) return
        set(if (network == null) State.NO_INTERNET else State.CONNECTING)
        if (job?.isActive == true) kick.trySend(Unit) else Main.now?.let { start(it) }
    }

    private suspend fun loop(app: Context) {
        withTimeoutOrNull(6000) { pairing?.join() }
        pairing?.cancel()
        pairing = null
        var pause = 1000L
        while (scope.isActive) {
            if (network == null) {
                set(State.NO_INTERNET)
                kick.receive()
                continue
            }
            val hello = dial(app)
            if (hello == null) {
                if (state == State.OFF || state == State.OLD || !Store.paired) return
                set(if (network == null) State.NO_INTERNET else State.AWAY)
                withTimeoutOrNull(pause) { kick.receive() }
                pause = minOf(pause * 2, 5000)
                continue
            }
            pause = 1000
            talk(app, hello)
            if (!Store.paired) return
            set(State.CONNECTING)
        }
    }

    private suspend fun <T> quiet(failed: (Throwable) -> Unit = {}, work: suspend () -> T): T? = try {
        work()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Throwable) {
        failed(e)
        null
    }

    private suspend fun dial(app: Context): Pair<Wire, JSONObject>? {
        val secret = Store.link ?: return null
        val wanted = network
        for (relay in Store.relays) {
            if (network != wanted) return null
            var removed = false
            val w = withContext(Dispatchers.IO) { withTimeoutOrNull(5000) { quiet({ removed = it is Removed }) { Wire.open(app, relay, Store.mac, secret, Wire.TALK) } } }
            trying = w
            val hello = w?.let { withContext(Dispatchers.IO) { withTimeoutOrNull(8000) { quiet {
                w.send(envelope(JSONObject().put("id", UUID.randomUUID().toString()).put("do", "hello").put("versions", JSONArray(listOf(1))).put("app", BuildConfig.VERSION_NAME).toString()))
                var said = w.next()
                while (said.has("ping")) said = w.next()
                said
            } } } }
            trying = null
            if (w != null && hello?.optJSONObject("ok") != null) return w to hello.getJSONObject("ok")
            removed = removed || w != null && (hello?.optBoolean("removed") == true || w.removed())
            if (w != null) scope.launch(Dispatchers.IO) { w.close() }
            if (removed) {
                Store.wipe(if (leaving) GOODBYE else "Your Mac removed this phone. Scan a new code to connect it again.").also { leaving = false }
                return null
            }
            if (hello?.optString("code") == "versions") {
                oldText = hello.optString("error")
                set(State.OLD)
                return null
            }
        }
        return null
    }

    private suspend fun talk(app: Context, link: Pair<Wire, JSONObject>) {
        val (w, hello) = link
        wire = w
        nonce = hello.optString("nonce")
        Store.hello(hello)
        set(State.UP)
        Store.up()
        var removed = false
        try {
            withContext(Dispatchers.IO) {
                coroutineScope {
                    launch {
                        while (true) {
                            delay(4000)
                            w.send("{\"ping\":1}")
                        }
                    }
                    launch {
                        while (true) {
                            delay(1000)
                            if (SystemClock.elapsedRealtime() - w.heard > 8000) throw IOException("silent")
                        }
                    }
                    while (true) {
                        val m = w.next()
                        when {
                            m.has("ping") -> Unit
                            m.optBoolean("removed") -> { removed = true; throw IOException("removed") }
                            m.has("id") -> waiting.remove(m.optString("id"))?.complete(
                                m.optJSONObject("ok")?.let { Reply(it) } ?: Reply(null, m.optString("code"), m.optString("error"), m)
                            )
                            m.has("chat") -> withContext(Dispatchers.Main) { Store.frame(m) }
                        }
                    }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            removed = removed || w.removed()
        } finally {
            wire = null
            nonce = ""
            waiting.values.forEach { it.complete(Reply.lost) }
            waiting.clear()
            CoroutineScope(Dispatchers.IO).launch { w.close() }
        }
        if (removed) Store.wipe(if (leaving) GOODBYE else "Your Mac removed this phone. Scan a new code to connect it again.").also { leaving = false }
    }

    private fun envelope(body: String, sig: ByteArray? = null) = JSONObject().put("body", body).apply { if (sig != null) put("sig", sig.b64()) }.toString()

    private suspend fun request(id: String, text: String): Reply {
        val w = wire ?: return Reply.lost
        val wait = CompletableDeferred<Reply>()
        waiting[id] = wait
        try {
            withContext(Dispatchers.IO) { w.send(text) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            waiting.remove(id)
            return Reply.lost
        }
        if (wire !== w && !wait.isCompleted) {
            waiting.remove(id)
            return Reply.lost
        }
        return withTimeoutOrNull(12_000) { wait.await() } ?: Reply.lost.also { waiting.remove(id) }
    }

    suspend fun ask(what: String, vararg fields: Pair<String, Any?>): Reply {
        val id = UUID.randomUUID().toString()
        return request(id, envelope(body(id, what, fields).toString()))
    }

    private fun body(id: String, what: String, fields: Array<out Pair<String, Any?>>) =
        JSONObject().put("id", id).put("do", what).apply { fields.forEach { (k, v) -> put(k, v) } }

    suspend fun signed(app: Main, touch: Touch, id: String, what: String, vararg fields: Pair<String, Any?>, sent: () -> Unit = {}): Reply {
        val secret = Store.link ?: return Reply.lost
        var shown = touch
        repeat(3) {
            val now = nonce
            if (now.isEmpty()) return Reply.lost
            val body = body(id, what, fields).put("nonce", now).toString()
            val data = "${Wire.TALK}\n${Store.mac}\n${Wire.publicKey(secret).hex()}\n$body".toByteArray()
            val sig = try {
                Keys.sign(app, shown, data)
            } catch (e: KeysGone) {
                Store.wipe(SCREEN_LOCK)
                return Reply.cancelled
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                return Reply(null, "failed", FAILED)
            } ?: return Reply.cancelled
            withTimeoutOrNull(6000) { while (nonce.isEmpty()) delay(100) }
            if (nonce == now) {
                sent()
                repeat(3) {
                    val reply = request(id, envelope(body, sig))
                    if (reply.code != "starting") return reply
                    delay(2000)
                }
                return Reply(null, "starting", "Alter is still starting on your Mac. Try again in a moment.")
            }
            if (nonce.isEmpty()) return Reply.lost
            shown = Touch(touch.title, "The connection changed. Please confirm once more.", touch.text)
        }
        return Reply.lost
    }
}

const val FAILED = "That did not work. Try again."
const val GOODBYE = "This phone is disconnected. Scan a code to connect it again."
const val SCREEN_LOCK = "Your screen lock was changed. Connect this phone again."
