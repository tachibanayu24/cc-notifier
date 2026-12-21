package com.tachibanayu24.ccnotifier.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.tachibanayu24.ccnotifier.data.BackendClientHolder
import com.tachibanayu24.ccnotifier.data.Config
import com.tachibanayu24.ccnotifier.data.ConfigStore
import com.tachibanayu24.ccnotifier.data.registerDevice
import com.tachibanayu24.ccnotifier.notification.FcmEvent
import com.tachibanayu24.ccnotifier.notification.Notifier
import com.tachibanayu24.ccnotifier.notification.NotifyKind
import com.tachibanayu24.ccnotifier.notification.planNotifications
import com.tachibanayu24.ccnotifier.widget.UsageAccountRow
import com.tachibanayu24.ccnotifier.widget.WidgetRow
import com.tachibanayu24.ccnotifier.widget.WidgetSyncWorker
import com.tachibanayu24.ccnotifier.widget.buildUsageRows
import com.tachibanayu24.ccnotifier.widget.buildWidgetRows
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

sealed interface Registration {
    data object Unconfigured : Registration
    data object InProgress : Registration
    data object Done : Registration
    data class Failed(val reason: String) : Registration
}

/** 一覧の画面に出す内容。ウィジェットと同じ行を使う */
data class Dashboard(
    val sessions: List<WidgetRow> = emptyList(),
    val usage: List<UsageAccountRow> = emptyList(),
    /** 最後に取れた時刻。まだ取れていなければ 0 */
    val lastSyncMs: Long = 0L,
    val refreshing: Boolean = false,
    /** 最後の取得に失敗した理由。取れていれば null */
    val error: String? = null,
)

data class UiState(
    /** DataStore を読み終えるまでは null */
    val config: Config? = null,
    val loaded: Boolean = false,
    val registration: Registration = Registration.Unconfigured,
    val dashboard: Dashboard = Dashboard(),
)

private const val POLL_EVERY_MS = 30_000L

class MainViewModel(app: Application) : AndroidViewModel(app) {
    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()

    init {
        viewModelScope.launch {
            ConfigStore.bootstrapFromBuildConfig(app)
            val config = ConfigStore.current(app)
            _state.value = UiState(config = config, loaded = true)
            if (config != null) {
                refresh()
                register()
            }
        }
    }

    fun save(url: String, secret: String) {
        viewModelScope.launch {
            val app = getApplication<Application>()
            ConfigStore.save(app, url, secret)
            _state.value = _state.value.copy(config = ConfigStore.current(app))
            register()
        }
    }

    private suspend fun register() {
        val app = getApplication<Application>()
        _state.value = _state.value.copy(registration = Registration.InProgress)
        val result = registerDevice(app)
        _state.value = _state.value.copy(
            registration = result.fold(
                onSuccess = { Registration.Done },
                onFailure = { Registration.Failed(it.message ?: it.javaClass.simpleName) },
            ),
        )
        if (result.isSuccess) {
            WidgetSyncWorker.enqueueOnce(app)
            refresh()
        }
    }

    private var polling: Job? = null

    /** 画面が出ているあいだ、一覧を取り直し続ける */
    fun startPolling() {
        if (polling?.isActive == true) return
        polling = viewModelScope.launch {
            while (true) {
                if (_state.value.loaded) refreshNow(showIndicator = false)
                delay(POLL_EVERY_MS)
            }
        }
    }

    fun stopPolling() {
        polling?.cancel()
        polling = null
    }

    /** 本人が引っ張って取り直す */
    fun refresh() {
        viewModelScope.launch { refreshNow(showIndicator = true) }
    }

    private suspend fun refreshNow(showIndicator: Boolean) {
        val client = BackendClientHolder.ensure(getApplication()) ?: return
        if (showIndicator) updateDashboard { it.copy(refreshing = true) }
        val (sessions, usage) = coroutineScope {
            val sessions = async { client.listSessions() }
            val usage = async { client.getUsage() }
            sessions.await() to usage.await()
        }
        val failure = sessions.exceptionOrNull() ?: usage.exceptionOrNull()
        updateDashboard { before ->
            before.copy(
                // 片方だけ取れたときは、取れた分だけ新しくする
                sessions = sessions.getOrNull()?.let(::buildWidgetRows) ?: before.sessions,
                usage = usage.getOrNull()?.let(::buildUsageRows) ?: before.usage,
                lastSyncMs = if (failure == null) System.currentTimeMillis() else before.lastSyncMs,
                refreshing = false,
                error = failure?.let { it.message ?: it.javaClass.simpleName },
            )
        }
    }

    private fun updateDashboard(change: (Dashboard) -> Dashboard) {
        _state.update { it.copy(dashboard = change(it.dashboard)) }
    }

    fun showTestNotification(kind: NotifyKind) {
        val event = FcmEvent.Notify(
            kind = kind,
            title = "テスト通知（${kind.channelName}）",
            body = "cc-notifier の通知です",
            url = null,
            sessionId = "test",
        )
        Notifier.apply(getApplication(), planNotifications(event))
    }
}
