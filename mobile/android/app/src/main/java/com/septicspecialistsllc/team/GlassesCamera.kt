package com.septicspecialistsllc.team

import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.graphics.ImageFormat
import android.graphics.Rect
import android.graphics.YuvImage
import android.util.Log
import com.meta.wearable.dat.camera.Camera
import com.meta.wearable.dat.camera.addCamera
import com.meta.wearable.dat.camera.types.PhotoData
import com.meta.wearable.dat.camera.types.StreamConfiguration
import com.meta.wearable.dat.camera.types.StreamState
import com.meta.wearable.dat.camera.types.VideoFrame
import com.meta.wearable.dat.camera.types.VideoQuality
import com.meta.wearable.dat.core.Wearables
import com.meta.wearable.dat.core.selectors.AutoDeviceSelector
import com.meta.wearable.dat.core.session.DeviceSession
import com.meta.wearable.dat.core.session.DeviceSessionState
import com.meta.wearable.dat.core.types.DeviceSessionError
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

class GlassesException(message: String) : Exception(message)

/** The camera on a pair of Meta glasses: one session with a live picture, and full photos on request. */
class GlassesCamera(private val onFrame: (ByteArray) -> Unit, private val onStopped: (String) -> Unit) {
    companion object {
        private const val TAG = "Glasses"
        private const val FRAME_GAP_MS = 120L
        private var ready = false

        /** Starts Meta's toolkit the first time someone uses glasses, so nobody else is asked for Bluetooth. */
        @Synchronized
        fun prepare(context: Context) {
            if (ready) return
            Wearables.initialize(context.applicationContext).onFailure { error, _ -> Log.w(TAG, "initialize: ${error.description}") }
            ready = true
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val frameThread = Dispatchers.Default.limitedParallelism(1)
    private var session: DeviceSession? = null
    private var camera: Camera? = null
    private var jobs = SupervisorJob()
    private var lastFrame = 0L
    private var lastProblem: String? = null
    private var running = false

    /** [allowed] checks (and if needed asks for) the glasses' own camera permission once they're connected. */
    suspend fun start(allowed: suspend () -> Boolean) {
        stop()
        val mine = SupervisorJob().also { jobs = it }
        try {
            val problem = CompletableDeferred<String>()
            var made: DeviceSession? = null
            var why = ""
            Wearables.createSession(AutoDeviceSelector()).onSuccess { made = it }.onFailure { error, _ -> why = error.description }
            val s = made ?: throw GlassesException(why)
            session = s
            scope.launch(mine) {
                s.errors.collect { error ->
                    if (error == DeviceSessionError.DWA_OUT_OF_STU_RANGE) return@collect // only a reminder to update
                    lastProblem = error.description
                    problem.complete(error.description)
                }
            }
            s.start()
            orFail(problem, 25_000, "The glasses didn't connect. Put them on and try again.") {
                s.state.first { it == DeviceSessionState.STARTED }
            }
            if (!allowed()) throw GlassesException("Allow the camera in the Meta AI app to take photos with the glasses.")
            if (session !== s) throw GlassesException("The glasses camera was closed.")

            var cam: Camera? = null
            s.addCamera(StreamConfiguration(videoQuality = VideoQuality.HIGH, frameRate = 15))
                .onSuccess { cam = it }.onFailure { error, _ -> why = error.description }
            val c = cam ?: throw GlassesException(why)
            camera = c
            scope.launch(mine) {
                c.stream.errorStream.collect { error ->
                    Log.w(TAG, "stream: ${error.description}")
                    lastProblem = error.description
                }
            }
            scope.launch(mine + frameThread) { c.stream.videoStream.collect { frame -> send(frame) } }
            c.stream.start().onFailure { error, _ -> problem.complete(error.description) }
            orFail(problem, 25_000, "The glasses camera didn't start. Try again.") {
                c.stream.state.first { it == StreamState.STREAMING }
            }
            running = true
            scope.launch(mine) {
                c.stream.state.first { it == StreamState.STOPPED || it == StreamState.CLOSED }
                if (running) {
                    val message = lastProblem ?: "The glasses camera stopped."
                    stop()
                    onStopped(message)
                }
            }
        } catch (e: Exception) {
            if (jobs === mine) stop()
            throw e
        }
    }

    private suspend fun orFail(problem: CompletableDeferred<String>, ms: Long, late: String, wait: suspend () -> Unit) {
        val waiting = scope.launch(jobs) { wait() }
        val failed = withTimeoutOrNull(ms) {
            select<String> {
                problem.onAwait { it }
                waiting.onJoin { "" }
            }
        }
        waiting.cancel()
        if (failed == null) throw GlassesException(lastProblem ?: late)
        if (failed.isNotEmpty()) throw GlassesException(failed)
    }

    suspend fun photo(): ByteArray {
        val c = camera ?: throw GlassesException("The glasses camera is off.")
        var shot: PhotoData? = null
        var why = "The photo didn't come through. Try again."
        c.stream.capturePhoto().onSuccess { shot = it }.onFailure { error, _ -> why = error.description }
        val got = shot ?: throw GlassesException(why)
        return withContext(Dispatchers.Default) {
            val bitmap = when (got) {
                is PhotoData.Bitmap -> got.bitmap
                is PhotoData.HEIC -> ImageDecoder.decodeBitmap(ImageDecoder.createSource(got.data)) { d, _, _ -> // turns it upright too
                    d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                }
            }
            ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray()
        }
    }

    fun stop() {
        running = false
        jobs.cancelChildren()
        jobs.cancel()
        lastProblem = null
        camera?.stop()
        camera = null
        session?.stop()
        session = null
    }

    private fun send(frame: VideoFrame) {
        val now = android.os.SystemClock.elapsedRealtime()
        if (frame.isCompressed || now - lastFrame < FRAME_GAP_MS) return
        lastFrame = now
        try {
            onFrame(jpeg(frame))
        } catch (e: Exception) {
            Log.w(TAG, "frame skipped", e)
        }
    }

    /** The toolkit hands over planar YUV (all Y, then U, then V). Android's JPEG writer wants V and U interleaved. */
    private fun jpeg(frame: VideoFrame): ByteArray {
        val w = frame.width
        val h = frame.height
        val size = w * h
        val quarter = size / 4
        val source = frame.buffer.duplicate()
        val yuv = ByteArray(size * 3 / 2)
        source.get(yuv)
        val out = ByteArray(yuv.size)
        System.arraycopy(yuv, 0, out, 0, size)
        for (i in 0 until quarter) {
            out[size + i * 2] = yuv[size + quarter + i]
            out[size + i * 2 + 1] = yuv[size + i]
        }
        val stream = ByteArrayOutputStream()
        YuvImage(out, ImageFormat.NV21, w, h, null).compressToJpeg(Rect(0, 0, w, h), 60, stream)
        return stream.toByteArray()
    }
}
