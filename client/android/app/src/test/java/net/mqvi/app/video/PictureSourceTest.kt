package net.mqvi.app.video

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

class PictureSourceTest {
    private fun tile(id: String, area: Float, share: Boolean = false) =
        PictureSource(id, share, NativeVideoSurface.Feed(Any(), {}, {}, { true }), 1280, 720, area, null)

    @Test fun watchedShareWinsAndUnwatchedShareNeverReplacesCamera() {
        val camera = tile("peer", 500f)
        val share = tile("peer", 100f, share = true)
        val sources = listOf(camera, share, tile("me", 900f), tile("other", 800f, true))
        assertSame(share, PictureSource.choose(sources, "me") { it == "peer" })
        assertSame(camera, PictureSource.choose(sources, "me") { false })
    }

    @Test fun noLocalPreviewOrInvisibleVideo() {
        assertNull(PictureSource.choose(listOf(tile("me", 50f), tile("me", 50f, true),
            tile("hidden", 0f), tile("not-watching", 100f, true)), "me") { it == "me" })
        assertNull(PictureSource.choose(emptyList(), "me") { true })
    }

    @Test fun largestCameraWinsWithStableTies() {
        val best = tile("b", 30f)
        val grid = listOf(tile("a", 30f), best, tile("c", 20f))
        assertSame(best, PictureSource.choose(grid, "me") { false })
        assertSame(best, PictureSource.choose(grid.reversed(), "me") { false })
    }

    @Test fun windowFollowsVideoWithinAndroidLimits() {
        val camera = tile("peer", 500f)
        assertEquals(1280 to 720, camera.aspect)
        assertEquals(720 to 1280, camera.copy(width = 720, height = 1280).aspect)
        assertEquals(239 to 100, camera.copy(width = 4000).aspect)
        assertEquals(100 to 239, camera.copy(height = 4000).aspect)
    }

    @Test fun pinnedShareDoesNotFollowAnIdentityAcrossRoomsOrAfterStopWatching() {
        val pinned = tile("peer", 100f, true)
        assertTrue(pinned.matches("me", pinned.feed, true))
        assertFalse(pinned.matches("me", pinned.feed, false))
        assertFalse(pinned.matches("me", null, true))
        assertFalse(pinned.matches("me", tile("peer", 100f, true).feed, true))
        assertFalse(pinned.matches("peer", pinned.feed, true))
    }
}
