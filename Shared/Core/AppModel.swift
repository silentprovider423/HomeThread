import Foundation
#if os(iOS)
import UIKit
#endif
import Network
import Observation
import SwiftUI

/// Zentraler Zustand der App: Anmeldung, lokale Datenbank, Abgleich und alle Nutzer-Aktionen.
/// Jede Aktion schreibt zuerst lokal (sofort sichtbar, auch offline) und legt eine Operation in die Warteschlange.
@Observable
final class AppModel {
    enum SyncState: Equatable { case idle, syncing, offline, error(String) }

    var session: Session?
    var store: LocalStore?
    /// Wird nach jeder Änderung hochgezählt; Ansichten lesen es, damit sie neu abfragen.
    var revision = 0
    var syncState: SyncState = .idle
    var lastSync: Date?
    var pending = 0
    var signedOutReason: String?
    var users: [UserInfo] = []
    var devices: [String: DeviceInfo] = [:]
    var appearance: Int = UserDefaults.standard.integer(forKey: "appearance") {
        didSet { UserDefaults.standard.set(appearance, forKey: "appearance") }
    }
    /// Vorschau (Titel, Bild) unter Links – holt die Angaben von der verlinkten Seite
    var linkPreviews: Bool = UserDefaults.standard.object(forKey: "linkPreviews") as? Bool ?? true {
        didSet { UserDefaults.standard.set(linkPreviews, forKey: "linkPreviews") }
    }
    /// Mac: Return legt ab (sonst ⌘↩)
    var returnSends: Bool = UserDefaults.standard.object(forKey: "returnSends") as? Bool ?? true {
        didSet { UserDefaults.standard.set(returnSends, forKey: "returnSends") }
    }

    private(set) var api: APIClient?
    private var syncTask: Task<Void, Never>?
    private var syncAgain = false
    private var timer: Timer?

    var me: String { session?.user.id ?? "" }
    var myDevice: String { session?.deviceId ?? "" }

    var statusText: String {
        switch syncState {
        case .syncing: return String(localized: "Abgleich läuft …")
        case .offline: return String(localized: "Offline – Änderungen werden später abgeglichen")
        case .error(let e): return e
        case .idle:
            if pending > 0 { return String(localized: "\(pending) Änderungen warten") }
            return String(localized: "Abgeglichen")
        }
    }

    /// Mac-Menü „Neuer Chat/Neue Gruppe“ → Seitenleiste zeigt den Dialog
    var requestNew: NewRoomFlow.Mode?
    /// Chat öffnen und zu einem Eintrag springen (Link auf einen Eintrag)
    var openRequest: ChatRoute?
    /// zählt hoch, wenn ein Link auf einen Eintrag zeigt, den es hier nicht (mehr) gibt
    var linkNotFound = 0
    /// iPhone: Reaktion beim Doppeltippen auf einen Eintrag ("" = aus)
    var quickReaction: String = UserDefaults.standard.string(forKey: "quickReaction") ?? "👍" {
        didSet { UserDefaults.standard.set(quickReaction, forKey: "quickReaction") }
    }
    /// Debug/Screenshots: Raum mit diesem Titel öffnen
    var debugOpen: String?
    /// Nur Debug (Mac): Aufklapp-Menü des Eintrags mit diesem Text öffnen
    var debugMenu: String?
    /// Debug/Screenshots: Info-Seite des geöffneten Raums zeigen
    var debugShowInfo = false
    var debugTab: Int?

    var colorScheme: ColorScheme? { appearance == 1 ? .light : appearance == 2 ? .dark : nil }

    /// laufende App (für Kurzbefehle/Siri, die im App-Prozess laufen)
    @ObservationIgnored nonisolated(unsafe) static weak var current: AppModel?

    init() {
        Self.current = self
        if let s = Session.load() { open(s) }
        watchNetwork()
    }

    @ObservationIgnored private let pathMonitor = NWPathMonitor()
    @ObservationIgnored private var online = true

    /// Netz zurück → Warteschlange sofort abschicken (statt auf den nächsten 15-s-Takt bzw. einen hängenden Versuch zu warten)
    private func watchNetwork() {
        pathMonitor.pathUpdateHandler = { [weak self] p in
            let ok = p.status == .satisfied
            Task { @MainActor in self?.networkChanged(ok) }
        }
        pathMonitor.start(queue: .global(qos: .utility))
    }

    private func networkChanged(_ ok: Bool) {
        let wasOnline = online
        online = ok
        if ok && !wasOnline && session != nil { syncSoon() }
    }

    // MARK: Sitzung

    static var platformName: String {
        #if os(iOS)
        return "ios"
        #else
        return "mac"
        #endif
    }

    static var defaultDeviceName: String {
        #if os(iOS)
        return UIDevice.current.name
        #else
        return Host.current().localizedName ?? "Mac"
        #endif
    }

    func open(_ s: Session) {
        let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("HomeThread/\(s.storageKey)", isDirectory: true)
        do {
            store = try LocalStore(root: root)
        } catch {
            signedOutReason = error.localizedDescription
            return
        }
        session = s
        api = APIClient(base: s.serverURL, token: s.token)
        pending = store?.pendingCount ?? 0
        signedOutReason = nil
        revision += 1
    }

    func login(server: String, username: String, password: String, code: String) async throws {
        let url = try APIClient.normalize(server)
        let c = APIClient(base: url)
        let r = try await c.login(username: username.trimmingCharacters(in: .whitespaces).lowercased(), password: password,
                                  code: code, deviceName: Self.defaultDeviceName, platform: Self.platformName)
        let s = Session(server: url.absoluteString, token: r.token, deviceId: r.deviceId, user: r.user)
        s.store()
        open(s)
        syncSoon()
    }

    /// Debug: Anmeldung über die Startumgebung (THREAD_SERVER + THREAD_TOKEN), nie gespeichert.
    func loginWithToken(server: String, token: String, reset: Bool) async throws {
        let url = try APIClient.normalize(server)
        let c = APIClient(base: url, token: token)
        let (u, did) = try await c.me()
        let s = Session(server: url.absoluteString, token: token, deviceId: did, user: u, ephemeral: true)
        if reset {
            let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("HomeThread/\(s.storageKey)", isDirectory: true)
            try? FileManager.default.removeItem(at: root)
        }
        open(s)
        syncSoon()
    }

    func signOut(revoke: Bool = true, reason: String? = nil) async {
        stopTimer()
        syncTask?.cancel()
        uploadTask?.cancel(); uploadPause?.cancel(); uploadTask = nil
        downloadTask?.cancel(); downloadTask = nil
        if revoke { try? await api?.logout() }
        await SpotlightIndex.clear(store)
        #if os(iOS)
        ShareInbox.clear()
        #endif
        if let s = session, !s.ephemeral { Session.clear() }
        if let root = store?.root { try? FileManager.default.removeItem(at: root) }
        store = nil
        session = nil
        api = nil
        users = []
        devices = [:]
        signedOutReason = reason
        revision += 1
    }

    // MARK: Abgleich

    func startTimer() {
        stopTimer()
        timer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.syncSoon() }
        }
        startWatch()
    }

    func stopTimer() {
        timer?.invalidate()
        timer = nil
        stopWatch()
    }

    // MARK: Sofort-Abgleich (wartende Anfrage)

    @ObservationIgnored private var watchTask: Task<Void, Never>?

    /// Solange die App vorne ist, liegt eine wartende Anfrage beim Server: Er antwortet, sobald ein anderes Gerät
    /// etwas ändert, und die App gleicht sofort ab. Der 15-s-Takt bleibt als Rückfallebene (und für ältere Server).
    private func startWatch() {
        guard watchTask == nil else { return }
        watchTask = Task { [weak self] in await self?.watchLoop() }
    }

    private func stopWatch() {
        watchTask?.cancel()
        watchTask = nil
    }

    private func watchLoop() async {
        var failures = 0
        while !Task.isCancelled {
            guard let api, let store, session != nil else { break }
            let started = Date()
            let since = store.cursor
            do {
                let page = try await api.sync(since: since, limit: 1, wait: 25)
                guard page.canWait else { break }   // älterer Server: nur der Takt
                if !page.changes.isEmpty || page.more {
                    syncSoon()
                    if let t = syncTask { await t.value }
                    // Abgleich kam nicht voran: nicht sofort wieder fragen, sonst dreht es sich im Kreis
                    if store.cursor == since {
                        failures += 1
                        try? await Task.sleep(for: .seconds(min(30, 3 * failures)))
                    } else { failures = 0 }
                } else if Date().timeIntervalSince(started) < 1 {
                    // sollte nicht vorkommen (Server hat nicht gewartet) – nicht im Kreis drehen
                    try? await Task.sleep(for: .seconds(5))
                } else { failures = 0 }
            } catch {
                if Task.isCancelled { break }
                failures += 1
                try? await Task.sleep(for: .seconds(min(30, 2 * failures)))
            }
        }
        // von selbst beendet (älterer Server, abgemeldet): Platz für einen späteren Neustart; abgebrochen hat stopWatch aufgeräumt
        if !Task.isCancelled { watchTask = nil }
    }

    func syncSoon() {
        if syncTask != nil { syncAgain = true; return }
        syncTask = Task { await runSync() }
    }

    /// Abgleich und warten, bis er fertig ist (Ziehen zum Aktualisieren, Tests).
    func syncNow() async {
        if let t = syncTask { await t.value }
        syncTask = Task { await runSync() }
        await syncTask?.value
    }

    #if DEBUG
    /// Tests: abgleichen und warten, bis auch alle Dateien hoch- und heruntergeladen sind
    func syncWithFiles() async {
        for _ in 0..<5 {
            await syncNow()
            let busy = uploadTask != nil || downloadTask != nil
            await uploadTask?.value
            await downloadTask?.value
            if !busy && pending == 0 { return }
        }
    }
    #endif

    private func runSync() async {
        defer { syncTask = nil }
        repeat {
            syncAgain = false
            await syncOnce()
        } while syncAgain && !Task.isCancelled
    }

    private func syncOnce() async {
        guard let api, let store, session != nil else { return }
        syncState = .syncing
        let before = store.pendingCount
        do {
            // Abholen läuft immer – auch wenn das Senden gerade scheitert (früher blieb dann alles stehen)
            var pushError: Error?
            do { try await push(api, store) } catch let e as APIError where e.code != "unauthorized" { pushError = e }
            try await pull(api, store)
            startUploads()
            startDownloads()
            if let pushError { throw pushError }
            lastSync = .now
            syncState = .idle
            if users.isEmpty || Int.random(in: 0..<20) == 0 { await refreshUsersAndDevices() }
            await SpotlightIndex.refresh(store)
        } catch let e as APIError {
            if e.code == "unauthorized" {
                await signOut(revoke: false, reason: String(localized: "Dieses Gerät wurde abgemeldet. Bitte neu anmelden."))
                return
            }
            syncState = e.isNetwork ? .offline : .error(e.localizedDescription)
            // Netz da, aber Server kurz nicht erreichbar: wartende Einträge nach 5 s erneut versuchen
            if e.isNetwork && online && store.pendingCount > 0 { retrySoon() }
        } catch {
            syncState = .error(error.localizedDescription)
        }
        pending = store.pendingCount
        // Ansichten nur neu abfragen lassen, wenn sich lokal etwas geändert hat (früher: alle 15 s ein kompletter Neuaufbau)
        if pending != before || pushedSomething { revision += 1 }
        pushedSomething = false
    }

    @ObservationIgnored private var pushedSomething = false
    @ObservationIgnored private var retryTask: Task<Void, Never>?

    private func retrySoon() {
        guard retryTask == nil else { return }
        retryTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(5))
            self?.retryTask = nil
            self?.syncSoon()
        }
    }

    /// Wartende Operationen senden. Dateien laufen in einer eigenen Spur (`startUploads`); nur was eine noch nicht
    /// hochgeladene Datei braucht – oder auf so einem Eintrag aufbaut – wartet, alles andere geht sofort raus.
    private func push(_ api: APIClient, _ store: LocalStore) async throws {
        while true {
            let batch = store.sendableOps(limit: 50)
            if batch.isEmpty { return }
            let results = try await api.ops(batch.map(\.op))
            var byID: [String: [String: Any]] = [:]
            for r in results { if let id = r["op_id"] as? String { byID[id] = r } }
            var progressed = false
            pushedSomething = true
            for (n, op) in batch {
                guard let res = byID[op["op_id"] as? String ?? ""] else { continue }
                let ok = res["ok"] as? Bool ?? false
                let code = res["error"] as? String ?? ""
                // Datei fehlt auf dem Server, liegt aber noch hier: erneut hochladen, der Eintrag wartet so lange
                if !ok && code == "blob_missing", Self.hasLocalFiles(op, store) {
                    for f in LocalStore.fileRefs(op) { store.enqueueUploadIfNeeded(id: f) }
                    continue
                }
                if !ok && code != "exists" { markFailed(op, code: code, store) }
                try? store.db.run("DELETE FROM outbox WHERE n=?", n)
                progressed = true
            }
            pending = store.pendingCount
            if !progressed { return }
        }
    }

    // MARK: Dateien (eigene Spur, blockiert nie den Abgleich)

    /// Fortschritt je Datei (0…1), solange sie hochlädt
    var uploadProgress: [String: Double] = [:]
    @ObservationIgnored private var uploadTask: Task<Void, Never>?
    @ObservationIgnored private var uploadPause: Task<Void, Never>?
    @ObservationIgnored private var downloadTask: Task<Void, Never>?

    private func startUploads() {
        uploadPause?.cancel()   // wartet gerade nach einem Fehler: sofort weiter
        guard uploadTask == nil, let api, let store, store.nextUpload(skipping: []) != nil else { return }
        uploadTask = Task { [weak self] in
            #if os(iOS)
            // beim Verlassen der App noch kurz weiterladen; danach geht es beim nächsten Öffnen an derselben Stelle weiter
            var bg = UIBackgroundTaskIdentifier.invalid
            bg = UIApplication.shared.beginBackgroundTask(withName: "upload") { UIApplication.shared.endBackgroundTask(bg); bg = .invalid }
            defer { if bg != .invalid { UIApplication.shared.endBackgroundTask(bg) } }
            #endif
            await self?.uploadLoop(api, store)
            self?.uploadTask = nil
        }
    }

    private func uploadLoop(_ api: APIClient, _ store: LocalStore) async {
        var failures = 0
        var skip: Set<String> = []
        while !Task.isCancelled, let up = store.nextUpload(skipping: skip) {
            guard var url = store.fileURL(up.id) else {
                // Datei gibt es hier nicht mehr (Eintrag gelöscht o. Ä.)
                store.finishUpload(id: up.id, uploaded: false)
                continue
            }
            // Ordner lassen sich nicht hochladen: als ZIP verpacken (auch solche, die schon in der Warteschlange stecken)
            if url.isDirectoryOnDisk {
                guard let zipped = await FolderZip.make(url), let u = store.replaceFolder(id: up.id, zip: zipped) else {
                    failUpload(up.id, code: "folder", store)
                    continue
                }
                url = u
                changed()
            }
            let f = store.db.one("SELECT name, mime FROM files WHERE id=?", up.id)
            uploadProgress[up.id] = 0
            do {
                try await api.uploadFile(id: up.id, file: url, mime: f?.s("mime") ?? "application/octet-stream", filename: f?.s("name") ?? "datei") { [weak self] p in
                    self?.uploadProgress[up.id] = p
                }
                uploadProgress[up.id] = nil
                store.finishUpload(id: up.id, uploaded: true)
                failures = 0
                pending = store.pendingCount
                syncSoon()   // der wartende Eintrag kann jetzt raus
            } catch let e as APIError where !e.isTemporary {
                uploadProgress[up.id] = nil
                if e.code == "unauthorized" { return }
                failUpload(up.id, code: e.code, store)
            } catch {
                if Task.isCancelled { break }
                failures += 1
                // erst die anderen Dateien versuchen, dann nach einer Pause von vorn
                skip.insert(up.id)
                if store.nextUpload(skipping: skip) == nil || failures >= 3 {
                    skip = []
                    uploadPause = Task { try? await Task.sleep(for: .seconds(min(60, 5 * failures))) }
                    await uploadPause?.value
                }
            }
        }
        uploadProgress = [:]
    }

    /// Datei geht endgültig nicht hoch: Eintrag rot markieren (Antippen = erneut versuchen), der Rest läuft weiter.
    private func failUpload(_ id: String, code: String, _ store: LocalStore) {
        store.finishUpload(id: id, uploaded: false)
        for (n, op) in store.queuedOps() where LocalStore.fileRefs(op).contains(id) {
            markFailed(op, code: code, store)
            try? store.db.run("DELETE FROM outbox WHERE n=?", n)
        }
        changed()
    }

    private func startDownloads() {
        guard downloadTask == nil, let api, let store else { return }
        downloadTask = Task { [weak self] in
            await self?.downloadMissing(api, store)
            self?.downloadTask = nil
        }
    }

    private static func hasLocalFiles(_ op: [String: Any], _ store: LocalStore) -> Bool {
        guard let m = op["msg"] as? [String: Any] else { return true }
        return [m["attachment"], m["thumb"]].compactMap { $0 as? String }.allSatisfy { store.fileURL($0) != nil }
    }

    private func markFailed(_ op: [String: Any], code: String, _ store: LocalStore) {
        if op["type"] as? String == "msg.create", let m = op["msg"] as? [String: Any], let id = m["id"] as? String {
            try? store.db.run("UPDATE messages SET failed=?, pending=0 WHERE id=?", code, id)
        }
    }

    private func pull(_ api: APIClient, _ store: LocalStore) async throws {
        var backfill: Set<String> = []
        // Erster Abgleich eines Geräts: der Gesamt-Abruf enthält schon jeden Raum vollständig (kein Einzel-Nachladen),
        // und der vorhandene Verlauf (z. B. ein Import) gilt danach als gesehen statt als „neu von anderem Gerät“.
        let initial = store.cursor == 0
        while true {
            let page = try await api.sync(since: store.cursor, limit: 500)
            try store.db.transaction {
                for c in page.changes {
                    if let k = c["kind"] as? String, let d = c["data"] as? [String: Any],
                       let rid = store.apply(kind: k, d: d, me: me) { backfill.insert(rid) }
                }
                store.cursor = page.next
            }
            if !page.changes.isEmpty { revision += 1 }
            if !page.more { break }
        }
        if initial {
            store.markAllSeen()
            backfill = []
        }
        // Neu hinzugekommene Räume vollständig nachladen (z. B. wenn jemand mich in eine Gruppe aufnimmt)
        for rid in backfill {
            var since = 0
            while true {
                let page = try await api.sync(since: since, limit: 500, room: rid)
                try store.db.transaction {
                    for c in page.changes {
                        if let k = c["kind"] as? String, let d = c["data"] as? [String: Any] { _ = store.apply(kind: k, d: d, me: me) }
                    }
                }
                since = page.next
                if !page.more { break }
            }
            store.set("backfilled:\(rid)", "1")
        }
    }

    private func downloadMissing(_ api: APIClient, _ store: LocalStore) async {
        // kein Neuaufbau des Verlaufs: sichtbare Zellen holen ihre Datei selbst (`file(_:)`), alle anderen finden sie beim
        // nächsten Anzeigen in der Ablage (früher alle 8 Dateien ein kompletter Neuaufbau → Hänger beim Scrollen)
        for f in store.missingDownloads() {
            if Task.isCancelled { return }
            guard await file(FileRef(id: f.id, name: f.name, mime: f.mime)) != nil else {
                if inflightFailedOffline { return } else { continue }
            }
        }
    }

    @ObservationIgnored private var inflight: [String: Task<URL?, Never>] = [:]
    /// letzte Datei scheiterte am Netz (Hintergrund-Laden dann abbrechen statt jede Datei einzeln scheitern zu lassen)
    @ObservationIgnored private var inflightFailedOffline = false

    /// Datei aus der Ablage oder – einmal je Datei, auch bei mehreren Anfragen gleichzeitig – vom Server.
    func file(_ ref: FileRef) async -> URL? {
        guard let store, let api else { return nil }
        if let u = store.fileURL(ref.id) { return u }
        if let t = inflight[ref.id] { return await t.value }
        let dest = store.plannedFileURL(ref.id, name: ref.name)
        let t = Task<URL?, Never> { @MainActor [weak self] in
            do {
                try await api.getBlob(id: ref.id, to: dest)
                store.registerDownloaded(id: ref.id, name: ref.name, mime: ref.mime)
                self?.inflightFailedOffline = false
                return store.fileURL(ref.id)
            } catch let e as APIError {
                self?.inflightFailedOffline = e.isNetwork
                return nil
            } catch {
                return nil
            }
        }
        inflight[ref.id] = t
        let u = await t.value
        inflight[ref.id] = nil
        return u
    }

    /// Großen Anhang bei Bedarf laden (Video, Datei, Originalfoto).
    func ensureFile(id: String, name: String, mime: String) async -> URL? {
        guard let store, let api else { return nil }
        if let u = store.fileURL(id) { return u }
        let dest = store.plannedFileURL(id, name: name)
        do {
            try await api.getBlob(id: id, to: dest)
            store.registerDownloaded(id: id, name: name, mime: mime)
            revision += 1
            return store.fileURL(id)
        } catch {
            return nil
        }
    }

    func refreshUsersAndDevices() async {
        guard let api else { return }
        if let u = try? await api.users() { users = u }
        if let d = try? await api.devices() { devices = Dictionary(uniqueKeysWithValues: d.map { ($0.id, $0) }) }
    }

    // MARK: Hilfen für Aktionen

    private func changed() {
        pending = store?.pendingCount ?? 0
        revision += 1
        syncSoon()
    }

    private func op(_ type: String, _ fields: [String: Any]) {
        var o = fields
        o["type"] = type
        store?.enqueue(op: o)
    }

    @ObservationIgnored private var summaryCache: [Bool: (Int, [RoomSummary])] = [:]

    #if os(macOS)
    /// Chat-Liste für die Spalte links: zeigt den letzten Stand sofort und holt den neuen im Hintergrund (eigene Verbindung).
    /// Bei Hunderten Chats kostet die Abfrage bei jeder kleinen Änderung sonst spürbar Zeit auf dem Haupt-Thread.
    func listSummaries(archived: Bool) -> [RoomSummary] {
        let _ = listVersion
        let now = revision
        guard let store, let old = shownList[archived], old.path == store.db.path else {
            guard let store else { return [] }
            let list = summaries(archived: archived)
            shownList[archived] = (store.db.path, now, list)
            return list
        }
        if old.revision != now { refreshList(archived) }
        return old.list
    }

    private(set) var listVersion = 0
    @ObservationIgnored private var shownList: [Bool: (path: String, revision: Int, list: [RoomSummary])] = [:]
    @ObservationIgnored private var listLoader: (path: String, loader: TimelineLoader)?
    @ObservationIgnored private var listBusy: Set<Bool> = []

    private func refreshList(_ archived: Bool) {
        guard let store, !listBusy.contains(archived) else { return }
        let path = store.db.path
        if listLoader?.path != path { listLoader = (try? TimelineLoader(path: path)).map { (path, $0) } }
        guard let loader = listLoader?.loader else { return }
        listBusy.insert(archived)
        let device = myDevice, at = revision
        Task {
            let list = await loader.run { $0.summaries(myDevice: device, archived: archived) }
            listBusy.remove(archived)
            guard self.store?.db.path == path else { return }
            let changed = shownList[archived]?.list != list
            shownList[archived] = (path, at, list)
            if changed { listVersion += 1 }
            if revision != at { refreshList(archived) }  // inzwischen kam noch etwas dazu
        }
    }
    #endif

    /// Chat-Liste je Stand (`revision`) nur einmal abfragen – Tippen in der Suche, Hover usw. fragen nicht neu.
    func summaries(archived: Bool) -> [RoomSummary] {
        let _ = revision
        if let c = summaryCache[archived], c.0 == revision { return c.1 }
        let list = store?.summaries(myDevice: myDevice, archived: archived) ?? []
        summaryCache[archived] = (revision, list)
        return list
    }

    func user(_ id: String) -> UserInfo? {
        if id == me { return session?.user }
        return users.first { $0.id == id }
    }

    // MARK: Räume

    @discardableResult
    func createRoom(kind: RoomKind, title: String, avatarImage: Data? = nil, members: [UserInfo] = []) -> String? {
        guard let store, let s = session else { return nil }
        let id = newID()
        var avatar: String?
        if let avatarImage, let prepared = Media.cgImage(data: avatarImage, maxPixel: 512).flatMap({ Media.jpeg($0) }) {
            avatar = saveData(prepared, name: "avatar.jpg", mime: "image/jpeg")
        }
        let now = Date()
        try? store.db.run("INSERT INTO rooms(id, kind, title, avatar, about, created_by, created_at, updated_at, pending) VALUES(?,?,?,?,?,?,?,?,1)",
                          id, kind.rawValue, title, avatar, "", me, now, now)
        try? store.db.run("INSERT OR REPLACE INTO members(room_id, user_id, role, display_name, username, color) VALUES(?,?,?,?,?,?)",
                          id, me, "owner", s.user.displayName, s.user.username, s.user.color)
        for u in members where u.id != me {
            try? store.db.run("INSERT OR REPLACE INTO members(room_id, user_id, role, display_name, username, color) VALUES(?,?,?,?,?,?)",
                              id, u.id, "member", u.displayName, u.username, u.color)
        }
        var room: [String: Any] = ["id": id, "kind": kind.rawValue, "title": title, "created_at": now.timeIntervalSince1970,
                                   "members": members.map(\.id)]
        if let avatar { room["avatar"] = avatar }
        op("room.create", ["room": room])
        changed()
        return id
    }

    func renameRoom(_ id: String, title: String) {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        try? store?.db.run("UPDATE rooms SET title=? WHERE id=?", t, id)
        op("room.update", ["room_id": id, "title": t])
        changed()
    }

    func setRoomAbout(_ id: String, about: String) {
        try? store?.db.run("UPDATE rooms SET about=? WHERE id=?", about, id)
        op("room.update", ["room_id": id, "about": about])
        changed()
    }

    func setRoomKind(_ id: String, kind: RoomKind) {
        try? store?.db.run("UPDATE rooms SET kind=? WHERE id=?", kind.rawValue, id)
        op("room.update", ["room_id": id, "kind": kind.rawValue])
        changed()
    }

    func setRoomAvatar(_ id: String, image: Data?) {
        var avatar: String?
        if let image, let prepared = Media.cgImage(data: image, maxPixel: 512).flatMap({ Media.jpeg($0) }) {
            avatar = saveData(prepared, name: "avatar.jpg", mime: "image/jpeg")
        }
        try? store?.db.run("UPDATE rooms SET avatar=? WHERE id=?", avatar, id)
        op("room.update", ["room_id": id, "avatar": avatar.map { $0 as Any } ?? NSNull()])
        changed()
    }

    func deleteRoom(_ id: String) {
        store?.purgeRoom(id)
        try? store?.db.run("UPDATE rooms SET deleted=1 WHERE id=?", id)
        op("room.delete", ["room_id": id])
        changed()
    }

    func clearRoom(_ id: String) {
        guard let store else { return }
        for r in store.db.query("SELECT attachment, thumb FROM messages WHERE room_id=?", id) {
            store.removeFile(r.str("attachment")); store.removeFile(r.str("thumb"))
        }
        try? store.db.run("UPDATE messages SET deleted=1 WHERE room_id=?", id)
        op("room.clear", ["room_id": id])
        changed()
    }

    func setRoomState(_ id: String, pinned: Bool? = nil, archived: Bool? = nil, muted: Bool? = nil) {
        guard let store else { return }
        let cur = store.db.one("SELECT * FROM roomstate WHERE room_id=?", id)
        let p = pinned ?? cur?.bool("pinned") ?? false
        let a = archived ?? cur?.bool("archived") ?? false
        let m = muted ?? cur?.bool("muted") ?? false
        try? store.db.run("INSERT OR REPLACE INTO roomstate(room_id, pinned, archived, muted) VALUES(?,?,?,?)", id, p, a, m)
        var f: [String: Any] = ["room_id": id]
        if let pinned { f["pinned"] = pinned }
        if let archived { f["archived"] = archived }
        if let muted { f["muted"] = muted }
        op("roomstate.set", f)
        changed()
    }

    func addMember(_ room: String, user: UserInfo) {
        try? store?.db.run("INSERT OR REPLACE INTO members(room_id, user_id, role, display_name, username, color) VALUES(?,?,?,?,?,?)",
                           room, user.id, "member", user.displayName, user.username, user.color)
        op("member.add", ["room_id": room, "user_id": user.id])
        changed()
    }

    func removeMember(_ room: String, userId: String) {
        try? store?.db.run("UPDATE members SET removed=1 WHERE room_id=? AND user_id=?", room, userId)
        op("member.remove", ["room_id": room, "user_id": userId])
        changed()
    }

    /// „Als neu markieren“ (wie „ungelesen“) bzw. Raum als gesehen markieren.
    func markSeen(_ room: String) {
        guard let store else { return }
        let seq = store.maxSeq(room: room)
        if store.get("read:\(room)") != String(seq) || store.get("unreadmark:\(room)") != nil {
            store.set("read:\(room)", String(seq))
            store.set("unreadmark:\(room)", nil)
            revision += 1
        }
    }

    func markNew(_ room: String) {
        store?.set("unreadmark:\(room)", "1")
        revision += 1
    }

    func saveDraft(_ room: String, _ text: String) {
        // Tippen soll nicht bei jedem Buchstaben die Datenbank beschreiben; geleert (abgelegt) wird sofort
        draftsToSave[room] = text
        draftTask?.cancel()
        if text.isEmpty { flushDrafts(); return }
        draftTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            if !Task.isCancelled { self?.flushDrafts() }
        }
    }

    @ObservationIgnored private var draftsToSave: [String: String] = [:]
    @ObservationIgnored private var draftTask: Task<Void, Never>?

    func draft(_ room: String) -> String? { draftsToSave[room] ?? store?.get("draft:\(room)") }

    func flushDrafts() {
        guard !draftsToSave.isEmpty else { return }
        for (room, text) in draftsToSave { store?.set("draft:\(room)", text.isEmpty ? nil : text) }
        draftsToSave = [:]
        summaryCache = [:]
    }

    // MARK: Einträge

    private func saveData(_ data: Data, name: String, mime: String) -> String? {
        guard let store else { return nil }
        let id = newID()
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("up-\(id)")
        do {
            try data.write(to: tmp)
            try store.importFile(tmp, id: id, name: name, mime: mime, move: true)
            store.enqueueUpload(id: id)
            return id
        } catch {
            return nil
        }
    }

    private func saveFile(_ url: URL, name: String, mime: String, move: Bool) -> String? {
        guard let store else { return nil }
        let id = newID()
        do {
            try store.importFile(url, id: id, name: name, mime: mime, move: move)
            store.enqueueUpload(id: id)
            return id
        } catch {
            return nil
        }
    }

    @discardableResult
    private func addMessage(room: String, kind: MessageKind, body: String = "", payload: Payload = Payload(), replyTo: String? = nil,
                            attachment: String? = nil, thumb: String? = nil, items: [String] = []) -> String? {
        guard let store else { return nil }
        let id = newID()
        let now = Date()
        try? store.db.run("""
            INSERT INTO messages(id, room_id, author_id, device_id, kind, body, payload, reply_to, attachment, thumb, created_at, pending)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,1)
            """, id, room, me, myDevice, kind.rawValue, body, payload.json, replyTo, attachment, thumb, now)
        var itemOps: [[String: Any]] = []
        for (i, t) in items.enumerated() {
            let iid = newID()
            try? store.db.run("INSERT INTO items(id, message_id, room_id, text, done, position) VALUES(?,?,?,?,0,?)", iid, id, room, t, Double(i))
            itemOps.append(["id": iid, "text": t, "position": i])
        }
        store.reindex(id)
        var m: [String: Any] = ["id": id, "room_id": room, "kind": kind.rawValue, "body": body, "payload": payload.dict,
                                "created_at": now.timeIntervalSince1970, "items": itemOps]
        if let replyTo { m["reply_to"] = replyTo }
        if let attachment { m["attachment"] = attachment }
        if let thumb { m["thumb"] = thumb }
        op("msg.create", ["msg": m])
        store.set("read:\(room)", String(store.maxSeq(room: room)))
        changed()
        return id
    }

    func sendText(room: String, _ text: String, replyTo: String?) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        addMessage(room: room, kind: .text, body: t, replyTo: replyTo)
        saveDraft(room, "")
    }

    func sendImage(room: String, data: Data, caption: String = "", replyTo: String? = nil) {
        guard let p = Media.prepareImage(data),
              let full = saveData(p.full, name: "foto-\(Date().formatted(.iso8601.year().month().day())).jpg", mime: "image/jpeg"),
              let thumb = saveData(p.thumb, name: "thumb.jpg", mime: "image/jpeg") else { return }
        var pl = Payload()
        pl.w = p.w; pl.h = p.h; pl.mime = "image/jpeg"; pl.size = p.full.count; pl.filename = "foto.jpg"
        addMessage(room: room, kind: .image, body: caption, payload: pl, replyTo: replyTo, attachment: full, thumb: thumb)
    }

    func sendVideo(room: String, url: URL, caption: String = "", replyTo: String? = nil) async {
        let info = await Media.videoInfo(url)
        let name = url.lastPathComponent
        guard let att = saveFile(url, name: name, mime: Media.mime(for: url), move: false) else { return }
        let thumb = info.thumb.flatMap { saveData($0, name: "thumb.jpg", mime: "image/jpeg") }
        var pl = Payload()
        pl.w = info.w; pl.h = info.h; pl.duration = info.duration; pl.filename = name; pl.mime = Media.mime(for: url)
        pl.size = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? nil
        addMessage(room: room, kind: .video, body: caption, payload: pl, replyTo: replyTo, attachment: att, thumb: thumb)
    }

    /// Fotos/Videos aus der Vorschau ablegen (in der gewählten Reihenfolge, je mit Bildunterschrift)
    func sendMedia(room: String, _ items: [PendingMedia], replyTo: String? = nil) async {
        for (i, m) in items.enumerated() {
            let reply = i == 0 ? replyTo : nil
            let cap = m.caption.trimmingCharacters(in: .whitespacesAndNewlines)
            switch m.kind {
            case .image(let d): sendImage(room: room, data: d, caption: cap, replyTo: reply)
            case .video(let u): await sendVideo(room: room, url: u, caption: cap, replyTo: reply)
            }
        }
    }

    // MARK: Teilen aus anderen Apps (iPhone-Erweiterung → App-Gruppe)

    /// Chat-Liste für die Teilen-Erweiterung bereitlegen (nur Titel/Kennung, neueste zuerst)
    func writeShareRooms() {
        #if os(iOS)
        guard store != nil else { return }
        let list = summaries(archived: false) + summaries(archived: true)
        ShareInbox.saveRooms(list.sorted { ($0.room.pinned ? 1 : 0, $0.sortDate) > ($1.room.pinned ? 1 : 0, $1.sortDate) }
            .prefix(300).map { ShareInbox.RoomEntry(id: $0.room.id, title: $0.room.title, group: $0.room.kind == .group, members: $0.room.memberCount) })
        if ShareInbox.appearance != appearance { ShareInbox.appearance = appearance }
        #endif
    }

    /// In der Erweiterung Abgelegtes in die Chats übernehmen; gibt den Chat des letzten Pakets zurück
    @discardableResult
    func importShared() async -> String? {
        #if os(iOS)
        guard let store else { return nil }
        var last: String?
        for (drop, dir) in ShareInbox.pending() {
            guard store.room(drop.room) != nil else { ShareInbox.remove(dir); continue }
            var text = drop.text.trimmingCharacters(in: .whitespacesAndNewlines)
            // kurzer Kommentar zu einem Foto/Video → als Bildunterschrift, sonst eigener Eintrag davor
            if let first = drop.items.first, first.kind != .file, text.count <= 1000 {} else if !text.isEmpty {
                sendText(room: drop.room, text, replyTo: nil); text = ""
            }
            for (i, item) in drop.items.enumerated() {
                let f = dir.appendingPathComponent(item.file)
                let cap = i == 0 ? text : ""
                switch item.kind {
                case .image:
                    if let d = try? Data(contentsOf: f) { sendImage(room: drop.room, data: d, caption: cap) }
                case .video:
                    await sendVideo(room: drop.room, url: f, caption: cap)
                case .file:
                    await addFile(room: drop.room, url: f)
                }
            }
            if drop.items.isEmpty && !text.isEmpty { sendText(room: drop.room, text, replyTo: nil) }
            ShareInbox.remove(dir)
            last = drop.room
        }
        if last != nil { syncSoon() }
        return last
        #else
        return nil
        #endif
    }

    func sendFile(room: String, url: URL, replyTo: String? = nil) {
        Task { await addFile(room: room, url: url, replyTo: replyTo) }
    }

    /// Datei oder Ordner ablegen. Kopieren/Verpacken läuft im Hintergrund, große Dateien halten die Oberfläche nicht an.
    func addFile(room: String, url: URL, replyTo: String? = nil) async {
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        if url.isDirectoryOnDisk {
            guard let zip = await FolderZip.make(url) else { return }
            await storeFile(room: room, from: zip, name: url.lastPathComponent + ".zip", mime: "application/zip", replyTo: replyTo)
            return
        }
        let mime = Media.mime(for: url)
        let size = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? 0
        if mime.hasPrefix("image/"), size < 40_000_000, let d = await Task.detached(operation: { try? Data(contentsOf: url) }).value {
            sendImage(room: room, data: d, replyTo: replyTo)
            return
        }
        let copy = await Task.detached { () -> URL? in
            let t = FileManager.default.temporaryDirectory.appendingPathComponent("ablage-\(UUID().uuidString)")
            return (try? FileManager.default.copyItem(at: url, to: t)) != nil ? t : nil
        }.value
        guard let copy else { return }
        await storeFile(room: room, from: copy, name: url.lastPathComponent, mime: mime, replyTo: replyTo)
    }

    private func storeFile(room: String, from tmp: URL, name: String, mime: String, replyTo: String?) async {
        let size = (try? FileManager.default.attributesOfItem(atPath: tmp.path)[.size] as? Int) ?? 0
        guard let att = saveFile(tmp, name: name, mime: mime, move: true) else { return }
        var pl = Payload()
        pl.filename = name; pl.mime = mime; pl.size = size
        addMessage(room: room, kind: .file, payload: pl, replyTo: replyTo, attachment: att)
    }

    func sendVoice(room: String, url: URL, duration: Double, wave: [Double], replyTo: String? = nil) {
        guard let att = saveFile(url, name: "sprachnotiz.m4a", mime: "audio/mp4", move: true) else { return }
        var pl = Payload()
        pl.duration = duration; pl.wave = wave; pl.mime = "audio/mp4"; pl.filename = "sprachnotiz.m4a"
        addMessage(room: room, kind: .voice, payload: pl, replyTo: replyTo, attachment: att)
    }

    func sendLocation(room: String, lat: Double, lon: Double, name: String) {
        var pl = Payload()
        pl.lat = (lat * 1_000_000).rounded() / 1_000_000
        pl.lon = (lon * 1_000_000).rounded() / 1_000_000
        pl.name = name
        addMessage(room: room, kind: .location, payload: pl)
    }

    func sendPoll(room: String, question: String, options: [String], multi: Bool, showInterim: Bool) {
        var pl = Payload()
        pl.question = question
        pl.options = options.enumerated().map { PollOption(id: "o\($0.offset + 1)", text: $0.element) }
        pl.multi = multi; pl.showInterim = showInterim; pl.closed = false
        addMessage(room: room, kind: .poll, payload: pl)
    }

    func sendChecklist(room: String, title: String, items: [String]) {
        addMessage(room: room, kind: .checklist, body: title, items: items)
    }

    /// „Weiterleiten“: Eintrag als Kopie in einen anderen Raum legen. Anhänge werden mitkopiert, damit das Löschen
    /// des Originals die Kopie nicht trifft. Abstimmungen starten neu, Checklisten ohne Haken.
    @discardableResult
    func forward(_ m: Message, to room: String) async -> Bool {
        guard let store else { return false }
        switch m.kind {
        case .text:
            addMessage(room: room, kind: .text, body: m.body)
        case .location:
            addMessage(room: room, kind: .location, payload: m.payload)
        case .poll:
            var pl = m.payload
            pl.closed = false
            addMessage(room: room, kind: .poll, payload: pl)
        case .checklist:
            addMessage(room: room, kind: .checklist, body: m.body, items: store.items(message: m.id).map(\.text))
        case .image, .video, .file, .voice:
            let name = m.payload.filename ?? "datei", mime = m.payload.mime ?? "application/octet-stream"
            guard let id = m.attachment, let src = await ensureFile(id: id, name: name, mime: mime),
                  let att = saveFile(src, name: name, mime: mime, move: false) else { return false }
            var thumb: String?
            if let t = m.thumb, let tsrc = await ensureFile(id: t, name: "thumb.jpg", mime: "image/jpeg") {
                thumb = saveFile(tsrc, name: "thumb.jpg", mime: "image/jpeg", move: false)
            }
            addMessage(room: room, kind: m.kind, body: m.body, payload: m.payload, attachment: att, thumb: thumb)
        }
        return true
    }

    func editText(_ m: Message, body: String) {
        let t = body.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, t != m.body else { return }
        // bisherige Fassung in den Verlauf: höchstens 20, und klein genug für den Server (Zusatzdaten ≤ 32 KB)
        var pl = m.payload
        var history = pl.history ?? []
        history.append(Payload.Edit(body: m.body, at: (m.editedAt ?? m.createdAt).timeIntervalSince1970))
        if history.count > 20 { history.removeFirst(history.count - 20) }
        pl.history = history
        while pl.json.utf8.count > 24_000, pl.history?.isEmpty == false { pl.history?.removeFirst() }
        try? store?.db.run("UPDATE messages SET body=?, payload=?, edited_at=? WHERE id=?", t, pl.json, Date(), m.id)
        store?.reindex(m.id)
        op("msg.edit", ["id": m.id, "body": t, "payload": pl.dict])
        changed()
    }

    /// Mehrere Einträge auf einmal löschen (Mehrfachauswahl).
    func deleteMessages(_ list: [Message]) {
        for m in list { deleteMessage(m) }
    }

    /// Link auf einen Eintrag öffnen (aus dem Verlauf angetippt oder von außen). false = kein solcher Link bzw. Eintrag unbekannt.
    @discardableResult
    func open(link url: URL) -> Bool {
        guard let route = EntryLink.parse(url) else { return false }
        guard let id = route.jump, let m = store?.message(id), !m.deleted, m.roomId == route.room else {
            linkNotFound += 1
            return true
        }
        openRequest = route
        return true
    }

    func deleteMessage(_ m: Message) {
        // Noch nicht abgeglichen: Anlegen und Dateien aus der Warteschlange nehmen – der Server erfährt nie davon.
        // (Sonst wartet das Anlegen ewig auf eine Datei, die es nicht mehr gibt, und alles dahinter bleibt liegen.)
        let unsent = store?.dropQueuedCreate(message: m.id, files: [m.attachment, m.thumb].compactMap { $0 }) ?? false
        store?.removeFile(m.attachment)
        store?.removeFile(m.thumb)
        try? store?.db.run("UPDATE messages SET deleted=1 WHERE id=?", m.id)
        store?.reindex(m.id)
        if m.failed != nil || unsent {
            pending = store?.pendingCount ?? 0
            changed()
            return
        }
        op("msg.delete", ["id": m.id])
        changed()
    }

    /// Fehlgeschlagenen Eintrag erneut versuchen: als neue Operation mit gleichem Inhalt.
    func retry(_ m: Message) {
        guard let store else { return }
        try? store.db.run("UPDATE messages SET failed=NULL, pending=1 WHERE id=?", m.id)
        var msg: [String: Any] = ["id": m.id, "room_id": m.roomId, "kind": m.kind.rawValue, "body": m.body, "payload": m.payload.dict,
                                  "created_at": m.createdAt.timeIntervalSince1970,
                                  "items": store.items(message: m.id).map { ["id": $0.id, "text": $0.text, "position": $0.position] }]
        if let r = m.replyTo { msg["reply_to"] = r }
        if let a = m.attachment { msg["attachment"] = a }
        if let t = m.thumb { msg["thumb"] = t }
        for f in [m.attachment, m.thumb].compactMap({ $0 }) { store.enqueueUploadIfNeeded(id: f) }
        op("msg.create", ["msg": msg])
        changed()
    }

    func togglePin(_ m: Message) {
        try? store?.db.run("UPDATE messages SET pinned=? WHERE id=?", !m.pinned, m.id)
        op("msg.pin", ["id": m.id, "pinned": !m.pinned])
        changed()
    }

    func toggleReaction(_ m: Message, emoji: String) {
        guard let store else { return }
        let on = !(store.db.one("SELECT active FROM reactions WHERE message_id=? AND user_id=? AND emoji=?", m.id, me, emoji)?.bool("active") ?? false)
        try? store.db.run("INSERT OR REPLACE INTO reactions(message_id, user_id, emoji, active, room_id) VALUES(?,?,?,?,?)", m.id, me, emoji, on, m.roomId)
        op("reaction.set", ["message_id": m.id, "emoji": emoji, "on": on])
        changed()
    }

    func toggleStar(_ m: Message) {
        guard let store else { return }
        let on = !(store.db.one("SELECT active FROM stars WHERE message_id=?", m.id)?.bool("active") ?? false)
        try? store.db.run("INSERT OR REPLACE INTO stars(message_id, active, room_id) VALUES(?,?,?)", m.id, on, m.roomId)
        op("star.set", ["message_id": m.id, "on": on])
        changed()
    }

    func vote(_ m: Message, choices: [String]) {
        guard let store else { return }
        let ch = String(data: (try? JSONSerialization.data(withJSONObject: choices)) ?? Data(), encoding: .utf8) ?? "[]"
        try? store.db.run("INSERT OR REPLACE INTO votes(message_id, user_id, choices) VALUES(?,?,?)", m.id, me, ch)
        op("vote.set", ["message_id": m.id, "choices": choices])
        changed()
    }

    func closePoll(_ m: Message) {
        var p = m.payload
        p.closed = true
        try? store?.db.run("UPDATE messages SET payload=? WHERE id=?", p.json, m.id)
        op("poll.close", ["message_id": m.id])
        changed()
    }

    func addItem(_ m: Message, text: String) {
        guard let store else { return }
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        let iid = newID()
        let pos = (store.items(message: m.id).map(\.position).max() ?? -1) + 1
        try? store.db.run("INSERT INTO items(id, message_id, room_id, text, done, position) VALUES(?,?,?,?,0,?)", iid, m.id, m.roomId, t, pos)
        store.reindex(m.id)
        op("item.add", ["id": iid, "message_id": m.id, "text": t, "position": pos])
        changed()
    }

    func toggleItem(_ i: ChecklistItem) {
        try? store?.db.run("UPDATE items SET done=? WHERE id=?", !i.done, i.id)
        op("item.update", ["id": i.id, "done": !i.done])
        changed()
    }

    func deleteItem(_ i: ChecklistItem) {
        try? store?.db.run("UPDATE items SET deleted=1 WHERE id=?", i.id)
        store?.reindex(i.messageId)
        op("item.update", ["id": i.id, "deleted": true])
        changed()
    }

    // MARK: Konto

    func changePassword(current: String, new: String, code: String) async throws {
        try await api?.changePassword(current: current, new: new, code: code)
    }

    func revoke(_ d: DeviceInfo) async {
        try? await api?.revokeDevice(d.id)
        await refreshUsersAndDevices()
    }

    func rename(_ d: DeviceInfo, to name: String) async {
        try? await api?.renameDevice(d.id, name: name)
        await refreshUsersAndDevices()
    }

    /// Ganzen Chat als Textdatei (für „Chat als Datei sichern“).
    func exportText(room: String) -> URL? {
        guard let store, let r = store.room(room) else { return nil }
        var lines = ["# \(r.title)", ""]
        for m in store.messages(room: room, limit: 100_000) {
            var t = "\(m.createdAt.formatted(date: .numeric, time: .shortened))  \(m.preview)"
            if m.kind == .checklist {
                t += "\n" + store.items(message: m.id).map { "   [\($0.done ? "x" : " ")] \($0.text)" }.joined(separator: "\n")
            }
            if m.kind == .location, let lat = m.payload.lat, let lon = m.payload.lon { t += " (\(lat), \(lon))" }
            lines.append(t)
        }
        let u = FileManager.default.temporaryDirectory.appendingPathComponent(LocalStore.safeName(r.title) + ".txt")
        try? lines.joined(separator: "\n").write(to: u, atomically: true, encoding: .utf8)
        return u
    }
}
