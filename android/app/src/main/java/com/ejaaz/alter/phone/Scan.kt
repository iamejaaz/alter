package com.ejaaz.alter.phone

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.view.Gravity
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.widget.FrameLayout
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader

private const val WIDE = 1280
private const val HIGH = 720
private const val POINT = "Point the camera at the code on your Mac"

private fun decode(y: ByteArray, stride: Int, w: Int, h: Int): String? = try {
    QRCodeReader().decode(BinaryBitmap(HybridBinarizer(PlanarYUVLuminanceSource(y, stride, h, 0, 0, w, h, false))), mapOf(DecodeHintType.TRY_HARDER to true)).text
} catch (e: ReaderException) {
    null
}

private class Window(context: Context) : View(context) {
    private val shade = Paint().apply { color = 0x99000000.toInt() }
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        style = Paint.Style.STROKE
        strokeWidth = dp(4).toFloat()
        strokeCap = Paint.Cap.ROUND
    }

    override fun onDraw(c: Canvas) {
        val size = minOf(width, height) * .66f
        val r = dp(28).toFloat()
        val box = RectF((width - size) / 2, (height - size) / 2, (width + size) / 2, (height + size) / 2)
        val hole = Path().apply { addRoundRect(box, r, r, Path.Direction.CW) }
        c.save()
        c.clipOutPath(hole)
        c.drawRect(0f, 0f, width.toFloat(), height.toFloat(), shade)
        c.restore()
        val arm = size * .16f
        for ((x, sx) in listOf(box.left to 1f, box.right to -1f)) for ((y, sy) in listOf(box.top to 1f, box.bottom to -1f)) {
            c.drawPath(Path().apply {
                moveTo(x, y + sy * (r + arm))
                lineTo(x, y + sy * r)
                quadTo(x, y, x + sx * r, y)
                lineTo(x + sx * (r + arm), y)
            }, line)
        }
    }
}

@Suppress("DEPRECATION")
class ScanScreen(app: Main, private val found: (String) -> Unit) : Screen(app), TextureView.SurfaceTextureListener {
    private lateinit var preview: TextureView
    private lateinit var bar: View
    private lateinit var hint: android.widget.TextView
    private var camera: CameraDevice? = null
    private var reader: ImageReader? = null
    private var thread: HandlerThread? = null
    private var done = false
    private var wide = false

    override fun build(): View {
        val m = app.resources.displayMetrics
        wide = m.widthPixels > m.heightPixels
        preview = TextureView(app).apply { surfaceTextureListener = this@ScanScreen }
        hint = app.label(look, 16f, Color.WHITE, content = POINT).apply { gravity = Gravity.CENTER; accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        val close = app.iconButton(look, R.drawable.ic_close, "Close", Color.WHITE) { app.pop() }
        bar = app.column(app.row(close.at(48, 48)), hint.at(l = 24, r = 24, t = 8))
        app.darkBars(true)
        hint.postDelayed({ if (hint.isAttachedToWindow && hint.text == POINT) hint.text = "Hold the phone a little further away, so the whole code is in the frame. The code is in Alter on your Mac: Settings, Remote control." }, 10_000)
        return FrameLayout(app).apply {
            setBackgroundColor(Color.BLACK)
            isClickable = true
            silent()
            addView(preview, FILL, FILL)
            addView(Window(app), FILL, FILL)
            addView(bar, FILL, WRAP)
        }
    }

    override fun edge(e: Edge) {
        val m = app.resources.displayMetrics
        val free = if (wide) (m.widthPixels + minOf(m.widthPixels, m.heightPixels) * .66f).toInt() / 2 else app.dp(8)
        bar.setPadding(e.left + app.dp(8), e.top + app.dp(8), maxOf(free, e.right + app.dp(8)), 0)
    }

    override fun hidden() {
        app.darkBars(false)
        close()
    }

    private fun close() {
        camera?.close()
        camera = null
        reader?.close()
        reader = null
        thread?.quitSafely()
        thread = null
    }

    private fun read(text: String) {
        if (done) return
        if (Code.of(text) == null) {
            hint.text = if ("alter/releases" in text) "This code is only for getting the app. On your Mac, click The app is on my phone. Then scan the new code."
            else "This is a different code. Scan the one that Alter shows on your Mac."
            return
        }
        done = true
        preview.performHapticFeedback(android.view.HapticFeedbackConstants.CONFIRM)
        app.pop()
        found(text)
    }

    @SuppressLint("MissingPermission")
    private fun open() {
        if (camera != null || done) return
        val manager = app.getSystemService(CameraManager::class.java)
        try {
            val all = manager.cameraIdList
            val id = all.firstOrNull { manager.getCameraCharacteristics(it)[CameraCharacteristics.LENS_FACING] == CameraCharacteristics.LENS_FACING_BACK } ?: all.firstOrNull() ?: return broken()
            val worker = HandlerThread("camera").apply { start() }
            thread = worker
            val handler = Handler(worker.looper)
            var bytes = ByteArray(0)
            val images = ImageReader.newInstance(WIDE, HIGH, ImageFormat.YUV_420_888, 2)
            reader = images
            images.setOnImageAvailableListener({ r ->
                runCatching { r.acquireLatestImage() }.getOrNull()?.use { i ->
                    val p = i.planes[0]
                    val need = p.rowStride * i.height
                    if (bytes.size != need) bytes = ByteArray(need)
                    p.buffer.get(bytes, 0, minOf(p.buffer.remaining(), need))
                    decode(bytes, p.rowStride, i.width, i.height)?.let { text -> app.runOnUiThread { read(text) } }
                }
            }, handler)
            val screen = Surface(preview.surfaceTexture!!.apply { setDefaultBufferSize(WIDE, HIGH) })
            manager.openCamera(id, object : CameraDevice.StateCallback() {
                override fun onOpened(c: CameraDevice) {
                    if (thread !== worker) return c.close()
                    camera = c
                    runCatching {
                        c.createCaptureSession(listOf(screen, images.surface), object : CameraCaptureSession.StateCallback() {
                            override fun onConfigured(s: CameraCaptureSession) {
                                runCatching {
                                    s.setRepeatingRequest(c.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
                                        addTarget(screen)
                                        addTarget(images.surface)
                                        set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
                                    }.build(), null, handler)
                                }
                            }
                            override fun onConfigureFailed(s: CameraCaptureSession) = app.runOnUiThread { broken() }
                        }, handler)
                    }
                }
                override fun onDisconnected(c: CameraDevice) = c.close()
                override fun onError(c: CameraDevice, e: Int) {
                    c.close()
                    app.runOnUiThread { broken() }
                }
            }, handler)
        } catch (e: Exception) {
            broken()
        }
    }

    private fun broken() {
        hint.text = "The camera did not start. Close other apps that use it, then try again."
    }

    private fun fit(w: Int, h: Int) {
        val turn = app.display?.rotation ?: Surface.ROTATION_0
        val (cx, cy) = w / 2f to h / 2f
        preview.setTransform(Matrix().apply {
            if (turn == Surface.ROTATION_90 || turn == Surface.ROTATION_270) {
                val buffer = RectF(0f, 0f, HIGH.toFloat(), WIDE.toFloat()).apply { offset(cx - centerX(), cy - centerY()) }
                setRectToRect(RectF(0f, 0f, w.toFloat(), h.toFloat()), buffer, Matrix.ScaleToFit.FILL)
                val scale = maxOf(h / HIGH.toFloat(), w / WIDE.toFloat())
                postScale(scale, scale, cx, cy)
                postRotate(90f * (turn - 2), cx, cy)
            } else {
                val scale = maxOf(w / HIGH.toFloat(), h / WIDE.toFloat())
                setScale(HIGH * scale / w, WIDE * scale / h, cx, cy)
                if (turn == Surface.ROTATION_180) postRotate(180f, cx, cy)
            }
        })
    }

    override fun onSurfaceTextureAvailable(s: SurfaceTexture, w: Int, h: Int) {
        fit(w, h)
        open()
    }
    override fun onSurfaceTextureSizeChanged(s: SurfaceTexture, w: Int, h: Int) = fit(w, h)
    override fun onSurfaceTextureDestroyed(s: SurfaceTexture): Boolean {
        close()
        return true
    }
    override fun onSurfaceTextureUpdated(s: SurfaceTexture) = Unit
}
