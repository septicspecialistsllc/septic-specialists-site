package com.septicspecialistsllc.team

import android.Manifest
import android.os.Build
import android.util.Base64
import android.view.WindowManager
import androidx.activity.result.ActivityResultLauncher
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission as AppPermission
import com.getcapacitor.annotation.PermissionCallback
import com.meta.wearable.dat.core.Wearables
import com.meta.wearable.dat.core.selectors.AutoDeviceSelector
import com.meta.wearable.dat.core.types.DeviceIdentifier
import com.meta.wearable.dat.core.types.Permission
import com.meta.wearable.dat.core.types.PermissionStatus
import com.meta.wearable.dat.core.types.RegistrationState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withTimeoutOrNull

/** Lets the team portal's pages use Meta glasses. The page side is portal/glasses.js. */
@CapacitorPlugin(
    name = "MetaGlasses",
    permissions = [AppPermission(alias = "bluetooth", strings = [Manifest.permission.BLUETOOTH_CONNECT])],
)
class MetaGlassesPlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var device: DeviceIdentifier? = null
    private var watching = false
    private var askingMeta = false // the Meta AI app is in front for a moment, so don't switch the camera off
    private var starting: Job? = null
    private var answer: CompletableDeferred<Boolean>? = null
    private lateinit var askCamera: ActivityResultLauncher<Permission>

    private val glasses = GlassesCamera(
        onFrame = { jpeg -> notifyListeners("frame", JSObject().put("data", Base64.encodeToString(jpeg, Base64.NO_WRAP))) },
        onStopped = { message -> awake(false); notifyListeners("stopped", JSObject().put("message", message)) },
    )

    override fun load() {
        askCamera = bridge.registerForActivityResult(Wearables.RequestPermissionContract()) { result ->
            answer?.complete(result.getOrDefault(PermissionStatus.Denied) == PermissionStatus.Granted)
        }
    }

    private fun bluetoothAllowed() = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || getPermissionState("bluetooth") == PermissionState.GRANTED

    private fun prepare() {
        GlassesCamera.prepare(context)
        if (watching) return
        watching = true
        scope.launch {
            AutoDeviceSelector().activeDeviceFlow().collect { id ->
                device = id
                notifyListeners("device", state())
            }
        }
        scope.launch { Wearables.registrationState.collect { notifyListeners("device", state()) } }
    }

    private fun state(): JSObject {
        val about = device?.let { Wearables.devicesMetadata[it]?.value }
        return JSObject()
            .put("registered", Wearables.registrationState.value == RegistrationState.REGISTERED)
            .put("connected", device != null)
            .put("name", about?.name ?: "")
            .put("battery", about?.batteryLevel?.takeIf { it in 0..100 } ?: org.json.JSONObject.NULL)
    }

    @PluginMethod
    fun status(call: PluginCall) {
        if (!bluetoothAllowed()) return call.resolve(JSObject().put("registered", false).put("connected", false).put("name", ""))
        scope.launch {
            prepare()
            if (device == null) withTimeoutOrNull(2_000) { AutoDeviceSelector().activeDeviceFlow().first { it != null } }?.let { device = it }
            call.resolve(state())
        }
    }

    @PluginMethod
    fun connect(call: PluginCall) {
        if (bluetoothAllowed()) register(call) else requestPermissionForAlias("bluetooth", call, "bluetoothAnswer")
    }

    @PermissionCallback
    private fun bluetoothAnswer(call: PluginCall) {
        if (bluetoothAllowed()) register(call) else call.reject("Allow Nearby devices (Bluetooth) for Septic Team in your phone's settings to use the glasses.")
    }

    private fun register(call: PluginCall) = scope.launch {
        prepare()
        if (Wearables.registrationState.value != RegistrationState.REGISTERED) {
            val failed = CompletableDeferred<String>()
            val errors = launch { Wearables.registrationErrorStream.collect { failed.complete(it.description) } }
            Wearables.startRegistration(activity)
            val done = launch { Wearables.registrationState.first { it == RegistrationState.REGISTERED } }
            val why = withTimeoutOrNull(180_000) { select<String> { failed.onAwait { it }; done.onJoin { "" } } }
            errors.cancel()
            done.cancel()
            if (why == null) return@launch call.reject("The Meta AI app didn't finish connecting. Try again.")
            if (why.isNotEmpty()) return@launch call.reject(why)
        }
        withTimeoutOrNull(8_000) { AutoDeviceSelector().activeDeviceFlow().first { it != null } }?.let { device = it }
        call.resolve(state())
    }

    @PluginMethod
    fun disconnect(call: PluginCall) {
        glasses.stop()
        awake(false)
        scope.launch {
            prepare()
            if (Wearables.registrationState.value == RegistrationState.REGISTERED) {
                Wearables.startUnregistration(activity)
                withTimeoutOrNull(60_000) { Wearables.registrationState.first { it != RegistrationState.REGISTERED && it != RegistrationState.UNREGISTERING } }
            }
            call.resolve(state())
        }
    }

    @PluginMethod
    fun start(call: PluginCall) {
        starting?.cancel()
        starting = scope.launch {
            try {
                if (!bluetoothAllowed()) throw GlassesException("Connect the glasses first.")
                prepare()
                glasses.start(::cameraAllowed)
                awake(true)
                call.resolve()
            } catch (e: CancellationException) {
                call.reject("The glasses camera was closed.")
                throw e
            } catch (e: Exception) {
                call.reject(e.message ?: "The glasses camera didn't start.")
            }
        }
    }

    private suspend fun cameraAllowed(): Boolean {
        var granted = false
        Wearables.checkPermissionStatus(Permission.CAMERA).onSuccess { granted = it == PermissionStatus.Granted }
        if (granted) return true
        val wait = CompletableDeferred<Boolean>().also { answer = it }
        askingMeta = true
        try {
            askCamera.launch(Permission.CAMERA)
            return wait.await()
        } finally {
            askingMeta = false
            answer = null
        }
    }

    @PluginMethod
    fun photo(call: PluginCall) {
        scope.launch {
            try {
                call.resolve(JSObject().put("data", Base64.encodeToString(glasses.photo(), Base64.NO_WRAP)).put("type", "image/jpeg"))
            } catch (e: Exception) {
                call.reject(e.message ?: "The photo didn't come through. Try again.")
            }
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        off()
        call.resolve()
    }

    private fun off() {
        starting?.cancel()
        starting = null
        glasses.stop()
        awake(false)
    }

    // A crew member looking through the glasses isn't touching the phone, so keep it from going to sleep.
    private fun awake(on: Boolean) {
        activity?.runOnUiThread {
            if (on) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    override fun handleOnStop() {
        if (askingMeta || starting == null) return
        off()
        notifyListeners("stopped", JSObject().put("message", "The glasses camera turns off when you leave the app."))
    }

    override fun handleOnDestroy() {
        glasses.stop()
        scope.cancel()
    }
}
