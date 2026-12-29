package net.mqvi.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class StickerSearchTest {
    /** Folder path to what lies in it. An id is the path. */
    private val folders = mutableMapOf<String, MutableList<FolderEntry>>()
    private val listed = mutableListOf<String>()

    private fun folder(path: String) {
        var parent = ""
        for (name in path.split("/")) {
            val id = if (parent.isEmpty()) name else "$parent/$name"
            if (parent.isNotEmpty() && folders.getValue(parent).none { it.id == id }) {
                folders.getValue(parent).add(FolderEntry(id, name, "", 0, 0, true))
            }
            folders.getOrPut(id) { mutableListOf() }
            parent = id
        }
    }

    private fun file(path: String, modified: Long = 1, size: Long = 1000 + modified, type: String = "image/webp") {
        val parent = path.substringBeforeLast("/")
        folder(parent)
        folders.getValue(parent).add(FolderEntry(path, path.substringAfterLast("/"), type, size, modified, false))
    }

    private fun search(root: String = "root", isStopped: () -> Boolean = { false }) = StickerSearch(
        children = { listed.add(it); folders[it].orEmpty() },
        isStopped = isStopped,
    ).run(root, root.substringAfterLast("/")).map { it.id }

    @Test
    fun `takes what lies in folders named after stickers, however deep, newest first`() {
        file("root/one.app/App/Media/App Stickers/a.webp", modified = 5)
        file("root/two.app/files/My STICKERS/pack/b.png", modified = 9, type = "image/png")
        file("root/one.app/App/Media/App Images/photo.webp", modified = 7)
        assertEquals(listOf("root/two.app/files/My STICKERS/pack/b.png", "root/one.app/App/Media/App Stickers/a.webp"), search())
    }

    @Test
    fun `takes every small picture only when no folder is named after stickers`() {
        file("root/saved/a.webp", modified = 2)
        file("root/b.gif", modified = 3, type = "image/gif")
        assertEquals(listOf("root/b.gif", "root/saved/a.webp"), search())
    }

    @Test
    fun `counts a folder the user chose by its own name`() {
        file("root/Stickers/a.webp")
        file("root/Stickers/backup/b.webp", modified = 2)
        assertEquals(2, search("root/Stickers").size)
    }

    @Test
    fun `leaves out other files, hidden ones, empty ones and what is too large for any sticker`() {
        file("root/Stickers/ok.webp")
        file("root/Stickers/.nomedia", type = "application/octet-stream")
        file("root/Stickers/.hidden.webp")
        file("root/.StickerThumbs/small.webp")
        file("root/Stickers/video.mp4", type = "video/mp4")
        file("root/Stickers/empty.webp", size = 0)
        file("root/Stickers/limit.webp", size = StickerSearch.MAX_BYTES, modified = 0)
        file("root/Stickers/large.webp", size = StickerSearch.MAX_BYTES + 1)
        assertEquals(listOf("root/Stickers/ok.webp", "root/Stickers/limit.webp"), search())
    }

    @Test
    fun `stops at its limits of depth and folders`() {
        val deep = (1..StickerSearch.MAX_DEPTH + 1).joinToString("/") { "d$it" }
        file("root/$deep/Stickers/far.webp")
        assertEquals(emptyList<String>(), search())
        for (i in 1..StickerSearch.MAX_FOLDERS + 50) folder("root/x$i")
        listed.clear()
        search()
        assertEquals(StickerSearch.MAX_FOLDERS, listed.size)
    }

    @Test
    fun `ends when it is stopped`() {
        for (i in 1..20) file("root/f$i/Stickers/a.webp")
        search(isStopped = { listed.size >= 3 })
        assertEquals(3, listed.size)
    }
}
