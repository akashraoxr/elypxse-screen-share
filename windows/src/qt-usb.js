const EventEmitter = require('events');
const { usb } = require('usb');

const APPLE_VID = 0x05ac;
const QT_INTERFACE_CLASS = 0xff;
const QT_INTERFACE_SUBCLASS = 0x2a;
const START_CODE = Buffer.from([0x00, 0x00, 0x00, 0x01]);

function findAppleIosDevice() {
  const devices = usb.getDeviceList();
  return devices.find((d) => {
    const desc = d.deviceDescriptor;
    return desc.idVendor === APPLE_VID && (desc.idProduct & 0xff00) === 0x1200;
  }) || null;
}

function findQtConfig(device) {
  const configs = device.allConfigDescriptors || [];
  for (const cfg of configs) {
    for (const ifaceAlts of cfg.interfaces || []) {
      for (const iface of ifaceAlts) {
        if (
          iface.bInterfaceClass === QT_INTERFACE_CLASS &&
          iface.bInterfaceSubClass === QT_INTERFACE_SUBCLASS
        ) {
          return {
            configValue: cfg.bConfigurationValue,
            interfaceNumber: iface.bInterfaceNumber,
          };
        }
      }
    }
  }
  return null;
}

function controlTransferAsync(device, bmRequestType, bRequest, wValue, wIndex, dataOrLen) {
  return new Promise((resolve, reject) => {
    device.controlTransfer(bmRequestType, bRequest, wValue, wIndex, dataOrLen, (err, data) => {
      if (err) reject(err);
      else resolve(data);
    });
  });
}

function setConfigurationAsync(device, configValue) {
  return new Promise((resolve, reject) => {
    device.setConfiguration(configValue, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

/**
 * Implements Apple's QuickTime USB (CoreMediaIO) bulk stream protocol
 * for app-free iOS screen mirroring without the ReplayKit indicator.
 */
class QuickTimeUsbSession extends EventEmitter {
  constructor() {
    super();
    this.device = null;
    this.iface = null;
    this.inEndpoint = null;
    this.outEndpoint = null;
    this.running = false;
    this.rxBuffer = Buffer.alloc(0);
    this.clockId = 1n;
  }

  async start() {
    if (this.running) return;
    const device = findAppleIosDevice();
    if (!device) {
      throw Object.assign(new Error('No iPhone detected on USB'), { code: 'NO_DEVICE' });
    }

    const vid = device.deviceDescriptor.idVendor;
    const pid = device.deviceDescriptor.idProduct;

    try {
      device.open();
    } catch (err) {
      const msg = String(err.message || err);
      if (
        msg.includes('LIBUSB_ERROR_NOT_SUPPORTED') ||
        msg.includes('LIBUSB_ERROR_ACCESS') ||
        msg.includes('LIBUSB_ERROR_IO')
      ) {
        throw Object.assign(
          new Error('WinUSB must be bound to "Apple Mobile Device USB Composite Device" (not MI_01).'),
          {
            code: 'NEEDS_WINUSB',
            vid,
            pid,
          }
        );
      }
      throw err;
    }

    this.device = device;

    try {
      // Activate QuickTime USB configuration on the iPhone
      await controlTransferAsync(device, 0x40, 0x52, 0x00, 0x02, Buffer.alloc(0));

      const qtInfo = findQtConfig(device);
      if (!qtInfo) {
        throw new Error('QuickTime USB interface (0xFF/0x2A) not found on device');
      }

      if (!device.configDescriptor || device.configDescriptor.bConfigurationValue !== qtInfo.configValue) {
        await setConfigurationAsync(device, qtInfo.configValue);
      }

      const iface = device.interface(qtInfo.interfaceNumber);
      iface.claim();
      this.iface = iface;

      this.inEndpoint = iface.endpoints.find((ep) => ep.direction === 'in' && ep.transferType === usb.LIBUSB_TRANSFER_TYPE_BULK);
      this.outEndpoint = iface.endpoints.find((ep) => ep.direction === 'out' && ep.transferType === usb.LIBUSB_TRANSFER_TYPE_BULK);

      if (!this.inEndpoint || !this.outEndpoint) {
        throw new Error('QuickTime USB bulk endpoints not found');
      }

      this.running = true;
      this.inEndpoint.on('data', (chunk) => this.handleRxChunk(chunk));
      this.inEndpoint.on('error', (err) => this.handleError(err));
      this.inEndpoint.startPoll(4, 65536);

      this.emit('connected', { vid, pid });
    } catch (err) {
      this.stop();
      throw err;
    }
  }

  stop() {
    this.running = false;
    this.rxBuffer = Buffer.alloc(0);

    if (this.inEndpoint) {
      try {
        this.inEndpoint.stopPoll(() => {});
      } catch {
        // Ignore stopPoll errors
      }
      this.inEndpoint = null;
    }

    if (this.iface) {
      try {
        this.iface.release(true, () => {});
      } catch {
        // Ignore release errors
      }
      this.iface = null;
    }

    if (this.device) {
      try {
        this.device.close();
      } catch {
        // Ignore close errors
      }
      this.device = null;
    }
  }

  sendPacket(buf) {
    if (!this.running || !this.outEndpoint) return;
    this.outEndpoint.transfer(buf, (err) => {
      if (err && this.running) {
        this.handleError(err);
      }
    });
  }

  handleError(err) {
    if (!this.running) return;
    this.stop();
    this.emit('disconnected', err);
  }

  handleRxChunk(chunk) {
    this.rxBuffer = this.rxBuffer.length === 0 ? chunk : Buffer.concat([this.rxBuffer, chunk]);

    while (this.rxBuffer.length >= 8) {
      const len = this.rxBuffer.readUInt32LE(0);
      if (len < 8 || len > 16 * 1024 * 1024) {
        this.rxBuffer = Buffer.alloc(0);
        return;
      }
      if (this.rxBuffer.length < len) return;

      const packet = this.rxBuffer.subarray(0, len);
      this.rxBuffer = this.rxBuffer.subarray(len);
      this.processQtPacket(packet);
    }
  }

  processQtPacket(packet) {
    const magic = packet.subarray(4, 8).toString('ascii');

    if (magic === 'ping') {
      // Echo ping back to keep QuickTime session alive
      this.sendPacket(Buffer.from(packet));
      return;
    }

    if (magic === 'sync' && packet.length >= 20) {
      const subMagic = packet.subarray(16, 20).toString('ascii');
      const correlationId = packet.subarray(8, 16);

      if (subMagic === 'cwpa') {
        // Acknowledge clock wire protocol and send host clock reference
        this.sendPacket(this.buildSyncReply(correlationId, this.clockId));
        this.sendPacket(this.buildHpa1ClockPacket());
      } else if (subMagic === 'afmt' || subMagic === 'og  ' || subMagic === 'skew' || subMagic === 'stop') {
        this.sendPacket(this.buildSyncReply(correlationId, 0n));
      } else {
        this.sendPacket(this.buildSyncReply(correlationId, 0n));
      }
      return;
    }

    if (magic === 'asyn' && packet.length >= 20) {
      const subMagic = packet.subarray(16, 20).toString('ascii');
      if (subMagic === 'feed') {
        this.extractVideoFromFeed(packet.subarray(20));
      } else if (subMagic === 'eat ') {
        this.extractAudioFromEat(packet.subarray(20));
      } else if (subMagic === 'sprp' || subMagic === 'hpd1' || subMagic === 'hpa1') {
        this.sendNeedPacket();
      }
    }
  }

  buildSyncReply(correlationId, value) {
    const out = Buffer.alloc(28);
    out.writeUInt32LE(28, 0);
    out.write('sync', 4, 'ascii');
    correlationId.copy(out, 8);
    out.write('rply', 16, 'ascii');
    out.writeBigUInt64LE(BigInt(value), 20);
    return out;
  }

  buildHpa1ClockPacket() {
    const out = Buffer.alloc(36);
    out.writeUInt32LE(36, 0);
    out.write('asyn', 4, 'ascii');
    out.writeBigUInt64LE(this.clockId, 8);
    out.write('hpa1', 16, 'ascii');
    out.writeUInt32LE(16, 20);
    out.write('hpa0', 24, 'ascii');
    out.writeBigUInt64LE(0n, 28);
    return out;
  }

  sendNeedPacket() {
    const out = Buffer.alloc(20);
    out.writeUInt32LE(20, 0);
    out.write('asyn', 4, 'ascii');
    out.writeBigUInt64LE(this.clockId, 8);
    out.write('need', 16, 'ascii');
    this.sendPacket(out);
  }

  extractVideoFromFeed(payload) {
    // Scan CoreMediaIO sbuf/asmp atoms for AVCC NALUs and SPS/PPS parameter sets
    const nalus = [];
    let isKeyframe = false;

    const spsIdx = payload.indexOf(Buffer.from('avcC'));
    if (spsIdx !== -1 && spsIdx + 12 < payload.length) {
      // Extract SPS/PPS from avcC box if present
      const avcC = payload.subarray(spsIdx + 4);
      if (avcC.length > 7) {
        const numSps = avcC[5] & 0x1f;
        let off = 6;
        for (let i = 0; i < numSps && off + 2 <= avcC.length; i++) {
          const spsLen = avcC.readUInt16BE(off);
          off += 2;
          if (off + spsLen <= avcC.length) {
            nalus.push(START_CODE, avcC.subarray(off, off + spsLen));
            off += spsLen;
          }
        }
        if (off < avcC.length) {
          const numPps = avcC[off++];
          for (let i = 0; i < numPps && off + 2 <= avcC.length; i++) {
            const ppsLen = avcC.readUInt16BE(off);
            off += 2;
            if (off + ppsLen <= avcC.length) {
              nalus.push(START_CODE, avcC.subarray(off, off + ppsLen));
              off += ppsLen;
            }
          }
        }
      }
    }

    const bbufIdx = payload.indexOf(Buffer.from('bbuf'));
    if (bbufIdx !== -1 && bbufIdx >= 4) {
      const boxLen = payload.readUInt32LE(bbufIdx - 4);
      const start = bbufIdx + 4;
      const end = Math.min(payload.length, bbufIdx - 4 + boxLen);
      let off = start;
      while (off + 4 <= end) {
        const naluLen = payload.readUInt32BE(off);
        off += 4;
        if (naluLen === 0 || off + naluLen > end) break;
        const naluType = payload[off] & 0x1f;
        if (naluType === 5) isKeyframe = true;
        nalus.push(START_CODE, payload.subarray(off, off + naluLen));
        off += naluLen;
      }
    }

    if (nalus.length > 0) {
      this.emit('video', {
        data: Buffer.concat(nalus),
        isKeyframe,
        timestampUs: Math.floor(performance.now() * 1000),
      });
    }
  }

  extractAudioFromEat(payload) {
    const bbufIdx = payload.indexOf(Buffer.from('bbuf'));
    if (bbufIdx === -1 || bbufIdx < 4) return;

    const boxLen = payload.readUInt32LE(bbufIdx - 4);
    const start = bbufIdx + 4;
    const end = Math.min(payload.length, bbufIdx - 4 + boxLen);
    if (end <= start) return;

    this.emit('audio', {
      data: payload.subarray(start, end),
      timestampUs: Math.floor(performance.now() * 1000),
    });
  }
}

module.exports = {
  QuickTimeUsbSession,
  findAppleIosDevice,
};
