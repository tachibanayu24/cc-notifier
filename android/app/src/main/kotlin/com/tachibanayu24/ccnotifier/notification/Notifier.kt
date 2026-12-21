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
        val canceled = mutableSetOf<NotificationKey>()
        for (action in actions) {
            when (action) {
                is NotificationAction.Cancel -> {
                    nm.cancel(action.key.tag, action.key.id)
                    canceled += action.key
                }
                is NotificationAction.Show -> show(context, nm, action.event, action.key)
            }
        }
        // 消した直後は、まだ出ている一覧に残っていることがあるので、消したものは除いて数える
        val active = nm.activeNotifications
            .filter { NotificationKey(it.tag.orEmpty(), it.id) !in canceled }
            .map { it.notification.group to (it.tag == SUMMARY_TAG) }
        for (kind in emptyGroups(active)) summaryKey(kind).let { nm.cancel(it.tag, it.id) }
    }

    private fun show(
        context: Context,
        nm: NotificationManagerCompat,
        event: FcmEvent.Notify,
        key: NotificationKey,
    ) {
        val kind = event.kind
        val notification = NotificationCompat.Builder(context, kind.channelId)
            .setSmallIcon(R.drawable.ic_clawd)
            .setContentTitle(event.title)
            .setContentText(event.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(event.body))
            .setAutoCancel(true)
            .setContentIntent(tapIntent(context, event.url, requestCode = key.hashCode()))
            .setGroup(kind.group)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .build()
        // 束の見出し。知らせるのは中身の通知だけにして、見出しでは震えない
        val summary = NotificationCompat.Builder(context, kind.channelId)
            .setSmallIcon(R.drawable.ic_clawd)
            .setContentTitle(kind.channelName)
            .setAutoCancel(true)
            .setContentIntent(tapIntent(context, null, requestCode = summaryKey(kind).hashCode()))
            .setGroup(kind.group)
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .build()
        try {
            nm.notify(key.tag, key.id, notification)
            summaryKey(kind).let { nm.notify(it.tag, it.id, summary) }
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
