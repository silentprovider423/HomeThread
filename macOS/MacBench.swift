#if DEBUG
import AppKit
import SwiftUI

/// Nur Debug: THREAD_BENCH=<Datei> (mit THREAD_PERF_SEED=lang) spielt die übliche Nutzung nach und misst je Schritt, wie lange
/// der Haupt-Thread am Stück blockiert war. Mausrad, Ziehen und Tasten laufen als Ereignisse nur in dieser App
/// (kein Eingriff in Maus, Tastatur oder Zwischenablage des Rechners).
@MainActor
enum MacBench {
    private static var log = "", file = "", bad = 0
    private static var longest = 0.0, over100 = 0, blocked = 0.0, last = 0.0

    static func runIfRequested(_ model: AppModel) async {
        guard let f = ProcessInfo.processInfo.environment["THREAD_BENCH"], !f.isEmpty else { return }
        file = f
        for _ in 0..<600 where model.store?.room("perf-long-00") == nil { try? await Task.sleep(for: .milliseconds(100)) }
        try? await Task.sleep(for: .seconds(2))
        last = CACurrentMediaTime()
        let beat = Timer(timeInterval: 0.004, repeats: true) { _ in
            MainActor.assumeIsolated {
                let n = CACurrentMediaTime(), d = n - last - 0.004
                last = n
                longest = max(longest, d)
                if d > 0.1 { over100 += 1 }
                if d > 0.03 { blocked += d }
            }
        }
        RunLoop.main.add(beat, forMode: .common)
        reset()

        model.debugOpen = PerfSeed.longTitle
        _ = await wait(6) { (scroll?.documentView as? NSTableView)?.numberOfRows ?? 0 > 0 && scroll?.alphaValue == 1 }
        note("Chat oeffnen")

        // sofort nach dem Öffnen hochscrollen (die App misst da noch Zeilen nach)
        var pulled = 0
        if let sv = scroll {
            for _ in 0..<60 {
                let y = distanceFromBottom(sv)
                wheel(sv, 25)
                try? await Task.sleep(for: .milliseconds(16))
                if distanceFromBottom(sv) < y - 1 { pulled += 1 }
            }
            check(distanceFromBottom(sv) > 900 && pulled == 0, "hochscrollen direkt nach dem Oeffnen: \(Int(distanceFromBottom(sv))) pt von 1500, zurueckgezogen \(pulled)x")
        }
        note("Mausrad sofort nach dem Oeffnen")
        try? await Task.sleep(for: .seconds(3)); note("Leerlauf danach")

        var reached = false
        if let sv = scroll {
            let t0 = CACurrentMediaTime()
            while CACurrentMediaTime() - t0 < 40 {
                wheel(sv, 900)
                try? await Task.sleep(for: .milliseconds(16))
                if sv.contentView.bounds.minY <= 1, (sv.documentView as? NSTableView)?.numberOfRows == 455 { reached = true; break }
            }
            check(reached, "Anfang des Verlaufs erreicht, Zeilen \((sv.documentView as? NSTableView)?.numberOfRows ?? 0)")
        }
        note("Mausrad bis ganz nach oben")
        if let sv = scroll {
            for _ in 0..<400 { wheel(sv, -4000); try? await Task.sleep(for: .milliseconds(8)); if distanceFromBottom(sv) < 2 { break } }
            check(distanceFromBottom(sv) < 2, "wieder ganz unten")
        }
        note("Mausrad bis ganz nach unten")

        for round in 1...3 {
            if let sv = scroll {
                for _ in 0..<40 { wheel(sv, round == 2 ? -120 : 120); try? await Task.sleep(for: .milliseconds(10)) }
                try? await Task.sleep(for: .milliseconds(300))
                await selectAndCopy(sv, round)
            }
        }
        note("Markieren und kopieren 3x")

        if let w = window, let tv = await inputEditor(w) {
            var g = PerfSeed.RNG(s: 5)
            let long = (0..<160).map { _ in PerfSeed.sentence(&g, 9) }.joined(separator: "\n")
            tv.insertText(long, replacementRange: tv.selectedRange())
            try? await Task.sleep(for: .milliseconds(500))
            note("\(long.count) Zeichen einfuegen")
            for c in "Hallo das ist ein Test" { tv.insertText(String(c), replacementRange: tv.selectedRange()); try? await Task.sleep(for: .milliseconds(30)) }
            check(tv.string.hasSuffix("ein Test"), "getippter Text steht im Feld")
            note("22 Zeichen dahinter tippen")
            tv.selectAll(nil); tv.insertText("", replacementRange: tv.selectedRange())
            try? await Task.sleep(for: .milliseconds(300))
            // ⇧↩ = neue Zeile, ↩ = ablegen; der eigene Eintrag erscheint unten
            tv.insertText("Zeile eins", replacementRange: tv.selectedRange())
            press(w, "\r", 36, .shift)
            tv.insertText("Zeile zwei", replacementRange: tv.selectedRange())
            check(tv.string == "Zeile eins\nZeile zwei", "Umschalt+Eingabe macht eine neue Zeile")
            try? await Task.sleep(for: .milliseconds(200))
            check(tv.enclosingScrollView!.frame.height > 30, "Feld waechst auf zwei Zeilen: \(Int(tv.enclosingScrollView!.frame.height)) pt")
            for k in 1...6 {
                if k > 1 { tv.insertText("Eintrag \(k)", replacementRange: tv.selectedRange()) }
                let n = (scroll?.documentView as? NSTableView)?.numberOfRows ?? 0
                if let sv = scroll, k % 2 == 1 { for _ in 0..<20 { wheel(sv, 200); try? await Task.sleep(for: .milliseconds(8)) } }
                press(w, "\r", 36, [])
                try? await Task.sleep(for: .milliseconds(700))
                let m = (scroll?.documentView as? NSTableView)?.numberOfRows ?? 0, d = scroll.map(distanceFromBottom) ?? -1
                check(tv.string.isEmpty && m == n + 1 && abs(d) < 2, "Ablegen \(k): Feld leer=\(tv.string.isEmpty), Zeilen \(n) -> \(m), Abstand unten \(Int(d))")
            }
            note("Ablegen")
        } else { check(false, "Eingabefeld gefunden") }
        reset()

        for k in 1...12 {
            model.debugOpen = String(format: "Lang %02d", k)
            try? await Task.sleep(for: .milliseconds(350))
            log += String(format: "    Wechsel %d: laengster Block bisher %.0f ms\n", k, longest * 1000)
        }
        note("12 Chats schnell wechseln")
        model.debugOpen = PerfSeed.longTitle
        try? await Task.sleep(for: .seconds(2)); reset()
        for _ in 0..<20 { model.revision += 1; try? await Task.sleep(for: .milliseconds(100)) }
        note("20 Abgleiche")
        if let w = window {
            let f0 = w.frame
            for x in [900.0, 1400, 1000, 1600, f0.width] {
                w.setFrame(NSRect(x: f0.minX, y: f0.minY, width: x, height: f0.height), display: true)
                try? await Task.sleep(for: .milliseconds(500))
            }
        }
        note("Fenstergroesse 5x")
        try? await Task.sleep(for: .seconds(3)); note("Leerlauf am Ende")
        for l in ChatHistory.Coordinator.debugCorrectionLog.prefix(20) { note("Korrektur " + l) }
        check(ChatHistory.Coordinator.debugCorrections == 0, "nachtraeglich korrigierte Zeilenhoehen: \(ChatHistory.Coordinator.debugCorrections)")
        beat.invalidate()
        log += "FERTIG, fehlgeschlagen: \(bad)\n"
        try? log.write(toFile: file, atomically: true, encoding: .utf8)
    }

    // MARK: Hilfen

    private static var window: NSWindow? { NSApp.windows.first { $0.isVisible && find(HistoryScrollView.self, $0.contentView) != nil } ?? NSApp.windows.first { $0.isVisible } }
    private static var scroll: HistoryScrollView? { window.flatMap { find(HistoryScrollView.self, $0.contentView) } }

    private static func find<T: NSView>(_ t: T.Type, _ v: NSView?) -> T? {
        guard let v else { return nil }
        if let x = v as? T { return x }
        for s in v.subviews { if let x = find(t, s) { return x } }
        return nil
    }

    private static func all<T: NSView>(_ t: T.Type, _ v: NSView?) -> [T] {
        guard let v else { return [] }
        return ((v as? T).map { [$0] } ?? []) + v.subviews.flatMap { all(t, $0) }
    }

    private static func distanceFromBottom(_ sv: NSScrollView) -> CGFloat {
        (sv.documentView?.frame.height ?? 0) + sv.contentInsets.bottom - sv.contentView.bounds.maxY
    }

    private static func wheel(_ sv: NSScrollView, _ dy: Int32) {
        guard let c = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: dy, wheel2: 0, wheel3: 0),
              let e = NSEvent(cgEvent: c) else { return }
        sv.scrollWheel(with: e)
    }

    /// Von der obersten zur untersten sichtbaren Textblase ziehen; markierter Text muss dort beginnen und enden
    private static func selectAndCopy(_ sv: HistoryScrollView, _ round: Int) async {
        guard let w = sv.window else { return }
        let area = sv.convert(sv.bounds, to: nil).insetBy(dx: 0, dy: 60)
        // Punkte in Fensterkoordinaten, an denen wirklich eine Textblase liegt
        let hits = stride(from: area.maxY, to: area.minY, by: -12).compactMap { y -> (NSPoint, SelectableTextView)? in
            for v in all(SelectableTextView.self, sv.documentView) where v.isVisibleInScroll {
                let p = NSPoint(x: v.convert(NSPoint(x: min(60, v.bounds.width / 2), y: 0), to: nil).x, y: y)
                if v.bounds.contains(v.convert(p, from: nil)) { return (p, v) }
            }
            return nil
        }
        guard let a = hits.first, let b = hits.last, hits.count > 3 else { check(false, "Runde \(round): Textblasen gefunden"); return }
        func ev(_ t: NSEvent.EventType, _ p: NSPoint) {
            if let e = NSEvent.mouseEvent(with: t, location: p, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                          windowNumber: w.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1) { NSApp.sendEvent(e) }
        }
        ev(.leftMouseDown, a.0)
        for k in 1...20 {
            let t = CGFloat(k) / 20
            ev(.leftMouseDragged, NSPoint(x: a.0.x + (b.0.x - a.0.x) * t, y: a.0.y + (b.0.y - a.0.y) * t))
            try? await Task.sleep(for: .milliseconds(12))
        }
        ev(.leftMouseUp, b.0)
        let got = MacTextSelection.debugCurrent?.selectedText ?? ""
        let i = a.1.characterIndex(at: a.0, clamp: true), j = b.1.characterIndex(at: b.0, clamp: true)
        let s = a.1.string as NSString, e = b.1.string as NSString
        let head = s.substring(with: NSRange(location: i, length: min(8, s.length - i))), tail = e.substring(with: NSRange(location: max(0, j - 8), length: min(8, j)))
        let painted = all(SelectableTextView.self, sv.documentView).contains { $0.isVisibleInScroll && $0.isMarked }
        check(!got.isEmpty && got.hasPrefix(head) && got.hasSuffix(tail) && painted, "Runde \(round): \(got.count) Zeichen markiert, sichtbar blau=\(painted)")
    }

    private static func press(_ w: NSWindow, _ c: String, _ code: UInt16, _ m: NSEvent.ModifierFlags) {
        guard let e = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: m, timestamp: ProcessInfo.processInfo.systemUptime,
                                       windowNumber: w.windowNumber, context: nil, characters: c, charactersIgnoringModifiers: c, isARepeat: false, keyCode: code)
        else { return }
        w.makeFirstResponder(all(MacMessageTextView.self, w.contentView).last)
        w.sendEvent(e)
    }

    private static func inputEditor(_ w: NSWindow) async -> NSTextView? {
        if let tv = all(MacMessageTextView.self, w.contentView).last { w.makeFirstResponder(tv); return tv }
        guard let f = all(NSTextField.self, w.contentView).last(where: { $0.isEditable }) ?? nil else {
            return all(NSTextView.self, w.contentView).last { $0.isEditable }
        }
        w.makeFirstResponder(f)
        try? await Task.sleep(for: .milliseconds(100))
        return (w.firstResponder as? NSTextView) ?? (f.currentEditor() as? NSTextView)
    }

    private static func wait(_ s: Double, _ until: () -> Bool) async -> Bool {
        let t0 = CACurrentMediaTime()
        while CACurrentMediaTime() - t0 < s { if until() { return true }; try? await Task.sleep(for: .milliseconds(5)) }
        return false
    }

    private static func check(_ ok: Bool, _ what: String) {
        if !ok { bad += 1 }
        log += (ok ? "  ok     " : "  FEHLER ") + what + "\n"
    }

    private static func reset() { longest = 0; over100 = 0; blocked = 0; last = CACurrentMediaTime() }

    private static func note(_ s: String) {
        log += String(format: "%@: laengster Block %.0f ms, ueber 100 ms: %d, blockiert gesamt %.0f ms\n", s, longest * 1000, over100, blocked * 1000)
        try? log.write(toFile: file, atomically: true, encoding: .utf8)
        reset()
    }
}
#endif
