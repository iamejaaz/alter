package com.ejaaz.alter.phone

import android.annotation.SuppressLint
import android.app.Application
import android.content.Context
import android.content.SharedPreferences
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.TreeMap
import java.util.UUID

class App : Application() {
    override fun onCreate() {
        super.onCreate()
        Store.begin(this)
    }
}

data class ChatRow(val chat: String, val title: String, val at: Long, val state: String, val unread: Boolean, val pinned: Boolean, val project: String, val mode: String) {
    fun json(): JSONObject = JSONObject().put("chat", chat).put("title", title).put("at", at).put("state", state).put("unread", unread).put("pinned", pinned).put("project", project).put("mode", mode)

    fun has(words: String): Boolean {
        val low = title.lowercase()
        return words.lowercase().split(Regex("\\s+")).all { it in low }
    }

    companion object {
        fun of(o: JSONObject) = ChatRow(o.optString("chat"), o.optString("title").ifBlank { "New chat" }, o.optLong("at"), o.optString("state"), o.optBoolean("unread"), o.optBoolean("pinned"), o.optString("project"), o.optString("mode"))
    }
}

class Msg(val i: Int, val mine: Boolean, val text: String, val at: Long, val req: String, val cut: Boolean, val files: String) {
    var blocks: List<Block>? = null
    fun json(): JSONObject = JSONObject().put("i", i).put("role", if (mine) "user" else "assistant").put("text", text).put("at", at).put("req", req).put("cut", cut).put("files", files)
    fun plus(more: String) = Msg(i, mine, text + more, at, req, cut, files)

    companion object {
        fun of(o: JSONObject) = Msg(o.optInt("i", -1), o.optString("role") == "user", o.optString("text"), o.optLong("at"), o.word("req"), o.optBoolean("cut"), o.word("files"))
    }
}

data class Option(val label: String, val description: String)
data class Question(val question: String, val header: String, val several: Boolean, val options: List<Option>)
data class Ask(val id: String, val kind: String, val title: String, val detail: String, val note: String, val here: Boolean, val card: String, val questions: List<Question>)
class Answering(ask: Ask) {
    val picked = ask.questions.map { LinkedHashSet<String>() }
    val typed = ask.questions.map { "" }.toMutableList()
    var at = 0
    var read = false
}

data class Queued(val text: String, val req: String)

enum class Going { SENDING, SENT, UNSURE, FAILED }
class Out(val id: String, val chat: String, val text: String, val mode: String, var going: Going, var why: String = "", val was: String = "")

data class Fresh(val id: String, val project: String = "", val name: String = "", val text: String = "", val going: Going? = null, val why: String = "")

class Found(val find: String, val rows: List<ChatRow>, val next: String)

class Did(val i: Int, val block: Int, val text: String)

class Talk(val chat: String) {
    var boot = ""
    var rev = 0L
    var title = ""
    var mode = ""
    var forced = false
    var running = false
    var run = ""
    var step = ""
    var notice = ""
    var error = ""
    var blocked = ""
    var queued: List<Queued> = emptyList()
    var asks: List<Ask> = emptyList()
    val messages = TreeMap<Int, Msg>()
    val did = ArrayList<Did>()
    val answering = HashMap<Ask, Answering>()
    var loaded = false
    var fresh = false
    var asked = 0L
    var gone = false
    var older = false
    var start = false

    fun apply(f: JSONObject) {
        val next = f.optString("boot")
        val had = HashMap(messages)
        if (next != boot || f.optBoolean("whole")) {
            messages.clear()
            start = false
        }
        boot = next
        rev = f.optLong("rev")
        f.optJSONObject("base")?.let { b ->
            title = b.optString("title").ifBlank { "New chat" }
            mode = b.optString("mode")
            forced = b.optBoolean("forced")
            running = b.optBoolean("running")
            run = b.word("run")
            step = b.word("step")
            notice = b.word("notice")
            error = b.word("error")
            blocked = b.word("blocked")
            queued = b.optJSONArray("queued").objects().map { Queued(it.optString("text"), it.word("req")) }
            asks = b.optJSONArray("asks").objects().map(::ask)
            answering.keys.retainAll(asks.toSet())
            b.optInt("count", -1).takeIf { it >= 0 }?.let { count ->
                messages.tailMap(count, true).clear()
                did.removeAll { it.i >= count }
            }
        }
        val first = messages.keys.firstOrNull()
        f.optJSONArray("set").objects().map(Msg::of).filter { it.i >= maxOf(0, first ?: 0) }.forEach { m ->
            m.blocks = had[m.i]?.takeIf { it.text == m.text }?.blocks
            messages[m.i] = m
        }
        f.optJSONArray("add").objects().forEach { o -> messages[o.optInt("i", -1)]?.let { messages[it.i] = it.plus(o.optString("text")) } }
        if (messages.keys.firstOrNull() == 0) start = true
        loaded = true
        fresh = true
    }

    fun json(): JSONObject {
        val last = ArrayList<Msg>()
        var room = KEPT_TEXT
        for (m in messages.descendingMap().values) {
            if (last.size == KEPT_MESSAGES || m.text.length > room) break
            room -= m.text.length
            last += m
        }
        val whole = last.isNotEmpty() || messages.isEmpty()
        if (!whole) messages.lastEntry()!!.value.let { last += Msg(it.i, it.mine, it.text.take(KEPT_TEXT), it.at, it.req, true, it.files) }
        return JSONObject().put("chat", chat).put("boot", if (whole) boot else "").put("rev", if (whole) rev else 0).put("title", title).put("mode", mode).put("notice", notice).put("error", error).put("blocked", blocked)
            .put("queued", JSONArray(queued.map { JSONObject().put("text", it.text).put("req", it.req) })).put("messages", JSONArray(last.reversed().map { it.json() }))
            .put("did", JSONArray(did.map { JSONObject().put("i", it.i).put("block", it.block).put("text", it.text) }))
    }

    companion object {
        private const val KEPT_MESSAGES = 20
        private const val KEPT_TEXT = 100_000

        fun of(o: JSONObject) = Talk(o.optString("chat")).apply {
            boot = o.optString("boot")
            rev = o.optLong("rev")
            title = o.optString("title")
            mode = o.optString("mode")
            notice = o.optString("notice")
            error = o.optString("error")
            blocked = o.optString("blocked")
            queued = o.optJSONArray("queued").objects().map { Queued(it.optString("text"), it.optString("req")) }
            o.optJSONArray("messages").objects().map(Msg::of).forEach { messages[it.i] = it }
            o.optJSONArray("did").objects().forEach { did += Did(it.optInt("i"), it.optInt("block"), it.optString("text")) }
            start = messages.isNotEmpty() && messages.firstKey() == 0
            loaded = true
        }
    }

    private fun ask(o: JSONObject) = Ask(o.optString("id"), o.optString("kind"), o.word("title"), o.word("detail"), o.word("note"), o.optBoolean("here"), o.word("card"),
        o.optJSONArray("questions").objects().map { q ->
            Question(q.word("question"), q.word("header"), q.optBoolean("multiSelect"), q.optJSONArray("options").objects().map { Option(it.word("label"), it.word("description")) })
        })
}

fun JSONObject.word(name: String): String = if (isNull(name)) "" else optString(name)
fun JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }
fun JSONArray?.words(): List<String> = if (this == null) emptyList() else (0 until length()).map { optString(it) }

const val SLOW = 700L

@SuppressLint("StaticFieldLeak")
object Store {
    private const val JUST_READ = -1L
    private const val KEPT = 10
    private lateinit var context: Context
    private lateinit var prefs: SharedPreferences
    private lateinit var saved: File
    private lateinit var chats: File
    private val handler = Handler(Looper.getMainLooper())
    private var told = false
    private var saving: Job? = null
    private var polling: Job? = null

    var link: ByteArray? = null
        private set
    var rows: List<ChatRow>? = null
        private set
    private var listRev = ""
    private var next = ""
    var older: List<ChatRow> = emptyList()
        private set
    private var olderFrom = ""
    private var olderNext = ""
    private var more: Job? = null
    val hasOlder get() = next.isNotEmpty() && (olderFrom != next || olderNext.isNotEmpty())
    var find = ""
        private set
    var found: Found? = null
        private set
    private var searching: Job? = null
    var talk: Talk? = null
        private set
    val drafts = HashMap<String, String>()
    val outs = ArrayList<Out>()
    var fresh = Fresh(UUID.randomUUID().toString())
        private set
    private var checking: Job? = null
    private val read = HashMap<String, Long>()
    private val kept = LinkedHashMap<String, Talk>()
    var message = ""
    var openWaiting = false

    fun begin(app: Context) {
        context = app
        prefs = app.getSharedPreferences("phone", Context.MODE_PRIVATE)
        saved = File(app.filesDir, "saved")
        chats = File(app.filesDir, "chats")
    }

    val paired get() = prefs.contains("sealed")
    val sealed get() = prefs.getString("sealed", "")!!.unb64()
    val mac get() = prefs.getString("mac", "")!!
    val macName get() = prefs.getString("name", null) ?: "your Mac"
    val relays get() = JSONArray(prefs.getString("relays", "[]")).words()
    val pushKey get() = prefs.getString("pushKey", "")!!
    val token get() = prefs.getString("token", "")!!
    val seen get() = prefs.getLong("seen", 0)
    val renewBy get() = prefs.getLong("renewBy", 0)
    val alter get() = prefs.getString("alter", "")!!
    var pushUrl
        get() = prefs.getString("pushUrl", "")!!
        set(value) = prefs.edit().putString("pushUrl", value).apply()
    var pushSent
        get() = prefs.getString("pushSent", "")!!
        set(value) = prefs.edit().putString("pushSent", value).apply()
    var noticesLater
        get() = prefs.getBoolean("noticesLater", false)
        set(value) = prefs.edit().putBoolean("noticesLater", value).apply()

    fun pair(mac: String, sealed: ByteArray, secret: ByteArray, done: JSONObject) {
        saved.delete()
        chats.deleteRecursively()
        prefs.edit().clear().putString("mac", mac).putString("sealed", sealed.b64()).putString("name", done.optString("mac")).putString("relays", done.getJSONArray("relays").toString())
            .putString("pushKey", done.optString("pushKey")).putString("token", UUID.randomUUID().toString()).putLong("seen", System.currentTimeMillis()).commit()
        link = secret
    }

    fun hello(h: JSONObject) {
        prefs.edit().apply {
            h.optJSONArray("relays")?.takeIf { it.length() > 0 }?.let { putString("relays", it.toString()) }
            if (h.word("pushKey").isNotEmpty()) putString("pushKey", h.word("pushKey"))
            putString("name", h.word("mac").ifBlank { macName })
            putString("alter", h.word("alter"))
            putLong("renewBy", h.optLong("renewBy"))
            putLong("seen", System.currentTimeMillis())
        }.apply()
    }

    fun renewed(at: Long) {
        prefs.edit().putLong("renewBy", at).apply()
        changed()
    }

    fun changed() {
        if (told) return
        told = true
        handler.post {
            told = false
            Main.now?.changed()
        }
    }

    suspend fun unlocked(secret: ByteArray) {
        val old = withContext(Dispatchers.IO) { runCatching { JSONObject(String(Keys.open(secret, saved.readBytes()))) }.getOrNull() }
        link = secret
        if (old != null && rows == null) {
            rows = old.optJSONArray("chats").objects().map(ChatRow::of)
            next = old.optString("next")
            old.optJSONObject("drafts")?.let { d -> d.keys().forEach { drafts[it] = d.optString(it) } }
            old.optJSONObject("read")?.let { r -> r.keys().forEach { read[it] = r.optLong(it) } }
            old.optJSONArray("outs").objects().forEach { outs += Out(it.optString("id"), it.optString("chat"), it.optString("text"), it.optString("mode"), Going.UNSURE, was = it.optString("was")) }
            old.optJSONObject("fresh")?.let { fresh = Fresh(it.optString("id"), it.optString("project"), it.optString("name"), it.optString("text"), if (it.optBoolean("tried")) Going.UNSURE else null) }
        }
        changed()
    }

    fun save(now: Boolean = false) {
        val secret = link ?: return
        saving?.cancel()
        saving = Link.scope.launch {
            if (!now) delay(1500)
            val all = JSONObject().put("chats", JSONArray((rows ?: return@launch).map { it.json() })).put("next", next).put("drafts", JSONObject(drafts.filterValues { it.isNotBlank() })).put("read", JSONObject(read.filterValues { it > 0 }))
                .put("fresh", fresh.let { JSONObject().put("id", it.id).put("project", it.project).put("name", it.name).put("text", it.text).put("tried", it.going != null && it.why.isEmpty()) })
                .put("outs", JSONArray(outs.map { JSONObject().put("id", it.id).put("chat", it.chat).put("text", it.text).put("mode", it.mode).put("was", it.was) }))
            withContext(Dispatchers.IO) {
                if (!paired) return@withContext
                val part = File(saved.path + ".part")
                part.writeBytes(Keys.seal(secret, all.toString().toByteArray()))
                part.renameTo(saved)
            }
        }
    }

    fun lock() {
        Link.stop()
        link?.fill(0)
        link = null
        rows = null
        listRev = ""
        next = ""
        older = emptyList()
        olderFrom = ""
        olderNext = ""
        more?.cancel()
        find = ""
        found = null
        searching?.cancel()
        talk = null
        kept.clear()
        drafts.clear()
        read.clear()
        outs.clear()
        fresh = Fresh(UUID.randomUUID().toString())
        changed()
    }

    fun wipe(why: String) {
        message = why
        saving?.cancel()
        lock()
        prefs.edit().clear().commit()
        saved.delete()
        chats.deleteRecursively()
        Keys.wipe()
        Push.clear(context)
        Main.lastChat = null
        Main.now?.home()
        changed()
    }

    fun seenNow() = prefs.edit().putLong("seen", System.currentTimeMillis()).apply()

    fun up() {
        listRev = if (rows == null) "" else listRev
        poll()
        search()
        talk?.let { follow(it) }
        if (fresh.going == Going.UNSURE) checkFresh()
    }

    fun poll() {
        polling?.cancel()
        polling = Link.scope.launch {
            while (Link.state == Link.State.UP) {
                if (Main.now?.showsList() == true || Main.now?.showsChat() == true) load()
                delay(5000)
            }
        }
    }

    private suspend fun load() {
        val reply = Link.ask("list", "after" to listRev).ok ?: return
        seenNow()
        if (reply.optBoolean("same")) {
            rows?.let(::settle)
            if (older.isNotEmpty() && olderFrom != next) loadMore()
            showWaiting()
            return
        }
        listRev = reply.optString("rev")
        val now = reply.optJSONArray("chats").objects().map(ChatRow::of)
        next = reply.word("next")
        val names = (now + older + found?.rows.orEmpty()).map { it.chat }.toSet()
        read.keys.retainAll(names)
        settle(now)
        forgetBut(names)
        rows = now.map(::seen)
        if (next.isEmpty()) older = emptyList()
        else if (older.isNotEmpty() && olderFrom != next) loadMore()
        if (rows!!.none { it.state == "waiting" }) Push.clear(context)
        showWaiting()
        save()
        changed()
    }

    private fun showWaiting() {
        if (!openWaiting) return
        openWaiting = false
        rows?.singleOrNull { it.state == "waiting" }?.let { Main.now?.open(it.chat) }
    }

    private fun seen(r: ChatRow) = if (r.unread && (r.chat == talk?.chat || r.at <= (read[r.chat] ?: 0))) r.copy(unread = false) else r

    private suspend fun page(find: String, after: String): Pair<List<ChatRow>, String>? {
        val ok = Link.ask("chats", "find" to find, "after" to after).ok ?: return null
        val rows = ok.optJSONArray("chats").objects().map(ChatRow::of)
        settle(rows)
        return rows.map(::seen) to ok.word("next")
    }

    fun loadMore() {
        if (more?.isActive == true || !hasOlder || Link.state != Link.State.UP) return
        more = Link.scope.launch {
            val from = next
            val stale = olderFrom != from
            val want = if (stale) older.size else older.size + 1
            var got = if (stale) emptyList() else older
            var after = if (stale) from else olderNext
            do {
                val (rows, last) = page("", after) ?: return@launch delay(2000).also { changed() }
                got = got + rows
                after = last
            } while (after.isNotEmpty() && got.size < want)
            older = got.distinctBy { it.chat }
            olderFrom = from
            olderNext = after
            changed()
        }
    }

    fun look(words: String) {
        val next = words.trim().replace(Regex("\\s+"), " ")
        if (next == find) return
        find = next
        if (find.isEmpty()) found = null
        search()
        changed()
    }

    private fun search() {
        if (searching?.isActive == true) return
        searching = Link.scope.launch {
            while (find.isNotEmpty() && found?.find != find && Link.state == Link.State.UP) {
                val words = find
                delay(250)
                if (words != find) continue
                val (rows, next) = page(words, "") ?: continue
                if (words != find) continue
                found = Found(words, rows, next)
                changed()
            }
        }
    }

    fun findMore() {
        val f = found ?: return
        if (searching?.isActive == true || f.find != find || f.next.isEmpty() || Link.state != Link.State.UP) return
        searching = Link.scope.launch {
            val got = page(f.find, f.next)
            if (got == null) delay(2000)
            else if (found === f) found = Found(f.find, (f.rows + got.first).distinctBy { it.chat }, got.second)
            changed()
            searching = null
            search()
        }
    }

    private fun drop(chat: String) {
        older = older.filter { it.chat != chat }
        found = found?.let { f -> Found(f.find, f.rows.filter { it.chat != chat }, f.next) }
    }

    private fun settle(now: List<ChatRow>) = now.forEach { if (read[it.chat] == JUST_READ) read[it.chat] = it.at }

    private fun place(chat: String) = File(chats, sha256(chat.toByteArray()).hex())

    private fun keep(t: Talk) {
        val secret = link?.clone() ?: return
        if (!t.loaded || t.gone) return
        kept.remove(t.chat)
        kept[t.chat] = t
        while (kept.size > KEPT) kept.remove(kept.keys.first())
        val text = t.json().toString()
        Link.scope.launch(Dispatchers.IO) {
            if (!paired) return@launch
            chats.mkdirs()
            val file = place(t.chat)
            val part = File(file.path + ".part")
            part.writeBytes(Keys.seal(secret, text.toByteArray()))
            part.renameTo(file)
            chats.listFiles()?.sortedByDescending { it.lastModified() }?.drop(KEPT)?.forEach { it.delete() }
        }
    }

    private fun forgetBut(names: Set<String>) {
        kept.keys.retainAll(names)
        val files = names.map { place(it).name }.toSet()
        Link.scope.launch(Dispatchers.IO) { chats.listFiles()?.filter { it.name.removeSuffix(".part") !in files }?.forEach { it.delete() } }
    }

    private fun keptOf(chat: String): Talk? = kept[chat] ?: link?.let { secret -> runCatching { Talk.of(JSONObject(String(Keys.open(secret, place(chat).readBytes())))) }.getOrNull() }

    fun row(chat: String) = rows?.find { it.chat == chat } ?: older.find { it.chat == chat } ?: found?.rows?.find { it.chat == chat }

    fun openChat(chat: String) {
        if (talk?.chat == chat) return
        val row = row(chat)
        talk = (keptOf(chat) ?: Talk(chat)).also {
            it.title = row?.title ?: it.title.ifEmpty { "Chat" }
            it.mode = row?.mode ?: it.mode
            it.running = row?.state == "working"
            it.run = ""
            it.step = ""
            it.asks = emptyList()
            it.fresh = false
            it.older = false
            if (Link.state == Link.State.UP) follow(it)
        }
        fun List<ChatRow>.opened() = map { if (it.chat == chat) it.copy(unread = false) else it }
        rows = rows?.opened()
        older = older.opened()
        found = found?.let { Found(it.find, it.rows.opened(), it.next) }
        changed()
    }

    fun closeChat() {
        talk?.let {
            keep(it)
            if (it.fresh && Link.state == Link.State.UP) read[it.chat] = JUST_READ
        }
        talk = null
        if (Link.state == Link.State.UP) Link.scope.launch { Link.ask("unfollow") }
        poll()
        save()
    }

    fun leave() {
        val t = talk
        t?.let(::keep)
        save(true)
        if (t?.fresh != true || Link.state != Link.State.UP || Link.busy) return
        read[t.chat] = JUST_READ
        Link.hold(true)
        Link.scope.launch {
            try {
                withTimeoutOrNull(4000) {
                    Link.ask("unfollow")
                    load()
                }
                save(true)
            } finally {
                Link.hold(false)
            }
        }
    }

    fun back() {
        if (Link.state == Link.State.UP) up()
    }

    private fun follow(t: Talk): Job = Link.scope.launch {
        t.fresh = false
        t.asked = SystemClock.elapsedRealtime()
        handler.postDelayed(::changed, SLOW + 50)
        val reply = Link.ask("follow", "chat" to t.chat, "boot" to t.boot, "after" to t.rev)
        if (reply.code == "starting" || reply.code == "busy") {
            delay(2000)
            if (talk === t && Link.state == Link.State.UP) follow(t)
        } else if (reply.code == "unknown_chat") {
            t.gone = true
            drop(t.chat)
            changed()
        } else if (reply.ok != null) {
            delay(3000)
            while (talk === t && !t.fresh && Link.state == Link.State.UP) delay(200)
            if (talk === t && t.fresh && Link.state == Link.State.UP) {
                check(t)
                outs.filter { it.chat == t.chat && it.going == Going.UNSURE }.forEach { it.going = Going.FAILED }
                changed()
            }
        }
    }

    fun frame(f: JSONObject) {
        val t = talk?.takeIf { it.chat == f.optString("chat") } ?: return
        if (f.optBoolean("gone")) {
            t.gone = true
            drop(t.chat)
        } else {
            val waited = t.asks.isNotEmpty()
            t.apply(f)
            if (waited && t.asks.isEmpty()) poll()
        }
        seenNow()
        check(t)
        changed()
    }

    private fun check(t: Talk) {
        val mine = outs.filter { it.chat == t.chat }
        if (mine.isEmpty()) return
        val there = t.messages.values.map { it.req } + t.queued.map { it.req }
        if (outs.removeAll(mine.filter { it.id in there || it.was.isNotEmpty() && it.was in there }.toSet())) save()
    }

    fun unsure(t: Talk, waiting: List<Queued>) {
        outs += waiting.filter { q -> q.req.isNotEmpty() && outs.none { it.was == q.req } }.map { Out(UUID.randomUUID().toString(), t.chat, it.text, t.mode, Going.UNSURE, was = it.req) }
        save(true)
        back()
    }

    fun did(chat: String, text: String) {
        val t = talk?.takeIf { it.chat == chat } ?: return
        val last = t.messages.lastEntry()?.value ?: return
        t.did += Did(last.i, last.blocks?.size ?: 0, text)
        changed()
    }

    fun loadOlder(t: Talk) {
        val first = t.messages.keys.firstOrNull() ?: return
        if (t.older || t.start || Link.state != Link.State.UP) return
        t.older = true
        changed()
        Link.scope.launch {
            val reply = Link.ask("older", "chat" to t.chat, "before" to first)
            t.older = false
            reply.ok?.let { ok ->
                val more = ok.optJSONArray("messages").objects().map(Msg::of)
                if (t.messages.keys.firstOrNull() == first) more.filter { it.i in 0 until first }.forEach { t.messages[it.i] = it }
                if (more.isEmpty() || t.messages.keys.firstOrNull() == 0) t.start = true
            }
            changed()
        }
    }

    fun send(app: Main, chat: String, text: String, mode: String, again: Out? = null, signed: () -> Unit, refused: (Reply) -> Unit): Job {
        val out = again ?: Out(UUID.randomUUID().toString(), chat, text, mode, Going.SENDING)
        return Link.scope.launch {
            val reply = Link.signed(app, Touch("Send this message?", talk?.title ?: "Alter"), out.id, "send", "chat" to chat, "text" to text, "mode" to mode) {
                out.going = Going.SENDING
                if (out !in outs) outs += out
                save(true)
                signed()
                changed()
            }
            when {
                reply.code == Reply.CANCELLED -> return@launch
                out !in outs && reply.ok == null -> refused(reply)
                reply.ok != null -> out.going = Going.SENT
                reply.code == "mode" -> {
                    outs.remove(out)
                    refused(reply)
                }
                reply.lost -> out.going = Going.UNSURE
                else -> {
                    out.going = Going.FAILED
                    out.why = reply.error
                }
            }
            talk?.takeIf { it.chat == chat }?.let { check(it) }
            save()
            changed()
            if (out.going == Going.UNSURE && Link.state == Link.State.UP) {
                delay(3000)
                if (out.going == Going.UNSURE && Link.state == Link.State.UP) out.going = Going.FAILED
                changed()
            }
        }
    }

    fun write(text: String = fresh.text, project: String = fresh.project, name: String = fresh.name) {
        if (text == fresh.text && project == fresh.project) return
        fresh = Fresh(if (fresh.going == null) fresh.id else UUID.randomUUID().toString(), project, name, text)
        save()
    }

    fun start(app: Main): Job = Link.scope.launch {
        val f = fresh
        val reply = Link.signed(app, Touch("Start this chat?", f.name.ifEmpty { "No project" }), f.id, "new", "project" to f.project, "text" to f.text.trim()) {
            fresh = f.copy(going = Going.SENDING, why = "")
            save(true)
            changed()
        }
        if (fresh.id != f.id || reply.code == Reply.CANCELLED) return@launch
        when {
            reply.ok != null -> started()
            fresh.going != Going.SENDING -> app.say(if (reply.lost) "${Link.unreachable} Nothing was sent." else reply.error)
            reply.lost -> {
                fresh = fresh.copy(going = Going.UNSURE)
                if (Link.state == Link.State.UP) checkFresh()
            }
            else -> fresh = fresh.copy(id = UUID.randomUUID().toString(), going = Going.FAILED, why = reply.error)
        }
        save()
        changed()
    }

    private fun checkFresh() {
        val id = fresh.id
        checking?.cancel()
        checking = Link.scope.launch {
            delay(3000)
            while (fresh.id == id && fresh.going == Going.UNSURE && Link.state == Link.State.UP) {
                val reply = Link.ask("older", "chat" to id, "before" to 1)
                if (fresh.id != id || fresh.going != Going.UNSURE) return@launch
                if (reply.ok != null) started()
                else if (reply.code == "unknown_chat") fresh = fresh.copy(going = Going.FAILED)
                else delay(2000)
                changed()
            }
        }
    }

    private fun started() {
        val f = fresh
        fresh = Fresh(UUID.randomUUID().toString())
        if (row(f.id) == null) rows = listOf(ChatRow(f.id, f.text.trim().replace(Regex("\\s+"), " ").take(40), System.currentTimeMillis(), "working", false, false, f.name, "ask")) + rows.orEmpty()
        save()
        Main.now?.started(f.id)
    }

    fun forget(out: Out) {
        outs.remove(out)
        save()
        changed()
    }
}
