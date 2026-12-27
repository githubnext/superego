import CTranscribe
import Foundation

actor DictationEngine {
    typealias Result = (text: String, loadSeconds: Double, inferenceSeconds: Double)

    // Even separate windows must never have two models resident. No suspension inside run.
    private static let worker = DictationEngine()

    /// One complete recording, 16 kHz mono PCM. A nil language leaves detection to the model.
    func transcribe(model: URL, samples: [Float], language: String?) async throws -> Result {
        try await Self.worker.run(model: model, samples: samples, language: language)
    }

    private func run(model: URL, samples: [Float], language: String?) throws -> Result {
        try Task.checkCancellation()
        guard !samples.isEmpty, let count = Int32(exactly: samples.count) else {
            throw Failure("Invalid recording length: \(samples.count) samples.")
        }

        let start = ProcessInfo.processInfo.systemUptime
        var loaded: OpaquePointer?
        try check(transcribe_model_load_file(model.path, nil, &loaded), "Load model")
        defer { transcribe_model_free(loaded) }
        var session: OpaquePointer?
        try check(transcribe_session_init(loaded, nil, &session), "Open session")
        defer { transcribe_session_free(session) }
        var capabilities = transcribe_capabilities()
        transcribe_capabilities_init(&capabilities)
        try check(transcribe_model_get_capabilities(loaded, &capabilities), "Read model capabilities")
        let ready = ProcessInfo.processInfo.systemUptime

        try Task.checkCancellation()
        var params = transcribe_run_params()
        transcribe_run_params_init(&params)
        params.timestamps = TRANSCRIBE_TIMESTAMPS_NONE
        try (language ?? "").withCString { hint in
            params.language = language == nil ? nil : hint
            if capabilities.supports_streaming {
                // Feed the same clip once, then flush the decoder before reading any text.
                try check(transcribe_stream_begin(session, &params, nil), "Start transcription")
                try check(transcribe_stream_feed(session, samples, count, nil), "Transcribe recording")
                try check(transcribe_stream_finalize(session, nil), "Finish transcription")
            } else {
                try check(transcribe_run(session, samples, count, &params), "Transcribe recording")
            }
        }
        guard !transcribe_was_truncated(session) else {
            throw Failure("Transcription stopped before the recording ended.")
        }
        let text = String(cString: transcribe_full_text(session)).trimmingCharacters(in: .whitespacesAndNewlines)
        return (text, ready - start, ProcessInfo.processInfo.systemUptime - ready)
    }

    private func check(_ status: transcribe_status, _ operation: String) throws {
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
