// From ios/: swiftc -swift-version 6 Sources/DictationModels.swift Tests/DictationModelsTests.swift -o /tmp/models-test && /tmp/models-test
import Combine
import CryptoKit
import Foundation

private final class Fixture: URLProtocol {
    static let data = Data(repeating: 42, count: 1_100_000)
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let url = request.url!
        let status = url.lastPathComponent.hasPrefix("missing") ? 404 : 200
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil,
                                       headerFields: ["Content-Length": "\(Self.data.count)"])!
        client!.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client!.urlProtocol(self, didLoad: Self.data.prefix(500_000))
        if url.lastPathComponent.hasPrefix("cancel") { return }
        client!.urlProtocol(self, didLoad: Self.data.dropFirst(500_000))
        client!.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@main
struct DictationModelsTests {
    @MainActor static func main() async throws {
        let catalog = DictationModel.all
        precondition(catalog.map(\.id) == [
            "nemotron-3.5-asr-streaming-0.6b-Q4_K_M",
            "nemotron-labs-unified-asr-0.6b-Q4_K_M",
            "nemotron-labs-unified-asr-0.6b-Q8_0",
            "parakeet-ultra-Q4_K_M",
            "parakeet-ultra-Q8_0",
            "moonshine-streaming-medium-Q8_0",
        ])
        precondition(Set(catalog.map(\.sha256)).count == catalog.count)
        precondition(catalog.map(\.language) == ["en-US", nil, nil, nil, nil, "en"])
        for model in catalog {
            precondition(model.url.absoluteString.hasPrefix("https://huggingface.co/handy-computer/"))
            precondition(model.url.deletingLastPathComponent().lastPathComponent.count == 40)
            precondition(model.sha256.count == 64 && model.sha256.allSatisfy(\.isHexDigit))
        }

        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [Fixture.self]
        let store = DictationModels(directory: folder, configuration: config)
        let digest = SHA256.hash(data: Fixture.data).map { String(format: "%02x", $0) }.joined()
        func fixture(_ id: String) -> DictationModel {
            DictationModel(id, id, "test", bytes: Int64(Fixture.data.count) + (id == "short" ? 1 : 0),
                           language: nil, revision: "fixture", sha256: id == "bad" ? "wrong" : digest)
        }
        for id in ["missing", "short", "bad"] {
            do {
                try await store.download(fixture(id))
                fatalError("Accepted \(id)")
            } catch { print(id, error) }
            precondition(store.progress.isEmpty && store.installed(fixture(id)) == nil)
        }
        let model = fixture("ok")
        var samples: [Double] = []
        let subscription = store.$progress.sink { if let value = $0[model.id] { samples.append(value) } }
        try await store.download(model)
        subscription.cancel()
        precondition(samples.first == 0 && samples.contains { $0 > 0 && $0 <= 1 })
        let data = try Data(contentsOf: store.installed(model)!)
        precondition(data == Fixture.data && store.progress.isEmpty)
        try store.remove(model)
        precondition(store.installed(model) == nil)
        let cancelled = fixture("cancel")
        let task = Task { try await store.download(cancelled) }
        for await state in store.$progress.values where (state[cancelled.id] ?? 0) > 0 { break }
        task.cancel()
        do {
            try await task.value
            fatalError("Installed cancelled model")
        } catch is CancellationError {
        } catch let error as URLError where error.code == .cancelled {}
        let files = try FileManager.default.contentsOfDirectory(atPath: folder.path)
        precondition(files.isEmpty && store.progress.isEmpty)
        let backup = try folder.resourceValues(forKeys: [.isExcludedFromBackupKey])
        precondition(backup.isExcludedFromBackup == true)
        print("Dictation model tests passed")
    }
}
