import AVFoundation
import UIKit

/// Keep the app's usual speaker default except when requesting the receiver or an external input.
/// Activation remains with CallKit and LiveKit.
enum VoiceAudioConfiguration {
    static func configure(_ session: AVAudioSession, speakerDefault: Bool = true) throws {
        var options: AVAudioSession.CategoryOptions = [.allowBluetoothHFP, .allowBluetoothA2DP]
        if speakerDefault { options.insert(.defaultToSpeaker) }
        if session.category != .playAndRecord || session.mode != .voiceChat || session.categoryOptions != options {
            try session.setCategory(.playAndRecord, mode: .voiceChat, options: options)
        }
    }
}

@MainActor
final class AudioRouteSession: CallRouteSession {
    private let session = AVAudioSession.sharedInstance()
    private var observers: [NSObjectProtocol] = []
    private var ownsProximity = false

    func monitorProximity(_ enabled: Bool) {
        let device = UIDevice.current
        if enabled {
            guard device.userInterfaceIdiom == .phone, !device.isProximityMonitoringEnabled else { return }
            device.isProximityMonitoringEnabled = true
            // On devices without a sensor the property stays false.
            ownsProximity = device.isProximityMonitoringEnabled
        } else if ownsProximity {
            device.isProximityMonitoringEnabled = false
            ownsProximity = false
        }
    }

    private func external(_ port: AVAudioSessionPortDescription) -> CallDevice? {
        guard !port.uid.isEmpty else { return nil }
        switch port.portType {
        case .bluetoothHFP, .bluetoothLE: return CallDevice(.bluetooth, uid: port.uid)
        case .headsetMic, .usbAudio: return CallDevice(.wired, uid: port.uid)
        default: return nil
        }
    }

    private func current(_ route: AVAudioSessionRouteDescription) -> CallDevice? {
        guard let output = route.outputs.first else { return nil }
        switch output.portType {
        case .builtInReceiver: return .earpiece
        case .builtInSpeaker: return .speaker
        case .bluetoothHFP, .bluetoothLE:
            return route.inputs.compactMap(external).first { $0.kind == .bluetooth } ?? .other
        case .headphones, .usbAudio:
            return route.inputs.compactMap(external).first { $0.kind == .wired } ?? .other
        default: return .other
        }
    }

    func read() -> CallRouteReading {
        let inputs = session.availableInputs ?? []
        var ports = inputs.compactMap { input -> CallRouteReading.Port? in
            guard let device = external(input) else { return nil }
            return .init(device: device, name: input.portName)
        }
        let names = Dictionary(grouping: ports, by: \.name)
        for index in ports.indices {
            guard let name = ports[index].name, let duplicates = names[name], duplicates.count > 1,
                  let position = duplicates.firstIndex(where: { $0.device == ports[index].device }) else { continue }
            ports[index].name = "\(name) (\(position + 1))"
        }
        if UIDevice.current.userInterfaceIdiom == .phone && inputs.contains(where: { $0.portType == .builtInMic }) {
            ports.append(.init(device: .earpiece))
        }
        ports.append(.init(device: .speaker))
        let output = current(session.currentRoute)
        let actual = output.map { device in ports.contains { $0.device == device } ? device : .other }
        return CallRouteReading(ports: ports, current: actual)
    }

    func apply(_ device: CallDevice) throws {
        let speaker = device == .speaker
        if !speaker { try session.overrideOutputAudioPort(.none) }
        try VoiceAudioConfiguration.configure(session, speakerDefault: speaker || device == .automatic)
        let input: AVAudioSessionPortDescription?
        switch device.kind {
        case .automatic, .speaker: input = nil
        case .earpiece:
            guard UIDevice.current.userInterfaceIdiom == .phone,
                  let mic = session.availableInputs?.first(where: { $0.portType == .builtInMic }) else {
                throw Failure.unavailable
            }
            input = mic
        case .wired, .bluetooth:
            guard let port = session.availableInputs?.first(where: { external($0) == device }) else {
                throw Failure.unavailable
            }
            input = port
        case .other: throw Failure.unavailable
        }
        if session.preferredInput?.uid != input?.uid { try session.setPreferredInput(input) }
        if speaker { try session.overrideOutputAudioPort(.speaker) }
    }

    private enum Failure: Error { case unavailable }

    func observe(_ change: @escaping @MainActor (CallAudioRoute.Event) -> Void) {
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification,
                                             object: session, queue: nil) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
            let previous = note.userInfo?[AVAudioSessionRouteChangePreviousRouteKey] as? AVAudioSessionRouteDescription
            // Notifications can arrive on the audio thread, including during our own writes.
            DispatchQueue.main.async {
                guard let self else { return }
                switch raw.flatMap(AVAudioSession.RouteChangeReason.init(rawValue:)) {
                case .newDeviceAvailable, .oldDeviceUnavailable:
                    change(.hardware)
                case .override, .routeConfigurationChange:
                    change(.possibleSelection(previous: previous.flatMap(self.current)))
                default: change(.sessionChanged)
                }
            }
        })
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification,
                                             object: session, queue: nil) { note in
            guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
            DispatchQueue.main.async { change(type == .began ? .interrupted : .resumed) }
        })
    }

    func stop() {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers.removeAll()
    }
}
