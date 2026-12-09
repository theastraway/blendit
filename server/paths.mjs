// Locate external tools: ffmpeg, Chrome/Chromium, Blender. All optional except where noted.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function which(bin) {
  try { return execFileSync('/usr/bin/which', [bin], { encoding: 'utf8' }).trim() || null; } catch { return null; }
}
const exists = (p) => { try { return p && fs.existsSync(p); } catch { return false; } };

export function findFfmpeg() {
  const c = [process.env.FFMPEG_PATH, which('ffmpeg'), path.join(os.homedir(), 'homebrew/bin/ffmpeg'), '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'];
  return c.find(exists) || null;
}

export function findBlender() {
  const c = [process.env.BLENDER_PATH, which('blender'), path.join(os.homedir(), 'homebrew/bin/blender'), '/Applications/Blender.app/Contents/MacOS/Blender', '/usr/bin/blender', 'C:\\Program Files\\Blender Foundation\\Blender\\blender.exe'];
  return c.find(exists) || null;
}

function newestIn(dir, rel) {
  if (!exists(dir)) return null;
  const vers = fs.readdirSync(dir).sort().reverse();
  for (const v of vers) { const p = path.join(dir, v, rel); if (exists(p)) return p; }
  return null;
}

export function findChrome() {
  const home = os.homedir();
  const c = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    which('google-chrome'), which('google-chrome-stable'), which('chromium'), which('chromium-browser'),
    newestIn(path.join(home, '.cache/puppeteer/chrome'), 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
    newestIn(path.join(home, '.cache/puppeteer/chrome'), 'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
    newestIn(path.join(home, '.cache/puppeteer/chrome'), 'chrome-linux64/chrome'),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ];
  return c.find(exists) || null;
}
