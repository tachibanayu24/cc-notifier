package com.tachibanayu24.ccnotifier.widget

import com.tachibanayu24.ccnotifier.data.UsageAccount
import com.tachibanayu24.ccnotifier.data.UsageJson
import com.tachibanayu24.ccnotifier.data.UsageResponse
import com.tachibanayu24.ccnotifier.data.UsageWindow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class UsageRowsTest {
    private val now = 1_800_000_000_000L
    private val hour = 3_600_000L
    private val day = 24 * hour

    private fun rows(vararg windows: UsageWindow, plan: String? = "Max") =
        buildUsageRows(UsageResponse(now, listOf(UsageAccount("claude", plan, windows.toList()))))

    @Test
    fun buildsAccountAndWindow() {
        val got = rows(UsageWindow("7d", "Fable", 41.4, now + 5 * day + 10 * hour)).single()
        assertEquals("CLAUDE", got.title)
        assertEquals("Max", got.plan)
        val w = got.windows.single()
        assertEquals("7d Fable", w.label)
        assertEquals(41, w.percent)
        assertEquals("5d10h", w.remaining)
        assertEquals(UsageLevel.Normal, w.level)
    }

    @Test
    fun wholeAccountWindowHasNoScopeInLabel() {
        assertEquals("5h", rows(UsageWindow("5h", null, 3.0)).single().windows.single().label)
    }

    @Test
    fun gaugeFillsInProportionAndShowsAtLeastOneCellWhenUsed() {
        assertEquals(0, gaugeFilled(0, 16))
        assertEquals(1, gaugeFilled(1, 16))
        assertEquals(8, gaugeFilled(50, 16))
        assertEquals(16, gaugeFilled(100, 16))
        assertEquals(16, gaugeFilled(140, 16))
    }

    @Test
    fun gaugeGetsMoreCellsOnAWiderWidget() {
        assertEquals(20, gaugeCells(180f))
        assertEquals(32, gaugeCells(250f))
        assertEquals(8, gaugeCells(60f))
    }

    @Test
    fun levelRisesNearTheLimit() {
        assertEquals(UsageLevel.Normal, usageLevel(69.9))
        assertEquals(UsageLevel.High, usageLevel(70.0))
        assertEquals(UsageLevel.Critical, usageLevel(90.0))
    }

    @Test
    fun remainingIsCoarse() {
        assertEquals("12m", formatRemaining(12 * 60_000L))
        assertEquals("4h59", formatRemaining(4 * hour + 59 * 60_000L))
        assertEquals("5d02h", formatRemaining(5 * day + 2 * hour))
        assertEquals("0m", formatRemaining(-5))
    }

    @Test
    fun unknownResetHasNoRemainingNorForecast() {
        val w = rows(UsageWindow("7d", null, 50.0, null)).single().windows.single()
        assertNull(w.remaining)
        assertNull(w.forecast)
    }

    @Test
    fun forecastShowsOnlyWhenTheLimitWouldBeExceeded() {
        // 7 日の枠で 2 日たって 40% なら、このままだと 140%
        assertEquals(140, forecast(UsageWindow("7d", null, 40.0, now + 5 * day), now))
        // 2 日たって 20% なら 70% で収まる
        assertNull(forecast(UsageWindow("7d", null, 20.0, now + 5 * day), now))
    }

    @Test
    fun forecastIsHiddenRightAfterTheWindowStarts() {
        assertNull(forecast(UsageWindow("7d", null, 10.0, now + 7 * day - hour), now))
    }

    @Test
    fun spanIsReadFromTheLabel() {
        assertEquals(5 * hour, spanMs("5h"))
        assertEquals(7 * day, spanMs("7d"))
        assertNull(spanMs("weekly"))
    }

    @Test
    fun parsesBackendResponse() {
        val res = UsageJson.parse(
            """{"now":1,"updated_at":null,"accounts":[{"name":"codex","plan":null,"windows":[{"label":"5h","scope":null,"used":0,"resets_at":null}],"extras":[{"label":"credits","value":"62,274"}]}]}""",
        )
        assertEquals("codex", res.accounts.single().name)
        assertEquals("62,274", res.accounts.single().extras.single().value)
    }
}
