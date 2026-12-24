#if os(macOS)
import AppKit
import SwiftUI

/// Mac-Eingabefeld: wächst bis `maxLines` Zeilen und scrollt danach in sich. Das SwiftUI-Textfeld mit `lineLimit` rechnete
/// bei jedem Tastendruck den ganzen Text mehrfach neu durch – bei 9.000 eingefügten Zeichen drei Sekunden je Buchstabe.
struct MacMessageField: NSViewRepresentable {
    @Binding var text: String
    let handle: Handle
    var maxLines = 10
    /// ↩ gedrückt: true = abgelegt, false = Zeilenumbruch einfügen
    var onReturn: (NSEvent.ModifierFlags) -> Bool
    /// ⌘V: true = Bild oder Dateien übernommen, false = Text einfügen
    var onPaste: () -> Bool

    /// Zugriff von außen (Cursor ins Feld setzen)
    final class Handle {
        fileprivate weak var view: MacMessageTextView?
        func focus() { if let view { view.window?.makeFirstResponder(view) } }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
        let tv = MacMessageTextView.make()
        tv.delegate = context.coordinator
        tv.string = text
        tv.onPaste = { [weak c = context.coordinator] in c?.parent.onPaste() ?? false }
        handle.view = tv
        let sv = NSScrollView()
        sv.documentView = tv
        sv.drawsBackground = false
        sv.hasVerticalScroller = true
        sv.autohidesScrollers = true
        sv.scrollerStyle = .overlay
        sv.verticalScrollElasticity = .none
        return sv
    }

    func updateNSView(_ sv: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let tv = sv.documentView as? MacMessageTextView else { return }
        handle.view = tv
        // nur Änderungen von außen übernehmen (Entwurf, Bearbeiten, abgelegt); während einer Zeichen-Zusammensetzung nie
        if !tv.hasMarkedText(), tv.string != text {
            tv.string = text
            tv.undoManager?.removeAllActions(withTarget: tv)
            tv.setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView sv: NSScrollView, context: Context) -> CGSize? {
        guard let tv = sv.documentView as? MacMessageTextView else { return nil }
        let w = proposal.width ?? 400
        guard w.isFinite, w > 60 else { return CGSize(width: w, height: tv.lastHeight) }
        return CGSize(width: w, height: tv.height(width: w, maxLines: maxLines))
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: MacMessageField
        init(_ p: MacMessageField) { parent = p }

        func textDidChange(_ n: Notification) {
            guard let tv = n.object as? NSTextView else { return }
            parent.text = tv.string
        }

        func textView(_ tv: NSTextView, doCommandBy sel: Selector) -> Bool {
            guard sel == #selector(NSResponder.insertNewline(_:)) || sel == #selector(NSResponder.insertNewlineIgnoringFieldEditor(_:))
                    || sel == #selector(NSResponder.insertLineBreak(_:)) else { return false }
            if parent.onReturn((tv as? MacMessageTextView)?.lastKeyFlags ?? []) { return true }
            tv.insertText("\n", replacementRange: tv.selectedRange())
            return true
        }
    }
}

final class MacMessageTextView: NSTextView {
    var onPaste: () -> Bool = { false }
    private(set) var lastHeight: CGFloat = 17

    static func make() -> MacMessageTextView {
        let storage = NSTextStorage(), lm = NSLayoutManager()
        lm.allowsNonContiguousLayout = true
        storage.addLayoutManager(lm)
        let tc = NSTextContainer(size: NSSize(width: 400, height: CGFloat.greatestFiniteMagnitude))
        tc.lineFragmentPadding = 0
        tc.widthTracksTextView = true
        lm.addTextContainer(tc)
        let tv = MacMessageTextView(frame: NSRect(x: 0, y: 0, width: 400, height: 17), textContainer: tc)
        tv.isRichText = false
        tv.importsGraphics = false
        tv.allowsUndo = true
        tv.drawsBackground = false
        tv.font = .systemFont(ofSize: 14)
        tv.textColor = .labelColor
        tv.textContainerInset = .zero
        tv.isVerticallyResizable = true
        tv.isHorizontallyResizable = false
        tv.autoresizingMask = [.width]
        tv.minSize = .zero
        tv.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        tv.setAccessibilityIdentifier("input.text")
        // Dateien und Bilder nimmt der Chat dahinter entgegen, das Feld nur Text
        tv.unregisterDraggedTypes()
        tv.registerForDraggedTypes([.string])
        return tv
    }

    /// Höhe bei dieser Breite, höchstens `maxLines` Zeilen – umbrochen wird nur, was dafür nötig ist
    func height(width: CGFloat, maxLines: Int) -> CGFloat {
        guard let lm = layoutManager, let tc = textContainer else { return lastHeight }
        if abs(frame.width - width) > 0.5 { setFrameSize(NSSize(width: width, height: frame.height)) }
        let line = lm.defaultLineHeight(for: font ?? .systemFont(ofSize: 14))
        let limit = ceil(line * CGFloat(maxLines))
        lm.ensureLayout(forBoundingRect: NSRect(x: 0, y: 0, width: width, height: limit + line), in: tc)
        lastHeight = max(ceil(line), min(limit, ceil(lm.usedRect(for: tc).height)))
        return lastHeight
    }

    /// Zusatztasten des gerade verarbeiteten Tastendrucks
    private(set) var lastKeyFlags: NSEvent.ModifierFlags = []
    override func keyDown(with e: NSEvent) {
        lastKeyFlags = e.modifierFlags
        super.keyDown(with: e)
    }

    override var acceptableDragTypes: [NSPasteboard.PasteboardType] { [.string] }
    override func updateDragTypeRegistration() {}

    override func paste(_ sender: Any?) {
        if !onPaste() { pasteAsPlainText(sender) }
    }

    override func validateUserInterfaceItem(_ item: any NSValidatedUserInterfaceItem) -> Bool {
        item.action == #selector(paste(_:)) ? true : super.validateUserInterfaceItem(item)
    }
}
#endif
