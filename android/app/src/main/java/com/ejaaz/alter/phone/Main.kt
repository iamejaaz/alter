package com.ejaaz.alter.phone

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsAnimation
import android.view.WindowInsetsController
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.Toast
import android.window.BackEvent
import android.window.OnBackAnimationCallback
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher

data class Edge(val left: Int, val top: Int, val right: Int, val bottom: Int, val keyboard: Int)

abstract class Screen(val app: Main) {
    val look get() = app.look
    lateinit var view: View
    abstract fun build(): View
    open fun changed() {}
    open fun edge(e: Edge) {}
    open fun shown() {}
    open fun hidden() {}
    open fun back() = false
}

private const val KEEP = 60_000L
private const val NEW = ""

class Main : Activity() {
    lateinit var look: Look
        private set
    private lateinit var root: FrameLayout
    private lateinit var pages: FrameLayout
    private val stack = ArrayList<Screen>()
    private var edge = Edge(0, 0, 0, 0, 0)
    private var sheet: Sheet? = null
    private var making: (() -> Sheet)? = null
    private var entered = false
    private var backing: Any? = null
    private var sliding = false

    override fun onCreate(old: Bundle?) {
        super.onCreate(old)
        now = this
        window.setHideOverlayWindows(true)
        window.setDecorFitsSystemWindows(false)
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        window.isNavigationBarContrastEnforced = false
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)
        look = Look(this)
        build()
        home()
        came(intent)
    }

    override fun onNewIntent(next: Intent) {
        super.onNewIntent(next)
        entered = entered && hasWindowFocus()
        came(next)
    }

    private fun came(i: Intent?) {
        if (i?.action == Push.OPEN) {
            i.action = null
            Store.openWaiting = true
            Push.clear(this)
            if (Store.link != null && stack.size > 1) home()
            if (Store.link != null) Store.poll()
        }
        Dev.code(i)?.let { code -> if (!Store.paired) handler.post { (stack.last() as? PairScreen)?.scanned(code) } }
    }

    private fun build() {
        root = FrameLayout(this)
        pages = FrameLayout(this)
        root.setBackgroundColor(look.ground)
        root.addView(pages, FILL, FILL)
        setContentView(root)
        darkBars(false)
        root.setOnApplyWindowInsetsListener { _, i ->
            if (!sliding) place(i)
            WindowInsets.CONSUMED
        }
        root.setWindowInsetsAnimationCallback(object : WindowInsetsAnimation.Callback(DISPATCH_MODE_STOP) {
            override fun onPrepare(a: WindowInsetsAnimation) { if (a.typeMask and WindowInsets.Type.ime() != 0) sliding = true }
            override fun onProgress(i: WindowInsets, all: MutableList<WindowInsetsAnimation>) = i.also { if (sliding) place(it) }
            override fun onEnd(a: WindowInsetsAnimation) {
                if (a.typeMask and WindowInsets.Type.ime() == 0) return
                sliding = false
                root.rootWindowInsets?.let { place(it) }
            }
        })
    }

    fun darkBars(yes: Boolean) = window.decorView.windowInsetsController?.setSystemBarsAppearance(if (look.dark || yes) 0 else LIGHT, LIGHT)

    private fun place(i: WindowInsets) {
        val bars = i.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
        val wide = maxOf(0, (resources.displayMetrics.widthPixels - dp(680)) / 2)
        edge = Edge(maxOf(bars.left, wide), bars.top, maxOf(bars.right, wide), bars.bottom, i.getInsets(WindowInsets.Type.ime()).bottom)
        stack.forEach { it.edge(edge) }
        sheet?.edge(edge)
    }

    fun home() {
        closeSheet()
        stack.forEach { it.hidden() }
        stack.clear()
        pages.removeAllViews()
        val first = when {
            !Store.paired -> PairScreen(this)
            Store.link == null -> LockScreen(this)
            else -> ChatsScreen(this)
        }
        add(first)
        first.shown()
        backing()
    }

    fun unlocked() {
        home()
        Link.start(this)
        if (!Store.openWaiting) when (val chat = lastChat) {
            null -> Unit
            NEW -> push(NewScreen(this))
            else -> open(chat)
        }
        lastChat = null
        askNotices()
    }

    private fun add(s: Screen) {
        s.view = s.build()
        pages.addView(s.view, FILL, FILL)
        stack += s
        s.edge(edge)
        s.changed()
    }

    fun push(s: Screen) {
        val under = stack.last()
        Store.openWaiting = false
        closeKeyboard()
        add(s)
        under.hidden()
        s.shown()
        backing()
        if (s.view.calm()) { under.view.visibility = View.INVISIBLE; return }
        s.view.translationX = dp(56).toFloat()
        s.view.alpha = 0f
        s.view.animate().translationX(0f).alpha(1f).setDuration(220).setInterpolator(DecelerateInterpolator(1.8f)).withEndAction { if (stack.lastOrNull() === s) under.view.visibility = View.INVISIBLE }
    }

    fun pop() {
        if (stack.size < 2) return
        closeKeyboard()
        val top = stack.removeAt(stack.size - 1)
        val under = stack.last()
        under.view.visibility = View.VISIBLE
        top.hidden()
        under.shown()
        under.changed()
        backing()
        if (top.view.calm()) { pages.removeView(top.view); return }
        top.view.animate().translationX(top.view.translationX + dp(72)).alpha(0f).setDuration(180).setListener(object : AnimatorListenerAdapter() {
            override fun onAnimationEnd(a: Animator) { pages.removeView(top.view) }
        })
    }

    fun open(chat: String) {
        while (stack.size > 1) {
            val top = stack.removeAt(stack.size - 1)
            top.hidden()
            pages.removeView(top.view)
        }
        stack.last().view.visibility = View.VISIBLE
        Store.openChat(chat)
        push(ChatScreen(this, chat))
    }

    fun started(chat: String) {
        if (stack.lastOrNull() is NewScreen) open(chat)
    }

    fun isTop(s: Screen) = stack.lastOrNull() === s
    fun showsList() = stack.lastOrNull() is ChatsScreen
    fun showsChat() = stack.lastOrNull() is ChatScreen

    fun changed() {
        stack.toList().forEach { it.changed() }
    }

    fun secret(yes: Boolean) {
        if (BuildConfig.DEBUG) return
        if (yes) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE) else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    fun sheet(still: Boolean = false, make: () -> Sheet) {
        closeSheet()
        closeKeyboard()
        making = make
        sheet = make().also { it.open(root, edge, still) }
        pages.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        backing()
    }

    fun closeSheet() {
        val old = sheet ?: return
        sheet = null
        making = null
        old.close()
        pages.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        backing()
    }

    fun closeKeyboard() {
        currentFocus?.clearFocus()
        root.windowInsetsController?.hide(WindowInsets.Type.ime())
    }

    fun say(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    fun secure() = getSystemService(KeyguardManager::class.java).isDeviceSecure

    fun askNotices() {
        if (Build.VERSION.SDK_INT >= 33 && !Push.allowed(this) && !Store.noticesLater) {
            Store.noticesLater = true
            requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 2)
        }
    }

    override fun onRequestPermissionsResult(code: Int, names: Array<out String>, results: IntArray) {
        if (code == 1) (stack.firstOrNull() as? PairScreen)?.permitted(results.firstOrNull() == 0)
        changed()
    }

    private fun goBack() {
        when {
            sheet != null -> closeSheet()
            stack.last().back() -> Unit
            stack.size > 1 -> pop()
            else -> moveTaskToBack(true)
        }
    }

    @Deprecated("Android 12")
    override fun onBackPressed() = goBack()

    fun backing() {
        if (Build.VERSION.SDK_INT < 33) return
        val want = sheet != null || stack.size > 1 || (stack.lastOrNull() as? PairScreen)?.busy() == true || stack.lastOrNull() is ChatsScreen && Store.find.isNotEmpty()
        val old = backing
        if (want && old == null) {
            val made = if (Build.VERSION.SDK_INT >= 34) follow() else OnBackInvokedCallback { goBack() }
            backing = made
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, made)
        } else if (!want && old != null) {
            onBackInvokedDispatcher.unregisterOnBackInvokedCallback(old as OnBackInvokedCallback)
            backing = null
        }
    }

    private fun follow(): OnBackInvokedCallback = object : OnBackAnimationCallback {
        private fun move(part: Float) {
            if (Build.VERSION.SDK_INT < 34 || sheet != null || stack.size < 2) return
            val top = stack.last().view
            stack[stack.size - 2].view.visibility = if (part > 0) View.VISIBLE else View.INVISIBLE
            top.translationX = dp(72) * part
            top.alpha = 1 - part * .35f
        }
        override fun onBackProgressed(e: BackEvent) = move(e.progress)
        override fun onBackCancelled() = move(0f)
        override fun onBackInvoked() = goBack()
    }

    override fun onConfigurationChanged(next: Configuration) {
        super.onConfigurationChanged(next)
        look = Look(this)
        build()
        stack.forEachIndexed { i, s ->
            s.view = s.build()
            pages.addView(s.view, FILL, FILL)
            if (i < stack.size - 1) s.view.visibility = View.INVISIBLE
            s.changed()
        }
        making?.let { sheet(true, it) }
        root.requestApplyInsets()
    }

    override fun onStart() {
        super.onStart()
        now = this
        handler.removeCallbacks(forget)
        if (Store.link != null && left > 0 && SystemClock.elapsedRealtime() - left > KEEP) Store.lock()
        left = 0
        if (Store.paired && Store.link == null && stack.first() !is LockScreen) home()
        if (Store.link != null) {
            Link.start(this)
            Store.back()
        }
        if (Store.paired) Push.register(this)
        Update.look(this)
        changed()
    }

    override fun onResume() {
        super.onResume()
        if (Build.VERSION.SDK_INT >= 33) return
        secret(false)
        changed()
    }

    override fun onPause() {
        if (Build.VERSION.SDK_INT < 33) secret(true)
        super.onPause()
    }

    override fun onStop() {
        super.onStop()
        if (now !== this) return
        left = SystemClock.elapsedRealtime()
        if (Store.link != null) lastChat = Store.talk?.chat ?: NEW.takeIf { stack.any { it is NewScreen } }
        Store.leave()
        Link.stop()
        if (Store.link != null) handler.postDelayed(forget, KEEP)
    }

    override fun onDestroy() {
        if (now === this) now = null
        super.onDestroy()
    }

    override fun onWindowFocusChanged(focus: Boolean) {
        super.onWindowFocusChanged(focus)
        if (focus) {
            handler.postDelayed({ entered = true }, 3500)
            stack.lastOrNull()?.let { if (it is LockScreen) it.ready() }
        }
    }

    override fun onEnterAnimationComplete() {
        super.onEnterAnimationComplete()
        entered = true
    }

    override fun dispatchTouchEvent(e: MotionEvent): Boolean {
        if (e.actionMasked == MotionEvent.ACTION_DOWN && (!entered || !hasWindowFocus() || e.flags and MotionEvent.FLAG_WINDOW_IS_OBSCURED != 0)) return true
        return super.dispatchTouchEvent(e)
    }

    companion object {
        @android.annotation.SuppressLint("StaticFieldLeak")
        var now: Main? = null
            private set
        private val handler = Handler(Looper.getMainLooper())
        private val forget = Runnable { Store.lock(); now?.home() }
        private var left = 0L
        var lastChat: String? = null
        private const val LIGHT = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
    }
}
