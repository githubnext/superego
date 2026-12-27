import AVFoundation
import Observation

@MainActor @Observable
final class DictationRecorder {
    static let limit = 30
    private static let rate = 16_000
    private var engine: AVAudioEngine?
    private var restoreSession: (() throws -> Void)?
    private var deadline: Task<Void, Never>?
    private var permission: Task<Void, Never>?
    private(set) var samples: [Float] = []
    private(set) var error: String?
    var recording: Bool { engine != nil }
    var requesting: Bool { permission != nil }
    var duration: Double { Double(samples.count) / Double(Self.rate) }

    func record() {
        clear()
        permission = Task {
            let granted = await AVAudioApplication.requestRecordPermission()
            guard !Task.isCancelled else { return }
            permission = nil
            guard granted else {
                fail("Allow microphone access for Superego in Settings.")
                return
            }
            start()
        }
    }

    private func start() {
        let session = AVAudioSession.sharedInstance()
        do {
            let category = session.category
            let mode = session.mode
            let policy = session.routeSharingPolicy
            let options = session.categoryOptions
            try session.setCategory(.record, mode: .measurement)
            restoreSession = {
                try session.setCategory(category, mode: mode, policy: policy, options: options)
            }
            try session.setActive(true)
            let engine = AVAudioEngine()
            let input = engine.inputNode
            let tap = try makeTap(source: input.outputFormat(forBus: 0), rate: Self.rate) { [weak self, weak engine] result in
                DispatchQueue.main.async {
                    guard let self, let engine, self.engine === engine else { return }
                    switch result {
                    case .success(let chunk):
                        let remaining = Self.limit * Self.rate - self.samples.count
                        self.samples.append(contentsOf: chunk.prefix(remaining))
                        if chunk.count >= remaining { self.stop() }
                    case .failure(let error): self.stop(reason: error.localizedDescription)
                    }
                }
            }
            input.installTap(onBus: 0, bufferSize: 2048, format: nil, block: tap)
            self.engine = engine
            try engine.start()
            deadline = Task {
                try? await Task.sleep(for: .seconds(Self.limit))
                if !Task.isCancelled { stop() }
            }
        } catch {
            stop(reason: error.localizedDescription)
        }
    }

    func configurationChanged(_ source: Any?) {
        guard let engine, source as? AVAudioEngine === engine else { return }
        stop(reason: "Recording interrupted.")
    }

    func clear() {
        error = nil
        stop()
        samples = []
    }

    func stop(reason: String? = nil) {
        deadline?.cancel()
        deadline = nil
        permission?.cancel()
        permission = nil
        if let engine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            self.engine = nil
        }
        if let reason { fail(reason) }
        if let restoreSession {
            self.restoreSession = nil
            do {
                try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            } catch { fail(error.localizedDescription) }
            do { try restoreSession() } catch { fail(error.localizedDescription) }
            if samples.isEmpty && error == nil { fail("No audio recorded.") }
        }
    }

    private func fail(_ message: String) {
        NSLog("Dictation: %@", message)
        error = [error, message].compactMap { $0 }.joined(separator: "\n")
    }
}

// The tap runs off the main actor. Keep one resampler across buffers and hand over only owned samples.
private func makeTap(source: AVAudioFormat, rate: Int,
                     deliver: @escaping @Sendable (Result<[Float], Error>) -> Void) throws -> AVAudioNodeTapBlock {
    guard source.sampleRate > 0, source.channelCount > 0,
          let target = AVAudioFormat(standardFormatWithSampleRate: Double(rate), channels: 1),
          let converter = AVAudioConverter(from: source, to: target) else {
        throw CaptureError("No compatible microphone available.")
    }
    return { buffer, _ in
        let frames = ceil(Double(buffer.frameLength) * target.sampleRate / source.sampleRate)
        guard buffer.format == source,
              let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: AVAudioFrameCount(frames)),
              let channel = output.floatChannelData?[0] else {
            deliver(.failure(CaptureError("Microphone input changed. Record again.")))
            return
        }
        var supplied = false
        var error: NSError?
        let status = converter.convert(to: output, error: &error) { _, state in
            if supplied { state.pointee = .noDataNow; return nil }
            supplied = true
            state.pointee = .haveData
            return buffer
        }
        if status == .error {
            deliver(.failure(error ?? CaptureError("Couldn’t convert microphone audio.")))
        } else {
            deliver(.success(Array(UnsafeBufferPointer(start: channel, count: Int(output.frameLength)))))
        }
    }
}

private struct CaptureError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}
