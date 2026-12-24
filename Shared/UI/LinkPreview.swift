import CryptoKit
import SwiftUI

/// Vorschau eines Links (Titel, Seite, Bild) – wie im Messenger unter Einträgen mit Link. Wird auf dem Gerät von der
/// verlinkten Seite geholt (abschaltbar in den Einstellungen) und dauerhaft zwischengespeichert, damit sie beim
/// Scrollen sofort da ist und nicht jedes Mal neu lädt.
nonisolated struct LinkPreviewData: Codable, Hashable, Sendable {
    var title: String?
    var host: String
    /// lokal gespeichertes Vorschaubild
    var image: String?
}

@MainActor
final class LinkPreviewStore {
    static let shared = LinkPreviewStore()

    private var memory: [String: LinkPreviewData] = [:]
    /// Seiten, die keine Vorschau lieferten (nur für diesen Start)
    private var failed: Set<String> = []
    private var inflight: [String: Task<LinkPreviewData?, Never>] = [:]

    private let dir: URL = {
        let d = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("HomeThread/LinkPreviews", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }()

    private func key(_ url: URL) -> String {
        SHA256.hash(data: Data(url.absoluteString.utf8)).prefix(12).map { String(format: "%02x", $0) }.joined()
    }

    /// schon bekannt (ohne Netz)
    func cached(_ url: URL) -> LinkPreviewData? {
        let k = key(url)
        if let p = memory[k] { return p }
        guard let d = try? Data(contentsOf: dir.appendingPathComponent(k + ".json")),
              let p = try? JSONDecoder().decode(LinkPreviewData.self, from: d) else { return nil }
        memory[k] = p
        return p
    }

    func imageURL(_ p: LinkPreviewData) -> URL? { p.image.map { dir.appendingPathComponent($0) } }

    func load(_ url: URL) async -> LinkPreviewData? {
        if let p = cached(url) { return p }
        let k = key(url)
        if failed.contains(k) { return nil }
        if let t = inflight[k] { return await t.value }
        let dir = self.dir
        let t = Task<LinkPreviewData?, Never> {
            await LinkFetcher.shared.fetch(url, key: k, dir: dir)
        }
        inflight[k] = t
        let p = await t.value
        inflight[k] = nil
        if let p { memory[k] = p } else { failed.insert(k) }
        return p
    }

    /// erster Web-Link in einem formatierten Text (Links auf andere Einträge zählen nicht)
    static func firstWebLink(_ text: AttributedString) -> URL? {
        for run in text.runs {
            if let u = run.link, let s = u.scheme?.lowercased(), s == "http" || s == "https" { return u }
        }
        return nil
    }
}

/// Holt Titel und Bild einer Seite mit einem schlichten Abruf (nur der Seitenkopf wird gelesen, höchstens zwei zugleich).
/// Bewusst ohne LinkPresentation: das startet am Mac für jeden Link einen eigenen Browser-Prozess.
actor LinkFetcher {
    static let shared = LinkFetcher()
    private var running = 0
    private var waiting: [CheckedContinuation<Void, Never>] = []
    private let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 10
        c.timeoutIntervalForResource = 15
        c.httpShouldSetCookies = false
        c.httpAdditionalHeaders = ["User-Agent": "Mozilla/5.0 (compatible; HomeThread link preview; facebookexternalhit/1.1)", "Accept": "text/html,image/*"]
        return URLSession(configuration: c)
    }()

    func fetch(_ url: URL, key: String, dir: URL) async -> LinkPreviewData? {
        if running >= 2 { await withCheckedContinuation { waiting.append($0) } } else { running += 1 }
        defer { if waiting.isEmpty { running -= 1 } else { waiting.removeFirst().resume() } }
        guard let (data, resp) = await load(url, limit: 600_000), let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { return nil }
        let final = http.url ?? url
        var p = LinkPreviewData(title: nil, host: final.host()?.replacingOccurrences(of: "www.", with: "") ?? url.absoluteString)
        var picture: Data?
        if http.mimeType?.hasPrefix("image/") == true {
            picture = data
        } else {
            let html = String(decoding: data, as: UTF8.self)
            p.title = Self.meta("og:title", html) ?? Self.meta("twitter:title", html) ?? Self.title(html)
            if let s = Self.meta("og:image", html) ?? Self.meta("twitter:image", html), let u = URL(string: s, relativeTo: final)?.absoluteURL,
               u.scheme == "https" || u.scheme == "http" { picture = await load(u, limit: 8_000_000)?.0 }
        }
        if let picture {
            let jpg = await MainActor.run { Media.cgImage(data: picture, maxPixel: 600).flatMap { Media.jpeg($0, quality: 0.8) } }
            if let jpg, (try? jpg.write(to: dir.appendingPathComponent(key + ".jpg"))) != nil { p.image = key + ".jpg" }
        }
        guard p.title?.isEmpty == false || p.image != nil else { return nil }
        if let d = try? JSONEncoder().encode(p) { try? d.write(to: dir.appendingPathComponent(key + ".json")) }
        return p
    }

    private func load(_ url: URL, limit: Int) async -> (Data, URLResponse)? {
        guard let (bytes, resp) = try? await session.bytes(from: url) else { return nil }
        var d = Data()
        do {
            for try await b in bytes {
                d.append(b)
                if d.count >= limit { break }
            }
        } catch { if d.isEmpty { return nil } }
        return (d, resp)
    }

    static func meta(_ name: String, _ html: String) -> String? {
        let n = NSRegularExpression.escapedPattern(for: name)
        for p in ["<meta[^>]*(?:property|name)=[\"']\(n)[\"'][^>]*content=(\"[^\"]*\"|'[^']*')", "<meta[^>]*content=(\"[^\"]*\"|'[^']*')[^>]*(?:property|name)=[\"']\(n)[\"']"] {
            if let v = first(p, html) { let t = clean(String(v.dropFirst().dropLast())); if !t.isEmpty { return t } }
        }
        return nil
    }

    static func title(_ html: String) -> String? { first("<title[^>]*>([^<]*)</title>", html).map(clean).flatMap { $0.isEmpty ? nil : $0 } }

    private static func first(_ pattern: String, _ html: String) -> String? {
        guard let re = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive),
              let m = re.firstMatch(in: html, range: NSRange(html.startIndex..., in: html)), let r = Range(m.range(at: 1), in: html) else { return nil }
        return String(html[r])
    }

    static func clean(_ s: String) -> String {
        var t = s
        for (a, b) in [("&quot;", "\""), ("&#39;", "'"), ("&#x27;", "'"), ("&apos;", "'"), ("&lt;", "<"), ("&gt;", ">"), ("&nbsp;", " "), ("&amp;", "&")] {
            t = t.replacingOccurrences(of: a, with: b)
        }
        return String(t.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(300))
    }
}

/// Karte unter dem Text: Bild (falls vorhanden), Titel, Seite. Tippen öffnet den Link.
struct LinkPreviewCard: View {
    let url: URL
    @State private var data: LinkPreviewData?
    @Environment(\.openURL) private var openURL

    init(url: URL) {
        self.url = url
        _data = State(initialValue: LinkPreviewStore.shared.cached(url))
    }

    var body: some View {
        // nie ganz leer: eine leere Ansicht startet ihr `.task` nicht
        ZStack {
            if let data {
                Button { openURL(url) } label: { card(data) }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("linkPreview")
            } else {
                Color.clear.frame(width: 1, height: 1)
            }
        }
        .task(id: url) {
            if data == nil { data = await LinkPreviewStore.shared.load(url) }
        }
    }

    private func card(_ p: LinkPreviewData) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if let img = LinkPreviewStore.shared.imageURL(p) {
                LocalImage(url: img, maxPixel: 600, contentMode: .fill)
                    .frame(height: 130)
                    .frame(maxWidth: .infinity)
                    .clipped()
            }
            VStack(alignment: .leading, spacing: 2) {
                if let t = p.title, !t.isEmpty {
                    Text(t).font(.callout.weight(.semibold)).foregroundStyle(Theme.text1Bubble).lineLimit(2)
                }
                Text(p.host).font(.caption).foregroundStyle(Theme.metaText).lineLimit(1)
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(maxWidth: 300)
        .background(Color.primary.opacity(0.06))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .contentShape(Rectangle())
    }
}
