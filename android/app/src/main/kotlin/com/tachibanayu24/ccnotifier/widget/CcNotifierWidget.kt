package com.tachibanayu24.ccnotifier.widget

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.items
import androidx.glance.appwidget.provideContent
import androidx.glance.background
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
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontFamily
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import com.tachibanayu24.ccnotifier.MainActivity
import com.tachibanayu24.ccnotifier.R
import com.tachibanayu24.ccnotifier.data.SessionState
import com.tachibanayu24.ccnotifier.data.SessionsJson

/**
 * ホーム画面のウィジェット。[WidgetSyncWorker] が保存した [WidgetState] を描くだけで、
 * 自分では通信しない
 */
class CcNotifierWidget : GlanceAppWidget() {

    override val sizeMode = SizeMode.Responsive(
        setOf(
            DpSize(180.dp, 110.dp),
            DpSize(250.dp, 250.dp),
        ),
    )

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent {
            val state = currentState<Preferences>()[STATE_JSON_KEY]
                ?.let { runCatching { SessionsJson.codec.decodeFromString(WidgetState.serializer(), it) }.getOrNull() }
                ?: WidgetState()
            WidgetUi(state)
        }
    }
}

internal val STATE_JSON_KEY = stringPreferencesKey("widget_state_json")

// 端末の画面のような見た目にする。配色は Tokyo Night（Glance からは Material のテーマを参照できないので固定）
private val Frame = Color(0xFF3B4261)
private val Panel = Color(0xFF1A1B26)
private val Rule = Color(0xFF292E42)
private val WaitingTint = Color(0xFF2E2A2D)
private val Orange = Color(0xFFFF9E64)
private val Ink = Color(0xFFC0CAF5)
private val Muted = Color(0xFF737AA2)
private val WorkingColor = Color(0xFF9ECE6A)
private val WaitingColor = Color(0xFFE0AF68)
private val IdleColor = Color(0xFF565F89)

private fun mono(color: Color, size: Int, bold: Boolean = false) = TextStyle(
    color = ColorProvider(color),
    fontFamily = FontFamily.Monospace,
    fontSize = size.sp,
    fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal,
)

private fun colorOf(state: SessionState) = when (state) {
    SessionState.Working -> WorkingColor
    SessionState.Waiting -> WaitingColor
    SessionState.Idle -> IdleColor
}

@Composable
private fun WidgetUi(state: WidgetState) {
    // 外側の箱の色が、1dp の枠線になる
    Box(
        modifier = GlanceModifier
            .fillMaxSize()
            .background(ColorProvider(Frame))
            .cornerRadius(14.dp)
            .padding(1.dp),
    ) {
        Column(
            modifier = GlanceModifier
                .fillMaxSize()
                .background(ColorProvider(Panel))
                .cornerRadius(13.dp),
        ) {
            Header(state)
            Rule()
            if (state.rows.isEmpty()) EmptyBody() else Body(state.rows)
        }
    }
}

private fun openAppIntent(context: Context) = Intent(context, MainActivity::class.java)
    .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)

@Composable
private fun Rule() {
    Box(modifier = GlanceModifier.fillMaxWidth().height(1.dp).background(ColorProvider(Rule)), content = {})
}

/** 見出し。左に状態ごとの件数、右に最後に同期した時刻 */
@Composable
private fun Header(state: WidgetState) {
    val context = LocalContext.current
    val summary = summarize(state.rows)
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = GlanceModifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .clickable(actionStartActivity(openAppIntent(context))),
    ) {
        Image(
            provider = ImageProvider(R.drawable.ic_clawd),
            contentDescription = "cc-notifier",
            colorFilter = ColorFilter.tint(ColorProvider(Orange)),
            modifier = GlanceModifier.size(18.dp),
        )
        Spacer(GlanceModifier.width(8.dp))
        Count(summary.waiting, "WAIT", WaitingColor)
        Count(summary.working, "RUN", WorkingColor)
        Count(summary.idle, "IDLE", IdleColor)
        Box(contentAlignment = Alignment.CenterEnd, modifier = GlanceModifier.defaultWeight()) {
            Text(text = formatSyncTime(state.lastSyncMs), maxLines = 1, style = mono(Muted, 10))
        }
    }
}

/**
 * 件数が 0 の状態は出さない。幅の狭いウィジェットでも、時刻まで収まるようにする。
 * Glance の入れ物は子を 10 個までしか持てないので、1 つの Row にまとめて見出しの子の数を抑える
 */
@Composable
private fun Count(count: Int, label: String, color: Color) {
    if (count == 0) return
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(text = "$count", maxLines = 1, style = mono(color, 12, bold = true))
        Spacer(GlanceModifier.width(3.dp))
        Text(text = label, maxLines = 1, style = mono(Muted, 9))
        Spacer(GlanceModifier.width(8.dp))
    }
}

@Composable
private fun EmptyBody() {
    Box(contentAlignment = Alignment.Center, modifier = GlanceModifier.fillMaxSize()) {
        Text(text = "$ no sessions", style = mono(Muted, 11))
    }
}

@Composable
private fun Body(rows: List<WidgetRow>) {
    LazyColumn(modifier = GlanceModifier.fillMaxSize()) {
        items(rows, itemId = { it.sessionId.hashCode().toLong() }) { SessionRow(it) }
    }
}

/** 1 行。左端の帯と札の色が状態を表す。確認待ちの行だけ、地の色も変えて目に入るようにする */
@Composable
private fun SessionRow(row: WidgetRow) {
    val context = LocalContext.current
    val intent = row.url
        ?.let { Intent(Intent.ACTION_VIEW, Uri.parse(it)) }
        ?: openAppIntent(context)
    val color = colorOf(row.state)
    val waiting = row.state == SessionState.Waiting
    Column(modifier = GlanceModifier.fillMaxWidth().clickable(actionStartActivity(intent))) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = GlanceModifier
                .fillMaxWidth()
                .background(ColorProvider(if (waiting) WaitingTint else Panel)),
        ) {
            Box(modifier = GlanceModifier.width(3.dp).height(38.dp).background(ColorProvider(color)), content = {})
            Spacer(GlanceModifier.width(9.dp))
            Text(text = stateLabel(row.state), maxLines = 1, style = mono(color, 10, bold = true))
            Spacer(GlanceModifier.width(8.dp))
            Column(modifier = GlanceModifier.defaultWeight()) {
                Text(
                    text = row.title,
                    maxLines = 1,
                    style = mono(if (row.state == SessionState.Idle) Muted else Ink, 12, bold = true),
                )
                row.subtitle?.let { Text(text = it, maxLines = 1, style = mono(Muted, 10)) }
            }
            Spacer(GlanceModifier.width(8.dp))
            Text(text = row.elapsed, maxLines = 1, style = mono(if (waiting) color else Muted, 11))
            Spacer(GlanceModifier.width(12.dp))
        }
        Rule()
    }
}
