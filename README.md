# ELYPXSE Screen Share

High-quality, low-latency **iOS-to-Windows USB-only screen sharing**.

- **USB-Only Transport:** Streams directly over the Lightning / USB-C cable via Apple `usbmuxd` (`127.0.0.1:27015`).
- **No Wi-Fi Required:** Your iPhone can stay on cellular data or any separate network.
- **Native Quality:** Hardware-encoded H.264 via iOS `VideoToolbox` (60 fps, native resolution) decoded via hardware-accelerated WebCodecs on Windows.
- **System Audio:** Captures app/game audio alongside video.
- **ESign Ready:** GitHub Actions builds an unsigned `.ipa` without App Group entitlements so you can sign & install it easily with **ESign**.

---

## Architecture

```
iPhone (ReplayKit + VideoToolbox)
  └─ Broadcast Extension listens on 127.0.0.1:28200
       ▲
       │ USB Cable (usbmuxd TCP tunnel, no Wi-Fi)
       ▼
Windows PC (ELYPXSE Screen Share.exe)
  ├─ usbmuxd client (127.0.0.1:27015) forwards port 28200
  ├─ WebCodecs VideoDecoder (hardware H.264 -> Canvas 60fps)
  └─ WebAudio PCM player (48kHz stereo)
```

---

## Installation

### 1. Windows PC
1. Make sure **Apple Devices** or **iTunes** (for Apple Mobile Device Support / `usbmuxd`) is installed on Windows.
2. Download `ELYPXSE-ScreenShare-Portable.exe` (or `ELYPXSE-ScreenShare-Setup.exe`) from **Releases**.
3. Run the app and plug in your iPhone via USB (tap **Trust** on the iPhone if prompted).

### 2. iPhone (via ESign)
1. Download `ELYPXSE-ScreenShare-unsigned.ipa` from **Releases**.
2. Import it into **ESign** on your iPhone.
3. Sign & install with your certificate (make sure **Remove PlugIns is OFF** so the ReplayKit Broadcast Extension is included).
4. Open **ELYPXSE Screen Share** on your iPhone, tap **Start Screen Share**, and select **ELYPXSE Broadcast**.

---

## Building Locally

### Windows App
```powershell
cd windows
npm install
npm start          # Run in dev mode
npm run build:win  # Build portable & installer .exe
```

### iOS `.ipa`
Built automatically on macOS via `.github/workflows/build.yml` using `xcodegen` and `xcodebuild`.
