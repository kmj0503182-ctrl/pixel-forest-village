// 픽셀 숲속 마을 - 화면 UI (작업 보드, 직원 상태 막대, 채팅창, 팝업)
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const STATE_LABEL = { idle: '대기', working: '작업 중', done: '완료', blocked: '막힘' };
  const TASK_LABEL = { todo: '할 일', doing: '하는 중', waiting: '배분 후 대기', blocked: '막힘', done: '완료', cancelled: '취소됨' };

  let state = null;
  // PC에서 직접 연 화면인지 (휴대폰 등 원격이면 탐색기 열기 같은 PC 전용 기능을 숨김)
  const IS_REMOTE = !['localhost', '127.0.0.1'].includes(location.hostname);
  const isMobile = () => window.matchMedia('(max-width: 760px)').matches;
  let selectedStaff = null;
  let selectedTask = null;   // null 이면 '새 일' 모드
  let lastMsgKey = '';

  // ───── 도우미 ─────
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  const hex = (n) => '#' + Number(n).toString(16).padStart(6, '0');
  const staffById = (id) => state && state.staff.find((s) => s.id === id);
  const buildingById = (id) => state && state.buildings.find((b) => b.id === id);
  const taskById = (id) => state && state.tasks.find((t) => t.id === id);
  function hhmm(iso) {
    const d = new Date(iso);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  async function api(method, url, body) {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && data.needLogin) { showLogin(); throw new Error('로그인이 필요해요.'); }
    if (!res.ok) throw new Error(data.error || '요청이 실패했어요.');
    return data;
  }
  function avatarStyle(s) {
    if (state.assets.includes(`characters/${s.id}.png`)) return `background-image:url('/assets/characters/${s.id}.png');background-color:#fff`;
    return `background:${hex(s.color)}`;
  }

  // ───── 전체 그리기 ─────
  function render() {
    renderTopbar();
    renderBoard();
    renderChat();
    if (window.Village) window.Village.update(state);
  }

  function renderTopbar() {
    const bar = $('staffbar');
    bar.innerHTML = state.staff.map((s) => `
      <div class="chip ${selectedStaff === s.id ? 'selected' : ''}" data-staff="${s.id}" title="${esc(s.view.activity || STATE_LABEL[s.view.state])}">
        <span class="dot" style="${avatarStyle(s)}"></span>
        <span class="who">${esc(s.name)}</span><span class="role">${esc(s.title)}</span>
        <span class="st ${s.view.state}">${STATE_LABEL[s.view.state]}</span>
      </div>`).join('');
    bar.querySelectorAll('.chip').forEach((el) => el.addEventListener('click', () => openStaff(el.dataset.staff)));

    const unread = state.tasks.filter((t) => t.status === 'done' && !t.read).length;
    $('mailCount').textContent = unread;
    const badge = $('modeBadge');
    badge.textContent = state.settings.fakeMode ? '연습 모드(가짜 응답)' : `실제 Claude · 동시 ${state.settings.maxConcurrent}명`;
    badge.className = 'badge' + (state.settings.fakeMode ? ' fake' : '');
  }

  function renderBoard() {
    const cols = { todo: [], doing: [], done: [] };
    for (const t of state.tasks) {
      if (t.status === 'todo') cols.todo.push(t);
      else if (['doing', 'waiting', 'blocked'].includes(t.status)) cols.doing.push(t);
      else if (t.status === 'done') cols.done.push(t);
    }
    cols.done.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    for (const [key, list] of Object.entries(cols)) {
      const sec = document.querySelector(`.col[data-col="${key}"]`);
      sec.querySelector('.count').textContent = list.length;
      const box = sec.querySelector('.cards');
      if (!list.length) { box.innerHTML = '<div class="empty-col">비어 있어요</div>'; continue; }
      box.innerHTML = list.map((t) => {
        const s = staffById(t.staffId), b = buildingById(t.building);
        const cls = ['card', t.status === 'blocked' ? 'blocked' : '', t.status === 'done' && !t.read ? 'unread' : ''].join(' ');
        const act = t.status === 'blocked' ? (t.error ? '⚠ 오류 - 답장하면 다시 시도' : '❓ 질문이 있어요') : (t.activity || (t.status === 'waiting' ? '직원들 일을 기다리는 중' : ''));
        return `<div class="${cls}" data-task="${t.id}">
          <div class="t">${esc(t.title)}</div>
          <div class="meta"><span class="tag">${esc(b ? b.name : '')}</span><span>${esc(s ? s.name + '·' + s.title : '')}</span></div>
          ${t.parentId ? '<div class="sub">↳ 팀장이 배분한 일</div>' : ''}
          ${act ? `<div class="act">${esc(act)}</div>` : ''}
        </div>`;
      }).join('');
      box.querySelectorAll('.card').forEach((el) => el.addEventListener('click', () => {
        const t = taskById(el.dataset.task);
        if (t) openStaff(t.staffId, t.id);
      }));
    }
  }

  // ───── 채팅창 ─────
  function openStaff(staffId, taskId) {
    const s = staffById(staffId);
    if (!s) return;
    const changedStaff = selectedStaff !== staffId;
    selectedStaff = staffId;
    if (taskId !== undefined) selectedTask = taskId;
    else {
      // 지금 관련된 일(작업 중/막힘/완료 편지) → 없으면 최근 일 → 없으면 새 일
      const mine = state.tasks.filter((t) => t.staffId === staffId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      selectedTask = s.view.taskId || (mine.find((t) => ['todo', 'doing', 'waiting', 'blocked'].includes(t.status)) || {}).id || null;
    }
    if (changedStaff) {
      $('buildingSelect').value = s.defaultBuilding;
      $('chatInput').value = '';
    }
    lastMsgKey = '';
    if (window.Village) window.Village.select(staffId);
    $('chatEmpty').hidden = true;
    $('chatPanel').hidden = false;
    render();
    // 완료 편지를 들고 있으면 결과를 바로 보여 줌
    const t = selectedTask && taskById(selectedTask);
    if (taskId === undefined && t && t.status === 'done' && !t.read) showResult(t.id);
    setSheet('chat');
    if (!isMobile()) setTimeout(() => $('chatInput').focus(), 0); // 휴대폰에선 키보드가 갑자기 뜨지 않게
  }

  function closeChat() {
    selectedStaff = null; selectedTask = null;
    if (window.Village) window.Village.select(null);
    $('chatPanel').hidden = true;
    $('chatEmpty').hidden = false;
    renderTopbar();
  }

  function renderChat() {
    if (!selectedStaff) return;
    const s = staffById(selectedStaff);
    if (!s) return closeChat();
    let t = selectedTask ? taskById(selectedTask) : null;
    if (selectedTask && !t) { selectedTask = null; t = null; }

    $('chatAvatar').setAttribute('style', avatarStyle(s));
    $('chatName').textContent = `${s.name} · ${s.title}`;
    $('chatState').textContent = `${STATE_LABEL[s.view.state]}${s.view.activity ? ' — ' + s.view.activity : ''}`;

    // 이 직원의 일 목록
    const mine = state.tasks.filter((x) => x.staffId === s.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const sel = $('taskSelect');
    sel.innerHTML = `<option value="">＋ 새 일 맡기기</option>` + mine.map((x) =>
      `<option value="${x.id}">[${TASK_LABEL[x.status]}] ${esc(x.title)}</option>`).join('');
    sel.value = t ? t.id : '';

    // 일 정보
    const info = $('taskInfo');
    if (t) {
      const b = buildingById(t.building);
      const btns = [];
      if (t.status === 'done') btns.push(`<button class="pixel-btn small" data-act="result">✉ 결과 보기</button>`);
      if (t.status === 'done') btns.push(`<button class="pixel-btn small" data-act="archive">보드에서 치우기</button>`);
      if (t.parentId) btns.push(`<button class="pixel-btn small" data-act="parent">팀장 일 보기</button>`);
      info.innerHTML = `<div><b>${esc(b ? b.name : '')}</b> · ${TASK_LABEL[t.status]} · ${hhmm(t.createdAt)}</div>` +
        (btns.length ? `<div class="row">${btns.join('')}</div>` : '');
      info.querySelectorAll('[data-act]').forEach((el) => el.addEventListener('click', () => {
        const a = el.dataset.act;
        if (a === 'result') showResult(t.id);
        if (a === 'archive') api('POST', `/api/tasks/${t.id}/archive`).then(() => { selectedTask = null; render(); }).catch(alertErr);
        if (a === 'parent') { const p = taskById(t.parentId); if (p) openStaff(p.staffId, p.id); }
      }));
    } else info.innerHTML = '';

    // 대화
    const box = $('messages');
    const key = t ? `${t.id}|${t.messages.length}|${t.status}|${t.activity}` : `new|${s.id}`;
    if (key !== lastMsgKey) {
      lastMsgKey = key;
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
      if (!t) {
        const intro = s.id === 'team-lead'
          ? '큰 일을 맡겨 주세요. 제가 일을 나눠 다른 직원들에게 배분하고, 다 끝나면 검수해서 최종본을 드릴게요.'
          : `안녕하세요, ${s.title} ${s.name}이에요. ${s.specialty}`;
        box.innerHTML = `<div class="msg staff">${esc(intro)}</div><div class="empty-msg">아래에 할 일을 적고, 어느 건물 일인지 골라 주세요.</div>`;
      } else {
        box.innerHTML = t.messages.map((m) => {
          const q = m.role === 'staff' && /^\s*(\*\*)?\s*\[질문\]/.test(m.text) ? ' q' : '';
          return `<div class="msg ${m.role}${q}">${esc(m.text)}<span class="time">${hhmm(m.at)}</span></div>`;
        }).join('') + (t.status === 'doing' ? `<div class="msg staff live">⌨ ${esc(t.activity || '일하는 중…')}</div>` : '')
          + (t.status === 'todo' ? `<div class="msg system">순서를 기다리고 있어요 (동시에 ${state.settings.maxConcurrent}명까지 일해요)</div>` : '')
          + (t.status === 'waiting' ? `<div class="msg system">배분한 직원들의 일이 끝나면 검수를 시작해요</div>` : '');
        if (atBottom || true) box.scrollTop = box.scrollHeight;
      }
    }

    // 입력창 모드
    const hint = $('formHint'), input = $('chatInput'), send = $('sendBtn'), cancelBtn = $('cancelTaskBtn');
    $('buildingRow').hidden = !!t;
    cancelBtn.hidden = !(t && ['todo', 'doing', 'waiting', 'blocked'].includes(t.status));
    if (!t) {
      hint.textContent = s.id === 'team-lead' ? '팀장에게 맡기면 일을 나눠 배분하고 마지막에 검수해요.' : '';
      input.disabled = false; send.disabled = false; send.textContent = '일 맡기기';
      input.placeholder = '할 일을 적어 주세요 (Enter 보내기, Shift+Enter 줄바꿈)';
    } else if (t.status === 'blocked') {
      hint.textContent = t.error ? '⚠ 오류가 났어요. 답장을 보내면 다시 시도해요.' : '❓ 질문에 답해 주세요. 답하면 이어서 일해요.';
      input.disabled = false; send.disabled = false; send.textContent = '답장하기';
      input.placeholder = '답을 적어 주세요';
    } else if (t.status === 'done') {
      hint.textContent = '이 결과에 이어서 고쳐 달라고 할 수 있어요. 새 일은 "+ 새 일"을 누르세요.';
      input.disabled = false; send.disabled = false; send.textContent = '이어서 요청';
      input.placeholder = '예) 조금 더 짧게 줄여 주세요';
    } else if (t.status === 'cancelled') {
      hint.textContent = '취소된 일이에요. "+ 새 일"로 다시 맡겨 주세요.';
      input.disabled = true; send.disabled = true;
    } else {
      hint.textContent = '일하는 중이에요. 끝나거나 질문이 오면 다시 말할 수 있어요.';
      input.disabled = true; send.disabled = true;
    }
  }

  async function submitChat(e) {
    e && e.preventDefault();
    const text = $('chatInput').value.trim();
    if (!text || !selectedStaff) return;
    const t = selectedTask ? taskById(selectedTask) : null;
    $('sendBtn').disabled = true;
    try {
      if (!t) {
        const r = await api('POST', '/api/tasks', { staffId: selectedStaff, building: $('buildingSelect').value, text });
        selectedTask = r.task.id;
      } else {
        await api('POST', `/api/tasks/${t.id}/reply`, { text });
      }
      $('chatInput').value = '';
      lastMsgKey = '';
    } catch (err) { alertErr(err); }
    finally { $('sendBtn').disabled = false; }
  }

  // ───── 팝업 ─────
  function openModal(title, html) {
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = html;
    $('modal').hidden = false;
  }
  function closeModal() { if (loginShown) return; $('modal').hidden = true; }
  function alertErr(err) { alert(err.message || String(err)); }

  function showResult(taskId) {
    const t = taskById(taskId);
    if (!t) return;
    const s = staffById(t.staffId), b = buildingById(t.building);
    if (!t.read) api('POST', `/api/tasks/${t.id}/read`).catch(() => {});
    const files = (t.resultFiles || []).map((f) => `
      <div class="file-item"><code>${esc(f)}</code>
        <button class="pixel-btn small" data-view="${esc(f)}">내용 보기</button>
        ${IS_REMOTE ? '' : `<button class="pixel-btn small" data-open="${esc(f)}">폴더에서 보기</button>`}
      </div>`).join('');
    openModal(`✉ ${s.name}(${s.title})의 편지`, `
      <div class="note">${esc(b.name)} · ${esc(t.title)}</div>
      <h4>결과물 파일</h4>
      <div class="file-list">${files || '<span class="note">파일 없음</span>'}</div>
      <h4>직원의 보고</h4>
      <div class="result-text">${esc(t.resultText || '(보고 내용 없음)')}</div>`);
    bindFileButtons(() => showResult(taskId));
  }

  function bindFileButtons(back) {
    $('modalBody').querySelectorAll('[data-view]').forEach((el) => el.addEventListener('click', async () => {
      try {
        const r = await api('GET', '/api/file?path=' + encodeURIComponent(el.dataset.view));
        openModal('📄 ' + r.path.split('/').pop(), `<p><button class="pixel-btn small" id="backBtn">← 돌아가기</button></p><div class="result-text">${esc(r.text)}</div>`);
        $('backBtn').addEventListener('click', back);
      } catch (err) { alertErr(err); }
    }));
    $('modalBody').querySelectorAll('[data-open]').forEach((el) => el.addEventListener('click', () => {
      api('POST', '/api/open', { path: el.dataset.open }).catch(alertErr);
    }));
  }

  function showMailbox() {
    const done = state.tasks.filter((t) => t.status === 'done').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const row = (t) => {
      const s = staffById(t.staffId);
      return `<div class="letter" data-task="${t.id}"><span>${t.read ? '📭' : '✉️'}</span>
        <div><div class="who">${esc(s.name)}·${esc(s.title)} — ${esc(t.title)}</div><div class="note">${esc(buildingById(t.building).name)} · ${hhmm(t.updatedAt)}</div></div></div>`;
    };
    const unread = done.filter((t) => !t.read), read = done.filter((t) => t.read).slice(0, 15);
    openModal('📮 우체통', `
      <h4>새 편지 (${unread.length})</h4>${unread.map(row).join('') || '<p class="note">새 편지가 없어요.</p>'}
      <h4>읽은 편지</h4>${read.map(row).join('') || '<p class="note">아직 없어요.</p>'}`);
    $('modalBody').querySelectorAll('.letter').forEach((el) => el.addEventListener('click', () => showResult(el.dataset.task)));
  }

  function showBuilding(bid) {
    const b = buildingById(bid);
    const recent = state.tasks.filter((t) => t.building === bid && t.status === 'done').sort((a, b2) => b2.updatedAt.localeCompare(a.updatedAt)).slice(0, 8);
    const workers = state.staff.filter((s) => s.view.building === bid && s.view.state === 'working');
    openModal(`🏠 ${b.name}`, `
      <p><b>내 역할:</b> ${esc(b.role)}<br><b>하는 일:</b> ${esc(b.desc)}</p>
      <p class="note">자료 폴더에 수업 자료·공지·기록 등을 넣어 두면, 직원들이 그 내용을 읽고 일해요.<br>
      (위치: 픽셀숲속마을\\건물\\${esc(b.name)}\\자료)</p>
      <div class="bfolder"><button class="pixel-btn primary" id="bMaterials">📎 자료 올리기·보기</button></div>
      ${IS_REMOTE ? '<p class="note">폴더 열기는 PC에서만 할 수 있어요. 결과물은 우체통에서 "내용 보기"로 읽을 수 있어요.</p>' : `<div class="bfolder">
        <button class="pixel-btn" data-folder="자료">📂 자료 폴더 열기</button>
        <button class="pixel-btn" data-folder="결과물">📂 결과물 폴더 열기</button>
      </div>`}
      <p><b>지금 일하는 직원:</b> ${workers.map((s) => esc(s.name)).join(', ') || '없음'}</p>
      <h4>최근 결과물</h4>
      ${recent.map((t) => `<div class="letter" data-task="${t.id}"><span>${t.read ? '📭' : '✉️'}</span><div class="who">${esc(t.title)}</div></div>`).join('') || '<p class="note">아직 없어요.</p>'}`);
    $('bMaterials').addEventListener('click', () => showMaterials(bid));
    $('modalBody').querySelectorAll('[data-folder]').forEach((el) => el.addEventListener('click', () => {
      api('POST', '/api/open', { building: bid, sub: el.dataset.folder }).catch(alertErr);
    }));
    $('modalBody').querySelectorAll('.letter').forEach((el) => el.addEventListener('click', () => showResult(el.dataset.task)));
  }

  // ───── 자료 올리기·보기 ─────
  const ACCEPT = '.pdf,.txt,.md,.csv,.json,.jpg,.jpeg,.png,.gif,.webp,.hwp,.hwpx,.docx,.doc,.pptx,.ppt,.xlsx,.xls,image/*';
  const fmtSize = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB';

  async function showMaterials(bid) {
    const b = buildingById(bid);
    if (!b) return;
    openModal(`📎 ${b.name} 자료`, `
      <div class="settings-row"><label for="matBuilding">건물</label>
        <select id="matBuilding">${state.buildings.map((x) => `<option value="${x.id}" ${x.id === bid ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
      <p class="note">여기 올린 자료는 이 건물에서 일하는 직원이 먼저 읽어요.<br>PDF·글·사진은 그대로 읽고, <b>한글·워드·PPT·엑셀</b>은 마을이 읽을 수 있게 자동으로 변환해 둬요(이름_변환 파일). (한 파일 ${25}MB까지)</p>
      <div class="bfolder">
        <label class="pixel-btn primary" for="matFile" style="cursor:pointer">📤 파일 고르기</label>
        <input type="file" id="matFile" multiple accept="${ACCEPT}" style="display:none">
      </div>
      <div class="form-hint" id="matMsg"></div>
      <h4>올려 둔 자료</h4>
      <div id="matList" class="file-list"><span class="note">불러오는 중…</span></div>`);
    $('matBuilding').addEventListener('change', (e) => showMaterials(e.target.value));
    $('matFile').addEventListener('change', (e) => uploadFiles(bid, [...e.target.files]));
    loadMaterialList(bid);
  }

  let matPoll = null;
  async function loadMaterialList(bid) {
    clearTimeout(matPoll);
    const box = $('matList');
    if (!box) return;
    try {
      const r = await api('GET', '/api/materials?building=' + encodeURIComponent(bid));
      if (!r.files.length) { box.innerHTML = '<span class="note">아직 올린 자료가 없어요.</span>'; return; }
      box.innerHTML = r.files.map((f) => `
        <div class="file-item"><code>${esc(f.name)}</code>
          <span class="note">${fmtSize(f.size)} · ${hhmm(f.mtime)}${matNote(f)}</span>
          <button class="pixel-btn small danger" data-del="${esc(f.name)}">지우기</button>
        </div>`).join('');
      box.querySelectorAll('[data-del]').forEach((el) => el.addEventListener('click', async () => {
        if (!confirm(`"${el.dataset.del}" 자료를 지울까요?\n(PC의 data\\지운자료 폴더로 옮겨져서 되살릴 수 있어요)`)) return;
        try { await api('POST', '/api/materials/delete', { building: bid, name: el.dataset.del }); loadMaterialList(bid); }
        catch (err) { alertErr(err); }
      }));
      // 변환 중인 파일이 있으면 몇 초 뒤 다시 확인
      if (r.files.some((f) => f.converting)) matPoll = setTimeout(() => { if ($('matList') && $('matBuilding') && $('matBuilding').value === bid) loadMaterialList(bid); }, 3000);
    } catch (err) { box.innerHTML = `<span class="note">${esc(err.message)}</span>`; }
  }

  function matNote(f) {
    if (f.convertedCopy) return ' · 🔁 직원이 읽는 변환본';
    if (f.converted) return ' · ✅ 변환됨';
    if (f.converting) return ' · ⏳ 직원이 읽을 수 있게 변환하는 중…';
    if (f.convertible) return ' · ⚠ 변환하지 못했어요 (PDF로 저장해서 올려 주세요)';
    if (!f.readable) return ' · ⚠ 직원이 못 읽는 형식 (PDF·pptx·xlsx로 올려 주세요)';
    return '';
  }

  async function uploadFiles(bid, files) {
    const msg = $('matMsg');
    if (!files.length) return;
    let ok = 0;
    const warn = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      msg.textContent = `올리는 중… (${i + 1}/${files.length}) ${f.name}`;
      if (f.size > 25 * 1048576) { warn.push(`${f.name}: 25MB보다 커서 못 올렸어요`); continue; }
      try {
        const res = await fetch('/api/materials?building=' + encodeURIComponent(bid), {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(f.name) },
          body: f,
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 401 && data.needLogin) { showLogin(); return; }
        if (!res.ok) { warn.push(`${f.name}: ${data.error || '올리지 못했어요'}`); continue; }
        ok++;
        if (!data.readable) warn.push(`${data.name}: 저장했지만 직원이 못 읽는 형식이에요. PDF로 올려 주세요`);
        else if (data.converting) warn.push(`${data.name}: 직원이 읽을 수 있게 변환하고 있어요 (잠시면 돼요)`);
      } catch { warn.push(`${f.name}: 마을 서버에 연결할 수 없어요`); }
    }
    msg.textContent = `${ok}개 올렸어요.` + (warn.length ? '\n' + warn.join('\n') : '');
    msg.style.whiteSpace = 'pre-line';
    $('matFile').value = '';
    loadMaterialList(bid);
  }

  function showSettings() {
    const st = state.settings;
    openModal('⚙ 설정', `
      <div class="settings-row"><label for="setMax">동시에 일하는 직원 수</label>
        <input type="number" id="setMax" min="1" max="5" value="${st.maxConcurrent}">
        <span class="note">구독 사용량을 아끼려면 1~2명을 권장해요.</span></div>
      <div class="settings-row"><label for="setFake">연습 모드(가짜 응답)</label>
        <input type="checkbox" id="setFake" ${st.fakeMode ? 'checked' : ''}>
        <span class="note">켜면 Claude를 부르지 않고 흉내만 내요. 화면 연습용.<br>(연습 팁: 할 일에 "질문"을 넣으면 막힘 상태, "오류"를 넣으면 오류 상태를 볼 수 있어요)</span></div>
      <div class="settings-row"><label for="setGoogle">구글 드라이브 읽기</label>
        <input type="checkbox" id="setGoogle" ${st.googleRead ? 'checked' : ''}>
        <span class="note">켜면 직원이 내 구글 드라이브·구글 문서를 <b>읽기만</b> 할 수 있어요. 만들기·고치기·공유·삭제는 막혀 있어요.</span></div>
      ${IS_REMOTE ? '' : `<div class="settings-row"><label for="setPath">claude 위치</label>
        <input type="text" id="setPath" value="${esc(st.claudePath)}" placeholder="비워 두면 자동으로 찾아요">
      </div>
      <p class="note">지금 찾은 claude: ${esc(st.claudeExe)} ${st.claudeFound ? '✅' : '(기본 위치에서 못 찾아 PATH의 claude를 써요)'}</p>`}
      <p><button class="pixel-btn primary" id="saveSettings">저장</button></p>
      ${IS_REMOTE ? '<p class="note">claude 위치와 휴대폰 접속 비밀번호는 PC에서만 바꿀 수 있어요.</p>' : `
      <hr>
      <h4>📱 휴대폰 접속</h4>
      <p class="note">휴대폰에서는 이 비밀번호로 로그인해요. 지금: ${st.remote.passwordSet ? `<b>설정됨</b> · 로그인된 기기 ${st.remote.devices}대` : '<b>아직 안 정했어요</b> (정하기 전에는 휴대폰 접속이 막혀 있어요)'}</p>
      <div class="settings-row"><label for="setPw">새 비밀번호 (8자 이상)</label>
        <input type="password" id="setPw" autocomplete="new-password"></div>
      <div class="settings-row"><label for="setPw2">한 번 더</label>
        <input type="password" id="setPw2" autocomplete="new-password"></div>
      <p class="bfolder"><button class="pixel-btn" id="savePw">비밀번호 저장</button>
        <button class="pixel-btn danger" id="logoutAll">모든 휴대폰 로그아웃</button></p>
      <p class="note">비밀번호를 바꾸면 이미 로그인한 휴대폰도 다시 로그인해야 해요. 휴대폰을 잃어버렸다면 "모든 휴대폰 로그아웃"을 누르세요.</p>`}`);
    $('saveSettings').addEventListener('click', async () => {
      try {
        const body = { maxConcurrent: $('setMax').value, fakeMode: $('setFake').checked, googleRead: $('setGoogle').checked };
        if (!IS_REMOTE) body.claudePath = $('setPath').value;
        await api('POST', '/api/settings', body);
        closeModal();
      } catch (err) { alertErr(err); }
    });
    if (!IS_REMOTE) {
      $('savePw').addEventListener('click', async () => {
        const a = $('setPw').value, b = $('setPw2').value;
        if (a.length < 8) return alert('비밀번호는 8자 이상으로 정해 주세요.');
        if (a !== b) return alert('두 비밀번호가 서로 달라요.');
        try { await api('POST', '/api/remote/password', { password: a }); alert('휴대폰 접속 비밀번호를 저장했어요.'); closeModal(); }
        catch (err) { alertErr(err); }
      });
      $('logoutAll').addEventListener('click', async () => {
        if (!confirm('로그인된 모든 휴대폰을 로그아웃할까요?')) return;
        try { await api('POST', '/api/remote/logout-all'); alert('모두 로그아웃했어요.'); closeModal(); }
        catch (err) { alertErr(err); }
      });
    }
  }

  // ───── 휴대폰 로그인 ─────
  let loginShown = false;
  function showLogin() {
    if (loginShown) return;
    loginShown = true;
    $('modalClose').hidden = true;
    openModal('🔒 픽셀 숲속 마을 로그인', `
      <p>PC의 마을 설정에서 정한 <b>휴대폰 접속 비밀번호</b>를 넣어 주세요.</p>
      <form id="loginForm">
        <input type="password" id="loginPw" autocomplete="current-password" style="width:100%;padding:8px;border:2px solid var(--line);font-size:16px">
        <div class="form-hint" id="loginErr" style="margin-top:6px"></div>
        <p><button class="pixel-btn primary" type="submit">들어가기</button></p>
      </form>`);
    $('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('loginPw').value }) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { $('loginErr').textContent = data.error || '로그인하지 못했어요.'; return; }
        location.reload();
      } catch { $('loginErr').textContent = '마을 서버에 연결할 수 없어요. PC가 켜져 있는지 확인해 주세요.'; }
    });
    setTimeout(() => $('loginPw').focus(), 0);
  }

  // ───── 휴대폰: 아래 서랍(채팅/보드) 전환 ─────
  function setSheet(which) {
    document.body.classList.toggle('sheet-board', which === 'board');
    document.querySelectorAll('#sheetTabs button').forEach((b) => b.classList.toggle('on', b.dataset.sheet === which));
  }

  // ───── 연결 ─────
  function connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => { $('connLost').hidden = true; };
    ws.onmessage = (ev) => {
      const data = JSON.parse(ev.data);
      if (data.type !== 'state') return;
      const assetsChanged = state && JSON.stringify(state.assets) !== JSON.stringify(data.assets);
      state = data;
      if (!window.Village.game) window.Village.start(state);
      render();
      if (assetsChanged) setTimeout(() => location.reload(), 300);
    };
    ws.onclose = async () => {
      // 로그인이 풀린 경우엔 다시 연결하지 않고 로그인 화면을 띄움
      try {
        const a = await fetch('/api/auth').then((r) => r.json());
        if (a.remote && !a.authed) return showLogin();
      } catch {}
      $('connLost').hidden = false;
      setTimeout(connect, 2000);
    };
  }

  function init() {
    // 건물 드롭다운은 처음 상태를 받은 뒤 채움
    const fillBuildings = () => {
      $('buildingSelect').innerHTML = state.buildings.map((b) => `<option value="${b.id}">${esc(b.name)} — ${esc(b.role)}</option>`).join('');
    };
    window.Village.onStaffClick = (id) => openStaff(id);
    window.Village.onMailboxClick = showMailbox;
    window.Village.onBuildingClick = showBuilding;

    $('chatClose').addEventListener('click', closeChat);
    $('chatForm').addEventListener('submit', submitChat);
    $('chatInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); submitChat(); }
    });
    $('taskSelect').addEventListener('change', (e) => { selectedTask = e.target.value || null; lastMsgKey = ''; render(); });
    $('materialsBtn').addEventListener('click', () => {
      // 보고 있는 일의 건물, 새 일이면 고른 건물의 자료를 엶
      const t = selectedTask && taskById(selectedTask);
      showMaterials(t ? t.building : $('buildingSelect').value);
    });
    $('newTaskBtn').addEventListener('click', () => { selectedTask = null; lastMsgKey = ''; render(); $('chatInput').focus(); });
    $('cancelTaskBtn').addEventListener('click', () => {
      const t = selectedTask && taskById(selectedTask);
      if (t && confirm('이 일을 취소할까요?')) api('POST', `/api/tasks/${t.id}/cancel`).catch(alertErr);
    });
    $('mailBtn').addEventListener('click', showMailbox);
    $('settingsBtn').addEventListener('click', showSettings);
    $('modalClose').addEventListener('click', closeModal);
    $('modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

    document.querySelectorAll('#sheetTabs button').forEach((b) => b.addEventListener('click', () => setSheet(b.dataset.sheet)));

    const load = () => fetch('/api/state').then(async (r) => {
      const s = await r.json();
      if (r.status === 401 && s.needLogin) { showLogin(); return; }
      state = s;
      fillBuildings();
      window.Village.start(state);
      render();
      connect();
    }).catch(() => { $('connLost').hidden = false; setTimeout(load, 2000); });
    load();
  }

  window.UI = { openStaff };
  init();
})();
