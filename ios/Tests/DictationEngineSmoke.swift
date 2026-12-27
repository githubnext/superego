import AVFoundation
import Foundation

// Compile alongside Sources/DictationEngine.swift with the pinned macOS framework.
// Arguments: transcribe.cpp/samples/jfk.wav and one or more cached English Moonshine GGUFs.
@main
struct DictationEngineSmoke {
    static func main() async throws {
        let arguments = CommandLine.arguments
        precondition(arguments.count >= 3)
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: arguments[1]))
        precondition(file.processingFormat.sampleRate == 16000 && file.processingFormat.channelCount == 1)
        let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length))!
        try file.read(into: buffer)
        let samples = Array(UnsafeBufferPointer(start: buffer.floatChannelData![0], count: Int(buffer.frameLength)))
        let engine = DictationEngine()
        for path in arguments.dropFirst(2) {
            let model = URL(fileURLWithPath: path)
            for language: String? in ["en", nil] {
                let result = try await engine.transcribe(model: model, samples: samples, language: language)
                print(model.lastPathComponent, result)
                precondition(result.loadSeconds > 0 && result.inferenceSeconds > 0)
                precondition(result.text.lowercased().contains("what you can do for your country"))
                // Cancel during a warm decode, then run again to check cleanup and flag isolation.
                if language != nil {
                    let clip = samples + samples
                    let task = Task { try await engine.transcribe(model: model, samples: clip, language: language) }
                    try await Task.sleep(for: .milliseconds(75))
                    task.cancel()
                    do {
                        _ = try await task.value
                        fatalError("Returned a cancelled transcript")
                    } catch is CancellationError {
                        print(model.lastPathComponent, "cancelled")
                    }
                }
            }
        }
    }
}
