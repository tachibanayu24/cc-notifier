package com.tachibanayu24.ccnotifier.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.tachibanayu24.ccnotifier.data.Config
import com.tachibanayu24.ccnotifier.notification.NotifyKind
import com.tachibanayu24.ccnotifier.ui.theme.Success
import com.tachibanayu24.ccnotifier.ui.theme.Failure

private const val MIN_SECRET_LENGTH = 16

@Composable
fun SettingsScreen(
    config: Config?,
    registration: Registration,
    notificationsAllowed: Boolean,
    onSave: (url: String, secret: String) -> Unit,
    onRequestPermission: () -> Unit,
    onTestNotification: (NotifyKind) -> Unit,
    /** 一覧へ戻る。未設定で戻る先が無いときは null */
    onBack: (() -> Unit)?,
) {
    var url by rememberSaveable(config) { mutableStateOf(config?.backendUrl.orEmpty()) }
    var secret by rememberSaveable(config) { mutableStateOf(config?.sharedSecret.orEmpty()) }

    val urlError = url.trim().let {
        if (it.isNotEmpty() && !it.startsWith("https://") && !it.startsWith("http://")) "http:// か https:// で始めてください" else null
    }
    val secretError = secret.trim().let {
        if (it.isNotEmpty() && it.length < MIN_SECRET_LENGTH) "$MIN_SECRET_LENGTH 文字以上にしてください" else null
    }
    val changed = url.trim().trimEnd('/') != config?.backendUrl || secret.trim() != config?.sharedSecret
    // 登録に失敗したあとは、入力を変えていなくても、もう一度登録できるようにする
    val canSave = url.isNotBlank() && secret.isNotBlank() && urlError == null && secretError == null &&
        (changed || registration is Registration.Failed) && registration != Registration.InProgress

    Column(
        modifier = Modifier
            .fillMaxSize()
            .safeDrawingPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 24.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            if (onBack != null) {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "戻る")
                }
            }
            Text(text = "設定", style = MaterialTheme.typography.headlineMedium)
        }

        OutlinedTextField(
            value = url,
            onValueChange = { url = it },
            label = { Text("バックエンドの URL") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
            modifier = Modifier.fillMaxWidth(),
            isError = urlError != null,
            supportingText = urlError?.let { { Text(it) } },
        )
        OutlinedTextField(
            value = secret,
            onValueChange = { secret = it },
            label = { Text("共有シークレット") },
            singleLine = true,
            visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            modifier = Modifier.fillMaxWidth(),
            isError = secretError != null,
            supportingText = secretError?.let { { Text(it) } },
        )
        Button(onClick = { onSave(url, secret) }, enabled = canSave, modifier = Modifier.fillMaxWidth()) {
            Text("保存して登録")
        }

        RegistrationStatus(registration)

        if (!notificationsAllowed) {
            StatusLine(color = Failure, text = "通知が許可されていません")
            OutlinedButton(onClick = onRequestPermission, modifier = Modifier.fillMaxWidth()) {
                Text("通知を許可")
            }
        }

        Text("テスト通知", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
            for (kind in NotifyKind.entries) {
                OutlinedButton(
                    onClick = { onTestNotification(kind) },
                    enabled = notificationsAllowed,
                    modifier = Modifier.weight(1f),
                ) {
                    Text(kind.channelName, maxLines = 1)
                }
            }
        }
    }
}

@Composable
private fun RegistrationStatus(registration: Registration) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    when (registration) {
        Registration.Unconfigured -> StatusLine(muted, "未設定")
        Registration.InProgress -> StatusLine(muted, "登録中…")
        Registration.Done -> StatusLine(Success, "登録済み")
        is Registration.Failed -> StatusLine(Failure, "登録に失敗しました（${registration.reason}）")
    }
}

@Composable
private fun StatusLine(color: Color, text: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Box(
            Modifier
                .size(8.dp)
                .background(color, CircleShape),
        )
        Text(text = text, style = MaterialTheme.typography.bodyMedium)
    }
}
