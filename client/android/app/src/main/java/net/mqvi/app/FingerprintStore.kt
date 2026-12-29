package net.mqvi.app

import java.io.File
import java.io.IOException

/**
 * Remembers the fingerprints of files that were read once, so that the next search reads only new ones.
 *
 * A file counts as the same while its size and time stay the same. Losing the store costs one more reading, no more.
 * Not safe for several threads at once.
 */
class FingerprintStore(private val file: File) {

    private companion object {
        val PRINT = Regex("[0-9a-f]{64}")
    }

    private var known: MutableMap<String, String>? = null

    /** The file as one line names it. Null when it cannot be told from a changed one, or does not fit a line. */
    private fun keyOf(entry: FolderEntry): String? =
        if (entry.modified <= 0 || entry.id.any { it == '\n' || it == '\r' }) null else "${entry.size} ${entry.modified} ${entry.id}"

    private fun load(): MutableMap<String, String> {
        known?.let { return it }
        val read = HashMap<String, String>()
        try {
            if (file.exists()) file.forEachLine { line ->
                val print = line.substringBefore(' ')
                if (PRINT.matches(print) && line.length > print.length) read[line.substring(print.length + 1)] = print
            }
        } catch (e: IOException) {
            read.clear()
        }
        known = read
        return read
    }

    fun get(entry: FolderEntry): String? = keyOf(entry)?.let { load()[it] }

    /** Written as they come: a search that is left half way has not read for nothing. */
    fun add(prints: List<Pair<FolderEntry, String>>) {
        val held = load()
        val lines = StringBuilder()
        for ((entry, print) in prints) {
            val key = keyOf(entry) ?: continue
            if (held.put(key, print) != print) lines.append(print).append(' ').append(key).append('\n')
        }
        // The line before may have been cut off.
        if (lines.isNotEmpty()) write { file.appendText("\n$lines") }
    }

    /** Forgets files that are gone. */
    fun keepOnly(entries: List<FolderEntry>) {
        val held = load()
        if (!held.keys.retainAll(entries.mapNotNullTo(HashSet()) { keyOf(it) })) return
        write { file.writeText(held.entries.joinToString("") { (key, print) -> "$print $key\n" }) }
    }

    fun clear() {
        known = HashMap()
        file.delete()
    }

    /** A full disk only means that the files are read again. */
    private fun write(body: () -> Unit) {
        try {
            body()
        } catch (e: IOException) {
            file.delete()
        }
    }
}
