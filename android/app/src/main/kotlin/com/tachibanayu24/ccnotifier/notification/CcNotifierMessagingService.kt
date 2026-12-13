package com.tachibanayu24.ccnotifier.notification

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.tachibanayu24.ccnotifier.widget.WidgetSyncWorker

class CcNotifierMessagingService : FirebaseMessagingService() {

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        RegistrationWorker.enqueue(applicationContext)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        val event = FcmEvent.parse(message.data) ?: return
        Notifier.apply(applicationContext, planNotifications(event))
        WidgetSyncWorker.enqueueOnce(applicationContext)
    }
}
