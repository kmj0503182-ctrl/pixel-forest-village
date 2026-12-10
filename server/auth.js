// 휴대폰(원격) 접속 보안
// - 마을 서버는 이 PC 안(127.0.0.1)에서만 열림. 휴대폰은 Tailscale(tailscale serve)이 넘겨줄 때만 들어옴
// - PC에서 직접 연 화면은 비밀번호 없이 사용
// - 원격 접속은 '휴대폰 접속 비밀번호'로 로그인해야 하고, 로그인하면 기기에 90일짜리 쿠키가 남음
// - 다른 웹사이트가 마을 API·WebSocket을 몰래 부르지 못하게 출처(Origin)를 확인함
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SESSION_DAYS = 90;
const COOKIE = 'pv_session';

function createAuth({ dataDir, port }) {
  const file = path.join(dataDir, 'auth.json');
  let data = { passHash: null, salt: null, tokens: [], origins: [] };
  try { data = { ...data, ...JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')) }; } catch {}
  const save = () => {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  };
  const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

  // 오래된 로그인 정리
  const now = Date.now();
  data.tokens = (data.tokens || []).filter((t) => now - t.created < SESSION_DAYS * 86400000);

  // ── 이 요청이 PC 자신에서 온 것인지 ──
  function isRemote(req) {
    const ra = (req.socket && req.socket.remoteAddress) || '';
    const loop = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
    if (!loop) return true;
    const h = req.headers;
    // tailscale serve 같은 중계를 거쳐 들어온 요청은 원격으로 취급
    if (h['x-forwarded-for'] || h['x-forwarded-host'] || h['tailscale-user-login'] || h['tailscale-user-name']) return true;
    const host = String(h.host || '').toLowerCase();
    return !(host === `localhost:${port}` || host === `127.0.0.1:${port}`);
  }

  function cookies(req) {
    const out = {};
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
  }

  function isAuthed(req) {
    if (!isRemote(req)) return true;
    const tok = cookies(req)[COOKIE];
    if (!tok) return false;
    const h = sha(tok);
    return data.tokens.some((t) => t.hash === h && Date.now() - t.created < SESSION_DAYS * 86400000);
  }

  // ── 출처 확인 (다른 사이트가 몰래 부르는 것 막기) ──
  function originOk(req) {
    const o = req.headers.origin;
    if (!o) return true; // 브라우저가 아닌 요청(직접 주소 입력 등)
    let u;
    try { u = new URL(o); } catch { return false; }
    if ((u.hostname === 'localhost' || u.hostname === '127.0.0.1') && u.port === String(port)) return true;
    return (data.origins || []).includes(u.origin);
  }

  // ── 비밀번호 ──
  function passwordSet() { return !!data.passHash; }

  function setPassword(pw) {
    pw = String(pw || '');
    if (pw.length < 8) throw new Error('비밀번호는 8자 이상으로 정해 주세요.');
    data.salt = crypto.randomBytes(16).toString('hex');
    data.passHash = crypto.scryptSync(pw, data.salt, 32).toString('hex');
    data.tokens = []; // 비밀번호를 바꾸면 기존 휴대폰 로그인은 모두 풀림
    save();
  }

  function checkPassword(pw) {
    if (!data.passHash) return false;
    const a = crypto.scryptSync(String(pw || ''), data.salt, 32);
    const b = Buffer.from(data.passHash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  // 비밀번호 맞히기 공격 막기: 연속 5번 틀리면 잠시 잠금 (틀릴수록 길어짐)
  let fails = 0;
  let lockedUntil = 0;

  function login(req, res, pw) {
    if (Date.now() < lockedUntil) {
      const sec = Math.ceil((lockedUntil - Date.now()) / 1000);
      return { ok: false, status: 429, error: `너무 많이 틀렸어요. ${sec}초 뒤에 다시 시도해 주세요.` };
    }
    if (!passwordSet()) return { ok: false, status: 403, error: 'PC의 마을 화면 → 설정에서 휴대폰 접속 비밀번호를 먼저 정해 주세요.' };
    if (!checkPassword(pw)) {
      fails++;
      if (fails >= 5) lockedUntil = Date.now() + Math.min(60 * 60, 30 * 2 ** (fails - 5)) * 1000;
      return { ok: false, status: 401, error: '비밀번호가 맞지 않아요.' };
    }
    fails = 0;
    const tok = crypto.randomBytes(32).toString('hex');
    data.tokens.push({ hash: sha(tok), created: Date.now(), device: String(req.headers['user-agent'] || '').slice(0, 120) });
    data.tokens = data.tokens.slice(-10);
    const o = req.headers.origin;
    if (o && /^https:\/\//.test(o) && !data.origins.includes(o)) data.origins = [...data.origins, o].slice(-5);
    save();
    res.setHeader('Set-Cookie', `${COOKIE}=${tok}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`);
    return { ok: true };
  }

  function logoutAll() { data.tokens = []; save(); }

  function summary() { return { passwordSet: passwordSet(), devices: data.tokens.length }; }

  return { isRemote, isAuthed, originOk, setPassword, login, logoutAll, summary };
}

module.exports = { createAuth };
