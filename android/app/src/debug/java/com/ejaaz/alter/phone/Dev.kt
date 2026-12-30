package com.ejaaz.alter.phone

import android.content.Intent

object Dev {
    const val FREE = true
    fun code(intent: Intent?): String? = intent?.getStringExtra("code")?.also { intent.removeExtra("code") }
}
