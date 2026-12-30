package com.ejaaz.alter.phone

import android.app.admin.DevicePolicyManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.nio.ByteBuffer

class Code(val mac: ByteArray, val secret: ByteArray, val relay: String) {
    companion object {
        fun of(text: String): Code? = runCatching {
            val (kind, mac, secret, relay) = text.split('|').also { require(it.size == 4) }
            require(kind == "alter1" && relay.startsWith("https://"))
            Code(mac.unb64(), secret.unb64(), relay).takeIf { it.mac.size == 32 && it.secret.size == 32 }
        }.getOrNull()
    }
}

fun pairHash(vararg parts: ByteArray) = sha256(*parts.flatMap { listOf(ByteBuffer.allocate(4).putInt(it.size).array(), it) }.toTypedArray())
fun pairNumber(hash: ByteArray) = java.lang.Long.remainderUnsigned(ByteBuffer.wrap(hash).long, 1_000_000).toString().padStart(6, '0')

private class Stopped(val code: String, override val message: String) : Exception()

sealed class Step {
    data object NoLock : Step()
    data object Start : Step()
    data class NoCamera(val blocked: Boolean) : Step()
    data class Working(val title: String, val text: String) : Step()
    data class Number(val number: String, val until: Long) : Step()
    data class Failed(val title: String, val text: String, val update: Boolean = false) : Step()
    data class Done(val mac: String) : Step()
}

class PairScreen(app: Main) : Screen(app) {
    private var step: Step = Step.Start
    private var job: Job? = null
    private var refused = false
    private var asked = 0L
    private lateinit var frame: FrameLayout
    private var edge = Edge(0, 0, 0, 0, 0)

    fun busy() = step !is Step.Start && step !is Step.NoLock && step !is Step.Done

    override fun build(): View {
        frame = FrameLayout(app)
        draw()
        return frame
    }

    override fun edge(e: Edge) {
        edge = e
        frame.setPadding(e.left, e.top, e.right, e.bottom)
    }

    override fun changed() {
        val safe = app.secure()
        if (!safe && step is Step.Start) go(Step.NoLock) else if (safe && step is Step.NoLock) go(Step.Start)
        if (step is Step.NoCamera && allowed()) go(Step.Start)
    }

    override fun back(): Boolean {
        if (!busy()) {
            if (step is Step.Done) { finish(); return true }
            return false
        }
        job?.cancel()
        go(Step.Start)
        return true
    }

    private fun go(next: Step) {
        step = next
        draw()
        app.backing()
    }

    private fun allowed() = app.checkSelfPermission(android.Manifest.permission.CAMERA) == 0

    private fun finish() = app.unlocked()

    private fun draw() {
        frame.removeAllViews()
        when (val s = step) {
            Step.NoLock -> page(R.drawable.ic_lock, "Set a screen lock first", "Alter uses your fingerprint or PIN to keep your chats safe. This phone has no screen lock yet.", "Set a screen lock") {
                runCatching { app.startActivity(Intent(DevicePolicyManager.ACTION_SET_NEW_PASSWORD)) }.onFailure { app.startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS)) }
            }
            Step.Start -> start()
            is Step.NoCamera -> if (!s.blocked) {
                page(R.drawable.ic_scan, "Allow the camera", "Alter needs the camera once, to scan the code on your Mac.", "Allow the camera") { scan() }
            } else {
                page(R.drawable.ic_scan, "Allow the camera", "Alter needs the camera once, to scan the code on your Mac. In settings, tap Permissions, then Camera, and allow it.", "Open settings") {
                    app.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${app.packageName}")))
                }
            }
            is Step.Working -> middle(app.column(
                Spinner(app, look.accent, 40).at(40, 40, gravity = Gravity.CENTER_HORIZONTAL),
                title(s.title).at(t = 28),
                text(s.text).at(t = 10),
            ), app.button(look, "Cancel", Kind.QUIET) { back() })
            is Step.Number -> number(s)
            is Step.Failed -> page(R.drawable.ic_alert, s.title, s.text, if (s.update) "Get the newest app" else "Scan again") {
                if (s.update) browse(app, Update.PAGE) else scan()
            }
            is Step.Done -> page(R.drawable.ic_check, "Connected to ${s.mac}", "Your chats are ready. When you send a message, your phone asks for your fingerprint or PIN, so nobody else can do it.", "Open my chats", look.ok) { finish() }
        }
    }

    private fun title(text: String) = app.label(look, 26f, medium = true, content = text).apply { gravity = Gravity.CENTER; heading(); breakStrategy = android.graphics.text.LineBreaker.BREAK_STRATEGY_BALANCED }
    private fun text(text: String) = app.label(look, 16f, look.dim, content = text).apply { gravity = Gravity.CENTER; setLineSpacing(0f, 1.35f); breakStrategy = android.graphics.text.LineBreaker.BREAK_STRATEGY_BALANCED }

    private fun middle(top: View, vararg bottom: View) {
        val holder = app.column().apply {
            gravity = Gravity.CENTER
            pad(28, 24, 28, 24)
            addView(top)
        }
        val page = app.column()
        page.addView(ScrollView(app).apply {
            defaultFocusHighlightEnabled = false
            isFillViewport = true
            isVerticalScrollBarEnabled = false
            addView(holder, FILL, WRAP)
        }.at(h = 0, weight = 1f))
        page.addView(app.column(*bottom).apply { pad(24, 8, 24, 20) })
        frame.addView(page, FILL, FILL)
    }

    private fun page(icon: Int, title: String, text: String, action: String, color: Int = look.text, tap: () -> Unit) = middle(
        app.column(
            app.icon(icon, color).apply { background = shape(look.panel, dp(36).toFloat()) }.at(72, 72, gravity = Gravity.CENTER_HORIZONTAL),
            title(title).at(t = 24),
            text(text).at(t = 12),
        ),
        app.button(look, action) { tap() },
    )

    private fun start() {
        val steps = listOf("On your Mac, open **Alter**", "Click **Settings**, then **Remote control**", "Click **Set up my phone** or **Add another phone**, then **The app is on my phone**").map { Inline(look).of(it) }
        val list = app.column()
        steps.forEachIndexed { i, s ->
            list.addView(app.row(
                app.label(look, 15f, look.text, true, "${i + 1}").apply { gravity = Gravity.CENTER; background = shape(look.bubble, dp(16).toFloat()); minHeight = dp(32); minWidth = dp(32) }.at(WRAP, WRAP, r = 14),
                app.label(look, 17f, look.body, content = s).at(0, WRAP, 1f),
            ).at(t = 16))
        }
        val top = app.column(
            app.icon(R.drawable.logo, 0).apply { imageTintList = null }.at(72, 46, gravity = Gravity.CENTER_HORIZONTAL),
            title("Your Alter chats, on your phone").at(t = 28),
            text(Store.message.ifEmpty { "Connect this phone to your Mac once. Then read, write and answer from anywhere." }).apply { if (Store.message.isNotEmpty()) setTextColor(look.warn) }.at(t = 12),
            list.at(t = 20),
        )
        middle(top, app.button(look, "Scan the code") { scan() })
    }

    private fun number(s: Step.Number) {
        val shown = "${s.number.take(3)} ${s.number.drop(3)}"
        val left = app.label(look, 14f, look.dim).apply { gravity = Gravity.CENTER }
        middle(app.column(
            text("Type this number into Alter on your Mac"),
            app.label(look, 56f, medium = true, content = shown).one().apply {
                gravity = Gravity.CENTER
                setAutoSizeTextTypeUniformWithConfiguration(28, 64, 2, android.util.TypedValue.COMPLEX_UNIT_DIP)
                contentDescription = s.number.toList().joinToString(" ")
                accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
                fontFeatureSettings = "tnum"
            }.at(FILL, 84, t = 16),
            app.row(Spinner(app, look.dim, 16).at(16, 16, r = 10), app.label(look, 15f, look.dim, content = "Waiting for your Mac")).apply { gravity = Gravity.CENTER }.at(t = 16),
            left.at(t = 8),
        ), app.button(look, "Cancel", Kind.QUIET) { back() })
        tick(left, s)
    }

    private fun tick(view: TextView, s: Step.Number) {
        val seconds = maxOf(0, (s.until - System.currentTimeMillis()) / 1000)
        view.text = "%d:%02d left".format(seconds / 60, seconds % 60)
        view.postDelayed({ if (step === s && view.isAttachedToWindow) tick(view, s) }, 1000)
    }

    private fun scan() {
        if (allowed()) app.push(ScanScreen(app) { scanned(it) })
        else {
            refused = mayAsk()
            asked = SystemClock.elapsedRealtime()
            app.requestPermissions(arrayOf(android.Manifest.permission.CAMERA), 1)
        }
    }

    private fun mayAsk() = app.shouldShowRequestPermissionRationale(android.Manifest.permission.CAMERA)

    fun permitted(yes: Boolean) = if (yes) scan() else go(Step.NoCamera(!mayAsk() && (refused || SystemClock.elapsedRealtime() - asked < 400)))

    fun scanned(text: String) {
        val code = Code.of(text) ?: return go(
            if ("alter/releases" in text) Step.Failed("This code is only for getting the app", "You have the app now. On your Mac, click The app is on my phone. Then scan the new code.")
            else Step.Failed("This is not the right code", "Scan the code that Alter shows on your Mac.")
        )
        job?.cancel()
        job = Link.scope.launch {
            try {
                run(code)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Stopped) {
                Keys.wipe()
                go(failure(e))
            } catch (e: Throwable) {
                Keys.wipe()
                go(Step.Failed("The connection was cut", "Show a new code on your Mac and scan again."))
            }
        }
    }

    private fun failure(e: Stopped): Step = when (e.code) {
        "used" -> Step.Failed("This code was already used", "Show a new code on your Mac and scan that one.")
        "wrong_number" -> Step.Failed("The number was not right", "Show a new code on your Mac and try again. Type the number exactly as this phone shows it.")
        "cancelled" -> Step.Failed("Cancelled on your Mac", "On your Mac, set up the phone again and scan the new code.")
        "expired" -> Step.Failed("The time ran out", "Show a new code on your Mac and scan again.")
        "versions" -> Step.Failed("An update is needed", e.message.ifBlank { "This app and Alter on your Mac do not fit together. Update both, then try again." }, true)
        "touch" -> Step.Failed("This phone was not added", "Click Show a new code on your Mac, then scan it.")
        "away" -> Step.Failed("Your Mac did not answer", "Check that the code is still on your Mac, and that both the Mac and this phone have internet.")
        else -> Step.Failed("This code does not work any more", "Show a new code on your Mac and scan that one.")
    }

    private suspend fun run(code: Code) {
        Store.message = ""
        go(Step.Working("Finding your Mac", "Keep the code open on your Mac."))
        val signKey = Keys.make()
        val secret = withContext(Dispatchers.IO) { Wire.prepare(app); Wire.newKey() }
        val wire = withTimeoutOrNull(15_000) { withContext(Dispatchers.IO) { runCatching { Wire.open(app, code.relay, code.mac.hex(), secret, Wire.PAIR) }.getOrNull() } } ?: throw Stopped("away", "")
        var kept = false
        var why = 0L
        try {
            suspend fun hear(limit: Long, silent: String): JSONObject {
                val m = withTimeoutOrNull(limit) { withContext(Dispatchers.IO) { runCatching { wire.next() }.getOrNull() } } ?: throw Stopped(silent, "")
                if (m.has("error")) throw Stopped(m.optString("code"), m.optString("error"))
                return m
            }
            suspend fun tell(m: JSONObject) = withContext(Dispatchers.IO) { wire.send(m.toString()) }
            val name = (Settings.Global.getString(app.contentResolver, Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() } ?: Build.MODEL).replace(Regex("\\s+"), " ").trim().take(40)
            tell(JSONObject().put("v", 1).put("secret", code.secret.b64()).put("name", name).put("signKey", signKey.b64()))
            val commit = hear(15_000, "closed").getString("commit").unb64()
            val mine = randomBytes(32)
            tell(JSONObject().put("nP", mine.b64()))
            val theirs = hear(15_000, "closed").getString("nM").unb64()
            if (!sha256(theirs).contentEquals(commit)) throw Stopped("closed", "")
            val hash = pairHash(Wire.PAIR.toByteArray(), code.mac, Wire.publicKey(secret), signKey, code.secret, theirs, mine)
            go(Step.Working("Your Mac is found", "Your phone asks for your fingerprint or PIN two times."))
            val sealed = Keys.lock(app, Touch("Protect your chats", "Step 1 of 2", "Only you can open Alter on this phone."), secret) ?: throw Stopped("touch", "")
            val sig = Keys.sign(app, Touch("Confirm this phone", "Step 2 of 2", "Next, this phone shows a number for your Mac."), hash) ?: throw Stopped("touch", "")
            tell(JSONObject().put("sig", sig.b64()))
            go(Step.Number(pairNumber(hash), System.currentTimeMillis() + 120_000))
            val done = hear(125_000, "expired")
            Store.pair(code.mac.hex(), sealed, secret, done)
            kept = true
            runCatching { tell(JSONObject().put("saved", true)) }
            go(Step.Done(Store.macName))
            Push.register(app)
            Link.pairing = Link.scope.launch(Dispatchers.IO) {
                try {
                    withTimeoutOrNull(50_000) {
                        while (Store.pushUrl.isEmpty()) delay(300)
                        val url = Store.pushUrl
                        wire.send(JSONObject().put("push", url).toString())
                        if (wire.next().optBoolean("ok")) Store.pushSent = url
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    Store.changed()
                } finally {
                    wire.close()
                }
            }
        } catch (e: Exception) {
            if (e is CancellationException || e is Stopped && e.code == "touch") why = Wire.QUIT
            throw e
        } finally {
            if (!kept) Link.scope.launch(Dispatchers.IO) { wire.close(why) }
        }
    }
}

class LockScreen(app: Main) : Screen(app) {
    private var asked = false
    private var asking = false

    override fun build(): View {
        val button = app.button(look, "Unlock") { unlock() }
        return FrameLayout(app).apply {
            addView(app.column(
                app.icon(R.drawable.logo, 0).apply { imageTintList = null }.at(72, 46, gravity = Gravity.CENTER_HORIZONTAL),
                app.label(look, 24f, medium = true, content = "Alter is locked").apply { gravity = Gravity.CENTER; heading() }.at(t = 24),
                app.label(look, 16f, look.dim, content = "Use your fingerprint or PIN to open your chats.").apply { gravity = Gravity.CENTER }.at(t = 10, b = 28),
                button.at(WRAP, WRAP, gravity = Gravity.CENTER_HORIZONTAL),
            ).apply { gravity = Gravity.CENTER_HORIZONTAL; pad(32, 24, 32, 24) }.over(FILL, WRAP, Gravity.CENTER))
        }
    }

    fun ready() {
        if (asked) return
        asked = true
        unlock()
    }

    private fun unlock() {
        if (asking) return
        asking = true
        Link.scope.launch {
            try {
                val secret = Keys.unlock(app, Touch("Open Alter", "Your chats are locked"), Store.sealed) ?: return@launch
                Store.unlocked(secret)
                app.unlocked()
            } catch (e: KeysGone) {
                Store.wipe(SCREEN_LOCK)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                app.say("That did not work. Try again.")
            } finally {
                asking = false
            }
        }
    }
}
