const canvas = document.getElementById('screenCanvas');
const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
const overlay = document.getElementById('overlay');
const overlayTitle = document.getElementById('overlayTitle');
const overlayMessage = document.getElementById('overlayMessage');
const statusDot = document.getElementById('statusDot');
const statsBadge = document.getElementById('statsBadge');
const driverActions = document.getElementById('driverActions');

const modeSelect = document.getElementById('modeSelect');
const btnEnableWinUsb = document.getElementById('btnEnableWinUsb');
const btnRestoreApple = document.getElementById('btnRestoreApple');
const btnAudio = document.getElementById('btnAudio');
const btnPin = document.getElementById('btnPin');
const btnShot = document.getElementById('btnShot');
const btnFullscreen = document.getElementById('btnFullscreen');

let videoDecoder = null;
let waitingForKeyframe = true;
let frameCount = 0;
let lastFpsTime = performance.now();
let currentResolution = '';

let audioEnabled = false;
let audioCtx = null;
let audioWorkletNode = null;
let currentSampleRate = 48000;
let isPinned = false;

function initDecoder() {
  if (videoDecoder && videoDecoder.state !== 'closed') {
    videoDecoder.close();
  }

  waitingForKeyframe = true;
  videoDecoder = new VideoDecoder({
    output: (frame) => {
      if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
        canvas.width = frame.displayWidth;
        canvas.height = frame.displayHeight;
        currentResolution = `${frame.displayWidth}x${frame.displayHeight}`;
      }
      ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
      frame.close();

      canvas.classList.add('visible');
      overlay.classList.add('hidden');
      frameCount++;

      const now = performance.now();
      if (now - lastFpsTime >= 1000) {
        const fps = Math.round((frameCount * 1000) / (now - lastFpsTime));
        statsBadge.textContent = `${currentResolution} • ${fps} fps`;
        frameCount = 0;
        lastFpsTime = now;
      }
    },
    error: (err) => {
      console.error('VideoDecoder error:', err);
      initDecoder();
    },
  });

  videoDecoder.configure({
    codec: 'avc1.64002A',
    optimizeForLatency: true,
    hardwareAcceleration: 'prefer-hardware',
  });
}

async function initAudio(sampleRate) {
  if (audioCtx && currentSampleRate === sampleRate) {
    if (audioCtx.state === 'suspended') await audioCtx.resume();
    return;
  }

  if (audioCtx) {
    await audioCtx.close();
    audioCtx = null;
    audioWorkletNode = null;
  }

  currentSampleRate = sampleRate || 48000;
  audioCtx = new AudioContext({ sampleRate: currentSampleRate, latencyHint: 'interactive' });
  await audioCtx.audioWorklet.addModule('audio-worklet.js');
  audioWorkletNode = new AudioWorkletNode(audioCtx, 'pcm-ring-buffer', {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [2],
  });
  audioWorkletNode.connect(audioCtx.destination);
}

initDecoder();

window.elypxse.onMetadata((meta) => {
  if (meta && meta.audioSampleRate && meta.audioSampleRate !== currentSampleRate) {
    currentSampleRate = meta.audioSampleRate;
    if (audioEnabled) {
      initAudio(currentSampleRate).catch(console.error);
    }
  }
});

window.elypxse.onUsbStatus(({ state, message, mode }) => {
  statusDot.classList.remove('connected', 'error');
  driverActions.classList.toggle('hidden', state !== 'needs-winusb' && mode !== 'appfree');

  if (state === 'connected') {
    statusDot.classList.add('connected');
    overlayTitle.textContent = 'Connected via USB';
    overlayMessage.textContent = 'Waiting for first video frame...';
  } else if (state === 'no-usbmuxd' || state === 'needs-winusb') {
    statusDot.classList.add('error');
    overlayTitle.textContent = state === 'needs-winusb' ? 'WinUSB Driver Required' : 'Apple USB Driver Missing';
    overlayMessage.textContent = message;
    statsBadge.textContent = state === 'needs-winusb' ? 'Setup Driver' : 'Driver Missing';
    canvas.classList.remove('visible');
    overlay.classList.remove('hidden');
  } else {
    overlayTitle.textContent = state === 'waiting-usb' ? 'Waiting for iPhone' : 'Ready to Stream';
    overlayMessage.textContent = message;
    statsBadge.textContent = state === 'waiting-usb' ? 'No USB' : 'Standby';
    canvas.classList.remove('visible');
    overlay.classList.remove('hidden');
    waitingForKeyframe = true;
  }
});

window.elypxse.onVideoPacket(({ data, isKeyframe, timestampUs }) => {
  if (!videoDecoder || videoDecoder.state === 'closed') {
    initDecoder();
  }

  if (waitingForKeyframe && !isKeyframe) {
    return;
  }

  if (!isKeyframe && videoDecoder.decodeQueueSize > 3) {
    waitingForKeyframe = true;
    return;
  }

  waitingForKeyframe = false;

  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const chunk = new EncodedVideoChunk({
    type: isKeyframe ? 'key' : 'delta',
    timestamp: timestampUs || 0,
    data: bytes,
  });

  try {
    videoDecoder.decode(chunk);
  } catch (err) {
    console.warn('Decode failed, resetting decoder:', err);
    initDecoder();
  }
});

window.elypxse.onAudioPacket(({ data }) => {
  if (!audioEnabled || !audioWorkletNode) return;

  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  if (int16.length === 0) return;

  const copy = new Int16Array(int16);
  audioWorkletNode.port.postMessage(copy, [copy.buffer]);
});

modeSelect.addEventListener('change', () => {
  window.elypxse.setMode(modeSelect.value);
});

btnEnableWinUsb.addEventListener('click', async () => {
  btnEnableWinUsb.disabled = true;
  btnEnableWinUsb.textContent = 'Opening Zadig...';
  overlayMessage.textContent = 'In Zadig: Options → List All Devices → select your iPhone → WinUSB → Replace Driver.';
  try {
    await window.elypxse.installWinUsbDriver();
  } catch (err) {
    overlayMessage.textContent = `Driver install failed: ${err.message}`;
  } finally {
    btnEnableWinUsb.disabled = false;
    btnEnableWinUsb.textContent = 'Enable App-Free USB Driver';
  }
});

btnRestoreApple.addEventListener('click', async () => {
  btnRestoreApple.disabled = true;
  btnRestoreApple.textContent = 'Restoring Apple Driver...';
  try {
    await window.elypxse.restoreAppleDriver();
    overlayMessage.textContent = 'Apple USB driver restored. Switch mode to ReplayKit USB or replug cable.';
  } catch (err) {
    overlayMessage.textContent = `Restore failed: ${err.message}`;
  } finally {
    btnRestoreApple.disabled = false;
    btnRestoreApple.textContent = 'Restore Apple Driver';
  }
});

btnAudio.addEventListener('click', async () => {
  audioEnabled = !audioEnabled;
  btnAudio.textContent = audioEnabled ? 'Audio: On' : 'Audio: Off';
  btnAudio.classList.toggle('active', audioEnabled);
  if (audioEnabled) {
    await initAudio(currentSampleRate);
  } else if (audioCtx && audioCtx.state === 'running') {
    await audioCtx.suspend();
  }
});

btnPin.addEventListener('click', () => {
  isPinned = !isPinned;
  btnPin.classList.toggle('active', isPinned);
  window.elypxse.setAlwaysOnTop(isPinned);
});

btnShot.addEventListener('click', () => {
  if (!canvas.width || !canvas.height) return;
  const link = document.createElement('a');
  link.download = `elypxse-${Date.now()}.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
});

btnFullscreen.addEventListener('click', () => {
  window.elypxse.toggleFullscreen();
});
