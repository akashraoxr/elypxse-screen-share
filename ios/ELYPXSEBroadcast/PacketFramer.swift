import Foundation

enum PacketType: UInt8 {
    case videoH264 = 0x01
    case audioPCM = 0x02
    case metadata = 0x03
}

enum PacketFramer {
    private static let magic: [UInt8] = [0x45, 0x4C, 0x59, 0x50] // "ELYP"
    private static let version: UInt8 = 0x01

    static func frame(
        type: PacketType,
        flags: UInt8 = 0,
        timestampUs: UInt64,
        payload: Data
    ) -> Data {
        var packet = Data(capacity: 20 + payload.count)
        packet.append(contentsOf: magic)
        packet.append(version)
        packet.append(type.rawValue)
        packet.append(flags)
        packet.append(0x00)

        var ts = timestampUs.bigEndian
        withUnsafeBytes(of: &ts) { packet.append(contentsOf: $0) }

        var length = UInt32(payload.count).bigEndian
        withUnsafeBytes(of: &length) { packet.append(contentsOf: $0) }

        packet.append(payload)
        return packet
    }
}
