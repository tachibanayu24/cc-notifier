package com.tachibanayu24.ccnotifier.notification

/** FCM の data メッセージを解釈した結果。Android に依存しない */
sealed interface FcmEvent {
    data class Notify(
        val kind: NotifyKind,
        val title: String,
        val body: String,
        /** 空文字は null にする。null ならタップで自分のアプリを開く */
        val url: String?,
        val sessionId: String,
    ) : FcmEvent

    data class Sync(
        val sessionId: String,
        /** working / waiting / idle / ended */
        val state: String,
    ) : FcmEvent

    companion object {
        fun parse(data: Map<String, String>): FcmEvent? {
            val sessionId = data["session_id"].orEmpty()
            return when (data["type"]) {
                "notify" -> {
                    val kind = NotifyKind.entries.firstOrNull { it.wire == data["kind"] } ?: return null
                    Notify(
                        kind = kind,
                        title = data["title"].orEmpty().ifBlank { "Claude Code" },
                        body = data["body"].orEmpty(),
                        url = data["url"]?.takeIf { it.isNotBlank() },
                        sessionId = sessionId,
                    )
                }
                "sync" -> Sync(sessionId = sessionId, state = data["state"].orEmpty())
                else -> null
            }
        }
    }
}

/**
 * 通知の種類。種類ごとに通知チャンネルを分け、目立たせ方（重要度、バイブレーション）を変える。
 * チャンネルの設定は作成後にアプリから変えられないので、変えるなら `channelId` ごと変える
 */
enum class NotifyKind(
    val wire: String,
    val notificationId: Int,
    val channelId: String,
    val channelName: String,
    val channelDescription: String,
    /** 画面の上に出して知らせるか */
    val urgent: Boolean,
    /** 待ち、振動、待ち、振動…のミリ秒 */
    val vibration: List<Long>,
) {
    /** 済んだもの。数が多いので、短い 1 回だけ */
    Done("done", 1, "notify", "完了", "手番の終わり、マシンの復帰", urgent = false, vibration = listOf(0, 60)),

    /** 対応が要るもの。2 回 */
    Wait("wait", 2, "wait", "確認待ち", "許可や質問で止まっている、マシンが止まった、利用枠が残り少ない", urgent = true, vibration = listOf(0, 180, 120, 180)),

    /** LLM が本人を呼んだもの。長く 3 回 */
    Help("help", 3, "help", "呼び出し", "LLM が本人を呼んでいる", urgent = true, vibration = listOf(0, 500, 200, 500, 200, 500)),
}

/** 束の見出しの通知に付ける tag。セッションの ID と重ならない値にする */
const val SUMMARY_TAG = "summary"

/** 種類ごとの束。端末は、同じアプリの通知を 1 つに束ねるので、種類ごとに自分で束を作って分ける */
val NotifyKind.group: String get() = "kind:$wire"

/** 束の見出しの識別子 */
fun summaryKey(kind: NotifyKind): NotificationKey = NotificationKey(tag = SUMMARY_TAG, id = kind.notificationId)

/**
 * 中身が無くなった束の種類。見出しだけが残らないように消す。
 * `active` は、いま出ている通知の（束、見出しかどうか）
 */
fun emptyGroups(active: List<Pair<String?, Boolean>>): List<NotifyKind> = NotifyKind.entries.filter { kind ->
    val inGroup = active.filter { it.first == kind.group }
    inGroup.isNotEmpty() && inGroup.all { it.second }
}

/** 通知の識別子。tag にセッション、id に種類を入れ、同じセッションの同じ種類を上書きする */
data class NotificationKey(val tag: String, val id: Int)

fun notificationKey(sessionId: String, kind: NotifyKind): NotificationKey =
    NotificationKey(tag = sessionId, id = kind.notificationId)

sealed interface NotificationAction {
    data class Show(val event: FcmEvent.Notify, val key: NotificationKey) : NotificationAction
    data class Cancel(val key: NotificationKey) : NotificationAction
}

/** 受け取ったイベントに対して、通知をどう出し消しするかを決める */
fun planNotifications(event: FcmEvent): List<NotificationAction> = when (event) {
    is FcmEvent.Notify -> buildList {
        // 完了したら、同じセッションの待機は用済み。呼び出しは、本人が見るまで残す
        if (event.kind == NotifyKind.Done) add(NotificationAction.Cancel(notificationKey(event.sessionId, NotifyKind.Wait)))
        add(NotificationAction.Show(event, notificationKey(event.sessionId, event.kind)))
    }
    is FcmEvent.Sync ->
        if (event.state == "waiting") emptyList()
        else listOf(NotificationAction.Cancel(notificationKey(event.sessionId, NotifyKind.Wait)))
}
