import AVKit
import LiveKit
import UIKit

/// A single remote renderer. The room and its audio session always belong to NativeVoice.
@MainActor
final class CallPictureController {
    private var controller: AVPictureInPictureController?
    private var events: PictureEvents?
    private var content: AVPictureInPictureVideoCallViewController?
    private var renderer: VideoView?
    private var track: VideoTrack?
    private var selection: CallPicture?
    private weak var source: UIView?
    private var pinned = false
    var onChange: (() -> Void)?

    func keepsPlaying(_ video: Track?) -> Bool {
        pinned && video != nil && track === video
    }

    func update(local: String, watched: Set<String>, foreground: Bool) {
        guard AVPictureInPictureController.isPictureInPictureSupported() else { return }
        if pinned || !foreground {
            // Layout may disappear during backgrounding. Validate the exact track,
            // never switch to another person or a new publication in a floating call.
            guard let selection, let track else { return }
            let surface = selection.share ? NativeShareVideo.shared : NativeShareVideo.cameras
            if selection.id == local || (selection.share && !watched.contains(selection.id)) ||
                surface.track(for: selection.id) !== track {
                clear()
            } else {
                resize()
            }
            return
        }
        let tiles = NativeShareVideo.cameras.tiles + NativeShareVideo.shared.tiles
        guard let next = CallPicture.choose(tiles, local: local, watched: watched) else { return clear() }
        let surface = next.share ? NativeShareVideo.shared : NativeShareVideo.cameras
        guard let video = surface.track(for: next.id), let box = surface.box(for: next.id),
              box.window != nil else { return clear() }
        if track === video && source === box { return resize() }
        clear()
        selection = next
        track = video
        source = box
        let content = AVPictureInPictureVideoCallViewController()
        self.content = content
        resize()
        let contentSource = AVPictureInPictureController.ContentSource(activeVideoCallSourceView: box,
                                                                      contentViewController: content)
        let pip = AVPictureInPictureController(contentSource: contentSource)
        controller = pip
        let events = PictureEvents { [weak self] sender, starting, failure in
            guard let self, self.events === sender else { return }
            if let failure { CallManager.record("pip.start.failed", code: failure) }
            if starting { self.start() } else { self.detach() }
            self.onChange?()
        }
        self.events = events
        pip.delegate = events
        pip.canStartPictureInPictureAutomaticallyFromInline = true
    }

    private func resize() {
        if let size = track?.dimensions, size.width > 0, size.height > 0 {
            content?.preferredContentSize = CGSize(width: CGFloat(size.width), height: CGFloat(size.height))
        } else if let source {
            content?.preferredContentSize = source.bounds.size
        }
    }

    func clear() {
        controller?.delegate = nil
        events = nil
        controller?.canStartPictureInPictureAutomaticallyFromInline = false
        if pinned || controller?.isPictureInPictureActive == true { controller?.stopPictureInPicture() }
        controller?.contentSource = nil
        controller = nil
        detach()
        content = nil
        source = nil
        track = nil
        selection = nil
    }

    private func detach() {
        renderer?.track = nil
        renderer?.removeFromSuperview()
        renderer = nil
        pinned = false
    }

    private func start() {
        guard let content, let track, !pinned else { return }
        pinned = true
        let view = VideoView()
        view.renderMode = .sampleBuffer
        view.layoutMode = .fit
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.frame = content.view.bounds
        content.view.addSubview(view)
        renderer = view
        view.track = track
    }
}

// Each content source owns one delegate. Drop queued events when it is replaced
// without moving the AVKit controller between execution contexts.
@MainActor
private final class PictureEvents: NSObject, AVPictureInPictureControllerDelegate {
    private let changed: (PictureEvents, Bool, Int?) -> Void
    init(changed: @escaping (PictureEvents, Bool, Int?) -> Void) {
        self.changed = changed
    }

    private nonisolated func deliver(_ starting: Bool, failure: Int? = nil) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.changed(self, starting, failure)
        }
    }

    nonisolated func pictureInPictureControllerWillStartPictureInPicture(_ pip: AVPictureInPictureController) {
        deliver(true)
    }

    nonisolated func pictureInPictureControllerDidStopPictureInPicture(_ pip: AVPictureInPictureController) {
        deliver(false)
    }

    nonisolated func pictureInPictureController(_ pip: AVPictureInPictureController,
                                                failedToStartPictureInPictureWithError error: Error) {
        deliver(false, failure: (error as NSError).code)
    }
}
