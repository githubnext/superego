import AVFoundation
import Observation

@MainActor @Observable
final class DictationRecorder {
    enum StopCause {
        case manual
        case limitReached
        case interrupted(String)
        case error(String)
    }

    static let limit = 30
    private static let rate = 16_000
    private static let levelInterval: TimeInterval = 0.05 // ~20 Hz

    private var engine: AVAudioEngine?
    private var restoreSession: (() throws -> Void)?
    private var deadline: Task<Void, Never>?
    private var permission: Task<Void, Error>?
    private var lastLevelEmit: TimeInterval = 0

    private(set) var samples: [Float] = []
    private(set) var error: String?
    private(set) var level: Double = 0

    @ObservationIgnored var onLevel: ((_ level: Double, _ duration: Double) -> Void)?
    @ObservationIgnored var onAutoStop: ((StopCause) -> Void)?

    var recording: Bool { engine != nil }
    var requesting: Bool { permission != nil }
    var duration: Double { Double(samples.count) / Double(Self.rate) }

    func record() {
        clear()
        permission = Task {
            try await requestAndStart()
        }
    }

    /// Requests microphone permission if needed and starts recording, throwing on failure.
    func startRecording() async throws {
        clear()
        let task = Task {
            try await requestAndStart()
        }
        permission = task
        try await task.value
    }

    private func requestAndStart() async throws {
        let granted = await AVAudioApplication.requestRecordPermission()
        try Task.checkCancellation()
        permission = nil
        guard granted else {
            let message = "Allow microphone access for Superego in Settings."
            fail(message)
            throw CaptureError(message)
        }
        try startEngine()
    }

    private func startEngine() throws {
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
            lastLevelEmit = 0
            let tap = try makeTap(source: input.outputFormat(forBus: 0), rate: Self.rate) { [weak self, weak engine] result in
                DispatchQueue.main.async {
                    guard let self, let engine, self.engine === engine else { return }
                    switch result {
                    case .success(let delivery):
                        let remaining = Self.limit * Self.rate - self.samples.count
                        self.samples.append(contentsOf: delivery.samples.prefix(remaining))
                        self.level = delivery.level
                        if delivery.samples.count >= remaining {
                            self.stop(cause: .limitReached)
                        } else {
                            self.emitLevelIfDue(delivery.level)
                        }
                    case .failure(let error):
                        self.stop(cause: .error(error.localizedDescription))
                    }
                }
            }
            input.installTap(onBus: 0, bufferSize: 2048, format: nil, block: tap)
            self.engine = engine
            try engine.start()
            deadline = Task {
                try? await Task.sleep(for: .seconds(Self.limit))
                if !Task.isCancelled { stop(cause: .limitReached) }
            }
        } catch {
            stop(cause: .manual)
            fail(error.localizedDescription)
            throw error
        }
    }

    private func emitLevelIfDue(_ level: Double) {
        let now = ProcessInfo.processInfo.systemUptime
        guard lastLevelEmit == 0 || now - lastLevelEmit >= Self.levelInterval else { return }
        lastLevelEmit = now
        onLevel?(level, duration)
    }

    func configurationChanged(_ source: Any?) {
        guard let engine, source as? AVAudioEngine === engine else { return }
        stop(cause: .interrupted("Recording interrupted."))
    }

    func clear() {
        error = nil
        stop()
        samples = []
        level = 0
    }

    func stop(reason: String? = nil) {
        stop(cause: reason.map { .interrupted($0) } ?? .manual)
    }

    func stop(cause: StopCause) {
        let wasActive = engine != nil || permission != nil
        deadline?.cancel()
        deadline = nil
        permission?.cancel()
        permission = nil
        lastLevelEmit = 0
        level = 0
        if let engine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            self.engine = nil
        }
        switch cause {
        case .manual, .limitReached: break
        case .interrupted(let message), .error(let message): fail(message)
        }
        if let restoreSession {
            self.restoreSession = nil
            do {
                try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            } catch { fail(error.localizedDescription) }
            do { try restoreSession() } catch { fail(error.localizedDescription) }
            if samples.isEmpty && error == nil { fail("No audio recorded.") }
        }
        if wasActive {
            switch cause {
            case .manual: break
            case .limitReached, .interrupted, .error: onAutoStop?(cause)
            }
        }
    }

    private func fail(_ message: String) {
        NSLog("Dictation: %@", message)
        error = [error, message].compactMap { $0 }.joined(separator: "\n")
    }
}

private struct TapDelivery: Sendable {
    let samples: [Float]
    let level: Double
}

// Compute speech-scaled RMS level in 0...1 without allocations.
private func speechLevel(_ buffer: UnsafeBufferPointer<Float>) -> Double {
    guard !buffer.isEmpty else { return 0 }
    var sum: Float = 0
    for sample in buffer { sum += sample * sample }
    let rms = sqrt(sum / Float(buffer.count))
    guard rms > 1e-6 else { return 0 }
    // Map -55 dBFS .. -10 dBFS to 0 .. 1, clamped.
    let db = 20 * log10(Double(rms))
    return min(1, max(0, (db + 55) / 45))
}

// The tap runs off the main actor. Keep one resampler across buffers and hand over only owned samples.
private func makeTap(source: AVAudioFormat, rate: Int,
                     deliver: @escaping @Sendable (Result<TapDelivery, Error>) -> Void) throws -> AVAudioNodeTapBlock {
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
            let pointer = UnsafeBufferPointer(start: channel, count: Int(output.frameLength))
            deliver(.success(TapDelivery(samples: Array(pointer), level: speechLevel(pointer))))
        }
    }
}

private struct CaptureError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}
