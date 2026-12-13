package com.tachibanayu24.ccnotifier.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver

/** セッションのウィジェットの入口 */
class CcNotifierWidgetReceiver : SyncingWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = CcNotifierWidget()
}

/** ウィジェットが置かれたら定期同期を始め、どのウィジェットも無くなったら止める */
abstract class SyncingWidgetReceiver : GlanceAppWidgetReceiver() {

    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        super.onUpdate(context, appWidgetManager, appWidgetIds)
        WidgetSyncWorker.enqueueOnce(context)
    }

    override fun onEnabled(context: Context) {
        super.onEnabled(context)
        WidgetSyncWorker.enqueuePeriodic(context)
        WidgetSyncWorker.enqueueOnce(context)
    }

    override fun onDisabled(context: Context) {
        super.onDisabled(context)
        // 止めるかどうかは、次の同期が置かれているウィジェットを数えて決める
        WidgetSyncWorker.enqueueOnce(context)
    }
}
