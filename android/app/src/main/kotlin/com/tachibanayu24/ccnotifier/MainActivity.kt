package com.tachibanayu24.ccnotifier

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.core.content.ContextCompat
import com.tachibanayu24.ccnotifier.notification.Notifier
import com.tachibanayu24.ccnotifier.ui.DashboardScreen
import com.tachibanayu24.ccnotifier.ui.SettingsScreen
import com.tachibanayu24.ccnotifier.ui.MainViewModel
import com.tachibanayu24.ccnotifier.ui.theme.BgGradientBottom
import com.tachibanayu24.ccnotifier.ui.theme.BgGradientTop
import com.tachibanayu24.ccnotifier.ui.theme.CcNotifierTheme

class MainActivity : ComponentActivity() {
    private val vm: MainViewModel by viewModels()

    private val notificationsAllowed = mutableStateOf(true)
    private val showSettings = mutableStateOf(false)

    private val permissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            notificationsAllowed.value = granted
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        notificationsAllowed.value = hasNotificationPermission()
        if (!notificationsAllowed.value) requestNotificationPermission()

        setContent {
            CcNotifierTheme {
                Surface(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(Brush.verticalGradient(listOf(BgGradientTop, BgGradientBottom))),
                    color = Color.Transparent,
                    contentColor = MaterialTheme.colorScheme.onBackground,
                ) {
                    val state by vm.state.collectAsState()
                    if (!state.loaded) return@Surface
                    // 未設定なら、出すものが無いので設定から始める
                    val settings = showSettings.value || state.config == null
                    BackHandler(enabled = settings && state.config != null) { showSettings.value = false }
                    if (settings) {
                        SettingsScreen(
                            config = state.config,
                            registration = state.registration,
                            notificationsAllowed = notificationsAllowed.value,
                            onSave = vm::save,
                            onRequestPermission = ::requestNotificationPermission,
                            onTestNotification = vm::showTestNotification,
                            onBack = if (state.config != null) ({ showSettings.value = false }) else null,
                        )
                    } else {
                        DashboardScreen(
                            dashboard = state.dashboard,
                            onRefresh = vm::refresh,
                            onOpenSettings = { showSettings.value = true },
                        )
                    }
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        // 端末の設定から許可を変えて戻ってきた場合に追従する
        notificationsAllowed.value = hasNotificationPermission()
        vm.startPolling()
        // 中身をタップして開いたあとに、束の見出しだけが残っていたら消す
        Notifier.apply(this, emptyList())
    }

    override fun onPause() {
        super.onPause()
        vm.stopPolling()
    }

    private fun hasNotificationPermission(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED

    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
}
