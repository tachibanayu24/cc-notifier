package com.tachibanayu24.ccnotifier.widget

import android.content.Context
import android.content.Intent
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.ColorFilter
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.action.clickable
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.ColumnScope
import androidx.glance.layout.Row
import androidx.glance.layout.RowScope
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

// ウィジェットに共通の見た目。端末の画面のようにする。
// 配色は Tokyo Night（Glance からは Material のテーマを参照できないので固定）
internal val Frame = Color(0xFF3B4261)
internal val Panel = Color(0xFF1A1B26)
internal val Rule = Color(0xFF292E42)
internal val WaitingTint = Color(0xFF2E2A2D)
internal val Orange = Color(0xFFFF9E64)
internal val Ink = Color(0xFFC0CAF5)
internal val Muted = Color(0xFF737AA2)
internal val Purple = Color(0xFFBB9AF7)
internal val Blue = Color(0xFF7AA2F7)
internal val Red = Color(0xFFF7768E)
internal val WorkingColor = Color(0xFF9ECE6A)
internal val WaitingColor = Color(0xFFE0AF68)
internal val IdleColor = Color(0xFF565F89)

internal fun mono(color: Color, size: Int, bold: Boolean = false) = TextStyle(
    color = ColorProvider(color),
    fontFamily = FontFamily.Monospace,
    fontSize = size.sp,
    fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal,
)

internal fun openAppIntent(context: Context) = Intent(context, MainActivity::class.java)
    .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)

/** 枠線つきの地。外側の箱の色が、1dp の枠線になる */
@Composable
internal fun WidgetFrame(content: @Composable ColumnScope.() -> Unit) {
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
            content = content,
        )
    }
}

@Composable
internal fun Rule() {
    Box(modifier = GlanceModifier.fillMaxWidth().height(1.dp).background(ColorProvider(Rule)), content = {})
}

/**
 * 見出しの帯。左にアイコンと中身、右に最後に同期した時刻。タップでアプリを開く。
 * Glance の入れ物は子を 10 個までしか持てないので、中身は少ない数にまとめて渡す
 */
@Composable
internal fun HeaderBar(lastSyncMs: Long, content: @Composable RowScope.() -> Unit) {
    val context = LocalContext.current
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
        content()
        Box(contentAlignment = Alignment.CenterEnd, modifier = GlanceModifier.defaultWeight()) {
            Text(text = formatSyncTime(lastSyncMs), maxLines = 1, style = mono(Muted, 10))
        }
    }
}

@Composable
internal fun EmptyBody(message: String) {
    Box(contentAlignment = Alignment.Center, modifier = GlanceModifier.fillMaxSize()) {
        Text(text = message, style = mono(Muted, 11))
    }
}
