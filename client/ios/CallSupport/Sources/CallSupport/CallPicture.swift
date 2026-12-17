import CoreGraphics

/// The page supplies non-overlapping holes in the same coordinate space as the clip.
struct CallPicture {
    let id: String
    let share: Bool
    let area: CGFloat

    init(id: String, share: Bool, frame: CGRect, clip: CGRect, holes: [CGRect]) {
        self.id = id
        self.share = share
        let visible = frame.intersection(clip)
        func size(_ rect: CGRect) -> CGFloat { rect.isNull ? 0 : rect.width * rect.height }
        area = max(0, holes.reduce(size(visible)) { $0 - size(visible.intersection($1)) })
    }

    static func choose(_ tiles: [CallPicture], local: String, watched: Set<String>) -> CallPicture? {
        tiles.filter { $0.id != local && $0.area > 0 && (!$0.share || watched.contains($0.id)) }
            .max {
                if $0.share != $1.share { return $1.share }
                if $0.area != $1.area { return $0.area < $1.area }
                return $0.id < $1.id
            }
    }
}
