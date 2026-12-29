package com.ejaaz.alter.phone

import android.animation.ObjectAnimator
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.provider.Settings
import android.text.TextUtils
import android.text.format.DateFormat
import android.text.format.DateUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import java.util.Calendar
import java.util.Date

class Look(context: Context) {
    val dark = context.resources.configuration.isNightModeActive
    private fun of(light: Long, night: Long) = (if (dark) night else light).toInt()

    val ground = of(0xffffffff, 0xff191919)
    val raised = of(0xffffffff, 0xff252525)
    val panel = of(0xfff5f5f6, 0xff252525)
    val pressed = of(0x14000000, 0x1fffffff)
    val line = of(0xffe0e0e2, 0xff424242)
    val soft = of(0xffebebed, 0xff303030)
    val text = of(0xff18181b, 0xffefefef)
    val body = of(0xff27272a, 0xffdcdcda)
    val dim = of(0xff52525b, 0xffa1a1a3)
    val faint = of(0xff60606a, 0xff99999c)
    val bubble = of(0xfff0f0f2, 0xff2b2b2c)
    val box = of(0xffffffff, 0xff303030)
    val accent = of(0xff6366f1, 0xff838cf8)
    val danger = of(0xffb91c1c, 0xfff87171)
    val dangerBack = of(0x12b91c1c, 0x1ff87171)
    val warn = of(0xffb45309, 0xfffbbf24)
    val warnBack = of(0x14b45309, 0x1ffbbf24)
    val ok = of(0xff15803d, 0xff4ade80)
    val link = of(0xff4338ca, 0xffa5b4fc)
    val code = of(0xfff6f8fa, 0xff131313)
    val codeText = of(0xff24292f, 0xffe6edf3)
    val inline = of(0xffeeeef1, 0xff333335)
    val comment = of(0xff6e7781, 0xff8b949e)
    val keyword = of(0xffcf222e, 0xffff7b72)
    val string = of(0xff0a3069, 0xffa5d6ff)
    val number = of(0xff0550ae, 0xff79c0ff)
}

val MEDIUM: Typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
const val FILL = ViewGroup.LayoutParams.MATCH_PARENT
const val WRAP = ViewGroup.LayoutParams.WRAP_CONTENT

fun Context.dp(n: Number) = (n.toFloat() * resources.displayMetrics.density + .5f).toInt()
fun View.dp(n: Number) = context.dp(n)
fun View.pad(l: Int, t: Int, r: Int, b: Int) = setPaddingRelative(dp(l), dp(t), dp(r), dp(b))
fun View.show(yes: Boolean) { visibility = if (yes) View.VISIBLE else View.GONE }
fun View.calm() = Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f

fun shape(color: Int, radius: Float, line: Int = 0, width: Int = 0) = GradientDrawable().apply {
    setColor(color)
    cornerRadius = radius
    if (width > 0) setStroke(width, line)
}

fun View.press(look: Look, radius: Number, under: Drawable? = null) {
    background = RippleDrawable(ColorStateList.valueOf(look.pressed), under, shape(Color.WHITE, dp(radius).toFloat()))
}

fun Context.label(look: Look, size: Float, color: Int = look.text, medium: Boolean = false, content: CharSequence = "") = TextView(this).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
    setTextColor(color)
    if (medium) typeface = MEDIUM
    text = content
    includeFontPadding = false
    setLineSpacing(0f, 1.25f)
    textDirection = View.TEXT_DIRECTION_FIRST_STRONG
}

fun TextView.one() = apply {
    maxLines = 1
    ellipsize = TextUtils.TruncateAt.END
}

enum class Kind { MAIN, PLAIN, QUIET, DANGER }

fun Context.button(look: Look, content: String, kind: Kind = Kind.MAIN, tap: () -> Unit) = label(look, 16f, medium = true, content = content).apply {
    gravity = Gravity.CENTER
    minHeight = dp(52)
    pad(20, 10, 20, 10)
    setTextColor(when (kind) { Kind.MAIN -> look.ground; Kind.DANGER -> look.danger; else -> look.text })
    press(look, 26, when (kind) {
        Kind.MAIN -> shape(look.text, dp(26).toFloat())
        Kind.QUIET -> null
        Kind.PLAIN -> shape(look.panel, dp(26).toFloat(), look.line, dp(1))
        Kind.DANGER -> shape(look.dangerBack, dp(26).toFloat())
    })
    asButton()
    setOnClickListener { tap() }
}

fun View.asButton() {
    isClickable = true
    isFocusable = true
    accessibilityDelegate = object : View.AccessibilityDelegate() {
        override fun onInitializeAccessibilityNodeInfo(host: View, info: android.view.accessibility.AccessibilityNodeInfo) {
            super.onInitializeAccessibilityNodeInfo(host, info)
            info.className = "android.widget.Button"
        }
    }
}

fun View.enable(yes: Boolean) {
    isEnabled = yes
    alpha = if (yes) 1f else .38f
}

fun Context.icon(id: Int, color: Int) = ImageView(this).apply {
    setImageResource(id)
    imageTintList = ColorStateList.valueOf(color)
    scaleType = ImageView.ScaleType.CENTER
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
}

fun Context.iconButton(look: Look, id: Int, name: String, color: Int = look.text, tap: () -> Unit) = icon(id, color).apply {
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
    contentDescription = name
    tooltipText = name
    press(look, 24)
    asButton()
    setOnClickListener { tap() }
}

fun Context.column(vararg views: View) = LinearLayout(this).apply {
    orientation = LinearLayout.VERTICAL
    views.forEach { addView(it) }
}

fun Context.row(vararg views: View) = LinearLayout(this).apply {
    gravity = Gravity.CENTER_VERTICAL
    views.forEach { addView(it) }
}

fun View.at(w: Int = FILL, h: Int = WRAP, weight: Float = 0f, l: Int = 0, t: Int = 0, r: Int = 0, b: Int = 0, gravity: Int = -1) = apply {
    layoutParams = LinearLayout.LayoutParams(if (w > 0) dp(w) else w, if (h > 0) dp(h) else h, weight).also {
        it.marginStart = dp(l)
        it.topMargin = dp(t)
        it.marginEnd = dp(r)
        it.bottomMargin = dp(b)
        if (gravity != -1) it.gravity = gravity
    }
}

fun View.over(w: Int = FILL, h: Int = FILL, gravity: Int = Gravity.NO_GRAVITY, l: Int = 0, t: Int = 0, r: Int = 0, b: Int = 0) = apply {
    layoutParams = FrameLayout.LayoutParams(if (w > 0) dp(w) else w, if (h > 0) dp(h) else h, gravity).also {
        it.marginStart = dp(l)
        it.topMargin = dp(t)
        it.marginEnd = dp(r)
        it.bottomMargin = dp(b)
    }
}

fun View.heading() = apply { isAccessibilityHeading = true }

fun View.guarded() = apply {
    filterTouchesWhenObscured = true
    if (Build.VERSION.SDK_INT >= 34) setAccessibilityDataSensitive(View.ACCESSIBILITY_DATA_SENSITIVE_YES)
}

class Spinner(context: Context, color: Int, private val size: Int = 18) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        this.color = color
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeWidth = dp(if (size > 24) 3 else 2).toFloat()
    }
    private var turn: ObjectAnimator? = null

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }

    override fun onMeasure(w: Int, h: Int) = setMeasuredDimension(dp(size), dp(size))
    override fun onDraw(c: Canvas) {
        val edge = paint.strokeWidth
        c.drawArc(edge, edge, width - edge, height - edge, 0f, 260f, false, paint)
    }
    override fun onVisibilityAggregated(seen: Boolean) {
        super.onVisibilityAggregated(seen)
        turn?.cancel()
        turn = if (!seen) null else ObjectAnimator.ofFloat(this, "rotation", 0f, 360f).apply {
            duration = 900
            interpolator = android.view.animation.LinearInterpolator()
            repeatCount = -1
            start()
        }
    }
    override fun onDetachedFromWindow() {
        turn?.cancel()
        super.onDetachedFromWindow()
    }
}

class Dot(context: Context, color: Int) : View(context) {
    init {
        background = shape(color, 999f)
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }
}

fun daysAgo(at: Long): Int {
    val day = Calendar.getInstance().apply {
        set(Calendar.HOUR_OF_DAY, 0)
        set(Calendar.MINUTE, 0)
        set(Calendar.SECOND, 0)
        set(Calendar.MILLISECOND, 0)
    }.timeInMillis
    return if (at >= day) 0 else ((day - at - 1) / DateUtils.DAY_IN_MILLIS).toInt() + 1
}

fun Context.clock(at: Long): String = DateFormat.getTimeFormat(this).format(Date(at))
fun Context.date(at: Long): String = DateUtils.formatDateTime(this, at, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH)

fun Context.shortTime(at: Long): String {
    val minutes = (System.currentTimeMillis() - at) / 60_000
    return when {
        at <= 0 -> ""
        minutes < 1 -> "Now"
        minutes < 60 -> "$minutes min"
        daysAgo(at) == 0 -> clock(at)
        daysAgo(at) == 1 -> "Yesterday"
        else -> date(at)
    }
}

fun Context.dayAndTime(at: Long) = when (daysAgo(at)) {
    0 -> "today at ${clock(at)}"
    1 -> "yesterday at ${clock(at)}"
    else -> "on ${date(at)} at ${clock(at)}"
}
