#if os(macOS)
import AppKit
import SwiftUI

/// Mac: fertig formatierter Text einer Blase samt gemerkten Größen. SwiftUI fragt dieselbe Blase beim Layout mehrfach nach
/// ihrer Größe (auch für Breite 0 und unendlich); ein Umbruch von 6.000 Zeichen kostet jedes Mal Millisekunden. Hier wird
/// jeder Text je Breite genau einmal umbrochen, für neue Seiten schon im Hintergrund (`prepare`).
nonisolated final class BubbleText: @unchecked Sendable {
    let attributed: NSAttributedString
    private var sizes: [Int: CGSize] = [:]
    private let lock = NSLock()

    static let maxWidth: CGFloat = 560
    nonisolated(unsafe) private static let cache: NSCache<NSString, BubbleText> = {
        let c = NSCache<NSString, BubbleText>()
        c.countLimit = 8000
        c.totalCostLimit = 24_000_000  // Zeichen
        return c
    }()
    private static let stateLock = NSLock()
    /// zuletzt wirklich benutzte Textbreite – dafür rechnet der Hintergrund vor
    nonisolated(unsafe) private static var usedWidth: CGFloat = 540
    nonisolated(unsafe) private static let textColor = NSColor(name: nil) { a in Palette.shared.resolve(link: false, a) }
    nonisolated(unsafe) private static let linkColor = NSColor(name: nil) { a in Palette.shared.resolve(link: true, a) }

    /// Farben des Designs, einmal vom Haupt-Thread gesetzt (die Umwandlung läuft auch im Hintergrund)
    final class Palette: @unchecked Sendable {
        static let shared = Palette()
        private let lock = NSLock()
        private var text = NSColor.labelColor, link = NSColor.linkColor
        func set(text t: NSColor, link l: NSColor) { lock.withLock { text = t; link = l } }
        fileprivate func resolve(link l: Bool, _ a: NSAppearance) -> NSColor {
            let c = lock.withLock { l ? link : text }
            var out = c
            a.performAsCurrentDrawingAppearance { out = c.usingColorSpace(.sRGB) ?? c }
            return out
        }
    }

    private init(_ a: NSAttributedString) { attributed = a }

    static func get(_ r: RichText) -> BubbleText {
        if let c = cache.object(forKey: r.source as NSString) { return c }
        let b = BubbleText(convert(r.value))
        cache.setObject(b, forKey: r.source as NSString, cost: b.attributed.length)
        return b
    }

    /// Hintergrund: Texte umwandeln und für die übliche Breite umbrechen, auf mehrere Kerne verteilt
    static func prepare(_ list: [String]) {
        guard !list.isEmpty else { return }
        let w = stateLock.withLock { usedWidth }
        DispatchQueue.concurrentPerform(iterations: list.count) { i in _ = get(RichText.make(list[i])).size(width: w) }
    }

    /// Antwort auf SwiftUIs Größenfrage. Sehr schmale Breiten kommen nur als Probe vor und werden nicht umbrochen.
    func fitting(_ proposed: CGFloat?) -> CGSize {
        let w = min(proposed ?? Self.maxWidth, Self.maxWidth)
        guard w >= 120 else { return CGSize(width: max(0, w), height: 17) }
        return size(width: w)
    }

    private func size(width: CGFloat) -> CGSize {
        let key = Int(width)
        if let s = lock.withLock({ sizes[key] }) { return s }
        let storage = NSTextStorage(attributedString: attributed), lm = NSLayoutManager()
        let tc = NSTextContainer(size: NSSize(width: CGFloat(key), height: .greatestFiniteMagnitude))
        tc.lineFragmentPadding = 0
        lm.addTextContainer(tc)
        storage.addLayoutManager(lm)
        lm.ensureLayout(for: tc)
        let used = lm.usedRect(for: tc)
        let s = CGSize(width: min(CGFloat(key), ceil(used.width) + 1), height: ceil(used.height))
        lock.withLock { sizes[key] = s }
        // nur volle Zeilen verraten die echte Breite (kurze Texte liegen immer darunter)
        if attributed.length > 200 { Self.stateLock.withLock { Self.usedWidth = CGFloat(key) } }
        return s
    }

    /// Formatierten Text (fett, kursiv, Links) in AppKit-Attribute übersetzen
    private static func convert(_ a: AttributedString) -> NSAttributedString {
        let base = NSFont.systemFont(ofSize: 14)
        let out = NSMutableAttributedString()
        for run in a.runs {
            let s = String(a[run.range].characters)
            var font = base
            if let i = run.inlinePresentationIntent {
                var traits: NSFontDescriptor.SymbolicTraits = []
                if i.contains(.stronglyEmphasized) { traits.insert(.bold) }
                if i.contains(.emphasized) { traits.insert(.italic) }
                if i.contains(.code) { font = .monospacedSystemFont(ofSize: 13, weight: .regular) }
                if !traits.isEmpty { font = NSFont(descriptor: font.fontDescriptor.withSymbolicTraits(traits), size: font.pointSize) ?? font }
            }
            var attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: textColor]
            if let url = run.link {
                attrs[.link] = url
                attrs[.foregroundColor] = linkColor
            }
            if run.inlinePresentationIntent?.contains(.strikethrough) == true { attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
            out.append(NSAttributedString(string: s, attributes: attrs))
        }
        return out
    }
}

/// Platzhalter in der Größe des Textes: zum Messen einer Zeile braucht es keine echte Textansicht.
struct BubbleTextSize: Layout {
    let text: BubbleText
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { text.fitting(proposal.width) }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {}
}

private struct BubbleMeasuringKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    /// true, während der Verlauf nur die Höhe einer Zeile ausrechnet
    var bubbleMeasuring: Bool {
        get { self[BubbleMeasuringKey.self] }
        set { self[BubbleMeasuringKey.self] = newValue }
    }
}
#endif
