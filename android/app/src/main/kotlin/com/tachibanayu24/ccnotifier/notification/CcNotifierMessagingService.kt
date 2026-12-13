package com.tachibanayu24.ccnotifier.notification

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.tachibanayu24.ccnotifier.data.registerDevice
import com.tachibanayu24.ccnotifier.widget.WidgetSyncWorker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class CcNotifierMessagingService : FirebaseMessagingService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        scope.launch { registerDevice(applicationContext, token) }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        val event = FcmEvent.parse(message.data) ?: return
        Notifier.apply(applicationContext, planNotifications(event))
        WidgetSyncWorker.enqueueOnce(applicationContext)
    }
}
