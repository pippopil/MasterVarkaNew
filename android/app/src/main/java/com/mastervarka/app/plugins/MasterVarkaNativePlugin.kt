package com.mastervarka.app.plugins

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.PendingIntent
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.le.BluetoothLeScanner
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import java.util.concurrent.Executors

@CapacitorPlugin(name = "MasterVarkaNative")
class MasterVarkaNativePlugin : Plugin() {

    private var bleScanner: BluetoothLeScanner? = null
    private var scanCallback: ScanCallback? = null
    private var isScanningBle = false
    private val httpExecutor = Executors.newCachedThreadPool()

    @PluginMethod
    fun getHardwareStatus(call: PluginCall) {
        val context = context ?: return call.reject("No Android context")
        val powerManager = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
        val btManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        val btAdapter = btManager?.adapter

        val hasBle = context.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)
        val isBleEnabled = btAdapter?.isEnabled == true

        val canExactAlarm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            alarmManager?.canScheduleExactAlarms() ?: true
        } else {
            true
        }

        val isIgnoringBatteryOptimizations = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            powerManager?.isIgnoringBatteryOptimizations(context.packageName) ?: false
        } else {
            true
        }

        val res = JSObject()
        res.put("isNative", true)
        res.put("platform", "android")
        res.put("hasBle", hasBle)
        res.put("isBleEnabled", isBleEnabled)
        res.put("canExactAlarm", canExactAlarm)
        res.put("isIgnoringBatteryOptimizations", isIgnoringBatteryOptimizations)
        res.put("androidVersion", Build.VERSION.RELEASE)
        res.put("sdkInt", Build.VERSION.SDK_INT)
        call.resolve(res)
    }

    @PluginMethod
    fun scheduleExactAlarm(call: PluginCall) {
        val context = context ?: return call.reject("No Android context")
        val alarmId = call.getInt("alarmId") ?: return call.reject("Missing alarmId")
        val title = call.getString("title") ?: "⏰ Таймер варки"
        val body = call.getString("body") ?: "Этап варки завершен"
        val triggerTimestampMs = call.getDouble("triggerTimestampMs")?.toLong()
            ?: return call.reject("Missing triggerTimestampMs")

        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            ?: return call.reject("AlarmManager unavailable")

        val intent = Intent(context, BrewAlarmReceiver::class.java).apply {
            action = "com.mastervarka.app.ACTION_BREW_ALARM"
            putExtra("alarmId", alarmId)
            putExtra("title", title)
            putExtra("body", body)
        }

        val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        val pendingIntent = PendingIntent.getBroadcast(context, alarmId, intent, flags)

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                alarmManager.setExactAndAllowWhileIdle(
                    AlarmManager.RTC_WAKEUP,
                    triggerTimestampMs,
                    pendingIntent
                )
            } else {
                alarmManager.setExact(
                    AlarmManager.RTC_WAKEUP,
                    triggerTimestampMs,
                    pendingIntent
                )
            }

            val res = JSObject()
            res.put("success", true)
            res.put("alarmId", alarmId)
            res.put("scheduledAt", triggerTimestampMs)
            call.resolve(res)
        } catch (e: Exception) {
            call.reject("Could not schedule exact alarm: ${e.message}", e)
        }
    }

    @PluginMethod
    fun cancelAlarm(call: PluginCall) {
        val context = context ?: return call.reject("No Android context")
        val alarmId = call.getInt("alarmId") ?: return call.reject("Missing alarmId")

        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            ?: return call.reject("AlarmManager unavailable")

        val intent = Intent(context, BrewAlarmReceiver::class.java).apply {
            action = "com.mastervarka.app.ACTION_BREW_ALARM"
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        val pendingIntent = PendingIntent.getBroadcast(context, alarmId, intent, flags)

        try {
            alarmManager.cancel(pendingIntent)
            pendingIntent.cancel()
            val res = JSObject()
            res.put("success", true)
            res.put("alarmId", alarmId)
            call.resolve(res)
        } catch (e: Exception) {
            call.reject("Could not cancel alarm: ${e.message}", e)
        }
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    fun startBleHydrometerScan(call: PluginCall) {
        val context = context ?: return call.reject("No Android context")
        val btManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        val btAdapter = btManager?.adapter

        if (btAdapter == null || !btAdapter.isEnabled) {
            return call.reject("Bluetooth отключен или недоступен")
        }

        bleScanner = btAdapter.bluetoothLeScanner
        if (bleScanner == null) {
            return call.reject("BLE сканер недоступен на данном устройстве")
        }

        if (isScanningBle) {
            val res = JSObject()
            res.put("scanning", true)
            res.put("message", "Сканирование ареометров уже активно")
            return call.resolve(res)
        }

        scanCallback = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult?) {
                if (result == null) return
                val parsed = TiltBleScanner.parseScanResult(result)
                if (parsed != null) {
                    notifyListeners("bleHydrometerData", parsed)
                }
            }

            override fun onScanFailed(errorCode: Int) {
                val err = JSObject()
                err.put("errorCode", errorCode)
                notifyListeners("bleScanError", err)
            }
        }

        val settings = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .setReportDelay(0)
            .build()

        try {
            bleScanner?.startScan(null, settings, scanCallback)
            isScanningBle = true

            val res = JSObject()
            res.put("success", true)
            res.put("scanning", true)
            res.put("message", "Поиск беспроводных ареометров (Tilt / iSpindel) запущен")
            call.resolve(res)
        } catch (e: Exception) {
            call.reject("Ошибка запуска BLE сканирования: ${e.message}", e)
        }
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    fun stopBleHydrometerScan(call: PluginCall) {
        try {
            if (isScanningBle && bleScanner != null && scanCallback != null) {
                bleScanner?.stopScan(scanCallback)
            }
        } catch (_: Exception) {}
        isScanningBle = false
        scanCallback = null

        val res = JSObject()
        res.put("success", true)
        res.put("scanning", false)
        call.resolve(res)
    }

    @PluginMethod
    fun requestIgnoreBatteryOptimizations(call: PluginCall) {
        val context = context ?: return call.reject("No Android context")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                    data = Uri.parse("package:${context.packageName}")
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK
                }
                context.startActivity(intent)
                val res = JSObject()
                res.put("success", true)
                res.put("prompted", true)
                call.resolve(res)
            } catch (e: Exception) {
                // Fallback к общему меню батареи
                try {
                    val fallbackIntent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
                        flags = Intent.FLAG_ACTIVITY_NEW_TASK
                    }
                    context.startActivity(fallbackIntent)
                    val res = JSObject()
                    res.put("success", true)
                    res.put("prompted", true)
                    call.resolve(res)
                } catch (ex: Exception) {
                    call.reject("Не удалось открыть настройки батареи: ${ex.message}")
                }
            }
        } else {
            val res = JSObject()
            res.put("success", true)
            res.put("prompted", false)
            call.resolve(res)
        }
    }

    @PluginMethod
    fun vibrateHaptic(call: PluginCall) {
        val context = context ?: return call.reject("No Android context")
        val durationMs = call.getInt("durationMs") ?: 100

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vibratorManager = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                vibratorManager?.defaultVibrator?.vibrate(
                    VibrationEffect.createOneShot(durationMs.toLong(), VibrationEffect.DEFAULT_AMPLITUDE)
                )
            } else {
                @Suppress("DEPRECATION")
                val vibrator = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator?.vibrate(
                        VibrationEffect.createOneShot(durationMs.toLong(), VibrationEffect.DEFAULT_AMPLITUDE)
                    )
                } else {
                    @Suppress("DEPRECATION")
                    vibrator?.vibrate(durationMs.toLong())
                }
            }
            val res = JSObject()
            res.put("success", true)
            call.resolve(res)
        } catch (_: Exception) {
            call.resolve(JSObject().put("success", false))
        }
    }

    private fun isAllowedLocalHost(rawHost: String): Boolean {
        val host = rawHost.trim().lowercase()
        if (host.isEmpty()) return false
        if (host == "localhost" || host.endsWith(".local") || host.endsWith(".lan")) return true
        if (host.startsWith("192.168.") || host.startsWith("10.") || host.startsWith("127.") || host.startsWith("169.254.")) {
            return true
        }
        val parts = host.split(".")
        if (parts.size == 4 && parts[0] == "172") {
            val second = parts[1].toIntOrNull()
            if (second != null && second in 16..31) return true
        }
        return false
    }

    private fun isAllowedHbproHost(rawHost: String): Boolean {
        val host = rawHost.trim().lowercase()
        if (host == "hbpro.ru") return true
        if (!host.endsWith(".hbpro.ru")) return false
        val sub = host.removeSuffix(".hbpro.ru")
        return sub.isNotEmpty() && sub.all { it.isLetterOrDigit() || it == '-' }
    }

    @Suppress("DEPRECATION")
    private fun findWifiNetwork(context: Context): Network? {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return null
        val networks = try {
            cm.allNetworks
        } catch (_: Exception) {
            emptyArray()
        }

        var validatedWifi: Network? = null
        var unvalidatedWifi: Network? = null

        for (network in networks) {
            val caps = try {
                cm.getNetworkCapabilities(network)
            } catch (_: Exception) {
                null
            } ?: continue

            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                val isValidated = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
                if (!isValidated) {
                    // Точка доступа ESP8266/ESP32 (Uniholic 192.168.4.1) не имеет доступа в интернет -> приоритет!
                    unvalidatedWifi = network
                } else {
                    validatedWifi = network
                }
            }
        }

        if (unvalidatedWifi != null) return unvalidatedWifi
        if (validatedWifi != null) return validatedWifi

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val active = cm.activeNetwork
            val caps = active?.let { cm.getNetworkCapabilities(it) }
            if (caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true) {
                return active
            }
        }
        return null
    }

    /**
     * Нативный HTTP-запрос к локальному Wi-Fi контроллеру пивоварни (192.168.4.1 и др.)
     * или к облачному порталу HBPro (01.hbpro.ru).
     * Для локальных IP принудительно привязывает сокет к Wi-Fi интерфейсу;
     * для облачных хостов (*.hbpro.ru) использует обычное интернет-подключение.
     */
    @PluginMethod
    fun localHttpRequest(call: PluginCall) {
        val context = context ?: return call.reject("No Android context")
        val urlString = call.getString("url")?.trim() ?: return call.reject("Missing url")
        val method = (call.getString("method") ?: "GET").uppercase()
        val timeoutMs = (call.getInt("timeoutMs") ?: 3500).coerceIn(500, 15000)
        val requestBody = call.getString("body")
        val contentType = call.getString("contentType") ?: "application/json; charset=utf-8"

        val parsedUrl = try {
            URL(urlString)
        } catch (e: Exception) {
            return call.reject("Invalid URL: ${e.message}")
        }

        val protocol = parsedUrl.protocol.lowercase()
        if (protocol != "http" && protocol != "https") {
            return call.reject("Unsupported protocol: $protocol")
        }

        val isLocal = isAllowedLocalHost(parsedUrl.host)
        val isHbpro = isAllowedHbproHost(parsedUrl.host)
        if (!isLocal && !isHbpro) {
            return call.reject("Host is not a supported brewery address: ${parsedUrl.host}")
        }

        httpExecutor.execute {
            val startNanos = System.nanoTime()
            var connection: HttpURLConnection? = null
            val wifiNetwork = if (isLocal) findWifiNetwork(context) else null
            var usedWifi = false

            try {
                connection = if (wifiNetwork != null) {
                    usedWifi = true
                    wifiNetwork.openConnection(parsedUrl) as HttpURLConnection
                } else {
                    parsedUrl.openConnection() as HttpURLConnection
                }

                connection.requestMethod = method
                connection.connectTimeout = timeoutMs
                connection.readTimeout = timeoutMs
                connection.useCaches = false
                connection.instanceFollowRedirects = true
                connection.setRequestProperty("Accept", "*/*")
                connection.setRequestProperty("Connection", "close")

                if (requestBody != null && (method == "POST" || method == "PUT" || method == "PATCH")) {
                    connection.doOutput = true
                    connection.setRequestProperty("Content-Type", contentType)
                    OutputStreamWriter(connection.outputStream, Charsets.UTF_8).use { writer ->
                        writer.write(requestBody)
                        writer.flush()
                    }
                }

                val statusCode = connection.responseCode
                val durationMs = ((System.nanoTime() - startNanos) / 1_000_000L).toInt().coerceAtLeast(1)
                val responseContentType = (connection.contentType ?: "").lowercase()
                val isEventStream = responseContentType.contains("text/event-stream")

                val stream = try {
                    if (statusCode in 200..399) connection.inputStream else connection.errorStream
                } catch (_: Exception) {
                    null
                }

                val bodyBuilder = StringBuilder()
                if (stream != null) {
                    try {
                        BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { reader ->
                            val buffer = CharArray(1024)
                            var totalRead = 0
                            while (totalRead < 65536) {
                                val read = reader.read(buffer)
                                if (read <= 0) break
                                bodyBuilder.append(buffer, 0, read)
                                totalRead += read
                                // Для SSE-потока (EventSource) выходим сразу после получения первого полного data-фрейма
                                if (isEventStream && bodyBuilder.contains("data:") && bodyBuilder.contains("\n")) {
                                    break
                                }
                            }
                        }
                    } catch (_: SocketTimeoutException) {
                        // Если часть данных (например, SSE-фрейм) уже получена до таймаута чтения — сохраняем её
                    }
                }

                val res = JSObject()
                res.put("success", statusCode in 100..599)
                res.put("statusCode", statusCode)
                res.put("pingMs", durationMs)
                res.put("body", bodyBuilder.toString())
                res.put("usedWifiNetwork", usedWifi)
                call.resolve(res)
            } catch (e: SocketTimeoutException) {
                val res = JSObject()
                res.put("success", false)
                res.put("failureReason", "timeout")
                res.put("error", e.message ?: "Timeout")
                res.put("usedWifiNetwork", usedWifi)
                call.resolve(res)
            } catch (e: ConnectException) {
                val res = JSObject()
                res.put("success", false)
                res.put("failureReason", "unreachable")
                res.put("error", e.message ?: "Connection refused")
                res.put("usedWifiNetwork", usedWifi)
                call.resolve(res)
            } catch (e: NoRouteToHostException) {
                val res = JSObject()
                res.put("success", false)
                res.put("failureReason", "unreachable")
                res.put("error", e.message ?: "No route to host")
                res.put("usedWifiNetwork", usedWifi)
                call.resolve(res)
            } catch (e: UnknownHostException) {
                val res = JSObject()
                res.put("success", false)
                res.put("failureReason", "unreachable")
                res.put("error", e.message ?: "Unknown host")
                res.put("usedWifiNetwork", usedWifi)
                call.resolve(res)
            } catch (e: Exception) {
                val res = JSObject()
                res.put("success", false)
                res.put("failureReason", "unreachable")
                res.put("error", e.message ?: e.javaClass.simpleName)
                res.put("usedWifiNetwork", usedWifi)
                call.resolve(res)
            } finally {
                try {
                    connection?.disconnect()
                } catch (_: Exception) {}
            }
        }
    }

    override fun handleOnDestroy() {
        super.handleOnDestroy()
        try {
            if (isScanningBle && bleScanner != null && scanCallback != null) {
                bleScanner?.stopScan(scanCallback)
            }
        } catch (_: Exception) {}
        try {
            httpExecutor.shutdownNow()
        } catch (_: Exception) {}
        isScanningBle = false
        scanCallback = null
    }
}
