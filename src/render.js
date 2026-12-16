// Canvas renderer. Reads game state, never mutates game rules.
import { W, H, N, T, CELL, CORE, hpFor } from './config.js';
import { zoneOf, barWidth, BALL_R, controlBar } from './game.js';
import { CAVES } from './world.js';

const BG = '#0b1220', FOG = '#060a12', GRID = '#121d2e';
const hexToRgb = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const TYPE_RGB = CELL.map(c => hexToRgb(c.color));
const lerp = (a, b, k) => a + (b - a) * k;

export const PARTICLE_LIMITS = [0, 200, 600];

export class Renderer {
  constructor(canvas, settings) {
    this.c = canvas; this.ctx = canvas.getContext('2d'); this.settings = settings;
    this.cam = { x: 60, yb: 2, scale: 24, ready: false };
    this.w = 0; this.h = 0;
    this.particles = []; this.rings = []; this.floaters = [];
    this.shake = 0; this.flash = 0; this.banner = null;
    this.map = document.createElement('canvas'); this.map.width = W; this.map.height = H;
    this.mapCtx = this.map.getContext('2d');
    this.mapImg = this.mapCtx.createImageData(W, H);
    this.mapVersion = -1; this.mapT = 0;
    this.minimapRect = null;
    this.floaterT = 0;
    // Large caverns are known from a rough survey and shown faintly in the fog; hidden rooms are not.
    this.survey = new Uint8Array(N);
    for (const [cx, cy, rx, ry] of CAVES) for (let y = Math.max(0, cy - ry); y <= Math.min(H - 1, cy + ry); y++) for (let x = Math.max(0, cx - rx); x <= Math.min(W - 1, cx + rx); x++) {
      if (((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 < 0.9) this.survey[y * W + x] = 1;
    }
    this.fps = 60;
  }

  resize() {
    const r = this.c.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = r.width; this.h = r.height;
    const cw = Math.round(r.width * dpr), ch = Math.round(r.height * dpr);
    if (this.c.width !== cw || this.c.height !== ch) { this.c.width = cw; this.c.height = ch; }
    this.dpr = dpr;
  }

  sx(x) { return this.w / 2 + (x - this.cam.x) * this.cam.scale; }
  sy(y) { return this.h - (y - this.cam.yb) * this.cam.scale; }
  screenToWorld(px, py) { return { x: this.cam.x + (px - this.w / 2) / this.cam.scale, y: this.cam.yb + (this.h - py) / this.cam.scale }; }

  updateCamera(g, dt) {
    const bar = controlBar(g), z = zoneOf(g, bar);
    const scale = Math.max(4, Math.min(this.w / (z.w + 3), this.h / (z.h + 4.5)));
    const tx = (z.x0 + z.x1) / 2, tyb = bar.y - 2.2;
    const k = this.cam.ready ? 1 - Math.exp(-dt * 7) : 1;
    this.cam.x = lerp(this.cam.x, tx, k); this.cam.yb = lerp(this.cam.yb, tyb, k);
    this.cam.scale = lerp(this.cam.scale, scale, this.cam.ready ? 1 - Math.exp(-dt * 4) : 1);
    this.cam.ready = true;
  }

  // ---------- events -> effects ----------
  consume(g, events) {
    const level = this.settings.particles, limit = PARTICLE_LIMITS[level];
    for (const e of events) {
      if (e.type === 'break') {
        if (level) {
          const n = level === 2 ? 5 : 2, [r, gg, b] = TYPE_RGB[e.t];
          for (let i = 0; i < n && this.particles.length < limit; i++) {
            const a = Math.random() * Math.PI * 2, s = 1.5 + Math.random() * 4;
            this.particles.push({ x: e.x + 0.5, y: e.y + 0.5, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.5 + Math.random() * 0.4, max: 0.9, c: `rgb(${r},${gg},${b})` });
          }
        }
        if ((e.t === T.GEM || (e.t === T.ORE && this.floaterT <= 0)) && this.floaters.length < 14 && (this.floaterT = 0.15, true)) this.floaters.push({ x: e.x + 0.5, y: e.y + 0.5, text: '+' + fmtShort(e.value), life: 1.1, c: e.t === T.GEM ? '#5df0c4' : '#f0cf55' });
      } else if (e.type === 'tnt') {
        if (this.rings.length < 60) this.rings.push({ x: e.x + 0.5, y: e.y + 0.5, r: 0.5, max: 2.6, life: 0.35, c: '#ff8a5c' });
        this.shake = Math.min(1, this.shake + 0.12);
      } else if (e.type === 'blast') {
        if (level && this.rings.length < 30) this.rings.push({ x: e.x + 0.5, y: e.y + 0.5, r: 0.3, max: e.r + 0.6, life: 0.2, c: '#ffd27a' });
      } else if (e.type === 'win') {
        this.flash = 1; this.shake = 1; this.banner = { text: 'コア破壊！', sub: '残りの掃除は任意です。全体マップで進捗を確認できます。', life: 7 };
      } else if (e.type === 'cavity') {
        if (this.floaters.length < 40) this.floaters.push({ x: e.x + 0.5, y: e.y + 0.5, text: '空洞を発見', life: 1.8, c: '#9fd4ff' });
      }
    }
  }

  tickEffects(dt) {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy -= 9 * dt;
      if (p.life <= 0) { this.particles[i] = this.particles[this.particles.length - 1]; this.particles.pop(); }
    }
    for (let i = this.rings.length - 1; i >= 0; i--) { const r = this.rings[i]; r.life -= dt; r.r = lerp(r.r, r.max, 1 - Math.exp(-dt * 18)); if (r.life <= 0) this.rings.splice(i, 1); }
    for (let i = this.floaters.length - 1; i >= 0; i--) { const f = this.floaters[i]; f.life -= dt; f.y += dt * 1.2; if (f.life <= 0) this.floaters.splice(i, 1); }
    this.floaterT -= dt;
    this.shake = Math.max(0, this.shake - dt * 2.5);
    this.flash = Math.max(0, this.flash - dt * 1.5);
    if (this.banner) { this.banner.life -= dt; if (this.banner.life <= 0) this.banner = null; }
  }

  // ---------- overview image (minimap + full map) ----------
  refreshMapImage(g, force) {
    if (!force && this.mapVersion === g.mapVersion) return;
    this.mapVersion = g.mapVersion;
    const d = this.mapImg.data;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, o = ((H - 1 - y) * W + x) * 4, t = g.cells[i];
      let r, gg, b;
      if (!g.seen[i]) { r = 22; gg = 28; b = 40; if (this.survey[i]) { r = 14; gg = 19; b = 30; } }
      else if (!t) { r = 15; gg = 24; b = 40; }
      else { [r, gg, b] = TYPE_RGB[t]; }
      d[o] = r; d[o + 1] = gg; d[o + 2] = b; d[o + 3] = 255;
    }
    // The core is always marked so the goal is never hidden.
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = CORE.cx + dx, y = CORE.cy + dy, o = ((H - 1 - y) * W + x) * 4;
      if (g.cells[y * W + x]) { d[o] = 255; d[o + 1] = 255; d[o + 2] = 255; }
    }
    this.mapCtx.putImageData(this.mapImg, 0, 0);
  }

  drawOverview(ctx, g, x, y, w, h, o = {}) {
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.map, x, y, w, h);
    const kx = w / W, ky = h / H;
    const wx = v => x + v * kx, wy = v => y + (H - v) * ky;
    for (const bar of g.bars) {
      const z = zoneOf(g, bar), ctl = bar.id === g.control, sel = o.selected === bar.id;
      ctx.strokeStyle = ctl ? '#70e4d0' : bar.active ? '#a6a0ff' : '#667';
      ctx.lineWidth = sel ? 2 : 1;
      ctx.strokeRect(wx(z.x0), wy(z.y1), z.w * kx, (z.y1 - bar.y) * ky);
      ctx.fillStyle = ctl ? '#70e4d0' : '#c8b8ff';
      const bw = Math.max(4, barWidth(g) * kx);
      ctx.fillRect(wx(bar.x) - bw / 2, wy(bar.y) - 1.5, bw, 3);
      if (o.labels) { ctx.fillStyle = '#fff'; ctx.font = '11px system-ui'; ctx.textAlign = 'center'; ctx.fillText(String(bar.id), wx(bar.x), wy(bar.y) + 13); }
    }
    if (g.coreLeft > 0) {
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 250);
      ctx.strokeStyle = `rgba(255,255,255,${0.5 + pulse * 0.5})`; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(wx(CORE.cx + 0.5), wy(CORE.cy + 0.5), 4 + pulse * 3, 0, Math.PI * 2); ctx.stroke();
    }
    if (o.camera) {
      const tl = this.screenToWorld(0, 0), br = this.screenToWorld(this.w, this.h);
      ctx.strokeStyle = '#ffffff55'; ctx.lineWidth = 1;
      ctx.strokeRect(wx(tl.x), wy(tl.y), (br.x - tl.x) * kx, (tl.y - br.y) * ky);
    }
    ctx.restore();
  }

  // ---------- main draw ----------
  draw(g, dt, ui) {
    this.resize();
    if (!this.w || !this.h) return;
    this.fps = lerp(this.fps, 1 / Math.max(dt, 1e-3), 0.05);
    this.updateCamera(g, dt);
    this.tickEffects(dt);
    this.mapT -= dt;
    if (this.mapT <= 0) { this.mapT = 0.25; this.refreshMapImage(g); }

    const ctx = this.ctx, w = this.w, h = this.h, s = this.cam.scale;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = BG; ctx.fillRect(0, 0, w, h);
    ctx.save();
    const shakeAmp = this.shake * this.shake * this.settings.shake * 7;
    if (shakeAmp > 0.1) ctx.translate((Math.random() - 0.5) * shakeAmp, (Math.random() - 0.5) * shakeAmp);

    const tl = this.screenToWorld(0, 0), br = this.screenToWorld(w, h);
    const x0 = Math.max(0, Math.floor(tl.x) - 1), x1 = Math.min(W, Math.ceil(br.x) + 1);
    const y0 = Math.max(0, Math.floor(br.y) - 1), y1 = Math.min(H, Math.ceil(tl.y) + 1);

    // map bounds
    ctx.fillStyle = '#04070d';
    if (this.sx(0) > 0) ctx.fillRect(0, 0, this.sx(0), h);
    if (this.sx(W) < w) ctx.fillRect(this.sx(W), 0, w - this.sx(W), h);
    if (this.sy(0) < h) ctx.fillRect(0, this.sy(0), w, h - this.sy(0));

    if (s >= 10) {
      ctx.strokeStyle = GRID; ctx.lineWidth = 1; ctx.beginPath();
      for (let x = x0; x <= x1; x++) { const px = Math.round(this.sx(x)) + 0.5; ctx.moveTo(px, this.sy(y1)); ctx.lineTo(px, this.sy(y0)); }
      for (let y = y0; y <= y1; y++) { const py = Math.round(this.sy(y)) + 0.5; ctx.moveTo(this.sx(x0), py); ctx.lineTo(this.sx(x1), py); }
      ctx.stroke();
    }

    const pad = s >= 8 ? 1 : 0, detail = s >= 12, now = performance.now();
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = y * W + x, t = g.cells[i];
      const px = this.sx(x), py = this.sy(y + 1);
      if (!g.seen[i]) { ctx.fillStyle = FOG; ctx.fillRect(px, py, s + 0.5, s + 0.5); continue; }
      if (!t) continue;
      ctx.fillStyle = CELL[t].color;
      ctx.fillRect(px + pad, py + pad, s - pad * 2, s - pad * 2);
      const ratio = g.hp[i] / hpFor(t, y);
      if (ratio < 0.999) { ctx.fillStyle = `rgba(5,9,18,${0.65 * (1 - Math.max(0, ratio))})`; ctx.fillRect(px + pad, py + pad, s - pad * 2, s - pad * 2); }
      if (!detail) continue;
      ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.fillRect(px + 2, py + 2, s - 4, Math.max(1, s * 0.1));
      if (t === T.HARD) { ctx.strokeStyle = 'rgba(40,20,5,.6)'; ctx.lineWidth = 2; ctx.strokeRect(px + 3, py + 3, s - 6, s - 6); }
      else if (t === T.TNT) { ctx.fillStyle = '#3a0d0d'; ctx.beginPath(); ctx.arc(px + s / 2, py + s / 2, s * 0.18, 0, 7); ctx.fill(); }
      else if (t === T.ORE || t === T.GEM) { ctx.fillStyle = '#fffbe0'; const c = s / 2; ctx.beginPath(); ctx.moveTo(px + c, py + s * 0.25); ctx.lineTo(px + s * 0.72, py + c); ctx.lineTo(px + c, py + s * 0.75); ctx.lineTo(px + s * 0.28, py + c); ctx.fill(); }
      else if (t === T.CORE) { const p = 0.5 + 0.5 * Math.sin(now / 200); ctx.fillStyle = `rgba(255,80,140,${0.4 + p * 0.5})`; ctx.fillRect(px + s * 0.25, py + s * 0.25, s * 0.5, s * 0.5); }
      if ((t === T.CORE || t === T.HARD || t === T.GEM) && ratio < 0.999 && s >= 14) {
        ctx.fillStyle = '#000a'; ctx.fillRect(px + 2, py + s - 5, s - 4, 3);
        ctx.fillStyle = '#7ce3ce'; ctx.fillRect(px + 2, py + s - 5, (s - 4) * Math.max(0, ratio), 3);
      }
    }

    // zones
    for (const bar of g.bars) {
      const z = zoneOf(g, bar), ctl = bar.id === g.control;
      ctx.strokeStyle = ctl ? 'rgba(112,228,208,.55)' : 'rgba(166,160,255,.35)';
      ctx.setLineDash(ctl ? [] : [6, 5]); ctx.lineWidth = ctl ? 2 : 1;
      ctx.strokeRect(this.sx(z.x0), this.sy(z.y1), z.w * s, (z.y1 - bar.y) * s);
    }
    ctx.setLineDash([]);
    { // dim outside the controlled zone
      const z = zoneOf(g, controlBar(g));
      ctx.fillStyle = 'rgba(2,5,10,.35)';
      const zx0 = this.sx(z.x0), zx1 = this.sx(z.x1), zy1 = this.sy(z.y1);
      ctx.fillRect(0, 0, w, Math.max(0, zy1));
      ctx.fillRect(0, zy1, Math.max(0, zx0), h); ctx.fillRect(zx1, zy1, w - zx1, h);
    }

    // bars
    const bw = barWidth(g);
    for (const bar of g.bars) {
      const ctl = bar.id === g.control;
      const col = !bar.active ? '#5b6470' : ctl ? (bar.auto && bar.override <= 0 ? '#9ff0e2' : '#70e4d0') : '#a6a0ff';
      const bx = this.sx(bar.x - bw / 2), by = this.sy(bar.y);
      ctx.shadowColor = col; ctx.shadowBlur = this.settings.particles ? 10 : 0;
      ctx.fillStyle = col; ctx.fillRect(bx, by - Math.max(3, s * 0.14), bw * s, Math.max(6, s * 0.28));
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#0b1220'; ctx.fillRect(this.sx(bar.x) - Math.max(2, s * 0.6), by - 1, Math.max(4, s * 1.2), 2);
      if (s >= 8) {
        ctx.fillStyle = '#e6edf7'; ctx.font = `${Math.max(10, Math.min(13, s * 0.5))}px system-ui`; ctx.textAlign = 'center';
        ctx.fillText(`#${bar.id} ${bar.status}`, this.sx(bar.x), by + Math.max(16, s * 0.75));
      }
    }

    // balls
    const br0 = Math.max(2.5, BALL_R * s);
    for (const b of g.balls) {
      const px = this.sx(b.x), py = this.sy(b.y);
      if (px < -10 || px > w + 10 || py < -10 || py > h + 10) continue;
      ctx.fillStyle = b.shard ? '#ffb36b' : '#fff3b0';
      ctx.beginPath(); ctx.arc(px, py, b.shard ? br0 * 0.75 : br0, 0, Math.PI * 2); ctx.fill();
    }

    // effects
    for (const p of this.particles) { ctx.globalAlpha = Math.max(0, p.life / p.max); ctx.fillStyle = p.c; const ps = Math.max(1.5, s * 0.12); ctx.fillRect(this.sx(p.x) - ps / 2, this.sy(p.y) - ps / 2, ps, ps); }
    ctx.globalAlpha = 1;
    for (const r of this.rings) { ctx.strokeStyle = r.c; ctx.globalAlpha = Math.max(0, r.life * 3); ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(this.sx(r.x), this.sy(r.y), r.r * s, 0, Math.PI * 2); ctx.stroke(); }
    ctx.globalAlpha = 1;
    ctx.font = 'bold 13px system-ui'; ctx.textAlign = 'center';
    for (const f of this.floaters) { ctx.globalAlpha = Math.min(1, f.life * 2); ctx.fillStyle = f.c; ctx.fillText(f.text, this.sx(f.x), this.sy(f.y)); }
    ctx.globalAlpha = 1;
    ctx.restore();

    this.drawIndicators(g);
    this.drawMinimap(g);
    this.drawHud(g, ui);
    if (this.flash > 0) { ctx.fillStyle = `rgba(255,255,255,${this.flash * 0.5})`; ctx.fillRect(0, 0, w, h); }
  }

  drawIndicators(g) {
    const ctx = this.ctx, w = this.w, h = this.h;
    const targets = g.bars.filter(b => b.id !== g.control).map(b => ({ x: b.x, y: b.y, label: '#' + b.id, c: '#c8b8ff' }));
    if (g.coreLeft > 0) targets.push({ x: CORE.cx + 0.5, y: CORE.cy + 0.5, label: 'コア', c: '#ffffff', core: true });
    const m = 22, cx = w / 2, cy = h / 2, placed = [];
    for (const t of targets.reverse()) {
      const px = this.sx(t.x), py = this.sy(t.y);
      if (px >= 0 && px <= w && py >= 0 && py <= h) continue;
      const dx = px - cx, dy = py - cy;
      const k = Math.min((w / 2 - m) / Math.abs(dx || 1e-6), (h / 2 - m) / Math.abs(dy || 1e-6));
      const ex = cx + dx * k, ey = cy + dy * k, a = Math.atan2(dy, dx);
      ctx.save(); ctx.translate(ex, ey); ctx.rotate(a);
      ctx.fillStyle = t.c; ctx.globalAlpha = 0.85;
      ctx.beginPath(); ctx.moveTo(10, 0); ctx.lineTo(-6, -7); ctx.lineTo(-6, 7); ctx.fill();
      ctx.restore();
      const lx = ex - Math.cos(a) * 18, ly = ey - Math.sin(a) * 18 + 4;
      if (placed.some(p => Math.abs(p[0] - lx) < 44 && Math.abs(p[1] - ly) < 14)) continue;
      placed.push([lx, ly]);
      ctx.fillStyle = t.c; ctx.font = '11px system-ui'; ctx.textAlign = 'center';
      const dist = Math.round(Math.hypot(t.x - this.cam.x, t.y - (this.cam.yb + h / 2 / this.cam.scale)));
      ctx.fillText(t.label + (t.core ? ' ' + dist + 'm' : ''), lx, ly);
    }
  }

  drawMinimap(g) {
    const ctx = this.ctx, h = this.h, w = this.w;
    const mh = Math.round(w < 520 ? Math.min(h * 0.28, 140) : Math.min(h * 0.34, 220)), mw = Math.round(mh / 2);
    if (w < 260) { this.minimapRect = null; return; }
    const x = w - mw - 10, y = 10;
    this.minimapRect = { x, y, w: mw, h: mh };
    ctx.fillStyle = '#000a'; ctx.fillRect(x - 3, y - 3, mw + 6, mh + 6);
    ctx.globalAlpha = 0.88;
    this.drawOverview(ctx, g, x, y, mw, mh, { camera: true });
    ctx.globalAlpha = 1;
    ctx.strokeStyle = '#45607b'; ctx.lineWidth = 1; ctx.strokeRect(x - 0.5, y - 0.5, mw + 1, mh + 1);
  }

  drawHud(g, ui) {
    const ctx = this.ctx, w = this.w, h = this.h;
    const msg = ui.paused ? '一時停止中（P で再開）' : !g.started ? 'クリック / タップ / Space で発射' : null;
    if (msg) {
      ctx.fillStyle = '#101724dd'; const bw = Math.min(w - 32, 360);
      ctx.fillRect((w - bw) / 2, h * 0.42, bw, 48);
      ctx.fillStyle = '#fff'; ctx.font = '16px system-ui'; ctx.textAlign = 'center'; ctx.fillText(msg, w / 2, h * 0.42 + 30);
    }
    const bar = controlBar(g);
    if (ui.hint) {
      const t = performance.now() / 400, py = this.sy(bar.y) - Math.max(30, this.cam.scale * 1.6) - Math.sin(t) * 3;
      ctx.fillStyle = '#ffe9a8'; ctx.font = 'bold 14px system-ui'; ctx.textAlign = 'center';
      ctx.fillText('▲ ' + ui.hint, Math.min(w - 110, Math.max(110, this.sx(bar.x))), py);
    }
    if (bar.auto && bar.override > 0) {
      ctx.fillStyle = '#9ff0e2'; ctx.font = '12px system-ui'; ctx.textAlign = 'left'; ctx.fillText('手動介入中', 12, h - 12);
    }
    if (this.banner) {
      ctx.globalAlpha = Math.min(1, this.banner.life);
      ctx.fillStyle = '#101724ee'; const bw = Math.min(w - 32, 440);
      ctx.fillRect((w - bw) / 2, h * 0.2, bw, 74);
      ctx.fillStyle = '#ffe9a8'; ctx.font = 'bold 24px system-ui'; ctx.textAlign = 'center'; ctx.fillText(this.banner.text, w / 2, h * 0.2 + 34);
      ctx.fillStyle = '#cfe0f0'; ctx.font = '13px system-ui'; ctx.fillText(this.banner.sub, w / 2, h * 0.2 + 58);
      ctx.globalAlpha = 1;
    }
    if (ui.perf) {
      ctx.fillStyle = '#7ce3ce'; ctx.font = '11px ui-monospace,monospace'; ctx.textAlign = 'left';
      ctx.fillText(`${this.fps.toFixed(0)} fps · update ${ui.updateMs.toFixed(2)}ms · draw ${ui.drawMs.toFixed(2)}ms · balls ${g.balls.length} · fx ${this.particles.length}`, 10, 16);
    }
  }
}

function fmtShort(n) {
  if (n < 1000) return Math.round(n).toString();
  if (n < 1e6) return (n / 1000).toFixed(1) + 'K';
  return (n / 1e6).toFixed(1) + 'M';
}
