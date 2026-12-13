package com.tachibanayu24.ccnotifier.widget

import com.tachibanayu24.ccnotifier.data.Session
import com.tachibanayu24.ccnotifier.data.SessionState
import com.tachibanayu24.ccnotifier.data.SessionsResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

private const val SEC = 1_000L
private const val MIN = 60 * SEC
private const val HOUR = 60 * MIN
private const val DAY = 24 * HOUR

class FormatElapsedTest {
    @Test
    fun underAMinuteIsNow() {
        assertEquals("now", formatElapsed(0))
        assertEquals("now", formatElapsed(59 * SEC))
    }

    @Test
    fun negativeIsNow() {
        assertEquals("now", formatElapsed(-5 * MIN))
    }

    @Test
    fun minutes() {
        assertEquals("1m", formatElapsed(MIN))
        assertEquals("3m", formatElapsed(3 * MIN + 59 * SEC))
        assertEquals("59m", formatElapsed(59 * MIN + 59 * SEC))
    }

    @Test
    fun hours() {
        assertEquals("1h", formatElapsed(HOUR))
        assertEquals("2h", formatElapsed(2 * HOUR + 59 * MIN))
        assertEquals("23h", formatElapsed(DAY - 1))
    }

    @Test
    fun days() {
        assertEquals("1d", formatElapsed(DAY))
        assertEquals("12d", formatElapsed(12 * DAY + 5 * HOUR))
    }
}

class WidgetRowsTest {
    private fun session(
        id: String = "s1",
        machine: String = "MacBook",
        workspace: String? = "Factory kitting",
        name: String? = "通知の実装",
        cwd: String = "/Users/x/factory",
        state: SessionState = SessionState.Working,
        since: Long = 0,
        url: String? = "https://claude.ai/code/session_$id",
    ) = Session(id, machine, workspace, name, cwd, state, since, url)

    @Test
    fun buildsRow() {
        val rows = buildWidgetRows(SessionsResponse(now = 3 * MIN, sessions = listOf(session())))
        assertEquals(
            listOf(
                WidgetRow(
                    sessionId = "s1",
                    state = SessionState.Working,
                    title = "Factory kitting",
                    name = "通知の実装",
                    machine = null,
                    elapsed = "3m",
                    url = "https://claude.ai/code/session_s1",
                ),
            ),
            rows,
        )
    }

    @Test
    fun titleFallsBackToLastDirOfCwd() {
        val row = buildWidgetRows(
            SessionsResponse(now = 0, sessions = listOf(session(workspace = null, cwd = "/Users/x/factory/"))),
        ).single()
        assertEquals("factory", row.title)
    }

    @Test
    fun blankWorkspaceAlsoFallsBack() {
        val row = buildWidgetRows(
            SessionsResponse(now = 0, sessions = listOf(session(workspace = "  ", cwd = "/a/b"))),
        ).single()
        assertEquals("b", row.title)
    }

    @Test
    fun rootCwdStaysAsIs() {
        val row = buildWidgetRows(SessionsResponse(now = 0, sessions = listOf(session(workspace = null, cwd = "/")))).single()
        assertEquals("/", row.title)
    }

    @Test
    fun blankNameIsHidden() {
        val row = buildWidgetRows(SessionsResponse(now = 0, sessions = listOf(session(name = "")))).single()
        assertNull(row.name)
    }

    @Test
    fun machineShownOnlyWhenTwoOrMore() {
        val single = buildWidgetRows(
            SessionsResponse(now = 0, sessions = listOf(session(id = "a"), session(id = "b"))),
        )
        assertEquals(listOf(null, null), single.map { it.machine })

        val multi = buildWidgetRows(
            SessionsResponse(
                now = 0,
                sessions = listOf(session(id = "a", machine = "MacBook"), session(id = "b", machine = "mini")),
            ),
        )
        assertEquals(listOf("MacBook", "mini"), multi.map { it.machine })
    }

    @Test
    fun keepsOrderAndElapsedFromServerNow() {
        val rows = buildWidgetRows(
            SessionsResponse(
                now = 2 * DAY,
                sessions = listOf(
                    session(id = "a", since = 2 * DAY - 2 * HOUR),
                    session(id = "b", since = 0),
                ),
            ),
        )
        assertEquals(listOf("a" to "2h", "b" to "2d"), rows.map { it.sessionId to it.elapsed })
    }

    @Test
    fun emptyUrlBecomesNull() {
        val row = buildWidgetRows(SessionsResponse(now = 0, sessions = listOf(session(url = "")))).single()
        assertNull(row.url)
    }

    @Test
    fun subtitleJoinsMachineAndName() {
        fun row(machine: String?, name: String?) =
            WidgetRow("s", SessionState.Idle, "t", name = name, machine = machine, elapsed = "now", url = null)
        assertEquals("MacBook · 通知の実装", row("MacBook", "通知の実装").subtitle)
        assertEquals("MacBook", row("MacBook", null).subtitle)
        assertEquals("通知の実装", row(null, "通知の実装").subtitle)
        assertNull(row(null, null).subtitle)
    }

    @Test
    fun emptySessions() {
        assertEquals(emptyList<WidgetRow>(), buildWidgetRows(SessionsResponse(now = 0, sessions = emptyList())))
    }
}

class StateSummaryTest {
    private fun row(state: SessionState) =
        WidgetRow(sessionId = "s", state = state, title = "t", name = null, machine = null, elapsed = "1m", url = null)

    @Test
    fun countsRowsPerState() {
        val rows = listOf(row(SessionState.Working), row(SessionState.Idle), row(SessionState.Working), row(SessionState.Waiting))
        assertEquals(StateSummary(working = 2, waiting = 1, idle = 1), summarize(rows))
    }

    @Test
    fun emptyIsAllZero() {
        assertEquals(StateSummary(0, 0, 0), summarize(emptyList()))
    }

    @Test
    fun labelsAreShortAndFixedWidth() {
        assertEquals(listOf("RUN ", "WAIT", "IDLE"), SessionState.entries.map { stateLabel(it) })
    }

    @Test
    fun syncTimeIsHoursAndMinutes() {
        assertEquals("09:05", formatClock(hour = 9, minute = 5))
        assertEquals("--:--", formatSyncTime(0L))
    }
}

