import Capacitor
import Foundation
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

    private let service = "net.mqvi.remembered-login.v1"

    // This marker lives in the app container, without backup. Keychain entries
    // may outlive that container. Never treat a locked or unreadable file as absence.
    private func prepareInstallation() throws {
        let folder = try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        )
        var marker = folder.appendingPathComponent("remembered-login-install")
        do {
            let data = try Data(contentsOf: marker)
            guard data == Data([1]) else { throw CocoaError(.fileReadCorruptFile) }
            return
        } catch CocoaError.fileReadNoSuchFile {
            // No credential may be read or saved until both steps have succeeded.
            let oldItems: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: service
            ]
            let status = SecItemDelete(oldItems as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else {
                throw CocoaError(.fileWriteUnknown)
            }
            try Data([1]).write(to: marker, options: [.atomic, .completeFileProtection])
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try marker.setResourceValues(values)
        }
    }

    // All Keychain operations run on Capacitor's serial bridge queue.
    private func query(_ call: CAPPluginCall) -> [String: Any]? {
        guard let scope = call.getString("scope"), scope.utf8.count == 64,
              scope.allSatisfy({ $0.isHexDigit }) else {
            call.reject("Invalid login scope")
            return nil
        }
        do {
            try prepareInstallation()
        } catch {
            call.reject("Login storage unavailable")
            return nil
        }
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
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
