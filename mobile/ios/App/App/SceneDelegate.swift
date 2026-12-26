import UIKit
import UserNotifications

// A tapped alert can launch the scene before the Capacitor bridge is ready.
// SwiftUI continues to own ordinary URL handling.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    static var launchAlert: [String: String]?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let response = connectionOptions.notificationResponse,
              response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
        let info = response.notification.request.content.userInfo
        var alert = [String: String]()
        for key in ["account", "path", "inboxId"] {
            alert[key] = info[key] as? String
        }
        Self.launchAlert = alert
    }
}
