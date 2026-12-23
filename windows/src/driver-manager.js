const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const https = require('https');

const WDI_SIMPLE_URL = 'https://github.com/pbatard/libwdi/releases/download/v1.5.1/wdi-simple.exe';

function getToolsDir() {
  const base = process.env.LOCALAPPDATA || process.env.TEMP || __dirname;
  return path.join(base, 'ELYPXSE', 'tools');
}

function downloadFile(url, destPath) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const file = fs.createWriteStream(destPath);
    https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        file.close();
        fs.unlinkSync(destPath);
        return downloadFile(res.headers.location, destPath).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        file.close();
        fs.unlinkSync(destPath);
        return reject(new Error(`Download failed with HTTP ${res.statusCode}`));
      }
      res.pipe(file);
      file.on('finish', () => {
        file.close(resolve);
      });
    }).on('error', (err) => {
      file.close();
      if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      reject(err);
    });
  });
}

async function ensureWdiSimple() {
  const exePath = path.join(getToolsDir(), 'wdi-simple.exe');
  if (!fs.existsSync(exePath)) {
    await downloadFile(WDI_SIMPLE_URL, exePath);
  }
  return exePath;
}

function runElevatedPowerShell(script) {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encoded}'`,
      ],
      (err, stdout, stderr) => {
        if (err) reject(new Error(stderr || err.message));
        else resolve(stdout);
      }
    );
  });
}

async function installWinUsbDriver(vid = 0x05ac, pid = 0x12a8) {
  const wdiPath = await ensureWdiSimple();
  const vidHex = `0x${vid.toString(16).padStart(4, '0')}`;
  const pidHex = `0x${pid.toString(16).padStart(4, '0')}`;
  const ps = `& "${wdiPath}" --vid ${vidHex} --pid ${pidHex} --type 0 --name "Apple Mobile Device (WinUSB)"`;
  await runElevatedPowerShell(ps);
}

async function restoreAppleDriver() {
  const ps = `
    $devs = Get-PnpDevice -PresentOnly | Where-Object { $_.InstanceId -like 'USB\\VID_05AC*' -and $_.Service -eq 'WinUSB' }
    foreach ($d in $devs) {
      pnputil /remove-device "$($d.InstanceId)" | Out-Null
    }
    pnputil /scan-devices | Out-Null
  `;
  await runElevatedPowerShell(ps);
}

module.exports = {
  installWinUsbDriver,
  restoreAppleDriver,
};
