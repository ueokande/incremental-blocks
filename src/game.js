// Game rules: map state, bars, balls, economy. No DOM access, so it runs in Node for tests and simulations.
import { W, H, N, T, START, CORE, MAX_BARS, UPGRADES, DEPLOY, DEFAULT_SEED, stat, hpFor, valueFor } from './config.js';
import { generateWorld, countBlocks } from './world.js';
import { rngNext } from './rng.js';

export const BALL_R = 0.2;
export const CARRIAGE = 0.9;      // half width of the part of a bar that needs open space to move forward
export const LOST_MARGIN = 1.2;   // a ball this far below its bar is lost and relaunched
export const MANUAL_ADVANCE = 7;  // cells per second
export const AUTO_ADVANCE = 2.5;
export const OVERRIDE_TIME = 1.5; // seconds of manual control after touching an auto bar
export const STALL_TIME = 8;
const MAX_EVENTS = 400;

export const UPG = Object.fromEntries(UPGRADES.map(u => [u.id, u]));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function createGame(seed = DEFAULT_SEED) {
  const world = generateWorld(seed);
  const g = {
    seed, time: 0, cells: world.cells, hp: world.hp, seen: new Uint8Array(N),
    initialBlocks: countBlocks(world.cells), coreTotal: 0, coreLeft: 0,
    money: 0, earned: 0, broken: 0, started: false, won: false, wonAt: null,
    lv: Object.fromEntries(UPGRADES.map(u => [u.id, 0])),
    bars: [], balls: [], nextBarId: 1, control: 1,
    rng: { s: (seed ^ 0x5bd1e995) | 0 },
    stats: { maxDepth: START.y, milestones: {}, breakRate: 0, moneyRate: 0, peakBreakRate: 0 },
    revealed: {},
    events: [], droppedEvents: 0, tntQueue: [], mapVersion: 0,
    _acc: { t: 0, b: 0, m: 0 }, _revealT: 0,
  };
  for (let i = 0; i < N; i++) if (g.cells[i] === T.CORE) g.coreTotal++;
  g.coreLeft = g.coreTotal;
  addBar(g, START.x, START.y, { main: true, auto: false });
  revealRect(g, START.x - 34, 0, START.x + 34, 18);
  return g;
}

// ---------- derived values ----------
export const damage = g => stat.damage(g.lv.power);
export const ballSpeed = g => stat.speed(g.lv.speed);
export const barWidth = g => Math.min(stat.width(g.lv.width), stat.zoneW(g.lv.range) * 0.6);
export const getBar = (g, id) => g.bars.find(b => b.id === id);
export const controlBar = g => getBar(g, g.control) || g.bars[0];

export function zoneOf(g, bar) {
  const w = stat.zoneW(g.lv.range), h = stat.zoneH(g.lv.range);
  const x0 = clamp(bar.ax - w / 2, 0, W - w);
  return { x0, x1: x0 + w, y0: bar.y - LOST_MARGIN, y1: Math.min(H, bar.y + h), w, h };
}

function clampZone(g, bar) {
  const w = stat.zoneW(g.lv.range);
  bar.ax = clamp(bar.ax, w / 2, W - w / 2);
  const half = barWidth(g) / 2, z = zoneOf(g, bar);
  bar.x = clamp(bar.x, z.x0 + half, z.x1 - half);
}

export function at(g, x, y) {
  return x < 0 || x >= W || y < 0 || y >= H ? 0 : g.cells[y * W + x];
}

// The carriage (center of a bar) must sit in open cells with one free row ahead.
export function canOccupy(g, x, y) {
  if (y < 1 || y > H - 2 || x < 1 || x > W - 1) return false;
  const c0 = Math.floor(x - CARRIAGE), c1 = Math.floor(x + CARRIAGE);
  const r0 = Math.floor(y - 0.3), r1 = Math.floor(y + 1.0);
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
    if (c < 0 || c >= W || r < 0 || r >= H || g.cells[r * W + c]) return false;
  }
  return true;
}

// ---------- events / milestones ----------
function emit(g, e) {
  if (g.events.length < MAX_EVENTS) g.events.push(e); else g.droppedEvents++;
}
export function milestone(g, key) {
  if (!(key in g.stats.milestones)) {
    g.stats.milestones[key] = g.time;
    emit(g, { type: 'milestone', key });
  }
}

// ---------- fog of war ----------
export function revealRect(g, x0, y0, x1, y1) {
  x0 = clamp(Math.floor(x0), 0, W - 1); x1 = clamp(Math.ceil(x1), 0, W - 1);
  y0 = clamp(Math.floor(y0), 0, H - 1); y1 = clamp(Math.ceil(y1), 0, H - 1);
  let changed = false;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const i = y * W + x;
    if (!g.seen[i]) { g.seen[i] = 1; changed = true; }
  }
  if (changed) g.mapVersion++;
}

// Breaking into a cavity reveals the whole cavity and its walls.
function revealCavity(g, start) {
  const stack = [start];
  let n = 0;
  g.seen[start] = 1;
  while (stack.length && n < 5000) {
    const i = stack.pop(); n++;
    const x = i % W, y = (i - x) / W;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
      const j = ny * W + nx;
      if (g.seen[j]) continue;
      g.seen[j] = 1;
      if (!g.cells[j]) stack.push(j);
    }
  }
  g.mapVersion++;
  if (n > 40) emit(g, { type: 'cavity', x: start % W, y: Math.floor(start / W), size: n });
}

// ---------- damage / rewards ----------
// Returns true when this call destroyed the cell. A cell is rewarded exactly once because it is
// emptied in the same call that pays for it, and empty cells are ignored.
export function damageCell(g, i, amount, bar) {
  const t = g.cells[i];
  if (!t) return false;
  g.hp[i] -= amount;
  if (g.hp[i] > 0) return false;
  destroyCell(g, i, bar);
  return true;
}

function destroyCell(g, i, bar) {
  const t = g.cells[i];
  const x = i % W, y = (i - x) / W;
  const value = valueFor(t, y);
  g.cells[i] = 0; g.hp[i] = 0;
  g.money += value; g.earned += value; g.broken++;
  g._acc.b++; g._acc.m += value;
  g.mapVersion++;
  if (bar) { bar.broken++; bar.lastBreak = g.time; }
  emit(g, { type: 'break', x, y, t, value });
  g.seen[i] = 1;
  for (const j of [i - 1, i + 1, i - W, i + W]) {
    if (j < 0 || j >= N || Math.abs((j % W) - x) > 1) continue;
    if (!g.cells[j] && !g.seen[j]) revealCavity(g, j);
    g.seen[j] = 1;
  }
  if (t === T.TNT) g.tntQueue.push(i);
  if (t === T.CORE) {
    g.coreLeft--;
    milestone(g, 'coreHit');
    if (g.coreLeft <= 0 && !g.won) {
      g.won = true; g.wonAt = g.time;
      milestone(g, 'win');
      emit(g, { type: 'win' });
    }
  }
}

// Explosive blocks chain through a queue so large fields cannot overflow the stack.
function processTnt(g, bar) {
  let guard = 0;
  while (g.tntQueue.length && guard++ < 5000) {
    const i = g.tntQueue.pop();
    const x = i % W, y = (i - x) / W;
    const amount = Math.max(damage(g) * 3, hpFor(T.STONE, y) * 2);
    emit(g, { type: 'tnt', x, y });
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      if ((!dx && !dy) || dx * dx + dy * dy > 5) continue;
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
      damageCell(g, ny * W + nx, amount, bar);
    }
  }
}

// Damage plus any explosive chain reaction it causes.
export function strike(g, i, amount, bar) {
  const destroyed = damageCell(g, i, amount, bar);
  processTnt(g, bar);
  return destroyed;
}

function impact(g, ball, bar, i) {
  const d = damage(g);
  const destroyed = damageCell(g, i, d, bar);
  const lvB = g.lv.blast;
  if (lvB) {
    const R = stat.blastRadius(lvB), frac = stat.blastFrac(lvB);
    const x = i % W, y = (i - x) / W;
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      if ((!dx && !dy) || dx * dx + dy * dy > R * R + 1) continue;
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
      damageCell(g, ny * W + nx, d * frac, bar);
    }
    emit(g, { type: 'blast', x, y, r: R });
  }
  if (destroyed && g.lv.split && !ball.shard && rngNext(g.rng) < stat.splitChance(g.lv.split)) {
    let shards = 0;
    for (const b of g.balls) if (b.owner === bar.id && b.shard) shards++;
    if (shards < stat.splitCap(g.lv.split)) spawnBall(g, bar, { x: ball.x, y: ball.y, shard: true });
  }
  if (!destroyed) emit(g, { type: 'hit', x: i % W, y: Math.floor(i / W) });
  processTnt(g, bar);
  return destroyed;
}

// ---------- balls ----------
export function spawnBall(g, bar, o = {}) {
  const a = (rngNext(g.rng) - 0.5) * (o.shard ? 2.2 : 0.9);
  const v = ballSpeed(g);
  const ball = {
    x: o.x ?? bar.x, y: o.y ?? bar.y + BALL_R + 0.05,
    vx: Math.sin(a) * v, vy: Math.cos(a) * v,
    owner: bar.id, pierce: g.lv.pierce, shard: !!o.shard, ttl: o.shard ? 8 : 0,
  };
  g.balls.push(ball);
  return ball;
}

function overlapCell(g, x, y) {
  const r = BALL_R;
  const c0 = Math.floor(x - r), c1 = Math.floor(x + r), r0 = Math.floor(y - r), r1 = Math.floor(y + r);
  let best = -1, bd = 1e9;
  for (let rr = r0; rr <= r1; rr++) {
    if (rr < 0 || rr >= H) continue;
    for (let cc = c0; cc <= c1; cc++) {
      if (cc < 0 || cc >= W) continue;
      const i = rr * W + cc;
      if (!g.cells[i]) continue;
      const nx = clamp(x, cc, cc + 1), ny = clamp(y, rr, rr + 1);
      const d = (x - nx) ** 2 + (y - ny) ** 2;
      if (d < r * r && d < bd) { bd = d; best = i; }
    }
  }
  return best;
}

// Moves one ball by a small sub step. Returns false when the ball is lost.
export function stepBall(g, b, bar, z, half, dt) {
  const r = BALL_R;
  if (b.x < z.x0 + r) { b.x = z.x0 + r; b.vx = Math.abs(b.vx); }
  if (b.x > z.x1 - r) { b.x = z.x1 - r; b.vx = -Math.abs(b.vx); }
  if (b.y > z.y1 - r) { b.y = z.y1 - r; b.vy = -Math.abs(b.vy); }

  let nx = b.x + b.vx * dt;
  if (nx < z.x0 + r) { nx = z.x0 + r; b.vx = Math.abs(b.vx); }
  else if (nx > z.x1 - r) { nx = z.x1 - r; b.vx = -Math.abs(b.vx); }
  let c = overlapCell(g, nx, b.y);
  if (c >= 0) {
    const destroyed = impact(g, b, bar, c);
    if (destroyed && b.pierce > 0) { b.pierce--; b.x = nx; } else b.vx = -b.vx;
  } else b.x = nx;

  let ny = b.y + b.vy * dt;
  if (ny > z.y1 - r) { ny = z.y1 - r; b.vy = -Math.abs(b.vy); }
  const line = bar.y + r;
  if (b.vy < 0 && b.y >= line - 1e-9 && ny < line && Math.abs(b.x - bar.x) <= half + r) {
    paddle(g, b, bar, half);
    return true;
  }
  c = overlapCell(g, b.x, ny);
  if (c >= 0) {
    const destroyed = impact(g, b, bar, c);
    if (destroyed && b.pierce > 0) { b.pierce--; b.y = ny; } else b.vy = -b.vy;
  } else b.y = ny;
  return b.y > bar.y - LOST_MARGIN;
}

// Classic breakout control: the hit offset decides the outgoing angle.
function paddle(g, b, bar, half) {
  const off = clamp((b.x - bar.x) / half, -1, 1);
  let a = off * 1.05;
  if (Math.abs(a) < 0.08) a = (a === 0 ? (rngNext(g.rng) < 0.5 ? -1 : 1) : Math.sign(a)) * 0.08;
  const v = ballSpeed(g);
  b.vx = Math.sin(a) * v; b.vy = Math.cos(a) * v;
  b.y = bar.y + BALL_R + 1e-3;
  b.pierce = g.lv.pierce;
  if (bar.auto) {
    const z = zoneOf(g, bar);
    bar.aim = coreInZone(g, z) && bar.fill < 0.08 && rngNext(g.rng) < 0.7 ? coreAim(g, bar) : (rngNext(g.rng) * 2 - 1) * 0.7;
  }
  if (bar.id === g.control) emit(g, { type: 'bounce', x: b.x, y: b.y });
}

// Landing point on the bar line including reflections off the zone side walls and ceiling.
// Blocks are ignored; the prediction is refreshed every frame.
export function predictLanding(ball, targetY, x0, x1, ceil) {
  let t;
  if (ball.vy < 0) t = (ball.y - targetY) / -ball.vy;
  else t = ((ceil - ball.y) + (ceil - targetY)) / Math.max(ball.vy, 1e-6);
  const L = x1 - x0;
  if (L <= 0) return { x: x0, t };
  let p = (ball.x - x0) + ball.vx * t;
  p = ((p % (2 * L)) + 2 * L) % (2 * L);
  if (p > L) p = 2 * L - p;
  return { x: x0 + p, t };
}

// ---------- bars ----------
function addBar(g, x, y, o = {}) {
  const bar = {
    id: g.nextBarId++, x, y, ax: x, auto: !!o.auto, advance: true, active: true, main: !!o.main,
    override: 0, pending: 0, launchT: 0, lastBreak: g.time, broken: 0, paid: o.paid || 0,
    aim: 0, sideT: 0, sideX: x, front: 1, fill: 1, sweep: 0, frontT: 0, status: '',
  };
  g.bars.push(bar);
  clampZone(g, bar);
  if (g.started) bar.pending = stat.balls(g.lv.count);
  return bar;
}

// While the core stands, bars stop below it so it always stays inside their zone.
export const advanceLimit = g => (g.coreLeft > 0 ? CORE.cy - 3 : H - 2);

function moveY(g, bar, dy) {
  if (dy < 0) {
    const ny = Math.max(2, bar.y + dy);
    const moved = ny !== bar.y;
    bar.y = ny;
    return moved;
  }
  let moved = false, rest = Math.min(dy, advanceLimit(g) - bar.y);
  while (rest > 1e-6) {
    const s = Math.min(0.2, rest);
    if (!canOccupy(g, bar.x, bar.y + s)) break;
    bar.y += s; rest -= s; moved = true;
  }
  return moved;
}

function blockRatio(g, x0, x1, y0, y1) {
  x0 = clamp(x0, 0, W); x1 = clamp(x1, 0, W); y0 = clamp(y0, 0, H); y1 = clamp(y1, 0, H);
  let n = 0, total = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { total++; if (g.cells[y * W + x]) n++; }
  return total ? n / total : 0;
}

function findOpenColumn(g, bar, z) {
  const lim = Math.max(z.w, 30);
  for (let d = 1; d <= lim; d++) {
    for (const s of [-1, 1]) {
      const x = Math.floor(bar.x) + s * d + 0.5;
      if (canOccupy(g, x, bar.y + 0.4)) return x;
    }
  }
  return null;
}

export const coreInZone = (g, z) => g.coreLeft > 0 && CORE.cx >= z.x0 && CORE.cx <= z.x1 && CORE.cy - 1 < z.y1;

// Outgoing angle that sends the ball from the bar toward the core, expressed as a hit offset.
function coreAim(g, bar) {
  const a = Math.atan2(CORE.cx - bar.x, CORE.cy - bar.y);
  return clamp(a / 1.05, -0.95, 0.95);
}

function autoAdvance(g, bar, z, dt) {
  bar.frontT -= dt;
  if (bar.frontT <= 0) {
    bar.frontT = 0.25;
    const band = Math.max(3, Math.round(z.h * 0.3)), y0 = Math.floor(bar.y) + 1;
    const x0 = Math.floor(z.x0), x1 = Math.ceil(z.x1), y1 = Math.ceil(z.y1);
    bar.front = blockRatio(g, x0, x1, y0, y0 + band);
    bar.fill = blockRatio(g, x0, x1, y0, y1);
    const side = Math.max(z.w, 30);
    const left = blockRatio(g, x0 - side, x0, y0, y1), right = blockRatio(g, x1, x1 + side, y0, y1);
    bar.sweep = Math.max(left, right) < 0.02 ? 0 : left > right ? -1 : 1;
  }
  const stalled = g.time - bar.lastBreak > STALL_TIME;
  if (bar.front > 0.12 && !stalled) return;
  if (moveY(g, bar, AUTO_ADVANCE * dt)) {
    bar.status = '前進中';
    bar.lastBreak = Math.max(bar.lastBreak, g.time - STALL_TIME + 1);
    return;
  }
  // Cannot go forward: sweep sideways when the zone is nearly empty, otherwise look for an open column.
  if (coreInZone(g, z)) { bar.status = 'コア攻撃中'; return; }
  if (bar.fill < 0.03) {
    if (bar.sweep) {
      bar.ax += bar.sweep * 6 * dt; clampZone(g, bar);
      bar.status = '横移動';
      bar.lastBreak = Math.max(bar.lastBreak, g.time - STALL_TIME + 1);
    } else bar.status = '作業完了';
    return;
  }
  if (stalled && bar.sideT <= 0) {
    const x = findOpenColumn(g, bar, z);
    if (x != null && Math.abs(x - bar.x) > 0.6) { bar.sideX = x; bar.sideT = 3; bar.status = '迂回中'; }
    else bar.status = '停滞';
  }
}

function updateBar(g, bar, dt, input) {
  const isCtl = bar.id === g.control;
  bar.override = Math.max(0, bar.override - dt);
  if (isCtl && input && input.touched && bar.auto) bar.override = OVERRIDE_TIME;
  if (!bar.active) { bar.status = '停止中'; return; }
  const manual = isCtl && (!bar.auto || bar.override > 0);
  const half = barWidth(g) / 2;
  let z = zoneOf(g, bar);
  let tx = bar.x, maxV = 0, slide = 0;
  bar.status = manual ? (bar.auto ? '手動介入' : '手動') : '稼働中';

  if (manual) {
    maxV = 60;
    if (input) {
      if (input.targetX != null) tx = input.targetX;
      if (input.axis) {
        tx = bar.x + input.axis * 28 * dt;
        if ((input.axis > 0 && bar.x >= z.x1 - half - 0.01) || (input.axis < 0 && bar.x <= z.x0 + half + 0.01)) slide = input.axis;
      }
      if (!slide && tx > z.x1 + 0.2) slide = 1;
      if (!slide && tx < z.x0 - 0.2) slide = -1;
    }
  } else if (bar.auto) {
    maxV = 11 + 1.1 * g.lv.speed + 0.4 * g.lv.width;
    if (bar.sideT > 0) {
      bar.sideT -= dt; tx = bar.sideX;
      if (tx > z.x1 - half) slide = 1; else if (tx < z.x0 + half) slide = -1;
    } else {
      const p = pickTarget(g, bar, z, maxV, half);
      if (p) {
        // Aim only when there is time to spare; otherwise just catch it with the center.
        const aimed = p.x - bar.aim * half * 0.85;
        tx = Math.abs(aimed - bar.x) <= maxV * p.t * 0.6 ? aimed : p.x;
      }
    }
    if (g.lv.advance && bar.advance) autoAdvance(g, bar, z, dt);
    else if (coreInZone(g, z)) bar.status = 'コア攻撃中';
  }
  if (isCtl && input && input.forward) moveY(g, bar, input.forward * MANUAL_ADVANCE * dt);

  if (slide) {
    bar.ax += slide * 14 * dt;
    clampZone(g, bar);
    z = zoneOf(g, bar);
  }
  tx = clamp(tx, z.x0 + half, z.x1 - half);
  bar.x += clamp(tx - bar.x, -maxV * dt, maxV * dt);
}

// Soonest ball the bar can still reach; balls that will be missed anyway are ignored.
function pickTarget(g, bar, z, maxV, half) {
  let best = null, fallback = null;
  const ty = bar.y + BALL_R;
  for (const b of g.balls) {
    if (b.owner !== bar.id) continue;
    const p = predictLanding(b, ty, z.x0 + BALL_R, z.x1 - BALL_R, z.y1 - BALL_R);
    if (!fallback || p.t < fallback.t) fallback = p;
    if (Math.abs(p.x - bar.x) - half * 0.9 <= maxV * p.t && (!best || p.t < best.t)) best = p;
  }
  return best || fallback;
}

// ---------- main step ----------
export function start(g) {
  if (g.started) return;
  g.started = true;
  for (const bar of g.bars) { bar.pending = stat.balls(g.lv.count); bar.launchT = 0; }
  milestone(g, 'start');
}

/**
 * input: { targetX:number|null, axis:-1..1, forward:-1..1, launch:boolean, touched:boolean }
 * All of it applies to the controlled bar only.
 */
export function step(g, dt, input = null) {
  g.time += dt;
  if (!g.started && input && input.launch) start(g);
  for (const bar of g.bars) updateBar(g, bar, dt, input);

  if (g.started) for (const bar of g.bars) {
    if (!bar.active || bar.pending <= 0) continue;
    bar.launchT -= dt;
    if (bar.launchT <= 0) { spawnBall(g, bar); bar.pending--; bar.launchT = 0.25; }
  }

  const info = new Map();
  const half = barWidth(g) / 2;
  for (const bar of g.bars) info.set(bar.id, { bar, z: zoneOf(g, bar) });
  const steps = Math.max(1, Math.ceil(ballSpeed(g) * dt / 0.12)), sub = dt / steps;
  for (let s = 0; s < steps; s++) {
    for (let i = g.balls.length - 1; i >= 0; i--) {
      const b = g.balls[i], o = info.get(b.owner);
      let keep = !!o && o.bar.active;
      if (keep && b.shard) { b.ttl -= sub; keep = b.ttl > 0; }
      if (keep && !stepBall(g, b, o.bar, o.z, half, sub)) {
        keep = false;
        if (!b.shard) { o.bar.pending++; o.bar.launchT = Math.max(o.bar.launchT, 0.6); }
      }
      if (!keep) { g.balls[i] = g.balls[g.balls.length - 1]; g.balls.pop(); }
    }
  }

  g._revealT -= dt;
  if (g._revealT <= 0) {
    g._revealT = 0.25;
    for (const bar of g.bars) { const z = zoneOf(g, bar); revealRect(g, z.x0 - 2, z.y0 - 1, z.x1 + 2, z.y1 + 2); }
  }
  updateStats(g, dt);
}

function updateStats(g, dt) {
  const s = g.stats, a = g._acc;
  for (const bar of g.bars) if (bar.y > s.maxDepth) s.maxDepth = bar.y;
  for (const d of [40, 75, 120, 160, 200]) if (s.maxDepth >= d) milestone(g, 'depth' + d);
  a.t += dt;
  if (a.t >= 1) {
    const k = 0.4;
    s.breakRate = s.breakRate * (1 - k) + (a.b / a.t) * k;
    s.moneyRate = s.moneyRate * (1 - k) + (a.m / a.t) * k;
    if (s.breakRate > s.peakBreakRate) s.peakBreakRate = s.breakRate;
    a.t = 0; a.b = 0; a.m = 0;
  }
}

// ---------- economy ----------
export function upgradeCost(g, id) {
  const u = UPG[id], lv = g.lv[id];
  if (lv >= u.max) return Infinity;
  return Math.round(u.base * Math.pow(u.growth || 1, lv));
}

export function upgradeState(g, id) {
  const u = UPG[id];
  if (g.lv[id] >= u.max) return { state: 'max', cost: Infinity };
  const cost = upgradeCost(g, id);
  if (u.requires && !g.lv[u.requires]) return { state: 'locked', cost, reason: UPG[u.requires].name + ' が必要' };
  return { state: g.money >= cost ? 'ok' : 'poor', cost };
}

export function buy(g, id) {
  const st = upgradeState(g, id);
  if (st.state !== 'ok') return { ok: false, reason: st.reason || (st.state === 'max' ? '最大レベルです' : '資源が不足しています') };
  const oldV = ballSpeed(g);
  g.money -= st.cost;
  g.lv[id]++;
  if (id === 'count' && g.started) for (const bar of g.bars) if (bar.active) bar.pending++;
  if (id === 'speed') {
    const k = ballSpeed(g) / oldV;
    for (const b of g.balls) { b.vx *= k; b.vy *= k; }
  }
  if (id === 'auto') { const c = controlBar(g); c.auto = true; }
  if (id === 'range' || id === 'width') for (const bar of g.bars) clampZone(g, bar);
  milestone(g, 'buy_' + id);
  return { ok: true };
}

export function deployCost(g) {
  if (g.bars.length >= MAX_BARS) return Infinity;
  return Math.round(DEPLOY.base * Math.pow(DEPLOY.growth, g.bars.length - 1));
}

// Flood fill through empty cells from the start and from every bar.
export function computeReachable(g) {
  const reach = new Uint8Array(N), stack = [];
  const seed = (x, y) => {
    const i = Math.floor(y) * W + Math.floor(x);
    if (i >= 0 && i < N && !g.cells[i] && !reach[i]) { reach[i] = 1; stack.push(i); }
  };
  seed(START.x, START.y);
  for (const b of g.bars) seed(b.x, b.y);
  while (stack.length) {
    const i = stack.pop(), x = i % W;
    if (x > 0) seed(x - 1, (i - x) / W);
    if (x < W - 1) seed(x + 1, (i - x) / W);
    if (i >= W) seed(x, (i - x) / W - 1);
    if (i < N - W) seed(x, (i - x) / W + 1);
  }
  return reach;
}

// Finds the nearest valid bar position around a clicked point.
export function snapDeploy(g, x, y) {
  let best = null, bd = Infinity;
  for (let dy = -2; dy <= 2; dy += 0.5) for (let dx = -2; dx <= 2; dx += 0.5) {
    const px = Math.floor(x + dx) + 0.5, py = Math.floor(y + dy) + 0.4;
    if (!canOccupy(g, px, py)) continue;
    const d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = { x: px, y: py }; }
  }
  return best;
}

export function checkDeploy(g, x, y, reach) {
  if (!g.lv.auto) return { ok: false, reason: '自動追尾の解放が必要です' };
  if (g.bars.length >= MAX_BARS) return { ok: false, reason: 'これ以上配備できません（最大' + MAX_BARS + '本）' };
  const cost = deployCost(g);
  const cx = Math.floor(x), cy = Math.floor(y);
  if (cx < 0 || cx >= W || cy < 0 || cy >= H) return { ok: false, reason: 'マップの外です', cost };
  if (!g.seen[cy * W + cx]) return { ok: false, reason: '未探索の場所です', cost };
  if (!canOccupy(g, x, y)) return { ok: false, reason: '空間が狭すぎます（2×2マスの空きが必要）', cost };
  reach = reach || computeReachable(g);
  if (!reach[cy * W + cx] && !g.lv.remote) return { ok: false, reason: '通路が繋がっていません（遠隔配備で解禁）', cost };
  if (g.bars.some(b => Math.abs(b.x - x) < 3 && Math.abs(b.y - y) < 3)) return { ok: false, reason: '他のバーに近すぎます', cost };
  if (g.money < cost) return { ok: false, reason: '資源が不足しています', cost, placeable: true };
  return { ok: true, cost, placeable: true };
}

export function deploy(g, x, y, reach) {
  const c = checkDeploy(g, x, y, reach);
  if (!c.ok) return c;
  g.money -= c.cost;
  const bar = addBar(g, x, y, { auto: true, paid: c.cost });
  milestone(g, 'firstDeploy');
  return { ok: true, bar, cost: c.cost };
}

export function recall(g, id) {
  const bar = getBar(g, id);
  if (!bar) return { ok: false, reason: 'バーが見つかりません' };
  if (bar.main) return { ok: false, reason: '主バーは回収できません' };
  const refund = Math.floor(bar.paid * DEPLOY.refund);
  g.money += refund;
  g.balls = g.balls.filter(b => b.owner !== id);
  g.bars = g.bars.filter(b => b !== bar);
  if (g.control === id) g.control = g.bars[0].id;
  return { ok: true, refund };
}

export function setControl(g, id) {
  const bar = getBar(g, id);
  if (!bar) return false;
  const prev = controlBar(g);
  if (prev && prev !== bar && !prev.auto && g.lv.auto) prev.auto = true;
  g.control = id;
  return true;
}

export function setAuto(g, id, on) {
  const bar = getBar(g, id);
  if (!bar || !g.lv.auto) return false;
  if (!on && bar.id !== g.control) setControl(g, id);
  bar.auto = !!on;
  return true;
}

export function setActive(g, id, on) {
  const bar = getBar(g, id);
  if (!bar) return false;
  bar.active = !!on;
  if (!on) { g.balls = g.balls.filter(b => b.owner !== id); bar.pending = 0; }
  else if (g.started) { bar.pending = stat.balls(g.lv.count); bar.launchT = 0.2; bar.lastBreak = g.time; }
  return true;
}

// Ranks deploy spots by value of reachable-looking blocks in a zone-sized window above them.
export function suggestSpots(g, count = 3, reach = computeReachable(g)) {
  const w = stat.zoneW(g.lv.range), h = stat.zoneH(g.lv.range), d = damage(g);
  const P = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, t = g.cells[i];
    const v = t && g.seen[i] ? valueFor(t, y) / Math.pow(Math.max(1, g.hp[i] / d), 0.7) : 0;
    P[(y + 1) * (W + 1) + x + 1] = v + P[y * (W + 1) + x + 1] + P[(y + 1) * (W + 1) + x] - P[y * (W + 1) + x];
  }
  const sum = (x0, y0, x1, y1) => {
    x0 = clamp(Math.floor(x0), 0, W); x1 = clamp(Math.ceil(x1), 0, W); y0 = clamp(Math.floor(y0), 0, H); y1 = clamp(Math.ceil(y1), 0, H);
    return P[y1 * (W + 1) + x1] - P[y0 * (W + 1) + x1] - P[y1 * (W + 1) + x0] + P[y0 * (W + 1) + x0];
  };
  const cands = [];
  for (let y = 2; y < H - 2; y += 2) for (let x = 1; x < W - 1; x += 2) {
    const i = y * W + x;
    if (g.cells[i] || !g.seen[i] || (!reach[i] && !g.lv.remote)) continue;
    const px = x + 0.5, py = y + 0.4;
    if (!canOccupy(g, px, py)) continue;
    const ax = clamp(px, w / 2, W - w / 2);
    let score = sum(ax - w / 2, py + 1, ax + w / 2, py + h);
    if (g.coreLeft > 0 && Math.abs(CORE.cx - ax) < w / 2 - 1 && CORE.cy > py + 1 && CORE.cy < py + h - 1 && g.seen[CORE.cy * W + CORE.cx]) score += 1e9;
    if (score > 0) cands.push({ x: px, y: py, score });
  }
  cands.sort((a, b) => b.score - a.score);
  const out = [];
  for (const c of cands) {
    if (out.length >= count) break;
    const far = p => Math.abs(p.x - c.x) > w * 0.6 || Math.abs(p.y - c.y) > h * 0.6;
    if (out.every(far) && g.bars.every(far)) out.push(c);
  }
  return out;
}

export function progress(g) {
  return {
    cleared: g.broken / g.initialBlocks,
    seen: g.seen.reduce((a, v) => a + v, 0) / N,
    core: 1 - g.coreLeft / g.coreTotal,
  };
}
