package com.tachibanayu24.ccnotifier.notification

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FcmEventTest {
    @Test
    fun parsesNotify() {
        val event = FcmEvent.parse(
            mapOf(
                "type" to "notify",
                "kind" to "wait",
                "title" to "Factory",
                "body" to "承認を待っています",
                "url" to "https://claude.ai/code/session_1",
                "session_id" to "s1",
            ),
        )
        assertEquals(
            FcmEvent.Notify(
                kind = NotifyKind.Wait,
                title = "Factory",
                body = "承認を待っています",
                url = "https://claude.ai/code/session_1",
                sessionId = "s1",
            ),
            event,
        )
    }

    @Test
    fun emptyUrlBecomesNull() {
        val event = FcmEvent.parse(
            mapOf("type" to "notify", "kind" to "done", "title" to "t", "body" to "b", "url" to "", "session_id" to "s1"),
        ) as FcmEvent.Notify
        assertNull(event.url)
    }

    @Test
    fun notifyWithUnknownKindIsIgnored() {
        assertNull(FcmEvent.parse(mapOf("type" to "notify", "kind" to "other", "session_id" to "s1")))
    }

    @Test
    fun parsesSync() {
        assertEquals(
            FcmEvent.Sync(sessionId = "s1", state = "working"),
            FcmEvent.parse(mapOf("type" to "sync", "session_id" to "s1", "state" to "working")),
        )
    }

    @Test
    fun unknownTypeIsIgnored() {
        assertNull(FcmEvent.parse(mapOf("type" to "unknown")))
        assertNull(FcmEvent.parse(emptyMap()))
    }

    @Test
    fun sameSessionAndKindShareKey() {
        assertEquals(notificationKey("s1", NotifyKind.Done), notificationKey("s1", NotifyKind.Done))
    }

    @Test
    fun keyDiffersByKindAndSession() {
        assertNotEquals(notificationKey("s1", NotifyKind.Done), notificationKey("s1", NotifyKind.Wait))
        assertNotEquals(notificationKey("s1", NotifyKind.Done), notificationKey("s2", NotifyKind.Done))
    }

    @Test
    fun doneClearsWaitThenShows() {
        val done = FcmEvent.Notify(NotifyKind.Done, "t", "b", null, "s1")
        assertEquals(
            listOf(
                NotificationAction.Cancel(notificationKey("s1", NotifyKind.Wait)),
                NotificationAction.Show(done, notificationKey("s1", NotifyKind.Done)),
            ),
            planNotifications(done),
        )
    }

    @Test
    fun waitOnlyShows() {
        val wait = FcmEvent.Notify(NotifyKind.Wait, "t", "b", null, "s1")
        assertEquals(
            listOf(NotificationAction.Show(wait, notificationKey("s1", NotifyKind.Wait))),
            planNotifications(wait),
        )
    }

    @Test
    fun syncOutOfWaitingClearsWait() {
        for (state in listOf("working", "idle", "ended")) {
            assertEquals(
                state,
                listOf(NotificationAction.Cancel(notificationKey("s1", NotifyKind.Wait))),
                planNotifications(FcmEvent.Sync("s1", state)),
            )
        }
    }

    @Test
    fun syncWhileWaitingKeepsWait() {
        assertEquals(emptyList<NotificationAction>(), planNotifications(FcmEvent.Sync("s1", "waiting")))
    }

    @Test
    fun helpOnlyShows() {
        val help = FcmEvent.Notify(NotifyKind.Help, "t", "b", null, "s1")
        assertEquals(
            listOf(NotificationAction.Show(help, notificationKey("s1", NotifyKind.Help))),
            planNotifications(help),
        )
    }

    @Test
    fun parsesHelp() {
        val event = FcmEvent.parse(mapOf("type" to "notify", "kind" to "help", "title" to "t", "body" to "b", "session_id" to "s1"))
        assertEquals(NotifyKind.Help, (event as FcmEvent.Notify).kind)
    }

    @Test
    fun doneAndSyncKeepHelp() {
        val help = notificationKey("s1", NotifyKind.Help)
        val actions = planNotifications(FcmEvent.Notify(NotifyKind.Done, "t", "b", null, "s1")) +
            planNotifications(FcmEvent.Sync("s1", "idle"))
        assertEquals(emptyList<NotificationAction>(), actions.filter { it is NotificationAction.Cancel && it.key == help })
    }

    @Test
    fun eachKindHasItsOwnChannelAndVibration() {
        val kinds = NotifyKind.entries
        assertEquals(kinds.size, kinds.map { it.channelId }.toSet().size)
        assertEquals(kinds.size, kinds.map { it.vibration }.toSet().size)
        // 完了は、これまでのチャンネルのまま。本人が端末で変えた設定を引き継ぐ
        assertEquals("notify", NotifyKind.Done.channelId)
        // 目立たせるものほど、長く震える
        val total = { k: NotifyKind -> k.vibration.sum() }
        assert(total(NotifyKind.Done) < total(NotifyKind.Wait) && total(NotifyKind.Wait) < total(NotifyKind.Help))
    }

    @Test
    fun eachKindHasItsOwnGroup() {
        assertEquals(NotifyKind.entries.size, NotifyKind.entries.map { it.group }.toSet().size)
        assertEquals(NotifyKind.entries.size, NotifyKind.entries.map { summaryKey(it) }.toSet().size)
    }

    @Test
    fun groupWithOnlySummaryIsEmpty() {
        val active = listOf(
            NotifyKind.Wait.group to true,
            NotifyKind.Done.group to true,
            NotifyKind.Done.group to false,
            null to false,
        )
        assertEquals(listOf(NotifyKind.Wait), emptyGroups(active))
        assertEquals(emptyList<NotifyKind>(), emptyGroups(emptyList()))
    }
}
