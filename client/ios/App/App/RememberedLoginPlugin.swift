import Capacitor
import Security

@objc(RememberedLoginPlugin)
public class RememberedLoginPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "RememberedLoginPlugin"
    public let jsName = "RememberedLogin"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "forget", returnType: CAPPluginReturnPromise)
    ]

    // All Keychain operations run on Capacitor's serial bridge queue.
    private func query(_ call: CAPPluginCall) -> [String: Any]? {
        guard let scope = call.getString("scope"), scope.utf8.count == 64,
              scope.allSatisfy({ $0.isHexDigit }) else {
            call.reject("Invalid login scope")
            return nil
        }
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "net.mqvi.remembered-login.v1",
            kSecAttrAccount as String: scope
        ]
    }

    @objc func read(_ call: CAPPluginCall) {
        guard var item = query(call) else { return }
        item[kSecReturnData as String] = true
        item[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(item as CFDictionary, &result)
        if status == errSecItemNotFound {
            call.resolve([:])
            return
        }
        guard status == errSecSuccess, let data = result as? Data,
              let value = String(data: data, encoding: .utf8) else {
            call.reject("Login storage unavailable")
            return
        }
        call.resolve(["value": value])
    }

    @objc func save(_ call: CAPPluginCall) {
        guard let item = query(call) else { return }
        guard let value = call.getString("value"), (1...8192).contains(value.utf8.count) else {
            call.reject("Invalid login")
            return
        }
        let changes: [String: Any] = [
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            kSecValueData as String: Data(value.utf8)
        ]
        var status = SecItemUpdate(item as CFDictionary, changes as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(item.merging(changes) { _, new in new } as CFDictionary, nil)
        }
        guard status == errSecSuccess else {
            call.reject("Login storage unavailable")
            return
        }
        call.resolve()
    }

    @objc func forget(_ call: CAPPluginCall) {
        guard let item = query(call) else { return }
        let status = SecItemDelete(item as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            call.reject("Login storage unavailable")
            return
        }
        call.resolve()
    }
}
