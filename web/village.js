// 픽셀 숲속 마을 - 마을 화면 (Phaser 3)
// assets 폴더에 정해진 이름의 PNG가 있으면 그 그림을, 없으면 색 도형을 씀
(function () {
  'use strict';

  const W = 960, H = 600;
  const FONT = '"Malgun Gothic", "맑은 고딕", sans-serif';

  // 마을 배치
  // 위쪽 건물은 책상이 건물 아래에, 아래쪽 건물은 책상이 건물 위에 (모두 가운데 큰길을 바라봄)
  const BUILDING_POS = {
    school: { x: 170, y: 95, top: true },
    library: { x: 790, y: 95, top: true },
    pr: { x: 170, y: 505, top: false },
    support: { x: 790, y: 505, top: false },
  };
  const POND = { x: 480, y: 158, rx: 115, ry: 56 };
  const PIER_Y = 250;          // 낚시 벤치
  const ROAD_Y = 305;          // 가운데 큰길
  const MAILBOX = { x: 480, y: 445 };

  function deskSlots(bid) {
    const p = BUILDING_POS[bid];
    const dy = p.top ? p.y + 100 : p.y - 105;
    return [-72, -24, 24, 72].map((dx) => ({ x: p.x + dx, y: dy }));
  }
  const pierSlot = (i) => ({ x: 390 + i * 30, y: PIER_Y - 4 });
  const MAIL_SLOTS = [[-58, 4], [58, 4], [-88, 34], [88, 34], [-40, 56], [40, 56], [0, 76]];

  // 간단한 고정 난수 (매번 같은 배치)
  function rng(seed) { return () => ((seed = (seed * 16807) % 2147483647) / 2147483647); }

  const Village = {
    game: null,
    scene: null,
    state: null,
    assets: new Set(),
    selected: null,
    onStaffClick: () => {},
    onMailboxClick: () => {},
    onBuildingClick: () => {},

    start(state) {
      this.state = state;
      this.assets = new Set(state.assets || []);
      const self = this;
      this.game = new Phaser.Game({
        type: Phaser.AUTO,
        parent: 'village',
        width: W,
        height: H,
        pixelArt: true,
        backgroundColor: '#7fb24a',
        scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
        scene: {
          preload() { self.preload(this); },
          create() { self.create(this); },
          update(time, dt) { self.tick(time, dt); },
        },
      });
    },

    has(key) { return this.assets.has(key); },
    tex(key) { return 'asset:' + key; },

    preload(scene) {
      for (const a of this.assets) scene.load.image(this.tex(a), '/assets/' + a);
    },

    create(scene) {
      this.scene = scene;
      this.drawGround(scene);
      this.buildings = {};
      for (const b of this.state.buildings) this.buildings[b.id] = this.drawBuilding(scene, b);
      this.drawDesks(scene);
      this.drawPond(scene);
      this.drawMailbox(scene);
      this.drawTrees(scene);
      this.sprites = {};
      this.state.staff.forEach((s, i) => { this.sprites[s.id] = this.makeStaff(scene, s, i); });
      this.update(this.state);
    },

    // ───── 바닥·길 ─────
    drawGround(scene) {
      if (this.has('tiles/grass.png')) {
        scene.add.tileSprite(0, 0, W, H, this.tex('tiles/grass.png')).setOrigin(0).setDepth(-10);
      } else {
        const g = scene.add.graphics().setDepth(-10);
        g.fillStyle(0x7fb24a).fillRect(0, 0, W, H);
        const r = rng(7);
        for (let i = 0; i < 420; i++) {
          g.fillStyle(r() < 0.5 ? 0x6fa23f : 0x8fc25a);
          g.fillRect(Math.floor(r() * W / 4) * 4, Math.floor(r() * H / 4) * 4, 4, 4);
        }
        for (let i = 0; i < 40; i++) {
          g.fillStyle([0xffffff, 0xffd84d, 0xff9eb5][i % 3]);
          g.fillRect(Math.floor(r() * W / 4) * 4, Math.floor(r() * H / 4) * 4, 4, 4);
        }
      }
      const pathKey = 'tiles/path.png';
      const paths = [
        [100, ROAD_Y - 16, 760, 32],                                  // 가운데 큰길
        [150, 215, 40, ROAD_Y - 215], [770, 215, 40, ROAD_Y - 215],   // 위쪽 건물로
        [150, ROAD_Y, 40, 85], [770, ROAD_Y, 40, 85],                 // 아래쪽 건물로
        [462, PIER_Y + 10, 36, ROAD_Y - PIER_Y - 10],                 // 벤치→큰길
        [462, ROAD_Y, 36, MAILBOX.y - ROAD_Y],                        // 큰길→우체통
      ];
      for (const [x, y, w, h] of paths) {
        if (this.has(pathKey)) scene.add.tileSprite(x, y, w, h, this.tex(pathKey)).setOrigin(0).setDepth(-9);
        else {
          const g = scene.add.graphics().setDepth(-9);
          g.fillStyle(0xe6cf95).fillRect(x, y, w, h);
          g.fillStyle(0xd4b977);
          for (let i = 0; i < (w * h) / 300; i++) g.fillRect(x + ((i * 37) % w), y + ((i * 53) % h), 4, 4);
        }
      }
    },

    // ───── 건물 ─────
    drawBuilding(scene, b) {
      const p = BUILDING_POS[b.id];
      const c = scene.add.container(p.x, p.y).setDepth(p.y);
      const key = `buildings/${b.id}.png`;
      const windows = [];
      let glow = null;
      if (this.has(key)) {
        const img = scene.add.image(0, 0, this.tex(key));
        img.setScale(Math.min(210 / img.width, 150 / img.height));
        c.add(img);
        glow = scene.add.ellipse(0, 50, 190, 30, 0xffe066, 0.0);
        c.add(glow);
      } else {
        const g = scene.add.graphics();
        const col = b.color;
        const dark = Phaser.Display.Color.ValueToColor(col).darken(30).color;
        g.fillStyle(0x000000, 0.18).fillRect(-96, 58, 200, 10);         // 그림자
        g.fillStyle(0xf4e6c8).fillRect(-90, -20, 180, 80);               // 벽
        g.lineStyle(3, 0x3b2f24).strokeRect(-90, -20, 180, 80);
        g.fillStyle(col).fillTriangle(-104, -18, 104, -18, 0, -70);      // 지붕
        g.fillStyle(dark).fillRect(-104, -22, 208, 8);
        g.lineStyle(3, 0x3b2f24).strokeTriangle(-104, -18, 104, -18, 0, -70);
        g.fillStyle(0x8b5a2b).fillRect(-14, 22, 28, 38);                 // 문
        g.lineStyle(2, 0x3b2f24).strokeRect(-14, 22, 28, 38);
        g.fillStyle(0xffd84d).fillRect(6, 40, 4, 4);
        c.add(g);
        for (const [wx, wy] of [[-70, -6], [-42, -6], [26, -6], [54, -6], [-70, 24], [54, 24]]) {
          const win = scene.add.rectangle(wx + 8, wy + 8, 16, 16, 0x4a5a7a).setStrokeStyle(2, 0x3b2f24);
          windows.push(win);
          c.add(win);
        }
      }
      const label = scene.add.text(0, p.top ? -92 : 64, b.name, {
        fontFamily: FONT, fontSize: '13px', fontStyle: 'bold', color: '#fff8e6',
        backgroundColor: '#7d5332', padding: { x: 6, y: 2 }, resolution: 2,
      }).setOrigin(0.5, 0);
      c.add(label);
      c.setSize(220, 160);
      c.setInteractive({ useHandCursor: true });
      c.on('pointerdown', () => this.onBuildingClick(b.id));
      return { c, windows, glow, lit: false };
    },

    drawDesks(scene) {
      for (const bid of Object.keys(BUILDING_POS)) {
        for (const s of deskSlots(bid)) {
          if (this.has('tiles/desk.png')) {
            scene.add.image(s.x, s.y + 6, this.tex('tiles/desk.png')).setDepth(s.y + 6);
            continue;
          }
          const g = scene.add.graphics().setDepth(s.y + 6);
          g.fillStyle(0x000000, 0.15).fillRect(s.x - 18, s.y + 12, 38, 5);
          g.fillStyle(0xb07b4f).fillRect(s.x - 18, s.y - 2, 36, 14);
          g.lineStyle(2, 0x3b2f24).strokeRect(s.x - 18, s.y - 2, 36, 14);
          g.fillStyle(0x7d5332).fillRect(s.x - 16, s.y + 12, 4, 6).fillRect(s.x + 12, s.y + 12, 4, 6);
          g.fillStyle(0x3b4a5a).fillRect(s.x - 8, s.y - 6, 16, 6);       // 노트북
          g.fillStyle(0x9fd3ff).fillRect(s.x - 6, s.y - 5, 12, 3);
        }
      }
    },

    drawPond(scene) {
      if (this.has('tiles/pond.png')) {
        const img = scene.add.image(POND.x, POND.y, this.tex('tiles/pond.png')).setDepth(-5);
        img.setDisplaySize(POND.rx * 2 + 20, POND.ry * 2 + 20);
      } else {
        const g = scene.add.graphics().setDepth(-5);
        g.fillStyle(0xcdb57a).fillEllipse(POND.x, POND.y, POND.rx * 2 + 18, POND.ry * 2 + 16);
        g.fillStyle(0x4aa3d8).fillEllipse(POND.x, POND.y, POND.rx * 2, POND.ry * 2);
        g.fillStyle(0x6cc0ee).fillEllipse(POND.x - 20, POND.y - 12, POND.rx * 1.2, POND.ry * 0.8);
        g.fillStyle(0x5fae4a).fillEllipse(POND.x + 70, POND.y - 22, 22, 12);   // 연잎
        g.fillStyle(0x5fae4a).fillEllipse(POND.x - 76, POND.y + 18, 18, 10);
        g.fillStyle(0xff9eb5).fillRect(POND.x + 68, POND.y - 26, 4, 4);
      }
      this.ripples = [];
      for (let i = 0; i < 3; i++) {
        const r = scene.add.ellipse(POND.x - 40 + i * 40, POND.y + (i % 2) * 14, 18, 6).setStrokeStyle(2, 0xdaf1ff, 0.8).setDepth(-4);
        this.ripples.push(r);
      }
      // 낚시 벤치(길쭉한 나무 벤치)
      if (this.has('tiles/bench.png')) {
        const img = scene.add.image(480, PIER_Y + 10, this.tex('tiles/bench.png')).setDepth(PIER_Y + 12);
        img.setDisplaySize(230, 26);
      } else {
        const g = scene.add.graphics().setDepth(PIER_Y + 12);
        g.fillStyle(0x000000, 0.15).fillRect(366, PIER_Y + 18, 232, 5);
        g.fillStyle(0xb07b4f).fillRect(366, PIER_Y + 2, 228, 12);
        g.lineStyle(2, 0x3b2f24).strokeRect(366, PIER_Y + 2, 228, 12);
        g.fillStyle(0x7d5332);
        for (const x of [372, 470, 584]) g.fillRect(x, PIER_Y + 14, 6, 8);
      }
      scene.add.text(480, PIER_Y + 26, '낚시 벤치', { fontFamily: FONT, fontSize: '10px', color: '#3b2f24', resolution: 2 }).setOrigin(0.5, 0).setDepth(PIER_Y + 12);
    },

    drawMailbox(scene) {
      const c = scene.add.container(MAILBOX.x, MAILBOX.y).setDepth(MAILBOX.y + 10);
      if (this.has('tiles/mailbox.png')) {
        const img = scene.add.image(0, 0, this.tex('tiles/mailbox.png'));
        img.setScale(48 / Math.max(img.width, img.height) * 1.2);
        c.add(img);
      } else {
        const g = scene.add.graphics();
        g.fillStyle(0x000000, 0.18).fillEllipse(0, 22, 30, 8);
        g.fillStyle(0x7d5332).fillRect(-3, 0, 6, 22);
        g.fillStyle(0xd0584a).fillRoundedRect(-16, -22, 32, 24, 6);
        g.lineStyle(2, 0x3b2f24).strokeRoundedRect(-16, -22, 32, 24, 6);
        g.fillStyle(0x3b2f24).fillRect(-10, -12, 14, 3);
        c.add(g);
      }
      // 깃발 (회전 기준점이 아래쪽)
      const flag = scene.add.container(18, -6);
      const pole = scene.add.rectangle(0, -10, 3, 20, 0x3b2f24).setOrigin(0.5, 0.5);
      const cloth = scene.add.rectangle(6, -17, 10, 7, 0xffd84d).setStrokeStyle(1, 0x3b2f24);
      flag.add([pole, cloth]);
      c.add(flag);
      const label = scene.add.text(0, 26, '우체통', { fontFamily: FONT, fontSize: '11px', fontStyle: 'bold', color: '#fff8e6', backgroundColor: '#7d5332', padding: { x: 4, y: 1 }, resolution: 2 }).setOrigin(0.5, 0);
      const count = scene.add.text(-18, -30, '', { fontFamily: FONT, fontSize: '11px', fontStyle: 'bold', color: '#ffffff', backgroundColor: '#d0584a', padding: { x: 4, y: 1 }, resolution: 2 }).setOrigin(0.5);
      c.add([label, count]);
      c.setSize(60, 70);
      c.setInteractive({ useHandCursor: true });
      c.on('pointerdown', () => this.onMailboxClick());
      this.mailbox = { c, flag, count, up: false };
    },

    drawTrees(scene) {
      const spots = [[30, 230], [44, 380], [930, 230], [916, 380], [320, 60], [640, 60], [330, 250], [630, 250],
        [330, 400], [630, 400], [320, 560], [640, 560], [560, 575], [400, 575], [20, 590], [940, 590], [30, 30], [930, 30]];
      const r = rng(3);
      for (const [x, y] of spots) {
        if (this.has('tiles/tree.png')) { scene.add.image(x, y, this.tex('tiles/tree.png')).setDepth(y); continue; }
        const g = scene.add.graphics().setDepth(y);
        const s = 0.8 + r() * 0.5;
        g.fillStyle(0x000000, 0.18).fillEllipse(x, y + 16 * s, 34 * s, 9 * s);
        g.fillStyle(0x7d5332).fillRect(x - 4 * s, y, 8 * s, 16 * s);
        g.fillStyle(0x3f7a33).fillCircle(x, y - 10 * s, 18 * s);
        g.fillStyle(0x58a043).fillCircle(x - 5 * s, y - 15 * s, 11 * s);
        g.lineStyle(2, 0x2c4a22).strokeCircle(x, y - 10 * s, 18 * s);
      }
    },

    // ───── 직원 ─────
    makeStaff(scene, s, index) {
      const start = pierSlot(index);
      const c = scene.add.container(start.x, start.y).setDepth(start.y);
      const ring = scene.add.ellipse(0, 13, 30, 10).setStrokeStyle(2, 0xffe066).setVisible(false);
      const shadow = scene.add.ellipse(0, 13, 22, 7, 0x000000, 0.25);
      const body = scene.add.container(0, 0);
      const key = `characters/${s.id}.png`;
      if (this.has(key)) {
        const img = scene.add.image(0, -4, this.tex(key)).setOrigin(0.5, 0.75);
        img.setScale(36 / Math.max(img.width, img.height));
        body.add(img);
      } else {
        const g = scene.add.graphics();
        const dark = Phaser.Display.Color.ValueToColor(s.color).darken(25).color;
        g.fillStyle(s.color).fillRect(-8, -4, 16, 14);                   // 몸
        g.lineStyle(2, 0x3b2f24).strokeRect(-8, -4, 16, 14);
        g.fillStyle(0x3b2f24).fillRect(-6, 10, 4, 3).fillRect(2, 10, 4, 3); // 발
        g.fillStyle(0xf5d0a9).fillRect(-9, -21, 18, 17);                 // 얼굴
        g.lineStyle(2, 0x3b2f24).strokeRect(-9, -21, 18, 17);
        g.fillStyle(dark).fillRect(-10, -24, 20, 7);                     // 머리/모자
        g.fillStyle(dark).fillRect(-10, -24, 4, 12);
        g.fillStyle(0x3b2f24).fillRect(-5, -13, 3, 3).fillRect(3, -13, 3, 3); // 눈
        g.fillStyle(0xf29a9a).fillRect(-7, -9, 3, 2).fillRect(5, -9, 3, 2);   // 볼
        body.add(g);
      }
      const name = scene.add.text(0, -38, s.name, {
        fontFamily: FONT, fontSize: '10px', fontStyle: 'bold', color: '#3b2f24',
        backgroundColor: '#fdf6e3', padding: { x: 3, y: 1 }, resolution: 2,
      }).setOrigin(0.5, 1);

      // 상태 표시물
      const rod = scene.add.graphics();                // 낚싯대 (대기)
      const bobber = scene.add.circle(14, -46, 3, 0xd0584a).setStrokeStyle(1, 0xffffff);
      const letter = scene.add.container(12, -2);      // 편지 (완료)
      const lg = scene.add.graphics();
      lg.fillStyle(0xffffff).fillRect(-7, -5, 14, 10);
      lg.lineStyle(1.5, 0x3b2f24).strokeRect(-7, -5, 14, 10);
      lg.lineBetween(-7, -5, 0, 1); lg.lineBetween(7, -5, 0, 1);
      lg.fillStyle(0xd0584a).fillRect(-1, -1, 3, 3);
      letter.add(lg);
      const question = scene.add.text(14, -50, '?', {
        fontFamily: FONT, fontSize: '16px', fontStyle: 'bold', color: '#d0584a',
        backgroundColor: '#fff3c4', padding: { x: 4, y: 0 }, resolution: 2,
      }).setOrigin(0.5);
      const typing = scene.add.text(0, -54, '', {
        fontFamily: FONT, fontSize: '10px', fontStyle: 'bold', color: '#7d5332',
        backgroundColor: '#ffffffcc', padding: { x: 3, y: 0 }, resolution: 2,
      }).setOrigin(0.5);

      c.add([ring, shadow, rod, bobber, body, letter, name, question, typing]);
      c.setSize(46, 60); // 휴대폰에서도 누르기 쉽게 실제 그림보다 조금 넓게
      c.setInteractive({ useHandCursor: true });
      c.on('pointerdown', () => this.onStaffClick(s.id));
      c.on('pointerover', () => name.setBackgroundColor('#ffe066'));
      c.on('pointerout', () => name.setBackgroundColor('#fdf6e3'));

      return {
        s, index, c, body, ring, rod, bobber, letter, question, typing, name,
        state: 'idle', path: [], target: { ...start }, phase: Math.random() * 6,
      };
    },

    // 서버 상태가 바뀔 때마다 호출
    update(state) {
      this.state = state;
      if (!this.scene) return;
      const tasks = state.tasks || [];

      // 건물 불빛
      const litSet = new Set(state.staff.filter((s) => s.view.state === 'working' && s.view.building).map((s) => s.view.building));
      for (const [bid, b] of Object.entries(this.buildings)) {
        const lit = litSet.has(bid);
        b.lit = lit;
        for (const w of b.windows) w.setFillStyle(lit ? 0xffe066 : 0x4a5a7a);
        if (b.glow) b.glow.setFillStyle(0xffe066, lit ? 0.45 : 0);
      }

      // 우체통 깃발
      const unread = tasks.filter((t) => t.status === 'done' && !t.read).length;
      this.mailbox.up = unread > 0;
      this.mailbox.flag.setRotation(unread > 0 ? 0 : Math.PI / 2);
      this.mailbox.count.setText(unread > 0 ? String(unread) : '').setVisible(unread > 0);

      // 직원 위치
      const deskUse = {};
      let mailIdx = 0;
      state.staff.forEach((s, i) => {
        const sp = this.sprites[s.id];
        if (!sp) return;
        const v = s.view;
        let target;
        if ((v.state === 'working' || v.state === 'blocked') && v.building && BUILDING_POS[v.building]) {
          const n = deskUse[v.building] = (deskUse[v.building] || 0) + 1;
          const slot = deskSlots(v.building)[(n - 1) % 4];
          target = { x: slot.x + (n > 4 ? 10 : 0), y: slot.y - 14 };
        } else if (v.state === 'done') {
          const [dx, dy] = MAIL_SLOTS[mailIdx++ % MAIL_SLOTS.length];
          target = { x: MAILBOX.x + dx, y: MAILBOX.y + dy };
        } else {
          target = pierSlot(i);
        }
        sp.state = v.state;
        if (target.x !== sp.target.x || target.y !== sp.target.y) {
          sp.target = target;
          // 큰길로 나와서 → 큰길 따라 걷고 → 목적지로 (연못·건물을 피해서)
          sp.path = [{ x: sp.c.x, y: ROAD_Y }, { x: target.x, y: ROAD_Y }, { x: target.x, y: target.y }];
        }
        sp.ring.setVisible(this.selected === s.id);
      });
    },

    select(id) {
      this.selected = id;
      if (this.sprites) for (const [sid, sp] of Object.entries(this.sprites)) sp.ring.setVisible(sid === id);
    },

    tick(time, dt) {
      if (!this.sprites) return;
      const t = time / 1000;
      this.ripples.forEach((r, i) => {
        const k = ((t * 0.5 + i / 3) % 1);
        r.setScale(1 + k * 1.6).setAlpha(1 - k);
      });
      for (const sp of Object.values(this.sprites)) {
        const walking = sp.path.length > 0;
        if (walking) {
          const p = sp.path[0];
          const dx = p.x - sp.c.x, dy = p.y - sp.c.y;
          const d = Math.hypot(dx, dy);
          const step = 110 * dt / 1000;
          if (d <= step) { sp.c.setPosition(p.x, p.y); sp.path.shift(); }
          else sp.c.setPosition(sp.c.x + dx / d * step, sp.c.y + dy / d * step);
          sp.c.setDepth(sp.c.y);
          if (dx < -1) sp.body.setScale(-1, 1); else if (dx > 1) sp.body.setScale(1, 1);
        }
        const st = walking ? 'walking' : sp.state;
        const ph = t * 6 + sp.phase;

        sp.body.y = 0; sp.body.rotation = 0;
        if (st === 'walking') sp.body.y = -Math.abs(Math.sin(ph * 1.6)) * 3;
        if (st === 'working') sp.body.y = Math.sin(ph * 3) > 0.3 ? -1 : 0;
        if (st === 'blocked') sp.body.rotation = Math.sin(ph * 1.2) * 0.12;
        if (st === 'done') sp.body.y = -Math.abs(Math.sin(ph * 0.8)) * 2;

        // 대기: 낚시
        const fishing = st === 'idle';
        sp.rod.setVisible(fishing); sp.bobber.setVisible(fishing);
        if (fishing) {
          sp.rod.clear();
          sp.rod.lineStyle(2, 0x7d5332).lineBetween(6, 0, 12, -26);
          const by = -44 + Math.sin(ph * 0.7) * 2;
          sp.rod.lineStyle(1, 0xffffff, 0.8).lineBetween(12, -26, 14, by);
          sp.bobber.setPosition(14, by);
          sp.body.setScale(1, 1);
        }
        // 작업 중: 타이핑 표시
        sp.typing.setVisible(st === 'working');
        if (st === 'working') sp.typing.setText('⌨ ' + '.'.repeat(1 + (Math.floor(t * 3 + sp.phase) % 3)));
        // 완료: 편지
        sp.letter.setVisible(st === 'done');
        if (st === 'done') sp.letter.y = -4 + Math.sin(ph) * 1.5;
        // 막힘: 물음표
        sp.question.setVisible(st === 'blocked');
        if (st === 'blocked') sp.question.y = -52 + Math.sin(ph * 1.5) * 2;
        // 이름표는 작업 표시와 겹치지 않게
        sp.name.y = -27;
        if (st === 'working') sp.typing.y = -50 + (sp.body.y || 0);
      }
      if (this.mailbox.up) this.mailbox.flag.rotation = Math.sin(t * 4) * 0.08;
    },
  };

  window.Village = Village;
})();
