import LiveKit
import UIKit

/// Watched screen shares in native voice, drawn in the LiveKit SDK's views over the web view at the
/// boxes the page lays out (client/src/hooks/useNativeScreenShareLayout.ts). Same layering as
/// the camera renderer: over the page, with holes where the page draws over a share.
@MainActor
final class NativeShareVideo {
    static let shared = NativeShareVideo()
    static let cameras = NativeShareVideo()

    private let container = UIView()
    private var shares: [String: ShareView] = [:]
    private weak var hostView: UIView?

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

    /// `clip` bounds the shares like the page's `overflow: hidden`; a share missing from `rects` is
    /// not drawn. `holes` are cut out (the page merges overlapping ones, which even-odd filling needs).
    func layout(clip: CGRect?, rects: [String: CGRect], holes: [CGRect], cornerRadius: CGFloat) {
        guard let clip, clip.width > 1, clip.height > 1 else {
            hide()
            return
        }
        let origin = hostView?.frame.origin ?? .zero
        container.frame = clip.offsetBy(dx: origin.x, dy: origin.y)

        if holes.isEmpty {
            container.layer.mask = nil
        } else {
            let path = UIBezierPath(rect: container.bounds)
            for hole in holes {
                path.append(UIBezierPath(rect: hole.offsetBy(dx: -clip.minX, dy: -clip.minY)))
            }
            let mask = CAShapeLayer()
            mask.path = path.cgPath
            mask.fillRule = .evenOdd
            container.layer.mask = mask
        }

        for userId in rects.keys where shares[userId] == nil {
            _ = makeShare(userId)
        }
        for (userId, share) in shares {
            let rect = rects[userId].flatMap { $0.width > 1 && $0.height > 1 ? $0 : nil }
            share.place(rect?.offsetBy(dx: -clip.minX, dy: -clip.minY), cornerRadius: cornerRadius)
            dropIfUnused(userId)
        }
        container.isHidden = false
    }

    /// Hides the views but keeps the videos, so coming back needs no new subscription.
    func hide() {
        container.isHidden = true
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
        let share = ShareView()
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
        private var view: VideoView?
        private var hasBox = false

        var isUnused: Bool { view == nil && !hasBox }

        init() {
            box.isUserInteractionEnabled = false
            box.backgroundColor = .clear
            box.clipsToBounds = true
            box.isHidden = true
        }

        /// A fresh view per track: a view keeps its last frame, which the next share would show.
        func bind(_ track: VideoTrack?) {
            if let view, view.track === track { return }
            view?.track = nil
            view?.removeFromSuperview()
            view = nil
            guard let track else { return }
            let fresh = VideoView()
            // Fit, like the web's `object-fit: contain`.
            fresh.layoutMode = .fit
            fresh.isUserInteractionEnabled = false
            fresh.backgroundColor = .clear
            fresh.frame = box.bounds
            fresh.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            fresh.track = track
            box.addSubview(fresh)
            view = fresh
        }

        func place(_ rect: CGRect?, cornerRadius: CGFloat) {
            hasBox = rect != nil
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
