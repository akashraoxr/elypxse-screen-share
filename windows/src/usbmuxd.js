const net = require('net');

const USBMUXD_HOST = '127.0.0.1';
const USBMUXD_PORT = 27015;
const USBMUXD_VERSION = 1;
const USBMUXD_MSG_PLIST = 8;

let tagCounter = 1;

function htons(port) {
  return ((port & 0xff) << 8) | ((port >> 8) & 0xff);
}

function buildPlistPacket(plistObj, tag) {
  const xml = buildPlistXml(plistObj);
  const body = Buffer.from(xml, 'utf8');
  const header = Buffer.alloc(16);
  header.writeUInt32LE(16 + body.length, 0);
  header.writeUInt32LE(USBMUXD_VERSION, 4);
  header.writeUInt32LE(USBMUXD_MSG_PLIST, 8);
  header.writeUInt32LE(tag, 12);
  return Buffer.concat([header, body]);
}

function buildPlistXml(obj) {
  const entries = Object.entries(obj)
    .map(([key, val]) => {
      if (typeof val === 'number') {
        return `<key>${escapeXml(key)}</key><integer>${val}</integer>`;
      }
      return `<key>${escapeXml(key)}</key><string>${escapeXml(String(val))}</string>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>` +
    `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">` +
    `<plist version="1.0"><dict>${entries}</dict></plist>`;
}

function escapeXml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parsePlistResponse(xml) {
  const result = {};
  const resultMatch = xml.match(/<key>MessageType<\/key>\s*<string>([^<]+)<\/string>/);
  if (resultMatch) result.MessageType = resultMatch[1];

  const numberMatch = xml.match(/<key>Number<\/key>\s*<integer>(\d+)<\/integer>/);
  if (numberMatch) result.Number = parseInt(numberMatch[1], 10);

  const deviceMatches = [...xml.matchAll(/<dict>([\s\S]*?)<\/dict>/g)];
  const devices = [];
  for (const m of deviceMatches) {
    const block = m[1];
    const idMatch = block.match(/<key>DeviceID<\/key>\s*<integer>(\d+)<\/integer>/);
    const serialMatch = block.match(/<key>SerialNumber<\/key>\s*<string>([^<]+)<\/string>/);
    const connMatch = block.match(/<key>ConnectionType<\/key>\s*<string>([^<]+)<\/string>/);
    if (idMatch) {
      devices.push({
        deviceId: parseInt(idMatch[1], 10),
        serial: serialMatch ? serialMatch[1] : 'Unknown',
        connectionType: connMatch ? connMatch[1] : 'USB',
      });
    }
  }
  result.devices = devices;
  return result;
}

function sendUsbmuxdRequest(plistObj) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: USBMUXD_HOST, port: USBMUXD_PORT });
    let buffer = Buffer.alloc(0);
    const tag = tagCounter++;

    const timeout = setTimeout(() => {
      socket.destroy();
      reject(new Error('usbmuxd request timed out'));
    }, 3000);

    socket.on('connect', () => {
      socket.write(buildPlistPacket(plistObj, tag));
    });

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 16) return;
      const totalLen = buffer.readUInt32LE(0);
      if (buffer.length < totalLen) return;

      clearTimeout(timeout);
      const xml = buffer.subarray(16, totalLen).toString('utf8');
      const parsed = parsePlistResponse(xml);
      resolve({ parsed, socket, remainder: buffer.subarray(totalLen) });
    });

    socket.on('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });
}

async function listUsbDevices() {
  const { parsed, socket } = await sendUsbmuxdRequest({
    MessageType: 'ListDevices',
    ClientVersionString: 'ELYPXSE-1.0',
    ProgName: 'ELYPXSE',
  });
  socket.destroy();
  return parsed.devices.filter((d) => d.connectionType === 'USB');
}

async function connectToDevicePort(deviceId, port) {
  const { parsed, socket, remainder } = await sendUsbmuxdRequest({
    MessageType: 'Connect',
    ClientVersionString: 'ELYPXSE-1.0',
    ProgName: 'ELYPXSE',
    DeviceID: deviceId,
    PortNumber: htons(port),
  });

  if (parsed.MessageType === 'Result' && parsed.Number === 0) {
    return { socket, remainder };
  }

  socket.destroy();
  const code = parsed.Number !== undefined ? parsed.Number : 'unknown';
  throw new Error(`usbmuxd Connect failed (code ${code})`);
}

module.exports = {
  listUsbDevices,
  connectToDevicePort,
};
