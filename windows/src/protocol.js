const MAGIC = Buffer.from('ELYP');
const HEADER_SIZE = 20;

const PACKET_TYPE = {
  VIDEO_H264: 0x01,
  AUDIO_PCM: 0x02,
  METADATA: 0x03,
};

class PacketParser {
  constructor(onPacket) {
    this.buffer = Buffer.alloc(0);
    this.onPacket = onPacket;
  }

  push(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= HEADER_SIZE) {
      if (!this.buffer.subarray(0, 4).equals(MAGIC)) {
        const nextMagic = this.buffer.indexOf(MAGIC, 1);
        if (nextMagic === -1) {
          this.buffer = Buffer.alloc(0);
          return;
        }
        this.buffer = this.buffer.subarray(nextMagic);
        if (this.buffer.length < HEADER_SIZE) return;
      }

      const version = this.buffer.readUInt8(4);
      const type = this.buffer.readUInt8(5);
      const flags = this.buffer.readUInt8(6);
      const timestampUs = Number(this.buffer.readBigUInt64BE(8));
      const payloadLen = this.buffer.readUInt32BE(16);

      if (version !== 0x01 || payloadLen > 16 * 1024 * 1024) {
        this.buffer = this.buffer.subarray(4);
        continue;
      }

      const totalLen = HEADER_SIZE + payloadLen;
      if (this.buffer.length < totalLen) return;

      const payload = this.buffer.subarray(HEADER_SIZE, totalLen);
      this.buffer = this.buffer.subarray(totalLen);

      this.onPacket({
        type,
        flags,
        isKeyframe: (flags & 0x01) !== 0,
        timestampUs,
        payload,
      });
    }
  }

  reset() {
    this.buffer = Buffer.alloc(0);
  }
}

module.exports = {
  PACKET_TYPE,
  PacketParser,
};
