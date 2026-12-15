import AuthenticationServices
import Capacitor
import UIKit
import WebKit

// System Password AutoFill is separate from the installation's "Remember me" item.
@objc(PasswordManagerPlugin)
public final class PasswordManagerPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PasswordManagerPlugin"
    public let jsName = "PasswordManager"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "choose", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "offerSave", returnType: CAPPluginReturnPromise)
    ]

    // Must match the webcredentials entitlement, independent of the selected server.
    private static let associatedHost = "mqvi.net"

    @MainActor private var picker: PasswordPicker?
    @MainActor private var saving = false

    @MainActor private func window(for call: CAPPluginCall) -> UIWindow? {
        guard call.getString("server") == "https://\(Self.associatedHost)/",
              webView?.url?.scheme == "capacitor", webView?.url?.host == "localhost",
              let window = webView?.window, picker == nil, !saving else {
            call.reject("Password manager unavailable")
            return nil
        }
        return window
    }

    @objc func choose(_ call: CAPPluginCall) {
        Task { @MainActor [self] in
            guard let window = self.window(for: call) else { return }
            guard call.getBool("automatic") == false else {
                call.resolve(["status": "cancelled"])
                return
            }
            let picker = PasswordPicker(window: window) { [weak self] result in
                self?.picker = nil
                if let result { call.resolve(result) }
                else { call.reject("Password manager unavailable") }
            }
            self.picker = picker
            picker.start()
        }
    }

    @objc func offerSave(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let window = self.window(for: call) else { return }
            guard #available(iOS 26.2, *) else {
                // Older devices rely on the system's form AutoFill heuristics.
                call.resolve(["status": "system"])
                return
            }
            guard let username = call.getString("username"), !username.isEmpty,
                  let password = call.getString("password"), !password.isEmpty else {
                call.reject("Invalid credential")
                return
            }
            self.saving = true
            defer { self.saving = false }
            do {
                try await ASCredentialDataManager().save(
                    password: ASPasswordCredential(user: username, password: password),
                    for: ASAutoFillURLScope(host: Self.associatedHost), anchor: window
                )
                call.resolve(["status": "saved"])
            } catch let error as ASAuthorizationError where error.code == .canceled {
                call.resolve(["status": "cancelled"])
            } catch {
                call.reject("Password manager unavailable")
            }
        }
    }
}

@MainActor
private final class PasswordPicker: NSObject, ASAuthorizationControllerDelegate,
    ASAuthorizationControllerPresentationContextProviding {
    private let window: UIWindow
    private let controller = ASAuthorizationController(
        authorizationRequests: [ASAuthorizationPasswordProvider().createRequest()]
    )
    private let complete: (JSObject?) -> Void

    init(window: UIWindow, complete: @escaping (JSObject?) -> Void) {
        self.window = window
        self.complete = complete
    }

    func start() {
        controller.delegate = self
        controller.presentationContextProvider = self
        controller.performRequests()
    }

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor { window }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let credential = authorization.credential as? ASPasswordCredential else {
            complete(nil)
            return
        }
        complete(["status": "selected", "username": credential.user, "password": credential.password])
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        switch (error as? ASAuthorizationError)?.code {
        case .canceled: complete(["status": "cancelled"])
        case .notHandled: complete(["status": "empty"])
        default: complete(nil)
        }
    }
}
