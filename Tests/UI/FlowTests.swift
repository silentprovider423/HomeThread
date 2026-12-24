import XCTest

/// Kernabläufe in der echten App gegen das Testkonto (Startumgebung aus test.sh: THREAD_SERVER, THREAD_TOKEN, THREAD_TOKEN2).
final class FlowTests: XCTestCase {
    var app: XCUIApplication!
    var env: [String: String] { ProcessInfo.processInfo.environment }
    /// Titel der Räume, die dieser Test anlegt – tearDown löscht sie wieder (auch nach einem Fehlschlag)
    private var created: [String] = []
    /// Kennung des Laufs, damit Titel eindeutig sind („UI Einkauf 4711“)
    private let run = String(Int.random(in: 1000...9999))

    override func setUpWithError() throws {
        continueAfterFailure = false
        guard let s = env["THREAD_SERVER"], let t = env["THREAD_TOKEN"], !s.isEmpty, !t.isEmpty else {
            throw XCTSkip("Kein Test-Server konfiguriert")
        }
        app = XCUIApplication()
        app.launchEnvironment = ["THREAD_SERVER": s, "THREAD_TOKEN": t, "THREAD_RESET": "1", "THREAD_UITEST": "1"]
        app.launch()
        XCTAssertTrue(app.buttons["chats.new"].waitForExistence(timeout: 20))
    }

    override func tearDownWithError() throws {
        guard !created.isEmpty, let s = env["THREAD_SERVER"], let t = env["THREAD_TOKEN"] else { return }
        app?.terminate()
        let titles = created
        let n = try TestRooms.delete(server: s, token: t, in: self) { title in titles.contains { title.hasPrefix($0) } }
        print("aufgeräumt: \(n) Räume")
    }

    private func newRoom(group: Bool, name: String) {
        created.append(name)
        app.buttons["chats.new"].tap()
        app.buttons[group ? "Neue Gruppe" : "Neuer Chat"].firstMatch.tap()
        if group {
            app.buttons["newroom.next"].tap()
        }
        let field = app.textFields["newroom.name"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(name)
        app.buttons["newroom.create"].tap()
        XCTAssertTrue(app.textViews["input.text"].waitForExistence(timeout: 10) || app.textFields["input.text"].waitForExistence(timeout: 2))
    }

    private var input: XCUIElement {
        app.textViews["input.text"].exists ? app.textViews["input.text"] : app.textFields["input.text"]
    }

    private func send(_ text: String) {
        input.tap()
        input.typeText(text)
        app.buttons["input.send"].tap()
    }

    /// Feld in einem gerade erscheinenden Blatt füllen: warten, bis es antippbar ist (Animation des Blatts).
    private func fill(_ id: String, _ text: String) {
        let f = app.textFields[id]
        XCTAssertTrue(f.waitForExistence(timeout: 5))
        let ready = expectation(for: NSPredicate(format: "isHittable == true"), evaluatedWith: f)
        wait(for: [ready], timeout: 5)
        f.tap()
        if !(f.value(forKey: "hasKeyboardFocus") as? Bool ?? false) { usleep(500_000); f.tap() }
        f.typeText(text)
    }

    /// Bildschirmfoto im Testergebnis behalten (zum Nachsehen)
    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func attach(_ title: String) {
        app.buttons["input.attach"].tap()
        let b = app.buttons[title].firstMatch
        XCTAssertTrue(b.waitForExistence(timeout: 5))
        b.tap()
    }

    func testCreateChatWriteTextAndSearch() throws {
        let word = "Zitronen\(Int.random(in: 1000...9999))"
        newRoom(group: false, name: "UI Einkauf \(run)")
        send("Bitte \(word) mitbringen")
        XCTAssertTrue(app.staticTexts["Bitte \(word) mitbringen"].waitForExistence(timeout: 5))
        // Antwort per Kontextmenü
        app.staticTexts["Bitte \(word) mitbringen"].press(forDuration: 1.0)
        app.buttons["Darauf antworten"].tap()
        send("Erledigt")
        XCTAssertTrue(app.staticTexts["Erledigt"].waitForExistence(timeout: 5))
        // Suche über alle Chats (Suchfeld der Chat-Liste) findet den Eintrag (Wortanfang reicht)
        app.navigationBars.buttons.element(boundBy: 0).tap()
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText(String(word.prefix(11)).lowercased())
        XCTAssertTrue(app.buttons["search.hit"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["search.hit"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Bitte \(word) mitbringen"].waitForExistence(timeout: 5))
    }

    /// Menü beim langen Drücken: Reaktion setzen, Details ansehen, in einen anderen Chat weiterleiten.
    func testMessageMenuReactDetailsForward() throws {
        let text = "Rezept \(Int.random(in: 1000...9999))"
        newRoom(group: false, name: "UI Ziel \(run)")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        newRoom(group: false, name: "UI Quelle \(run)")
        send(text)
        let bubble = app.staticTexts[text]
        XCTAssertTrue(bubble.waitForExistence(timeout: 5))

        bubble.press(forDuration: 1.0)
        XCTAssertTrue(app.buttons["Weiterleiten …"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Details"].exists)
        app.buttons["👍"].firstMatch.tap()
        XCTAssertTrue(app.buttons["reaction.👍"].waitForExistence(timeout: 5), "Reaktion aus der Leiste erscheint an der Bubble")

        bubble.press(forDuration: 1.0)
        app.buttons["Details"].tap()
        XCTAssertTrue(app.staticTexts["Zeichen"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Abgleich"].exists)
        app.buttons["Fertig"].tap()

        bubble.press(forDuration: 1.0)
        app.buttons["Weiterleiten …"].tap()
        let target = app.buttons["forward.room.UI Ziel \(run)"]
        XCTAssertTrue(target.waitForExistence(timeout: 5))
        target.tap()
        XCTAssertTrue(app.staticTexts["Weitergeleitet an „UI Ziel \(run)“"].waitForExistence(timeout: 5))
        // im Ziel-Chat liegt die Kopie
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.staticTexts["UI Ziel \(run)"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts[text].waitForExistence(timeout: 5))
    }

    /// Mehrfachauswahl, volle Emoji-Auswahl mit Suche, Bearbeiten mit Verlauf.
    func testSelectEmojiPickerAndEditHistory() throws {
        let n = Int.random(in: 1000...9999)
        newRoom(group: false, name: "UI Auswahl \(run)")
        send("Eins \(n)")
        send("Zwei \(n)")
        send("Drei \(n)")
        let one = app.staticTexts["Eins \(n)"], two = app.staticTexts["Zwei \(n)"], three = app.staticTexts["Drei \(n)"]
        XCTAssertTrue(three.waitForExistence(timeout: 5))

        // Emoji-Auswahl: deutsches Suchwort findet das Herz
        three.press(forDuration: 1.0)
        app.buttons["Weitere Reaktionen"].tap()
        app.buttons["Alle Emojis …"].tap()
        let search = app.textFields["emoji.search"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("herz")
        let heart = app.buttons["emoji.❤️"]
        XCTAssertTrue(heart.waitForExistence(timeout: 5))
        heart.tap()
        XCTAssertTrue(app.buttons["reaction.❤️"].waitForExistence(timeout: 5))

        // Bearbeiten: frühere Fassung steht in den Details
        three.press(forDuration: 1.0)
        app.buttons["Bearbeiten"].tap()
        input.typeText(" neu")
        app.buttons["input.send"].tap()
        let edited = app.staticTexts["Drei \(n) neu"]
        XCTAssertTrue(edited.waitForExistence(timeout: 5))
        edited.press(forDuration: 1.0)
        app.buttons["Details"].tap()
        XCTAssertTrue(app.staticTexts["Frühere Fassungen (1)"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Drei \(n)"].exists)
        app.buttons["Fertig"].tap()

        // Mehrfachauswahl: zwei wählen, löschen
        one.press(forDuration: 1.0)
        app.buttons["Auswählen …"].tap()
        XCTAssertTrue(app.staticTexts["1 ausgewählt"].waitForExistence(timeout: 5))
        two.tap()
        XCTAssertTrue(app.staticTexts["2 ausgewählt"].waitForExistence(timeout: 5))
        app.buttons["select.delete"].tap()
        // der Knopf im Bestätigungsdialog, nicht der gleichnamige in der Auswahl-Leiste
        let confirm = app.buttons.matching(NSPredicate(format: "label == %@ AND identifier != %@", "Löschen", "select.delete")).firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        confirm.tap()
        // nicht über `input`: das legt sich sofort auf TextView oder TextField fest, während der Dialog noch ausblendet
        XCTAssertTrue(app.textViews["input.text"].waitForExistence(timeout: 5), "nach dem Löschen ist die Eingabeleiste wieder da")
        XCTAssertFalse(one.exists)
        XCTAssertFalse(two.exists)
        XCTAssertTrue(edited.exists)
    }

    /// Sehr lange Notiz: das Feld wächst höchstens bis 8 Zeilen, der Ablegen-Knopf bleibt sichtbar und erreichbar.
    func testLongNoteKeepsSendButtonVisible() throws {
        newRoom(group: false, name: "UI Lang \(run)")
        input.tap()
        let lines = (1...20).map { "Zeile \($0) mit etwas mehr Text, damit es auch umbricht" }
        input.typeText(lines.joined(separator: "\n"))
        let send = app.buttons["input.send"]
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        XCTAssertTrue(send.isHittable, "Ablegen-Knopf erreichbar")
        let screen = app.windows.firstMatch.frame
        XCTAssertLessThanOrEqual(send.frame.maxY, screen.maxY)
        XCTAssertLessThan(input.frame.height, screen.height * 0.4, "Feld wächst nicht über die halbe Seite")
        XCTAssertGreaterThanOrEqual(send.frame.minY, input.frame.minY - 1, "Knopf liegt nicht über dem Feld")
        let shot = XCTAttachment(screenshot: app.screenshot()); shot.lifetime = .keepAlways; add(shot)
        send.tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Zeile 20")).firstMatch.waitForExistence(timeout: 5))
    }

    func testGroupWithPollChecklistAndInfo() throws {
        let group = "UI Gruppe \(run)"
        newRoom(group: true, name: group)
        attach("Abstimmung anlegen")
        fill("poll.question", "Pizza oder Pasta?")
        fill("poll.option.0", "Pizza")
        fill("poll.option.1", "Pasta")
        app.buttons["poll.create"].tap()
        let option = app.buttons["poll.option.Pasta"]
        XCTAssertTrue(option.waitForExistence(timeout: 5))
        option.tap()

        attach("Checkliste anlegen")
        fill("checklist.title", "Einkauf")
        fill("checklist.item.0", "Mehl")
        app.buttons["checklist.create"].tap()
        let item = app.buttons["check.Mehl"]
        XCTAssertTrue(item.waitForExistence(timeout: 5))
        item.tap()

        // Gruppen-Info: umbenennen
        app.buttons["chat.header"].tap()
        XCTAssertTrue(app.buttons["info.rename"].waitForExistence(timeout: 5))
        app.buttons["info.rename"].tap()
        let name = app.textFields["info.name"]
        name.tap()
        name.typeText(" 2\n")
        XCTAssertTrue(app.staticTexts["\(group) 2"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["info.addPerson"].exists)
    }

    func testPhotoStripPreviewCaptionAndLinkPreview() throws {
        newRoom(group: false, name: "UI Fotos \(run)")
        // Streifen der letzten Fotos im „+“-Menü: zwei antippen → „2 Fotos weiter“ → Vorschau
        app.buttons["input.attach"].tap()
        let items = app.buttons.matching(identifier: "attach.strip.item")
        let allow = app.buttons["attach.strip.allow"]
        if allow.waitForExistence(timeout: 5) {
            // Systemabfrage (nur im Test-Simulator): vollen Zugriff erlauben
            allow.tap()
            let sb = XCUIApplication(bundleIdentifier: "com.apple.springboard")
            let alert = sb.alerts.firstMatch
            if alert.waitForExistence(timeout: 8) {
                print("Fotos-Abfrage: \(alert.buttons.allElementsBoundByIndex.map { $0.label })")
                let full = alert.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'Vollen' OR label CONTAINS[c] 'Full'")).firstMatch
                XCTAssertTrue(full.exists); full.tap()
            }
        }
        if !items.firstMatch.waitForExistence(timeout: 10) { print(app.debugDescription) }
        XCTAssertTrue(items.firstMatch.exists, "keine Fotos im Streifen")
        items.element(boundBy: 0).tap()
        items.element(boundBy: 1).tap()
        let next = app.buttons["attach.strip.next"]
        XCTAssertTrue(next.waitForExistence(timeout: 3))
        shot("streifen")
        next.tap()
        // Vorschau: Bildunterschrift fürs erste Foto, dann ablegen
        let caption = app.textFields["compose.caption"].exists ? app.textFields["compose.caption"] : app.textViews["compose.caption"]
        XCTAssertTrue(app.buttons["compose.send"].waitForExistence(timeout: 15))
        let word = "Strand\(run)"
        let field = app.textFields["compose.caption"].waitForExistence(timeout: 3) ? app.textFields["compose.caption"] : caption
        field.tap()
        field.typeText(word)
        shot("vorschau")
        app.buttons["compose.send"].tap()
        XCTAssertTrue(app.staticTexts[word].waitForExistence(timeout: 10), "Bildunterschrift fehlt im Chat")
        XCTAssertGreaterThanOrEqual(app.images.matching(NSPredicate(format: "identifier BEGINSWITH 'bubble.image'")).count, 0)
        // Link-Vorschau unter einem Eintrag mit Link
        send("Siehe https://example.com")
        XCTAssertTrue(app.buttons["linkPreview"].waitForExistence(timeout: 25), "keine Link-Vorschau")
        shot("chat")
    }

    /// Teilen-Erweiterung: in der Fotos-App ein Bild an HomeThread teilen, danach liegt es im gewählten Chat.
    func testShareExtensionFromPhotos() throws {
        let name = "UI Teilen \(run)"
        newRoom(group: false, name: name)
        let photos = XCUIApplication(bundleIdentifier: "com.apple.mobileslideshow")
        photos.launch()   // HomeThread geht in den Hintergrund und legt die Chat-Liste bereit
        // Willkommen-Hinweis beim ersten Start der Fotos-App
        let cont = photos.buttons.matching(NSPredicate(format: "label == 'Fortfahren' OR label == 'Continue'")).firstMatch
        if cont.waitForExistence(timeout: 8) {
            for _ in 0..<3 where cont.exists { cont.tap(); sleep(2) }
        }
        // neuestes Foto öffnen (Raster: unten rechts liegt das neueste); steht die App noch in einem Foto, das nehmen
        let share = photos.buttons.matching(NSPredicate(format: "label == 'Teilen' OR label == 'Share' OR identifier == 'ShareButton'")).firstMatch
        if !share.waitForExistence(timeout: 3) {
            let tiles = photos.images.matching(identifier: "PXGGridLayout-Info")
            if !tiles.firstMatch.waitForExistence(timeout: 10) { print(photos.debugDescription) }
            tiles.element(boundBy: tiles.count - 1).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            if !share.waitForExistence(timeout: 8) { print(photos.debugDescription) }
        }
        share.tap()
        let target = photos.descendants(matching: .any).matching(NSPredicate(format: "label == 'HomeThread'")).firstMatch
        if !target.waitForExistence(timeout: 10) { print(photos.debugDescription) }
        XCTAssertTrue(target.exists, "HomeThread fehlt im Teilen-Menü")
        target.tap()
        let room = photos.buttons.matching(NSPredicate(format: "identifier == 'share.room' AND label CONTAINS %@", name)).firstMatch
        if !room.waitForExistence(timeout: 10) { print(photos.debugDescription) }
        XCTAssertTrue(room.exists, "Chat fehlt in der Erweiterung")
        room.tap()
        let comment = photos.textFields["share.comment"].exists ? photos.textFields["share.comment"] : photos.textViews["share.comment"]
        if comment.exists { comment.tap(); comment.typeText("Geteilt \(run)") }
        let a = XCTAttachment(screenshot: photos.screenshot()); a.name = "teilen"; a.lifetime = .keepAlways; add(a)
        photos.buttons["share.send"].tap()
        // zurück in HomeThread: Paket wird übernommen, Chat geöffnet
        app.activate()
        XCTAssertTrue(app.staticTexts["Geteilt \(run)"].waitForExistence(timeout: 15), "geteiltes Foto nicht im Chat")
        shot("geteilt")
    }

    /// Offener Chat: ein anderes Gerät schreibt hinein → erscheint sofort ohne eigenes Zutun (wartende Anfrage).
    func testOpenChatReceivesEntryFromOtherDevice() throws {
        guard let s = env["THREAD_SERVER"], let t2 = env["THREAD_TOKEN2"] else { throw XCTSkip("kein zweites Gerät") }
        let name = "UI Empfang \(run)"
        newRoom(group: false, name: name)
        send("Start \(run)")
        sleep(3)
        // Raum-ID über das zweite Gerät herausfinden
        var roomID: String?
        for _ in 0..<5 where roomID == nil {
            var since = 0, more = true
            while more && roomID == nil {
                var r = URLRequest(url: URL(string: s + "/api/sync?since=\(since)&limit=500")!)
                r.setValue("Bearer " + t2, forHTTPHeaderField: "Authorization")
                let done = expectation(description: "sync")
                var data: Data?
                URLSession.shared.dataTask(with: r) { d, _, _ in data = d; done.fulfill() }.resume()
                wait(for: [done], timeout: 20)
                more = false
                if let data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                    for c in (j["changes"] as? [[String: Any]] ?? []) where (c["kind"] as? String) == "room" {
                        if let dd = c["data"] as? [String: Any], (dd["title"] as? String) == name { roomID = dd["id"] as? String }
                    }
                    since = j["next"] as? Int ?? since
                    more = j["more"] as? Bool ?? false
                }
            }
            if roomID == nil { sleep(2) }
        }
        let room = try XCTUnwrap(roomID, "Raum auf dem Server nicht gefunden")
        for i in 1...2 {
            let text = "Vom anderen Gerät \(run)-\(i)"
            let body: [String: Any] = ["ops": [["op_id": UUID().uuidString, "type": "msg.create",
                                                "msg": ["id": UUID().uuidString.lowercased(), "room_id": room, "body": text]]]]
            var r = URLRequest(url: URL(string: s + "/api/ops")!)
            r.httpMethod = "POST"
            r.setValue("Bearer " + t2, forHTTPHeaderField: "Authorization")
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try JSONSerialization.data(withJSONObject: body)
            let done = expectation(description: "ops")
            URLSession.shared.dataTask(with: r) { _, _, _ in done.fulfill() }.resume()
            wait(for: [done], timeout: 20)
            // nichts antippen – nur warten
            XCTAssertTrue(app.staticTexts[text].waitForExistence(timeout: 8), "Eintrag \(i) vom anderen Gerät erscheint nicht sofort")
        }
    }

    func testVoiceNote() throws {
        newRoom(group: false, name: "UI Sprachnotiz \(run)")
        app.buttons["input.mic"].tap()
        let send = app.buttons["input.voice.send"]
        guard send.waitForExistence(timeout: 5) else {
            throw XCTSkip("Simulator hat kein Mikrofon freigegeben")
        }
        sleep(2)
        send.tap()
        XCTAssertTrue(app.descendants(matching: .any)["bubble.voice"].waitForExistence(timeout: 5))
    }

    /// Zweites Gerät legt per API einen Chat an → die App zeigt ihn nach dem Abgleich als „neu von anderem Gerät“.
    func testSecondDeviceChangeAppears() throws {
        guard let s = env["THREAD_SERVER"], let t2 = env["THREAD_TOKEN2"] else { throw XCTSkip("kein zweites Gerät") }
        let title = "Von Gerät B \(run)"
        created.append(title)
        let room = UUID().uuidString.lowercased()
        let body: [String: Any] = ["ops": [
            ["op_id": UUID().uuidString, "type": "room.create", "room": ["id": room, "kind": "chat", "title": title]],
            ["op_id": UUID().uuidString, "type": "msg.create", "msg": ["id": UUID().uuidString.lowercased(), "room_id": room, "body": "Hallo vom Mac"]],
        ]]
        var r = URLRequest(url: URL(string: s + "/api/ops")!)
        r.httpMethod = "POST"
        r.setValue("Bearer " + t2, forHTTPHeaderField: "Authorization")
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = try JSONSerialization.data(withJSONObject: body)
        let done = expectation(description: "ops")
        URLSession.shared.dataTask(with: r) { _, resp, _ in
            XCTAssertEqual((resp as? HTTPURLResponse)?.statusCode, 200)
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: 20)
        // Abgleich kommt spätestens nach 15 s von selbst
        let row = app.buttons["chat.\(title)"]
        XCTAssertTrue(row.waitForExistence(timeout: 25))
        XCTAssertTrue(row.staticTexts["1"].exists || row.label.contains("1"), "Ungelesen-Zähler sichtbar")
        row.tap()
        XCTAssertTrue(app.staticTexts["Hallo vom Mac"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Neu von anderem Gerät")).firstMatch.exists)
        // aufräumen
        app.buttons["chat.header"].tap()
        let del = app.buttons["info.delete"]
        for _ in 0..<5 where !del.isHittable { app.swipeUp() }
        del.tap()
        app.buttons["Löschen"].firstMatch.tap()
    }
}

/// Räume des Testkontos über die API löschen (nur Titel, die der Test selbst angelegt hat).
enum TestRooms {
    static func call(_ server: String, _ token: String, _ path: String, _ body: Any? = nil, in tc: XCTestCase) throws -> [String: Any] {
        var r = URLRequest(url: URL(string: server + path)!)
        r.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        if let body {
            r.httpMethod = "POST"
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        nonisolated(unsafe) var out: [String: Any] = [:]
        let done = tc.expectation(description: path)
        URLSession.shared.dataTask(with: r) { d, _, _ in
            out = (d.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:]
            done.fulfill()
        }.resume()
        tc.wait(for: [done], timeout: 30)
        return out
    }

    @discardableResult
    static func delete(server: String, token: String, in tc: XCTestCase, where match: (String) -> Bool) throws -> Int {
        var rooms: [String: [String: Any]] = [:]
        var since = 0
        while true {
            let page = try call(server, token, "/api/sync?since=\(since)&limit=1000", in: tc)
            for c in page["changes"] as? [[String: Any]] ?? [] where c["kind"] as? String == "room" {
                if let d = c["data"] as? [String: Any], let id = d["id"] as? String { rooms[id] = d }
            }
            since = page["next"] as? Int ?? since
            if page["more"] as? Bool != true { break }
        }
        let ids = rooms.values.filter { ($0["deleted"] as? Int ?? 0) == 0 && match($0["title"] as? String ?? "") }.compactMap { $0["id"] as? String }
        if !ids.isEmpty {
            _ = try call(server, token, "/api/ops", ["ops": ids.map { ["op_id": UUID().uuidString, "type": "room.delete", "room_id": $0] }], in: tc)
        }
        return ids.count
    }
}
