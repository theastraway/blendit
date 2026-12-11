// Kie.ai HappyWan request shapes and response parsing. Pure functions plus two small network
// helpers that take `fetch` as an argument, so tests can check every shape without a paid call.
// Verified live on 2026-12-11 against happywan/video-prime (edit, 1080P): see tools/fixtures/kie/.
import path from 'node:path';

export const KIE = 'https://api.kie.ai';
export const KIE_UPLOAD = 'https://kieai.redpandaai.co/api/file-stream-upload';
export const KIE_MODELS = ['happywan/video', 'happywan/video-prime'];

// Kie answers HTTP 200 even for errors; the real status is the JSON `code` (401 key, 402 credits,
// 422/500 bad request, 429 rate limit).
const okBody = (j) => j && typeof j === 'object' && (j.code === undefined || j.code === 200) && j.success !== false;

export function kieRequest({ prompt, model = 'happywan/video', mode = 'reference', resolution = '480P', seconds = 10, aspect = '16:9', videoUrl = '<uploaded blockout url>' } = {}) {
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

export async function kieUpload(fetchFn, { bytes, name, key, uploadPath = 'blendit' }) {
  const fd = new FormData();
  const fileName = path.basename(name || 'blockout.mp4');
  fd.append('file', new Blob([bytes], { type: 'video/mp4' }), fileName);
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
