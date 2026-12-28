import Foundation
import UIKit

/// Keep all three capabilities off cookies, caches and redirected requests.
private final class NoCallRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum CallTransport {
    private static let bindingKey = "mqvi.voip.registration"
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForResource = 15
        return URLSession(configuration: config, delegate: NoCallRedirect(), delegateQueue: nil)
    }()

    // Registration metadata only. The action key itself never goes into preferences.
    @MainActor static var binding: RingBinding? {
        get {
            guard let value = UserDefaults.standard.dictionary(forKey: bindingKey),
                  let server = value["server"] as? String, let registration = value["registration"] as? String
            else { return nil }
            return RingBinding(server: server, registration: registration, accountScope: value["accountScope"] as? String)
        }
        set {
            UserDefaults.standard.set(newValue.map { binding in
                var entry = ["server": binding.server, "registration": binding.registration]
                entry["accountScope"] = binding.accountScope
                return entry
            }, forKey: bindingKey)
        }
    }

    // Sent only by a speaking channel participant. Reuse the cookie-free,
    // no-redirect transport, without any login or DM credential.
    static func reportSpeech(server: String, user: String, key: String) async {
        guard RingBinding.validServer(server), key.count == 64,
              let url = URL(string: "\(server)/api/voice/activity") else { return }
        var request = URLRequest(url: url, timeoutInterval: 4)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: [
            "user_id": user, "key": key, "mic_active": true,
        ])
        _ = try? await session.data(for: request)
    }

    private struct Answer: Decodable {
        let group_call_id, rejoin_key: String?
        let url, token, instance_id, end_key, keep_alive_ms: String
        let e2ee_enabled: Bool
    }
    private struct Response: Decodable { let data: Answer }

    enum RoomCheck: Error { case changed, ended }

    private static func post(_ server: String, _ id: String, _ operation: String, _ key: String, room: String? = nil) async throws -> Data {
        guard RingBinding.validServer(server), UUID(uuidString: id)?.uuidString.lowercased() == id,
              let url = URL(string: "\(server)/api/calls/\(id)/\(operation)") else { throw URLError(.badURL) }
        var request = URLRequest(url: url, timeoutInterval: operation == "notification/answer" ? 12 : 4)
        request.httpMethod = "POST"
        if let room { request.setValue(room, forHTTPHeaderField: "X-Mqvi-Room") }
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["key": key])
        let (data, response) = try await session.data(for: request)
        if let http = response as? HTTPURLResponse, !operation.hasPrefix("notification/") {
            if http.statusCode == 409 && room != nil { throw RoomCheck.changed }
            if http.statusCode == 403 { throw RoomCheck.ended }
        }
        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            throw URLError(.badServerResponse)
        }
        return data
    }

    @MainActor static func answer(_ ring: RingAction) async throws -> (DirectOwner, String, String) {
        guard binding == ring.binding else { throw CancellationError() }
        let server = ring.binding.server
        let data = try await post(server, ring.notificationId, "notification/answer", ring.key)
        let grant = try JSONDecoder().decode(Response.self, from: data).data
        guard binding == ring.binding, ring.groupId == nil || (grant.group_call_id == ring.callId && grant.rejoin_key?.isEmpty == false),
              !grant.e2ee_enabled, !grant.token.isEmpty,
              URLComponents(string: grant.url)?.scheme?.lowercased() == "wss",
              let interval = Int(grant.keep_alive_ms), (1...3_600_000).contains(interval),
              !grant.end_key.isEmpty,
              let owner = DirectOwner(id: ring.callId, server: server, instance: grant.instance_id,
                                      caller: false, endKey: grant.end_key, interval: interval, awaitingPage: true,
                                      groupId: ring.groupId, rejoinKey: grant.rejoin_key)
        else {
            hangup(id: ring.callId, key: grant.end_key, server: server)
            throw URLError(.badServerResponse)
        }
        return (owner, grant.url, grant.token)
    }

    @MainActor static func decline(_ ring: RingAction) {
        guard binding == ring.binding else { return }
        var task = UIBackgroundTaskIdentifier.invalid
        let finish: @MainActor @Sendable () -> Void = {
            guard task != .invalid else { return }
            UIApplication.shared.endBackgroundTask(task)
            task = .invalid
        }
        task = UIApplication.shared.beginBackgroundTask(withName: "call-decline", expirationHandler: finish)
        Task {
            defer { finish() }
            // The page also declines if awake. The call expires if neither path can reach the server.
            _ = try? await post(ring.binding.server, ring.notificationId, "notification/decline", ring.key)
        }
    }

    static func rejoin(_ owner: DirectOwner) async throws -> (String, String) {
        struct Media: Decodable {
            let url, token: String
            let e2ee_enabled: Bool
        }
        struct Reply: Decodable { let data: Media }
        guard let key = owner.rejoinKey else { throw CancellationError() }
        let data = try await post(owner.server, owner.id, owner.groupId != nil ? "group-rejoin" : "rejoin", key)
        let media = try JSONDecoder().decode(Reply.self, from: data).data
        guard !media.e2ee_enabled, !media.token.isEmpty,
              URLComponents(string: media.url)?.scheme?.lowercased() == "wss" else { throw URLError(.badServerResponse) }
        return (media.url, media.token)
    }

    @MainActor static func keepAlive(_ owner: DirectOwner) async {
        guard let key = owner.endKey, let ms = owner.interval, (1...3_600_000).contains(ms) else { return }
        while !Task.isCancelled {
            do { try await Task.sleep(nanoseconds: UInt64(ms) * 1_000_000) } catch { return }
            if let mediaKey = owner.rejoinKey, let room = NativeVoicePlugin.shared.groupRoom(owner) {
                do {
                    _ = try await post(owner.server, owner.id, "group-rejoin", mediaKey, room: room)
                } catch let check as RoomCheck {
                    if Task.isCancelled { return }
                    // Its own task: ending the call cancels this one, and the room must still be closed.
                    await Task { await NativeVoicePlugin.shared.groupRoomChanged(owner, roomName: room, check: check) }.value
                } catch { /* The next pulse can still renew the grace window. */ }
                continue
            }
            do {
                _ = try await post(owner.server, owner.id, "alive", key)
            } catch RoomCheck.ended {
                if Task.isCancelled { return }
                await Task { await NativeVoicePlugin.shared.callMovedAway(owner) }.value
            } catch { /* One missed pulse is recoverable within the server's grace window. */ }
        }
    }

    static func hangup(id: String, key: String, server: String) {
        guard !key.isEmpty, UUID(uuidString: id)?.uuidString.lowercased() == id,
              RingBinding.validServer(server) else { return }
        let pending = PendingCallHangup(callId: id, key: key, serverUrl: server, since: Date())
        // Teardown can remove our background audio entitlement. Keep time for secure storage
        // before deliver() acquires its own background task for the HTTP request.
        var storageTask = UIBackgroundTaskIdentifier.invalid
        let finishStorage = {
            guard storageTask != .invalid else { return }
            UIApplication.shared.endBackgroundTask(storageTask)
            storageTask = .invalid
        }
        storageTask = UIApplication.shared.beginBackgroundTask(withName: "p2p-hangup-storage", expirationHandler: finishStorage)
        Self.hangupStorageQueue.async {
            Self.pendingHangups.remember(pending)
            Self.deliver(pending, attempt: 0)
            DispatchQueue.main.async(execute: finishStorage)
        }
    }

    /// A hang-up the server has not acknowledged yet. Kept on disk: the request often goes out
    /// exactly when there is no network (the connection died), and nothing else frees the call
    /// until the page wakes — which may be hours.
    private static let hangupStorageQueue = DispatchQueue(label: "net.mqvi.hangup-storage")
    private static let pendingHangups = PendingCallHangups()
    private static let hangupRetryDelays: [TimeInterval] = [2, 5]

    /// Retries the call's own hang-up a few times, then leaves it on disk for the next launch.
    private static func deliver(_ hangup: PendingCallHangup, attempt: Int) {
        guard Date().timeIntervalSince(hangup.since) < PendingCallHangup.ttl else {
            hangupStorageQueue.async { pendingHangups.forget(hangup) }
            return
        }
        guard RingBinding.validServer(hangup.serverUrl), UUID(uuidString: hangup.callId) != nil,
              let url = URL(string: "\(hangup.serverUrl)/api/calls/\(hangup.callId)/hangup"),
              let body = try? JSONSerialization.data(withJSONObject: ["key": hangup.key]) // a [String: String] always encodes
        else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body

        DispatchQueue.main.async {
            // Hanging up lets the app be suspended; ask for the moment the request needs.
            var task = UIBackgroundTaskIdentifier.invalid
            let finish = {
                guard task != .invalid else { return }
                UIApplication.shared.endBackgroundTask(task)
                task = .invalid
            }
            task = UIApplication.shared.beginBackgroundTask(withName: "p2p-hangup", expirationHandler: finish)
            session.dataTask(with: request) { _, response, error in
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                // The server answers a call it no longer has the same way, so 2xx means done.
                if (200...299).contains(status) {
                    hangupStorageQueue.async { pendingHangups.forget(hangup) }
                    DispatchQueue.main.async(execute: finish)
                    return
                }
                print("[p2p-native] hang-up not accepted (status \(status)): \(error?.localizedDescription ?? "-")")
                guard attempt < hangupRetryDelays.count else {
                    // Left on disk; retried when the app is opened again.
                    DispatchQueue.main.async(execute: finish)
                    return
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + hangupRetryDelays[attempt]) {
                    finish()
                    deliver(hangup, attempt: attempt + 1)
                }
            }.resume()
        }
    }

    /// Hang-ups no network would take when they happened; the app is up now, so try again.
    static func deliverPendingHangups() {
        hangupStorageQueue.async {
            for hangup in pendingHangups.snapshot() {
                deliver(hangup, attempt: hangupRetryDelays.count) // no backoff loop: the app is awake
            }
        }
    }
}
