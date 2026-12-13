package com.tachibanayu24.ccnotifier.notification

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.tachibanayu24.ccnotifier.MainActivity
import com.tachibanayu24.ccnotifier.R

object Notifier {
    const val CHANNEL_ID = "notify"

    /** 音なし、短いバイブレーション 1 回。チャンネルの設定は作成後に変えられないので、変えるなら ID ごと変える */
    fun createChannel(context: Context) {
        val channel = NotificationChannel(CHANNEL_ID, "通知", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "Claude Code の完了と待機"
            setSound(null, null)
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 60)
        }
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    fun apply(context: Context, actions: List<NotificationAction>) {
        val nm = NotificationManagerCompat.from(context)
        for (action in actions) {
            when (action) {
                is NotificationAction.Cancel -> nm.cancel(action.key.tag, action.key.id)
                is NotificationAction.Show -> show(context, nm, action.event, action.key)
            }
        }
    }

    private fun show(
        context: Context,
        nm: NotificationManagerCompat,
        event: FcmEvent.Notify,
        key: NotificationKey,
    ) {
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_clawd)
            .setContentTitle(event.title)
            .setContentText(event.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(event.body))
            .setAutoCancel(true)
            .setContentIntent(tapIntent(context, event.url, requestCode = key.hashCode()))
            .build()
        try {
            nm.notify(key.tag, key.id, notification)
        } catch (_: SecurityException) {
            // Android 13 以上で POST_NOTIFICATIONS が許可されていない
        }
    }

    private fun tapIntent(context: Context, url: String?, requestCode: Int): PendingIntent {
        val intent = if (url != null) {
            Intent(Intent.ACTION_VIEW, Uri.parse(url))
        } else {
            Intent(context, MainActivity::class.java)
        }.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }
}
