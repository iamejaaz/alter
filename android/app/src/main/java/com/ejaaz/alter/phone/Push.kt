package com.ejaaz.alter.phone

import android.app.BroadcastOptions
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import kotlinx.coroutines.launch
import java.util.UUID

class Push : BroadcastReceiver() {
    override fun onReceive(context: Context, i: Intent) {
        if (!Store.paired || i.getStringExtra("token") != Store.token) return
        when (i.action?.substringAfterLast('.')) {
            "NEW_ENDPOINT" -> i.getStringExtra("endpoint")?.takeIf { it.startsWith(PLACE) }?.let {
                Store.pushUrl = it
                Store.changed()
            }
            "UNREGISTERED" -> Store.pushUrl = ""
            "MESSAGE" -> if (Main.now?.hasWindowFocus() != true) notice(context)
        }
    }

    companion object {
        const val OPEN = "com.ejaaz.alter.phone.WAITING"
        private const val PLACE = "https://fcm.googleapis.com/fcm/send/"
        private const val CHANNEL = "needs"
        private const val ID = 1

        private fun manager(c: Context) = c.getSystemService(NotificationManager::class.java)
        fun allowed(c: Context) = manager(c).areNotificationsEnabled()
        fun clear(c: Context) = manager(c).cancel(ID)
        fun unfinished(c: Context) = allowed(c) && Store.pushUrl.isNotEmpty() && Store.pushUrl != Store.pushSent

        fun channel(c: Context) = manager(c).createNotificationChannel(NotificationChannel(CHANNEL, "Answers and questions", NotificationManager.IMPORTANCE_HIGH))

        private fun notice(c: Context) {
            channel(c)
            val open = PendingIntent.getActivity(c, 0, Intent(c, Main::class.java).setAction(OPEN).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            manager(c).notify(ID, Notification.Builder(c, CHANNEL).setSmallIcon(R.drawable.notice).setColor(0xff6366f1.toInt()).setContentTitle("Alter has news").setContentText("Tap to open your chats.")
                .setContentIntent(open).setAutoCancel(true).setVisibility(Notification.VISIBILITY_PUBLIC).setCategory(Notification.CATEGORY_MESSAGE).build())
        }

        fun register(c: Context) {
            channel(c)
            if (Store.pushUrl.isNotEmpty() || Store.pushKey.isEmpty()) return
            val who = PendingIntent.getBroadcast(c, 0, Intent().setPackage(c.packageName), PendingIntent.FLAG_IMMUTABLE)
            c.sendBroadcast(
                Intent("org.unifiedpush.android.distributor.REGISTER").setPackage(c.packageName).putExtra("token", Store.token).putExtra("vapid", Store.pushKey).putExtra("pi", who), null,
                if (Build.VERSION.SDK_INT >= 34) BroadcastOptions.makeBasic().setShareIdentityEnabled(true).toBundle() else null,
            )
        }

        fun finish(app: Main) = Link.scope.launch {
            val url = Store.pushUrl
            val reply = Link.signed(app, Touch("Turn on notices?", "Your phone tells you when Alter needs you"), UUID.randomUUID().toString(), "push", "url" to url)
            if (reply.ok != null) Store.pushSent = url
            else if (reply.code != Reply.CANCELLED) app.say("Notices are not on yet. Try again.")
            Store.changed()
        }
    }
}
