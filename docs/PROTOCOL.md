# ELYPXSE Binary Stream Protocol (v1)

All multi-byte integers are **Big-Endian** (network byte order).
Stream runs over a single TCP connection forwarded by `usbmuxd` to iOS `127.0.0.1:28200`.

## Packet Format

| Offset | Size | Field | Description |
|--------|------|-------|-------------|
| 0 | 4 | Magic | `0x45 0x4C 0x59 0x50` (`"ELYP"`) |
| 4 | 1 | Version | `0x01` |
| 5 | 1 | Type | `0x01` = Video H.264 Annex-B<br>`0x02` = Audio PCM (Float32/Int16)<br>`0x03` = Metadata JSON |
| 6 | 1 | Flags | Bit 0 (`0x01`): Keyframe (IDR + SPS/PPS) |
| 7 | 1 | Reserved | `0x00` |
| 8 | 8 | TimestampUs | Presentation timestamp in microseconds (`uint64`) |
| 16 | 4 | PayloadLen | Byte length of payload (`uint32`) |
| 20 | N | Payload | Raw packet payload |

### Type `0x01`: Video (H.264 Annex-B)
- Elementary H.264 Annex-B stream (`00 00 00 01` start codes).
- Keyframes (`Flags & 0x01`) prepend SPS and PPS NAL units before the IDR slice.

### Type `0x02`: Audio (PCM)
- 48,000 Hz, 2 channels (stereo interleaved), 16-bit signed little-endian PCM (`int16`).

### Type `0x03`: Metadata (UTF-8 JSON)
- Example: `{"width":1179,"height":2556,"fps":60,"orientation":0}`
