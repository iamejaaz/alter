package com.ejaaz.alter.phone

import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class NewScreen(app: Main) : Screen(app) {
    private class Projects(val all: List<Pair<String, String>>, val blocked: String)

    private lateinit var page: LinearLayout
    private lateinit var head: View
    private lateinit var strip: Strip
    private lateinit var place: TextView
    private lateinit var choose: View
    private lateinit var note: TextView
    private lateinit var composer: Composer
    private var projects: Projects? = null
    private var asked = ""
    private var asking = false

    override fun build(): View {
        strip = Strip(app, false)
        place = app.label(look, 17f).one()
        choose = app.row(
            app.icon(R.drawable.ic_folder, look.dim).at(24, 24, r = 14),
            app.column(app.label(look, 13f, look.dim, content = "Project"), place.at(t = 2)).at(0, WRAP, 1f),
            app.icon(R.drawable.ic_next, look.faint).at(20, 20, l = 8),
        ).apply {
            minimumHeight = dp(60)
            pad(16, 10, 14, 10)
            press(look, 18, shape(look.panel, dp(18).toFloat()))
            asButton()
            setOnClickListener { pick() }
        }
        note = app.label(look, 15f, look.dim).apply {
            gravity = Gravity.CENTER
            pad(24, 12, 24, 8)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        composer = Composer(app, Store.fresh.text, "What should Alter do?", { s ->
            Store.write(text = s)
            changed()
        }, { modeSheet(app, "ask", "A chat you start on your phone always begins this way. You can change it in Alter on your Mac.") }, {}) { send() }
        composer.stop.show(false)
        composer.mode.text = MODES["ask"]!!.first
        composer.mode.contentDescription = "Mode: ${composer.mode.text}. What does this mean?"
        head = app.row(
            app.iconButton(look, R.drawable.ic_back, "Back to chats") { app.pop() }.at(48, 48, r = 4),
            app.label(look, 17f, medium = true, content = "New chat").one().apply { heading() }.at(0, WRAP, 1f),
        ).apply { pad(6, 6, 16, 6); minimumHeight = dp(60) }
        page = app.column(
            head,
            ScrollView(app).apply { defaultFocusHighlightEnabled = false; addView(app.column(strip, choose.at(l = 16, r = 16, t = 4, b = 16))) }.at(h = 0, weight = 1f),
            note, composer,
        )
        page.setBackgroundColor(look.ground)
        page.isClickable = true
        page.silent()
        return page
    }

    override fun edge(e: Edge) {
        page.setPadding(e.left, e.top, e.right, maxOf(e.bottom, e.keyboard))
        val room = app.resources.displayMetrics.heightPixels - e.top - maxOf(e.bottom, e.keyboard)
        val low = room < app.dp(420)
        val typing = e.keyboard > e.bottom
        composer.low = low && typing
        composer.field.maxLines = if (composer.low) 2 else if (low) 3 else 10
        head.show(!(typing && room < app.dp(230)))
    }

    override fun shown() {
        Link.scope.launch {
            while (app.isTop(this@NewScreen)) {
                val link = Link.nonce
                if (link.isNotEmpty() && (link != asked || !projects?.blocked.isNullOrEmpty())) Link.ask("projects").ok?.let { ok ->
                    projects = Projects(ok.optJSONArray("projects").objects().map { it.optString("id") to it.optString("name") }, ok.word("blocked"))
                    asked = link
                    changed()
                }
                delay(if (asked == link) 4000 else 1000)
            }
        }
    }

    override fun changed() {
        val f = Store.fresh
        val up = Link.state == Link.State.UP
        val busy = f.going == Going.SENDING || f.going == Going.UNSURE
        val blocked = projects?.blocked ?: ""
        strip.update()
        place.text = f.name.ifEmpty { "No project" }
        choose.contentDescription = "Project: ${place.text}. Choose another one"
        choose.enable(!busy)
        note.text = when {
            f.going == Going.SENDING -> "Starting your chat"
            f.going == Going.UNSURE -> "Checking if this arrived"
            f.going == Going.FAILED -> f.why.ifBlank { "Not sent. The connection was cut before it reached your Mac. Send it again." }
            else -> blocked
        }
        note.setTextColor(if (f.going == Going.FAILED) look.danger else look.dim)
        note.show(note.text.isNotEmpty())
        composer.field.isEnabled = !busy
        composer.send.enable(up && !busy && !asking && f.text.isNotBlank() && blocked.isEmpty())
    }

    private fun send() {
        if (asking || Store.fresh.text.isBlank()) return
        if (Link.state != Link.State.UP) return app.say("${Link.unreachable} Nothing was sent.")
        asking = true
        changed()
        Link.scope.launch {
            Store.start(app).join()
            asking = false
            changed()
        }
    }

    private fun pick() {
        val all = projects?.all ?: return app.say(if (Link.state == Link.State.UP) "Alter is still getting your projects. Try again in a moment." else Link.unreachable)
        app.sheet { Sheet(app, "Choose a project", if (all.isEmpty()) "You have no projects yet. You can add them in Alter on your Mac." else "") {
            addView(View(app).at(h = 8))
            (listOf("" to "No project") + all).forEach { (id, name) ->
                val chosen = id == Store.fresh.project
                action(app, if (chosen) R.drawable.ic_check else if (id.isEmpty()) R.drawable.ic_close else R.drawable.ic_folder, name) {
                    Store.write(project = id, name = if (id.isEmpty()) "" else name)
                    changed()
                }
            }
        } }
    }
}
