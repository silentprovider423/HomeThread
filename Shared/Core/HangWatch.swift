#if os(macOS)
import AppKit
import OSLog

/// Aufpasser gegen „Programm reagiert nicht“: ein eigener Faden klopft viermal je Sekunde beim Haupt-Thread an. Antwortet er
/// länger als eine halbe Sekunde nicht, steht das mit Zeitpunkt und letzter Handlung in ~/Library/Logs/HomeThread/haenger.log;
/// ab zwei Sekunden kommt eine Momentaufnahme der gerade laufenden Funktionen dazu (haenger-….txt, die letzten 10 bleiben).
/// Es werden nie Texte, Namen oder Tasten festgehalten, und nichts verlässt den Rechner.
nonisolated final class HangWatch: @unchecked Sendable {
    static let shared = HangWatch()
    private let lock = NSLock()
    private var pong = CACurrentMediaTime()
    private var waiting = false
    private var action = "Start"
    private var actionAt = CACurrentMediaTime()
    private var started = false
    private let dir = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0].appendingPathComponent("Logs/HomeThread", isDirectory: true)

    /// Was zuletzt geschah – nur die Art der Handlung, nie ihr Inhalt
    static func mark(_ what: String) {
        shared.lock.withLock { shared.action = what; shared.actionAt = CACurrentMediaTime() }
    }

    @MainActor
    func start() {
        guard !started else { return }
        started = true
        NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .leftMouseDown, .rightMouseDown, .leftMouseDragged, .scrollWheel]) { e in
            switch e.type {
            case .keyDown: Self.mark("Taste")
            case .scrollWheel: Self.mark("Scrollen")
            case .leftMouseDragged: Self.mark("Ziehen")
            default: Self.mark("Klick")
            }
            return e
        }
        let t = Thread { [self] in loop() }
        t.name = "HangWatch"
        t.qualityOfService = .utility
        t.start()
    }

    private func loop() {
        var reported = false
        var limit = 2.0
        #if DEBUG
        if let v = ProcessInfo.processInfo.environment["THREAD_HANG_SAMPLE"], let d = Double(v) { limit = d }
        #endif
        while true {
            Thread.sleep(forTimeInterval: min(0.25, limit / 4))
            let now = CACurrentMediaTime()
            let (busy, since, what, ago) = lock.withLock { (waiting, pong, action, pong - actionAt) }
            if !busy {
                lock.withLock { waiting = true; pong = now }
                reported = false
                DispatchQueue.main.async { [self] in
                    let (start, what, at) = lock.withLock { waiting = false; return (pong, action, actionAt) }
                    let d = CACurrentMediaTime() - start
                    if d > 0.5 { write(String(format: "%.1f s Stillstand, zuletzt: %@ (%.1f s vorher)", d, what, max(0, start - at))) }
                }
            } else if now - since > limit, !reported {
                reported = true
                write(String(format: "haengt seit %.1f s, zuletzt: %@ (%.1f s vorher), Momentaufnahme folgt", now - since, what, max(0, ago)))
                sample()
            }
        }
    }

    private func write(_ s: String) {
        DispatchQueue.global(qos: .utility).async { [self] in
            Logger(subsystem: "org.homeroll.thread", category: "Haenger").error("\(s, privacy: .public)")
            let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
            let line = Data("\(Date().formatted(.iso8601.timeZone(separator: .omitted).year().month().day().time(includingFractionalSeconds: false))) v\(v) \(s)\n".utf8)
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let url = dir.appendingPathComponent("haenger.log")
            if let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > 500_000 { try? FileManager.default.removeItem(at: url) }
            if let h = try? FileHandle(forWritingTo: url) {
                _ = try? h.seekToEnd(); try? h.write(contentsOf: line); try? h.close()
            } else { try? line.write(to: url) }
        }
    }

    /// `/usr/bin/sample` gehört zu macOS und liest nur, welche Funktionen gerade laufen
    private func sample() {
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let f = DateFormatter()
        f.dateFormat = "yyyyMMdd-HHmmss"
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/sample")
        p.arguments = ["\(ProcessInfo.processInfo.processIdentifier)", "2", "-mayDie", "-file", dir.appendingPathComponent("haenger-\(f.string(from: Date())).txt").path]
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        try? p.run()
        let old = ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []).filter { $0.hasPrefix("haenger-") }.sorted().dropLast(9)
        for n in old { try? FileManager.default.removeItem(at: dir.appendingPathComponent(n)) }
    }
}
#endif
