package com.tachibanayu24.ccnotifier.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SessionsJsonTest {
    @Test
    fun parsesAllFields() {
        val res = SessionsJson.parse(
            """
            {"now": 1797140000000,
             "sessions": [
               {"session_id": "s1", "machine": "MacBook", "workspace": "Factory kitting", "name": "通知の実装",
                "cwd": "/Users/x/factory", "state": "working", "since": 1797139000000,
                "url": "https://claude.ai/code/session_1"}
             ]}
            """.trimIndent(),
        )
        assertEquals(1797140000000L, res.now)
        assertEquals(
            listOf(
                Session(
                    sessionId = "s1",
                    machine = "MacBook",
                    workspace = "Factory kitting",
                    name = "通知の実装",
                    cwd = "/Users/x/factory",
                    state = SessionState.Working,
                    since = 1797139000000L,
                    url = "https://claude.ai/code/session_1",
                ),
            ),
            res.sessions,
        )
    }

    @Test
    fun nullableFieldsMayBeNullOrMissing() {
        val res = SessionsJson.parse(
            """
            {"now": 10, "sessions": [
              {"session_id": "a", "machine": "m", "workspace": null, "name": null, "cwd": "/w", "state": "waiting", "since": 1, "url": null},
              {"session_id": "b", "machine": "m", "cwd": "/w", "state": "idle", "since": 2}
            ]}
            """.trimIndent(),
        )
        val (a, b) = res.sessions
        assertNull(a.workspace)
        assertNull(a.name)
        assertNull(a.url)
        assertEquals(SessionState.Waiting, a.state)
        assertNull(b.workspace)
        assertEquals(SessionState.Idle, b.state)
    }

    @Test
    fun ignoresUnknownFields() {
        val res = SessionsJson.parse(
            """{"now": 1, "extra": true, "sessions": [{"session_id": "a", "machine": "m", "cwd": "/w", "state": "working", "since": 1, "new_field": 3}]}""",
        )
        assertEquals("a", res.sessions.single().sessionId)
    }

    @Test
    fun unknownStateFallsBackToIdle() {
        val res = SessionsJson.parse(
            """{"now": 1, "sessions": [{"session_id": "a", "machine": "m", "cwd": "/w", "state": "sleeping", "since": 1}]}""",
        )
        assertEquals(SessionState.Idle, res.sessions.single().state)
    }

    @Test
    fun keepsBackendOrder() {
        val res = SessionsJson.parse(
            """{"now": 1, "sessions": [
              {"session_id": "z", "machine": "m", "cwd": "/w", "state": "idle", "since": 1},
              {"session_id": "a", "machine": "m", "cwd": "/w", "state": "working", "since": 2}
            ]}""",
        )
        assertEquals(listOf("z", "a"), res.sessions.map { it.sessionId })
    }
}
