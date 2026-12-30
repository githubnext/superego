import AVFoundation
import Combine
import Foundation
import UIKit

@MainActor
final class DictationBridge {
    private let model = DictationModel.defaultModel
    private let models = DictationModels.shared
    private let engine = DictationEngine()
    private let recorder = DictationRecorder()
    private let emit: ([String: Any]) -> Void
    private var prepareTask: Task<Void, Error>?
    private var transcriptionTask: Task<DictationEngine.Result, Error>?
    private var cancellables: Set<AnyCancellable> = []

    init(emit: @escaping ([String: Any]) -> Void) {
        self.emit = emit
        recorder.onLevel = { [weak self] level, duration in
            self?.emit(["type": "level", "level": level, "duration": duration])
        }
        recorder.onAutoStop = { [weak self] cause in
            guard let self else { return }
            switch cause {
            case .manual:
                break
            case .limitReached:
                self.emit(["type": "stopped", "reason": "Recording reached the 30-second limit."])
            case .interrupted(let reason):
                self.emit(["type": "stopped", "reason": reason])
            case .error(let message):
                self.emit(["type": "error", "message": message])
            }
        }
        NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] note in
                guard let self,
                      note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue else { return }
                self.interrupt("Recording interrupted.")
            }
            .store(in: &cancellables)
        // Stopping or releasing the engine on its notification queue can deadlock.
        NotificationCenter.default.publisher(for: .AVAudioEngineConfigurationChange)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] note in
                self?.recorder.configurationChanged(note.object)
            }
            .store(in: &cancellables)
        NotificationCenter.default.publisher(for: UIScene.didEnterBackgroundNotification)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                guard let self else { return }
                self.interrupt("Recording stopped in background.")
                self.transcriptionTask?.cancel()
            }
            .store(in: &cancellables)
    }

    func handle(_ op: String, replyHandler: @escaping (Any?, String?) -> Void) -> Bool {
        switch op {
        case "dictation.status":
            replyHandler(status(), nil)
        case "dictation.prepare":
            runAsync(op, replyHandler: replyHandler) { try await self.prepare() }
        case "dictation.start":
            runAsync(op, replyHandler: replyHandler) { try await self.start() }
        case "dictation.stop":
            runAsync(op, replyHandler: replyHandler) { try await self.stop() }
        case "dictation.cancel":
            replyHandler(cancel(), nil)
        default:
            return false
        }
        return true
    }

    func cancel() -> [String: Any] {
        transcriptionTask?.cancel()
        transcriptionTask = nil
        recorder.clear()
        return ["cancelled": true]
    }

    private func interrupt(_ reason: String) {
        if recorder.recording || recorder.requesting {
            recorder.stop(cause: .interrupted(reason))
        }
    }

    private func status() -> [String: Any] {
        let installed = models.installed(model) != nil
        let progress = models.progress[model.id]
        return [
            "ready": installed,
            "downloading": progress != nil,
            "progress": progress ?? NSNull(),
        ]
    }

    private func prepare() async throws -> [String: Any] {
        if let existing = prepareTask {
            try await existing.value
            return ["ready": true]
        }
        let task = Task<Void, Error> {
            defer { self.prepareTask = nil }
            if self.models.installed(self.model) == nil {
                let subscription = self.models.$progress
                    .compactMap { $0[self.model.id] }
                    .removeDuplicates()
                    .sink { [weak self] progress in
                        self?.emit(["type": "download", "progress": progress])
                    }
                defer { subscription.cancel() }
                try await self.models.download(self.model)
            }
            guard let url = self.models.installed(self.model) else {
                throw BridgeError("Dictation model is not available.")
            }
            try await self.engine.warm(model: url)
        }
        prepareTask = task
        try await task.value
        return ["ready": true]
    }

    private func start() async throws -> [String: Any] {
        guard models.installed(model) != nil else {
            throw BridgeError("Dictation model is not downloaded yet.")
        }
        transcriptionTask?.cancel()
        transcriptionTask = nil
        try await recorder.startRecording()
        return ["started": true]
    }

    private func stop() async throws -> [String: Any] {
        if recorder.recording || recorder.requesting {
            recorder.stop()
        }
        let samples = recorder.samples
        let duration = recorder.duration
        let recorderError = recorder.error
        recorder.clear()
        guard !samples.isEmpty else {
            throw BridgeError(recorderError ?? "No audio recorded.")
        }
        guard let url = models.installed(model) else {
            throw BridgeError("Dictation model is not downloaded yet.")
        }
        transcriptionTask?.cancel()
        let task = Task {
            try await self.engine.transcribe(model: url, samples: samples, language: self.model.language)
        }
        transcriptionTask = task
        defer {
            if transcriptionTask == task { transcriptionTask = nil }
        }
        let result = try await task.value
        return ["text": result.text, "duration": duration]
    }

    private func runAsync(_ op: String, replyHandler: @escaping (Any?, String?) -> Void,
                          _ work: @escaping @MainActor () async throws -> [String: Any]) {
        Task { @MainActor in
            do {
                replyHandler(try await work(), nil)
            } catch is CancellationError {
                NSLog("Superego: %@ cancelled", op)
                replyHandler(nil, "Dictation cancelled.")
            } catch {
                NSLog("Superego: %@ failed: %@", op, error.localizedDescription)
                replyHandler(nil, error.localizedDescription)
            }
        }
    }
}

private struct BridgeError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}
