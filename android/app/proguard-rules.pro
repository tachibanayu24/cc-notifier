# ============================================================================
# kotlinx.serialization
# ============================================================================
# 生成された $$serializer と Companion を残す。R8 に消されると decode で例外になる
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.AnnotationsKt

-keep,includedescriptorclasses class com.tachibanayu24.ccnotifier.**$$serializer { *; }
-keepclassmembers class com.tachibanayu24.ccnotifier.** {
    *** Companion;
}
-keepclasseswithmembers class com.tachibanayu24.ccnotifier.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,allowobfuscation,allowshrinking @kotlinx.serialization.Serializable class com.tachibanayu24.ccnotifier.**

# ============================================================================
# Ktor + OkHttp
# ============================================================================
-dontwarn org.slf4j.**
-dontwarn org.conscrypt.**
-dontwarn org.openjsse.**
-dontwarn javax.annotation.**
-dontwarn kotlinx.atomicfu.**

# Ktor はエンジンの選択にリフレクションを使う
-keepclasseswithmembers class io.ktor.client.engine.okhttp.** { *; }

# ============================================================================
# マニフェストから参照するクラス
# ============================================================================
-keep class com.tachibanayu24.ccnotifier.CcNotifierApp { *; }
-keep class com.tachibanayu24.ccnotifier.MainActivity { *; }
-keep class com.tachibanayu24.ccnotifier.notification.CcNotifierMessagingService { *; }
-keep class com.tachibanayu24.ccnotifier.widget.CcNotifierWidgetReceiver { *; }
-keep class com.tachibanayu24.ccnotifier.widget.WidgetSyncWorker { *; }

# ============================================================================
# Compose
# ============================================================================
-keep class androidx.compose.runtime.** { *; }
-keepclassmembers class * {
    @androidx.compose.runtime.Composable <methods>;
}
