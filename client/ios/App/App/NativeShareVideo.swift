import LiveKit
import UIKit

/// Watched screen shares in native voice, drawn in the LiveKit SDK's views over the web view at the
/// boxes the page lays out (client/src/hooks/useNativeScreenShareLayout.ts). Same layering as
/// the camera renderer: over the page, with holes where the page draws over a share.
@MainActor
final class NativeShareVideo {
    static let shared = NativeShareVideo()
    static let cameras = NativeShareVideo()
    /// The user's own camera on the background picker, seen by nobody else.
    static let preview = NativeShareVideo()

    enum Layer {
        case shared, cameras, preview

        @MainActor var surface: NativeShareVideo {
            switch self {
            case .shared: return .shared
            case .cameras: return .cameras
            case .preview: return .preview
            }
        }
    }

    private let container = UIView()
    private var shares: [String: ShareView] = [:]
    private weak var hostView: UIView?
    private var layoutTiles: [CallPicture] = []
    var tiles: [CallPicture] { layoutTiles.filter { shares[$0.id]?.track != nil } }
    func track(for id: String) -> VideoTrack? { shares[id]?.track }
    func box(for id: String) -> UIView? { shares[id]?.box }

    private init() {
        container.isUserInteractionEnabled = false
        container.backgroundColor = .clear
        container.clipsToBounds = true
        container.isHidden = true
    }

    /// Puts the container over the web view, without taking touches from it.
    func attach(to webView: UIView) {
        hostView = webView
        guard let parent = webView.superview, container.superview !== parent else { return }
        parent.insertSubview(container, aboveSubview: webView)
    }

    /// A watched share's video, or nil when it went away.
    func setTrack(_ track: VideoTrack?, for userId: String) {
        guard let share = shares[userId] ?? (track == nil ? nil : makeShare(userId)) else { return }
        share.bind(track)
        dropIfUnused(userId)
    }

    /// A part of the page that shows through: a rectangle, or with a radius the round control in it.
    struct Hole {
        let rect: CGRect
        let radius: CGFloat
    }

    /// `clip` bounds the shares like the page's `overflow: hidden`; a share missing from `rects` is
    /// not drawn. `holes` are cut out (the page merges overlapping ones, which even-odd filling needs).
    func layout(clip: CGRect?, rects: [String: CGRect], holes: [Hole], cornerRadius: CGFloat) {
        guard let clip, clip.width > 1, clip.height > 1 else {
            hide()
            return
        }
        let origin = hostView?.frame.origin ?? .zero
        container.frame = clip.offsetBy(dx: origin.x, dy: origin.y)
        layoutTiles = rects.map { id, rect in
            CallPicture(id: id, share: self === Self.shared, frame: rect, clip: clip, holes: holes.map(\.rect))
        }

        if holes.isEmpty {
            container.layer.mask = nil
        } else {
            let path = UIBezierPath(rect: container.bounds)
            for hole in holes {
                let rect = hole.rect.offsetBy(dx: -clip.minX, dy: -clip.minY)
                path.append(hole.radius > 0 ? UIBezierPath(roundedRect: rect, cornerRadius: hole.radius) : UIBezierPath(rect: rect))
            }
            let mask = CAShapeLayer()
            mask.path = path.cgPath
            mask.fillRule = .evenOdd
            container.layer.mask = mask
        }

        for userId in rects.keys where shares[userId] == nil {
            _ = makeShare(userId)
        }
        // Video views are siblings over the web view. Match the floating preview's
        // stacking order even when the other participant published last.
        var preview: ShareView?
        for (userId, share) in shares {
            let rect = rects[userId].flatMap { $0.width > 1 && $0.height > 1 ? $0 : nil }
            share.place(rect?.offsetBy(dx: -clip.minX, dy: -clip.minY), cornerRadius: cornerRadius)
            if let rect, rects.count == 2, rects.values.contains(where: {
                $0.intersects(rect) && $0.width * $0.height > rect.width * rect.height
            }) {
                preview = share
            }
            dropIfUnused(userId)
        }
        if let preview { container.bringSubviewToFront(preview.box) }
        container.isHidden = false
    }

    /// A new tab can reuse the same coordinates. Keep the subscription, but detach
    /// the offscreen renderer and never expose a previous tab's last frame.
    func hide() {
        layoutTiles.removeAll()
        container.isHidden = true
        container.layer.mask = nil
        for (id, share) in shares {
            share.place(nil, cornerRadius: 0)
            dropIfUnused(id)
        }
    }

    /// Lets go of every view; the next layout starts fresh.
    func teardown() {
        for share in shares.values {
            share.bind(nil)
            share.box.removeFromSuperview()
        }
        shares.removeAll()
        hide()
    }

    private func makeShare(_ userId: String) -> ShareView {
        let share = ShareView(isCamera: self !== Self.shared)
        shares[userId] = share
        container.addSubview(share.box)
        return share
    }

    private func dropIfUnused(_ userId: String) {
        guard let share = shares[userId], share.isUnused else { return }
        share.box.removeFromSuperview()
        shares[userId] = nil
    }

    @MainActor
    private final class ShareView {
        let box = UIView()
        private(set) var track: VideoTrack?
        private var view: VideoView?
        private var hasBox = false

        var isUnused: Bool { track == nil && !hasBox }

        private let isCamera: Bool
        init(isCamera: Bool) {
            self.isCamera = isCamera
            box.isUserInteractionEnabled = false
            box.backgroundColor = .clear
            box.clipsToBounds = true
            box.isHidden = true
        }

        /// A fresh view per track: a view keeps its last frame, which the next share would show.
        func bind(_ track: VideoTrack?) {
            self.track = track
            updateRenderer()
        }

        private func updateRenderer() {
            let target = hasBox ? track : nil
            if let target, view?.track === target { return }
            view?.track = nil
            view?.removeFromSuperview()
            view = nil
            guard let target else { return }
            let fresh = VideoView()
            // Fit, like the web's `object-fit: contain`.
            fresh.layoutMode = .fit
            fresh.isUserInteractionEnabled = false
            fresh.backgroundColor = .clear
            fresh.frame = box.bounds
            fresh.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            box.addSubview(fresh)
            fresh.track = target
            view = fresh
            DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self, weak fresh] in
                guard let self, let fresh, self.view === fresh, self.hasBox, fresh.window != nil,
                      UIApplication.shared.applicationState == .active, !fresh.didRenderFirstFrame else { return }
                CallManager.record(self.isCamera ? "video.renderer.no_frames" : "screen_share.renderer.no_frames")
            }
        }

        func place(_ rect: CGRect?, cornerRadius: CGFloat) {
            hasBox = rect != nil
            defer { updateRenderer() }
            guard let rect else {
                box.isHidden = true
                return
            }
            box.frame = rect
            box.layer.cornerRadius = cornerRadius
            box.isHidden = false
        }
    }
}
