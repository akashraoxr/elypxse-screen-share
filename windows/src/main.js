const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const { listUsbDevices, connectToDevicePort } = require('./usbmuxd');
const { PacketParser, PACKET_TYPE } = require('./protocol');
const { QuickTimeUsbSession } = require('./qt-usb');
const { installWinUsbDriver, restoreAppleDriver } = require('./driver-manager');

const IOS_STREAM_PORT = 28200;

let mainWindow = null;
let mode = 'replaykit'; // 'replaykit' | 'appfree'
let activeSocket = null;
let qtSession = null;
let pollTimer = null;
let isConnecting = false;
let lastNeedsWinUsbInfo = { vid: 0x05ac, pid: 0x12a8 };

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
    mainWindow.webContents.send('usb-status', { state, message, mode, ...extra });
  }
}

function stopActiveConnections() {
  if (activeSocket) {
    activeSocket.destroy();
    activeSocket = null;
  }
  if (qtSession) {
    qtSession.stop();
    qtSession = null;
  }
}

async function pollReplayKit() {
  if (activeSocket || isConnecting) return;
  isConnecting = true;

  try {
    const devices = await listUsbDevices();
    if (devices.length === 0) {
      sendStatus('waiting-usb', 'Plug in your iPhone via USB cable...');
      return;
    }

    const device = devices[0];
    sendStatus('waiting-stream', `iPhone detected (${device.serial.slice(0, 8)}...). Tap Start Share on iPhone.`, {
      serial: device.serial,
    });

    const { socket, remainder } = await connectToDevicePort(device.deviceId, IOS_STREAM_PORT);
    socket.setNoDelay(true);
    activeSocket = socket;
    sendStatus('connected', 'Streaming over USB (ReplayKit)', { serial: device.serial });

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
      if (activeSocket === socket) activeSocket = null;
      parser.reset();
      if (mode === 'replaykit') {
        sendStatus('waiting-stream', 'Stream ended. Tap Start Share on iPhone to resume.');
      }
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

async function pollAppFree() {
  if ((qtSession && qtSession.running) || isConnecting) return;
  isConnecting = true;

  try {
    const session = new QuickTimeUsbSession();
    session.on('connected', () => {
      sendStatus('connected', 'Streaming over USB (App-Free, No Indicator)');
    });
    session.on('video', (pkt) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('video-packet', pkt);
      }
    });
    session.on('audio', (pkt) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('audio-packet', pkt);
      }
    });
    session.on('disconnected', () => {
      if (qtSession === session) qtSession = null;
      if (mode === 'appfree') {
        sendStatus('waiting-usb', 'iPhone disconnected. Plug in USB cable to auto-mirror.');
      }
    });

    await session.start();
    qtSession = session;
  } catch (err) {
    if (err.code === 'NO_DEVICE') {
      sendStatus('waiting-usb', 'Plug in your iPhone via USB cable to auto-mirror...');
    } else if (err.code === 'NEEDS_WINUSB') {
      lastNeedsWinUsbInfo = { vid: err.vid || 0x05ac, pid: err.pid || 0x12a8 };
      sendStatus('needs-winusb', 'One-time WinUSB driver setup required for App-Free mode (no iOS app, no red indicator).');
    } else {
      sendStatus('waiting-usb', err.message || 'Waiting for iPhone USB...');
    }
  } finally {
    isConnecting = false;
  }
}

function pollLoop() {
  if (mode === 'appfree') {
    pollAppFree();
  } else {
    pollReplayKit();
  }
}

ipcMain.on('set-mode', (_, nextMode) => {
  if (nextMode !== 'replaykit' && nextMode !== 'appfree') return;
  if (mode === nextMode) return;
  mode = nextMode;
  stopActiveConnections();
  sendStatus('waiting-usb', mode === 'appfree' ? 'Checking USB for App-Free mirroring...' : 'Checking USB for ReplayKit...');
  pollLoop();
});

ipcMain.handle('install-winusb-driver', async () => {
  await installWinUsbDriver(lastNeedsWinUsbInfo.vid, lastNeedsWinUsbInfo.pid);
  pollLoop();
  return true;
});

ipcMain.handle('restore-apple-driver', async () => {
  stopActiveConnections();
  await restoreAppleDriver();
  pollLoop();
  return true;
});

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
  pollLoop();
  pollTimer = setInterval(pollLoop, 1500);
});

app.on('window-all-closed', () => {
  if (pollTimer) clearInterval(pollTimer);
  stopActiveConnections();
  app.quit();
});
