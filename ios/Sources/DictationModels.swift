import Combine
import CryptoKit
import Foundation

struct DictationModel: Identifiable, Sendable {
    let id: String
    let name: String
    let bytes: Int64
    let language: String?
    let url: URL
    let sha256: String

    init(_ repo: String, _ name: String, _ quant: String, bytes: Int64, language: String?,
         revision: String, sha256: String) {
        id = "\(repo)-\(quant)"
        self.name = "\(name) \(quant)"
        self.bytes = bytes
        self.language = language
        self.sha256 = sha256
        url = URL(string: "https://huggingface.co/handy-computer/\(repo)-gguf/resolve/\(revision)/\(id).gguf")!
    }

    static let defaultModel = all.first { $0.id == "parakeet-ultra-Q4_K_M" }!

    // Hugging Face LFS sizes and SHA-256 at the pinned revisions. See DictationModelNotices.txt.
    static let all: [DictationModel] = [
        DictationModel(
            "nemotron-3.5-asr-streaming-0.6b", "Nemotron 3.5 Streaming", "Q4_K_M",
            bytes: 495_831_520, language: "en-US",
            revision: "53ce288f69326b415aeef030cfcb02a08a8096dd",
            sha256: "41c99fa5fb6f3d35f68e79adc3e755eca2232a8d921178bd647b71194792b8fd"),
        DictationModel(
            "nemotron-labs-unified-asr-0.6b", "Nemotron Labs Unified", "Q4_K_M",
            bytes: 485_229_440, language: nil,
            revision: "b4e9896606dea32ab54d35ad8751e54864fb1af2",
            sha256: "60135c7fea8cfcce6df60da3edfc2de7cd372238b6dc32f8308d1e1b78eb3e21"),
        DictationModel(
            "nemotron-labs-unified-asr-0.6b", "Nemotron Labs Unified", "Q8_0",
            bytes: 740_361_088, language: nil,
            revision: "b4e9896606dea32ab54d35ad8751e54864fb1af2",
            sha256: "53af479a0b724cf53a4c60931bac1808f5cee6d3c0fe52bbd29a310ad8fd662c"),
        DictationModel(
            "parakeet-ultra", "Parakeet Ultra", "Q4_K_M",
            bytes: 486_280_096, language: nil,
            revision: "a1539be1b849ea7463b88343e5277b373d0c4ea9",
            sha256: "c69b7a5f9071a7afd8a1818ef7ae542c386c4b01ed0cac380c19a99947646bf9"),
        DictationModel(
            "parakeet-ultra", "Parakeet Ultra", "Q8_0",
            bytes: 740_363_168, language: nil,
            revision: "a1539be1b849ea7463b88343e5277b373d0c4ea9",
            sha256: "007a59761e9258779f189df396b50d12b83bb5b79e66df4b955c230d2f2a0a59"),
        DictationModel(
            "moonshine-streaming-medium", "Moonshine Streaming Medium English", "Q8_0",
            bytes: 295_793_568, language: "en",
            revision: "56302cde2ae162d1357a833d91775bcd06e91e1b",
            sha256: "f7c9564249b508f6012927ec4f9e536087da53a7047f858ca9975bea5f75299e"),
    ]

    @concurrent fileprivate func verify(_ file: URL) async throws {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        guard try handle.seekToEnd() == bytes else { throw ModelError.invalid }
        try handle.seek(toOffset: 0)
        var hash = SHA256()
        while let chunk = try handle.read(upToCount: 1 << 20) {
            try Task.checkCancellation()
            hash.update(data: chunk)
        }
        let digest = hash.finalize().map { String(format: "%02x", $0) }.joined()
        guard digest == sha256 else { throw ModelError.invalid }
    }
}

private enum ModelError: LocalizedError {
    case invalid, busy, http(Int)

    var errorDescription: String? {
        switch self {
        case .invalid: "The downloaded model failed verification."
        case .busy: "This model is already downloading."
        case .http(let status): "Model download failed (HTTP \(status))."
        }
    }
}

@MainActor
final class DictationModels: ObservableObject {
    static let shared = DictationModels(directory: URL.applicationSupportDirectory.appending(path: "DictationModels"))
    @Published private(set) var progress: [String: Double] = [:]
    private let directory: URL
    private let configuration: URLSessionConfiguration

    init(directory: URL, configuration: URLSessionConfiguration = .ephemeral) {
        self.directory = directory
        self.configuration = configuration
    }

    private func destination(_ model: DictationModel) -> URL {
        directory.appending(path: "\(model.sha256).gguf")
    }

    func installed(_ model: DictationModel) -> URL? {
        let file = destination(model)
        let values = try? file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard values?.isRegularFile == true, values?.fileSize == Int(model.bytes) else { return nil }
        return file
    }

    func download(_ model: DictationModel) async throws {
        guard progress[model.id] == nil else { throw ModelError.busy }
        guard installed(model) == nil else { return }
        progress[model.id] = 0
        defer { progress[model.id] = nil }

        var folder = directory
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)

        let delegate = DownloadProgress { [weak self] count in
            guard let self, let previous = progress[model.id] else { return }
            let fraction = min(1, Double(count) / Double(model.bytes))
            if fraction - previous >= 0.005 || fraction == 1 && previous < 1 { progress[model.id] = fraction }
        }
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (file, response) = try await session.download(from: model.url)
        do {
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard status == 200 else { throw ModelError.http(status) }
            try await model.verify(file)
            try Task.checkCancellation()
            // URLSession's temporary file and Application Support are on the same volume.
            guard rename(file.path, destination(model).path) == 0 else {
                throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
            }
        } catch {
            do { try FileManager.default.removeItem(at: file) }
            catch { print("Failed to clean up model download: \(error)") }
            throw error
        }
    }

    func remove(_ model: DictationModel) throws {
        guard progress[model.id] == nil else { throw ModelError.busy }
        let file = destination(model)
        guard FileManager.default.fileExists(atPath: file.path) else { return }
        try FileManager.default.removeItem(at: file)
        objectWillChange.send()
    }
}

private final class DownloadProgress: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    // Only written synchronously at task creation; each session runs one task.
    private var observation: NSKeyValueObservation?
    let update: @MainActor @Sendable (Int64) -> Void

    init(update: @escaping @MainActor @Sendable (Int64) -> Void) {
        self.update = update
    }

    func urlSession(_ session: URLSession, didCreateTask task: URLSessionTask) {
        observation = task.observe(\.countOfBytesReceived) { [update] task, _ in
            let count = task.countOfBytesReceived
            Task { @MainActor in update(count) }
        }
    }
}
