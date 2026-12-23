const canvas = document.getElementById('screenCanvas');
const ctx = canvas.getContext('2d', { alpha: false });
const overlay = document.getElementById('overlay');
const overlayTitle = document.getElementById('overlayTitle');
const overlayMessage = document.getElementById('overlayMessage');
const statusDot = document.getElementById('statusDot');
const statsBadge = document.getElementById('statsBadge');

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
let nextAudioTime = 0;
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

initDecoder();

window.elypxse.onUsbStatus(({ state, message }) => {
  statusDot.classList.remove('connected', 'error');

  if (state === 'connected') {
    statusDot.classList.add('connected');
    overlayTitle.textContent = 'Connected via USB';
    overlayMessage.textContent = 'Waiting for first video frame...';
  } else if (state === 'no-usbmuxd') {
    statusDot.classList.add('error');
    overlayTitle.textContent = 'Apple USB Driver Missing';
    overlayMessage.textContent = message;
    statsBadge.textContent = 'Driver Missing';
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
  if (!audioEnabled) return;

  if (!audioCtx) {
    audioCtx = new AudioContext({ sampleRate: 48000 });
    nextAudioTime = audioCtx.currentTime;
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume();
  }

  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  const frameLen = Math.floor(int16.length / 2);
  if (frameLen === 0) return;

  const audioBuffer = audioCtx.createBuffer(2, frameLen, 48000);
  const left = audioBuffer.getChannelData(0);
  const right = audioBuffer.getChannelData(1);

  for (let i = 0; i < frameLen; i++) {
    left[i] = int16[i * 2] / 32768;
    right[i] = int16[i * 2 + 1] / 32768;
  }

  const source = audioCtx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(audioCtx.destination);

  const now = audioCtx.currentTime;
  if (nextAudioTime < now || nextAudioTime > now + 0.25) {
    nextAudioTime = now + 0.02;
  }
  source.start(nextAudioTime);
  nextAudioTime += audioBuffer.duration;
});

btnAudio.addEventListener('click', () => {
  audioEnabled = !audioEnabled;
  btnAudio.textContent = audioEnabled ? 'Audio: On' : 'Audio: Off';
  btnAudio.classList.toggle('active', audioEnabled);
  if (audioEnabled && !audioCtx) {
    audioCtx = new AudioContext({ sampleRate: 48000 });
    nextAudioTime = audioCtx.currentTime;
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
