package net.mqvi.app

import java.util.Locale

/** One child of a folder, as the storage provider lists it. */
data class FolderEntry(
    val id: String,
    val name: String,
    val mimeType: String,
    val size: Long,
    val modified: Long,
    val isFolder: Boolean,
)

/**
 * Finds the pictures below a folder that can be stickers.
 *
 * Which app wrote them does not matter: what lies in a folder called something with "sticker" counts. Only when there is
 * no such folder is every small picture taken, because the user then chose the folder for them.
 */
class StickerSearch(
    private val children: (folderId: String) -> List<FolderEntry>,
    /** Equal for two files with the same bytes. Asked only for files of the same size. */
    private val fingerprint: (id: String) -> String?,
    private val isStopped: () -> Boolean = { false },
) {
    companion object {
        /** Received stickers lie up to five folders below the one the user allows. */
        const val MAX_DEPTH = 7
        const val MAX_FOLDERS = 600
        const val MAX_FILES = 5_000
        /** The most the server takes; a larger file here is not a sticker. */
        const val MAX_BYTES = 1L shl 20
        private val TYPES = setOf("image/webp", "image/png", "image/gif")
    }

    private data class Folder(val id: String, val depth: Int, val isStickers: Boolean)

    /** Newest first, each picture once. */
    fun run(rootId: String, rootName: String): List<FolderEntry> {
        val stickers = mutableListOf<FolderEntry>()
        val others = mutableListOf<FolderEntry>()
        val waiting = ArrayDeque(listOf(Folder(rootId, 0, isStickerFolder(rootName))))
        var visited = 0
        while (waiting.isNotEmpty() && visited < MAX_FOLDERS && stickers.size < MAX_FILES && !isStopped()) {
            val folder = waiting.removeFirst()
            visited++
            for (entry in children(folder.id)) {
                when {
                    // Hidden ones hold an app's own small copies.
                    entry.name.startsWith(".") -> Unit
                    entry.isFolder -> if (folder.depth < MAX_DEPTH) {
                        waiting.add(Folder(entry.id, folder.depth + 1, folder.isStickers || isStickerFolder(entry.name)))
                    }
                    entry.mimeType !in TYPES || entry.size !in 1..MAX_BYTES -> Unit
                    folder.isStickers -> stickers.add(entry)
                    others.size < MAX_FILES -> others.add(entry)
                }
            }
        }
        val found = stickers.ifEmpty { others }.sortedByDescending { it.modified }.take(MAX_FILES)
        return withoutCopies(found)
    }

    private fun isStickerFolder(name: String) = name.lowercase(Locale.ROOT).contains("sticker")

    /** Reading every file to compare it would take minutes; two equal ones have the same size first. */
    private fun withoutCopies(found: List<FolderEntry>): List<FolderEntry> {
        val shared = found.groupingBy { it.size }.eachCount().filterValues { it > 1 }.keys
        val seen = mutableSetOf<String>()
        return found.filter { entry ->
            if (entry.size !in shared || isStopped()) return@filter true
            val print = fingerprint(entry.id) ?: return@filter true
            seen.add(print)
        }
    }
}
