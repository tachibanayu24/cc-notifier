package com.tachibanayu24.ccnotifier.widget

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalSize
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.items
import androidx.glance.appwidget.provideContent
import androidx.glance.currentState
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.Text
import com.tachibanayu24.ccnotifier.data.SessionsJson

/**
 * 契約ごとの利用枠を出すウィジェット。[WidgetSyncWorker] が保存した [UsageState] を描くだけで、
 * 自分では通信しない
 */
class UsageWidget : GlanceAppWidget() {

    // 幅に合わせてゲージの升の数を変えるので、実際の大きさを受け取る
    override val sizeMode = SizeMode.Exact

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent {
            val state = currentState<Preferences>()[USAGE_JSON_KEY]
                ?.let { runCatching { SessionsJson.codec.decodeFromString(UsageState.serializer(), it) }.getOrNull() }
                ?: UsageState()
            UsageUi(state, LocalSize.current)
        }
    }
}

internal val USAGE_JSON_KEY = stringPreferencesKey("usage_state_json")

@Composable
private fun UsageUi(state: UsageState, size: DpSize) {
    val cells = gaugeCells(size.width.value)
    WidgetFrame {
        HeaderBar(state.lastSyncMs) {
            Text(text = "USAGE", maxLines = 1, style = mono(Muted, 10, bold = true))
        }
        Rule()
        if (state.accounts.isEmpty()) {
            EmptyBody("\$ no usage")
        } else {
            LazyColumn(modifier = GlanceModifier.fillMaxSize()) {
                items(state.accounts, itemId = { it.title.hashCode().toLong() }) { AccountBlock(it, cells) }
            }
        }
    }
}

/** 契約 1 つ分。名前とプランの下に、枠を並べる */
@Composable
private fun AccountBlock(account: UsageAccountRow, cells: Int) {
    Column(modifier = GlanceModifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = GlanceModifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 2.dp),
        ) {
            Text(text = account.title, maxLines = 1, style = mono(Ink, 11, bold = true))
            account.plan?.let {
                Spacer(GlanceModifier.width(6.dp))
                Text(text = it, maxLines = 1, style = mono(Purple, 10))
            }
        }
        // Glance の入れ物は子を 10 個までしか持てないので、枠は別の Column にまとめる
        Column(modifier = GlanceModifier.fillMaxWidth()) {
            account.windows.take(8).forEach { WindowBlock(it, cells) }
        }
        Spacer(GlanceModifier.height(6.dp))
        Rule()
    }
}

/** 枠 1 つ分。1 行目に名前、残り時間、見込み。2 行目にゲージと割合 */
@Composable
private fun WindowBlock(window: UsageWindowRow, cells: Int) {
    val color = when (window.level) {
        UsageLevel.Normal -> Blue
        UsageLevel.High -> WaitingColor
        UsageLevel.Critical -> Red
    }
    val filled = gaugeFilled(window.percent, cells)
    Column(modifier = GlanceModifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 2.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = GlanceModifier.fillMaxWidth()) {
            Text(text = window.label, maxLines = 1, style = mono(Muted, 10, bold = true))
            window.remaining?.let {
                Spacer(GlanceModifier.width(6.dp))
                Text(text = it, maxLines = 1, style = mono(IdleColor, 9))
            }
            Box(contentAlignment = Alignment.CenterEnd, modifier = GlanceModifier.defaultWeight()) {
                window.forecast?.let { Text(text = "→ $it%", maxLines = 1, style = mono(Red, 9)) }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, modifier = GlanceModifier.fillMaxWidth()) {
            Text(text = "▮".repeat(filled), maxLines = 1, style = mono(color, 9))
            Text(text = "▯".repeat(cells - filled), maxLines = 1, style = mono(Frame, 9))
            Box(contentAlignment = Alignment.CenterEnd, modifier = GlanceModifier.defaultWeight()) {
                Text(text = "${window.percent}%", maxLines = 1, style = mono(color, 11, bold = true))
            }
        }
    }
}
