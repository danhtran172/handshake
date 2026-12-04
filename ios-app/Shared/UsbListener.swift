import Foundation
import Network

/// The USB cable without a hotspot: usbmuxd (iTunes / Apple Devices on the PC) opens TCP connections to a port
/// on the phone, and Handshake on the PC (src/main/usbmux.js) bridges them to hs-engine. This listens on that
/// port, on loopback only (usbmuxd delivers the cable's connections there; nothing on the Wi-Fi can reach it),
/// and hands each connection over. Restarts itself when iOS tears the listener down (app in the background).
final class UsbListener {
    private let port: UInt16
    private let queue: DispatchQueue
    private var listener: NWListener?
    private var running = false

    /// Called on `queue` with a connection that has not been started yet.
    var onConnection: ((NWConnection) -> Void)?

    init(port: UInt16, queue: DispatchQueue) {
        self.port = port
        self.queue = queue
    }

    /// Call on `queue`.
    func start() {
        running = true
        guard listener == nil, let nwPort = NWEndpoint.Port(rawValue: port) else { return }
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        let params = NWParameters(tls: nil, tcp: tcp)
        params.serviceClass = .interactiveVideo
        params.allowLocalEndpointReuse = true
        params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: nwPort)
        guard let l = try? NWListener(using: params) else { return retry() }
        l.newConnectionHandler = { [weak self] connection in
            guard let self, self.running else { return connection.cancel() }
            self.onConnection?(connection)
        }
        l.stateUpdateHandler = { [weak self, weak l] state in
            guard let self, let l, l === self.listener else { return }
            switch state {
            case .failed, .cancelled:
                self.listener = nil
                self.retry()
            default:
                break
            }
        }
        l.start(queue: queue)
        listener = l
    }

    /// Call on `queue`.
    func stop() {
        running = false
        let l = listener
        listener = nil
        l?.cancel()
    }

    private func retry() {
        queue.asyncAfter(deadline: .now() + 2) { [weak self] in
            guard let self, self.running else { return }
            self.start()
        }
    }
}
