import Capacitor
import MWDATCamera
import MWDATCore
import UIKit

private struct GlassesError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

/// Meta's toolkit, started the first time someone uses glasses so nobody else is asked for Bluetooth.
@MainActor
enum GlassesKit {
    private static var ready = false

    static func prepare() throws {
        if ready { return }
        try Wearables.configure()
        ready = true
    }

    /// The Meta AI app comes back to septicteam:// after connecting or allowing the camera.
    static func handle(_ url: URL) -> Bool {
        guard URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.contains(where: { $0.name == "metaWearablesAction" }) == true else { return false }
        Task { @MainActor in
            do {
                try prepare()
                _ = try await Wearables.shared.handleUrl(url)
            } catch { CAPLog.print("Glasses link: \(error)") }
        }
        return true
    }
}

/// Lets the portal's pages send one picture at a time, no faster than the page can draw them.
private final class FrameGate: @unchecked Sendable {
    private let lock = NSLock()
    private var last: CFTimeInterval = 0

    func open() -> Bool {
        lock.lock(); defer { lock.unlock() }
        let now = CACurrentMediaTime()
        if now - last < 0.12 { return false }
        last = now
        return true
    }
}

/// Lets the team portal's pages use Meta glasses. The page side is portal/glasses.js.
@objc(MetaGlassesPlugin)
class MetaGlassesPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "MetaGlassesPlugin"
    let jsName = "MetaGlasses"
    let pluginMethods: [CAPPluginMethod] = ["status", "connect", "disconnect", "start", "photo", "stop"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    @MainActor private var selector: AutoDeviceSelector?
    @MainActor private var device: DeviceIdentifier?
    @MainActor private var session: DeviceSession?
    @MainActor private var camera: MWDATCamera.Camera?
    @MainActor private var tokens = ListenerTokenBag()
    @MainActor private var run = 0 // goes up each time the camera starts or stops, so late answers are ignored
    @MainActor private var running = false
    @MainActor private var live = false
    @MainActor private var askingMeta = false // the Meta AI app is in front for a moment
    @MainActor private var problem: String?
    @MainActor private var waitingPhoto: CheckedContinuation<Data, Error>?

    override func load() {
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.session != nil, !self.askingMeta else { return }
                self.off()
                self.notifyListeners("stopped", data: ["message": "The glasses camera turns off when you leave the app."])
            }
        }
    }

    @MainActor private func prepare() throws {
        try GlassesKit.prepare()
        guard selector == nil else { return }
        let picked = AutoDeviceSelector(wearables: Wearables.shared)
        selector = picked
        Task { @MainActor [weak self] in
            for await id in picked.activeDeviceStream() {
                guard let self else { return }
                self.device = id
                self.notifyListeners("device", data: self.state())
            }
        }
        Task { @MainActor [weak self] in
            for await _ in Wearables.shared.registrationStateStream() {
                guard let self else { return }
                self.notifyListeners("device", data: self.state())
            }
        }
    }

    @MainActor private func state() -> [String: Any] {
        let about = device.flatMap { Wearables.shared.deviceForIdentifier($0) }
        return [
            "registered": Wearables.shared.registrationState == .registered,
            "connected": device != nil,
            "name": about?.nameOrId() ?? "",
        ]
    }

    /// Waits for something to become true, checking a few times a second.
    @MainActor private func wait(_ seconds: Double, for ready: @MainActor () -> Bool) async throws -> Bool {
        let end = CACurrentMediaTime() + seconds
        while CACurrentMediaTime() < end {
            if ready() { return true }
            try await Task.sleep(nanoseconds: 150_000_000)
        }
        return ready()
    }

    /// Runs the work on the main thread and answers the page with its result or its error.
    private func answer(_ call: CAPPluginCall, _ work: @escaping @MainActor (MetaGlassesPlugin) async throws -> [String: Any]) {
        Task { @MainActor in
            do { call.resolve(try await work(self)) } catch { call.reject(error.localizedDescription) }
        }
    }

    @objc func status(_ call: CAPPluginCall) {
        answer(call) { me in
            try me.prepare()
            _ = try await me.wait(2) { me.device != nil }
            return me.state()
        }
    }

    @objc func connect(_ call: CAPPluginCall) {
        answer(call) { me in
            try me.prepare()
            if Wearables.shared.registrationState != .registered {
                try await Wearables.shared.startRegistration()
                guard try await me.wait(180, for: { Wearables.shared.registrationState == .registered }) else {
                    throw GlassesError("The Meta AI app didn't finish connecting. Try again.")
                }
            }
            _ = try await me.wait(8) { me.device != nil }
            return me.state()
        }
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        answer(call) { me in
            me.off()
            try me.prepare()
            if Wearables.shared.registrationState == .registered {
                try await Wearables.shared.startUnregistration()
                _ = try await me.wait(60) { Wearables.shared.registrationState != .registered }
            }
            return me.state()
        }
    }

    @objc func start(_ call: CAPPluginCall) {
        answer(call) { me in
            me.off()
            let mine = me.run
            do {
                try await me.begin(mine)
                UIApplication.shared.isIdleTimerDisabled = true
                return [:]
            } catch {
                if me.run == mine { me.off() }
                throw error
            }
        }
    }

    @MainActor private func begin(_ mine: Int) async throws {
        try prepare()
        guard let selector else { throw GlassesError("Connect the glasses first.") }
        let made = try Wearables.shared.createSession(deviceSelector: selector)
        session = made
        made.errorPublisher.listen { [weak self] error in
            let text = error.localizedDescription
            Task { @MainActor in if self?.run == mine { self?.problem = text } }
        }.store(in: tokens)
        try made.start()
        let connected = try await wait(25) { made.state == .started || made.state == .stopped || self.run != mine }
        try still(mine)
        guard connected, made.state == .started else { throw GlassesError(problem ?? "The glasses didn't connect. Put them on and try again.") }

        if try await Wearables.shared.checkPermissionStatus(.camera) != .granted {
            askingMeta = true
            defer { askingMeta = false }
            guard try await Wearables.shared.requestPermission(.camera) == .granted else {
                throw GlassesError("Allow the camera in the Meta AI app to take photos with the glasses.")
            }
        }
        try still(mine)

        guard let added = try made.addCamera(config: StreamConfiguration(videoCodec: .raw, resolution: .high, frameRate: 15)) else {
            throw GlassesError("The glasses camera didn't start. Try again.")
        }
        camera = added
        problem = nil
        let gate = FrameGate()
        added.stream.videoFramePublisher.listen { [weak self] frame in
            guard gate.open(), let jpeg = frame.makeUIImage()?.jpegData(compressionQuality: 0.6) else { return }
            self?.notifyListeners("frame", data: ["data": jpeg.base64EncodedString()])
        }.store(in: tokens)
        added.stream.photoDataPublisher.listen { [weak self] photo in
            let data = photo.data
            Task { @MainActor in self?.photoCame(.success(data)) }
        }.store(in: tokens)
        added.stream.errorPublisher.listen { [weak self] error in
            let text = error.localizedDescription
            Task { @MainActor in
                guard let self, self.run == mine else { return }
                self.problem = text
                self.photoCame(.failure(GlassesError(text)))
            }
        }.store(in: tokens)
        added.stream.statePublisher.listen { [weak self] state in
            Task { @MainActor in
                guard let self, self.run == mine else { return }
                if state == .streaming { self.live = true }
                if state == .stopped, self.running {
                    let message = self.problem ?? "The glasses camera stopped."
                    self.off()
                    self.notifyListeners("stopped", data: ["message": message])
                }
            }
        }.store(in: tokens)
        added.stream.start()
        let started = try await wait(30) { self.live || self.problem != nil || self.run != mine }
        try still(mine)
        guard started, live else { throw GlassesError(problem ?? "The glasses camera didn't start. Try again.") }
        problem = nil
        running = true
    }

    @MainActor private func still(_ mine: Int) throws {
        if run != mine { throw GlassesError("The glasses camera was closed.") }
    }

    @MainActor private func photoCame(_ result: Result<Data, Error>) {
        guard let waiting = waitingPhoto else { return }
        waitingPhoto = nil
        waiting.resume(with: result)
    }

    @objc func photo(_ call: CAPPluginCall) {
        answer(call) { me in
            guard let camera = me.camera, me.running else { throw GlassesError("The glasses camera is off.") }
            guard me.waitingPhoto == nil else { throw GlassesError("Still taking the last photo.") }
            let data: Data = try await withCheckedThrowingContinuation { waiting in
                me.waitingPhoto = waiting
                if !camera.stream.capturePhoto(format: .jpeg) {
                    me.photoCame(.failure(GlassesError("The photo didn't come through. Try again.")))
                }
            }
            return ["data": data.base64EncodedString(), "type": "image/jpeg"]
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        answer(call) { me in
            me.off()
            return [:]
        }
    }

    @MainActor private func off() {
        run += 1
        running = false
        live = false
        tokens.clear()
        photoCame(.failure(GlassesError("The glasses camera is off.")))
        camera?.stop()
        camera = nil
        session?.stop()
        session = nil
        problem = nil
        UIApplication.shared.isIdleTimerDisabled = false
    }
}

/// The app's one screen, with the glasses added to what the portal's pages can use.
class PortalViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(MetaGlassesPlugin())
    }
}
