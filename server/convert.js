// 문서 변환기: 직원이 직접 못 읽는 문서를 읽을 수 있는 형태로 바꿔 둡니다. 원본은 그대로 둡니다.
//  - 한글(hwp·hwpx)·옛 워드(doc) → "원래이름_변환.pdf" (PC의 한컴오피스 사용, 표·모양 유지)
//  - 워드(docx)·PPT(pptx)·엑셀(xlsx) → "원래이름_변환.txt" (오피스 없이 글자·표·메모만 뽑음)
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { extractText } = require('./officetext');

const KIND = {
  '.hwp': 'hwp', '.hwpx': 'hwp', '.doc': 'hwp',
  '.docx': 'zip', '.pptx': 'zip', '.xlsx': 'zip',
};
const OUT_EXT = { hwp: '.pdf', zip: '.txt' };
const SUFFIX = '_변환';
const TIMEOUT_MS = 180000;
const SCRIPT = path.join(__dirname, 'convert.ps1');

const failed = new Map(); // 원본 경로 -> 실패했을 때의 수정 시각 (같은 파일을 계속 재시도하지 않게)
let queue = Promise.resolve();

function isConvertible(name) { return !!KIND[path.extname(name).toLowerCase()]; }
function convertedName(name) {
  const ext = path.extname(name);
  return name.slice(0, name.length - ext.length) + SUFFIX + OUT_EXT[KIND[ext.toLowerCase()]];
}
function isConvertedCopy(name) { return /_변환.(pdf|txt)$/i.test(name); }

// 변환본이 없거나 원본보다 오래됐으면 true
function needsConvert(src) {
  if (!isConvertible(src)) return false;
  let st; try { st = fs.statSync(src); } catch { return false; }
  if (failed.get(src) === st.mtimeMs) return false;
  try { return fs.statSync(path.join(path.dirname(src), convertedName(path.basename(src)))).mtimeMs < st.mtimeMs; } catch { return true; }
}

function markFailed(src) { try { failed.set(src, fs.statSync(src).mtimeMs); } catch {} }

function runOne(src) {
  const kind = KIND[path.extname(src).toLowerCase()];
  const dst = path.join(path.dirname(src), convertedName(path.basename(src)));
  if (kind === 'zip') {
    try {
      const text = extractText(src);
      if (!text) throw new Error('글자가 없는 문서예요');
      fs.writeFileSync(dst, `[${path.basename(src)} 에서 글자만 뽑은 사본입니다. 그림·서식은 빠져 있어요.]

${text}
`, 'utf8');
      return Promise.resolve({ ok: true, src, dst });
    } catch (e) {
      markFailed(src);
      return Promise.resolve({ ok: false, src, dst: null, error: String(e.message || e) });
    }
  }
  const tmp = dst + '.tmp.pdf';
  return new Promise((resolve) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT,
      '-Kind', kind, '-Src', src, '-Dst', tmp], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    ps.stdout.on('data', (c) => { out += c; });
    ps.stderr.on('data', (c) => { out += c; });
    const timer = setTimeout(() => {
      out += ' 시간 초과';
      try { spawn('taskkill', ['/pid', String(ps.pid), '/T', '/F'], { windowsHide: true }); } catch {}
    }, TIMEOUT_MS);
    ps.on('error', (e) => { out += String(e.message); });
    ps.on('close', (code) => {
      clearTimeout(timer);
      let ok = code === 0 && /OK/.test(out) && fs.existsSync(tmp);
      if (ok) { try { fs.renameSync(tmp, dst); } catch { ok = false; } }
      try { fs.unlinkSync(tmp); } catch {}
      if (!ok) markFailed(src);
      resolve({ ok, src, dst: ok ? dst : null, error: ok ? null : out.replace(/\s+/g, ' ').trim().slice(0, 200) });
    });
  });
}

// 한 번에 하나씩만 변환 (오피스 프로그램이 겹치지 않게)
function convertFile(src) {
  const p = queue.then(() => (needsConvert(src) ? runOne(src) : { ok: true, src, skipped: true }));
  queue = p.catch(() => {});
  return p;
}

// 폴더 안에서 변환이 필요한 파일을 모두 변환
async function convertDir(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const todo = names.map((n) => path.join(dir, n)).filter((p) => needsConvert(p));
  const results = [];
  for (const p of todo) results.push(await convertFile(p));
  return results;
}

function pendingCount(dir) {
  try { return fs.readdirSync(dir).filter((n) => needsConvert(path.join(dir, n))).length; } catch { return 0; }
}

module.exports = { isConvertible, isConvertedCopy, convertedName, needsConvert, convertFile, convertDir, pendingCount, SUFFIX };
