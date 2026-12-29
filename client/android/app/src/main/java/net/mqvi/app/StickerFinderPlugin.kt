package net.mqvi.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.security.MessageDigest
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * Lists the stickers other apps left in a folder of the shared storage.
 *
 * Without a storage permission: the user allows one folder in the system's own picker, and nothing outside it can be read.
 * The page never names a file; it gets addresses the search found, which open through the web view's local server.
 */
@CapacitorPlugin(name = "StickerFinder")
class StickerFinderPlugin : Plugin() {

    companion object {
        /** Where apps keep the media they share. Only where the picker opens; the user can go anywhere. */
        private const val STORAGE = "com.android.externalstorage.documents"
        private const val START = "primary:Android/media"
        private val COLUMNS = arrayOf(
            Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE,
            Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED,
        )
    }

    private val worker: ExecutorService = Executors.newSingleThreadExecutor()
    /** The search that counts; a newer one or stop() makes the running one end early. */
    private val current = AtomicInteger()

    /** The folder the user allowed, still allowed. The only read permission this app asks to keep. */
    private fun allowed(): Uri? =
        context.contentResolver.persistedUriPermissions.firstOrNull { it.isReadPermission && DocumentsContract.isTreeUri(it.uri) }?.uri

    @PluginMethod
    fun folder(call: PluginCall) {
        call.resolve(JSObject().put("allowed", allowed() != null))
    }

    @PluginMethod
    fun choose(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
            .putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildDocumentUri(STORAGE, START))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        startActivityForResult(call, intent, "chosen")
    }

    @ActivityCallback
    private fun chosen(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val tree = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || tree == null) {
            call.reject("nothing chosen", "cancelled")
            return
        }
        try {
            context.contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            releaseAll(except = tree)
            call.resolve()
        } catch (e: SecurityException) {
            call.reject("the folder cannot be kept: ${e.message}", "denied", e)
        }
    }

    @PluginMethod
    fun forget(call: PluginCall) {
        current.incrementAndGet()
        releaseAll(except = null)
        call.resolve()
    }

    private fun releaseAll(except: Uri?) {
        val resolver = context.contentResolver
        resolver.persistedUriPermissions
            .filter { it.isReadPermission && DocumentsContract.isTreeUri(it.uri) && it.uri != except }
            .forEach { resolver.releasePersistableUriPermission(it.uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        current.incrementAndGet()
        call.resolve()
    }

    @PluginMethod
    fun search(call: PluginCall) {
        val tree = allowed()
        if (tree == null) {
            call.reject("no folder is allowed", "denied")
            return
        }
        val mine = current.incrementAndGet()
        worker.execute {
            try {
                val root = DocumentsContract.getTreeDocumentId(tree)
                val search = StickerSearch({ list(tree, it) }, { fingerprint(tree, it) }, { current.get() != mine })
                val found = search.run(root, root.substringAfterLast('/').substringAfterLast(':'))
                if (current.get() != mine) {
                    call.reject("stopped", "stopped")
                    return@execute
                }
                val files = JSArray()
                for (entry in found) {
                    files.put(JSObject()
                        .put("uri", DocumentsContract.buildDocumentUriUsingTree(tree, entry.id).toString())
                        .put("size", entry.size))
                }
                call.resolve(JSObject().put("files", files))
            } catch (e: SecurityException) {
                // Taken back in the system's settings meanwhile.
                call.reject("the folder is no longer allowed", "denied", e)
            } catch (e: Exception) {
                call.reject("search failed: ${e.message}", "failed", e)
            }
        }
    }

    private fun list(tree: Uri, folder: String): List<FolderEntry> {
        val uri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, folder)
        // A folder that went away between being listed and being opened is an empty one.
        val rows = try {
            context.contentResolver.query(uri, COLUMNS, null, null, null)
        } catch (e: IllegalArgumentException) {
            null
        } ?: return emptyList()
        return rows.use {
            val entries = ArrayList<FolderEntry>(it.count)
            while (it.moveToNext()) {
                val type = it.getString(2) ?: ""
                entries.add(FolderEntry(it.getString(0), it.getString(1) ?: "", type, it.getLong(3), it.getLong(4), type == Document.MIME_TYPE_DIR))
            }
            entries
        }
    }

    private fun fingerprint(tree: Uri, id: String): String? = try {
        val digest = MessageDigest.getInstance("SHA-256")
        context.contentResolver.openInputStream(DocumentsContract.buildDocumentUriUsingTree(tree, id))?.use { input ->
            val buffer = ByteArray(16 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
            digest.digest().joinToString("") { "%02x".format(it) }
        }
    } catch (e: java.io.IOException) {
        null
    }

    override fun handleOnDestroy() {
        current.incrementAndGet()
        worker.shutdown()
    }
}
