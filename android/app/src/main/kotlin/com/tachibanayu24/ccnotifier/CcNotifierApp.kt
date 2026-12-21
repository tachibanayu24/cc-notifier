package com.tachibanayu24.ccnotifier

import android.app.Application
import com.tachibanayu24.ccnotifier.notification.Notifier

class CcNotifierApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Notifier.createChannels(this)
    }
}
