package com.septicspecialistsllc.team

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.net.Uri
import android.util.Base64
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.meta.wearable.dat.mockdevice.MockDeviceKit
import com.meta.wearable.dat.mockdevice.api.GlassesModel
import com.meta.wearable.dat.mockdevice.api.MockGlasses
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** Drives the real app, from a page's JavaScript down to the glasses, with Meta's simulated pair. */
@RunWith(AndroidJUnit4::class)
class GlassesTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val context = inst.targetContext.applicationContext
    private lateinit var pair: MockGlasses

    private fun asset(name: String): Uri {
        val f = File(context.cacheDir, name)
        inst.context.assets.open(name).use { i -> f.outputStream().use { o -> i.copyTo(o) } }
        return Uri.fromFile(f)
    }

    @Before
    fun pairGlasses() {
        for (p in listOf("BLUETOOTH_CONNECT", "CAMERA")) {
            inst.uiAutomation.grantRuntimePermission(context.packageName, "android.permission.$p")
        }
        GlassesCamera.prepare(context)
        val kit = MockDeviceKit.getInstance(context)
        kit.enable()
        pair = kit.pairGlasses(GlassesModel.RAYBAN_META).getOrThrow()
        pair.powerOn()
        pair.unfold()
        pair.don()
        pair.services.camera.setCameraFeed(asset("glasses.mp4"))
        pair.services.camera.setCapturedImage(asset("glasses.png"))
    }

    @After
    fun done() = MockDeviceKit.getInstance(context).disable()

    private fun ActivityScenario<MainActivity>.js(code: String): String {
        var out = ""
        val latch = CountDownLatch(1)
        onActivity { a -> a.bridge.webView.evaluateJavascript(code) { out = it; latch.countDown() } }
        assertTrue("page didn't answer", latch.await(20, TimeUnit.SECONDS))
        return out
    }

    private fun ActivityScenario<MainActivity>.until(what: String, code: String, seconds: Int = 45) {
        for (i in 0 until seconds * 2) {
            if (js(code) == "true") return
            Thread.sleep(500)
        }
        throw AssertionError("$what: " + js("JSON.stringify({s:window.st,e:window.er,f:window.fr&&window.fr.length,u:location.href,c:!!window.Capacitor})"))
    }

    private fun ActivityScenario<MainActivity>.picture(name: String): Bitmap {
        val length = js("window.$name.length").toInt()
        val s = StringBuilder()
        for (at in 0 until length step 200_000) s.append(js("window.$name.slice($at,${at + 200_000})").trim('"'))
        val b = Base64.decode(s.toString().replace("\\/", "/"), Base64.DEFAULT)
        return BitmapFactory.decodeByteArray(b, 0, b.size)
    }

    @Test
    fun pageGetsLivePictureAndPhoto() {
        ActivityScenario.launch(MainActivity::class.java).use { app ->
            app.until("bridge", "!!(window.Capacitor&&Capacitor.isPluginAvailable&&Capacitor.isPluginAvailable('MetaGlasses')&&document.readyState==='complete')", 90)
            Thread.sleep(2000)
            app.js("window.go=(m)=>Capacitor.nativePromise('MetaGlasses',m,{}).catch(e=>{window.er=m+': '+(e.message||e)});go('status').then(s=>{window.st=s});1")
            app.until("glasses found", "!!(window.st&&st.registered&&st.connected)")
            println("GLASSES " + JSONObject(app.js("st")))

            app.js("Capacitor.addListener('MetaGlasses','frame',f=>{window.fr=f.data;window.nf=(window.nf||0)+1});Capacitor.addListener('MetaGlasses','stopped',f=>{window.sp=f.message});go('start').then(()=>{window.on=1});1")
            app.until("live picture", "window.nf>3")
            val live = app.picture("fr")
            println("GLASSES live ${live.width}x${live.height}")
            val top = live.getPixel(live.width / 2, live.height / 4)
            val bottom = live.getPixel(live.width / 2, live.height * 3 / 4)
            assertTrue("top should be red, got ${Integer.toHexString(top)}", Color.red(top) > 180 && Color.blue(top) < 90)
            assertTrue("bottom should be blue, got ${Integer.toHexString(bottom)}", Color.blue(bottom) > 180 && Color.red(bottom) < 90)

            app.js("go('photo').then(p=>{window.ph=p&&p.data});1")
            app.until("photo", "!!window.ph")
            val photo = app.picture("ph")
            println("GLASSES photo ${photo.width}x${photo.height}")
            val mid = photo.getPixel(photo.width / 2, photo.height / 2)
            assertTrue("photo should be green, got ${Integer.toHexString(mid)}", Color.green(mid) > 180 && Color.red(mid) < 90)

            // Off, then on again, then the glasses are switched off
            app.js("window.on=0;go('stop').then(()=>go('start')).then(()=>{window.on=1});1")
            app.until("second start", "window.on===1")
            assertEquals("null", app.js("window.er||null"))
            pair.powerOff()
            app.until("page hears about it", "!!window.sp")
            println("GLASSES stopped: " + app.js("sp"))
        }
    }
}
