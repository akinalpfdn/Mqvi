import AVFoundation
import CoreImage
import LiveKit
import ObjectiveC
import UIKit

/// The background the user chose for their camera. Kept on the phone, because a call answered from
/// the lock screen can turn the camera on before the page is there to say what was chosen.
final class CameraEffect: @unchecked Sendable {
    static let shared = CameraEffect()

    enum Choice { case chosen, needsImages, unusable }

    private static let keyName = "mqvi.cameraEffect.key"
    private static let kindName = "mqvi.cameraEffect.kind"
    private static let maxImageBytes = 4_000_000

    private let lock = NSLock()
    private var key: String
    /// Nil shows the camera as it is. A choice that cannot be read back still hides the room.
    private var background: CameraBackground?
    private var foreground = true
    @MainActor var onEvent: ((EffectHealth.Event) -> Void)?

    private init() {
        let defaults = UserDefaults.standard
        key = defaults.string(forKey: Self.keyName) ?? "none"
        switch defaults.string(forKey: Self.kindName) {
        case nil, "none": background = nil
        case "image": background = Self.storedImages() ?? .blur
        default: background = .blur
        }
        if case .blur? = background, defaults.string(forKey: Self.kindName) == "image" { key = "" }
    }

    var current: (background: CameraBackground?, power: CompositorPower) {
        lock.lock()
        defer { lock.unlock() }
        return (background, foreground ? .graphics : .processor)
    }

    func setInForeground(_ value: Bool) {
        lock.lock()
        defer { lock.unlock() }
        foreground = value
    }

    /// Takes effect with the next frame. An unusable choice changes nothing.
    func choose(key: String, kind: String, images: (landscape: String, portrait: String)?) -> Choice {
        lock.lock()
        let known = key == self.key
        lock.unlock()
        if known { return .chosen }
        let next: CameraBackground?
        switch kind {
        case "none": next = nil
        case "blur": next = .blur
        case "image":
            guard let images else { return .needsImages }
            guard let landscape = Self.decode(images.landscape), let portrait = Self.decode(images.portrait),
                  Self.store(landscape.data, portrait.data) else { return .unusable }
            next = .image(landscape: landscape.image, portrait: portrait.image)
        default: return .unusable
        }
        lock.lock()
        self.key = key
        background = next
        lock.unlock()
        UserDefaults.standard.set(key, forKey: Self.keyName)
        UserDefaults.standard.set(kind, forKey: Self.kindName)
        return .chosen
    }

    private static func decode(_ base64: String) -> (data: Data, image: CIImage)? {
        guard base64.utf8.count < maxImageBytes, let data = Data(base64Encoded: base64), let image = read(data) else { return nil }
        return (data, image)
    }

    /// Drawn once here: a lazy image would be decoded again for every frame.
    private static func read(_ data: Data) -> CIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary)
        else { return nil }
        return CIImage(cgImage: image)
    }

    private static func file(_ name: String) -> URL? {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
            .appendingPathComponent("camera-background", isDirectory: true).appendingPathComponent(name)
    }

    /// Readable on a locked phone after its first unlock, which is when a call can be answered.
    private static func store(_ landscape: Data, _ portrait: Data) -> Bool {
        guard let first = file("landscape"), let second = file("portrait") else { return false }
        do {
            try FileManager.default.createDirectory(at: first.deletingLastPathComponent(), withIntermediateDirectories: true)
            let options: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
            try landscape.write(to: first, options: options)
            try portrait.write(to: second, options: options)
            return true
        } catch {
            print("[CameraEffect] could not store the background: \(error.localizedDescription)")
            return false
        }
    }

    private static func storedImages() -> CameraBackground? {
        guard let landscape = file("landscape").flatMap({ try? Data(contentsOf: $0) }).flatMap(read),
              let portrait = file("portrait").flatMap({ try? Data(contentsOf: $0) }).flatMap(read) else { return nil }
        return .image(landscape: landscape, portrait: portrait)
    }
}

/// Puts the chosen background on one camera's frames. A frame it cannot do is dropped, never passed on.
private final class CameraEffectProcessor: NSObject, VideoProcessor {
    // Only touched on the capturer's own serial queue.
    private var compositor: BackgroundCompositor?
    private var power: CompositorPower?
    private var health = EffectHealth()

    func process(frame: VideoFrame) -> VideoFrame? {
        let (background, power) = CameraEffect.shared.current
        guard let background else {
            health = EffectHealth()
            return frame
        }
        if power != self.power {
            compositor = BackgroundCompositor(power: power)
            self.power = power
        }
        let start = CACurrentMediaTime()
        let done = compose(frame, over: background)
        let now = CACurrentMediaTime()
        if let event = health.frame(succeeded: done != nil, tookMs: (now - start) * 1000, now: now, timed: power == .graphics) {
            Task { @MainActor in CameraEffect.shared.onEvent?(event) }
        }
        return done
    }

    private func compose(_ frame: VideoFrame, over background: CameraBackground) -> VideoFrame? {
        guard let compositor, let input = frame.toCVPixelBuffer(),
              let orientation = CGImagePropertyOrientation(rotation: frame.rotation.rawValue),
              let output = compositor.compose(input, orientation: orientation, over: background) else { return nil }
        return VideoFrame(dimensions: frame.dimensions, rotation: frame.rotation, timeStampNs: frame.timeStampNs,
                          buffer: CVPixelVideoBuffer(pixelBuffer: output))
    }
}

private var processorKey: UInt8 = 0

extension LocalVideoTrack {
    /// The only way this app makes a camera track. The SDK holds a processor weakly and sends bare
    /// frames once it is gone, so it lives exactly as long as the capturer it works for.
    static func createEffectCamera(position: AVCaptureDevice.Position) async -> LocalVideoTrack {
        let processor = CameraEffectProcessor()
        let track = await createCameraTrack(options: CameraCaptureOptions(position: position), processor: processor)
        objc_setAssociatedObject(track.capturer, &processorKey, processor, .OBJC_ASSOCIATION_RETAIN)
        return track
    }
}

/// The user's own camera for the background picker: the published one while it is on, else a capture
/// of its own that is never published.
@MainActor
final class CameraPreview {
    private static let id = "preview"
    private var isOpen = false
    /// Counts openings and releases, so that a capture that finishes starting late knows it is not wanted.
    private var revision = 0
    private var own: LocalVideoTrack?
    private var stopping: Task<Void, Never>?
    private var showsPublished = false
    private var front = true

    func open(published: VideoTrack?, front: Bool) async throws {
        isOpen = true
        self.front = front
        await release()
        let current = revision
        guard isOpen else { throw CancellationError() }
        if let published { return show(published, isPublished: true) }
        guard UIApplication.shared.applicationState == .active, await AVCaptureDevice.requestAccess(for: .video),
              isOpen, current == revision else { throw CancellationError() }
        let track = await LocalVideoTrack.createEffectCamera(position: front ? .front : .back)
        do {
            try await track.start()
        } catch {
            try? await track.stop()
            throw error
        }
        guard isOpen, current == revision else {
            try? await track.stop()
            throw CancellationError()
        }
        own = track
        show(track, isPublished: false)
    }

    func close() {
        isOpen = false
        drop()
        showsPublished = false
        NativeShareVideo.preview.teardown()
    }

    /// Gives the camera up. Waits for it: two captures of one camera interrupt each other.
    func release() async {
        drop()
        await stopping?.value
    }

    /// Takes the capture away at once, so that a preview opened right after a close is not the one stopped.
    private func drop() {
        revision += 1
        guard let track = own else { return }
        own = nil
        show(nil, isPublished: false)
        let before = stopping
        stopping = Task {
            await before?.value
            try? await track.stop()
        }
    }

    /// The room's camera went on or off under an open preview.
    func follow(published: VideoTrack?) {
        guard isOpen, own == nil else { return }
        if let published { return show(published, isPublished: true) }
        guard showsPublished else { return }
        show(nil, isPublished: false)
        Task { try? await open(published: nil, front: front) }
    }

    private func show(_ track: VideoTrack?, isPublished: Bool) {
        showsPublished = isPublished
        NativeShareVideo.preview.setTrack(track, for: Self.id)
    }
}
