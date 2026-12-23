import Foundation

nonisolated extension URL {
    var isDirectoryOnDisk: Bool {
        var d: ObjCBool = false
        return FileManager.default.fileExists(atPath: path, isDirectory: &d) && d.boolValue
    }
}

/// Ordner als ZIP verpacken (das System macht das beim „Lesen zum Hochladen“ von selbst).
nonisolated enum FolderZip {
    static func make(_ folder: URL) async -> URL? {
        await Task.detached {
            var out: URL?
            var err: NSError?
            NSFileCoordinator().coordinate(readingItemAt: folder, options: .forUploading, error: &err) { zip in
                // die Datei gehört dem System nur während dieses Aufrufs
                let t = FileManager.default.temporaryDirectory.appendingPathComponent("ordner-\(UUID().uuidString).zip")
                if (try? FileManager.default.copyItem(at: zip, to: t)) != nil { out = t }
            }
            return out
        }.value
    }
}
