package com.ejaaz.alter.phone

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Typeface
import android.net.Uri
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityEvent
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView

class Sheet(private val app: Main, title: String, text: CharSequence = "", private val fill: LinearLayout.() -> Unit) {
    private val look = app.look
    private val body = app.column().apply { pad(24, 24, 24, 16) }
    private val panel = ScrollView(app).apply {
        defaultFocusHighlightEnabled = false
        background = android.graphics.drawable.GradientDrawable().apply {
            setColor(look.raised)
            val r = dp(28).toFloat()
            cornerRadii = floatArrayOf(r, r, r, r, 0f, 0f, 0f, 0f)
        }
        elevation = dp(8).toFloat()
        isClickable = true
        isVerticalScrollBarEnabled = false
        addView(body)
    }
    private val shade = View(app).apply {
        setBackgroundColor(0x80000000.toInt())
        setOnClickListener { app.closeSheet() }
        contentDescription = "Close"
    }
    private val head = app.label(look, 20f, medium = true, content = title).apply { heading() }
    private val all = FrameLayout(app).apply {
        addView(shade, FILL, FILL)
        addView(panel.over(FILL, WRAP, Gravity.BOTTOM))
    }

    init {
        body.addView(head)
        if (text.isNotEmpty()) body.addView(app.label(look, 16f, look.dim, content = text).at(t = 10))
        body.fill()
    }

    fun edge(e: Edge) {
        (panel.layoutParams as FrameLayout.LayoutParams).apply {
            leftMargin = e.left
            rightMargin = e.right
            topMargin = e.top + app.dp(24)
        }
        panel.setPadding(0, 0, 0, maxOf(e.bottom, e.keyboard))
        panel.requestLayout()
    }

    fun open(root: ViewGroup, e: Edge, still: Boolean) {
        root.addView(all, FILL, FILL)
        edge(e)
        head.post { head.sendAccessibilityEvent(AccessibilityEvent.TYPE_VIEW_FOCUSED) }
        if (still || all.calm()) return
        shade.alpha = 0f
        shade.animate().alpha(1f).setDuration(180)
        panel.translationY = app.dp(240).toFloat()
        panel.animate().translationY(0f).setDuration(240).setInterpolator(DecelerateInterpolator(2f))
    }

    fun close() {
        val gone = { (all.parent as ViewGroup?)?.removeView(all); Unit }
        if (all.calm()) return gone()
        shade.animate().alpha(0f).setDuration(150)
        panel.animate().translationY(panel.height.toFloat()).setDuration(160).withEndAction(gone)
    }
}

fun LinearLayout.action(app: Main, icon: Int, name: String, color: Int = app.look.text, tap: () -> Unit) = addView(
    app.row(app.icon(icon, color).at(24, 24, r = 16), app.label(app.look, 16f, color, content = name).at(0, WRAP, 1f)).apply {
        minimumHeight = dp(56)
        pad(8, 8, 8, 8)
        press(app.look, 14)
        asButton()
        contentDescription = name
        setOnClickListener {
            app.closeSheet()
            tap()
        }
    }.at(l = -8, r = -8)
)

fun Context.copy(text: String) = getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Alter", text))

fun linkSheet(app: Main, url: String): Sheet {
    val host = Uri.parse(url).host ?: url
    return Sheet(app, "Open this website?") {
        addView(app.label(app.look, 18f, medium = true, content = host).at(t = 14))
        addView(app.label(app.look, 14f, app.look.dim, content = url).apply { typeface = Typeface.MONOSPACE; maxLines = 8 }.at(t = 6, b = 8))
        addView(app.button(app.look, "Open") {
            app.closeSheet()
            browse(app, url)
        }.at(t = 16))
        addView(app.button(app.look, "Copy address", Kind.QUIET) {
            app.closeSheet()
            app.copy(url)
        }.at(t = 4))
    }
}

fun browse(app: Main, url: String) {
    try {
        app.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (e: android.content.ActivityNotFoundException) {
        app.say("No browser was found on this phone.")
    }
}
