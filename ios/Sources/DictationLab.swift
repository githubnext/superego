import AVFoundation
import SwiftUI

struct DictationLab: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject private var models = DictationModels.shared
    @State private var recorder = DictationRecorder()
    @State private var selected = Set<String>()
    @State private var downloads: [String: Task<Void, Never>] = [:]
    @State private var errors: [String: String] = [:]
    @State private var comparison: Task<Void, Never>?
    @State private var current: String?
    @State private var results: [String: Result<DictationEngine.Result, Error>] = [:]

    var body: some View {
        NavigationStack {
            Form {
                recording
                if !results.isEmpty {
                    Section {
                        ForEach(DictationModel.all) { model in
                            if let result = results[model.id] {
                                Transcript(name: model.name, result: result)
                            }
                        }
                    } header: {
                        HStack {
                            Text("Results")
                            Spacer()
                            Button("Copy results", systemImage: "doc.on.doc") {
                                copy(formattedResults)
                            }
                            .textCase(nil)
                            .font(.subheadline)
                        }
                    }
                }
                Section("Models") {
                    ForEach(DictationModel.all) { model in
                        modelRow(model)
                    }
                }
            }
            .navigationTitle("Dictation Lab")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { dismiss() } }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { note in
            if note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue {
                interrupt()
            }
        }
        // Stopping or releasing the engine on its notification queue can deadlock.
        .onReceive(NotificationCenter.default.publisher(for: .AVAudioEngineConfigurationChange)
            .receive(on: DispatchQueue.main)) { note in
            recorder.configurationChanged(note.object)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIScene.didEnterBackgroundNotification)) { _ in
            interrupt()
            comparison?.cancel()
        }
        .onDisappear {
            recorder.clear()
            comparison?.cancel()
            for download in downloads.values { download.cancel() }
        }
    }

    private func interrupt() {
        if recorder.recording || recorder.requesting { recorder.stop(reason: "Recording interrupted.") }
    }

    private var recording: some View {
        Section {
            HStack {
                if recorder.recording {
                    Button("Stop", systemImage: "stop.fill", role: .destructive) { recorder.stop() }
                } else {
                    Button(recorder.samples.isEmpty ? "Record" : "Record again", systemImage: "mic.fill") {
                        results = [:]
                        recorder.record()
                    }
                    .disabled(recorder.requesting || comparison != nil)
                }
                Spacer()
                Text(seconds(recorder.duration)).monospacedDigit()
                if !recorder.recording && !recorder.samples.isEmpty {
                    Button("Clear", role: .destructive) {
                        recorder.clear()
                        results = [:]
                    }
                    .disabled(comparison != nil)
                }
            }
            .buttonStyle(.borderless)
            if let error = recorder.error { Text(error).foregroundStyle(.red) }
            if let current, let comparison {
                HStack {
                    ProgressView()
                    Text(current)
                    Spacer()
                    Button("Cancel") {
                        comparison.cancel()
                        self.current = "Stopping…"
                    }.disabled(comparison.isCancelled)
                }
            } else if !recorder.samples.isEmpty && !recorder.recording {
                Button("Compare selected models", action: compare).disabled(selected.isEmpty || comparison != nil)
            }
        } footer: {
            Text("Record up to \(DictationRecorder.limit) seconds. Audio stays on this device until you close the lab.")
        }
    }

    private func modelRow(_ model: DictationModel) -> some View {
        let id = model.id
        let installed = models.installed(model) != nil
        return VStack(alignment: .leading) {
            HStack {
                VStack(alignment: .leading) {
                    Text(model.name)
                    Text(model.bytes, format: .byteCount(style: .file)).font(.subheadline).foregroundStyle(.secondary)
                }
                Spacer()
                if installed {
                    Toggle("Select \(model.name)", isOn: Binding(get: { selected.contains(id) }, set: { on in
                        if on { selected.insert(id) } else { selected.remove(id) }
                    })).labelsHidden().disabled(comparison != nil)
                    Menu {
                        Button("Remove download", role: .destructive) {
                            do {
                                try models.remove(model)
                                selected.remove(id)
                                errors[id] = nil
                            } catch { report(error, model) }
                        }
                    } label: { Label("Manage \(model.name)", systemImage: "ellipsis.circle").labelStyle(.iconOnly) }
                    .disabled(comparison != nil)
                } else if let download = downloads[id] {
                    Button("Cancel") { download.cancel() }
                } else if models.progress[id] == nil {
                    Button("Download", systemImage: "arrow.down.circle") { download(model) }.labelStyle(.iconOnly).controlSize(.large)
                }
            }
            if let progress = models.progress[id] {
                ProgressView(value: progress) { Text(progress == 1 ? "Verifying…" : progress.formatted(.percent)) }
                    .font(.caption)
            }
            if let error = errors[id] { Text(error).foregroundStyle(.red) }
        }
        .buttonStyle(.borderless)
    }

    private func report(_ error: Error, _ model: DictationModel) {
        NSLog("Dictation: %@: %@", model.name, error.localizedDescription)
        errors[model.id] = error.localizedDescription
    }

    private func download(_ model: DictationModel) {
        errors[model.id] = nil
        downloads[model.id] = Task {
            defer { downloads[model.id] = nil }
            do {
                try await models.download(model)
                selected.insert(model.id)
            } catch {
                if !Task.isCancelled { report(error, model) }
            }
        }
    }

    private func compare() {
        let samples = recorder.samples
        let queue = DictationModel.all.filter { selected.contains($0.id) }
        results = [:]
        comparison = Task {
            defer { comparison = nil; current = nil }
            let engine = DictationEngine()
            for model in queue {
                guard !Task.isCancelled else { return }
                current = model.name
                do {
                    guard let url = models.installed(model) else { throw CocoaError(.fileNoSuchFile) }
                    let result = try await engine.transcribe(model: url, samples: samples, language: model.language)
                    guard !Task.isCancelled else { return }
                    results[model.id] = .success(result)
                } catch is CancellationError {
                    return
                } catch {
                    guard !Task.isCancelled else { return }
                    NSLog("Dictation: %@: %@", model.name, error.localizedDescription)
                    results[model.id] = .failure(error)
                }
            }
        }
    }
    private var formattedResults: String {
        var blocks: [String] = ["Recording: \(seconds(recorder.duration))"]
        for model in DictationModel.all {
            guard let result = results[model.id] else { continue }
            switch result {
            case .success(let output):
                let timing = "Load \(seconds(output.loadSeconds)) · Inference \(seconds(output.inferenceSeconds))"
                let body = output.text.isEmpty ? "No speech detected" : output.text
                blocks.append("### \(model.name)\n\(timing)\n\(body)")
            case .failure(let error):
                blocks.append("### \(model.name)\nError: \(error.localizedDescription)")
            }
        }
        return blocks.joined(separator: "\n\n")
    }
}

private func copy(_ text: String) {
    UIPasteboard.general.setItems([["public.utf8-plain-text": text]], options: [.localOnly: true])
}

private func seconds(_ value: Double) -> String {
    value.formatted(.number.precision(.fractionLength(2))) + " s"
}

private struct Transcript: View {
    let name: String
    let result: Result<DictationEngine.Result, Error>

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(name).font(.headline)
            switch result {
            case .success(let output):
                Text("Load \(seconds(output.loadSeconds)) · Inference \(seconds(output.inferenceSeconds))")
                    .font(.subheadline).foregroundStyle(.secondary)
                if output.text.isEmpty {
                    Text("No speech detected").foregroundStyle(.secondary)
                } else {
                    Text(output.text).textSelection(.enabled)
                    Button("Copy", systemImage: "doc.on.doc") {
                        copy(output.text)
                    }.buttonStyle(.borderless)
                }
            case .failure(let error): Text(error.localizedDescription).foregroundStyle(.red)
            }
        }
    }
}
