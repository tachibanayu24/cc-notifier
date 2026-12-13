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
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontFamily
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

// アプリの ui/theme/Color.kt と同じ値。Glance からは Material のテーマを参照できないので写している
private val Surface = Color(0xFF1B1C26)
private val Orange = Color(0xFFE76F35)
private val OnBg = Color(0xFFE5E5E5)
private val OnBgMuted = Color(0xFFB5B5B5)
private val WorkingColor = Color(0xFF4ADE80)
private val WaitingColor = Color(0xFFFACC15)
private val IdleColor = Color(0xFF94A3B8)

@Composable
private fun WidgetUi(state: WidgetState) {
    Box(
        modifier = GlanceModifier
            .fillMaxSize()
            .background(ColorProvider(Surface))
            .cornerRadius(16.dp)
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        Column(modifier = GlanceModifier.fillMaxSize()) {
            Header()
            Spacer(GlanceModifier.size(4.dp))
            if (state.rows.isEmpty()) EmptyBody() else Body(state.rows)
        }
    }
}

private fun openAppIntent(context: Context) = Intent(context, MainActivity::class.java)
    .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)

@Composable
private fun Header() {
    val context = LocalContext.current
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = GlanceModifier
            .fillMaxWidth()
            .padding(start = 2.dp, bottom = 2.dp)
            .clickable(actionStartActivity(openAppIntent(context))),
    ) {
        Image(
            provider = ImageProvider(R.drawable.ic_clawd),
            contentDescription = "cc-notifier",
            colorFilter = ColorFilter.tint(ColorProvider(Orange)),
            modifier = GlanceModifier.size(36.dp),
        )
    }
}

@Composable
private fun EmptyBody() {
    Box(contentAlignment = Alignment.Center, modifier = GlanceModifier.fillMaxSize()) {
        Text(
            text = "セッションなし",
            style = TextStyle(color = ColorProvider(OnBgMuted), fontSize = 12.sp),
        )
    }
}

@Composable
private fun Body(rows: List<WidgetRow>) {
    LazyColumn(modifier = GlanceModifier.fillMaxSize()) {
        items(rows, itemId = { it.sessionId.hashCode().toLong() }) { SessionRow(it) }
    }
}

@Composable
private fun SessionRow(row: WidgetRow) {
    val context = LocalContext.current
    val intent = row.url
        ?.let { Intent(Intent.ACTION_VIEW, Uri.parse(it)) }
        ?: openAppIntent(context)
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = GlanceModifier
            .fillMaxWidth()
            .padding(vertical = 5.dp, horizontal = 4.dp)
            .clickable(actionStartActivity(intent)),
    ) {
        StateDot(row.state)
        Spacer(GlanceModifier.width(8.dp))
        Column(modifier = GlanceModifier.defaultWeight()) {
            Text(
                text = row.title,
                maxLines = 1,
                style = TextStyle(color = ColorProvider(OnBg), fontSize = 13.sp),
            )
            row.subtitle?.let {
                Text(
                    text = it,
                    maxLines = 1,
                    style = TextStyle(color = ColorProvider(OnBgMuted), fontSize = 11.sp),
                )
            }
        }
        Spacer(GlanceModifier.width(8.dp))
        Text(
            text = row.elapsed,
            maxLines = 1,
            style = TextStyle(
                color = ColorProvider(OnBgMuted),
                fontFamily = FontFamily.Monospace,
                fontSize = 11.sp,
            ),
        )
    }
}

@Composable
private fun StateDot(state: SessionState) {
    val color = when (state) {
        SessionState.Working -> WorkingColor
        SessionState.Waiting -> WaitingColor
        SessionState.Idle -> IdleColor
    }
    Box(
        modifier = GlanceModifier
            .size(8.dp)
            .background(ColorProvider(color))
            .cornerRadius(4.dp),
        content = {},
    )
}
