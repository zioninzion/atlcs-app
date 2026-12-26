import SwiftUI
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        ACSBridgeController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

import UserNotifications

final class ACSBridgeController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(ACSDevice())
    }
}

@objc(ACSDevice)
final class ACSDevice: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ACSDevice"
    let jsName = "ACSDevice"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "configuration", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "launchAlert", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "badge", returnType: CAPPluginReturnPromise)
    ]
    @objc func configuration(_ call: CAPPluginCall) {
        #if DEBUG
        call.resolve(["platform": "apns-dev"])
        #else
        call.resolve(["platform": "apns"])
        #endif
    }
    @objc func launchAlert(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            call.resolve(SceneDelegate.launchAlert ?? [:])
            SceneDelegate.launchAlert = nil
        }
    }
    @objc func badge(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().setBadgeCount(max(0, call.getInt("count") ?? 0)) { error in
            if let error { call.reject(error.localizedDescription) } else { call.resolve() }
        }
    }
}
