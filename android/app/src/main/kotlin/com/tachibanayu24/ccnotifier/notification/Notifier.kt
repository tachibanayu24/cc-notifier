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
    /** 音なし、種類ごとのバイブレーション。すでにあるチャンネルは、名前と説明だけが更新される */
    fun createChannels(context: Context) {
        val channels = NotifyKind.entries.map { kind ->
            val importance = if (kind.urgent) NotificationManager.IMPORTANCE_HIGH else NotificationManager.IMPORTANCE_DEFAULT
            NotificationChannel(kind.channelId, kind.channelName, importance).apply {
                description = kind.channelDescription
                setSound(null, null)
                enableVibration(true)
                vibrationPattern = kind.vibration.toLongArray()
            }
        }
        context.getSystemService(NotificationManager::class.java).createNotificationChannels(channels)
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
        val notification = NotificationCompat.Builder(context, event.kind.channelId)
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
