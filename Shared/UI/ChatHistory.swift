import SwiftUI

/// Wunsch an den Verlauf, zu einem Eintrag zu scrollen (`token` macht gleiche Ziele wiederholbar).
struct ScrollRequest: Equatable {
    var id: String
    var token = UUID()
    var animated = true
}

#if os(iOS)
import UIKit

/// Verlauf als UITableView (wie Threema): Zellen-Wiederverwendung, Diffable Data Source, Höhen-Cache je Eintrag,
/// Nachladen älterer Seiten ohne Sprung (Scroll-Anker), Wischen zum Antworten. Die Bubbles bleiben SwiftUI
/// (UIHostingConfiguration) und bekommen vorbereitete Zeilen – kein Datenbankzugriff beim Scrollen.
struct ChatHistory: UIViewRepresentable {
    let model: AppModel
    let timeline: ChatTimeline
    /// nur damit SwiftUI bei neuen Ständen `updateUIView` aufruft
    let version: Int
    var highlight: String?
    /// Mehrfachauswahl: nil = aus
    var selection: Set<String>?
    var scrollRequest: ScrollRequest?
    var actions: BubbleActions

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> ChatTableView {
        let t = ChatTableView(frame: .zero, style: .plain)
        context.coordinator.attach(t)
        return t
    }

    func updateUIView(_ t: ChatTableView, context: Context) {
        let c = context.coordinator
        c.model = model
        c.timeline = timeline
        c.actions = actions
        // erst übernehmen, wenn die erste Seite gelesen ist (sonst wäre die leere Tabelle schon „positioniert“)
        if timeline.loaded && timeline.version != c.appliedVersion { c.applyTimeline() }
        c.update(highlight: highlight)
        c.update(selection: selection)
        if let r = scrollRequest, r.token != c.lastScrollToken {
            c.lastScrollToken = r.token
            c.scroll(to: r.id, animated: r.animated)
        }
    }

    @MainActor
    final class Coordinator: NSObject, UITableViewDelegate, UIGestureRecognizerDelegate {
        var model: AppModel?
        var timeline: ChatTimeline?
        var actions = BubbleActions()
        var appliedVersion = -1
        var lastScrollToken: UUID?
        private var highlight: String?
        private var selection: Set<String>?
        private weak var table: ChatTableView?
        private var dataSource: UITableViewDiffableDataSource<Int, String>?
        private var rows: [String: TimelineRow] = [:]
        private var heights: [String: CGFloat] = [:]
        private var heightWidth: CGFloat = 0
        private var positioned = false
        private let replyArrow = UIImageView(image: UIImage(systemName: "arrowshape.turn.up.left.circle.fill"))
        private let detailsArrow = UIImageView(image: UIImage(systemName: "info.circle.fill"))
        private var swipeCell: UITableViewCell?
        private var swipeID: String?

        #if DEBUG
        private let openedAt = CACurrentMediaTime()
        #endif

        func attach(_ t: ChatTableView) {
            table = t
            t.separatorStyle = .none
            t.backgroundColor = .clear
            t.allowsSelection = false
            t.keyboardDismissMode = .interactive
            t.rowHeight = UITableView.automaticDimension
            t.estimatedRowHeight = 70
            t.selfSizingInvalidation = .enabledIncludingConstraints
            t.contentInset = UIEdgeInsets(top: 8, left: 0, bottom: 12, right: 0)
            t.alpha = 0
            for k in MessageKind.allCases { t.register(UITableViewCell.self, forCellReuseIdentifier: k.rawValue) }
            t.delegate = self
            t.onWidthChange = { [weak self] in self?.heights.removeAll() }
            dataSource = UITableViewDiffableDataSource(tableView: t) { [weak self] tv, ip, id in
                guard let self, let row = self.rows[id] else { return UITableViewCell() }
                let cell = tv.dequeueReusableCell(withIdentifier: row.message.kind.rawValue, for: ip)
                self.configure(cell, row)
                return cell
            }
            dataSource?.defaultRowAnimation = .fade
            // Wischen nach rechts = antworten (wie im Messenger); hat Vorrang vor dem senkrechten Scrollen nur bei waagrechter Bewegung
            let pan = UIPanGestureRecognizer(target: self, action: #selector(swipe(_:)))
            pan.delegate = self
            t.addGestureRecognizer(pan)
            replyArrow.tintColor = UIColor(Theme.accent)
            replyArrow.preferredSymbolConfiguration = UIImage.SymbolConfiguration(textStyle: .title2)
            replyArrow.alpha = 0
            t.addSubview(replyArrow)
            detailsArrow.tintColor = UIColor(Theme.accent)
            detailsArrow.preferredSymbolConfiguration = UIImage.SymbolConfiguration(textStyle: .title2)
            detailsArrow.alpha = 0
            t.addSubview(detailsArrow)
        }

        private func configure(_ cell: UITableViewCell, _ row: TimelineRow) {
            guard let model else { return }
            let hl = highlight == row.id
            let sel = selection.map { $0.contains(row.id) }
            let actions = self.actions
            cell.backgroundConfiguration = .clear()
            cell.contentConfiguration = UIHostingConfiguration {
                TimelineRowView(row: row, highlighted: hl, selected: sel, actions: actions).environment(model)
            }
            .margins(.all, 0)
            .minSize(height: 1)
        }

        // MARK: Daten übernehmen

        func applyTimeline() {
            guard let timeline, let table, let dataSource else { return }
            #if DEBUG
            let t0 = CACurrentMediaTime()
            defer { FrameMonitor.shared.note("apply.\(timeline.change) rows=\(timeline.rows.count) changed=\(timeline.changed.count)", since: t0) }
            #endif
            appliedVersion = timeline.version
            applying = true
            defer { applying = false }
            let new = timeline.rows
            let wasNearBottom = table.isNearBottom
            let oldLast = rows.isEmpty ? nil : dataSource.snapshot().itemIdentifiers.last
            rows = Dictionary(new.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            for id in timeline.changed { heights[id] = nil }
            var snap = NSDiffableDataSourceSnapshot<Int, String>()
            snap.appendSections([0])
            snap.appendItems(new.map(\.id))
            // nur sichtbare Zeilen neu konfigurieren: für unsichtbare baut UITableView sonst extra eine Zelle samt SwiftUI-Messung
            // (beim Voranstellen ~40–60 ms für die bisher erste Zeile); sie holen sich den neuen Stand beim nächsten Anzeigen
            let visible = Set((table.indexPathsForVisibleRows ?? []).compactMap { dataSource.itemIdentifier(for: $0) })
            let reconf = timeline.changed.filter { visible.contains($0) }
            if !reconf.isEmpty { snap.reconfigureItems(reconf) }

            switch timeline.change {
            case .initial:
                UIView.performWithoutAnimation { dataSource.apply(snap, animatingDifferences: false) }
                positionInitially()
            case .prepend:
                // Scroll-Anker: oberste sichtbare Zeile bleibt an derselben Stelle
                // ohne Layout zwischen apply und restore: sonst baut die Tabelle erst Zellen für die neuen Zeilen an der alten Stelle
                // (teure SwiftUI-Messung) und gleich danach wieder die alten → Hänger beim Hochscrollen.
                // Direkt danach aber layouten (an der neuen Stelle = vorhandene Zellen): sonst schiebt das aufgeschobene Layout
                // der Einfüge-Aktualisierung den Offset wieder zurück → Sprung um die ganze neue Seite.
                let anchor = captureAnchor()
                UIView.performWithoutAnimation {
                    dataSource.apply(snap, animatingDifferences: false)
                    restore(anchor)
                    table.layoutIfNeeded()
                    restore(anchor)
                }
            case .update:
                let newLast = new.last?.id
                UIView.performWithoutAnimation { dataSource.apply(snap, animatingDifferences: false) }
                if !positioned { positionInitially() } else if newLast != oldLast, let newLast,
                   wasNearBottom || rows[newLast]?.mine == true {
                    scrollToBottom(animated: true)
                }
            }
        }

        private func positionInitially() {
            guard let table else { return }
            if let id = pendingScroll {
                pendingScroll = nil
                scroll(to: id, animated: false)
            } else {
                // zweimal: nach der ersten Runde kennen die untersten Zellen ihre echte Höhe
                for _ in 0..<3 {
                    table.layoutIfNeeded()
                    table.scrollToBottom(animated: false)
                }
            }
            positioned = true
            UIView.animate(withDuration: 0.12) { table.alpha = 1 }
            #if DEBUG
            FrameMonitor.shared.note("open.visible", since: openedAt)
            if let v = ProcessInfo.processInfo.environment["THREAD_PERF_AUTOSCROLL"], let speed = Double(v), autoLink == nil {
                startAutoScroll(speed: speed)
            }
            #endif
        }

        #if DEBUG
        // Leistungsmessung: gleichmäßig bis zum ersten Eintrag hochscrollen (pt/s), Nachladen läuft wie beim Wischen mit.
        // Ohne XCTest-Abfragen während des Scrollens – die bauen bei jeder Abfrage alle geladenen Zeilen auf.
        private var autoLink: CADisplayLink?
        private var autoSpeed = 0.0, autoLast = 0.0, autoStart = 0.0
        private var autoStalls = 0

        private func startAutoScroll(speed: Double) {
            autoSpeed = speed
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(6))  // erst nach den Öffnen-Prüfungen des Tests (XCTest-Abfragen blockieren)
                let l = CADisplayLink(target: self, selector: #selector(autoTick(_:)))
                l.add(to: .main, forMode: .common)
                autoLink = l
                autoStart = CACurrentMediaTime()
                FrameMonitor.shared.autoScrolling = true
            }
        }

        @objc private func autoTick(_ l: CADisplayLink) {
            guard let table, let timeline else { return }
            defer { autoLast = l.timestamp }
            guard autoLast > 0 else { return }
            let top = -table.adjustedContentInset.top
            let y = max(top, table.contentOffset.y - autoSpeed * (l.timestamp - autoLast))
            table.contentOffset.y = y
            guard y <= top else { return }
            if timeline.hasOlder { autoStalls += 1; return }  // oben angeschlagen, ältere Seite noch nicht da
            l.invalidate()
            autoLink = nil
            FrameMonitor.shared.autoScrolling = false
            FrameMonitor.shared.note("autoscroll.done rows=\(timeline.rows.count) stalls=\(autoStalls)", since: autoStart)
        }
        #endif

        private var pendingScroll: String?
        /// während `apply` meldet die Tabelle noch den alten Offset (vor dem Anker) → kein Nachladen auslösen
        private var applying = false

        private func captureAnchor() -> (id: String, delta: CGFloat)? {
            guard let table, let dataSource else { return nil }
            let visible = table.indexPathsForVisibleRows ?? []
            guard let ip = visible.first(where: { table.rectForRow(at: $0).maxY > table.contentOffset.y + table.adjustedContentInset.top })
                    ?? visible.first, let id = dataSource.itemIdentifier(for: ip) else { return nil }
            return (id, table.rectForRow(at: ip).minY - table.contentOffset.y)
        }

        private func restore(_ a: (id: String, delta: CGFloat)?) {
            guard let a, let table, let ip = dataSource?.indexPath(for: a.id) else { return }
            let y = table.rectForRow(at: ip).minY - a.delta
            table.contentOffset = CGPoint(x: 0, y: y)
        }

        func update(highlight new: String?) {
            guard new != highlight else { return }
            let old = highlight
            highlight = new
            guard let dataSource else { return }
            var snap = dataSource.snapshot()
            let ids = [old, new].compactMap { $0 }.filter { snap.indexOfItem($0) != nil }
            guard !ids.isEmpty else { return }
            snap.reconfigureItems(ids)
            dataSource.apply(snap, animatingDifferences: false)
        }

        /// Mehrfachauswahl: nur die Zeilen neu zeichnen, deren Haken sich ändert (beim Ein-/Ausschalten alle sichtbaren)
        func update(selection new: Set<String>?) {
            guard new != selection else { return }
            let old = selection
            selection = new
            guard let dataSource, let table else { return }
            var snap = dataSource.snapshot()
            let ids: [String]
            if (old == nil) != (new == nil) {
                ids = (table.indexPathsForVisibleRows ?? []).compactMap { dataSource.itemIdentifier(for: $0) }
                heights.removeAll()
            } else {
                ids = Array((old ?? []).symmetricDifference(new ?? [])).filter { snap.indexOfItem($0) != nil }
            }
            guard !ids.isEmpty else { return }
            snap.reconfigureItems(ids)
            dataSource.apply(snap, animatingDifferences: false)
        }

        // MARK: Scrollen

        func scroll(to id: String, animated: Bool) {
            guard let table, let dataSource else { return }
            guard positioned else { pendingScroll = id; return }
            guard let ip = dataSource.indexPath(for: id) else { return }
            let near = (table.indexPathsForVisibleRows ?? []).contains { abs($0.row - ip.row) < 15 }
            if animated && near {
                table.scrollToRow(at: ip, at: .middle, animated: true)
            } else {
                // weit weg: erst ohne Animation hinspringen, dann mit gemessenen Höhen genau ausrichten
                for _ in 0..<3 {
                    table.scrollToRow(at: ip, at: .middle, animated: false)
                    table.layoutIfNeeded()
                }
            }
        }

        func scrollToBottom(animated: Bool) {
            table?.scrollToBottom(animated: animated)
        }

        func scrollViewDidScroll(_ sv: UIScrollView) {
            guard positioned, !applying, let timeline, timeline.hasOlder else { return }
            // rechtzeitig vor dem oberen Rand nachladen (Threema: 1.500 pt), Daten liegen lokal → kein Warten
            if sv.contentOffset.y + sv.adjustedContentInset.top < 2500 { timeline.loadOlder() }
        }

        // MARK: Höhen

        func tableView(_ tv: UITableView, estimatedHeightForRowAt ip: IndexPath) -> CGFloat {
            guard let id = dataSource?.itemIdentifier(for: ip), let row = rows[id] else { return 70 }
            if heightWidth != tv.bounds.width { heightWidth = tv.bounds.width; heights.removeAll() }
            return heights[id] ?? Self.estimate(row, width: tv.bounds.width)
        }

        func tableView(_ tv: UITableView, willDisplay cell: UITableViewCell, forRowAt ip: IndexPath) {
            if let id = dataSource?.itemIdentifier(for: ip) { heights[id] = cell.bounds.height }
        }

        func tableView(_ tv: UITableView, didEndDisplaying cell: UITableViewCell, forRowAt ip: IndexPath) {
            if let id = dataSource?.itemIdentifier(for: ip), cell.bounds.height > 1 { heights[id] = cell.bounds.height }
        }

        /// Schätzung ohne Layout (für Zeilen, die noch nie angezeigt wurden): je Art aus Textlänge bzw. Metadaten.
        static func estimate(_ r: TimelineRow, width: CGFloat) -> CGFloat {
            let m = r.message
            var h: CGFloat = r.compactTop ? 2 : 6
            if r.dayPill != nil { h += 41 }
            if r.unreadCount != nil { h += 38 }
            if r.authorName != nil { h += 18 }
            if m.replyTo != nil { h += 50 }
            if !r.reactions.isEmpty { h += 33 }
            let textW = max(120, min(320, width - 56) - 24)
            func lines(_ s: String) -> CGFloat {
                let perLine = max(10, textW / 8.6)
                return s.split(separator: "\n", omittingEmptySubsequences: false)
                    .reduce(0) { $0 + max(1, ceil(CGFloat($1.count) / perLine)) }
            }
            switch m.kind {
            case .text: h += lines(m.body) * 22 + 14 + 17
            case .image, .video:
                let w = CGFloat(max(1, m.payload.w ?? 4)), hh = CGFloat(max(1, m.payload.h ?? 3))
                h += 250 / min(max(w / hh, 0.6), 1.8) + 4 + 20 + (m.body.isEmpty ? 0 : lines(m.body) * 22 + 6)
            case .voice: h += 72
            case .file: h += 82
            case .location: h += 212
            case .poll: h += 92 + CGFloat(m.payload.options?.count ?? 2) * 46
            case .checklist: h += 104 + CGFloat(r.items.count) * 32
            }
            return ceil(h)
        }

        // MARK: Wischen zum Antworten

        // MARK: Menü beim langen Drücken (Reaktionsleiste + Aktionen)

        func tableView(_ tableView: UITableView, contextMenuConfigurationForRowAt indexPath: IndexPath, point: CGPoint) -> UIContextMenuConfiguration? {
            guard selection == nil, let id = dataSource?.itemIdentifier(for: indexPath), rows[id] != nil else { return nil }
            return UIContextMenuConfiguration(identifier: id as NSString, previewProvider: nil) { [weak self] _ in
                guard let self, let row = self.rows[id], let model = self.model else { return nil }
                return MessageMenuBuilder.uiMenu(row: row, model: model, actions: self.actions, presenter: self.table)
            }
        }

        func tableView(_ tableView: UITableView, previewForHighlightingContextMenuWithConfiguration c: UIContextMenuConfiguration) -> UITargetedPreview? {
            menuPreview(c)
        }

        func tableView(_ tableView: UITableView, previewForDismissingContextMenuWithConfiguration c: UIContextMenuConfiguration) -> UITargetedPreview? {
            menuPreview(c)
        }

        /// Nur die Bubble anheben, nicht die ganze Zeile
        private func menuPreview(_ c: UIContextMenuConfiguration) -> UITargetedPreview? {
            guard let id = c.identifier as? String, let ip = dataSource?.indexPath(for: id), let cell = table?.cellForRow(at: ip),
                  cell.window != nil else { return nil }
            let p = UIPreviewParameters()
            p.backgroundColor = .clear
            if let f = BubbleFrames.frames[id], !f.isEmpty {
                p.visiblePath = UIBezierPath(roundedRect: f, cornerRadius: Theme.bubbleRadius)
            }
            return UITargetedPreview(view: cell.contentView, parameters: p)
        }

        func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
            guard let pan = g as? UIPanGestureRecognizer, let v = pan.view else { return false }
            let vel = pan.velocity(in: v)
            return selection == nil && abs(vel.x) > abs(vel.y) * 1.5
        }

        @objc private func swipe(_ g: UIPanGestureRecognizer) {
            guard let table else { return }
            switch g.state {
            case .began:
                let p = g.location(in: table)
                guard let ip = table.indexPathForRow(at: p), let cell = table.cellForRow(at: ip) else { return }
                swipeCell = cell
                swipeID = dataSource?.itemIdentifier(for: ip)
            case .changed:
                guard let cell = swipeCell else { return }
                // nach rechts = antworten, nach links = Details
                let x = min(80, max(-80, g.translation(in: table).x))
                cell.contentView.transform = CGAffineTransform(translationX: x, y: 0)
                replyArrow.sizeToFit()
                replyArrow.center = CGPoint(x: 4 + replyArrow.bounds.width / 2, y: cell.frame.maxY - 26)
                replyArrow.alpha = x > 20 ? min(1, x / 55) : 0
                table.bringSubviewToFront(replyArrow)
                detailsArrow.sizeToFit()
                detailsArrow.center = CGPoint(x: table.bounds.width - 4 - detailsArrow.bounds.width / 2, y: cell.frame.maxY - 26)
                detailsArrow.alpha = x < -20 ? min(1, -x / 55) : 0
                table.bringSubviewToFront(detailsArrow)
            default:
                guard let cell = swipeCell else { return }
                let x = g.translation(in: table).x
                if g.state == .ended, x >= 55, let id = swipeID, let m = rows[id]?.message {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    actions.onReply(m)
                } else if g.state == .ended, x <= -55, let id = swipeID, let m = rows[id]?.message {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    actions.onDetails(m)
                }
                UIView.animate(withDuration: 0.25, delay: 0, usingSpringWithDamping: 0.8, initialSpringVelocity: 0) {
                    cell.contentView.transform = .identity
                    self.replyArrow.alpha = 0
                    self.detailsArrow.alpha = 0
                }
                swipeCell = nil
                swipeID = nil
            }
        }
    }
}

/// Tabelle, die beim Ändern der Höhe (Tastatur, Eingabeleiste) unten bleibt, wenn sie unten war.
final class ChatTableView: UITableView {
    private var lastSize: CGSize = .zero
    var onWidthChange: (() -> Void)?

    var isNearBottom: Bool { distanceFromBottom(height: bounds.height) < 80 }

    private func distanceFromBottom(height: CGFloat) -> CGFloat {
        contentSize.height + adjustedContentInset.bottom - (contentOffset.y + height)
    }

    func scrollToBottom(animated: Bool) {
        let n = numberOfSections > 0 ? numberOfRows(inSection: 0) : 0
        guard n > 0 else { return }
        scrollToRow(at: IndexPath(row: n - 1, section: 0), at: .bottom, animated: animated)
    }

    override func layoutSubviews() {
        let size = bounds.size
        let stick = lastSize.height > 0 && size.height != lastSize.height && distanceFromBottom(height: lastSize.height) < 80
        if lastSize.width > 0 && size.width != lastSize.width { onWidthChange?() }
        lastSize = size
        super.layoutSubviews()
        if stick { scrollToBottom(animated: false) }
    }
}

#else
import AppKit

/// Mac: Verlauf als NSTableView – gleiches Prinzip wie auf dem iPhone. Die frühere SwiftUI-Liste (LazyVStack mit
/// Scroll-Anker) geriet bei verschieden hohen Blasen in eine endlose Layout-Schleife (100 % CPU, „reagiert nicht“).
/// Hier bestimmt nur diese Klasse die Zeilenhöhen: einmal gemessen, je Breite gemerkt; Rückmeldungen einer Blase
/// (z. B. Vorschaubild geladen) werden gesammelt, höchstens einmal je Durchlauf übernommen und je Zeile begrenzt.
/// Ältere Einträge kommen erst in die Tabelle, wenn ihre Höhe feststeht (`staged`) – so verschiebt sich beim Scrollen
/// nichts nachträglich, und niemand wird zurückgezogen.
struct ChatHistory: NSViewRepresentable {
    let model: AppModel
    let timeline: ChatTimeline
    /// nur damit SwiftUI bei neuen Ständen `updateNSView` aufruft
    let version: Int
    var highlight: String?
    var selection: Set<String>?
    var scrollRequest: ScrollRequest?
    var actions: BubbleActions

    func makeCoordinator() -> Coordinator { Coordinator(model: model, timeline: timeline) }

    func makeNSView(context: Context) -> HistoryScrollView {
        let sv = HistoryScrollView()
        context.coordinator.attach(sv)
        return sv
    }

    func updateNSView(_ sv: HistoryScrollView, context: Context) {
        let c = context.coordinator
        c.actions = actions
        if timeline.loaded && timeline.version != c.appliedVersion { c.applyTimeline() }
        c.update(highlight: highlight, selection: selection)
        if let r = scrollRequest, r.token != c.lastScrollToken {
            c.lastScrollToken = r.token
            c.scroll(to: r.id, animated: r.animated)
        }
    }

    static func dismantleNSView(_ sv: HistoryScrollView, coordinator: Coordinator) { coordinator.detach() }

    @MainActor
    final class Coordinator: NSObject, NSTableViewDataSource, NSTableViewDelegate {
        let model: AppModel
        let timeline: ChatTimeline
        var actions = BubbleActions()
        var appliedVersion = -1
        var lastScrollToken: UUID?
        /// Markieren über mehrere Einträge (Klicken + Ziehen, ⌘C)
        private let textSelection = MacTextSelection()
        private weak var scrollView: HistoryScrollView?
        private let table = HistoryTableView()
        /// Zeilen in der Tabelle = das Ende des geladenen Verlaufs; davor warten `staged` auf ihre Höhen
        private var rows: [TimelineRow] = []
        private var staged: [TimelineRow] = []
        private var index: [String: Int] = [:]
        private var highlight: String?
        private var selection: Set<String>?
        private var positioned = false
        private var pendingScroll: String?
        private var applying = false
        private var observer: NSObjectProtocol?

        // Höhen
        private var heights: [String: CGFloat] = [:]
        private var width: CGFloat = 0
        private var reported: [String: CGFloat] = [:]
        private var reportScheduled = false
        #if DEBUG
        /// wie oft eine Zeile nachträglich ihre Höhe ändern musste (Prüfstand)
        static var debugCorrections = 0
        static var debugCorrectionLog: [String] = []
        #endif
        private var reportCount: [String: Int] = [:]
        private var pump: Task<Void, Never>?
        private lazy var sizer = NSHostingController(rootView: AnyView(EmptyView()))

        init(model: AppModel, timeline: ChatTimeline) {
            self.model = model
            self.timeline = timeline
        }

        func attach(_ sv: HistoryScrollView) {
            scrollView = sv
            BubbleText.Palette.shared.set(text: NSColor(Theme.text1Bubble), link: NSColor(Theme.link))
            let col = NSTableColumn(identifier: .init("eintrag"))
            col.resizingMask = .autoresizingMask
            table.addTableColumn(col)
            table.headerView = nil
            table.style = .plain
            table.backgroundColor = .clear
            table.intercellSpacing = .zero
            table.selectionHighlightStyle = .none
            table.allowsTypeSelect = false
            table.focusRingType = .none
            table.usesAutomaticRowHeights = false
            table.columnAutoresizingStyle = .uniformColumnAutoresizingStyle
            table.dataSource = self
            table.delegate = self
            sv.documentView = table
            sv.drawsBackground = false
            sv.hasVerticalScroller = true
            sv.automaticallyAdjustsContentInsets = false
            sv.contentInsets = NSEdgeInsets(top: 8, left: 0, bottom: 12, right: 0)
            sv.alphaValue = 0
            sv.onUserScroll = { [weak self] in self?.following = 0 }
            sv.onResize = { [weak self] stick in self?.resized(stickToBottom: stick) }
            sv.contentView.postsBoundsChangedNotifications = true
            observer = NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: sv.contentView, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.scrolled() }
            }
            let model = self.model
            textSelection.openURL = { url in if !model.open(link: url) { NSWorkspace.shared.open(url) } }
            textSelection.start()
            #if DEBUG
            if let f = ProcessInfo.processInfo.environment["THREAD_SELECT_TEST"] {
                Task {
                    try? await Task.sleep(for: .seconds(4))
                    if f.hasSuffix("-scroll.txt") { await textSelection.debugDragUpward(to: f) } else { textSelection.debugDragAcross(to: f) }
                }
            }
            #endif
        }

        func detach() {
            pump?.cancel()
            pump = nil
            textSelection.stop()
            if let observer { NotificationCenter.default.removeObserver(observer) }
            observer = nil
        }

        // MARK: Zeilen

        private func content(_ row: TimelineRow, measuring: Bool = false) -> AnyView {
            let model = self.model
            let id = row.id
            let v = TimelineRowView(row: row, highlighted: highlight == id, selected: selection.map { $0.contains(id) }, actions: actions)
                .environment(model)
                .environment(\.macTextSelection, measuring ? nil : textSelection)
                .environment(\.bubbleMeasuring, measuring)
                .environment(\.openURL, OpenURLAction { url in model.open(link: url) ? .handled : .systemAction })
                .fixedSize(horizontal: false, vertical: true)
            if measuring { return AnyView(v) }
            return AnyView(v.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { [weak self] h in self?.report(id, h) }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top))
        }

        func numberOfRows(in tableView: NSTableView) -> Int { rows.count }
        func tableView(_ t: NSTableView, shouldSelectRow row: Int) -> Bool { false }

        func tableView(_ t: NSTableView, viewFor column: NSTableColumn?, row i: Int) -> NSView? {
            guard rows.indices.contains(i) else { return nil }
            let kind = NSUserInterfaceItemIdentifier(rows[i].message.kind.rawValue)
            let cell = t.makeView(withIdentifier: kind, owner: nil) as? HistoryCell ?? HistoryCell(kind)
            cell.show(rows[i].id, content(rows[i]))
            return cell
        }

        func tableView(_ t: NSTableView, heightOfRow i: Int) -> CGFloat {
            guard rows.indices.contains(i) else { return 1 }
            return heights[rows[i].id] ?? Self.estimate(rows[i], width: width)
        }

        // MARK: Höhen

        private func measure(_ row: TimelineRow) -> CGFloat {
            sizer.rootView = content(row, measuring: true)
            return max(1, ceil(sizer.sizeThatFits(in: CGSize(width: width, height: 100_000)).height))
        }

        @discardableResult
        private func measureMissing(_ range: Range<Int>) -> IndexSet {
            var done = IndexSet()
            guard width > 1 else { return done }
            for i in range.clamped(to: 0..<rows.count) where heights[rows[i].id] == nil {
                heights[rows[i].id] = measure(rows[i])
                done.insert(i)
            }
            return done
        }

        /// Restliche Zeilen in kleinen Häppchen messen: erst die in der Tabelle (nach Breitenwechsel oder Sprung), dann die
        /// wartenden älteren. Die Tabelle erfährt es jeweils nur einmal am Stück.
        private func startPump() {
            guard pump == nil else { return }
            pump = Task { [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: .milliseconds(8))
                    guard let self, !Task.isCancelled else { return }
                    if !self.pumpOnce() { self.pump = nil; return }
                }
            }
        }

        /// neu gemessene Zeilen, von denen die Tabelle noch nichts weiß
        private var fresh: Set<String> = []

        private func pumpOnce() -> Bool {
            guard width > 1, positioned else { return false }
            let end = CACurrentMediaTime() + 0.005
            func late() -> Bool { CACurrentMediaTime() > end }
            // 0. Sichtbares zuerst und sofort übernehmen
            let seen = measureMissing(visibleRange).union(IndexSet(visibleRange.clamped(to: 0..<rows.count).filter { fresh.contains(rows[$0].id) }))
            if !seen.isEmpty {
                for i in seen { fresh.remove(rows[i].id) }
                keepingPlace { table.noteHeightOfRows(withIndexesChanged: seen) }
                return true
            }
            // 1. Zeilen in der Tabelle ohne genaue Höhe, vom Sichtbaren aus
            let from = min(visibleRange.lowerBound, rows.count)
            for part in [Array(from..<rows.count), Array((0..<from).reversed())] {
                for i in part where heights[rows[i].id] == nil {
                    if late() { return true }
                    heights[rows[i].id] = measure(rows[i])
                    fresh.insert(rows[i].id)
                }
            }
            if !fresh.isEmpty {
                let set = IndexSet(fresh.compactMap { index[$0] })
                fresh = []
                if !set.isEmpty { keepingPlace { table.noteHeightOfRows(withIndexesChanged: set) } }
                return true
            }
            // 2. ältere Zeilen, die jüngsten zuerst; in Blöcken von höchstens 50 davorsetzen
            guard !staged.isEmpty else { scrolled(); return false }
            let block = staged.suffix(50)
            for r in block.reversed() where heights[r.id] == nil {
                if late() { return true }
                heights[r.id] = measure(r)
            }
            prepend(block.count)
            return true
        }

        /// Die letzten `n` wartenden Zeilen vor den Anfang der Tabelle setzen; das Sichtbare bleibt stehen.
        private func prepend(_ n: Int) {
            let n = min(n, staged.count)
            guard n > 0 else { return }
            let block = Array(staged.suffix(n))
            staged.removeLast(n)
            keepingPlace {
                take(block + rows)
                table.insertRows(at: IndexSet(0..<n), withAnimation: [])
            }
        }

        private func take(_ new: [TimelineRow]) {
            rows = new
            index = Dictionary(new.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { a, _ in a })
        }

        /// Eine Blase meldet ihre echte Höhe. Sammeln und gebündelt übernehmen; eine Zeile, die ständig andere Werte
        /// meldet, wird nach 12 Änderungen in Folge nicht mehr beachtet.
        private func report(_ id: String, _ h: CGFloat) {
            let h = ceil(h)
            guard h > 1, index[id] != nil, abs((heights[id] ?? 0) - h) > 0.5, reportCount[id, default: 0] < 12 else { return }
            reported[id] = h
            guard !reportScheduled else { return }
            reportScheduled = true
            DispatchQueue.main.async { [weak self] in self?.applyReports() }
        }

        private func applyReports() {
            reportScheduled = false
            var changed = IndexSet()
            for (id, h) in reported {
                guard let i = index[id] else { continue }
                #if DEBUG
                Self.debugCorrections += 1
                Self.debugCorrectionLog.append("Zeile \(i)/\(rows.count) \(id.prefix(12)): \(heights[id].map { "\($0)" } ?? "ungemessen") -> \(h), Breite \(width)")
                #endif
                heights[id] = h
                reportCount[id, default: 0] += 1
                changed.insert(i)
            }
            reported = [:]
            guard !changed.isEmpty else { return }
            keepingPlace { table.noteHeightOfRows(withIndexesChanged: changed) }
        }

        private func resized(stickToBottom: Bool) {
            let w = scrollView?.contentSize.width ?? 0
            guard w > 1 else { return }
            if abs(w - width) > 0.5 {
                // Blasen sind höchstens 560 breit: ab 700 ändert sich an den Zeilenhöhen nichts mehr
                let same = width > 1 && min(w, 700) == min(width, 700)
                width = w
                if same {
                    if stickToBottom { scrollToBottom(animated: false) }
                    return
                }
                heights = [:]
                fresh = []
                reported = [:]
                reportCount = [:]
                guard positioned else { positionInitially(); return }
                guard !rows.isEmpty else { return }
                let vis = visibleRange
                let anchor = captureAnchor()
                measureMissing((vis.lowerBound - 5)..<(vis.upperBound + 5))
                withoutAnimation { table.noteHeightOfRows(withIndexesChanged: IndexSet(0..<rows.count)) }
                if stickToBottom { scrollToBottom(animated: false) } else { restore(anchor) }
                startPump()
            } else if stickToBottom {
                scrollToBottom(animated: false)
            }
        }

        private var visibleRange: Range<Int> {
            let r = table.rows(in: table.visibleRect)
            return r.length > 0 ? r.location..<(r.location + r.length) : max(0, rows.count - 1)..<rows.count
        }

        private func withoutAnimation(_ f: () -> Void) {
            NSAnimationContext.beginGrouping()
            NSAnimationContext.current.duration = 0
            NSAnimationContext.current.allowsImplicitAnimation = false
            f()
            NSAnimationContext.endGrouping()
        }

        /// Höhen/Zeilen ändern, ohne dass sich das Sichtbare verschiebt (unten bleibt unten)
        private func keepingPlace(_ change: () -> Void) {
            let bottom = wantsBottom
            let anchor = captureAnchor()
            applying = true
            withoutAnimation(change)
            if bottom { scrollToBottom(animated: false) } else { restore(anchor) }
            applying = false
        }

        // MARK: Daten übernehmen

        func applyTimeline() {
            appliedVersion = timeline.version
            let new = timeline.rows
            for id in timeline.changed { heights[id] = nil; reportCount[id] = nil }
            textSelection.update(rows: new)
            guard positioned else { positionInitially(); return }
            // Tabelle zeigt weiter dasselbe Ende des Verlaufs; was davor neu ist, wartet auf seine Höhen
            let place = Dictionary(new.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { a, _ in a })
            let start = rows.lazy.compactMap { place[$0.id] }.first ?? max(0, new.count - 30)
            let shown = Array(new[start...])
            staged = Array(new[..<start])
            let oldIDs = rows.map(\.id), newIDs = shown.map(\.id)
            let changedIDs = Set(timeline.changed)
            let nearBottom = scrollView?.isNearBottom ?? true, atBottom = wantsBottom
            let anchor = captureAnchor()
            var structure = false
            if newIDs != oldIDs || !changedIDs.isDisjoint(with: newIDs) {
                applying = true
                withoutAnimation {
                    take(shown)
                    if newIDs == oldIDs {
                        // nur Inhalte
                    } else if newIDs.count > oldIDs.count && newIDs.prefix(oldIDs.count).elementsEqual(oldIDs) {
                        measureMissing(oldIDs.count..<newIDs.count)
                        table.insertRows(at: IndexSet(oldIDs.count..<newIDs.count), withAnimation: [])
                    } else {
                        table.reloadData()
                    }
                    structure = newIDs != oldIDs
                    // sichtbare geänderte Zeilen an Ort und Stelle neu zeichnen, unsichtbare holen sich den Stand beim Anzeigen
                    measureMissing(visibleRange)
                    // wenige Änderungen (etwa „übertragen“ kurz nach dem Ablegen) auch außerhalb des Sichtbaren sofort messen:
                    // sonst stünde die Zeile bis zum Hinscrollen mit geschätzter Höhe da
                    if changedIDs.count <= 10 { for i in changedIDs.compactMap({ index[$0] }) { measureMissing(i..<(i + 1)) } }
                    refreshCells(changedIDs)
                    let changed = IndexSet(changedIDs.compactMap { index[$0] })
                    if !changed.isEmpty { table.noteHeightOfRows(withIndexesChanged: changed) }
                }
                // Nur ein hier geschriebener Eintrag holt den Verlauf nach unten; einer von einem anderen Gerät nur,
                // wenn man ohnehin unten ist – sonst springt es beim Lesen weg.
                let added = structure && newIDs.last != oldIDs.last && index[oldIDs.last ?? ""] != nil
                if added, nearBottom || (shown.last?.mine == true && shown.last?.deviceSymbol == nil) {
                    scrollToBottom(animated: true)
                } else if atBottom {
                    scrollToBottom(animated: false)
                } else {
                    restore(anchor)
                }
                applying = false
            }
            startPump()
        }

        private func refreshCells(_ ids: Set<String>) {
            guard !ids.isEmpty else { return }
            table.enumerateAvailableRowViews { rv, i in
                guard self.rows.indices.contains(i), ids.contains(self.rows[i].id), let cell = rv.view(atColumn: 0) as? HistoryCell else { return }
                cell.show(self.rows[i].id, self.content(self.rows[i]))
            }
        }

        private func positionInitially() {
            guard !positioned, width > 1, timeline.loaded, appliedVersion >= 0, let sv = scrollView else { return }
            // nur das Ende zeigen (genau gemessen, zwei Fensterhöhen); der Rest folgt in Häppchen
            let all = timeline.rows
            var n = 0, sum: CGFloat = 0
            while n < all.count, n < 40, sum < sv.contentSize.height * 2 {
                n += 1
                let r = all[all.count - n]
                let h = heights[r.id] ?? measure(r)
                heights[r.id] = h
                sum += h
            }
            take(Array(all.suffix(n)))
            staged = Array(all.dropLast(n))
            table.reloadData()
            positioned = true
            if let id = pendingScroll { pendingScroll = nil; scroll(to: id, animated: false) } else { scrollToBottom(animated: false) }
            sv.alphaValue = 1
            startPump()
            #if DEBUG
            if let f = ProcessInfo.processInfo.environment["THREAD_STRESS"], !Self.stressed { Self.stressed = true; stress(f) }
            #endif
        }

        #if DEBUG
        private static var stressed = false
        /// Nur Debug (THREAD_STRESS=<Datei>): bis ganz nach oben scrollen, Fenstergröße mehrfach ändern, nach unten springen;
        /// schreibt längsten Haupt-Thread-Block und Kontrollen (Zeilen lückenlos, gemeldete Höhe = Zellenhöhe) in die Datei.
        private func stress(_ file: String) {
            Task { @MainActor [self] in
                var log = "", longest = 0.0, over50 = 0, lastTick = CACurrentMediaTime()
                let beat = Timer(timeInterval: 0.004, repeats: true) { _ in
                    MainActor.assumeIsolated {
                        let n = CACurrentMediaTime(); let d = n - lastTick - 0.004; lastTick = n
                        longest = max(longest, d); if d > 0.05 { over50 += 1 }
                    }
                }
                RunLoop.main.add(beat, forMode: .common)
                @MainActor func note(_ s: String) {
                    log += s + String(format: " | Zeilen %d, laengster Block %.0f ms, ueber 50 ms: %d\n", rows.count, longest * 1000, over50)
                    longest = 0; over50 = 0
                    try? log.write(toFile: file, atomically: true, encoding: .utf8)
                }
                try? await Task.sleep(for: .seconds(3)); note("Leerlauf nach Oeffnen")
                guard let sv = scrollView, let win = sv.window else { return }
                let t0 = CACurrentMediaTime()
                while CACurrentMediaTime() - t0 < 25 {
                    let y = sv.contentView.bounds.minY
                    if y <= 0 && !timeline.hasOlder { break }
                    sv.setOffset(y - 60, animated: false)
                    try? await Task.sleep(for: .milliseconds(8))
                }
                note("Hochscrollen bis Anfang erreicht=\(!timeline.hasOlder)")
                let f0 = win.frame
                for w in [900.0, 1500, 1000, 1700, 1100] {
                    win.setFrame(NSRect(x: f0.minX, y: f0.minY, width: w, height: f0.height), display: true)
                    try? await Task.sleep(for: .milliseconds(500))
                }
                note("Fenstergroesse 5x")
                scrollToBottom(animated: false)
                try? await Task.sleep(for: .seconds(2))
                var bad = 0
                table.enumerateAvailableRowViews { rv, i in
                    guard self.rows.indices.contains(i), rv.frame.intersects(self.table.visibleRect) else { return }
                    let m = self.measure(self.rows[i])
                    if abs(m - rv.frame.height) > 1.5 {
                        bad += 1
                        log += "  \(self.rows[i].message.kind) gemessen \(m) Tabelle \(rv.frame.height) gemerkt \(self.heights[self.rows[i].id] ?? -1) Korrekturen \(self.reportCount[self.rows[i].id] ?? 0) neu=\(self.rows[i].unreadCount ?? 0) bild=\(self.rows[i].thumbURL != nil)\n"
                    }
                }
                note("Unten: am Ende=\(sv.isNearBottom), sichtbare Zeilen mit falscher Hoehe=\(bad)")
                beat.invalidate()
                log += "FERTIG\n"; try? log.write(toFile: file, atomically: true, encoding: .utf8)
            }
        }
        #endif

        func update(highlight h: String?, selection s: Set<String>?) {
            guard h != highlight || s != selection else { return }
            var ids = Set([highlight, h].compactMap { $0 })
            let toggled = (s == nil) != (selection == nil)
            if toggled { ids = Set(rows.map(\.id)) } else if s != selection { ids.formUnion((s ?? []).symmetricDifference(selection ?? [])) }
            highlight = h
            selection = s
            if toggled { textSelection.enabled = s == nil }
            refreshCells(ids)
        }

        // MARK: Scrollen

        private func scrolled() {
            guard positioned, !applying, staged.isEmpty, let sv = scrollView, timeline.hasOlder else { return }
            if sv.contentView.bounds.minY < max(6000, 6 * sv.contentView.bounds.height) { timeline.loadOlder() }
        }

        private func captureAnchor() -> (id: String, delta: CGFloat)? {
            guard let clip = scrollView?.contentView else { return nil }
            let top = clip.bounds.minY + 8
            let i = table.row(at: NSPoint(x: 4, y: max(0, top)))
            guard rows.indices.contains(i) else { return nil }
            return (rows[i].id, table.rect(ofRow: i).minY - clip.bounds.minY)
        }

        private func restore(_ a: (id: String, delta: CGFloat)?) {
            guard let a, let i = index[a.id] else { return }
            scrollView?.setOffset(table.rect(ofRow: i).minY - a.delta, animated: false)
        }

        func scrollToBottom(animated: Bool) {
            guard let sv = scrollView else { return }
            following = animated ? CACurrentMediaTime() + 1 : 0
            sv.setOffset(.greatestFiniteMagnitude, animated: animated) { [weak self] in
                // unterwegs kann noch etwas gewachsen sein
                guard let self, self.following > 0 else { return }
                self.following = 0
                self.scrollView?.setOffset(.greatestFiniteMagnitude, animated: false)
            }
        }

        /// läuft gerade eine Bewegung nach ganz unten? Dann gilt das Ziel, nicht die Zwischenposition.
        private var following: CFTimeInterval = 0
        private var wantsBottom: Bool { scrollView?.isAtBottom ?? true || CACurrentMediaTime() < following }

        func scroll(to id: String, animated: Bool) {
            guard positioned else { pendingScroll = id; return }
            // Ziel wartet noch: alles bis dorthin (geschätzt) einsetzen, um das Ziel herum genau messen
            if index[id] == nil, let k = staged.firstIndex(where: { $0.id == id }) { prepend(staged.count - max(0, k - 20)); startPump() }
            guard let i = index[id], let sv = scrollView else { return }
            let done = measureMissing((i - 12)..<(i + 12))
            if !done.isEmpty { withoutAnimation { table.noteHeightOfRows(withIndexesChanged: done) } }
            let r = table.rect(ofRow: i)
            let near = abs(r.midY - sv.contentView.bounds.midY) < 3 * sv.contentView.bounds.height
            sv.setOffset(r.midY - sv.contentView.bounds.height / 2, animated: animated && near)
        }

        /// Schätzung für noch nicht gemessene Zeilen
        static func estimate(_ r: TimelineRow, width: CGFloat) -> CGFloat {
            let m = r.message
            var h: CGFloat = (r.compactTop ? 4 : 8) + (r.dayPill != nil ? 41 : 0) + (r.unreadCount != nil ? 38 : 0)
            h += (m.replyTo != nil ? 50 : 0) + (r.reactions.isEmpty ? 0 : 33)
            let perLine = max(10, (max(160, min(560, width - 68)) - 24) / 7.2)
            func lines(_ s: String) -> CGFloat {
                s.split(separator: "\n", omittingEmptySubsequences: false).reduce(0) { $0 + max(1, ceil(CGFloat($1.count) / perLine)) }
            }
            switch m.kind {
            case .text: h += lines(m.body) * 17 + 34
            case .image, .video: h += 260 + (m.body.isEmpty ? 0 : lines(m.body) * 17 + 6)
            case .voice: h += 72
            case .file: h += 82
            case .location: h += 212
            case .poll: h += 92 + CGFloat(m.payload.options?.count ?? 2) * 46
            case .checklist: h += 104 + CGFloat(r.items.count) * 32
            }
            return ceil(h)
        }
    }
}

/// Zelle mit SwiftUI-Inhalt; ihre Größe bestimmt allein die Tabelle (keine Rückwirkung aufs Layout).
final class HistoryCell: NSView {
    private let host = NSHostingView(rootView: AnyView(EmptyView()))

    init(_ kind: NSUserInterfaceItemIdentifier) {
        super.init(frame: .zero)
        identifier = kind
        host.sizingOptions = []
        host.safeAreaRegions = []
        host.autoresizingMask = [.width, .height]
        host.frame = bounds
        addSubview(host)
    }

    required init?(coder: NSCoder) { nil }

    /// `.id`: wiederverwendete Zellen übernehmen keinen Zustand (geladenes Bild, Hover) des vorigen Eintrags
    func show(_ id: String, _ v: AnyView) { host.rootView = AnyView(v.id(id)) }
}

final class HistoryTableView: NSTableView {
    // Eingabefelder in Blasen (Checkliste) bekommen den Cursor sofort
    override func validateProposedFirstResponder(_ r: NSResponder, for e: NSEvent?) -> Bool { true }
    override var acceptsFirstResponder: Bool { false }
}

final class HistoryScrollView: NSScrollView {
    /// true = war unten und soll unten bleiben
    var onResize: ((Bool) -> Void)?
    private var last: NSSize = .zero

    private var maxOffset: CGFloat { max(-contentInsets.top, (documentView?.frame.height ?? 0) + contentInsets.bottom - contentView.bounds.height) }
    var isNearBottom: Bool { maxOffset - contentView.bounds.minY < 80 }
    /// wirklich ganz unten – nur dann hält der Verlauf das Ende fest
    var isAtBottom: Bool { maxOffset - contentView.bounds.minY < 2 }

    var onUserScroll: (() -> Void)?
    override func scrollWheel(with e: NSEvent) {
        onUserScroll?()
        super.scrollWheel(with: e)
    }

    func setOffset(_ y: CGFloat, animated: Bool, done: (@MainActor () -> Void)? = nil) {
        let p = NSPoint(x: 0, y: min(max(-contentInsets.top, y), maxOffset))
        if animated {
            NSAnimationContext.runAnimationGroup({ c in
                c.duration = 0.2
                contentView.animator().setBoundsOrigin(p)
            }, completionHandler: { MainActor.assumeIsolated { done?() } })
        } else {
            contentView.setBoundsOrigin(p)
        }
        reflectScrolledClipView(contentView)
    }

    override func setFrameSize(_ s: NSSize) {
        let stick = last == .zero || isNearBottom
        super.setFrameSize(s)
        guard s != last else { return }
        last = s
        tile()
        onResize?(stick)
    }
}
#endif
