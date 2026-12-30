import CTranscribe
import Foundation
import os
#if canImport(UIKit)
import UIKit
#endif

private final class AbortFlag: Sendable {
    let cancelled = OSAllocatedUnfairLock(initialState: false)
}

actor DictationEngine {
    typealias Result = (text: String, loadSeconds: Double, inferenceSeconds: Double)

    // Even separate windows must never have two models resident. No suspension inside run/warmCached.
    private static let worker = DictationEngine()
    private static let idleTimeout: Duration = .seconds(120)

    private var cachedURL: URL?
    private var cachedModel: OpaquePointer?
    private var idleTask: Task<Void, Never>?
    private var observersInstalled = false

    /// Load and keep a single model warm in memory for subsequent transcriptions.
    func warm(model: URL) async throws {
        try await Self.worker.warmCached(model: model)
    }

    /// Release any cached model from memory.
    func unload() async {
        await Self.worker.unloadCached()
    }

    /// One complete recording, 16 kHz mono PCM. A nil language leaves detection to the model.
    func transcribe(model: URL, samples: [Float], language: String?) async throws -> Result {
        let flag = AbortFlag()
        return try await withTaskCancellationHandler {
            try await Self.worker.run(model: model, samples: samples, language: language, flag: flag)
        } onCancel: {
            flag.cancelled.withLock { $0 = true }
        }
    }

    private func warmCached(model: URL) throws {
        idleTask?.cancel()
        idleTask = nil
        defer { scheduleIdleUnload() }
        _ = try loadIfNeeded(model: model)
    }

    private func unloadCached() {
        idleTask?.cancel()
        idleTask = nil
        if let cachedModel {
            transcribe_model_free(cachedModel)
            self.cachedModel = nil
            self.cachedURL = nil
        }
    }

    private func installObserversIfNeeded() {
        #if canImport(UIKit)
        guard !observersInstalled else { return }
        observersInstalled = true
        let center = NotificationCenter.default
        for name in [UIApplication.didEnterBackgroundNotification, UIApplication.didReceiveMemoryWarningNotification] {
            center.addObserver(forName: name, object: nil, queue: nil) { _ in
                Task { await Self.worker.unloadCached() }
            }
        }
        #endif
    }

    private func scheduleIdleUnload() {
        idleTask?.cancel()
        guard cachedModel != nil else {
            idleTask = nil
            return
        }
        let timeout = Self.idleTimeout
        idleTask = Task {
            try? await Task.sleep(for: timeout)
            guard !Task.isCancelled else { return }
            await Self.worker.unloadCached()
        }
    }

    private func loadIfNeeded(model: URL) throws -> OpaquePointer {
        let standardized = model.standardizedFileURL
        if cachedURL == standardized, let cachedModel {
            return cachedModel
        }
        // Single-model residency: always free any previous model before loading another.
        unloadCached()
        try Task.checkCancellation()
        var loaded: OpaquePointer?
        try check(transcribe_model_load_file(standardized.path, nil, &loaded), "Load model")
        guard let loaded else { throw Failure("Load model: empty handle") }
        cachedURL = standardized
        cachedModel = loaded
        installObserversIfNeeded()
        return loaded
    }

    private func run(model: URL, samples: [Float], language: String?, flag: AbortFlag) throws -> Result {
        try (language ?? "").withCString { hint in
            try decode(model: model, samples: samples, language: language == nil ? nil : hint, flag: flag)
        }
    }

    private func decode(model: URL, samples: [Float], language: UnsafePointer<CChar>?, flag: AbortFlag) throws -> Result {
        try Task.checkCancellation()
        guard !samples.isEmpty, let count = Int32(exactly: samples.count) else {
            throw Failure("Invalid recording length: \(samples.count) samples.")
        }

        idleTask?.cancel()
        idleTask = nil
        defer { scheduleIdleUnload() }

        let start = ProcessInfo.processInfo.systemUptime
        let loaded = try loadIfNeeded(model: model)
        try Task.checkCancellation()
        var session: OpaquePointer?
        try check(transcribe_session_init(loaded, nil, &session), "Open session")
        let context = Unmanaged.passRetained(flag)
        transcribe_set_abort_callback(session, { data in
            Unmanaged<AbortFlag>.fromOpaque(data!).takeUnretainedValue().cancelled.withLock { $0 }
        }, context.toOpaque())
        defer {
            transcribe_set_abort_callback(session, nil, nil)
            context.release()
            transcribe_session_free(session)
        }
        var capabilities = transcribe_capabilities()
        transcribe_capabilities_init(&capabilities)
        try check(transcribe_model_get_capabilities(loaded, &capabilities), "Read model capabilities")
        let ready = ProcessInfo.processInfo.systemUptime

        try Task.checkCancellation()
        var params = transcribe_run_params()
        transcribe_run_params_init(&params)
        params.timestamps = TRANSCRIBE_TIMESTAMPS_NONE
        params.language = language
        if capabilities.supports_streaming {
            // Feed the same clip once, then flush the decoder before reading any text.
            try check(transcribe_stream_begin(session, &params, nil), "Start transcription")
            try Task.checkCancellation()
            try check(transcribe_stream_feed(session, samples, count, nil), "Transcribe recording")
            try Task.checkCancellation()
            try check(transcribe_stream_finalize(session, nil), "Finish transcription")
        } else {
            try check(transcribe_run(session, samples, count, &params), "Transcribe recording")
        }
        try Task.checkCancellation()
        guard !transcribe_was_truncated(session) else {
            throw Failure("Transcription stopped before the recording ended.")
        }
        let text = String(cString: transcribe_full_text(session)).trimmingCharacters(in: .whitespacesAndNewlines)
        return (text, ready - start, ProcessInfo.processInfo.systemUptime - ready)
    }

    private func check(_ status: transcribe_status, _ operation: String) throws {
        if status == TRANSCRIBE_ERR_ABORTED { throw CancellationError() }
        guard status != TRANSCRIBE_OK else { return }
        let reason = String(cString: transcribe_status_string(Int32(bitPattern: status.rawValue)))
        throw Failure("\(operation): \(reason)")
    }

    private struct Failure: LocalizedError {
        let errorDescription: String?

        init(_ message: String) {
            errorDescription = message
            NSLog("Dictation: %@", message)
        }
    }
}
