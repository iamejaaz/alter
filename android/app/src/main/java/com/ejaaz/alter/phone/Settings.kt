package com.ejaaz.alter.phone

import android.content.Context
import android.content.Intent
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.ScrollView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

object Update {
    private const val PLACE = "https://github.com/iamejaaz/alter/releases/download/android"
    const val APK = "$PLACE/Alter.apk"
    const val PAGE = "https://github.com/iamejaaz/alter/releases/tag/android"
    var newer = false
        private set
    private var at = 0L

    fun look(context: Context) {
        if (Dev.FREE || System.currentTimeMillis() - at < 6 * 3_600_000L) return
        at = System.currentTimeMillis()
        Link.scope.launch {
            val found = withContext(Dispatchers.IO) {
                runCatching {
                    val c = URL("$PLACE/android.json").openConnection() as HttpURLConnection
                    c.connectTimeout = 8000
                    c.readTimeout = 8000
                    try {
                        c.inputStream.use { s -> JSONObject(String(s.readNBytes(10_000))).getInt("version") }
                    } finally {
                        c.disconnect()
                    }
                }.getOrNull()
            } ?: return@launch Unit.also { at = 0 }
            newer = found > BuildConfig.VERSION_CODE
            Store.changed()
        }
    }
}

class SettingsScreen(app: Main) : Screen(app) {
    private lateinit var page: LinearLayout
    private lateinit var body: LinearLayout
    private var shownState: Any? = null

    override fun build(): View {
        shownState = null
        body = app.column().apply { pad(0, 4, 0, 24) }
        page = app.column(
            app.row(
                app.iconButton(look, R.drawable.ic_back, "Back") { app.pop() }.at(48, 48, r = 4),
                app.label(look, 20f, medium = true, content = "Settings").apply { heading() },
            ).apply { pad(6, 6, 16, 6) },
            ScrollView(app).apply { defaultFocusHighlightEnabled = false; clipToPadding = false; addView(body) }.at(h = 0, weight = 1f),
        )
        page.setBackgroundColor(look.ground)
        page.isClickable = true
        page.silent()
        return page
    }

    override fun edge(e: Edge) = page.setPadding(e.left, e.top, e.right, e.bottom)

    private fun section(name: String) = body.addView(app.label(look, 14f, look.dim, true, name).apply { heading() }.at(l = 20, r = 20, t = 24, b = 4))

    private fun line(icon: Int, title: String, text: String = "", color: Int = look.text, tap: (() -> Unit)? = null) {
        val words = app.column(app.label(look, 16f, color, content = title))
        if (text.isNotEmpty()) words.addView(app.label(look, 14f, look.dim, content = text).at(t = 3))
        val row = app.row(app.icon(icon, if (color == look.text) look.dim else color).at(24, 24, r = 16), words.at(0, WRAP, 1f))
        row.minimumHeight = app.dp(60)
        row.pad(20, 12, 20, 12)
        if (tap != null) {
            row.addView(app.icon(R.drawable.ic_next, look.faint).at(20, 20, l = 8))
            row.press(look, 0)
            row.asButton()
            row.setOnClickListener { tap() }
        } else row.isFocusable = true
        row.contentDescription = listOf(title, text).filter { it.isNotEmpty() }.joinToString(". ")
        body.addView(row)
    }

    override fun changed() {
        val up = Link.state == Link.State.UP
        val allowed = Push.allowed(app)
        val pending = Push.unfinished(app)
        val next = listOf(Store.macName, up, Store.seen / 60_000, allowed, pending, Store.pushUrl.isEmpty(), Store.renewBy, Update.newer)
        if (next == shownState) return
        shownState = next
        body.removeAllViews()
        section("Your Mac")
        line(R.drawable.ic_mac, Store.macName, if (up) "Connected now" else "Last seen ${app.dayAndTime(Store.seen)}")
        if (Store.renewBy > 0) line(R.drawable.ic_clock, "Stays connected until ${app.date(Store.renewBy)}", "Sending a message or allowing a step moves this date.")
        section("Notices")
        when {
            !allowed -> line(R.drawable.ic_bell, "Notices are off", "Turn them on to hear when Alter needs you.") {
                app.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, app.packageName))
            }
            pending -> line(R.drawable.ic_bell, "Finish turning on notices", "Confirm once, then your Mac can reach this phone.") { Push.finish(app) }
            Store.pushUrl.isEmpty() -> line(R.drawable.ic_bell, "Notices are not ready", "This needs Google Play services and internet. Alter tries again each time you open the app.")
            else -> line(R.drawable.ic_bell, "Notices are on", "You hear when Alter needs you or has finished.") {
                app.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, app.packageName))
            }
        }
        section("This app")
        if (Update.newer) line(R.drawable.ic_down, "A new version is ready", "Tap to download it.") { browse(app, Update.APK) }
        line(R.drawable.ic_check, "Version ${BuildConfig.VERSION_NAME}", if (Update.newer) "" else "Alter for Android")
        line(R.drawable.ic_trash, "Disconnect this phone", "Removes your chats from this phone.", look.danger) { ask() }
    }

    private fun ask() {
        val up = Link.state == Link.State.UP
        app.sheet { Sheet(app, "Disconnect this phone?", if (up) "Your chats stay on your Mac. To use this app again, scan a new code." else "Your Mac is not reachable now, so also remove this phone in Alter: Settings, Remote control. Your chats stay on your Mac.") {
            addView(app.button(look, "Disconnect", Kind.DANGER) {
                app.closeSheet()
                leave()
            }.at(t = 20))
            addView(app.button(look, "Cancel", Kind.QUIET) { app.closeSheet() }.apply { gravity = Gravity.CENTER }.at(t = 4))
        } }
    }

    private fun leave() = Link.scope.launch {
        if (Link.state == Link.State.UP) {
            Link.leaving = true
            val reply = Link.signed(app, Touch("Disconnect this phone?", Store.macName), UUID.randomUUID().toString(), "leave")
            if (Store.paired) Link.leaving = false
            if (reply.code == Reply.CANCELLED) return@launch
            if (reply.ok == null && Store.paired && !reply.lost) return@launch app.say("That did not work. Try again.")
        }
        if (Store.paired) Store.wipe(GOODBYE)
    }
}
