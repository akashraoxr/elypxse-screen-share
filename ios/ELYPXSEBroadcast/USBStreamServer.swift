import Foundation
import Network

/// Lightweight localhost TCP server that usbmuxd connects to over USB.
final class USBStreamServer {
    private let port: NWEndpoint.Port
    private let queue = DispatchQueue(label: "com.elypxse.usbserver", qos: .userInteractive)
    private var listener: NWListener?
    private var connection: NWConnection?
    private var pendingSends = 0
    private let maxPendingSends = 6

    var onClientConnected: (() -> Void)?

    init(port: UInt16 = 28200) {
        self.port = NWEndpoint.Port(rawValue: port) ?? 28200
    }

    func start() {
        queue.async { [weak self] in
            self?.startListener()
        }
    }

    func stop() {
        queue.async { [weak self] in
            self?.connection?.cancel()
            self?.connection = nil
            self?.listener?.cancel()
            self?.listener = nil
            self?.pendingSends = 0
        }
    }

    func send(packet: Data, isKeyframe: Bool = false) {
        queue.async { [weak self] in
            guard let self, let conn = self.connection, conn.state == .ready else {
                return
            }

            // Drop non-keyframe packets if TCP backpressure builds up to stay under ReplayKit's 50MB limit.
            if !isKeyframe && self.pendingSends >= self.maxPendingSends {
                return
            }

            self.pendingSends += 1
            conn.send(content: packet, completion: .contentProcessed { [weak self] error in
                self?.queue.async {
                    guard let self else { return }
                    self.pendingSends = max(0, self.pendingSends - 1)
                    if error != nil {
                        conn.cancel()
                        if self.connection === conn {
                            self.connection = nil
                        }
                    }
                }
            })
        }
    }

    private func startListener() {
        do {
            let params = NWParameters.tcp
            params.allowLocalEndpointReuse = true
            params.requiredInterfaceType = .loopback
            let tcpOptions = NWProtocolTCP.Options()
            tcpOptions.noDelay = true
            params.defaultProtocolStack.transportProtocol = tcpOptions

            let listener = try NWListener(using: params, on: port)
            listener.newConnectionHandler = { [weak self] newConn in
                self?.acceptConnection(newConn)
            }
            listener.stateUpdateHandler = { state in
                if case .failed = state {
                    listener.cancel()
                }
            }
            listener.start(queue: queue)
            self.listener = listener
        } catch {
            // Listener creation failed; nothing else to do in extension
        }
    }

    private func acceptConnection(_ newConn: NWConnection) {
        connection?.cancel()
        pendingSends = 0
        connection = newConn

        newConn.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready:
                self.onClientConnected?()
            case .failed, .cancelled:
                if self.connection === newConn {
                    self.connection = nil
                    self.pendingSends = 0
                }
            default:
                break
            }
        }
        newConn.start(queue: queue)
    }
}
