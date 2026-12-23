const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const { listUsbDevices, connectToDevicePort } = require('./usbmuxd');
const { PacketParser, PACKET_TYPE } = require('./protocol');

const IOS_STREAM_PORT = 28200;

let mainWindow = null;
let activeSocket = null;
let pollTimer = null;
let isConnecting = false;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 480,
    height: 860,
    minWidth: 360,
    minHeight: 540,
    backgroundColor: '#0b0e14',
    title: 'ELYPXSE Screen Share',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function sendStatus(state, message, extra = {}) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('usb-status', { state, message, ...extra });
  }
}

async function pollUsbAndConnect() {
  if (activeSocket || isConnecting) return;
  isConnecting = true;

  try {
    const devices = await listUsbDevices();
    if (devices.length === 0) {
      sendStatus('waiting-usb', 'Plug in your iPhone via USB cable...');
      return;
    }

    const device = devices[0];
    sendStatus('waiting-stream', `iPhone detected (${device.serial.slice(0, 8)}...). Start Broadcast on iPhone.`, {
      serial: device.serial,
    });

    const { socket, remainder } = await connectToDevicePort(device.deviceId, IOS_STREAM_PORT);
    socket.setNoDelay(true);
    activeSocket = socket;
    sendStatus('connected', 'Streaming over USB', { serial: device.serial });

    const parser = new PacketParser((packet) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;

      if (packet.type === PACKET_TYPE.VIDEO_H264) {
        mainWindow.webContents.send('video-packet', {
          data: packet.payload,
          isKeyframe: packet.isKeyframe,
          timestampUs: packet.timestampUs,
        });
      } else if (packet.type === PACKET_TYPE.AUDIO_PCM) {
        mainWindow.webContents.send('audio-packet', {
          data: packet.payload,
          timestampUs: packet.timestampUs,
        });
      } else if (packet.type === PACKET_TYPE.METADATA) {
        try {
          const meta = JSON.parse(packet.payload.toString('utf8'));
          mainWindow.webContents.send('stream-metadata', meta);
        } catch {
          // Ignore malformed metadata
        }
      }
    });

    if (remainder && remainder.length > 0) {
      parser.push(remainder);
    }

    socket.on('data', (chunk) => parser.push(chunk));

    const cleanup = () => {
      if (activeSocket === socket) {
        activeSocket = null;
      }
      parser.reset();
      sendStatus('waiting-stream', 'Stream ended. Tap Start Share on iPhone to resume.');
    };

    socket.on('close', cleanup);
    socket.on('error', cleanup);
  } catch (err) {
    if (err.code === 'ECONNREFUSED') {
      sendStatus('no-usbmuxd', 'Apple Mobile Device Service (usbmuxd) not found. Install Apple Devices or iTunes.');
    }
  } finally {
    isConnecting = false;
  }
}

ipcMain.on('toggle-always-on-top', (_, enabled) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setAlwaysOnTop(Boolean(enabled));
  }
});

ipcMain.on('toggle-fullscreen', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setFullScreen(!mainWindow.isFullScreen());
  }
});

app.whenReady().then(() => {
  createWindow();
  pollUsbAndConnect();
  pollTimer = setInterval(pollUsbAndConnect, 1200);
});

app.on('window-all-closed', () => {
  if (pollTimer) clearInterval(pollTimer);
  if (activeSocket) activeSocket.destroy();
  app.quit();
});
