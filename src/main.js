// Browser entry: input, loop, DOM panels.
import { W, H, UPGRADES, MAX_BARS, fmt, fmtTime, stat } from './config.js';
import {
  createGame, step, buy, upgradeState, deployCost, checkDeploy, deploy, recall, setControl, setAuto, setActive,
  computeReachable, snapDeploy, suggestSpots, controlBar, getBar, zoneOf, progress, damage, barWidth, canOccupy, UPG,
} from './game.js';
import { createStore, serialize } from './save.js';
import { Renderer } from './render.js';
import { Sfx } from './audio.js';

const $ = s => document.querySelector(s);
const STEP = 1 / 60;
const SETTINGS_KEY = 'brick-frontier-settings';

// ---------- settings / storage ----------
const settings = { volume: 0.5, particles: 2, shake: 1, perf: false };
try { Object.assign(settings, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')); } catch {}
const saveSettings = () => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {} };

const store = createStore(() => window.localStorage);
let g;
{
  const r = store.load();
  g = r.game || createGame();
  if (r.error) setTimeout(() => toast(r.error, 8), 300);
}

const canvas = $('#scene');
const renderer = new Renderer(canvas, settings);
const sfx = new Sfx(settings);
const ui = { paused: false, perf: settings.perf, updateMs: 0, drawMs: 0, mapOpen: false, mapMode: 'view', selected: null, reach: null, spots: [], hover: null };

// ---------- toast ----------
let toastTimer = 0;
function toast(text, sec = 3) {
  const el = $('#toast');
  el.textContent = text; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), sec * 1000);
}

// ---------- input ----------
const input = { pointerX: null, pointerY: null, moved: false, keys: new Set(), hold: { fwd: false, back: false }, launch: false };
function buildInput() {
  const k = input.keys;
  const axis = (k.has('d') || k.has('ArrowRight') ? 1 : 0) - (k.has('a') || k.has('ArrowLeft') ? 1 : 0);
  const forward = (k.has('w') || k.has('ArrowUp') || input.hold.fwd ? 1 : 0) - (k.has('s') || k.has('ArrowDown') || input.hold.back ? 1 : 0);
  const targetX = !axis && input.pointerX != null ? renderer.screenToWorld(input.pointerX, 0).x : null;
  const touched = input.moved || !!axis || !!forward;
  return { targetX, axis, forward, launch: input.launch, touched };
}

function inMinimap(px, py) {
  const r = renderer.minimapRect;
  return r && px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
}
const local = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

canvas.addEventListener('pointermove', e => {
  const [x, y] = local(e);
  if (e.pointerType === 'mouse' || e.buttons || e.pointerType === 'touch') {
    if (inMinimap(x, y) && e.pointerType === 'mouse') return;
    input.pointerX = x; input.pointerY = y; input.moved = true;
  }
});
canvas.addEventListener('pointerdown', e => {
  sfx.unlock();
  const [x, y] = local(e);
  if (inMinimap(x, y)) { openMap('view'); return; }
  canvas.setPointerCapture?.(e.pointerId);
  input.pointerX = x; input.pointerY = y; input.moved = true;
  if (!g.started) input.launch = true;
});
canvas.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') input.moved = false; });

const KEYMAP = { ' ': 1, ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1, Tab: 1 };
window.addEventListener('keydown', e => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  if (document.querySelector('dialog[open]') && e.key !== 'm' && e.key !== 'M') return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (KEYMAP[k]) e.preventDefault();
  sfx.unlock();
  if (['w', 'a', 's', 'd', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k)) { input.keys.add(k); input.pointerX = null; }
  if (e.repeat) return;
  if (k === ' ') input.launch = true;
  else if (k === 'm') ui.mapOpen ? closeMap() : openMap('view');
  else if (k === 'p') togglePause();
  else if (k === 'q') toggleAutoControl();
  else if (k === 'e') { const b = controlBar(g); b.advance = !b.advance; toast('自動前進 ' + (b.advance ? 'ON' : 'OFF') + (g.lv.advance ? '' : '（未解放）')); refreshBars(true); }
  else if (k === 'Tab') cycleControl(e.shiftKey ? -1 : 1);
  else if (/^[1-8]$/.test(k)) { const b = g.bars[Number(k) - 1]; if (b) switchControl(b.id); }
});
window.addEventListener('keyup', e => input.keys.delete(e.key.length === 1 ? e.key.toLowerCase() : e.key));
window.addEventListener('blur', () => { input.keys.clear(); input.hold.fwd = input.hold.back = false; });
document.addEventListener('visibilitychange', () => { if (document.hidden) persist(); });
window.addEventListener('pagehide', persist);

for (const [id, key] of [['#fwdBtn', 'fwd'], ['#backBtn', 'back']]) {
  const el = $(id);
  el.addEventListener('pointerdown', e => { e.preventDefault(); el.setPointerCapture(e.pointerId); input.hold[key] = true; sfx.unlock(); });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(ev, () => { input.hold[key] = false; });
  el.addEventListener('contextmenu', e => e.preventDefault());
}
$('#autoBtn').onclick = toggleAutoControl;

function toggleAutoControl() {
  const b = controlBar(g);
  if (!g.lv.auto) { toast('自動追尾は未解放です（強化から購入）'); return; }
  setAuto(g, b.id, !b.auto);
  toast(`#${b.id} を${b.auto ? '自動' : '手動'}操作にしました`);
  refreshBars(true);
}
function switchControl(id) {
  if (!setControl(g, id)) return;
  const b = getBar(g, id);
  toast(`#${id} を操作中（${b.auto ? '自動。マウスを動かすと一時的に手動介入' : '手動'}）`);
  refreshBars(true);
}
function cycleControl(dir) {
  if (g.bars.length < 2) return;
  const i = g.bars.findIndex(b => b.id === g.control);
  switchControl(g.bars[(i + dir + g.bars.length) % g.bars.length].id);
}
function togglePause() {
  ui.paused = !ui.paused;
  $('#pauseBtn').firstChild.textContent = ui.paused ? '再開 ' : '一時停止 ';
  if (ui.paused) persist();
}
$('#pauseBtn').onclick = togglePause;

// ---------- persistence ----------
let saveClock = 0, saveWarned = false;
function persist() {
  if (!store.available) return;
  if (!store.save(g) && !saveWarned) { saveWarned = true; toast('保存に失敗しました（容量不足の可能性）', 6); }
}

// ---------- shop ----------
const GROUPS = [['ball', 'ボール'], ['bar', 'バー'], ['auto', '自動化'], ['special', '特殊弾']];
const shopEls = {};
function buildShop() {
  const root = $('#shop');
  root.textContent = '';
  for (const [gid, gname] of GROUPS) {
    const box = document.createElement('div'); box.className = 'group';
    const t = document.createElement('div'); t.className = 'group-title'; t.textContent = gname; box.append(t);
    for (const u of UPGRADES.filter(u => u.group === gid)) {
      const b = document.createElement('button'); b.className = 'up';
      b.innerHTML = '<span class="name"></span><span class="cost"></span><span class="fx"></span>';
      b.onclick = () => {
        const r = buy(g, u.id);
        if (r.ok) { sfx.play('buy'); if (u.id === 'auto') toast('自動追尾を解放。Q で手動/自動を切替、マウスを動かすと一時的に手動介入できます。', 6); refreshShop(); refreshBars(true); persist(); }
        else { sfx.play('error'); toast(r.reason); }
      };
      box.append(b);
      shopEls[u.id] = b;
    }
    root.append(box);
  }
}
const START_VISIBLE = new Set(['power', 'speed', 'width']);
function refreshShop() {
  for (const u of UPGRADES) {
    const el = shopEls[u.id], st = upgradeState(g, u.id), lv = g.lv[u.id];
    if (!g.revealed[u.id] && (START_VISIBLE.has(u.id) || lv > 0 || g.money >= st.cost * 0.5)) g.revealed[u.id] = true;
    el.hidden = !g.revealed[u.id];
    if (el.hidden) continue;
    const name = u.name + (u.max > 1 ? ` <span class="lv">Lv.${lv}${lv >= u.max ? ' (最大)' : ''}</span>` : '');
    const fx = st.state === 'max' ? u.fx(lv) : st.state === 'locked' ? st.reason : u.max > 1 ? `${u.fx(lv)} → ${u.fx(lv + 1)}` : u.fx(lv);
    const cost = st.state === 'max' ? '—' : fmt(st.cost);
    const key = name + '|' + fx + '|' + cost + '|' + st.state;
    if (el.dataset.key !== key) {
      el.dataset.key = key;
      el.children[0].innerHTML = name; el.children[1].textContent = cost; el.children[2].textContent = fx;
      el.classList.toggle('locked', st.state === 'locked');
    }
    el.disabled = st.state !== 'ok';
  }
  const dc = deployCost(g);
  const db = $('#deployBtn');
  db.disabled = !g.lv.auto || !isFinite(dc);
  db.textContent = !g.lv.auto ? '追加バー（自動追尾の解放後）' : isFinite(dc) ? `追加バーを配備…　${fmt(dc)}` : `追加バーは最大 ${MAX_BARS} 本です`;
}

// ---------- bars panel ----------
let barsKey = '';
function refreshBars(force) {
  const key = g.bars.map(b => [b.id, b.auto, b.advance, b.active, b.status, Math.floor(b.y), b.id === g.control].join()).join('|') + g.lv.auto + g.lv.advance;
  if (!force && key === barsKey) return;
  barsKey = key;
  $('#barCount').textContent = `${g.bars.length} / ${MAX_BARS}`;
  const root = $('#bars');
  root.textContent = '';
  for (const b of g.bars) {
    const el = document.createElement('div');
    el.className = 'bar' + (b.id === g.control ? ' ctl' : '');
    const warn = ['停滞', '作業完了', '停止中'].includes(b.status);
    el.innerHTML = `<div class="head"><span>#${b.id} ${b.main ? '主バー' : '追加バー'} · 深度 ${Math.floor(b.y)}</span><span class="st${warn ? ' warn' : ''}">${b.status}</span></div><div class="acts"></div>`;
    el.querySelector('.head').onclick = () => switchControl(b.id);
    const acts = el.querySelector('.acts');
    const add = (label, fn, on, title) => { const bt = document.createElement('button'); bt.textContent = label; if (on) bt.classList.add('on'); if (title) bt.title = title; bt.onclick = fn; acts.append(bt); return bt; };
    if (b.id !== g.control) add('操作', () => switchControl(b.id), false, 'このバーを画面に映して操作する');
    if (g.lv.auto) add(b.auto ? '自動' : '手動', () => { setAuto(g, b.id, !b.auto); refreshBars(true); }, b.auto, '自動追尾と手動操作を切替 (Q)');
    if (g.lv.advance) add(b.advance ? '前進ON' : '前進OFF', () => { b.advance = !b.advance; refreshBars(true); }, b.advance, '前方が片付いたら自動で前進 (E)');
    if (!b.main) {
      add(b.active ? '停止' : '再開', () => { setActive(g, b.id, !b.active); refreshBars(true); }, false, '停止中はボールを出さない');
      add('回収 +' + fmt(Math.floor(b.paid * 0.5)), () => { const r = recall(g, b.id); if (r.ok) { toast(`#${b.id} を回収（+${fmt(r.refund)}）`); refreshBars(true); persist(); } }, false, '配備費用の半分を返却して撤去');
    }
    if (b.status === '作業完了') { const p = document.createElement('div'); p.className = 'hint'; p.textContent = '周囲に壊せるブロックがありません。回収して別の場所に配備しましょう。'; el.append(p); }
    if (b.status === '停滞') { const p = document.createElement('div'); p.className = 'hint'; p.textContent = '硬いブロックで前進できません。威力を上げるか、別の場所へ。'; el.append(p); }
    root.append(el);
  }
  $('#autoBtn').textContent = '自動: ' + (controlBar(g).auto ? 'ON' : 'OFF');
}
$('#deployBtn').onclick = () => openMap('deploy');

// ---------- header / stats ----------
function refreshStats() {
  $('#money').textContent = fmt(g.money);
  $('#income').textContent = `+${fmt(g.stats.moneyRate)}/秒`;
  const p = progress(g);
  $('#progress').textContent = `${g.won ? 'クリア · ' : ''}コア ${Math.round(p.core * 100)}% · 破壊 ${(p.cleared * 100).toFixed(1)}% · 最深 ${Math.floor(g.stats.maxDepth)} / ${H} · ${fmtTime(g.time)}`;
  const m = g.stats.milestones;
  const rows = [
    ['破壊数', fmt(g.broken)], ['破壊/秒', g.stats.breakRate.toFixed(1) + `（最高 ${g.stats.peakBreakRate.toFixed(0)}）`],
    ['資源/秒', fmt(g.stats.moneyRate)], ['累計資源', fmt(g.earned)],
    ['1打の威力', fmt(damage(g))], ['ボール', `${g.balls.length} 個`],
    ['探索率', (p.seen * 100).toFixed(1) + '%'], ['全体破壊率', (p.cleared * 100).toFixed(2) + '%'],
  ];
  const ml = [['buy_auto', '自動追尾'], ['firstDeploy', '初配備'], ['depth75', '第1壁突破'], ['depth160', '第2壁突破'], ['coreHit', 'コア初撃'], ['win', 'コア破壊']];
  for (const [k, n] of ml) if (k in m) rows.push([n, fmtTime(m[k])]);
  if (!store.available) rows.push(['保存', '利用不可']);
  const html = rows.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('');
  const el = $('#stats');
  if (el.dataset.h !== html) { el.dataset.h = html; el.innerHTML = html; }
}

// ---------- map dialog ----------
const mapDlg = $('#mapDlg'), mapCanvas = $('#map'), mctx = mapCanvas.getContext('2d');
function openMap(mode) {
  ui.mapOpen = true;
  setMapMode(mode);
  if (!mapDlg.open) mapDlg.showModal();
  drawMap();
}
function closeMap() { ui.mapOpen = false; ui.hover = null; if (mapDlg.open) mapDlg.close(); }
mapDlg.addEventListener('close', () => { ui.mapOpen = false; });
$('#closeMap').onclick = closeMap;
$('#modeView').onclick = () => setMapMode('view');
$('#modeDeploy').onclick = () => setMapMode('deploy');
function setMapMode(mode) {
  ui.mapMode = mode;
  $('#modeView').classList.toggle('on', mode === 'view');
  $('#modeDeploy').classList.toggle('on', mode === 'deploy');
  $('#mapTitle').textContent = mode === 'deploy' ? '追加バーの配備' : '全体マップ';
  if (mode === 'deploy') {
    ui.reach = computeReachable(g);
    ui.spots = g.lv.auto ? suggestSpots(g, 3, ui.reach) : [];
    const c = deployCost(g);
    $('#mapHint').textContent = !g.lv.auto ? '自動追尾を解放すると配備できます。'
      : `費用 ${fmt(c)}。緑は通路が繋がった配備可能な空間、★は候補地点。${g.lv.remote ? '遠隔配備: 探索済みの空洞ならどこでも可。' : '繋がっていない空洞には「遠隔配備」が必要です。'}`;
  } else {
    $('#mapHint').textContent = 'バーをクリックで選択。白い輪がコア。枠は各バーの作業範囲。';
  }
  renderSel();
}
function mapPos(e) {
  const r = mapCanvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width * W, y: H - (e.clientY - r.top) / r.height * H };
}
mapCanvas.addEventListener('pointermove', e => { ui.hover = mapPos(e); updateMapInfo(); drawMap(); });
mapCanvas.addEventListener('pointerleave', () => { ui.hover = null; drawMap(); });
mapCanvas.addEventListener('click', e => {
  const p = mapPos(e);
  if (ui.mapMode === 'view') {
    let best = null, bd = 36;
    for (const b of g.bars) { const d = (b.x - p.x) ** 2 + (b.y - p.y) ** 2; if (d < bd) { bd = d; best = b; } }
    ui.selected = best ? best.id : null;
    renderSel(); drawMap();
    return;
  }
  const s = snapDeploy(g, p.x, p.y);
  if (!s) { sfx.play('error'); setInfo('バーを置ける空間がありません', true); return; }
  const r = deploy(g, s.x, s.y, ui.reach);
  if (!r.ok) { sfx.play('error'); setInfo(r.reason, true); return; }
  sfx.play('deploy');
  toast(`#${r.bar.id} を配備しました（深度 ${Math.floor(s.y)}）`);
  ui.selected = r.bar.id;
  refreshShop(); refreshBars(true); persist();
  setMapMode('view'); drawMap();
});
function setInfo(t, bad) { const el = $('#mapInfo'); el.textContent = t; el.classList.toggle('bad', !!bad); }
function updateMapInfo() {
  const p = ui.hover;
  if (!p) return;
  const cx = Math.floor(p.x), cy = Math.floor(p.y);
  if (ui.mapMode === 'deploy') {
    const s = snapDeploy(g, p.x, p.y);
    if (!s) { setInfo(g.seen[cy * W + cx] ? 'ここは埋まっています' : '未探索の場所です', true); return; }
    const c = checkDeploy(g, s.x, s.y, ui.reach);
    setInfo(c.ok ? `ここに配備（${fmt(c.cost)}）` : c.reason, !c.ok);
  } else {
    setInfo(`座標 ${cx}, ${cy}${g.seen[cy * W + cx] ? '' : '（未探索）'}`);
  }
}
function renderSel() {
  const box = $('#selBox');
  box.textContent = '';
  const b = ui.selected != null && getBar(g, ui.selected);
  if (!b || ui.mapMode !== 'view') return;
  const t = document.createElement('div');
  t.innerHTML = `<b>#${b.id}</b> ${b.main ? '主バー' : '追加バー'} · 深度 ${Math.floor(b.y)} · ${b.status} · 破壊 ${fmt(b.broken)}`;
  const row = document.createElement('div'); row.className = 'row'; row.style.display = 'flex'; row.style.gap = '6px'; row.style.flexWrap = 'wrap'; row.style.margin = '6px 0';
  const add = (label, fn) => { const bt = document.createElement('button'); bt.textContent = label; bt.onclick = fn; row.append(bt); };
  add('ここを操作', () => { switchControl(b.id); closeMap(); });
  if (!b.main) {
    add(b.active ? '停止' : '再開', () => { setActive(g, b.id, !b.active); refreshBars(true); renderSel(); });
    add('回収', () => { const r = recall(g, b.id); if (r.ok) { toast(`#${b.id} を回収（+${fmt(r.refund)}）`); ui.selected = null; refreshBars(true); renderSel(); drawMap(); } });
  }
  box.append(t, row);
}
function drawMap() {
  if (!ui.mapOpen) return;
  renderer.refreshMapImage(g, true);
  const cw = mapCanvas.width, ch = mapCanvas.height;
  mctx.fillStyle = '#0b1220'; mctx.fillRect(0, 0, cw, ch);
  renderer.drawOverview(mctx, g, 0, 0, cw, ch, { labels: true, selected: ui.selected });
  const kx = cw / W, ky = ch / H;
  if (ui.mapMode === 'deploy' && ui.reach) {
    mctx.fillStyle = 'rgba(90,240,150,.28)';
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!g.cells[i] && g.seen[i] && (ui.reach[i] || g.lv.remote)) mctx.fillRect(x * kx, (H - 1 - y) * ky, kx, ky);
    }
    mctx.fillStyle = '#ffe066'; mctx.font = '16px system-ui'; mctx.textAlign = 'center';
    for (const s of ui.spots) mctx.fillText('★', s.x * kx, (H - s.y) * ky + 6);
    if (ui.hover) {
      const s = snapDeploy(g, ui.hover.x, ui.hover.y);
      if (s) {
        const ok = checkDeploy(g, s.x, s.y, ui.reach).ok;
        const zw = stat.zoneW(g.lv.range), zh = stat.zoneH(g.lv.range);
        const x0 = Math.max(0, Math.min(W - zw, s.x - zw / 2));
        mctx.strokeStyle = ok ? '#5af096' : '#ff8a6b'; mctx.lineWidth = 2;
        mctx.strokeRect(x0 * kx, (H - Math.min(H, s.y + zh)) * ky, zw * kx, Math.min(zh, H - s.y) * ky);
        mctx.fillStyle = ok ? '#5af096' : '#ff8a6b';
        mctx.fillRect((s.x - barWidth(g) / 2) * kx, (H - s.y) * ky - 2, barWidth(g) * kx, 4);
      }
    }
  }
}

// ---------- settings ----------
const setDlg = $('#settingsDlg');
$('#settingsBtn').onclick = () => {
  $('#setVolume').value = settings.volume; $('#setParticles').value = settings.particles;
  $('#setShake').value = settings.shake; $('#setPerf').checked = settings.perf;
  $('#storageInfo').textContent = store.available ? '進行は自動保存されます（10秒ごと・一時停止時・ページを閉じる時）。' : 'このブラウザでは保存できません（プライベートモード等）。ページを閉じると進行は失われます。';
  setDlg.showModal();
};
$('#closeSettings').onclick = () => setDlg.close();
$('#setVolume').oninput = e => { settings.volume = Number(e.target.value); saveSettings(); sfx.unlock(); sfx.play('bounce'); };
$('#setParticles').onchange = e => { settings.particles = Number(e.target.value); saveSettings(); };
$('#setShake').onchange = e => { settings.shake = Number(e.target.value); saveSettings(); };
$('#setPerf').onchange = e => { settings.perf = ui.perf = e.target.checked; saveSettings(); };
$('#resetBtn').onclick = () => {
  if (!confirm('進行をすべて消して最初からやり直します。よろしいですか？')) return;
  store.reset();
  g = createGame();
  renderer.cam.ready = false; renderer.mapVersion = -1;
  buildShop(); refreshShop(); refreshBars(true);
  setDlg.close();
  toast('最初からやり直しました');
};
$('#exportBtn').onclick = () => {
  const blob = new Blob([serialize(g)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'brick-frontier-save.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

// ---------- loop ----------
buildShop(); refreshShop(); refreshBars(true); refreshStats();
if (!store.available) setTimeout(() => toast('このブラウザでは保存できません。進行はページを閉じると失われます。', 6), 600);

let last = performance.now(), acc = 0, uiClock = 0, mapClock = 0, lastForward = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const t0 = performance.now();
  if (!ui.paused) {
    acc += dt;
    let n = 0;
    while (acc >= STEP && n < 6) {
      step(g, STEP, buildInput());
      input.launch = false; input.moved = false;
      acc -= STEP; n++;
    }
    if (n === 6) acc = 0;
    saveClock += dt;
    if (saveClock > 10) { saveClock = 0; persist(); }
  }
  const t1 = performance.now();
  if (g.events.length) {
    renderer.consume(g, g.events); sfx.consume(g.events);
    for (const e of g.events) if (e.type === 'milestone') onMilestone(e.key);
    g.events.length = 0;
  }
  renderer.draw(g, dt, ui);
  const t2 = performance.now();
  ui.updateMs = ui.updateMs * 0.9 + (t1 - t0) * 0.1; ui.drawMs = ui.drawMs * 0.9 + (t2 - t1) * 0.1;
  if (buildInput().forward > 0) lastForward = g.time;
  uiClock += dt;
  if (uiClock > 0.2) {
    uiClock = 0; refreshShop(); refreshBars(); refreshStats();
    const b = controlBar(g);
    ui.hint = g.started && !ui.paused && (!b.auto || b.override > 0) && g.time - lastForward > 8 && canOccupy(g, b.x, b.y + 1.5)
      ? (matchMedia('(pointer: coarse)').matches ? '▲ 前進ボタンで先へ進めます' : 'W / ↑ で前へ進めます') : null;
  }
  mapClock += dt;
  if (ui.mapOpen && mapClock > 0.25) { mapClock = 0; drawMap(); }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

const MILESTONE_TEXT = {
  depth75: '第1の鋼壁を越えました', depth160: '第2の鋼壁を越えました', depth200: 'コアの間が近づいています',
  coreHit: 'コアに損傷を与えました', win: 'コアを破壊しました！残りの掃除は任意です。',
};
function onMilestone(key) {
  if (MILESTONE_TEXT[key]) toast(MILESTONE_TEXT[key], 4);
  if (key === 'win') persist();
}

// Debug hook for manual testing in the console.
window.__bf = { get g() { return g; }, step, persist, ui, renderer, store, buy, deploy, suggestSpots };
