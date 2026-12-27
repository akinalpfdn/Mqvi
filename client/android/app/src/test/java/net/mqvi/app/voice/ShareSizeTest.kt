package net.mqvi.app.voice

import org.junit.Assert.assertEquals
import org.junit.Test

class ShareSizeTest {
    @Test fun shouldKeepTheScreensShapeAtTheChosenSize() {
        assertEquals(ShareSize(1560, 720), ShareSize.of(1080, 2340, 720))
        assertEquals("held sideways", ShareSize(1560, 720), ShareSize.of(2340, 1080, 720))
        assertEquals(ShareSize(2340, 1080), ShareSize.of(1440, 3120, 1080))
    }

    @Test fun shouldNeverEnlargeTheScreen() {
        assertEquals(ShareSize(1600, 720), ShareSize.of(720, 1600, 1080))
    }

    @Test fun shouldGiveTheEncoderEvenSizes() {
        assertEquals(ShareSize(1598, 720), ShareSize.of(1081, 2400, 720))
        assertEquals(ShareSize(1598, 718), ShareSize.of(719, 1599, 720))
    }
}
