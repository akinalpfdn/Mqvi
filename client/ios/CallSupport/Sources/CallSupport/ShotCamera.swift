import Foundation

/// What the camera that is open can do.
struct Lens: Equatable {
    var front: Bool
    var canTurn: Bool
    var hasFlash: Bool
    var minZoom: Double
    var maxZoom: Double
}

/// A photo, or a video with its length. Upright size.
struct Shot: Equatable {
    var file: URL
    var width: Int
    var height: Int
    var durationMs: Int?
}

/// Why a recording ended.
enum Ending: String { case asked, size, storage, interrupted, failed }

@MainActor
protocol ShotCameraDevice: AnyObject {
    associatedtype Capture

    /// Throws when the camera does not open.
    func open(front: Bool) async throws -> Capture
    /// The other way, or the same way in a changed box. A recording goes on. Throws when that camera does not open.
    func turn(_ camera: Capture, front: Bool) async throws
    func free(_ camera: Capture) async
    func lens(_ camera: Capture) -> Lens
    func take(_ camera: Capture) async throws -> Shot
    /// `ended` comes once, also for a recording that ends by itself; without a shot when nothing of it can be played.
    func record(_ camera: Capture, sound: Bool, maxBytes: Int64, ended: @escaping @MainActor (Shot?, Ending) -> Void) async throws
    func stopRecording(_ camera: Capture)
    func discard(_ shot: Shot)
}

/// The camera of a call that is running or comes up.
@MainActor
protocol ShotCameraCall: AnyObject {
    func lend() async
    /// Throws when the call does not get its camera back.
    func takeBack() async throws
}

@MainActor
protocol ShotCameraListener: AnyObject {
    func onReady(_ lens: Lens)
    /// It could not be opened, or not again. Asking once more is up to the user.
    func onFailed()
    func onRecorded(_ shot: Shot?, _ ending: Ending)
}

/// The camera of the photo screen: one capture, taken from a call that has it and given back. Android has the same class
/// (shot/ShotCamera.kt).
///
/// As in OwnCamera, callers only say what they want. One loop, one step at a time, brings the camera there and reads the
/// wishes again before every step. A photo takes its turn between the steps, so nothing is closed or turned under it.
///
/// What was shot is kept unless the screen was closed. The next screen gets a camera of its own, also when the last one is
/// still held: it knows nothing of that one's zoom or recording.
@MainActor
final class ShotCamera<Device: ShotCameraDevice> {
    typealias Capture = Device.Capture
    struct NotOpen: Error {}

    private let device: Device
    private let call: ShotCameraCall
    private weak var listener: ShotCameraListener?

    private var isOpen = false
    /// Goes up when a screen closes.
    private var screen = 0
    private var lastWish = 0
    private var visible = true
    private var front = false
    private var stale = false
    private var failed: Error?

    private var held: Capture?
    /// The screen it was opened for.
    private var heldFor = 0
    private var side = false
    private var lent = false
    private var lostCall: Error?
    private var isRecording = false
    private var untilRecorded = [CheckedContinuation<Void, Never>]()
    private var running: Task<Void, Never>?

    init(device: Device, call: ShotCameraCall, listener: ShotCameraListener) {
        self.device = device
        self.call = call
        self.listener = listener
    }

    /// `admit` asks whoever has to allow it, which can take as long as the user likes, and throws when they do not. `show`
    /// comes after that. Throws when the camera cannot be opened, and when it is not wanted any more once it is allowed.
    /// Closed while the camera opens, it simply returns.
    ///
    /// `visible` comes along because nothing may be waited for before the wish is known: a close would be heard first.
    func open(front: Bool, visible: Bool, admit: @MainActor () async throws -> Void = {}, show: @MainActor () -> Void = {}) async throws {
        lastWish += 1
        let wish = lastWish
        self.visible = visible
        try await admit()
        guard wish == lastWish else { throw NotOpen() }
        isOpen = true
        show()
        self.front = front
        failed = nil
        await settle()
        if let failed { throw failed }
    }

    /// Returns when the camera is free and the call has its own back. Throws when it did not get it.
    func close() async throws {
        lastWish += 1
        screen += 1
        isOpen = false
        await settle()
        if let lost = lostCall {
            lostCall = nil
            throw lost
        }
    }

    /// The app went off the screen, or came back.
    func setVisible(_ visible: Bool) async {
        self.visible = visible
        if visible { failed = nil }
        await settle()
    }

    func turn(front: Bool) async throws {
        guard isOpen else { throw NotOpen() }
        self.front = front
        failed = nil
        await settle()
        if let failed { throw failed }
    }

    /// The picture's box changed shape.
    func reshape() {
        stale = true
        Task { await settle() }
    }

    func take() async throws -> Shot {
        let asking = screen
        let shot = try await inTurn { [self] in
            guard let held else { throw NotOpen() }
            return try await device.take(held)
        }
        if isOpen, asking == screen { return shot }
        device.discard(shot)
        throw NotOpen()
    }

    func startRecording(sound: Bool, maxBytes: Int64) async throws {
        let asking = screen
        try await inTurn { [self] in
            guard isOpen, visible, asking == screen, let held, !isRecording else { throw NotOpen() }
            isRecording = true
            do {
                try await device.record(held, sound: sound, maxBytes: maxBytes) { [weak self] in self?.recorded($0, $1) }
            } catch {
                isRecording = false
                resumeRecorded()
                throw error
            }
        }
    }

    /// The recording comes to the listener.
    func stopRecording() {
        if isRecording, let held { device.stopRecording(held) }
    }

    private func recorded(_ shot: Shot?, _ ending: Ending) {
        isRecording = false
        resumeRecorded()
        // A box that changed while it ran could not be followed.
        if stale { Task { await settle() } }
        if isOpen, heldFor == screen { listener?.onRecorded(shot, ending) } else if let shot { device.discard(shot) }
    }

    private func resumeRecorded() {
        let waiting = untilRecorded
        untilRecorded = []
        waiting.forEach { $0.resume() }
    }

    private func settle() async {
        _ = try? await inTurn { [self] in while await step() {} }
    }

    /// Between the steps, in a task of its own: a caller that gives up must not leave one half done.
    private func inTurn<Result>(_ work: @escaping @MainActor () async throws -> Result) async throws -> Result {
        let before = running
        let task = Task { () async throws -> Result in
            await before?.value
            return try await work()
        }
        running = Task { _ = try? await task.value }
        return try await task.value
    }

    /// Does the next thing on the way to what is wanted. False when there is nothing left to do.
    private func step() async -> Bool {
        let wanted = isOpen && visible
        guard let camera = held else {
            if wanted, failed == nil {
                if lent { await openHeld() } else { lent = true; await call.lend() }
                return true
            }
            guard !isOpen, lent else { return false }
            lent = false
            do { try await call.takeBack() } catch { lostCall = error }
            return true
        }
        if !wanted || heldFor != screen {
            await release(camera)
        } else if side != front || (stale && !isRecording) {
            await turn(camera)
        } else {
            return false
        }
        return true
    }

    private func openHeld() async {
        let wish = front
        stale = false
        heldFor = screen
        do {
            let made = try await device.open(front: wish)
            held = made
            side = wish
            // Not for a screen that is closing, nor for the one after it.
            if isOpen, heldFor == screen { listener?.onReady(device.lens(made)) }
        } catch {
            fail(error)
        }
    }

    private func turn(_ camera: Capture) async {
        let wish = front
        stale = false
        do {
            try await device.turn(camera, front: wish)
            side = wish
            if isOpen, heldFor == screen { listener?.onReady(device.lens(camera)) }
        } catch {
            // How far it got is not known. The next try starts from nothing, the way it last worked.
            await release(camera)
            if heldFor == screen { front = side }
            fail(error)
        }
    }

    private func release(_ camera: Capture) async {
        if isRecording {
            device.stopRecording(camera)
            // Its file is whole only once it says so, and it needs the camera until then.
            if isRecording { await withCheckedContinuation { untilRecorded.append($0) } }
        }
        held = nil
        await device.free(camera)
    }

    private func fail(_ error: Error) {
        // The next screen has not tried yet.
        guard heldFor == screen else { return }
        failed = error
        if isOpen { listener?.onFailed() }
    }
}
