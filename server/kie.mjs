// Kie.ai HappyWan request shapes and response parsing. Pure functions plus two small network
// helpers that take `fetch` as an argument, so tests can check every shape without a paid call.
// Verified live on 2026-12-11 against happywan/video-prime (edit, 1080P): see tools/fixtures/kie/.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const KIE ='https://api.kie.ai';
export const KIE_UPLOAD = 'https://kieai.redpandaai.co/api/file-stream-upload';
export const KIE_MODELS = ['happywan/video', 'happywan/video-prime'];

// Kie answers HTTP 200 even for errors; the real status is the JSON `code` (401 key, 402 credits,
// 422/500 bad request, 429 rate limit).
const okBody = (j) => j && typeof j === 'object' && (j.code === undefined || j.code === 200) && j.success !== false;

export function kieRequest({ prompt, model = 'happywan/video', mode = 'reference', resolution = '480P', seconds = 10, aspect = '16:9', videoUrl = '<uploaded blockout url>', imageUrls = [] } = {}) {
  if (!KIE_MODELS.includes(model)) model = 'happywan/video';
  const edit = mode === 'edit';
  const input = {
    prompt: String(prompt || ''),
    reference_video_urls: [videoUrl],
    reference_task_type: edit ? 'edit' : 'reference',
    resolution: String(resolution).toUpperCase(),
    // Edit needs aspect "adaptive" and duration -1 (the model keeps the input length).
    aspect_ratio: edit ? 'adaptive' : aspect,
    duration: edit ? -1 : Math.max(2, Math.min(45, Math.round(Number(seconds) || 10))),
    audio: false,
  };
  // Image1.. (e.g. the previous beat's last frame, for continuity). Omitted when there are none.
  if (imageUrls?.length) input.reference_image_urls = imageUrls.slice(0, 50);
  return { method: 'POST', url: `${KIE}/api/v1/jobs/createTask`, headers: { authorization: 'Bearer <KIE_API_KEY>', 'content-type': 'application/json' }, body: { model, input } };
}

export function parseUpload(status, j) {
  const url = j?.data?.downloadUrl || j?.data?.fileUrl || j?.data?.url;
  if (status !== 200 || !okBody(j) || typeof url !== 'string' || !/^https?:\/\//.test(url)) {
    throw new Error(`Upload failed (http ${status}, code ${j?.code ?? '-'}): ${j?.msg || 'no URL returned'}`);
  }
  return url;
}

export function parseCreate(status, j) {
  const taskId = j?.data?.taskId;
  if (status !== 200 || !okBody(j) || !taskId) return { ok: false, code: j?.code ?? status, error: j?.msg || 'createTask returned no taskId' };
  return { ok: true, taskId };
}

// recordInfo: data.state is waiting|queuing|generating|success|fail; resultJson is a JSON string.
export function parseRecord(j) {
  const d = j?.data || {};
  let urls = [];
  try { urls = JSON.parse(d.resultJson || '{}').resultUrls || []; } catch {}
  return { state: d.state || 'unknown', done: d.state === 'success' || d.state === 'fail', urls, credits: d.creditsConsumed ?? null, error: d.failMsg || (d.state === 'fail' ? d.failCode || 'failed' : null), model: d.model || null };
}

const MIME = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };

export async function kieUpload(fetchFn, { bytes, name, key, uploadPath = 'blendit' }) {
  const fd = new FormData();
  const fileName = path.basename(name || 'blockout.mp4');
  fd.append('file', new Blob([bytes], { type: MIME[path.extname(fileName).toLowerCase()] || 'video/mp4' }), fileName);
  fd.append('uploadPath', uploadPath);
  fd.append('fileName', fileName);
  const r = await fetchFn(KIE_UPLOAD, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: fd });
  return parseUpload(r.status, await r.json().catch(() => ({})));
}

export async function kieCreate(fetchFn, { request, key }) {
  const r = await fetchFn(request.url, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(request.body) });
  const j = await r.json().catch(() => ({}));
  return { ...parseCreate(r.status, j), status: r.status, response: j };
}

// ---------- client used by `render --real` (server/real.mjs) ----------

let keyCache;
/** Kie key from KIE_API_KEY, else the macOS Keychain item "blendit-kie". Never printed. */
export function kieKey() {
  if (keyCache !== undefined) return keyCache;
  keyCache = process.env.KIE_API_KEY || null;
  if (!keyCache && process.platform === 'darwin') {
    try { keyCache = execFileSync('/usr/bin/security', ['find-generic-password', '-s', 'blendit-kie', '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 }).trim() || null; } catch { keyCache = null; }
  }
  return keyCache;
}

/** The createTask body for a HappyWan edit of one clip, optionally with image references. */
export function editTaskBody({ model = 'happywan/video', prompt, videoUrl, imageUrls = [], resolution = '1080P' }) {
  return kieRequest({ prompt, model, mode: 'edit', resolution, videoUrl, imageUrls }).body;
}

/** Upload name for a file: Kie overwrites same-name files under one path, so add a random suffix. */
export function uniqueName(file) {
  const ext = path.extname(file) || '.mp4';
  const base = path.basename(file, ext).replace(/[^a-z0-9_-]+/gi, '-').slice(0, 48) || 'clip';
  return `${base}-${crypto.randomBytes(4).toString('hex')}${ext}`;
}

/**
 * Small Kie client: upload / createTask / status / download / credit. Only createTask spends credits.
 * `fetchImpl` is injectable so tests run against a fake Kie with no network.
 */
export function kieClient({ key = kieKey(), fetchImpl = globalThis.fetch } = {}) {
  if (!key) throw new Error('No Kie key: set KIE_API_KEY or add Keychain item blendit-kie');
  const auth = { authorization: `Bearer ${key}` };
  const getJson = async (url) => { const r = await fetchImpl(url, { headers: auth }); return { status: r.status, j: await r.json().catch(() => null) }; };
  const fail = (what, status, j) => Object.assign(new Error(`Kie ${what} failed (http ${status}, code ${j?.code ?? '-'}${{ 401: ', bad key', 402: ', not enough credits', 429: ', rate limited' }[j?.code] || ''}): ${j?.msg || 'no response'}`), { kieCode: j?.code });
  return {
    upload: (file, uploadPath = 'blendit') => kieUpload(fetchImpl, { bytes: fs.readFileSync(file), name: uniqueName(file), key, uploadPath }),
    async createTask(body) {
      const out = await kieCreate(fetchImpl, { request: { url: `${KIE}/api/v1/jobs/createTask`, body }, key });
      if (!out.ok) throw fail('createTask', out.status, out.response);
      return out.taskId;
    },
    /** One free status read: { state, url, credits, error }. */
    async status(taskId) {
      const { status, j } = await getJson(`${KIE}/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`);
      if (status !== 200 || !okBody(j)) throw fail('recordInfo', status, j);
      const rec = parseRecord(j);
      return { state: rec.state, url: rec.urls[0], credits: rec.credits, error: rec.error };
    },
    async download(url, file) {
      const r = await fetchImpl(url);
      if (!r.ok) throw new Error(`Download failed (${r.status})`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
      return file;
    },
    /** Free balance check: the credit count, or null if Kie's answer has no number. */
    async credit() {
      const { status, j } = await getJson(`${KIE}/api/v1/chat/credit`);
      if (status !== 200 || !okBody(j)) throw fail('credit', status, j);
      const d = j.data; const n = typeof d === 'number' ? d : Number(d?.credit ?? d?.credits ?? d?.balance);
      return Number.isFinite(n) ? n : null;
    },
  };
}

/** Poll until the task finishes (free). Throws on fail; on timeout the task stays resumable. */
export async function waitTask(client, taskId, { every = 10000, timeout = 30 * 60 * 1000, onState, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const t0 = Date.now(); let last;
  for (;;) {
    const s = await client.status(taskId);
    if (onState && s.state !== last) onState(s);
    last = s.state;
    if (s.state === 'success') { if (!s.url) throw new Error(`Task ${taskId} succeeded without a result URL`); return s; }
    if (s.state === 'fail') throw Object.assign(new Error(`Task ${taskId} failed: ${s.error || 'no reason given'}`), { failed: true });
    if (Date.now() - t0 > timeout) throw new Error(`Task ${taskId} still ${s.state} after ${Math.round(timeout / 60000)} min; re-run to resume it (no new charge).`);
    await sleep(every);
  }
}
