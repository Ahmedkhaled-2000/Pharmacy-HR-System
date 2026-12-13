package com.pharma.employee.pharma_employee_app

import android.app.Activity
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.provider.Settings
import android.util.Base64
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.util.HashMap

class MainActivity : FlutterActivity() {

    private val legacyInstallerChannel = "com.pharma.employee/package_installer"
    private val updaterMethodChannel = "com.pharma.employee/updater"
    private val updaterEventChannel = "com.pharma.employee/updater_progress"
    private val docPickerChannel = "com.pharma.employee/document_picker"
    private val docPickerRequestCode = 9412
    private var pendingDocResult: MethodChannel.Result? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var eventSink: EventChannel.EventSink? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)

        // 1. Native Resumable Foreground APK Updater EventChannel + MethodChannel
        EventChannel(flutterEngine.dartExecutor.binaryMessenger, updaterEventChannel).setStreamHandler(
            object : EventChannel.StreamHandler {
                override fun onListen(arguments: Any?, events: EventChannel.EventSink?) {
                    eventSink = events
                    ApkUpdateDownloadService.progressListener = { payload ->
                        mainHandler.post { eventSink?.success(payload) }
                    }
                    events?.success(ApkUpdateDownloadService.getSavedStatus(this@MainActivity))
                }

                override fun onCancel(arguments: Any?) {
                    eventSink = null
                    ApkUpdateDownloadService.progressListener = null
                }
            }
        )

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, updaterMethodChannel).setMethodCallHandler { call, result ->
            when (call.method) {
                "startBackgroundDownload" -> {
                    val url = call.argument<String>("url") ?: ""
                    val versionCode = call.argument<Int>("versionCode") ?: 0
                    val versionName = call.argument<String>("versionName") ?: ""
                    val sha256 = call.argument<String>("sha256") ?: ""
                    val fileSize = call.argument<Number>("fileSize")?.toLong() ?: 0L

                    val svcIntent = Intent(this, ApkUpdateDownloadService::class.java).apply {
                        putExtra(ApkUpdateDownloadService.EXTRA_URL, url)
                        putExtra(ApkUpdateDownloadService.EXTRA_VERSION_CODE, versionCode)
                        putExtra(ApkUpdateDownloadService.EXTRA_VERSION_NAME, versionName)
                        putExtra(ApkUpdateDownloadService.EXTRA_SHA256, sha256)
                        putExtra(ApkUpdateDownloadService.EXTRA_FILE_SIZE, fileSize)
                    }
                    ContextCompat.startForegroundService(this, svcIntent)
                    result.success(true)
                }

                "getDownloadStatus" -> {
                    result.success(ApkUpdateDownloadService.getSavedStatus(this))
                }

                "getUpdatesDirectory" -> {
                    val dir = getExternalFilesDir("updates") ?: filesDir
                    if (!dir.exists()) dir.mkdirs()
                    result.success(dir.absolutePath)
                }

                "canRequestPackageInstalls" -> {
                    val allowed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        packageManager.canRequestPackageInstalls()
                    } else {
                        true
                    }
                    result.success(allowed)
                }

                "openInstallPermissionSettings" -> {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
                            data = Uri.parse("package:$packageName")
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        startActivity(intent)
                    }
                    result.success(true)
                }

                "installApk" -> {
                    val apkPath = call.argument<String>("apkPath") ?: ""
                    launchApkInstall(apkPath, result)
                }

                "getAppVersionInfo" -> {
                    try {
                        val pInfo = packageManager.getPackageInfo(packageName, 0)
                        val vCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                            pInfo.longVersionCode.toInt()
                        } else {
                            @Suppress("DEPRECATION")
                            pInfo.versionCode
                        }
                        result.success(
                            mapOf(
                                "versionName" to (pInfo.versionName ?: "1.2.87"),
                                "versionCode" to vCode
                            )
                        )
                    } catch (e: Exception) {
                        result.success(mapOf("versionName" to "1.2.87", "versionCode" to 70))
                    }
                }

                else -> result.notImplemented()
            }
        }

        // 2. Legacy DownloadManager + FileProvider channel kept for backward compatibility
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, legacyInstallerChannel).setMethodCallHandler { call, result ->
            when (call.method) {
                "startNativeDownload" -> {
                    val url = call.argument<String>("url")
                    if (url.isNullOrEmpty()) {
                        result.error("INVALID_URL", "رابط التحميل غير صالح", null)
                        return@setMethodCallHandler
                    }
                    val title = call.argument<String>("title") ?: "تحديث تطبيق إدارة الصيدليات"
                    val description = call.argument<String>("description") ?: "جارٍ تنزيل الحزمة في الخلفية..."
                    val fileName = call.argument<String>("fileName") ?: "pharmacy_update.apk"

                    try {
                        val downloadManager = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                        val uri = Uri.parse(url)
                        val destDir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
                        if (destDir != null) {
                            val oldFile = File(destDir, fileName)
                            if (oldFile.exists()) {
                                try { oldFile.delete() } catch (_: Exception) {}
                            }
                        }
                        val request = DownloadManager.Request(uri).apply {
                            setTitle(title)
                            setDescription(description)
                            setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                            setDestinationInExternalFilesDir(applicationContext, Environment.DIRECTORY_DOWNLOADS, fileName)
                            setAllowedOverMetered(true)
                            setAllowedOverRoaming(true)
                        }
                        result.success(downloadManager.enqueue(request))
                    } catch (e: Exception) {
                        result.error("DOWNLOAD_START_FAILED", e.localizedMessage, e.message)
                    }
                }
                "queryDownloadStatus" -> {
                    val downloadId = (call.argument<Number>("downloadId"))?.toLong()
                    if (downloadId == null) {
                        result.error("INVALID_ID", "معرف التنزيل غير صالح", null)
                        return@setMethodCallHandler
                    }
                    val fileName = call.argument<String>("fileName") ?: "pharmacy_update.apk"
                    try {
                        val downloadManager = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                        val cursor = downloadManager.query(DownloadManager.Query().setFilterById(downloadId))
                        if (cursor != null && cursor.moveToFirst()) {
                            val statusCol = cursor.getColumnIndex(DownloadManager.COLUMN_STATUS)
                            val status = if (statusCol != -1) cursor.getInt(statusCol) else -1
                            val bytesDownCol = cursor.getColumnIndex(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)
                            val bytesDown = if (bytesDownCol != -1) cursor.getLong(bytesDownCol) else 0L
                            val bytesTotCol = cursor.getColumnIndex(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)
                            val bytesTot = if (bytesTotCol != -1) cursor.getLong(bytesTotCol) else 0L
                            val resMap = HashMap<String, Any>()
                            resMap["bytesDownloaded"] = bytesDown
                            resMap["bytesTotal"] = bytesTot
                            when (status) {
                                DownloadManager.STATUS_SUCCESSFUL -> {
                                    resMap["status"] = "successful"
                                    val destDir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
                                    val destFile = if (destDir != null) File(destDir, fileName) else null
                                    resMap["filePath"] = if (destFile != null && destFile.exists()) {
                                        destFile.absolutePath
                                    } else {
                                        val uriCol = cursor.getColumnIndex(DownloadManager.COLUMN_LOCAL_URI)
                                        if (uriCol != -1) cursor.getString(uriCol) else ""
                                    }
                                }
                                DownloadManager.STATUS_RUNNING -> resMap["status"] = "running"
                                DownloadManager.STATUS_PAUSED -> resMap["status"] = "paused"
                                DownloadManager.STATUS_PENDING -> resMap["status"] = "pending"
                                DownloadManager.STATUS_FAILED -> {
                                    resMap["status"] = "failed"
                                    val reasonCol = cursor.getColumnIndex(DownloadManager.COLUMN_REASON)
                                    resMap["reason"] = if (reasonCol != -1) cursor.getInt(reasonCol) else -1
                                }
                                else -> resMap["status"] = "unknown"
                            }
                            cursor.close()
                            result.success(resMap)
                        } else {
                            cursor?.close()
                            result.error("NOT_FOUND", "لم يتم العثور على التنزيل", null)
                        }
                    } catch (e: Exception) {
                        result.error("QUERY_FAILED", e.localizedMessage, e.message)
                    }
                }
                "cancelDownload" -> {
                    val downloadId = (call.argument<Number>("downloadId"))?.toLong()
                    if (downloadId != null) {
                        try {
                            val downloadManager = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                            downloadManager.remove(downloadId)
                            result.success(true)
                        } catch (_: Exception) {
                            result.success(false)
                        }
                    } else {
                        result.success(false)
                    }
                }
                "installApk" -> {
                    val filePath = call.argument<String>("filePath") ?: ""
                    launchApkInstall(filePath, result)
                }
                else -> result.notImplemented()
            }
        }

        // 3. Native Storage Access Framework (SAF) Document Picker for PDFs & Images
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, docPickerChannel).setMethodCallHandler { call, result ->
            if (call.method == "pickDocument") {
                if (pendingDocResult != null) {
                    result.error("PICKER_BUSY", "منتقي الملفات مفتوح بالفعل", null)
                    return@setMethodCallHandler
                }
                pendingDocResult = result
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("application/pdf", "image/jpeg", "image/png", "image/webp"))
                }
                @Suppress("DEPRECATION")
                startActivityForResult(intent, docPickerRequestCode)
            } else {
                result.notImplemented()
            }
        }
    }

    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == docPickerRequestCode) {
            val res = pendingDocResult
            pendingDocResult = null
            if (res == null) return
            if (resultCode != Activity.RESULT_OK || data?.data == null) {
                res.success(null)
                return
            }
            val uri = data.data!!
            try {
                val mimeType = contentResolver.getType(uri) ?: "application/pdf"
                var fileName = "document"
                contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameIdx >= 0 && cursor.moveToFirst()) {
                        fileName = cursor.getString(nameIdx) ?: fileName
                    }
                }
                val bytes = contentResolver.openInputStream(uri)?.use { it.readBytes() }
                if (bytes == null || bytes.isEmpty()) {
                    res.error("EMPTY_FILE", "تعذر قراءة محتوى الملف", null)
                    return
                }
                if (bytes.size > 8 * 1024 * 1024) {
                    res.error("FILE_TOO_LARGE", "حجم الملف يتجاوز 8 ميجابايت", null)
                    return
                }
                val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
                res.success(mapOf(
                    "fileName" to fileName,
                    "mimeType" to mimeType,
                    "base64" to b64,
                    "sizeBytes" to bytes.size
                ))
            } catch (e: Exception) {
                res.error("PICK_ERROR", e.localizedMessage, e.message)
            }
            return
        }
        super.onActivityResult(requestCode, resultCode, data)
    }

    private fun launchApkInstall(apkPath: String, result: MethodChannel.Result) {
        if (apkPath.isEmpty()) {
            result.error("INVALID_PATH", "مسار ملف APK غير صالح", null)
            return
        }
        val apkFile = File(apkPath)
        if (!apkFile.exists()) {
            result.error("APK_NOT_FOUND", "ملف التحديث غير موجود: $apkPath", null)
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
            val settingsIntent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
                data = Uri.parse("package:$packageName")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(settingsIntent)
            result.error("PERMISSION_REQUIRED", "يرجى تفعيل إذن تثبيت التطبيقات من هذا المصدر ثم إعادة الضغط على تثبيت", null)
            return
        }
        try {
            val contentUri = FileProvider.getUriForFile(
                this,
                "$packageName.fileprovider",
                apkFile
            )
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(contentUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val resolveInfoList = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                packageManager.queryIntentActivities(
                    installIntent,
                    PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_DEFAULT_ONLY.toLong())
                )
            } else {
                @Suppress("DEPRECATION")
                packageManager.queryIntentActivities(installIntent, PackageManager.MATCH_DEFAULT_ONLY)
            }
            for (resolveInfo in resolveInfoList) {
                grantUriPermission(resolveInfo.activityInfo.packageName, contentUri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            startActivity(installIntent)
            result.success(true)
        } catch (e: Exception) {
            result.error("INSTALL_FAILED", e.localizedMessage, e.message)
        }
    }
}
