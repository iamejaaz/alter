package com.ejaaz.alter.phone

import android.os.SystemClock
import android.text.Editable
import android.text.InputFilter
import android.text.InputType
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.inputmethod.EditorInfo
import android.widget.AbsListView
import android.widget.BaseAdapter
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.TextView
import kotlinx.coroutines.launch
import java.util.UUID

class Strip(private val app: Main, private val more: Boolean) : LinearLayout(app) {
    private val look = app.look
    private var shown: Any? = null
    var title = ""
        private set

    init {
        orientation = VERTICAL
        show(false)
    }

    fun update() {
        val state = Link.state
        if (state == Link.State.CONNECTING) {
            val wait = 900 - (SystemClock.elapsedRealtime() - Link.since)
            if (wait > 0) {
                postDelayed({ if (isAttachedToWindow) update() }, wait)
                if (visibility == GONE) return
            }
        }
        val days = ((Store.renewBy - System.currentTimeMillis()) / 86_400_000L).toInt()
        when {
            state == Link.State.CONNECTING -> set("Connecting to your Mac", spin = true)
            state == Link.State.NO_INTERNET -> set("No internet on this phone", "Your chats come back as soon as you are online.", R.drawable.ic_alert)
            state == Link.State.AWAY -> set(
                "Your Mac is not reachable",
                "Last seen ${app.dayAndTime(Store.seen)}. Check that it is awake and online, that Alter is open and that Remote control is on." +
                    if (System.currentTimeMillis() - Store.seen > 86_400_000L) " If you removed this phone on your Mac, open the settings here, disconnect it and scan a new code." else "", R.drawable.ic_mac, "Try again"
            ) { Link.retry() }
            state == Link.State.OLD -> set("An update is needed", Link.oldText.ifBlank { "This app and Alter on your Mac do not fit together. Update both." }, R.drawable.ic_alert, "Get the newest app") { browse(app, Update.PAGE) }
            !more || state != Link.State.UP -> set("")
            Store.fresh.going == Going.FAILED -> set("Your new chat was not started", "Your text is still there.", R.drawable.ic_alert, "Open it") { app.push(NewScreen(app)) }
            Store.renewBy > 0 && days < 4 -> set(
                "Keep this phone connected?",
                when { days <= 0 -> "Your Mac disconnects it today."; days == 1 -> "Your Mac disconnects it tomorrow."; else -> "Your Mac disconnects it in $days days." } + " Confirm to go on using it.",
                R.drawable.ic_clock, "Keep this phone"
            ) { renew() }
            Push.unfinished(app) -> set("Finish turning on notices", "Then your phone tells you when Alter needs you.", R.drawable.ic_bell, "Turn on") { Push.finish(app) }
            Update.newer -> set("A new version of this app is ready", "", R.drawable.ic_down, "Get it") { browse(app, Update.APK) }
            else -> set("")
        }
    }

    private fun renew() = Link.scope.launch {
        val reply = Link.signed(app, Touch("Keep this phone connected?", Store.macName), UUID.randomUUID().toString(), "renew")
        reply.ok?.let { Store.renewed(it.optLong("renewBy")) }
        if (reply.ok == null && reply.code != Reply.CANCELLED) app.say("That did not work. Try again.")
    }

    private fun set(title: String, text: String = "", icon: Int = 0, action: String = "", spin: Boolean = false, tap: () -> Unit = {}) {
        this.title = title
        val next = listOf(title, text, action)
        show(title.isNotEmpty())
        if (next == shown) return
        shown = next
        removeAllViews()
        if (title.isEmpty()) return
        val words = app.column(app.label(look, 15f, medium = true, content = title))
        if (text.isNotEmpty()) words.addView(app.label(look, 14f, look.dim, content = text).at(t = 4))
        val lead = if (spin) Spinner(app, look.dim, 16).at(16, 16, l = 4, r = 14) else app.icon(icon, look.dim).at(24, 24, r = 12, gravity = Gravity.TOP)
        val box = app.column(app.row(lead, words.at(0, WRAP, 1f)))
        box.background = shape(look.panel, dp(18).toFloat())
        box.pad(16, 14, 16, if (action.isEmpty()) 14 else 6)
        if (action.isNotEmpty()) box.addView(app.label(look, 15f, look.link, true, action).apply {
            gravity = Gravity.CENTER_VERTICAL
            minHeight = dp(48)
            pad(12, 0, 12, 0)
            press(look, 12)
            asButton()
            setOnClickListener { tap() }
        }.at(WRAP, WRAP, l = 24))
        box.accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
        addView(box.at(l = 16, r = 16, t = 4, b = 8))
    }
}

private class Rows(app: Main) : ListView(app) {
    private val slop = ViewConfiguration.get(app).scaledTouchSlop * 2
    private var x = 0f
    private var y = 0f
    private var sideways = false

    override fun dispatchTouchEvent(e: MotionEvent): Boolean {
        if (e.actionMasked == MotionEvent.ACTION_DOWN) {
            x = e.x
            y = e.y
            sideways = false
        } else if (!sideways && Math.abs(e.x - x) > slop && Math.abs(e.x - x) > Math.abs(e.y - y)) {
            sideways = true
            val stop = MotionEvent.obtain(e).apply { action = MotionEvent.ACTION_CANCEL }
            super.dispatchTouchEvent(stop)
            stop.recycle()
        }
        return sideways || super.dispatchTouchEvent(e)
    }
}

class ChatsScreen(app: Main) : Screen(app) {
    private sealed class Entry {
        data class Section(val name: String) : Entry()
        data class Chat(val row: ChatRow, val time: String) : Entry()
        data class Words(val text: String) : Entry()
        data object Wait : Entry()
    }

    private var entries: List<Entry> = emptyList()
    private lateinit var strip: Strip
    private lateinit var page: LinearLayout
    private lateinit var head: View
    private lateinit var list: ListView
    private lateinit var empty: FrameLayout
    private lateinit var start: View
    private lateinit var field: EditText
    private lateinit var clear: View
    private lateinit var note: TextView
    private var edge = Edge(0, 0, 0, 0, 0)
    private var searched = ""
    private var stay: Pair<Int, Int>? = null

    private val adapter = object : BaseAdapter() {
        override fun getCount() = entries.size
        override fun getItem(p: Int) = entries[p]
        override fun getItemId(p: Int) = p.toLong()
        override fun getViewTypeCount() = 4
        override fun getItemViewType(p: Int) = when (entries[p]) { is Entry.Section -> 0; is Entry.Chat -> 1; is Entry.Words -> 2; Entry.Wait -> 3 }
        override fun isEnabled(p: Int) = entries[p] is Entry.Chat
        override fun areAllItemsEnabled() = false
        override fun getView(p: Int, old: View?, parent: ViewGroup): View = when (val e = entries[p]) {
            is Entry.Section -> (old as TextView? ?: app.label(look, 14f, look.dim, true).apply { pad(20, 20, 20, 6); heading() }).apply { text = e.name }
            is Entry.Chat -> (old as RowView? ?: RowView()).also { it.set(e) }
            is Entry.Words -> (old as TextView? ?: app.label(look, 14f, look.dim).apply { gravity = Gravity.CENTER; pad(36, 16, 36, 16) }).apply { text = e.text }
            Entry.Wait -> old ?: FrameLayout(app).apply { addView(Spinner(app, look.dim, 20).over(20, 20, Gravity.CENTER)); pad(0, 16, 0, 16); contentDescription = "Loading more chats" }
        }
    }

    private inner class RowView : LinearLayout(app) {
        private val title = app.label(look, 17f).apply { maxLines = 2; ellipsize = android.text.TextUtils.TruncateAt.END }
        private val time = app.label(look, 13f, look.faint).one()
        private val dot = shape(look.accent, 999f).apply { setSize(dp(9), dp(9)) }
        private val spin = Spinner(app, look.accent, 12)
        private val state = app.label(look, 14f, medium = true).one()
        private val project = app.label(look, 14f, look.dim).one()
        private val under = app.row(spin.at(12, 12, r = 8), state.at(WRAP, WRAP), project.at(0, WRAP, 1f)).at(t = 5)
        private var had: Entry.Chat? = null

        init {
            orientation = VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(48)
            time.compoundDrawablePadding = dp(8)
            addView(app.row(title.at(0, WRAP, 1f), time.at(WRAP, WRAP, l = 14)).apply { gravity = Gravity.TOP })
            addView(under)
        }

        fun set(e: Entry.Chat) {
            if (e == had) return
            had = e
            val r = e.row
            title.text = r.title
            title.typeface = if (r.unread || r.state == "waiting") MEDIUM else android.graphics.Typeface.DEFAULT
            time.text = e.time
            time.setCompoundDrawablesRelativeWithIntrinsicBounds(if (r.unread) dot else null, null, null, null)
            val (word, color) = when (r.state) {
                "waiting" -> "Needs you" to look.warn
                "working" -> "Working" to look.link
                "failed" -> "Stopped with a problem" to look.danger
                else -> "" to 0
            }
            spin.show(r.state == "working")
            state.show(word.isNotEmpty())
            state.text = word
            if (word.isNotEmpty()) state.setTextColor(color)
            project.text = if (word.isNotEmpty() && r.project.isNotEmpty()) "  ·  ${r.project}" else r.project
            val two = word.isNotEmpty() || r.project.isNotEmpty()
            under.show(two)
            pad(20, if (two) 14 else 12, 20, if (two) 14 else 12)
            contentDescription = listOf(r.title, word, if (r.unread) "New" else "", r.project, e.time).filter { it.isNotEmpty() }.joinToString(", ")
        }
    }

    override fun build(): View {
        strip = Strip(app, true)
        if (entries.isNotEmpty()) stay = list.firstVisiblePosition to (list.getChildAt(0)?.top ?: 0)
        list = Rows(app).apply {
            divider = null
            clipToPadding = false
            isVerticalScrollBarEnabled = false
            selector = android.graphics.drawable.RippleDrawable(android.content.res.ColorStateList.valueOf(look.pressed), null, shape(-1, 0f))
            adapter = this@ChatsScreen.adapter
            setOnScrollListener(object : AbsListView.OnScrollListener {
                override fun onScrollStateChanged(l: AbsListView, state: Int) = Unit
                override fun onScroll(l: AbsListView, first: Int, seen: Int, all: Int) = reach()
            })
            setOnItemClickListener { _, _, p, _ -> (entries.getOrNull(p) as? Entry.Chat)?.let { app.open(it.row.chat) } }
        }
        empty = FrameLayout(app)
        start = app.row(app.icon(R.drawable.ic_plus, look.ground).at(24, 24, r = 8), app.label(look, 16f, look.ground, true, "New chat").at(WRAP, WRAP)).apply {
            minimumHeight = dp(56)
            pad(18, 8, 22, 8)
            press(look, 28, shape(look.text, dp(28).toFloat()))
            elevation = dp(4).toFloat()
            contentDescription = "New chat"
            asButton()
            setOnClickListener { app.push(NewScreen(app)) }
        }.over(WRAP, WRAP, Gravity.BOTTOM or Gravity.END, r = 16)
        head = app.row(
            app.label(look, 28f, medium = true, content = "Chats").apply { heading() }.at(0, WRAP, 1f),
            app.iconButton(look, R.drawable.ic_gear, "Settings") { app.push(SettingsScreen(app)) }.at(48, 48),
        ).apply { pad(20, 10, 10, 10) }
        clear = app.iconButton(look, R.drawable.ic_close, "Clear search", look.dim) {
            field.setText("")
            field.requestFocus()
            field.windowInsetsController?.show(WindowInsets.Type.ime())
        }
        field = EditText(app).apply {
            hint = "Search chats"
            setHintTextColor(look.faint)
            setTextColor(look.text)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            background = null
            isSingleLine = true
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            imeOptions = EditorInfo.IME_ACTION_SEARCH or EditorInfo.IME_FLAG_NO_FULLSCREEN or EditorInfo.IME_FLAG_NO_EXTRACT_UI
            filters = arrayOf(InputFilter.LengthFilter(100))
            textDirection = View.TEXT_DIRECTION_FIRST_STRONG
            minHeight = dp(48)
            pad(12, 0, 8, 0)
            setText(Store.find)
            setOnEditorActionListener { _, _, _ -> app.closeKeyboard(); true }
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
                override fun afterTextChanged(s: Editable) = Store.look(s.toString())
            })
        }
        val search = app.row(app.icon(R.drawable.ic_search, look.dim).at(20, 20, l = 16), field.at(0, WRAP, 1f), clear.at(48, 48)).apply {
            background = shape(look.panel, dp(24).toFloat())
            isFocusableInTouchMode = true
        }.at(l = 16, r = 16, t = 2, b = 8)
        note = app.label(look, 14f, look.dim, content = "Your Mac is not reachable. Only the chats kept on this phone are searched.").apply {
            gravity = Gravity.CENTER
            pad(36, 6, 36, 10)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            show(false)
        }
        page = app.column(head, strip, search, note, FrameLayout(app).apply { addView(list, FILL, FILL); addView(empty, FILL, FILL); addView(start) }.at(h = 0, weight = 1f))
        page.setBackgroundColor(look.ground)
        entries = emptyList()
        searched = Store.find
        return page
    }

    override fun edge(e: Edge) {
        page.setPadding(e.left, e.top, e.right, 0)
        edge = e
        (start.layoutParams as FrameLayout.LayoutParams).bottomMargin = e.bottom + app.dp(16)
        room()
    }

    private fun room() {
        val tight = field.hasFocus() && edge.keyboard > edge.bottom && app.resources.displayMetrics.heightPixels - edge.top - edge.keyboard < app.dp(230)
        head.show(!tight)
        strip.show(strip.title.isNotEmpty() && !tight)
        val free = Store.find.isEmpty() && edge.keyboard == 0
        start.show(free)
        val under = maxOf(edge.bottom, edge.keyboard) + app.dp(if (free) 88 else 16)
        if (list.paddingBottom != under) list.setPadding(0, 0, 0, under)
        empty.setPadding(0, 0, 0, edge.keyboard)
    }

    override fun back(): Boolean {
        if (Store.find.isEmpty()) return false
        field.setText("")
        app.closeKeyboard()
        return true
    }

    private fun reach() {
        if (entries.lastOrNull() != Entry.Wait || list.lastVisiblePosition < entries.size - 10 || !app.isTop(this)) return
        if (Store.find.isEmpty()) Store.loadMore() else Store.findMore()
    }

    override fun shown() {
        Store.closeChat()
        Store.poll()
        changed()
    }

    override fun changed() {
        strip.update()
        room()
        val rows = Store.rows
        val find = Store.find
        val found = Store.found?.takeIf { it.find == find }
        val next = ArrayList<Entry>()
        val more = found == null || found.next.isNotEmpty()
        note.show(find.isNotEmpty() && Link.away && more)
        clear.visibility = if (field.length() > 0) View.VISIBLE else View.INVISIBLE
        if (rows != null) {
            val there = found?.rows.orEmpty().map { it.chat }.toSet()
            val left = (rows + Store.older + found?.rows.orEmpty()).distinctBy { it.chat }.filter { find.isEmpty() || it.has(find) || it.chat in there }
                .map { if (Link.away && it.state == "working") it.copy(state = "") else it }.sortedByDescending { it.at }.toMutableList()
            fun part(name: String, test: (ChatRow) -> Boolean) {
                val some = left.filter(test)
                if (some.isEmpty()) return
                left.removeAll(some.toSet())
                next += Entry.Section(name)
                some.forEach { next += Entry.Chat(it, app.shortTime(it.at)) }
            }
            if (find.isNotEmpty()) {
                left.forEach { next += Entry.Chat(it, app.shortTime(it.at)) }
                if (!Link.away && more) next += Entry.Wait
                else if (left.isEmpty()) next += Entry.Words("No chat has this in its title.")
            } else {
                part("Needs you") { it.state == "waiting" }
                part("Pinned") { it.pinned }
                part("Today") { daysAgo(it.at) == 0 }
                part("Yesterday") { daysAgo(it.at) == 1 }
                part("Earlier") { true }
                if (Store.hasOlder) next += if (Link.away) Entry.Words("Older chats come back when your Mac is reachable.") else Entry.Wait
                else if (Store.older.isNotEmpty()) next += Entry.Words("These are all your chats. Archived chats stay on your Mac.")
            }
        }
        if (next != entries) {
            entries = next
            adapter.notifyDataSetChanged()
            stay?.let { (p, top) -> list.setSelectionFromTop(p, top) }
            stay = null
        }
        if (find != searched) {
            searched = find
            list.setSelection(0)
            app.backing()
        }
        reach()
        val state = Link.state
        val blank = when {
            entries.isNotEmpty() -> ""
            rows != null -> "No chats yet. Tap New chat to start one."
            state == Link.State.UP || state == Link.State.CONNECTING -> "wait"
            else -> ""
        }
        if (empty.tag != blank) {
            empty.tag = blank
            empty.removeAllViews()
            if (blank == "wait") empty.addView(Spinner(app, look.dim, 28).over(28, 28, Gravity.CENTER))
            else if (blank.isNotEmpty()) empty.addView(app.label(look, 16f, look.dim, content = blank).apply { gravity = Gravity.CENTER; pad(40, 0, 40, 60) }.over(FILL, WRAP, Gravity.CENTER))
        }
    }
}
