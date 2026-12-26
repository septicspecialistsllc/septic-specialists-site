package com.septicspecialistsllc.team

import android.Manifest
import android.content.pm.ApplicationInfo
import android.nfc.NfcAdapter
import android.os.Build
import android.provider.Settings
import android.webkit.CookieManager
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.stripe.stripeterminal.Terminal
import com.stripe.stripeterminal.external.Surcharging
import com.stripe.stripeterminal.external.callable.Callback
import com.stripe.stripeterminal.external.callable.Cancelable
import com.stripe.stripeterminal.external.callable.ConnectionTokenCallback
import com.stripe.stripeterminal.external.callable.ConnectionTokenProvider
import com.stripe.stripeterminal.external.callable.DiscoveryListener
import com.stripe.stripeterminal.external.callable.PaymentIntentCallback
import com.stripe.stripeterminal.external.callable.ReaderCallback
import com.stripe.stripeterminal.external.callable.TapToPayReaderListener
import com.stripe.stripeterminal.external.callable.TerminalListener
import com.stripe.stripeterminal.external.models.CollectPaymentIntentConfiguration
import com.stripe.stripeterminal.external.models.ConfirmPaymentIntentConfiguration
import com.stripe.stripeterminal.external.models.ConnectionConfiguration.TapToPayConnectionConfiguration
import com.stripe.stripeterminal.external.models.ConnectionTokenException
import com.stripe.stripeterminal.external.models.DiscoveryConfiguration.TapToPayDiscoveryConfiguration
import com.stripe.stripeterminal.external.models.LocaleConfig
import com.stripe.stripeterminal.external.models.PaymentIntent
import com.stripe.stripeterminal.external.models.Reader
import com.stripe.stripeterminal.external.models.SurchargeConfiguration
import com.stripe.stripeterminal.external.models.SurchargeConsent
import com.stripe.stripeterminal.external.models.SurchargeConsentCollection
import com.stripe.stripeterminal.external.models.TapUseCase
import com.stripe.stripeterminal.external.models.TerminalErrorCode
import com.stripe.stripeterminal.external.models.TerminalException
import com.stripe.stripeterminal.log.LogLevel
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

/**
 * Takes a card payment by tapping it on this phone. The page side is crm/pay.js; the amounts, the fee and the record
 * of the payment all come from worker/tap.js. This only runs Stripe's reader.
 */
@CapacitorPlugin(
    name = "TapToPay",
    permissions = [Permission(alias = "location", strings = [Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION])],
)
class TapToPayPlugin : Plugin() {
    private class Told(val code: String, message: String) : Exception(message)

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var busy = false
    private var mode = ""      // the Stripe account side (test or live) the reader is connected to
    private var location = ""

    private val debuggable get() = context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0

    override fun handleOnDestroy() { scope.cancel() }

    @PluginMethod
    fun support(call: PluginCall) {
        val nfc = NfcAdapter.getDefaultAdapter(context)
        val developer = Settings.Global.getInt(context.contentResolver, Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 0) != 0
        // A test copy of the app uses Stripe's pretend reader, which needs no card hardware.
        val reason = when {
            Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU -> "This phone's Android is too old for card taps (it needs Android 13 or newer)."
            debuggable -> ""
            nfc == null -> "This phone can't read cards."
            !nfc.isEnabled -> "Turn on NFC in this phone's settings to take card taps."
            developer -> "Turn off Developer options in this phone's settings. Stripe doesn't allow card taps while they're on."
            else -> ""
        }
        call.resolve(JSObject().put("supported", reason.isEmpty()).put("reason", reason).put("simulated", debuggable))
    }

    @PluginMethod
    fun pay(call: PluginCall) {
        if (getPermissionState("location") != PermissionState.GRANTED && !roughLocation()) return requestPermissionForAlias("location", call, "afterLocation")
        start(call)
    }

    @PermissionCallback
    private fun afterLocation(call: PluginCall) {
        if (getPermissionState("location") == PermissionState.GRANTED || roughLocation()) start(call)
        else call.reject("Stripe needs to know where a card is taken. Allow location for Septic Team in this phone's settings.", "location")
    }

    // "Approximate" is enough for Stripe, but Capacitor only reports a pair of permissions as granted when both are.
    private fun roughLocation() = context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == android.content.pm.PackageManager.PERMISSION_GRANTED

    private fun start(call: PluginCall) {
        if (busy) return call.reject("A payment is already open on this phone.", "busy")
        busy = true
        scope.launch {
            try {
                run(call)
                call.resolve()
            } catch (e: Told) {
                call.reject(e.message, e.code)
            } catch (e: TerminalException) {
                val canceled = e.errorCode == TerminalErrorCode.CANCELED || e.errorCode == TerminalErrorCode.CANCELED_BY_READER
                call.reject(words(e), if (canceled) "canceled" else "stripe")
            } catch (e: Exception) {
                call.reject("The card reader on this phone didn't start. Try again.", "failed", e)
            } finally {
                busy = false
            }
        }
    }

    private suspend fun run(call: PluginCall) {
        val secret = call.getString("clientSecret") ?: throw Told("failed", "The payment didn't start. Close this and try again.")
        val where = call.getString("location").orEmpty()
        val wantMode = call.getString("mode").orEmpty()
        if (debuggable && wantMode != "test") throw Told("failed", "This is the test copy of the app, so it can't take real cards.")

        val terminal = terminal()
        if (terminal.connectedReader != null && (mode != wantMode || location != where)) done { terminal.disconnectReader(it) }
        if (mode != wantMode) terminal.clearCachedCredentials()
        if (terminal.connectedReader == null) {
            withTimeoutOrNull(60_000) { connect(terminal, where) } ?: throw Told("failed", "The card reader on this phone took too long to start. Check your signal and try again.")
            mode = wantMode
            location = where
        }

        val notice = call.getString("notice").orEmpty()
        val intent = payment { terminal.retrievePaymentIntent(secret, it) }
        val collect = CollectPaymentIntentConfiguration.Builder()
        if (notice.isNotEmpty()) collect.updatePaymentIntent(true).setSurchargeNotice(notice)
        val tapped = payment { terminal.collectPaymentMethod(intent, it, collect.build()) }

        // Nothing is charged yet. Stripe allows 30 seconds from the tap to here, so don't wait long for the fee.
        val fee = if (notice.isEmpty()) 0L else withTimeoutOrNull(15_000) {
            post("/api/crm/jobs/${call.getString("jobId")}/tap/quote", JSONObject().put("id", call.getString("id"))).getLong("fee")
        } ?: throw Told("failed", "The signal dropped before the card was charged. Nothing was charged. Try again.")
        confirm(terminal, tapped, fee)
    }

    @OptIn(Surcharging::class)
    private suspend fun confirm(terminal: Terminal, intent: PaymentIntent, fee: Long) {
        val how = ConfirmPaymentIntentConfiguration.Builder()
        if (fee > 0) {
            // The customer sees the exact fee and says yes or no before anything is charged.
            val consent = SurchargeConsent.Builder(SurchargeConsentCollection.ENABLED).setNotice("This is a credit card, so a card processing fee is added.").build()
            how.setSurcharge(SurchargeConfiguration.Builder(fee).setConsent(consent).build())
        }
        payment { terminal.confirmPaymentIntent(intent, it, how.build()) }
    }

    private fun terminal(): Terminal {
        if (!Terminal.isInitialized()) {
            Terminal.init(context.applicationContext, LogLevel.ERROR, tokens, object : TerminalListener {}, null, LocaleConfig.CardLanguagePreferenceIfAvailable)
        }
        return Terminal.getInstance()
    }

    private suspend fun connect(terminal: Terminal, where: String) {
        val found = CompletableDeferred<Reader>()
        val search: Cancelable = terminal.discoverReaders(
            TapToPayDiscoveryConfiguration(isSimulated = debuggable),
            object : DiscoveryListener {
                override fun onUpdateDiscoveredReaders(readers: List<Reader>) { readers.firstOrNull()?.let { found.complete(it) } }
            },
            object : Callback {
                override fun onSuccess() {}
                override fun onFailure(e: TerminalException) { found.completeExceptionally(e) }
            },
        )
        val reader = try { found.await() } catch (e: kotlinx.coroutines.CancellationException) {
            search.cancel(object : Callback { override fun onSuccess() {}; override fun onFailure(e: TerminalException) {} })
            throw e
        }
        val ready = CompletableDeferred<Reader>()
        terminal.connectReader(
            reader,
            TapToPayConnectionConfiguration(useCase = TapUseCase.Pay(where), autoReconnectOnUnexpectedDisconnect = true, tapToPayReaderListener = object : TapToPayReaderListener {}),
            object : ReaderCallback {
                override fun onSuccess(reader: Reader) { ready.complete(reader) }
                override fun onFailure(e: TerminalException) { ready.completeExceptionally(e) }
            },
        )
        ready.await()
    }

    private suspend fun payment(go: (PaymentIntentCallback) -> Unit): PaymentIntent {
        val answer = CompletableDeferred<PaymentIntent>()
        go(object : PaymentIntentCallback {
            override fun onSuccess(paymentIntent: PaymentIntent) { answer.complete(paymentIntent) }
            override fun onFailure(e: TerminalException) { answer.completeExceptionally(e) }
        })
        return answer.await()
    }

    private suspend fun done(go: (Callback) -> Unit) {
        val answer = CompletableDeferred<Unit>()
        go(object : Callback {
            override fun onSuccess() { answer.complete(Unit) }
            override fun onFailure(e: TerminalException) { answer.completeExceptionally(e) }
        })
        answer.await()
    }

    private val tokens = object : ConnectionTokenProvider {
        override fun fetchConnectionToken(callback: ConnectionTokenCallback) {
            scope.launch {
                try { callback.onSuccess(post("/api/crm/tap/token", JSONObject()).getString("secret")) }
                catch (e: Exception) { callback.onFailure(ConnectionTokenException(e.message ?: "No connection", e)) }
            }
        }
    }

    /** Calls our own server with the login the portal already has. Only ever the address the app is built to open. */
    private suspend fun post(path: String, body: JSONObject): JSONObject {
        val home = URL(bridge.serverUrl)
        val origin = "${home.protocol}://${home.authority}"
        val cookie = CookieManager.getInstance().getCookie(origin).orEmpty()
        return withContext(Dispatchers.IO) {
            val c = URL(origin + path).openConnection() as HttpURLConnection
            try {
                c.requestMethod = "POST"
                c.connectTimeout = 12_000
                c.readTimeout = 12_000
                c.instanceFollowRedirects = false
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.setRequestProperty("Cookie", cookie)
                c.outputStream.use { it.write(body.toString().toByteArray()) }
                val ok = c.responseCode in 200..299
                val text = (if (ok) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
                val answer = try { JSONObject(text) } catch (e: Exception) { JSONObject() }
                if (!ok) throw Told("failed", answer.optString("error", "The portal didn't answer. Check your signal and try again."))
                answer
            } finally { c.disconnect() }
        }
    }

    private fun words(e: TerminalException): String = when (e.errorCode) {
        TerminalErrorCode.CANCELED, TerminalErrorCode.CANCELED_BY_READER -> "Canceled."
        TerminalErrorCode.DECLINED_BY_STRIPE_API, TerminalErrorCode.DECLINED_BY_READER -> "The card was declined. Try another card."
        TerminalErrorCode.STRIPE_API_CONNECTION_ERROR -> "No signal. Check your connection and try again."
        else -> e.errorMessage
    }
}
