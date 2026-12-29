package net.mqvi.app

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class FingerprintStoreTest {
    @get:Rule val folder = TemporaryFolder()
    private val file by lazy { File(folder.root, "prints") }
    private val print = "a".repeat(64)
    private val other = "b".repeat(64)

    private fun entry(id: String, size: Long = 10, modified: Long = 5) = FolderEntry(id, id, "image/webp", size, modified, false)
    private fun store() = FingerprintStore(file)

    @Test
    fun `knows a file again after a restart, whatever its name`() {
        store().add(listOf(entry("primary:My Stickers/a b.webp") to print, entry("two") to other))
        assertEquals(print, store().get(entry("primary:My Stickers/a b.webp")))
        assertEquals(other, store().get(entry("two")))
    }

    @Test
    fun `takes a file whose size or time changed for another one`() {
        val held = store()
        held.add(listOf(entry("one") to print))
        assertNull(held.get(entry("one", size = 11)))
        assertNull(held.get(entry("one", modified = 6)))
    }

    @Test
    fun `remembers nothing about a file without a time or with a line break in its name`() {
        val held = store()
        held.add(listOf(entry("one", modified = 0) to print, entry("a\nb") to print))
        assertNull(held.get(entry("one", modified = 0)))
        assertNull(held.get(entry("a\nb")))
        assertFalse(file.exists())
    }

    @Test
    fun `forgets files that are gone, and everything when asked`() {
        store().add(listOf(entry("one") to print, entry("two") to other))
        store().keepOnly(listOf(entry("two")))
        assertNull(store().get(entry("one")))
        assertEquals(other, store().get(entry("two")))
        store().clear()
        assertNull(store().get(entry("two")))
    }

    @Test
    fun `goes on after a line that was cut off or damaged`() {
        store().add(listOf(entry("one") to print))
        file.appendText("damaged\n$other 10 5")
        store().add(listOf(entry("two") to other))
        assertEquals(print, store().get(entry("one")))
        assertEquals(other, store().get(entry("two")))
    }
}
