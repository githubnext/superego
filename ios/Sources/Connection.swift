import SwiftUI

/// The app's one connection: the first saved address, opened straight away; asked for on first run.
/// Other saved addresses live in the Addresses sheet (the icon's Change Address action, or a failed load's screen).
struct Connection: View {
    @EnvironmentObject private var shell: Shell
    @AppStorage("instances") private var saved = ""

    private var addresses: [URL] { saved.components(separatedBy: "\n").compactMap(origin) }

    var body: some View {
        Group {
            if let current = addresses.first {
                InstanceWindow(origin: current).id(current)
            } else {
                FirstRun { use($0) }
            }
        }
        .sheet(isPresented: $shell.addresses) {
            Addresses(addresses: addresses, use: { use($0); shell.addresses = false }, save: save)
        }
    }

    // The address in use goes first, so it's the one opened next launch.
    private func use(_ url: URL) { save([url] + addresses.filter { $0 != url }) }

    private func save(_ urls: [URL]) {
        saved = urls.map(\.absoluteString).joined(separator: "\n")
    }
}

// Store only HTTPS origins, never a pairing ticket or credentials.
func origin(_ input: String) -> URL? {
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

extension URL {
    /// A saved origin as it's typed: its host, and its port if not 443 (`formatted()` drops the port).
    var address: String { (host ?? "") + (port.map { ":\($0)" } ?? "") }
}

private struct AddressField: View {
    @Binding var address: String
    let connect: (URL) -> Void

    var body: some View {
        Section {
            TextField("Web access address", text: $address)
                .keyboardType(.URL)
                .textContentType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit(submit)
            Button("Connect", action: submit)
                .disabled(origin(address) == nil)
        } footer: {
            if !address.isEmpty && origin(address) == nil {
                Text("Enter an HTTPS address without a path or pairing code.")
            }
        }
    }

    private func submit() {
        guard let url = origin(address) else { return }
        address = ""
        connect(url)
    }
}

private struct FirstRun: View {
    let connect: (URL) -> Void
    @State private var address = ""

    var body: some View {
        NavigationStack {
            Form { AddressField(address: $address, connect: connect) }
                .navigationTitle("Superego")
        }
    }
}

private struct Addresses: View {
    let addresses: [URL]
    let use: (URL) -> Void
    let save: ([URL]) -> Void
    @State private var address = ""
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                if !addresses.isEmpty {
                    Section {
                        ForEach(addresses, id: \.self) { url in
                            Button { use(url) } label: {
                                HStack {
                                    Text(url.address).foregroundStyle(Color.primary)
                                    Spacer()
                                    if url == addresses.first {
                                        Image(systemName: "checkmark").foregroundStyle(Color.accentColor)
                                    }
                                }
                            }
                        }
                        .onDelete { offsets in
                            var remaining = addresses
                            remaining.remove(atOffsets: offsets)
                            save(remaining)
                        }
                    } footer: {
                        Text("Removing an address doesn’t revoke this iPhone’s access. Revoke it in Web access on the daemon.")
                    }
                }
                AddressField(address: $address, connect: use)
            }
            .navigationTitle("Addresses")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
    }
}
