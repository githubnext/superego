import SwiftUI
import UIKit

// A UIKit shell around SwiftUI, so the root controller can set the status bar's style from the page's own ground:
// the page may force light or dark apart from the system, and SwiftUI's colour scheme would also reach the web view.
@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Long-press the app icon: the way to the saved addresses, out of the page's way.
        application.shortcutItems = [UIApplicationShortcutItem(
            type: Shell.Sheet.addresses.rawValue, localizedTitle: "Change Address", localizedSubtitle: nil,
            icon: UIApplicationShortcutIcon(systemImageName: "server.rack"), userInfo: nil),
            UIApplicationShortcutItem(type: Shell.Sheet.lab.rawValue, localizedTitle: "Dictation Lab", localizedSubtitle: nil,
                icon: UIApplicationShortcutIcon(systemImageName: "waveform"), userInfo: nil)]
        // iOS restores a scene session with the delegate it was created with, without asking for a configuration
        // below. Sessions from build 1, a SwiftUI App, name SwiftUI's own: with no SwiftUI App it shows nothing,
        // then asserts saving the scene's state as it leaves the foreground. Take such a scene over.
        NotificationCenter.default.addObserver(forName: UIScene.willConnectNotification, object: nil, queue: .main) { note in
            guard let scene = note.object as? UIWindowScene, !(scene.delegate is SceneDelegate) else { return }
            NSLog("Superego: taking over a scene restored with %@", String(describing: scene.delegate.map { type(of: $0) }))
            let delegate = SceneDelegate()
            scene.delegate = delegate
            delegate.show(in: scene)
        }
        return true
    }

    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }
}

/// A scene's native state around the page: the Addresses sheet, and the page's ground for the status bar.
final class Shell: ObservableObject {
    enum Sheet: String, Identifiable {
        case addresses, lab
        var id: Self { self }
    }
    @Published var sheet: Sheet?
    /// Whether the page's ground is dark; nil until it has one, or with no page. Only the status bar reads it.
    var dark: Bool? { didSet { if dark != oldValue { darkChanged?() } } }
    var darkChanged: (() -> Void)?
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let shell = Shell()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        show(in: scene)
        if let item = options.shortcutItem { _ = perform(item) }
    }

    // Also called by the app delegate for a scene it takes over, before or after this delegate's willConnectTo.
    func show(in scene: UIWindowScene) {
        guard window == nil else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = RootController(shell: shell)
        window.makeKeyAndVisible()
        self.window = window
    }

    func windowScene(_ scene: UIWindowScene, performActionFor item: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        completionHandler(perform(item))
    }

    private func perform(_ item: UIApplicationShortcutItem) -> Bool {
        guard let sheet = Shell.Sheet(rawValue: item.type) else { return false }
        shell.sheet = sheet
        return true
    }
}

private final class RootController: UIHostingController<Connection> {
    private let shell: Shell

    init(shell: Shell) {
        self.shell = shell
        super.init(rootView: Connection(shell: shell))
        shell.darkChanged = { [weak self] in self?.setNeedsStatusBarAppearanceUpdate() }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    // Light text on a dark page, dark on a light one; the system's until the page has a ground.
    override var preferredStatusBarStyle: UIStatusBarStyle {
        switch shell.dark {
        case true?: .lightContent
        case false?: .darkContent
        case nil: .default
        }
    }
}
