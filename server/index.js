// 픽셀 숲속 마을 - 로컬 서버
// Express(화면·API) + WebSocket(실시간 상태) + 일 배분/실행 관리
'use strict';

const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { WebSocketServer } = require('ws');

const { BUILDINGS, STAFF, getBuilding, getStaff, buildSystemPrompt } = require('./staff');
const convert = require('./convert');
const { runClaude, runFake, findClaude } = require('./worker');
const { createAuth } = require('./auth');

const PORT = Number(process.env.PORT) || 5173;
const ROOT = path.join(__dirname, '..');
const WEB_DIR = path.join(ROOT, 'web');
const ASSET_DIR = path.join(ROOT, 'assets');
const BUILDING_ROOT = path.join(ROOT, '건물');
const DATA_DIR = path.join(ROOT, 'data');
const TASKS_FILE = path.join(DATA_DIR, 'tasks.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

const WORK_TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Edit'];
const PLAN_TOOLS = ['Read', 'Glob', 'Grep'];

// ───────── 폴더·파일 준비 ─────────
function buildingDir(b) { return path.join(BUILDING_ROOT, b.name); }

function ensureFolders() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  for (const b of BUILDINGS) {
    fs.mkdirSync(path.join(buildingDir(b), '자료'), { recursive: true });
    fs.mkdirSync(path.join(buildingDir(b), '결과물'), { recursive: true });
  }
  for (const d of ['characters', 'buildings', 'tiles']) fs.mkdirSync(path.join(ASSET_DIR, d), { recursive: true });
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return fallback; }
}

function writeJsonSafe(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

ensureFolders();

const DEFAULT_SETTINGS = { maxConcurrent: 2, fakeMode: false, claudePath: '', googleRead: true };
let settings = { ...DEFAULT_SETTINGS, ...readJson(SETTINGS_FILE, {}) };
writeJsonSafe(SETTINGS_FILE, settings);

const auth = createAuth({ dataDir: DATA_DIR, port: PORT });

let store = readJson(TASKS_FILE, null);
if (!store || !Array.isArray(store.tasks)) store = { version: 1, tasks: [] };

// 앱이 꺼질 때 하던 일은 '막힘'으로 돌려 두고, 답장하면 이어서 하게 함
for (const t of store.tasks) {
  if (t.status === 'doing') {
    t.status = 'blocked';
    t.activity = '';
    t.messages.push(msg('staff', '앱이 꺼져서 하던 일이 멈췄어요. 아무 말이나 답장해 주시면 이어서 할게요.'));
  }
}

let saveTimer = null;
function saveTasks() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => writeJsonSafe(TASKS_FILE, store), 150);
}
function saveTasksNow() { clearTimeout(saveTimer); writeJsonSafe(TASKS_FILE, store); }

// ───────── 도우미 ─────────
function msg(role, text) { return { role, text, at: new Date().toISOString() }; }
function nowIso() { return new Date().toISOString(); }
function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function newId() { return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function makeTitle(text) {
  const first = String(text).split('\n').map((s) => s.trim()).find(Boolean) || '새 일';
  return first.length > 26 ? first.slice(0, 26) + '…' : first;
}
function safeName(s) {
  return String(s).replace(/[\\/:*?"<>|\r\n\t…]/g, ' ').replace(/\s+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || '결과';
}
function rel(abs) { return path.relative(ROOT, abs).split(path.sep).join('/'); }
function findTask(id) { return store.tasks.find((t) => t.id === id); }
function touch(t) { t.updatedAt = nowIso(); }

function uniquePath(dir, base, ext) {
  let p = path.join(dir, base + ext);
  let i = 2;
  while (fs.existsSync(p)) p = path.join(dir, `${base}_${i++}${ext}`);
  return p;
}

// ───────── 상태 계산 ─────────
const ACTIVE = (t) => !t.archived && t.status !== 'cancelled';

function staffView(s) {
  const mine = store.tasks.filter((t) => t.staffId === s.id && ACTIVE(t));
  const pick = (st) => mine.filter((t) => st.includes(t.status)).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  const queued = mine.filter((t) => t.status === 'todo').length;
  let t;
  if ((t = pick(['doing', 'waiting']))) return { state: 'working', building: t.building, taskId: t.id, activity: t.activity || (t.status === 'waiting' ? '직원들 일 끝나길 기다리는 중' : ''), queued };
  if ((t = pick(['blocked']))) return { state: 'blocked', building: t.building, taskId: t.id, activity: t.error ? '오류로 멈춤' : '질문이 있어요', queued };
  const doneUnread = mine.filter((x) => x.status === 'done' && !x.read).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (doneUnread) return { state: 'done', building: doneUnread.building, taskId: doneUnread.id, activity: '결과 편지를 들고 있어요', queued };
  return { state: 'idle', building: null, taskId: null, activity: queued ? `순서 기다리는 중 (${queued}건)` : '', queued };
}

function listAssets() {
  const out = [];
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.png$/i.test(e.name)) out.push(path.relative(ASSET_DIR, p).split(path.sep).join('/'));
    }
  };
  walk(ASSET_DIR);
  return out;
}

function fullState() {
  const claudeExe = findClaude(settings.claudePath);
  return {
    type: 'state',
    buildings: BUILDINGS,
    staff: STAFF.map((s) => ({ ...s, view: staffView(s) })),
    tasks: store.tasks.filter((t) => !t.archived),
    settings: {
      maxConcurrent: settings.maxConcurrent,
      fakeMode: settings.fakeMode,
      googleRead: settings.googleRead !== false,
      claudePath: settings.claudePath,
      claudeFound: claudeExe !== 'claude',
      claudeExe,
      remote: auth.summary(),
    },
    running: running.size,
    assets: listAssets(),
  };
}

// ───────── WebSocket 방송 ─────────
let wss;
let broadcastTimer = null;
function broadcast() {
  clearTimeout(broadcastTimer);
  broadcastTimer = setTimeout(() => {
    if (!wss) return;
    const data = JSON.stringify(fullState());
    for (const c of wss.clients) if (c.readyState === 1) c.send(data);
  }, 40);
}
function changed() { saveTasks(); broadcast(); }

// ───────── 일 만들기 ─────────
function createTask({ staffId, buildingId, text, parentId = null, kind }) {
  const s = getStaff(staffId);
  const b = getBuilding(buildingId);
  if (!s) throw new Error('없는 직원이에요.');
  if (!b) throw new Error('없는 건물이에요.');
  const t = {
    id: newId(),
    title: makeTitle(text),
    text: String(text),
    staffId: s.id,
    building: b.id,
    kind: kind || (s.id === 'team-lead' ? 'lead' : 'work'),
    phase: s.id === 'team-lead' && !kind ? 'plan' : null,
    status: 'todo',
    parentId,
    childIds: [],
    sessionId: null,
    pendingInput: null,
    messages: [msg('user', String(text))],
    activity: '',
    resultText: '',
    resultFiles: [],
    error: null,
    read: false,
    archived: false,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  store.tasks.push(t);
  return t;
}

// ───────── 실행 관리 ─────────
const running = new Map(); // taskId -> handle

function staffBusy(staffId, exceptId) {
  return store.tasks.some((t) => t.staffId === staffId && t.id !== exceptId && ACTIVE(t) && ['doing', 'waiting', 'blocked'].includes(t.status));
}

function schedule() {
  const max = Math.max(1, Math.min(5, Number(settings.maxConcurrent) || 2));
  const todos = store.tasks.filter((t) => t.status === 'todo' && ACTIVE(t)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const staffTaken = new Set();
  for (const t of todos) {
    if (running.size >= max) break;
    if (staffTaken.has(t.staffId) || staffBusy(t.staffId, t.id)) { staffTaken.add(t.staffId); continue; }
    staffTaken.add(t.staffId);
    startTask(t);
  }
}

function leadPlanPrompt(t, b) {
  const roster = STAFF.filter((s) => s.id !== 'team-lead')
    .map((s) => `- ${s.id} (${s.name}, ${s.title}): ${s.specialty}`).join('\n');
  const bl = BUILDINGS.map((x) => `- ${x.name}: ${x.role} / ${x.desc}`).join('\n');
  return [
    `[팀장 업무: 일 나누기] 오늘 날짜: ${today()}`,
    '마을 주인이 아래 일을 맡겼습니다. 이 일을 직원들에게 나눠 맡겨 주세요.',
    '필요하면 자료 폴더를 살펴봐도 되지만, 이 단계에서는 파일을 만들지 마세요.',
    '',
    '=== 맡긴 일 ===',
    t.text,
    '',
    '=== 직원 목록 ===',
    roster,
    '',
    '=== 건물 목록 ===',
    bl,
    '',
    '답변 형식: 먼저 계획을 2~4줄로 설명하고, 마지막에 ```json 코드블록 하나로 배분표를 주세요.',
    '배분표 형식: [{"staff":"직원id","building":"건물이름","task":"그 직원에게 줄 구체적인 지시"}]',
    `- 1~4개 항목. 건물을 따로 정할 이유가 없으면 "${b.name}" 을 쓰세요.`,
    '- 각 지시는 그 직원이 원래 요청을 못 봐도 이해할 수 있게 목적·분량·형식을 담아 구체적으로 쓰세요.',
    '- 꼭 필요한 정보가 빠져 나눌 수 없으면, 배분표 대신 답변 맨 앞에 [질문] 을 쓰고 물어보세요.',
  ].join('\n');
}

function leadReviewPrompt(parent) {
  const kids = parent.childIds.map(findTask).filter(Boolean);
  const parts = kids.map((k, i) => {
    const s = getStaff(k.staffId);
    const kb = getBuilding(k.building);
    const files = (k.resultFiles || []).map((f) => path.join(ROOT, f)).join(', ') || '(파일 없음)';
    const body = (k.resultText || '').slice(0, 1500);
    return `--- ${i + 1}. ${s.name}(${s.title}) / ${kb.name} ---\n지시: ${k.text}\n상태: ${k.status === 'done' ? '완료' : '취소됨'}\n결과 파일: ${files}\n최종 보고:\n${body}`;
  });
  return [
    `[팀장 업무: 검수] 오늘 날짜: ${today()}`,
    '나눠 맡긴 일이 모두 끝났어요. 아래 결과를 검수해 주세요.',
    '1. 결과 파일을 Read 로 열어 내용이 원래 요청에 맞는지 확인하세요.',
    `2. 하나로 정리한 최종본을 이 건물의 "결과물" 폴더에 "${today()}_최종_짧은제목.md" 로 저장하세요.`,
    '3. 마지막 답변: 검수 의견(잘된 점 / 보완할 점)과 최종 파일 이름을 짧게.',
    '',
    parts.join('\n\n'),
  ].join('\n');
}

function startTask(t) {
  const s = getStaff(t.staffId);
  const b = getBuilding(t.building);
  const cwd = buildingDir(b);
  const isFollowUp = !!t.pendingInput;

  let mode = 'work';
  if (t.kind === 'lead' && t.phase === 'plan') mode = 'plan';
  else if (t.kind === 'lead' && t.phase === 'review') mode = 'review';

  // 이번에 보낼 말
  let prompt;
  if (t.pendingInput && t.sessionId) {
    prompt = t.pendingInput;
  } else {
    let first;
    if (mode === 'plan') first = leadPlanPrompt(t, b);
    else if (mode === 'review') first = t.pendingInput || leadReviewPrompt(t);
    else {
      const parent = t.parentId ? findTask(t.parentId) : null;
      first = (parent ? `[팀장 솔이가 맡긴 일]\n(원래 요청: ${parent.text.slice(0, 300)})\n\n` : '') +
        `오늘 날짜: ${today()}\n\n${t.text}`;
    }
    prompt = (t.pendingInput && mode !== 'review') ? `${first}\n\n[추가로 받은 답변]\n${t.pendingInput}` : first;
  }

  const addDirs = [];
  if (mode === 'review') {
    for (const k of t.childIds.map(findTask).filter(Boolean)) {
      const d = buildingDir(getBuilding(k.building));
      if (d !== cwd && !addDirs.includes(d)) addDirs.push(d);
    }
  }

  t.status = 'doing';
  t.error = null;
  t.activity = '건물로 가는 중';
  touch(t);

  const onActivity = (text) => { t.activity = text; touch(t); broadcast(); };
  const onSession = (id) => { t.sessionId = id; saveTasks(); };

  const common = { prompt, onActivity, onSession, sessionId: t.sessionId };
  const google = settings.googleRead !== false;
  const launch = () => (settings.fakeMode
    ? runFake({ ...common, mode, userText, isFollowUp, staffList: STAFF, buildingName: b.name })
    : runClaude({
      ...common,
      claudePath: settings.claudePath,
      cwd,
      systemPrompt: buildSystemPrompt(s, b, { google }),
      tools: mode === 'plan' ? PLAN_TOOLS : WORK_TOOLS,
      addDirs,
      google,
    }));
  const userText = t.pendingInput || t.text;

  // 한글·워드·PPT 자료가 새로 들어왔으면 먼저 읽을 수 있게 변환해 둠
  const matDirs = [cwd, ...addDirs].map((d) => path.join(d, '자료'));
  let handle;
  if (!settings.fakeMode && matDirs.some((d) => convert.pendingCount(d) > 0)) {
    let cancelled = false;
    let inner = null;
    t.activity = '자료 정리하는 중 (한글·워드 파일 변환)';
    handle = {
      cancel() { cancelled = true; if (inner) inner.cancel(); },
      promise: (async () => {
        for (const d of matDirs) await convert.convertDir(d);
        if (cancelled) return { ok: false, cancelled: true };
        inner = launch();
        return inner.promise;
      })(),
    };
  } else {
    handle = launch();
  }
  t.pendingInput = null;
  running.set(t.id, handle);
  changed();

  handle.promise.then((res) => finishTask(t, res, mode)).catch((e) => finishTask(t, { ok: false, error: String(e && e.message || e) }, mode));
}

function parsePlan(text) {
  const m = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = m ? m[1] : (text.match(/\[[\s\S]*\]/) || [])[0];
  if (!raw) return null;
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : null;
  } catch { return null; }
}

function saveResultFile(t, text, writtenFiles) {
  const files = (writtenFiles || []).map(rel);
  if (files.length) return files;
  const b = getBuilding(t.building);
  const s = getStaff(t.staffId);
  const dir = path.join(buildingDir(b), '결과물');
  const p = uniquePath(dir, `${today()}_${safeName(t.title)}`, '.md');
  const body = `# ${t.title}\n\n- 담당: ${s.name}(${s.title})\n- 건물: ${b.name}\n- 날짜: ${today()}\n\n## 요청\n\n${t.text}\n\n## 결과\n\n${text}\n`;
  fs.writeFileSync(p, body, 'utf8');
  return [rel(p)];
}

function finishTask(t, res, mode) {
  running.delete(t.id);
  t.activity = '';
  touch(t);
  if (t.status === 'cancelled' || res.cancelled) { changed(); schedule(); return; }
  if (res.sessionId) t.sessionId = res.sessionId;

  if (!res.ok) {
    t.status = 'blocked';
    t.error = res.error || '알 수 없는 오류';
    t.messages.push(msg('staff', `앗, 문제가 생겼어요.\n${t.error}\n\n답장을 보내 주시면 다시 해 볼게요.`));
    changed(); schedule(); return;
  }

  const text = (res.text || '').trim();
  if (/^\s*(\*\*)?\s*\[질문\]/.test(text)) {
    t.status = 'blocked';
    t.messages.push(msg('staff', text));
    changed(); schedule(); return;
  }

  if (mode === 'plan') {
    const plan = parsePlan(text);
    if (plan && plan.length) {
      const lines = [];
      for (const item of plan.slice(0, 6)) {
        let s = getStaff(String(item.staff || ''));
        if (!s || s.id === 'team-lead') s = getStaff('planner');
        const b = getBuilding(String(item.building || '')) || getBuilding(t.building);
        const task = String(item.task || '').trim();
        if (!task) continue;
        const child = createTask({ staffId: s.id, buildingId: b.id, text: task, parentId: t.id, kind: 'sub' });
        t.childIds.push(child.id);
        lines.push(`· ${s.name}(${s.title}) → ${b.name}: ${child.title}`);
      }
      if (t.childIds.length) {
        const explain = text.replace(/```[\s\S]*?```/g, '').trim();
        t.status = 'waiting';
        t.phase = 'waiting';
        t.messages.push(msg('staff', `${explain}\n\n[배분 완료]\n${lines.join('\n')}`));
        changed(); schedule(); return;
      }
    }
    // 배분표가 없으면 팀장 답변을 그대로 결과로 처리
  }

  t.status = 'done';
  t.read = false;
  t.resultText = text;
  t.resultFiles = saveResultFile(t, text, res.writtenFiles);
  if (t.kind === 'lead') t.phase = 'final';
  t.messages.push(msg('staff', text));
  if (t.parentId) checkParent(findTask(t.parentId));
  changed(); schedule();
}

function checkParent(parent) {
  if (!parent || parent.status !== 'waiting') return;
  const kids = parent.childIds.map(findTask).filter(Boolean);
  if (!kids.every((k) => ['done', 'cancelled'].includes(k.status))) return;
  if (!kids.some((k) => k.status === 'done')) {
    parent.status = 'cancelled';
    parent.messages.push(msg('staff', '나눠 맡긴 일이 모두 취소되어 이 일도 멈출게요.'));
    return;
  }
  parent.phase = 'review';
  parent.status = 'todo';
  parent.pendingInput = leadReviewPrompt(parent);
  parent.messages.push(msg('staff', '직원들 일이 다 끝났어요! 이제 검수할게요.'));
  touch(parent);
}

function cancelTask(t) {
  const h = running.get(t.id);
  t.status = 'cancelled';
  t.activity = '';
  touch(t);
  if (h) h.cancel();
  for (const k of t.childIds.map(findTask).filter(Boolean)) {
    if (!['done', 'cancelled'].includes(k.status)) cancelTask(k);
  }
  if (t.parentId) checkParent(findTask(t.parentId));
}

// ───────── 웹 서버 ─────────
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));

// 보안 검사: 출처 확인 → 원격이면 로그인 확인
app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (!['GET', 'HEAD'].includes(req.method) && req.path !== '/api/login' && !auth.originOk(req)) {
    return res.status(403).json({ error: '허용되지 않은 곳에서 온 요청이에요.' });
  }
  if (auth.isAuthed(req)) return next();
  // 로그인 전에는 화면 파일(그림·코드)만 받을 수 있고, 마을 정보(API)는 막음
  if (req.path.startsWith('/api/') && !['/api/login', '/api/auth'].includes(req.path)) {
    return res.status(401).json({ error: '로그인이 필요해요.', needLogin: true });
  }
  next();
});

// PC에서만 할 수 있는 일 (휴대폰에서는 막음)
function localOnly(req, res, next) {
  if (auth.isRemote(req)) return res.status(403).json({ error: '이 기능은 PC에서만 쓸 수 있어요.' });
  next();
}

app.get('/api/auth', (req, res) => {
  res.json({ remote: auth.isRemote(req), authed: auth.isAuthed(req), passwordSet: auth.summary().passwordSet });
});

app.post('/api/login', (req, res) => {
  if (!auth.isRemote(req)) return res.json({ ok: true });
  const r = auth.login(req, res, (req.body || {}).password);
  if (!r.ok) return res.status(r.status).json({ error: r.error });
  res.json({ ok: true });
});

app.post('/api/remote/password', localOnly, (req, res) => {
  try { auth.setPassword((req.body || {}).password); broadcast(); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/remote/logout-all', localOnly, (req, res) => {
  auth.logoutAll(); broadcast(); res.json({ ok: true });
});

app.use(express.static(WEB_DIR));
app.use('/assets', express.static(ASSET_DIR));
app.get('/lib/phaser.min.js', (req, res) => res.sendFile(path.join(ROOT, 'node_modules', 'phaser', 'dist', 'phaser.min.js')));

app.get('/api/state', (req, res) => res.json(fullState()));

app.post('/api/tasks', (req, res) => {
  try {
    const { staffId, building, text } = req.body || {};
    if (!text || !String(text).trim()) return res.status(400).json({ error: '할 일을 적어 주세요.' });
    const t = createTask({ staffId, buildingId: building, text: String(text).trim() });
    changed(); schedule();
    res.json({ ok: true, task: t });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// 막힘 상태에 답하기 / 완료된 일에 이어서 요청하기
app.post('/api/tasks/:id/reply', (req, res) => {
  const t = findTask(req.params.id);
  const text = String((req.body || {}).text || '').trim();
  if (!t) return res.status(404).json({ error: '없는 일이에요.' });
  if (!text) return res.status(400).json({ error: '내용을 적어 주세요.' });
  if (!['blocked', 'done'].includes(t.status)) return res.status(400).json({ error: '지금은 이 일에 답장할 수 없어요.' });
  t.messages.push(msg('user', text));
  if (t.status === 'done' && t.kind === 'lead') t.phase = 'final';
  t.pendingInput = text;
  t.status = 'todo';
  t.read = false;
  t.error = null;
  touch(t);
  changed(); schedule();
  res.json({ ok: true });
});

app.post('/api/tasks/:id/read', (req, res) => {
  const t = findTask(req.params.id);
  if (!t) return res.status(404).json({ error: '없는 일이에요.' });
  t.read = true; touch(t); changed();
  res.json({ ok: true });
});

app.post('/api/tasks/:id/cancel', (req, res) => {
  const t = findTask(req.params.id);
  if (!t) return res.status(404).json({ error: '없는 일이에요.' });
  if (['done', 'cancelled'].includes(t.status)) return res.status(400).json({ error: '이미 끝난 일이에요.' });
  t.messages.push(msg('system', '취소했어요.'));
  cancelTask(t);
  changed(); schedule();
  res.json({ ok: true });
});

app.post('/api/tasks/:id/archive', (req, res) => {
  const t = findTask(req.params.id);
  if (!t) return res.status(404).json({ error: '없는 일이에요.' });
  if (!['done', 'cancelled'].includes(t.status)) return res.status(400).json({ error: '끝난 일만 보드에서 치울 수 있어요.' });
  t.archived = true; t.read = true; touch(t); changed();
  res.json({ ok: true });
});

// 결과 파일 내용 보기 (건물 폴더 안의 글 파일만)
function insideBuildings(relPath) {
  const abs = path.resolve(ROOT, String(relPath || ''));
  const base = path.resolve(BUILDING_ROOT);
  if (abs !== base && !abs.startsWith(base + path.sep)) return null;
  return abs;
}

app.get('/api/file', (req, res) => {
  const abs = insideBuildings(req.query.path);
  if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) return res.status(404).json({ error: '파일을 찾을 수 없어요.' });
  if (!/\.(md|txt|csv|json|html?)$/i.test(abs)) return res.json({ path: rel(abs), text: '(글 파일이 아니라서 여기서는 볼 수 없어요. "폴더 열기"로 확인해 주세요.)' });
  if (fs.statSync(abs).size > 1024 * 1024) return res.json({ path: rel(abs), text: '(파일이 너무 커서 여기서는 볼 수 없어요.)' });
  res.json({ path: rel(abs), text: fs.readFileSync(abs, 'utf8') });
});

// 탐색기로 폴더/파일 열기
app.post('/api/open', localOnly, (req, res) => {
  let abs = insideBuildings((req.body || {}).path);
  if (!abs) {
    const b = getBuilding((req.body || {}).building);
    if (b) abs = path.join(buildingDir(b), (req.body || {}).sub === '자료' ? '자료' : '결과물');
  }
  if (!abs || !fs.existsSync(abs)) return res.status(404).json({ error: '폴더를 찾을 수 없어요.' });
  if (process.platform === 'win32') {
    const isFile = fs.statSync(abs).isFile();
    spawn('explorer.exe', isFile ? ['/select,', abs] : [abs], { detached: true, stdio: 'ignore' }).unref();
  }
  res.json({ ok: true });
});

// ───────── 자료 올리기 (PC·휴대폰 모두) ─────────
const READABLE_EXT = ['.pdf', '.txt', '.md', '.csv', '.json', '.jpg', '.jpeg', '.png', '.gif', '.webp'];
const STORE_ONLY_EXT = ['.hwp', '.hwpx', '.docx', '.doc', '.pptx', '.ppt', '.xlsx', '.xls'];
const MAX_UPLOAD_MB = 25;

function materialsDir(buildingId) {
  const b = getBuilding(buildingId);
  return b ? path.join(buildingDir(b), '자료') : null;
}

// 파일 이름에서 위험한 글자·경로를 없애고 안전한 이름만 남김
function cleanFileName(raw) {
  let n = path.basename(String(raw || '').replace(/\\/g, '/'));
  n = n.replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').replace(/^\.+/, '').trim();
  const ext = path.extname(n).toLowerCase();
  let base = n.slice(0, n.length - ext.length).slice(0, 80) || '자료';
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base)) base = '_' + base;
  return { base, ext };
}

function listMaterials(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries.filter((e) => e.isFile() && !e.name.startsWith('.')).map((e) => {
    const st = fs.statSync(path.join(dir, e.name));
    const ext = path.extname(e.name).toLowerCase();
    const full = path.join(dir, e.name);
    const conv = convert.isConvertible(e.name);
    const convName = conv ? convert.convertedName(e.name) : null;
    const hasConv = conv && fs.existsSync(path.join(dir, convName)) && !convert.needsConvert(full);
    return {
      name: e.name, size: st.size, mtime: st.mtime.toISOString(),
      readable: READABLE_EXT.includes(ext) || hasConv,
      convertible: conv, converted: hasConv, convertedCopy: convert.isConvertedCopy(e.name),
      converting: conv && !hasConv && convert.needsConvert(full),
    };
  }).sort((a, b) => b.mtime.localeCompare(a.mtime));
}

app.get('/api/materials', (req, res) => {
  const dir = materialsDir(req.query.building);
  if (!dir) return res.status(400).json({ error: '없는 건물이에요.' });
  res.json({ files: listMaterials(dir) });
});

app.post('/api/materials', express.raw({ type: 'application/octet-stream', limit: `${MAX_UPLOAD_MB}mb` }), (req, res) => {
  const dir = materialsDir(req.query.building);
  if (!dir) return res.status(400).json({ error: '없는 건물이에요.' });
  let name;
  try { name = decodeURIComponent(String(req.headers['x-file-name'] || '')); } catch { name = ''; }
  const { base, ext } = cleanFileName(name);
  if (![...READABLE_EXT, ...STORE_ONLY_EXT].includes(ext)) {
    return res.status(400).json({ error: `${ext || '이름 없는'} 파일은 올릴 수 없어요. PDF, 글(txt·md), 사진(jpg·png), 한글·워드·PPT 파일만 받아요.` });
  }
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: '빈 파일이에요.' });
  fs.mkdirSync(dir, { recursive: true });
  const target = uniquePath(dir, base, ext);
  if (path.dirname(target) !== dir) return res.status(400).json({ error: '파일 이름이 올바르지 않아요.' });
  fs.writeFileSync(target, req.body);
  const conv = convert.isConvertible(target);
  if (conv) convert.convertFile(target).then(() => broadcast({ type: 'materials', building: req.query.building })).catch(() => {});
  res.json({ ok: true, name: path.basename(target), readable: READABLE_EXT.includes(ext) || conv, converting: conv });
});

// 지우기: 바로 없애지 않고 data\지운자료 로 옮겨 둠 (실수로 지워도 PC에서 되살릴 수 있게)
app.post('/api/materials/delete', (req, res) => {
  const dir = materialsDir((req.body || {}).building);
  const name = path.basename(String((req.body || {}).name || ''));
  if (!dir || !name) return res.status(400).json({ error: '지울 파일을 찾을 수 없어요.' });
  const src = path.join(dir, name);
  if (path.dirname(src) !== dir || !fs.existsSync(src) || !fs.statSync(src).isFile()) return res.status(404).json({ error: '지울 파일을 찾을 수 없어요.' });
  const trash = path.join(DATA_DIR, '지운자료', getBuilding((req.body || {}).building).name);
  fs.mkdirSync(trash, { recursive: true });
  const moveToTrash = (n) => { const e = path.extname(n); fs.renameSync(path.join(dir, n), uniquePath(trash, n.slice(0, n.length - e.length), e)); };
  moveToTrash(name);
  // 원본을 지우면 그 변환본도 같이 치움
  if (convert.isConvertible(name)) { const c = convert.convertedName(name); if (fs.existsSync(path.join(dir, c))) moveToTrash(c); }
  res.json({ ok: true });
});

app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: `파일이 너무 커요. ${MAX_UPLOAD_MB}MB 이하로 올려 주세요.` });
  next(err);
});

app.post('/api/settings', (req, res) => {
  const b = req.body || {};
  if (b.maxConcurrent !== undefined) settings.maxConcurrent = Math.max(1, Math.min(5, parseInt(b.maxConcurrent, 10) || 2));
  if (b.fakeMode !== undefined) settings.fakeMode = !!b.fakeMode;
  if (b.googleRead !== undefined) settings.googleRead = !!b.googleRead;
  // claude 실행 위치는 PC에서만 바꿀 수 있음 (원격에서 다른 프로그램을 실행시키지 못하게)
  if (b.claudePath !== undefined && !auth.isRemote(req)) settings.claudePath = String(b.claudePath || '').trim();
  writeJsonSafe(SETTINGS_FILE, settings);
  broadcast(); schedule();
  res.json({ ok: true, settings });
});

const server = http.createServer(app);
wss = new WebSocketServer({
  server,
  path: '/ws',
  // 다른 사이트의 몰래 연결 막기 + 원격은 로그인한 기기만
  verifyClient: ({ req }) => auth.originOk(req) && auth.isAuthed(req),
});
wss.on('error', () => {}); // '이미 열려 있음' 오류는 아래 server.on('error') 에서 안내
wss.on('connection', (ws) => ws.send(JSON.stringify(fullState())));

function openBrowser() {
  const url = `http://localhost:${PORT}`;
  if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.log(`이미 마을이 열려 있어요. 브라우저에서 http://localhost:${PORT} 로 들어가세요.`);
    if (process.argv.includes('--open')) openBrowser();
    setTimeout(() => process.exit(0), 500);
  } else {
    console.error(e);
    process.exit(1);
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('');
  console.log('  🌲 픽셀 숲속 마을이 열렸어요!');
  console.log(`  주소: http://localhost:${PORT}`);
  console.log(`  모드: ${settings.fakeMode ? '가짜 응답(연습)' : '실제 Claude'} / 동시 작업 최대 ${settings.maxConcurrent}명`);
  console.log('  이 창을 닫으면 마을도 닫혀요.');
  console.log('');
  if (process.argv.includes('--open')) openBrowser();
  schedule();
});

function shutdown() {
  // 하던 일은 'doing' 그대로 저장 → 다음에 켤 때 '막힘'으로 바뀌어 답장하면 이어서 함
  try { saveTasksNow(); } catch {}
  for (const [, h] of running) { try { h.cancel(); } catch {} }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
