package com.pharma.employee.pharma_employee_app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.BitmapFactory
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class ApkUpdateDownloadService : Service() {

    companion object {
        const val CHANNEL_ID = "pharma_apk_updater_channel"
        const val NOTIFICATION_ID = 88051
        const val PREFS_NAME = "pharma_apk_updater_prefs"

        const val EXTRA_URL = "download_url"
        const val EXTRA_VERSION_CODE = "version_code"
        const val EXTRA_VERSION_NAME = "version_name"
        const val EXTRA_SHA256 = "sha256"
        const val EXTRA_FILE_SIZE = "file_size"

        private val isDownloading = AtomicBoolean(false)
        @Volatile
        var progressListener: ((Map<String, Any?>) -> Unit)? = null

        fun getSavedStatus(context: Context): Map<String, Any?> {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val apkPath = prefs.getString("apkPath", "") ?: ""
            val status = prefs.getString("status", "idle") ?: "idle"
            val downloadedBytes = prefs.getLong("downloadedBytes", 0L)
            val totalBytes = prefs.getLong("totalBytes", 0L)
            val versionCode = prefs.getInt("versionCode", 0)
            val versionName = prefs.getString("versionName", "") ?: ""
            val error = prefs.getString("error", null)

            val apkExists = apkPath.isNotEmpty() && File(apkPath).exists()
            val resolvedStatus = if (status == "completed" && !apkExists) "idle" else status
            val percent = if (totalBytes > 0) ((downloadedBytes * 100.0) / totalBytes).toInt().coerceIn(0, 100) else 0

            return mapOf(
                "status" to resolvedStatus,
                "versionCode" to versionCode,
                "versionName" to versionName,
                "downloadedBytes" to downloadedBytes,
                "totalBytes" to totalBytes,
                "percent" to percent,
                "apkPath" to (if (apkExists) apkPath else ""),
                "error" to error
            )
        }
    }

    private val executor = Executors.newSingleThreadExecutor()
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val url = intent?.getStringExtra(EXTRA_URL) ?: ""
        val versionCode = intent?.getIntExtra(EXTRA_VERSION_CODE, 0) ?: 0
        val versionName = intent?.getStringExtra(EXTRA_VERSION_NAME) ?: ""
        val expectedSha = intent?.getStringExtra(EXTRA_SHA256) ?: ""
        val expectedSize = intent?.getLongExtra(EXTRA_FILE_SIZE, 0L) ?: 0L

        if (url.isBlank() || versionCode <= 0) {
            stopSelf()
            return START_NOT_STICKY
        }

        val notif = buildNotification("جاري تجهيز تحميل التحديث v$versionName...", 0, true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(NOTIFICATION_ID, notif)
        }

        if (isDownloading.compareAndSet(false, true)) {
            executor.execute {
                try {
                    acquireWakeLock()
                    performResumableDownload(url, versionCode, versionName, expectedSha, expectedSize)
                } finally {
                    releaseWakeLock()
                    isDownloading.set(false)
                }
            }
        }

        return START_STICKY
    }

    private fun performResumableDownload(
        urlStr: String,
        versionCode: Int,
        versionName: String,
        expectedSha: String,
        expectedSize: Long
    ) {
        val updatesDir = File(getExternalFilesDir("updates") ?: filesDir, "").apply {
            if (!exists()) mkdirs()
        }
        val finalApk = File(updatesDir, "update_v$versionCode.apk")
        val partFile = File(updatesDir, "update_v$versionCode.apk.part")

        if (finalApk.exists() && finalApk.length() > 0) {
            if (expectedSha.isBlank() || verifySha256(finalApk, expectedSha)) {
                saveAndEmit("completed", versionCode, versionName, finalApk.length(), finalApk.length(), finalApk.absolutePath, null)
                updateNotification("التحديث جاهز للتثبيت v$versionName", 100, false)
                stopForeground(STOP_FOREGROUND_DETACH)
                stopSelf()
                return
            } else {
                finalApk.delete()
            }
        }

        var existingBytes = if (partFile.exists()) partFile.length() else 0L
        var conn: HttpURLConnection? = null
        try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                connectTimeout = 20000
                readTimeout = 30000
                instanceFollowRedirects = true
                if (existingBytes > 0L) {
                    setRequestProperty("Range", "bytes=$existingBytes-")
                }
            }
            conn.connect()
            val code = conn.responseCode

            val appendMode: Boolean
            val totalBytes: Long
            when (code) {
                HttpURLConnection.HTTP_PARTIAL -> {
                    appendMode = true
                    val contentLen = conn.getHeaderField("Content-Length")?.toLongOrNull() ?: 0L
                    totalBytes = if (contentLen > 0) existingBytes + contentLen else expectedSize
                }
                HttpURLConnection.HTTP_OK -> {
                    appendMode = false
                    existingBytes = 0L
                    val contentLen = conn.getHeaderField("Content-Length")?.toLongOrNull() ?: 0L
                    totalBytes = if (contentLen > 0) contentLen else expectedSize
                }
                416 -> {
                    // Range past end or complete
                    appendMode = false
                    existingBytes = 0L
                    partFile.delete()
                    conn.disconnect()
                    performResumableDownload(urlStr, versionCode, versionName, expectedSha, expectedSize)
                    return
                }
                else -> {
                    throw IllegalStateException("HTTP error $code")
                }
            }

            var downloaded = existingBytes
            saveAndEmit("downloading", versionCode, versionName, downloaded, totalBytes, "", null)

            conn.inputStream.use { input ->
                FileOutputStream(partFile, appendMode).use { output ->
                    val buffer = ByteArray(32 * 1024)
                    var lastEmitTime = 0L
                    while (true) {
                        val read = input.read(buffer)
                        if (read == -1) break
                        output.write(buffer, 0, read)
                        downloaded += read
                        val now = System.currentTimeMillis()
                        if (now - lastEmitTime >= 400L) {
                            lastEmitTime = now
                            val pct = if (totalBytes > 0) ((downloaded * 100) / totalBytes).toInt().coerceIn(0, 100) else 0
                            saveAndEmit("downloading", versionCode, versionName, downloaded, totalBytes, "", null)
                            updateNotification("جاري تحميل التحديث v$versionName ($pct%)", pct, false)
                        }
                    }
                    output.flush()
                }
            }

            if (expectedSha.isNotBlank() && !verifySha256(partFile, expectedSha)) {
                partFile.delete()
                throw SecurityException("SHA-256 verification failed")
            }

            if (finalApk.exists()) finalApk.delete()
            if (!partFile.renameTo(finalApk)) {
                partFile.copyTo(finalApk, overwrite = true)
                partFile.delete()
            }

            // تنظيف النسخ الأقدم فقط داخل مجلد التحديثات
            updatesDir.listFiles()?.forEach { f ->
                if (f.name != finalApk.name && (f.name.endsWith(".apk") || f.name.endsWith(".part"))) {
                    f.delete()
                }
            }

            val finalLen = finalApk.length()
            saveAndEmit("completed", versionCode, versionName, finalLen, finalLen, finalApk.absolutePath, null)
            updateNotification("اكتمل تحميل التحديث v$versionName — اضغط للتثبيت", 100, false)
            stopForeground(STOP_FOREGROUND_DETACH)
            stopSelf()
        } catch (e: Exception) {
            saveAndEmit("paused", versionCode, versionName, existingBytes, expectedSize, "", e.message)
            updateNotification("تم إيقاف التحميل مؤقتاً — سيتم الاستكمال لاحقاً", 0, false)
            stopForeground(STOP_FOREGROUND_DETACH)
            stopSelf()
        } finally {
            conn?.disconnect()
        }
    }

    private fun saveAndEmit(
        status: String,
        versionCode: Int,
        versionName: String,
        downloadedBytes: Long,
        totalBytes: Long,
        apkPath: String,
        error: String?
    ) {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit()
            .putString("status", status)
            .putInt("versionCode", versionCode)
            .putString("versionName", versionName)
            .putLong("downloadedBytes", downloadedBytes)
            .putLong("totalBytes", totalBytes)
            .putString("apkPath", apkPath)
            .putString("error", error)
            .apply()

        val percent = if (totalBytes > 0) ((downloadedBytes * 100.0) / totalBytes).toInt().coerceIn(0, 100) else 0
        progressListener?.invoke(
            mapOf(
                "status" to status,
                "versionCode" to versionCode,
                "versionName" to versionName,
                "downloadedBytes" to downloadedBytes,
                "totalBytes" to totalBytes,
                "percent" to percent,
                "apkPath" to apkPath,
                "error" to error
            )
        )
    }

    private fun verifySha256(file: File, expectedHex: String): Boolean {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(16 * 1024)
            while (true) {
                val r = input.read(buf)
                if (r == -1) break
                digest.update(buf, 0, r)
            }
        }
        val hex = digest.digest().joinToString("") { "%02x".format(it) }
        return hex.equals(expectedHex.trim(), ignoreCase = true)
    }

    private fun acquireWakeLock() {
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PharmaApp:ApkUpdaterWakeLock").apply {
            acquire(20 * 60 * 1000L)
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {}
        wakeLock = null
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val ch = NotificationChannel(
                CHANNEL_ID,
                "تحديثات التطبيق بالخلفية",
                NotificationManager.IMPORTANCE_LOW
            )
            mgr.createNotificationChannel(ch)
        }
    }

    private fun buildNotification(text: String, progress: Int, indeterminate: Boolean): Notification {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or
            (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        val pi = PendingIntent.getActivity(this, 0, launchIntent, pendingFlags)

        val largeLogo = try {
            BitmapFactory.decodeResource(resources, R.drawable.ic_launcher_foreground)
        } catch (_: Exception) {
            null
        }

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_pharma)
            .apply { if (largeLogo != null) setLargeIcon(largeLogo) }
            .setContentTitle("تحديث بوابة الموظف الذكية")
            .setContentText(text)
            .setOngoing(indeterminate || progress < 100)
            .setOnlyAlertOnce(true)
            .setProgress(100, progress, indeterminate)
            .setContentIntent(pi)
            .build()
    }

    private fun updateNotification(text: String, progress: Int, indeterminate: Boolean) {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        mgr.notify(NOTIFICATION_ID, buildNotification(text, progress, indeterminate))
    }

    override fun onDestroy() {
        releaseWakeLock()
        executor.shutdownNow()
        super.onDestroy()
    }
}
