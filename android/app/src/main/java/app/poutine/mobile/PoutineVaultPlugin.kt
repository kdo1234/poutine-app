package app.poutine.mobile

import android.annotation.SuppressLint
import android.os.Build
import android.provider.Settings
import android.util.Base64
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.time.Instant
import java.time.format.DateTimeFormatter

/**
 * Android implementation of the PoutineVault Capacitor plugin.
 *
 * Mirrors the iOS plugin's JS contract (ios/PoutinePlugins/.../PoutineVaultPlugin.swift)
 * for the vault filesystem surface only: bootstrap, vault root, device identity,
 * file read/write/append/delete/move, file listings, and the derived vault index.
 * All paths received from JS are RELATIVE to the vault root (the TS adapter's
 * `_rel()` guarantees this). Git, sync, backup, and archive methods are
 * deliberately absent on Android for the read-mostly MVP — the JS layer reports
 * `gitBackendAvailable: false` and degrades those capabilities.
 */
@CapacitorPlugin(name = "PoutineVault")
class PoutineVaultPlugin : Plugin() {

  private val vaultRoot: File
    get() = File(context.filesDir, "PoutineVault")

  // MARK: - Bootstrap / identity

  @PluginMethod
  fun bootstrap(call: PluginCall) {
    try {
      val root = vaultRoot
      val existed = root.isDirectory
      for (dir in REQUIRED_FOLDERS) {
        File(root, dir).mkdirs()
      }
      if (!root.isDirectory) {
        call.reject("Failed to create vault root")
        return
      }
      val result = JSObject()
      result.put("status", if (existed) "ready" else "createdWithoutGit")
      result.put("repoPath", root.absolutePath)
      result.put("gitBackendAvailable", false)
      call.resolve(result)
    } catch (error: Exception) {
      call.reject(error.message ?: "bootstrap failed")
    }
  }

  @PluginMethod
  fun chooseVault(call: PluginCall) {
    // No vault picker on Android yet — single fixed vault in the app files dir.
    val result = JSObject()
    result.put("path", JSONObject.NULL)
    call.resolve(result)
  }

  @PluginMethod
  fun getVaultRoot(call: PluginCall) {
    val result = JSObject()
    result.put("path", vaultRoot.absolutePath)
    call.resolve(result)
  }

  @PluginMethod
  fun getWindowIdentity(call: PluginCall) {
    val result = JSObject()
    result.put("windowId", "android-main")
    result.put("platform", "android")
    call.resolve(result)
  }

  @PluginMethod
  fun getDeviceKind(call: PluginCall) {
    val result = JSObject()
    result.put("kind", deviceKind())
    call.resolve(result)
  }

  @SuppressLint("HardwareIds")
  @PluginMethod
  fun getDeviceInfo(call: PluginCall) {
    val androidId = Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID) ?: ""
    val model = Build.MODEL ?: "Android"
    val result = JSObject()
    result.put("kind", deviceKind())
    result.put("deviceId", androidId)
    result.put("name", model)
    result.put("modelName", model)
    result.put("systemName", "Android")
    result.put("systemVersion", Build.VERSION.RELEASE ?: "")
    result.put("displayName", model)
    call.resolve(result)
  }

  // MARK: - File I/O

  @PluginMethod
  fun readFile(call: PluginCall) {
    val file = fileForCall(call, "path") ?: return
    try {
      val result = JSObject()
      result.put("content", file.readText(Charsets.UTF_8))
      call.resolve(result)
    } catch (error: Exception) {
      call.reject(error.message ?: "readFile failed")
    }
  }

  /** A bounded read (shared/contracts/runtime-debug-log/policy.json): the newest maxBytes, from the first whole line. */
  @PluginMethod
  fun readFileTail(call: PluginCall) {
    val file = fileForCall(call, "path") ?: return
    val maxBytes = call.getInt("maxBytes")
    if (maxBytes == null || maxBytes < 0) {
      call.reject("path and maxBytes are required")
      return
    }
    try {
      val result = JSObject()
      RandomAccessFile(file, "r").use { handle ->
        val size = handle.length()
        if (size <= maxBytes) {
          val bytes = ByteArray(size.toInt())
          handle.readFully(bytes)
          result.put("content", String(bytes, Charsets.UTF_8))
          result.put("truncated", false)
        } else {
          val bytes = ByteArray(maxBytes + 1)
          handle.seek(size - maxBytes - 1)
          handle.readFully(bytes)
          val lineBreak = bytes.indexOf('\n'.code.toByte())
          result.put("content", if (lineBreak < 0) "" else String(bytes, lineBreak + 1, bytes.size - lineBreak - 1, Charsets.UTF_8))
          result.put("truncated", true)
        }
      }
      call.resolve(result)
    } catch (error: Exception) {
      call.reject(error.message ?: "readFileTail failed")
    }
  }

  @PluginMethod
  fun readBinaryFile(call: PluginCall) {
    val file = fileForCall(call, "path") ?: return
    try {
      val result = JSObject()
      result.put("data", Base64.encodeToString(file.readBytes(), Base64.NO_WRAP))
      call.resolve(result)
    } catch (error: Exception) {
      call.reject(error.message ?: "readBinaryFile failed")
    }
  }

  /** A stat, not a byte read (E5-4). Absent resolves exists false. A directory rejects. */
  @PluginMethod
  fun fileExists(call: PluginCall) {
    val file = fileForCall(call, "path") ?: return
    try {
      if (!file.exists()) {
        val result = JSObject()
        result.put("exists", false)
        call.resolve(result)
        return
      }
      if (!file.isFile) {
        call.reject("Not a regular file.")
        return
      }
      val result = JSObject()
      result.put("exists", true)
      call.resolve(result)
    } catch (error: Exception) {
      call.reject(error.message ?: "fileExists failed")
    }
  }

  @PluginMethod
  fun writeFile(call: PluginCall) {
    val file = fileForCall(call, "path") ?: return
    val content = call.getString("content")
    if (content == null) {
      call.reject("content is required")
      return
    }
    try {
      writeAtomically(file) { it.writeText(content, Charsets.UTF_8) }
      call.resolve(okResult())
    } catch (error: Exception) {
      call.reject(error.message ?: "writeFile failed")
    }
  }

  @PluginMethod
  fun writeBinaryFile(call: PluginCall) {
    val file = fileForCall(call, "path") ?: return
    val data = call.getString("data")
    if (data == null) {
      call.reject("data (base64) is required")
      return
    }
    try {
      val bytes = Base64.decode(data, Base64.DEFAULT)
      writeAtomically(file) { it.writeBytes(bytes) }
      call.resolve(okResult())
    } catch (error: Exception) {
      call.reject(error.message ?: "writeBinaryFile failed")
    }
  }

  @PluginMethod
  fun appendFile(call: PluginCall) {
    val file = fileForCall(call, "path") ?: return
    val content = call.getString("content")
    if (content == null) {
      call.reject("content is required")
      return
    }
    try {
      file.parentFile?.mkdirs()
      file.appendText(content, Charsets.UTF_8)
      call.resolve(okResult())
    } catch (error: Exception) {
      call.reject(error.message ?: "appendFile failed")
    }
  }

  @PluginMethod
  fun deleteFile(call: PluginCall) {
    val file = fileForCall(call, "path") ?: return
    try {
      if (file.exists() && !file.deleteRecursively()) {
        call.reject("Failed to delete ${call.getString("path")}")
        return
      }
      call.resolve(okResult())
    } catch (error: Exception) {
      call.reject(error.message ?: "deleteFile failed")
    }
  }

  @PluginMethod
  fun moveFile(call: PluginCall) {
    val from = fileForCall(call, "fromPath") ?: return
    val to = fileForCall(call, "toPath") ?: return
    try {
      if (!from.exists()) {
        call.reject("Source does not exist: ${call.getString("fromPath")}")
        return
      }
      to.parentFile?.mkdirs()
      if (!from.renameTo(to)) {
        from.copyRecursively(to, overwrite = true)
        from.deleteRecursively()
      }
      call.resolve(okResult())
    } catch (error: Exception) {
      call.reject(error.message ?: "moveFile failed")
    }
  }

  // MARK: - Listings

  @PluginMethod
  fun listFiles(call: PluginCall) {
    try {
      call.resolve(filesResult(listAllFiles()))
    } catch (error: Exception) {
      call.reject(error.message ?: "listFiles failed")
    }
  }

  @PluginMethod
  fun listMarkdown(call: PluginCall) {
    try {
      call.resolve(
        filesResult(
          listIn(
            directories = listOf("task", "note", "project", "person", "transcript", "document", "paper", "settings"),
            extensions = setOf("yaml", "md", "toml"),
          )
        )
      )
    } catch (error: Exception) {
      call.reject(error.message ?: "listMarkdown failed")
    }
  }

  @PluginMethod
  fun listChatFiles(call: PluginCall) {
    try {
      call.resolve(filesResult(listIn(directories = listOf("chat"), extensions = setOf("json"))))
    } catch (error: Exception) {
      call.reject(error.message ?: "listChatFiles failed")
    }
  }

  // The derived index is not the plugin's: the device index (READ-6) has no Android owner yet
  // (iOS: DeviceIndexOwner; desktop: the index service), so this host serves no index reads.

  // MARK: - Helpers

  private fun deviceKind(): String {
    val smallestWidthDp = context.resources.configuration.smallestScreenWidthDp
    return if (smallestWidthDp >= 600) "ipad" else "iphone"
  }

  /**
   * Resolve a vault-relative path from the call, rejecting the call and
   * returning null when the path is missing or escapes the vault root.
   */
  private fun fileForCall(call: PluginCall, key: String): File? {
    val relative = call.getString(key)
    if (relative.isNullOrEmpty()) {
      call.reject("$key is required")
      return null
    }
    val root = vaultRoot
    val file = File(root, relative)
    val rootPath = root.canonicalPath
    val filePath = file.canonicalPath
    if (filePath != rootPath && !filePath.startsWith("$rootPath/")) {
      call.reject("Path \"$relative\" is outside the vault root")
      return null
    }
    return file
  }

  private fun writeAtomically(target: File, write: (File) -> Unit) {
    target.parentFile?.mkdirs()
    val temp = File(target.parentFile, "${target.name}.tmp-${System.nanoTime()}")
    try {
      write(temp)
      if (!temp.renameTo(target)) {
        target.delete()
        if (!temp.renameTo(target)) throw IllegalStateException("Failed to move temp file into place for ${target.name}")
      }
    } finally {
      if (temp.exists()) temp.delete()
    }
  }

  private fun okResult(): JSObject {
    val result = JSObject()
    result.put("ok", true)
    return result
  }

  private fun filesResult(files: List<JSObject>): JSObject {
    val array = JSArray()
    for (file in files) array.put(file)
    val result = JSObject()
    result.put("files", array)
    return result
  }

  private fun fileEntry(root: File, file: File): JSObject {
    val entry = JSObject()
    entry.put("path", file.absolutePath.removePrefix(root.absolutePath + "/"))
    entry.put("updatedAt", DateTimeFormatter.ISO_INSTANT.format(Instant.ofEpochMilli(file.lastModified())))
    return entry
  }

  private fun listAllFiles(): List<JSObject> {
    val root = vaultRoot
    if (!root.isDirectory) return emptyList()
    return root.walkTopDown()
      .onEnter { dir -> dir.name != ".git" }
      .filter { it.isFile }
      .map { fileEntry(root, it) }
      .toList()
  }

  private fun listIn(directories: List<String>, extensions: Set<String>): List<JSObject> {
    val root = vaultRoot
    val results = mutableListOf<JSObject>()
    for (dir in directories) {
      val dirFile = File(root, dir)
      if (!dirFile.isDirectory) continue
      dirFile.walkTopDown()
        .filter { it.isFile && !it.name.startsWith(".") && extensions.contains(it.extension) }
        .forEach { results.add(fileEntry(root, it)) }
    }
    return results
  }

  companion object {
    /** Folder layout mirrors the iOS mobile bootstrap (docs/mobile-ios-architecture.md). */
    private val REQUIRED_FOLDERS = listOf(
      "task",
      "note",
      "note/assets",
      "project",
      "person",
      "chat",
      "transcript",
      "document",
      "paper",
      "settings",
      ".poutine",
    )
  }
}
