package com.pharma.employee.pharma_employee_app

import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import androidx.core.content.FileProvider
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.util.HashMap

class MainActivity : FlutterActivity() {
    private val CHANNEL = "com.pharma.employee/package_installer"

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, CHANNEL).setMethodCallHandler { call, result ->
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

                        // حذف الملف القديم إن وجد لمنع التضارب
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

                        val downloadId = downloadManager.enqueue(request)
                        result.success(downloadId)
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
                        val query = DownloadManager.Query().setFilterById(downloadId)
                        val cursor = downloadManager.query(query)

                        if (cursor != null && cursor.moveToFirst()) {
                            val statusCol = cursor.getColumnIndex(DownloadManager.COLUMN_STATUS)
                            val status = if (statusCol != -1) cursor.getInt(statusCol) else -1
                            val bytesDownloadedCol = cursor.getColumnIndex(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)
                            val bytesDownloaded = if (bytesDownloadedCol != -1) cursor.getLong(bytesDownloadedCol) else 0L
                            val bytesTotalCol = cursor.getColumnIndex(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)
                            val bytesTotal = if (bytesTotalCol != -1) cursor.getLong(bytesTotalCol) else 0L

                            val resMap = HashMap<String, Any>()
                            resMap["bytesDownloaded"] = bytesDownloaded
                            resMap["bytesTotal"] = bytesTotal

                            when (status) {
                                DownloadManager.STATUS_SUCCESSFUL -> {
                                    resMap["status"] = "successful"
                                    val destDir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
                                    val destFile = if (destDir != null) File(destDir, fileName) else null
                                    if (destFile != null && destFile.exists()) {
                                        resMap["filePath"] = destFile.absolutePath
                                    } else {
                                        val uriCol = cursor.getColumnIndex(DownloadManager.COLUMN_LOCAL_URI)
                                        val localUri = if (uriCol != -1) cursor.getString(uriCol) else ""
                                        resMap["filePath"] = localUri
                                    }
                                }
                                DownloadManager.STATUS_RUNNING -> resMap["status"] = "running"
                                DownloadManager.STATUS_PAUSED -> resMap["status"] = "paused"
                                DownloadManager.STATUS_PENDING -> resMap["status"] = "pending"
                                DownloadManager.STATUS_FAILED -> {
                                    resMap["status"] = "failed"
                                    val reasonCol = cursor.getColumnIndex(DownloadManager.COLUMN_REASON)
                                    val reason = if (reasonCol != -1) cursor.getInt(reasonCol) else -1
                                    resMap["reason"] = reason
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
                        } catch (e: Exception) {
                            result.success(false)
                        }
                    } else {
                        result.success(false)
                    }
                }
                "installApk" -> {
                    val filePath = call.argument<String>("filePath")
                    if (filePath.isNullOrEmpty()) {
                        result.error("INVALID_PATH", "مسار ملف APK غير صالح", null)
                        return@setMethodCallHandler
                    }
                    try {
                        val file = File(filePath)
                        if (!file.exists()) {
                            result.error("FILE_NOT_FOUND", "ملف APK غير موجود على هذا المسار", null)
                            return@setMethodCallHandler
                        }
                        val context = applicationContext
                        val contentUri = FileProvider.getUriForFile(
                            context,
                            "${context.packageName}.fileprovider",
                            file
                        )
                        val installIntent = Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(contentUri, "application/vnd.android.package-archive")
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }

                        // Explicitly grant URI read permission to all matching package installer handlers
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
                            val targetPackage = resolveInfo.activityInfo.packageName
                            grantUriPermission(targetPackage, contentUri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }

                        startActivity(installIntent)
                        result.success(true)
                    } catch (e: Exception) {
                        result.error("INSTALL_FAILED", e.localizedMessage, e.message)
                    }
                }
                else -> result.notImplemented()
            }
        }
    }
}
