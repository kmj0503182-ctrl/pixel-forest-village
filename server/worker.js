// 직원 한 명의 일 한 번을 실제로 처리하는 부분
// - 실제 모드: `claude -p` 를 자식 프로세스로 실행하고 stream-json 으로 진행 상황을 받음
// - 가짜 모드: Claude 없이 정해진 응답을 흉내 냄 (화면·흐름 점검용)
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

// claude 실행 파일 위치 찾기 (설정값 > 기본 설치 위치 > PATH)
function findClaude(configured) {
  if (configured && fs.existsSync(configured)) return configured;
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude'),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return 'claude';
}

// 자식 프로세스 환경: API 키는 빼서 반드시 구독 로그인으로만 동작하게 함
function childEnv() {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.CLAUDECODE;
  for (const k of Object.keys(env)) {
    if (k.startsWith('CLAUDE_CODE_')) delete env[k];
  }
  return env;
}

function describeTool(name, input) {
  const file = input && (input.file_path || input.path || input.pattern || '');
  const short = file ? path.basename(String(file)) : '';
  switch (name) {
    case 'Read': return `자료 읽는 중${short ? ': ' + short : ''}`;
    case 'Glob': return '자료 폴더 살펴보는 중';
    case 'Grep': return `자료에서 찾는 중${input && input.pattern ? ': ' + input.pattern : ''}`;
    case 'Write': return `결과물 저장 중${short ? ': ' + short : ''}`;
    case 'Edit': return `결과물 고치는 중${short ? ': ' + short : ''}`;
    case 'ToolSearch': return '쓸 도구 챙기는 중';
    default:
      if (/Google_Drive__search_files|list_recent_files/.test(name)) return `구글 드라이브에서 찾는 중${input && input.query ? ': ' + String(input.query).slice(0, 40) : ''}`;
      if (/Google_Drive__|Google_Docs__/.test(name)) return '구글 드라이브 문서 읽는 중';
      return `${name} 사용 중`;
  }
}

/**
 * claude -p 로 일 한 번 실행
 * opts: { claudePath, cwd, prompt, systemPrompt, sessionId, tools[], addDirs[], onActivity(text), onSession(id) }
 * 반환: { promise, cancel }  promise -> { ok, text, sessionId, writtenFiles[], error }
 */
// 구글 드라이브·문서: 읽기 도구만 허용, 쓰기·공유·삭제 도구는 아예 빼 버림
const GD = 'mcp__claude_ai_Google_Drive__';
const GDOC = 'mcp__claude_ai_Google_Docs__';
const GOOGLE_READ = [`${GD}search_files`, `${GD}read_file_content`, `${GD}get_file_metadata`, `${GD}list_recent_files`, `${GD}download_file_content`, `${GDOC}read_doc`];
const GOOGLE_BLOCK = [`${GD}create_file`, `${GD}update_file`, `${GD}copy_file`, `${GD}share_file`, `${GD}trash_file`,
  `${GD}get_file_permissions`, `${GD}request_access`, `${GDOC}update_doc`,
  // 다른 연결 서비스는 직원에게 열지 않음
  'mcp__claude_ai_Canva', 'mcp__claude_ai_Notion', 'mcp__claude_ai_Higgsfield', 'mcp__claude_ai_Claude_Docs'];

function runClaude(opts) {
  const exe = findClaude(opts.claudePath);
  const tools = [...(opts.tools || ['Read', 'Glob', 'Grep', 'Write', 'Edit'])];
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  if (opts.google) {
    // 구글 연결을 쓰려면 --restricted 를 뺄 수밖에 없음(연결이 꺼짐). 대신 아래로 똑같이 막음:
    //  - 명령 실행 도구(Bash 등)는 --tools 에 없으니 없음 / 파일 도구는 허락 없이는 작업 폴더 밖 접근 불가(아래 prompts none)
    //  - 프로젝트·로컬 설정 파일은 읽지 않음(user 설정만: 구글 연결 정보가 거기서 옴)
    tools.push('ToolSearch');
    args.push('--setting-sources', 'user');
    args.push('--allowedTools', GOOGLE_READ.join(','), '--disallowedTools', GOOGLE_BLOCK.join(','));
  } else {
    args.push('--restricted');            // Bash 등 명령 실행 도구 제거, 파일 도구는 작업 폴더 안으로 제한
  }
  args.push(
    '--tools', tools.join(','),
    '--permission-mode', 'acceptEdits',   // 작업 폴더 안의 파일 쓰기는 묻지 않고 허용
    '--permission-prompts', 'none',       // 그 밖에 허락이 필요한 일은 자동 거절
  );
  if (opts.systemPrompt) args.push('--append-system-prompt', opts.systemPrompt);
  for (const d of opts.addDirs || []) args.push('--add-dir', d);
  if (opts.sessionId) args.push('--resume', opts.sessionId);

  let child;
  let cancelled = false;
  const promise = new Promise((resolve) => {
    const writtenFiles = new Set();
    let sessionId = opts.sessionId || null;
    let finalText = '';
    let lastAssistantText = '';
    let isError = false;
    let stderr = '';
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };

    try {
      child = spawn(exe, args, { cwd: opts.cwd, env: childEnv(), windowsHide: true });
    } catch (e) {
      return done({ ok: false, error: `claude 를 실행하지 못했어요: ${e.message}` });
    }

    child.on('error', (e) => {
      done({ ok: false, error: `claude 를 실행하지 못했어요 (${e.code || e.message}). claude 가 설치·로그인되어 있는지 확인해 주세요.` });
    });

    // 요청 내용은 표준입력으로 전달 (한글·줄바꿈이 깨지지 않게)
    child.stdin.on('error', () => {});
    child.stdin.end(opts.prompt, 'utf8');

    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); if (stderr.length > 4000) stderr = stderr.slice(-4000); });

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      line = line.trim();
      if (!line) return;
      let ev;
      try { ev = JSON.parse(line); } catch { return; }
      if (ev.session_id && ev.session_id !== sessionId) {
        sessionId = ev.session_id;
        opts.onSession && opts.onSession(sessionId);
      }
      if (ev.type === 'system' && ev.subtype === 'init') {
        opts.onActivity && opts.onActivity('일 시작!');
      } else if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
        for (const block of ev.message.content) {
          if (block.type === 'tool_use') {
            opts.onActivity && opts.onActivity(describeTool(block.name, block.input));
            if ((block.name === 'Write' || block.name === 'Edit') && block.input && block.input.file_path) {
              writtenFiles.add(path.resolve(opts.cwd, block.input.file_path));
            }
          } else if (block.type === 'text' && block.text) {
            lastAssistantText = block.text;
            opts.onActivity && opts.onActivity('생각 정리 중');
          }
        }
      } else if (ev.type === 'result') {
        finalText = typeof ev.result === 'string' ? ev.result : lastAssistantText;
        isError = !!ev.is_error;
      }
    });

    child.on('close', (code) => {
      if (cancelled) return done({ ok: false, cancelled: true, error: '작업을 취소했어요.', sessionId });
      const files = [...writtenFiles].filter((f) => fs.existsSync(f));
      if (!finalText && lastAssistantText) finalText = lastAssistantText;
      if (isError || (code !== 0 && !finalText)) {
        let msg = finalText || stderr.trim() || `claude 가 코드 ${code} 로 끝났어요.`;
        if (/log ?in|login|auth|credential/i.test(msg)) msg += '\n(로그인이 풀렸을 수 있어요. PowerShell에서 claude 를 실행해 다시 로그인해 주세요.)';
        return done({ ok: false, error: msg.slice(0, 1500), sessionId, writtenFiles: files });
      }
      done({ ok: true, text: finalText, sessionId, writtenFiles: files });
    });
  });

  return {
    promise,
    cancel() {
      cancelled = true;
      try { child && child.kill(); } catch {}
    },
  };
}

// ───────── 가짜 모드 ─────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * opts: { mode: 'work'|'plan'|'review', prompt, userText, isFollowUp, staffList, buildingName, onActivity, onSession }
 */
function runFake(opts) {
  let cancelled = false;
  const promise = (async () => {
    const sessionId = opts.sessionId || 'fake-' + Math.random().toString(36).slice(2, 10);
    opts.onSession && opts.onSession(sessionId);
    const steps = opts.mode === 'plan'
      ? ['자료 폴더 살펴보는 중', '일을 나누는 중']
      : opts.mode === 'review'
        ? ['직원들 결과 읽는 중', '검수 의견 쓰는 중', '결과물 저장 중: 최종본']
        : ['자료 폴더 살펴보는 중', '자료 읽는 중', '초안 쓰는 중', '결과물 저장 중'];
    for (const s of steps) {
      if (cancelled) return { ok: false, cancelled: true, error: '작업을 취소했어요.' };
      opts.onActivity && opts.onActivity(s + ' (가짜)');
      await sleep(1200 + Math.random() * 800);
    }
    if (cancelled) return { ok: false, cancelled: true, error: '작업을 취소했어요.' };

    const p = opts.userText || opts.prompt || '';
    if (!opts.isFollowUp && /오류|에러/.test(p)) {
      return { ok: false, error: '(가짜) 연습용 오류가 났어요. 답장을 보내면 다시 시도해요.', sessionId };
    }
    if (!opts.isFollowUp && /질문/.test(p)) {
      return { ok: true, sessionId, text: '[질문] (가짜 응답) 진행하려면 두 가지가 필요해요.\n1. 마감일이 언제인가요?\n2. 분량은 어느 정도면 될까요?' };
    }
    if (opts.mode === 'plan') {
      const others = (opts.staffList || []).filter((s) => s.id !== 'team-lead');
      const pick = others.sort(() => Math.random() - 0.5).slice(0, 2);
      const plan = pick.map((s, i) => ({
        staff: s.id,
        building: opts.buildingName,
        task: `(가짜 배분 ${i + 1}) "${p.slice(0, 30)}" 중 ${s.title} 몫을 맡아 주세요.`,
      }));
      return {
        ok: true, sessionId,
        text: `(가짜 응답) 이 일은 ${pick.map((s) => s.name).join(', ')}에게 나눠 맡길게요.\n\n\`\`\`json\n${JSON.stringify(plan, null, 2)}\n\`\`\``,
      };
    }
    if (opts.mode === 'review') {
      return { ok: true, sessionId, text: '(가짜 응답) 검수 완료! 두 결과를 하나로 묶어 최종본을 정리했어요.\n- 잘된 점: 구성이 깔끔해요\n- 보완할 점: 실제 자료를 넣으면 더 좋아져요' };
    }
    return {
      ok: true, sessionId,
      text: `(가짜 응답) 요청하신 일을 마쳤어요!\n- 요청: ${p.slice(0, 60)}\n- 결과물 폴더에 정리본을 저장했어요.\n실제 Claude 연결은 설정에서 '가짜 응답 모드'를 끄면 돼요.`,
    };
  })();
  return { promise, cancel() { cancelled = true; } };
}

module.exports = { runClaude, runFake, findClaude };
