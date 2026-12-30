package com.ejaaz.alter.phone

import android.content.Context
import android.graphics.Typeface
import android.os.SystemClock
import android.text.InputType
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewTreeObserver
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlinx.coroutines.launch
import java.text.Bidi
import java.util.UUID

private val BLANKS = Regex("\\n(?:[ \\t]*\\n){4,}")
private val SPACES = Regex("[ \\t]{21,}")

fun shortened(text: String) = text
    .replace(BLANKS) { m -> "\n[${"%,d".format(java.util.Locale.US, m.value.count { it == '\n' } - 1)} blank lines]\n" }
    .replace(SPACES) { m -> "[${"%,d".format(java.util.Locale.US, m.value.length)} spaces]" }

fun ordered(text: String): String {
    if (!Bidi.requiresBidi(text.toCharArray(), 0, text.length)) return text
    val out = StringBuilder()
    var inside = false
    var i = 0
    while (i < text.length) {
        val c = text.codePointAt(i)
        val right = when (Character.getDirectionality(c)) {
            Character.DIRECTIONALITY_RIGHT_TO_LEFT, Character.DIRECTIONALITY_RIGHT_TO_LEFT_ARABIC, Character.DIRECTIONALITY_ARABIC_NUMBER -> true
            Character.DIRECTIONALITY_NONSPACING_MARK -> inside
            else -> false
        }
        if (right != inside) out.append(if (right) '\u2067' else '\u2069')
        inside = right
        out.appendCodePoint(c)
        i += Character.charCount(c)
    }
    return if (inside) out.append('\u2069').toString() else out.toString()
}

fun shownHash(ask: Ask) = sha256("${ask.title}\n${ask.detail}\n${ask.note}".toByteArray()).hex()

class Capped(context: Context) : FrameLayout(context) {
    var most = Int.MAX_VALUE
        set(value) {
            if (field == value) return
            field = value
            requestLayout()
        }

    override fun onMeasure(w: Int, h: Int) {
        val limit = minOf(most, if (MeasureSpec.getMode(h) == MeasureSpec.UNSPECIFIED) Int.MAX_VALUE else MeasureSpec.getSize(h))
        super.onMeasure(w, MeasureSpec.makeMeasureSpec(minOf(limit, 1 shl 24), MeasureSpec.AT_MOST))
    }
}

class Card(private val app: Main, private val chat: String, private val ask: Ask, private val kept: Answering, more: Int) : LinearLayout(app) {
    private val look = app.look
    private val scroll = ScrollView(app).apply { defaultFocusHighlightEnabled = false; isVerticalScrollBarEnabled = true; isScrollbarFadingEnabled = false }
    private val inside = app.column().apply { pad(18, 2, 14, 8) }
    private var seenAt = 0L
    private var busy = false
    private var allow: TextView? = null
    private var refuse: TextView? = null
    private var tip: TextView? = null
    private var waits: TextView? = null
    private val picked = kept.picked
    private val typed = kept.typed
    private var at by kept::at
    var more = more
        set(value) {
            field = value
            waits()
        }
    private val watch = ViewTreeObserver.OnPreDrawListener { look(); true }

    init {
        orientation = VERTICAL
        background = shape(look.raised, dp(24).toFloat(), look.line, dp(1))
        elevation = dp(3).toFloat()
        guarded()
        accessibilityPaneTitle = "Alter needs you"
        scroll.addView(inside)
        addView(scroll.at(h = 0, weight = 1f, t = 14, r = 4))
        if (ask.kind == "question" && ask.here && ask.questions.isNotEmpty()) question() else step()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        viewTreeObserver.addOnPreDrawListener(watch)
    }

    override fun onDetachedFromWindow() {
        viewTreeObserver.removeOnPreDrawListener(watch)
        super.onDetachedFromWindow()
    }

    private fun head(title: String) {
        waits = app.label(look, 13f, look.dim, true).also { inside.addView(it.at(b = 6)) }
        waits()
        inside.addView(app.label(look, 18f, medium = true, content = title).apply { heading() })
    }

    private fun waits() {
        waits?.text = if (more == 1) "1 more step waits after this" else "$more more steps wait after this"
        waits?.show(more > 0)
    }

    private fun buttons(vararg views: View) = addView(app.row(*views.onEach { it.layoutParams.height = FILL }).apply { pad(14, 6, 14, 14) })

    private fun step() {
        head(ordered(shortened(ask.title)).ifBlank { "Alter wants to do a step" })
        val detail = ordered(shortened(ask.detail))
        val possible = ask.here && ask.kind != "question" && ask.detail.isNotBlank() && ask.detail.length <= 12_000 && ask.card.isNotEmpty()
        if (detail.isNotBlank() && ask.detail.length <= 12_000) inside.addView(app.label(look, 14f, look.codeText, content = detail).apply {
            typeface = Typeface.MONOSPACE
            background = shape(look.code, dp(14).toFloat(), look.soft, dp(1))
            pad(14, 12, 14, 12)
            textDirection = TEXT_DIRECTION_LTR
            setLineSpacing(0f, 1.3f)
        }.at(t = 12))
        if (ask.note.isNotBlank()) {
            inside.addView(app.label(look, 13f, look.dim, true, "Written by the AI").at(t = 14))
            inside.addView(app.label(look, 15f, look.dim, content = ordered(shortened(ask.note))).at(t = 4))
        }
        if (!possible) inside.addView(app.label(look, 15f, look.warn, content = when {
            ask.kind == "question" -> "This question is too long for the phone. Answer it in Alter on your Mac."
            ask.detail.length > 12_000 || !ask.here -> "This is too long to show here. Look at it in Alter on your Mac."
            else -> "Alter cannot show here what this step does. Look at it on your Mac."
        }).at(t = 12))
        inside.addView(View(app).at(h = 8))
        refuse = app.button(look, if (ask.kind == "question") "Skip" else "Refuse", Kind.PLAIN) { answer(false, null) }
        if (!possible) return buttons(refuse!!.at(0, WRAP, 1f))
        allow = app.button(look, "Allow once") { answer(true, null) }.apply { guarded(); enable(false) }
        tip = app.label(look, 13f, look.dim, content = "Scroll to the end to allow this").apply { gravity = Gravity.CENTER; pad(14, 6, 14, 2); show(false) }
        addView(tip)
        buttons(refuse!!.at(0, WRAP, 1f, r = 10), allow!!.at(0, WRAP, 1f))
    }

    private fun look() {
        val button = allow ?: return
        if (busy || seenAt < 0) return
        val end = scroll.height > 0 && (kept.read || scroll.scrollY + scroll.height >= inside.height - dp(8))
        if (end && seenAt == 0L) {
            seenAt = SystemClock.elapsedRealtime()
            postDelayed({
                if (seenAt > 0) {
                    seenAt = -1
                    kept.read = true
                    button.enable(!busy)
                }
            }, 1000)
        }
        val wait = !end && seenAt == 0L && scroll.height > 0
        if ((tip?.visibility == VISIBLE) != wait) post { tip?.show(wait) }
    }

    private fun question() {
        val q = ask.questions[at]
        inside.removeAllViews()
        while (childCount > 1) removeViewAt(1)
        if (ask.questions.size > 1) inside.addView(app.label(look, 13f, look.dim, true, "Question ${at + 1} of ${ask.questions.size}").at(b = 6))
        head(ordered(shortened(q.question)))
        if (q.several) inside.addView(app.label(look, 14f, look.dim, content = "You can choose more than one.").at(t = 4))
        val next = app.button(look, if (at == ask.questions.size - 1) "Answer" else "Next") { forward() }
        val marks = ArrayList<() -> Unit>()
        fun ready() {
            marks.forEach { it() }
            next.enable(!busy && (picked[at].isNotEmpty() || typed[at].isNotBlank()))
        }
        val field = EditText(app)
        q.options.forEach { o ->
            val dot = app.icon(R.drawable.ic_check, look.ground).apply { pad(2, 2, 2, 2) }
            val row = app.row(dot.at(20, 20, r = 14), app.column(app.label(look, 16f, content = ordered(shortened(o.label)))).apply {
                if (o.description.isNotBlank()) addView(app.label(look, 14f, look.dim, content = ordered(shortened(o.description))).at(t = 2))
            }.at(0, WRAP, 1f))
            row.minimumHeight = dp(52)
            row.pad(14, 10, 14, 10)
            row.isClickable = true
            row.isFocusable = true
            row.contentDescription = listOf(o.label, o.description).filter { it.isNotBlank() }.joinToString(". ")
            row.accessibilityDelegate = object : AccessibilityDelegate() {
                override fun onInitializeAccessibilityNodeInfo(host: View, info: android.view.accessibility.AccessibilityNodeInfo) {
                    super.onInitializeAccessibilityNodeInfo(host, info)
                    info.className = if (q.several) "android.widget.CheckBox" else "android.widget.RadioButton"
                    info.isCheckable = true
                    @Suppress("DEPRECATION")
                    info.isChecked = o.label in picked[at]
                }
            }
            val here = at
            row.setOnClickListener {
                if (!q.several) {
                    picked[here].clear()
                    if (typed[here].isNotEmpty()) field.setText("")
                }
                if (!picked[here].remove(o.label)) picked[here] += o.label
                ready()
            }
            marks += {
                val on = o.label in picked[here]
                row.press(look, 14, shape(if (on) look.bubble else 0, dp(14).toFloat(), if (on) look.accent else look.line, dp(if (on) 2 else 1)))
                dot.background = shape(if (on) look.accent else 0, dp(if (q.several) 5 else 10).toFloat(), if (on) look.accent else look.faint, dp(2))
                dot.imageAlpha = if (on) 255 else 0
            }
            inside.addView(row.at(t = 10))
        }
        field.apply {
            setText(typed[at])
            hint = "Something else"
            setHintTextColor(look.faint)
            setTextColor(look.text)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            imeOptions = EditorInfo.IME_FLAG_NO_FULLSCREEN or EditorInfo.IME_FLAG_NO_EXTRACT_UI
            minHeight = dp(52)
            pad(14, 10, 14, 10)
            background = shape(0, dp(14).toFloat(), look.line, dp(1))
            val here = at
            addTextChangedListener(object : android.text.TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
                override fun afterTextChanged(s: android.text.Editable) {
                    typed[here] = s.toString()
                    if (!q.several && s.isNotBlank()) picked[here].clear()
                    ready()
                }
            })
            filters = arrayOf(android.text.InputFilter.LengthFilter(4000))
        }
        inside.addView(field.at(t = 10, b = 8))
        refuse = app.button(look, if (at > 0) "Back" else "Skip", Kind.PLAIN) { if (at > 0) { at--; question() } else answer(false, null) }
        allow = null
        send = next
        next.guarded()
        buttons(refuse!!.at(0, WRAP, 1f, r = 10), next.at(0, WRAP, 1f))
        scroll.scrollTo(0, 0)
        ready()
    }

    private var send: TextView? = null

    private fun forward() {
        app.closeKeyboard()
        if (at < ask.questions.size - 1) {
            at++
            return question()
        }
        val answers = org.json.JSONObject()
        ask.questions.forEachIndexed { i, q -> answers.put(q.question, (picked[i] + listOf(typed[i].trim()).filter { it.isNotEmpty() }).joinToString(", ")) }
        answer(true, answers)
    }

    private fun answer(yes: Boolean, answers: org.json.JSONObject?) {
        if (busy) return
        if (Link.state != Link.State.UP) return app.say("${Link.unreachable} Nothing was sent.")
        busy = true
        listOf(allow, refuse, send).forEach { it?.enable(false) }
        Link.scope.launch {
            val question = ask.kind == "question"
            val id = UUID.randomUUID().toString()
            val reply = when {
                question -> Link.signed(app, Touch(if (yes) "Send this answer?" else "Skip this question?", if (yes) ordered(shortened(ask.title).take(120)) else "The AI then decides by itself"), id, "answer",
                    "chat" to chat, "ask" to ask.id, "allow" to yes, *(if (answers != null) arrayOf("answers" to answers) else emptyArray()))
                yes -> Link.signed(app, Touch("Allow this step?", ordered(shortened(ask.title).take(120))), id, "answer", "chat" to chat, "ask" to ask.id, "allow" to true, "card" to ask.card, "shown" to shownHash(ask))
                else -> Link.ask("answer", "chat" to chat, "ask" to ask.id, "allow" to false)
            }
            if (reply.ok != null) {
                performHapticFeedback(if (yes) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.REJECT)
                Store.seenNow()
                Store.did(chat, when {
                    question -> if (yes) "You answered: ${answers?.keys()?.asSequence()?.map { answers.optString(it) }?.filter { it.isNotEmpty() }?.joinToString(", ")}" else "You skipped the question"
                    !yes && ask.detail.isBlank() -> "You refused this step"
                    else -> (if (yes) "You allowed: " else "You refused: ") + ordered(ask.detail.lineSequence().first { it.isNotBlank() }.trim())
                }.let { if (it.length > 200) it.take(200) + "…" else it })
                postDelayed({ free() }, 4000)
                return@launch
            }
            when (reply.code) {
                Reply.CANCELLED -> Unit
                "gone" -> app.say("Already answered.")
                "changed" -> app.say("This step changed. Look at it again.")
                "not_here" -> app.say("Answer this one in Alter on your Mac.")
                else -> app.say(if (reply.lost) "The connection was cut. Check if the step still waits, then try again." else reply.error.ifBlank { "That did not work. Try again." })
            }
            free()
        }
    }

    private fun free() {
        busy = false
        refuse?.enable(true)
        send?.enable(true)
        if (seenAt < 0) allow?.enable(true)
    }
}
