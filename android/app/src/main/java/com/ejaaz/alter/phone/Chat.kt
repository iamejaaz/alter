package com.ejaaz.alter.phone

import android.graphics.Typeface
import android.os.SystemClock
import android.text.Editable
import android.text.InputFilter
import android.text.InputType
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextWatcher
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.AbsListView
import android.widget.BaseAdapter
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.ScrollView
import android.widget.TableLayout
import android.widget.TableRow
import android.widget.TextView
import kotlinx.coroutines.launch

val MODES = mapOf(
    "auto" to ("Auto" to "Alter works on its own. It changes files and runs commands on your Mac without asking you first."),
    "edits" to ("Accept edits" to "Alter changes files in the folder of this chat without asking. It asks you before anything else."),
    "ask" to ("Ask first" to "Alter asks you before it changes anything."),
    "plan" to ("Plan" to "Alter only makes a plan. It changes nothing."),
    "chat" to ("Chat only" to "Just talk. No files, no commands, no websites."),
)

fun modeSheet(app: Main, mode: String, more: String) {
    val (name, about) = MODES[mode] ?: return
    app.sheet { Sheet(app, name, about) {
        addView(app.label(app.look, 15f, app.look.dim, content = more).at(t = 12))
        addView(app.button(app.look, "OK", Kind.PLAIN) { app.closeSheet() }.at(t = 20))
    } }
}

private sealed class Line(val type: Int) {
    abstract val key: String

    data class Older(val busy: Boolean) : Line(0) { override val key get() = "older" }
    data class Day(val text: String, val i: Int) : Line(1) { override val key get() = "day$i" }
    data class Mine(override val key: String, val text: String, val note: String, val bad: Boolean, val faded: Boolean, val i: Int) : Line(2)
    data class Words(override val key: String, val block: Block, val i: Int) : Line(3)
    data class Item(override val key: String, val block: Block.Item, val i: Int) : Line(4)
    data class Quote(override val key: String, val text: String, val i: Int) : Line(5)
    data class Code(override val key: String, val block: Block.Code, val i: Int) : Line(6)
    data class Table(override val key: String, val block: Block.Table, val i: Int) : Line(7)
    data class Rule(override val key: String) : Line(8)
    data class Note(override val key: String, val text: String, val bad: Boolean) : Line(9)
    data class Work(val step: String) : Line(10) { override val key get() = "work" }
    data object End : Line(11) { override val key get() = "end" }
}

class Composer(app: Main, start: String, hint: String, typed: (String) -> Unit, about: () -> Unit, stopped: () -> Unit, sent: () -> Unit) : LinearLayout(app) {
    private val look = app.look
    val field = EditText(app).apply {
        this.hint = hint
        setHintTextColor(look.faint)
        setTextColor(look.text)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
        setLineSpacing(0f, 1.2f)
        background = null
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or InputType.TYPE_TEXT_FLAG_AUTO_CORRECT
        imeOptions = EditorInfo.IME_FLAG_NO_FULLSCREEN or EditorInfo.IME_FLAG_NO_EXTRACT_UI
        filters = arrayOf(InputFilter.LengthFilter(20_000))
        pad(18, 14, 18, 4)
        minHeight = dp(48)
        setText(start)
        setSelection(length())
        guarded()
        addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
            override fun afterTextChanged(s: Editable) {
                if (s.length >= 20_000) app.say("A message can have at most 20,000 characters.")
                typed(s.toString())
            }
        })
    }
    val mode = app.label(look, 14f, look.dim, true).one().apply {
        gravity = Gravity.CENTER_VERTICAL
        minHeight = dp(48)
        pad(14, 0, 14, 0)
        press(look, 16)
        val ripple = background
        background = android.graphics.drawable.InsetDrawable(shape(look.bubble, dp(16).toFloat()), 0, dp(8), 0, dp(8))
        foreground = ripple
        asButton()
        setOnClickListener { about() }
    }
    val stop: View = round(R.drawable.ic_stop, "Stop", look.bubble, look.text, stopped)
    val send: View = round(R.drawable.ic_send, "Send", look.text, look.ground, sent).apply { guarded() }

    private val lead = app.row(mode.at(WRAP, WRAP)).at(0, WRAP, 1f)
    private val foot = app.row(lead, stop.at(48, 48), send.at(48, 48, l = 4))
    private val box = app.column(field, foot)
    var low = true
        set(value) {
            if (field == value) return
            field = value
            pad(12, if (value) 2 else 6, 12, if (value) 4 else 10)
            box.orientation = if (value) HORIZONTAL else VERTICAL
            this.field.at(if (value) 0 else FILL, WRAP, if (value) 1f else 0f)
            this.field.pad(18, if (value) 10 else 14, 18, if (value) 10 else 4)
            foot.at(if (value) WRAP else FILL).pad(6, 0, 6, if (value) 2 else 6)
            lead.show(!value)
        }

    init {
        low = false
        addView(box.apply { background = shape(look.box, dp(26).toFloat(), look.line, dp(1)); setOnClickListener { field.requestFocus() }; silent() }.at())
    }

    private fun round(id: Int, name: String, back: Int, color: Int, tap: () -> Unit) = FrameLayout(context).apply {
        addView(context.icon(id, color).apply { background = shape(back, dp(20).toFloat()) }.over(40, 40, Gravity.CENTER))
        contentDescription = name
        tooltipText = name
        asButton()
        press(look, 24)
        setOnClickListener { tap() }
    }
}

class ChatScreen(app: Main, val chat: String) : Screen(app) {
    private lateinit var page: LinearLayout
    private lateinit var head: View
    private lateinit var title: TextView
    private lateinit var under: TextView
    private lateinit var strip: Strip
    private lateinit var other: View
    private lateinit var list: ListView
    private lateinit var down: View
    private lateinit var blank: FrameLayout
    private lateinit var cards: Capped
    private lateinit var composer: Composer
    private lateinit var field: EditText
    private lateinit var mode: TextView
    private lateinit var send: View
    private lateinit var stop: View
    private lateinit var halt: View
    private lateinit var blocked: TextView
    private lateinit var inline: Inline
    private var lines: List<Line> = emptyList()
    private var stuck = true
    private var stay: Pair<Int, Float>? = null
    private var moving = false
    private var asking = false
    private var stopping = ""
    private var returned = 0
    private var edge = Edge(0, 0, 0, 0, 0)
    private var card: Card? = null
    private var cardFor: Ask? = null
    private var later = false
    private val formatted = HashMap<String, CharSequence>()

    private val talk get() = Store.talk?.takeIf { it.chat == chat }

    override fun build(): View {
        inline = Inline(look)
        stay = if (stuck || lines.isEmpty()) stay else spot(lines)?.let { (p, row) -> p to minOf(0f, row.top.toFloat() / maxOf(1, row.height)) }
        lines = emptyList()
        card = null
        cardFor = null
        formatted.clear()
        title = app.label(look, 17f, medium = true).one().apply { heading() }
        under = app.label(look, 13f, look.dim).one()
        halt = app.iconButton(look, R.drawable.ic_stop, "Stop") { stop() }
        head = app.row(
            app.iconButton(look, R.drawable.ic_back, "Back to chats") { app.pop() }.at(48, 48, r = 4),
            app.column(title, under.at(t = 2)).at(0, WRAP, 1f),
            halt.at(48, 48, l = 4),
        ).apply { pad(6, 6, 16, 6); minimumHeight = dp(60) }
        strip = Strip(app, false)
        other = needs("Another chat needs you") { others().singleOrNull()?.let { app.open(it.chat) } ?: app.home() }.at(l = 12, t = 2, r = 12, b = 6)
        list = ListView(app).apply {
            divider = null
            selector = shape(0, 0f)
            isVerticalScrollBarEnabled = true
            clipToPadding = false
            adapter = this@ChatScreen.adapter
            setOnScrollListener(object : AbsListView.OnScrollListener {
                override fun onScrollStateChanged(v: AbsListView, s: Int) {
                    moving = s != AbsListView.OnScrollListener.SCROLL_STATE_IDLE
                    if (!moving) place()
                }
                override fun onScroll(v: AbsListView, first: Int, seen: Int, all: Int) {
                    if (moving) place()
                    if (first == 0 && seen > 0 && lines.firstOrNull() is Line.Older) talk?.let { t -> if (!t.older) post { Store.loadOlder(t) } }
                }
            })
            onItemLongClickListener = android.widget.AdapterView.OnItemLongClickListener { _, _, p, _ -> hold(p) }
            setOnItemClickListener { _, _, p, _ -> tap(p) }
            addOnLayoutChangeListener { _, _, t, _, b, _, ot, _, ob -> if (b - t != ob - ot && stuck) post { bottom() } }
        }
        down = app.iconButton(look, R.drawable.ic_down, "Go to the newest message") { stuck = true; bottom() }.apply {
            press(look, 24, shape(look.raised, dp(24).toFloat(), look.line, dp(1)))
            elevation = dp(4).toFloat()
            show(!stuck)
        }
        blank = FrameLayout(app)
        cards = Capped(app)
        composer()
        page = app.column(
            head, strip, other,
            FrameLayout(app).apply {
                addView(list, FILL, FILL)
                addView(blank, FILL, FILL)
                addView(down.over(48, 48, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL, b = 10))
            }.at(h = 0, weight = 1f),
            cards, blocked, composer,
        )
        page.setBackgroundColor(look.ground)
        page.isClickable = true
        page.silent()
        return page
    }

    private fun others() = if (Link.away) emptyList() else Store.rows.orEmpty().filter { it.state == "waiting" && it.chat != chat }

    private fun needs(text: String, tap: () -> Unit) = app.row(
        app.label(look, 16f, look.warn, true, text).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }.at(0, WRAP, 1f),
        app.label(look, 15f, look.link, true, "Open"),
    ).apply {
        minimumHeight = dp(52)
        pad(18, 8, 18, 8)
        press(look, 18, shape(look.panel, dp(18).toFloat(), look.line, dp(1)))
        asButton()
        setOnClickListener { tap() }
    }

    private fun composer() {
        composer = Composer(app, Store.drafts[chat] ?: "", "Write a message", { s ->
            Store.drafts[chat] = s
            if (returned > 0 && s.isBlank()) {
                returned = 0
                Store.changed()
            }
            buttons()
        }, { modes() }, { stop() }) { send() }
        field = composer.field
        mode = composer.mode
        stop = composer.stop
        send = composer.send
        blocked = app.label(look, 15f, look.dim).apply {
            gravity = Gravity.CENTER
            pad(24, 14, 24, 18)
            show(false)
        }
    }

    override fun edge(e: Edge) {
        edge = e
        page.setPadding(e.left, e.top, e.right, maxOf(e.bottom, e.keyboard))
        if (later) talk?.let { cards(it) }
        fit()
    }

    private fun writing() = field.hasFocus() && field.text.isNotBlank() && edge.keyboard > edge.bottom

    private fun fit() {
        val m = app.resources.displayMetrics
        val room = m.heightPixels - edge.top - maxOf(edge.bottom, edge.keyboard)
        val low = room < app.dp(420)
        val typing = edge.keyboard > edge.bottom
        val inCard = card != null && typing && !field.hasFocus()
        cards.most = (room * if (low || inCard) .8f else .62f).toInt()
        field.maxLines = if (low) 2 else 6
        composer.low = low && typing
        head.show(!(typing && room < app.dp(230)))
        composer.show(talk?.blocked.isNullOrEmpty() && !(card != null && (low || inCard)))
        halt.show(talk?.running == true && composer.visibility != View.VISIBLE)
        strip.show(strip.title.isNotEmpty() && !low)
        val needed = others().isNotEmpty()
        other.show(needed && !low)
        under.text = strip.title.takeIf { low && it.isNotEmpty() } ?: "Another chat needs you".takeIf { low && needed } ?: Store.row(chat)?.project ?: ""
        under.show(under.text.isNotEmpty())
    }

    override fun hidden() {
        app.secret(false)
        if (Store.talk?.chat == chat && app.showsList()) Store.closeChat()
    }

    private fun at(t: Talk, i: Int, at: Long, before: Long, out: ArrayList<Line>) {
        if (at > 0 && at - before > 3_600_000) out += Line.Day(app.dayAndTime(at).removePrefix("on ").replaceFirstChar { it.uppercase() }, i)
    }

    private fun lines(t: Talk): List<Line> {
        val out = ArrayList<Line>()
        if (t.loaded && !t.start && t.messages.isNotEmpty()) out += Line.Older(t.older)
        var before = 0L
        val last = t.messages.values.lastOrNull()
        for (m in t.messages.values) {
            at(t, m.i, m.at, before, out)
            if (m.at > 0) before = m.at
            val files = if (m.files.isEmpty()) "" else "${m.files}. See it on your Mac."
            if (m.mine) {
                if (m.text.isNotBlank() || files.isNotEmpty()) out += Line.Mine("m${m.i}", m.text, files, false, false, m.i)
            } else {
                val blocks = m.blocks ?: (if (t.running && m === last) Blocks.live(m.text) else Blocks.of(m.text)).also { m.blocks = it }
                blocks.forEachIndexed { n, b ->
                    t.did.forEachIndexed { d, it -> if (it.i == m.i && it.block == n) out += Line.Note("did$d", it.text, false) }
                    val key = "m${m.i}.$n"
                    out += when (b) {
                        is Block.Item -> Line.Item(key, b, m.i)
                        is Block.Quote -> Line.Quote(key, b.text, m.i)
                        is Block.Code -> Line.Code(key, b, m.i)
                        is Block.Table -> Line.Table(key, b, m.i)
                        is Block.Rule -> Line.Rule(key)
                        else -> Line.Words(key, b, m.i)
                    }
                }
            }
            val shown = if (m.mine) 0 else m.blocks?.size ?: 0
            t.did.forEachIndexed { d, it -> if (it.i == m.i && it.block >= shown) out += Line.Note("did$d", it.text, false) }
            if (!m.mine && files.isNotEmpty()) out += Line.Note("m${m.i}.files", files, false)
            if (m.cut) out += Line.Note("m${m.i}.cut", "Open on the Mac for the rest.", false)
        }
        val late = !t.fresh && Link.state == Link.State.UP && SystemClock.elapsedRealtime() - t.asked > SLOW
        if (late) out += Line.Work("Getting the newest messages")
        else if (t.running && !Link.away && t.asks.isEmpty()) out += Line.Work(if (stopping.isNotEmpty() && stopping == t.run) "Stopping" else t.step.ifBlank { "Working" })
        t.queued.forEachIndexed { n, q -> out += Line.Mine("q$n", q.text, if (t.running) "Waiting. Goes next." else "Waiting", false, true, -1) }
        Store.outs.filter { o -> o.chat == chat && t.queued.none { it.req == o.was && o.was.isNotEmpty() } }.forEach { o ->
            out += Line.Mine("o${o.id}", o.text, when (o.going) {
                Going.SENDING, Going.SENT -> "Sending"
                Going.UNSURE -> "Checking if this arrived"
                Going.FAILED -> if (o.why.isBlank()) "Not sent. Tap to send it again." else "Not sent. ${o.why}"
            }, o.going == Going.FAILED, o.going != Going.FAILED, -1)
        }
        if (!t.running && t.error.isNotBlank()) out += Line.Note("error", t.error, true)
        if (t.notice.isNotBlank()) out += Line.Note("notice", t.notice, false)
        if (returned > 0) out += Line.Note("returned", if (returned == 1) "Your waiting message is back in the message box." else "Your waiting messages are back in the message box.", false)
        out += Line.End
        return out
    }

    override fun changed() {
        val t = talk ?: return
        if (t.gone) {
            Store.closeChat()
            if (app.isTop(this)) {
                app.say("This chat is not in Alter any more.")
                app.pop()
            }
            return
        }
        title.text = t.title
        strip.update()
        if (!t.running) stopping = ""
        val next = if (t.loaded || Store.outs.any { it.chat == chat }) lines(t) else emptyList()
        if (next != lines) {
            val spot = if (stuck) null else spot(next)
            lines = next
            adapter.notifyDataSetChanged()
            if (stuck) bottom() else spot?.let { (p, row) -> list.setSelectionFromTop(p, row.top - list.paddingTop) }
            stay?.let { (p, part) ->
                stay = null
                list.setSelectionFromTop(p, 0)
                list.addOnLayoutChangeListener(object : View.OnLayoutChangeListener {
                    override fun onLayoutChange(v: View, l: Int, t: Int, r: Int, b: Int, ol: Int, ot: Int, or: Int, ob: Int) {
                        val row = list.getChildAt(p - list.firstVisiblePosition) ?: return
                        list.removeOnLayoutChangeListener(this)
                        list.post { list.setSelectionFromTop(p, (part * row.height).toInt()) }
                    }
                })
            }
        }
        val empty = when {
            lines.size > 1 -> ""
            t.loaded -> "Nothing here yet. Write the first message."
            Link.state == Link.State.UP || Link.state == Link.State.CONNECTING -> "wait"
            else -> "This chat opens as soon as your Mac is reachable."
        }
        if (blank.tag != empty) {
            blank.tag = empty
            blank.removeAllViews()
            if (empty == "wait") blank.addView(Spinner(app, look.dim, 28).over(28, 28, Gravity.CENTER))
            else if (empty.isNotEmpty()) blank.addView(app.label(look, 16f, look.dim, content = empty).apply { gravity = Gravity.CENTER; pad(40, 0, 40, 0) }.over(FILL, WRAP, Gravity.CENTER))
        }
        mode.text = MODES[t.mode]?.first ?: ""
        mode.show(t.mode in MODES)
        mode.contentDescription = "Mode: ${mode.text}. What does this mean?"
        blocked.text = t.blocked
        blocked.show(t.blocked.isNotEmpty())
        cards(t)
        fit()
        buttons()
    }

    private fun spot(next: List<Line>): Pair<Int, View>? {
        val places = HashMap<String, Int>()
        next.forEachIndexed { p, l -> if (l !is Line.Older && l !is Line.Day) places[l.key] = p }
        return (0 until list.childCount).firstNotNullOfOrNull { n ->
            val line = lines.getOrNull(list.firstVisiblePosition + n)?.takeIf { list.isInTouchMode || able(it) }
            places[line?.key]?.let { it to list.getChildAt(n) }
        }
    }

    private fun cards(t: Talk) {
        val first = t.asks.firstOrNull()
        app.secret(first != null)
        card?.more = t.asks.size - 1
        val wait = first != null && (later || first != cardFor) && writing()
        if (first == cardFor && wait == later) return
        cardFor = first
        later = wait
        cards.removeAllViews()
        if (later) cards.addView(needs("Alter needs you") { app.closeKeyboard() }.over(FILL, WRAP, l = 12, t = 6, r = 12, b = 4))
        card = first?.takeIf { !later }?.let { Card(app, chat, it, t.answering.getOrPut(it) { Answering(it) }, t.asks.size - 1) }
        card?.let {
            app.closeKeyboard()
            cards.addView(it.over(FILL, WRAP, l = 12, t = 6, r = 12, b = 4))
        }
    }

    private fun buttons() {
        val t = talk ?: return
        val up = Link.state == Link.State.UP && t.fresh
        val words = field.text.isNotBlank()
        stop.show(t.running)
        stop.enable(up && stopping != t.run)
        halt.enable(stop.isEnabled)
        send.show(!t.running || words)
        send.enable(up && words && !asking && t.mode.isNotEmpty())
        send.contentDescription = if (t.running) "Send after this answer" else "Send"
        field.hint = if (t.running) "Write the next message" else "Write a message"
    }

    private fun place() {
        val last = list.getChildAt(list.childCount - 1)
        stuck = last == null || list.lastVisiblePosition >= lines.size - 1 && last.bottom <= list.height + app.dp(24)
        down.show(!stuck)
    }

    private fun bottom() {
        if (lines.isNotEmpty()) list.setSelection(lines.size - 1)
        down.show(false)
    }

    private fun send(text: String = field.text.toString().trim(), mode: String = talk?.mode ?: "", again: Out? = null) {
        if (asking || text.isBlank()) return
        if (Link.state != Link.State.UP) return app.say("${Link.unreachable} Nothing was sent.")
        asking = true
        buttons()
        Link.scope.launch {
            Store.send(app, chat, text, mode, again, signed = {
                if (field.text.toString().trim() == text) field.setText("")
                stuck = true
            }, refused = { r ->
                if (r.code == "mode") changedMode(text, r.more?.optString("mode") ?: "")
                else app.say(if (r.lost) "${Link.unreachable} Nothing was sent." else r.error)
            }).join()
            asking = false
            buttons()
        }
    }

    private fun changedMode(text: String, now: String) {
        if (field.text.isBlank()) field.setText(text)
        val (name, about) = MODES[now] ?: return
        app.sheet { Sheet(app, "This chat is now in $name", "$about Send your message now?") {
            addView(app.button(look, "Send") {
                app.closeSheet()
                send(text, now)
            }.at(t = 20))
            addView(app.button(look, "Do not send", Kind.QUIET) { app.closeSheet() }.at(t = 4))
        } }
    }

    private fun stop() {
        val t = talk ?: return
        val waiting = t.queued
        stopping = t.run
        changed()
        Link.scope.launch {
            val reply = Link.ask("stop", "chat" to chat, "run" to t.run)
            val back = reply.ok?.optJSONArray("unsent").words()
            if (back.isNotEmpty()) {
                field.setText((back + listOf(field.text.toString())).filter { it.isNotBlank() }.joinToString("\n\n"))
                field.setSelection(field.length())
                returned = back.size
                stuck = true
                changed()
            }
            if (reply.lost) Store.unsure(t, waiting)
            if (reply.ok == null) {
                stopping = ""
                if (reply.code != "gone") app.say("Alter did not stop. Try again.")
                changed()
            }
        }
    }

    private fun modes() = modeSheet(app, talk?.mode ?: "", if (talk?.forced == true) "Your Mac asks before each step when you write from your phone. You can change this in Alter on your Mac: Settings, Remote control." else "To change this, open the chat in Alter on your Mac.")

    private fun message(p: Int): Msg? {
        val i = when (val l = lines.getOrNull(p)) {
            is Line.Mine -> l.i
            is Line.Words -> l.i
            is Line.Item -> l.i
            is Line.Quote -> l.i
            is Line.Code -> l.i
            is Line.Table -> l.i
            else -> -1
        }
        return talk?.messages?.get(i)
    }

    private fun out(p: Int) = (lines.getOrNull(p) as? Line.Mine)?.let { l -> Store.outs.find { "o${it.id}" == l.key } }

    private fun <T : View> T.holds() = apply { setOnLongClickListener { hold(list.getPositionForView(it)) } }

    private fun hold(p: Int): Boolean {
        if (out(p) != null) { tap(p); return true }
        val m = message(p)?.takeIf { it.text.isNotBlank() } ?: return false
        app.sheet { Sheet(app, if (m.mine) "Your message" else "Answer", if (m.at > 0) app.dayAndTime(m.at).replaceFirstChar { it.uppercase() } else "") {
            addView(View(app).at(h = 8))
            action(app, R.drawable.ic_copy, "Copy") { app.copy(m.text) }
            action(app, R.drawable.ic_select, "Select a part") { app.push(TextScreen(app, m.text, !m.mine, lines.getOrNull(p)?.key?.substringAfter('.', "")?.toIntOrNull() ?: 0)) }
        } }
        return true
    }

    private fun tap(p: Int) {
        val o = out(p)?.takeIf { it.going == Going.FAILED } ?: return
        app.sheet { Sheet(app, "This message was not sent", o.why.ifBlank { "The connection was cut before it reached your Mac." }) {
            addView(View(app).at(h = 8))
            action(app, R.drawable.ic_send, "Send it again") { send(o.text, talk?.mode ?: o.mode, o) }
            action(app, R.drawable.ic_copy, "Put it back in the message box") {
                field.setText(listOf(o.text, field.text.toString()).filter { it.isNotBlank() }.joinToString("\n\n"))
                Store.forget(o)
            }
            action(app, R.drawable.ic_trash, "Delete it", look.danger) { Store.forget(o) }
        } }
    }

    private fun words(text: String): CharSequence = formatted[text] ?: inline.of(text).also {
        if (formatted.size > 400) formatted.clear()
        formatted[text] = it
    }

    private fun able(l: Line) = l is Line.Mine || l is Line.Words || l is Line.Item || l is Line.Quote || l is Line.End

    private val adapter = object : BaseAdapter() {
        override fun getCount() = lines.size
        override fun getItem(p: Int) = lines[p]
        override fun getItemId(p: Int) = p.toLong()
        override fun getViewTypeCount() = 12
        override fun getItemViewType(p: Int) = lines[p].type
        override fun areAllItemsEnabled() = false
        override fun isEnabled(p: Int) = able(lines[p])

        override fun getView(p: Int, old: View?, parent: ViewGroup): View {
            val line = lines[p]
            val view = old ?: make(line)
            if (view.tag != line) {
                if (view is HorizontalScrollView && (view.tag as? Line)?.key != line.key) view.post { view.scrollTo(if (view.layoutDirection == View.LAYOUT_DIRECTION_RTL) view.getChildAt(0)?.width ?: 0 else 0, 0) }
                fill(view, line)
                view.tag = line
            }
            return view
        }
    }

    private fun make(line: Line): View = when (line) {
        is Line.Older -> FrameLayout(app).apply { addView(Spinner(app, look.dim, 20).over(20, 20, Gravity.CENTER)); minimumHeight = dp(56) }
        is Line.Day -> app.label(look, 13f, look.faint).apply { gravity = Gravity.CENTER; pad(20, 18, 20, 10) }
        is Line.Mine -> app.column(
            Rich(app, look, 16f).apply { setTextColor(look.text); background = shape(look.bubble, dp(20).toFloat()); pad(16, 11, 16, 11) }.at(WRAP, WRAP, gravity = Gravity.END),
            app.label(look, 13f, look.dim).at(WRAP, WRAP, t = 5, r = 4, gravity = Gravity.END),
        ).apply { pad(56, 10, 16, 10) }
        is Line.Words -> Rich(app, look).apply { pad(20, 6, 20, 6) }
        is Line.Item -> app.row(app.label(look, 16f, look.dim).apply { isFallbackLineSpacing = false }.at(WRAP, WRAP, r = 10), Rich(app, look).at(0, WRAP, 1f)).apply { gravity = Gravity.TOP; isBaselineAligned = false }
        is Line.Quote -> app.row(View(app).apply { background = shape(look.line, dp(2).toFloat()) }.at(3, FILL, r = 14), Rich(app, look).apply { setTextColor(look.dim) }.at(0, WRAP, 1f)).apply { pad(20, 6, 20, 6) }
        is Line.Code -> CodeView()
        is Line.Table -> HorizontalScrollView(app).apply { isHorizontalScrollBarEnabled = false; isFillViewport = true; pad(20, 8, 20, 8); clipToPadding = false }
        is Line.Rule -> FrameLayout(app).apply { addView(View(app).apply { setBackgroundColor(look.line) }.over(FILL, 1, Gravity.CENTER)); pad(20, 14, 20, 14) }
        is Line.Note -> app.label(look, 14f, look.dim).apply { gravity = Gravity.CENTER; pad(20, 8, 20, 8) }
        is Line.Work -> app.row(Spinner(app, look.accent, 16).at(16, 16, r = 12), app.label(look, 15f, look.dim).one().apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }.at(0, WRAP, 1f)).apply { pad(20, 12, 20, 12) }
        is Line.End -> View(app).apply { minimumHeight = dp(16); layoutParams = AbsListView.LayoutParams(FILL, dp(16)); importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO }
    }

    private fun fill(view: View, line: Line) {
        when (line) {
            is Line.Day -> (view as TextView).text = line.text
            is Line.Mine -> (view as LinearLayout).let {
                val text = it.getChildAt(0) as TextView
                text.text = line.text
                text.show(line.text.isNotBlank())
                text.alpha = if (line.faded) .7f else 1f
                (it.getChildAt(1) as TextView).apply {
                    this.text = line.note
                    setTextColor(if (line.bad) look.danger else look.dim)
                    show(line.note.isNotEmpty())
                }
                it.contentDescription = "You: " + listOf(line.text, line.note).filter { s -> s.isNotBlank() }.joinToString(". ")
            }
            is Line.Words -> (view as Rich).apply {
                val head = line.block as? Block.Head
                text = words(head?.text ?: (line.block as Block.Para).text)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, when (head?.level) { null -> 16f; 1 -> 22f; 2 -> 20f; 3 -> 18f; else -> 16f })
                setTextColor(if (head != null) look.text else look.body)
                typeface = if (head != null) MEDIUM else Typeface.DEFAULT
                pad(20, if (head != null) 14 else 6, 20, 6)
                isAccessibilityHeading = head != null
            }
            is Line.Item -> (view as LinearLayout).let {
                val b = line.block
                val box = when { b.text.startsWith("[ ] ") -> "☐"; b.text.startsWith("[x] ", true) -> "☑"; else -> null }
                (it.getChildAt(0) as TextView).apply { text = box ?: b.mark; minWidth = dp(14); setLineSpacing(0f, 1.32f) }
                (it.getChildAt(1) as TextView).text = words(if (box != null) b.text.drop(4) else b.text)
                it.side(rightToLeft(b.text))
                it.pad(22 + b.depth * 22, 4, 20, 4)
            }
            is Line.Quote -> (view as LinearLayout).let {
                (it.getChildAt(1) as TextView).text = words(line.text)
                it.side(rightToLeft(line.text))
            }
            is Line.Code -> (view as CodeView).set(line.block)
            is Line.Table -> table(view as HorizontalScrollView, line.block)
            is Line.Note -> (view as TextView).apply {
                text = line.text
                setTextColor(if (line.bad) look.danger else look.dim)
            }
            is Line.Work -> ((view as LinearLayout).getChildAt(1) as TextView).text = line.step
            else -> Unit
        }
    }

    private inner class CodeView : FrameLayout(app) {
        private val lang = app.label(look, 13f, look.dim).one()
        private val code = app.label(look, 13.5f, look.codeText).apply { typeface = Typeface.MONOSPACE; pad(16, 0, 16, 16); setLineSpacing(0f, 1.35f); textDirection = TEXT_DIRECTION_LTR }
        private var text = ""
        private val done = Runnable { copy.setImageResource(R.drawable.ic_copy) }
        private val copy = app.iconButton(look, R.drawable.ic_copy, "Copy code", look.dim) { copied() }

        init {
            pad(20, 8, 20, 8)
            addView(app.column(
                app.row(lang.at(0, WRAP, 1f, l = 16), copy.at(48, 48)),
                HorizontalScrollView(app).apply { isHorizontalScrollBarEnabled = false; isFillViewport = true; addView(code.holds()) },
            ).apply { background = shape(look.code, dp(16).toFloat(), look.soft, dp(1)); clipToOutline = true })
        }

        private fun copied() {
            app.copy(text)
            copy.setImageResource(R.drawable.ic_check)
            removeCallbacks(done)
            postDelayed(done, 1500)
        }

        fun set(b: Block.Code) {
            text = b.text
            lang.text = b.lang.ifEmpty { "Code" }
            code.text = paintCode(look, b.text, b.lang)
        }
    }

    private fun table(view: HorizontalScrollView, b: Block.Table) {
        val columns = minOf(b.rows.maxOf { it.size }, 30)
        view.side(rightToLeft(b.rows.joinToString(" ") { it.joinToString(" ") }))
        val grid = TableLayout(app).apply {
            background = shape(0, dp(14).toFloat(), look.line, dp(1))
            clipToOutline = true
            isStretchAllColumns = true
        }.holds()
        b.rows.forEachIndexed { r, row ->
            grid.addView(TableRow(app).apply {
                if (r == 0) setBackgroundColor(look.panel)
                repeat(columns) { c ->
                    addView(Rich(app, look, 14.5f).apply {
                        text = words(row.getOrNull(c) ?: "")
                        maxWidth = dp(if (text.length > 100) 320 else 240)
                        pad(12, 10, 12, 10)
                        if (r == 0) { typeface = MEDIUM; setTextColor(look.text) }
                        textAlignment = when (b.sides.getOrNull(c)) { 1 -> View.TEXT_ALIGNMENT_CENTER; 2 -> View.TEXT_ALIGNMENT_VIEW_END; else -> View.TEXT_ALIGNMENT_VIEW_START }
                    }, TableRow.LayoutParams(WRAP, FILL))
                }
            })
            if (r < b.rows.size - 1) grid.addView(View(app).apply { setBackgroundColor(look.soft) }, TableLayout.LayoutParams(FILL, app.dp(1)))
        }
        view.removeAllViews()
        view.addView(if (b.more == 0) grid else app.column(grid, app.label(look, 14f, look.dim, content = "${b.more} more rows. Open on the Mac for the rest.").at(t = 8)))
    }
}

class TextScreen(app: Main, private val text: String, private val rich: Boolean, private val block: Int) : Screen(app) {
    private lateinit var page: LinearLayout
    private var from = 0

    private fun plain(): CharSequence {
        val inline = Inline(look)
        val out = SpannableStringBuilder()
        var before: Block? = null
        Blocks.of(text).forEachIndexed { n, b ->
            if (before != null) out.append(if (b is Block.Item && before is Block.Item) "\n" else "\n\n")
            if (n == block) from = out.length
            before = b
            when (b) {
                is Block.Para -> out.append(inline.of(b.text))
                is Block.Quote -> out.append(inline.of(b.text))
                is Block.Head -> out.append(inline.of(b.text), StyleSpan(Typeface.BOLD), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                is Block.Item -> out.append("    ".repeat(b.depth)).append(b.mark).append("  ").append(inline.of(b.text))
                is Block.Code -> out.append(b.text, TypefaceSpan("monospace"), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                is Block.Table -> b.rows.forEachIndexed { n, r ->
                    if (n > 0) out.append("\n")
                    r.forEachIndexed { c, cell -> if (c > 0) out.append("   "); out.append(inline.of(cell)) }
                }
                is Block.Rule -> Unit
            }
        }
        return out
    }

    override fun build(): View {
        val body = Rich(app, look, 17f).apply {
            text = if (rich) plain() else this@TextScreen.text
            setTextIsSelectable(true)
            setTextColor(if (rich) look.body else look.text)
            pad(20, 8, 20, 32)
        }
        val scroll = ScrollView(app).apply { defaultFocusHighlightEnabled = false; addView(body) }
        scroll.post { body.layout?.let { scroll.scrollTo(0, it.getLineTop(it.getLineForOffset(from))) } }
        page = app.column(
            app.row(
                app.iconButton(look, R.drawable.ic_close, "Close") { app.pop() }.at(48, 48, r = 4),
                app.label(look, 17f, medium = true, content = "Hold a word to select").one().at(0, WRAP, 1f),
                app.iconButton(look, R.drawable.ic_copy, "Copy all") { app.copy(text) }.at(48, 48),
            ).apply { pad(6, 6, 6, 6) },
            scroll.at(h = 0, weight = 1f),
        )
        page.setBackgroundColor(look.ground)
        page.isClickable = true
        page.silent()
        return page
    }

    override fun edge(e: Edge) = page.setPadding(e.left, e.top, e.right, e.bottom)
}
