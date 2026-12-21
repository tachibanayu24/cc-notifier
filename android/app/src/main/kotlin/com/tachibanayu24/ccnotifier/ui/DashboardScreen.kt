package com.tachibanayu24.ccnotifier.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tachibanayu24.ccnotifier.R
import com.tachibanayu24.ccnotifier.data.SessionState
import com.tachibanayu24.ccnotifier.widget.Blue
import com.tachibanayu24.ccnotifier.widget.Frame
import com.tachibanayu24.ccnotifier.widget.IdleColor
import com.tachibanayu24.ccnotifier.widget.Ink
import com.tachibanayu24.ccnotifier.widget.Muted
import com.tachibanayu24.ccnotifier.widget.Orange
import com.tachibanayu24.ccnotifier.widget.Panel
import com.tachibanayu24.ccnotifier.widget.Purple
import com.tachibanayu24.ccnotifier.widget.Red
import com.tachibanayu24.ccnotifier.widget.Rule
import com.tachibanayu24.ccnotifier.widget.UsageAccountRow
import com.tachibanayu24.ccnotifier.widget.UsageLevel
import com.tachibanayu24.ccnotifier.widget.UsageWindowRow
import com.tachibanayu24.ccnotifier.widget.WaitingColor
import com.tachibanayu24.ccnotifier.widget.WaitingTint
import com.tachibanayu24.ccnotifier.widget.WidgetRow
import com.tachibanayu24.ccnotifier.widget.WorkingColor
import com.tachibanayu24.ccnotifier.widget.formatSyncTime
import com.tachibanayu24.ccnotifier.widget.stateLabel
import com.tachibanayu24.ccnotifier.widget.summarize

// ウィジェットと同じ内容を、同じ配色と文言で出す。行の組み立て（WidgetRow、UsageAccountRow）は共有する

private fun mono(color: Color, size: Int, bold: Boolean = false) = TextStyle(
    color = color,
    fontFamily = FontFamily.Monospace,
    fontSize = size.sp,
    fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DashboardScreen(
    dashboard: Dashboard,
    onRefresh: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    PullToRefreshBox(
        isRefreshing = dashboard.refreshing,
        onRefresh = onRefresh,
        modifier = Modifier.fillMaxSize().safeDrawingPadding(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            TopBar(dashboard.lastSyncMs, onOpenSettings)
            dashboard.error?.let { Text(text = "取得に失敗しました（$it）", style = mono(Red, 12)) }
            SessionsPanel(dashboard.sessions)
            UsagePanel(dashboard.usage)
            Spacer(Modifier.height(8.dp))
        }
    }
}

@Composable
private fun TopBar(lastSyncMs: Long, onOpenSettings: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
        Icon(painterResource(R.drawable.ic_clawd), contentDescription = null, tint = Orange, modifier = Modifier.size(26.dp))
        Spacer(Modifier.width(10.dp))
        Text(text = "cc-notifier", style = mono(Ink, 18, bold = true), modifier = Modifier.weight(1f))
        Text(text = formatSyncTime(lastSyncMs), style = mono(Muted, 12))
        IconButton(onClick = onOpenSettings) {
            Icon(Icons.Filled.Settings, contentDescription = "設定", tint = Muted)
        }
    }
}

@Composable
private fun PanelBox(header: @Composable RowScope.() -> Unit, body: @Composable () -> Unit) {
    val shape = RoundedCornerShape(14.dp)
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(Panel)
            .border(1.dp, Frame, shape),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
        ) { header() }
        Line()
        body()
    }
}

@Composable
private fun Line() {
    Box(Modifier.fillMaxWidth().height(1.dp).background(Rule))
}

@Composable
private fun Empty(message: String) {
    Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxWidth().padding(vertical = 28.dp)) {
        Text(text = message, style = mono(Muted, 13))
    }
}

private fun colorOf(state: SessionState) = when (state) {
    SessionState.Working -> WorkingColor
    SessionState.Waiting -> WaitingColor
    SessionState.Idle -> IdleColor
}

@Composable
private fun SessionsPanel(rows: List<WidgetRow>) {
    val summary = summarize(rows)
    PanelBox(
        header = {
            Text(text = "SESSIONS", style = mono(Muted, 12, bold = true), modifier = Modifier.weight(1f))
            Count(summary.waiting, "WAIT", WaitingColor)
            Count(summary.working, "RUN", WorkingColor)
            Count(summary.idle, "IDLE", IdleColor)
        },
    ) {
        if (rows.isEmpty()) Empty("\$ no sessions") else rows.forEach { SessionRow(it) }
    }
}

@Composable
private fun Count(count: Int, label: String, color: Color) {
    if (count == 0) return
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(text = "$count", style = mono(color, 14, bold = true))
        Text(text = label, style = mono(Muted, 11))
    }
}

/** 1 行。左端の帯と札の色が状態を表す。確認待ちの行だけ、地の色も変える。タップでセッションを開く */
@Composable
private fun SessionRow(row: WidgetRow) {
    val context = LocalContext.current
    val color = colorOf(row.state)
    val waiting = row.state == SessionState.Waiting
    val open = row.url?.let { url ->
        Modifier.clickable {
            runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
        }
    } ?: Modifier
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .height(IntrinsicSize.Min)
            .background(if (waiting) WaitingTint else Panel)
            .then(open),
    ) {
        Box(Modifier.width(4.dp).fillMaxHeight().background(color))
        Spacer(Modifier.width(10.dp))
        Text(text = stateLabel(row.state), style = mono(color, 12, bold = true))
        Spacer(Modifier.width(10.dp))
        Column(modifier = Modifier.weight(1f).padding(vertical = 10.dp)) {
            Text(
                text = row.title,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = mono(if (row.state == SessionState.Idle) Muted else Ink, 15, bold = true),
            )
            row.subtitle?.let { Text(text = it, maxLines = 1, overflow = TextOverflow.Ellipsis, style = mono(Muted, 12)) }
        }
        Spacer(Modifier.width(10.dp))
        Text(text = row.elapsed, style = mono(if (waiting) color else Muted, 13))
        Spacer(Modifier.width(14.dp))
    }
    Line()
}

@Composable
private fun UsagePanel(accounts: List<UsageAccountRow>) {
    PanelBox(header = { Text(text = "USAGE", style = mono(Muted, 12, bold = true)) }) {
        if (accounts.isEmpty()) Empty("\$ no usage") else accounts.forEach { AccountBlock(it) }
    }
}

/** 契約 1 つ分。名前とプランの下に、枠を並べる */
@Composable
private fun AccountBlock(account: UsageAccountRow) {
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(text = account.title, style = mono(Ink, 14, bold = true))
            account.plan?.let { Text(text = it, style = mono(Purple, 12)) }
        }
        account.windows.forEach { WindowBlock(it) }
    }
    Line()
}

/** 枠 1 つ分。1 行目に名前、残り時間、見込み、割合。2 行目にゲージ */
@Composable
private fun WindowBlock(window: UsageWindowRow) {
    val color = when (window.level) {
        UsageLevel.Normal -> Blue
        UsageLevel.High -> WaitingColor
        UsageLevel.Critical -> Red
    }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(text = window.label, style = mono(Muted, 12, bold = true))
            window.remaining?.let { Text(text = it, style = mono(IdleColor, 11)) }
            Spacer(Modifier.weight(1f))
            window.forecast?.let { Text(text = "→ $it%", style = mono(Red, 11)) }
            Text(text = "${window.percent}%", style = mono(color, 14, bold = true))
        }
        val shape = RoundedCornerShape(3.dp)
        Box(Modifier.fillMaxWidth().height(6.dp).clip(shape).background(Rule)) {
            Box(Modifier.fillMaxWidth(window.percent.coerceIn(0, 100) / 100f).fillMaxHeight().background(color))
        }
    }
}
