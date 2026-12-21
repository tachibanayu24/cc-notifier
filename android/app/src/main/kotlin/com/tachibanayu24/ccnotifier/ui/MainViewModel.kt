package com.tachibanayu24.ccnotifier.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.tachibanayu24.ccnotifier.data.Config
import com.tachibanayu24.ccnotifier.data.ConfigStore
import com.tachibanayu24.ccnotifier.data.registerDevice
import com.tachibanayu24.ccnotifier.notification.FcmEvent
import com.tachibanayu24.ccnotifier.notification.Notifier
import com.tachibanayu24.ccnotifier.notification.NotifyKind
import com.tachibanayu24.ccnotifier.notification.planNotifications
import com.tachibanayu24.ccnotifier.widget.WidgetSyncWorker
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

sealed interface Registration {
    data object Unconfigured : Registration
    data object InProgress : Registration
    data object Done : Registration
    data class Failed(val reason: String) : Registration
}

data class UiState(
    /** DataStore を読み終えるまでは null */
    val config: Config? = null,
    val loaded: Boolean = false,
    val registration: Registration = Registration.Unconfigured,
)

class MainViewModel(app: Application) : AndroidViewModel(app) {
    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()

    init {
        viewModelScope.launch {
            ConfigStore.bootstrapFromBuildConfig(app)
            val config = ConfigStore.current(app)
            _state.value = UiState(config = config, loaded = true)
            if (config != null) register()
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
        if (result.isSuccess) WidgetSyncWorker.enqueueOnce(app)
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
