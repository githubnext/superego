import SwiftUI

@main
struct SuperegoApp: App {
    var body: some Scene {
        WindowGroup { InstancePicker() }
    }
}

private struct InstancePicker: View {
    @AppStorage("instances") private var saved = ""
    @State private var address = ""
    @State private var path: [URL] = []

    private var instances: [URL] {
        saved.components(separatedBy: "\n").compactMap(origin)
    }

    // Store only HTTPS origins, never a pairing ticket or credentials.
    private func origin(_ input: String) -> URL? {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let full = text.contains("://") ? text : "https://" + text
        guard var parts = URLComponents(string: full, encodingInvalidCharacters: false),
              parts.scheme?.lowercased() == "https", let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.path.isEmpty || parts.path == "/", (1...65535).contains(parts.port ?? 443)
        else { return nil }
        parts.scheme = "https"
        parts.host = host.lowercased()
        if parts.port == 443 { parts.port = nil }
        parts.path = "/"
        return parts.url
    }

    private func save(_ urls: [URL]) {
        saved = urls.map(\.absoluteString).joined(separator: "\n")
    }

    var body: some View {
        NavigationStack(path: $path) {
            Form {
                if !instances.isEmpty {
                    Section {
                        ForEach(instances, id: \.self) { url in
                            NavigationLink(value: url) { Text(url.formatted()) }
                        }
                        .onDelete { offsets in
                            var remaining = instances
                            remaining.remove(atOffsets: offsets)
                            save(remaining)
                        }
                    }
                }
                Section {
                    TextField("Web access address", text: $address)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Button("Connect") {
                        guard let url = origin(address) else { return }
                        save([url] + instances.filter { $0 != url })
                        address = ""
                        path.append(url)
                    }
                    .disabled(origin(address) == nil)
                } footer: {
                    if !address.isEmpty && origin(address) == nil {
                        Text("Enter an HTTPS address without a path or pairing code.")
                    }
                }
            }
            .navigationTitle("Instances")
            .navigationDestination(for: URL.self) { url in
                InstanceWindow(origin: url)
                    .navigationTitle(url.formatted())
                    .navigationBarTitleDisplayMode(.inline)
            }
        }
    }
}
