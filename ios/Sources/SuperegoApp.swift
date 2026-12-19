import Combine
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
            type: Shell.addressesShortcut, localizedTitle: "Change Address", localizedSubtitle: nil,
            icon: UIApplicationShortcutIcon(systemImageName: "server.rack"), userInfo: nil)]
        // iOS restores a scene session with the delegate it was created with, without asking for a configuration
        // below. Sessions from build 1, a SwiftUI App, name SwiftUI's own: with no SwiftUI App it shows nothing,
        // then asserts saving the scene's state as it leaves the foreground. Take such a scene over.
        NotificationCenter.default.addObserver(forName: UIScene.willConnectNotification, object: nil, queue: .main) { note in
            guard let scene = note.object as? UIWindowScene, !(scene.delegate is SceneDelegate) else { return }
            NSLog("Superego: taking over a scene restored with %@", String(describing: scene.delegate.map { type(of: $0) }))
            let delegate = SceneDelegate()
            scene.delegate = delegate
            delegate.connect(scene)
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

/// What the native shell shows over the page: the addresses sheet, and whether the page's ground is dark.
final class Shell: ObservableObject {
    static let addressesShortcut = "addresses"
    @Published var addresses = false
    @Published var dark: Bool?
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let shell = Shell()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        connect(scene)
        if options.shortcutItem?.type == Shell.addressesShortcut { shell.addresses = true }
    }

    func connect(_ scene: UIWindowScene) {
        guard window == nil else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = RootController(shell: shell)
        window.makeKeyAndVisible()
        self.window = window
    }

    func windowScene(_ scene: UIWindowScene, performActionFor item: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        let handled = item.type == Shell.addressesShortcut
        if handled { shell.addresses = true }
        completionHandler(handled)
    }
}

private final class RootController: UIHostingController<AnyView> {
    private var watching: AnyCancellable?
    private var dark: Bool? { didSet { setNeedsStatusBarAppearanceUpdate() } }

    init(shell: Shell) {
        super.init(rootView: AnyView(Connection().environmentObject(shell)))
        watching = shell.$dark.removeDuplicates().sink { [weak self] in self?.dark = $0 }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    // Light text on a dark page, dark on a light one; the system's until the page has a ground.
    override var preferredStatusBarStyle: UIStatusBarStyle {
        switch dark {
        case true?: .lightContent
        case false?: .darkContent
        case nil: .default
        }
    }
}
