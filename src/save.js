// Versioned save format. Balls are not saved; bars relaunch after loading.
import { N, UPGRADES } from './config.js';
import { createGame } from './game.js';

export const SAVE_VERSION = 2;
export const SAVE_KEY = 'brick-frontier-save';
export const BACKUP_KEY = 'brick-frontier-save-corrupt';

export class SaveError extends Error {}

function toB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(str) {
  const s = atob(str), out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const BAR_FIELDS = ['id', 'x', 'y', 'ax', 'auto', 'advance', 'active', 'main', 'broken', 'paid'];

export function serialize(g) {
  return JSON.stringify({
    v: SAVE_VERSION, savedAt: Date.now(), seed: g.seed, time: g.time,
    money: g.money, earned: g.earned, broken: g.broken, started: g.started, won: g.won, wonAt: g.wonAt,
    lv: g.lv, revealed: g.revealed, nextBarId: g.nextBarId, control: g.control, rng: g.rng.s,
    stats: { maxDepth: g.stats.maxDepth, milestones: g.stats.milestones, peakBreakRate: g.stats.peakBreakRate },
    bars: g.bars.map(b => Object.fromEntries(BAR_FIELDS.map(k => [k, b[k]]))),
    cells: toB64(g.cells),
    hp: toB64(new Uint8Array(g.hp.buffer, g.hp.byteOffset, g.hp.byteLength)),
    seen: toB64(g.seen),
  });
}

const num = (v, name) => { if (typeof v !== 'number' || !isFinite(v)) throw new SaveError('不正な数値: ' + name); return v; };

export function deserialize(text) {
  let d;
  try { d = JSON.parse(text); } catch { throw new SaveError('JSON を読めません'); }
  if (!d || typeof d !== 'object') throw new SaveError('空のデータです');
  if (d.v !== SAVE_VERSION) throw new SaveError('保存形式のバージョンが違います (' + d.v + ')');
  const g = createGame(num(d.seed, 'seed'));
  let cells, hpBytes, seen;
  try { cells = fromB64(d.cells); hpBytes = fromB64(d.hp); seen = fromB64(d.seen); } catch { throw new SaveError('マップデータが壊れています'); }
  if (cells.length !== N || hpBytes.length !== N * 4 || seen.length !== N) throw new SaveError('マップの大きさが一致しません');
  const hp = new Float32Array(hpBytes.buffer);
  for (let i = 0; i < N; i++) if (cells[i] > 7 || !isFinite(hp[i])) throw new SaveError('セルの値が不正です');
  if (!Array.isArray(d.bars) || !d.bars.length) throw new SaveError('バーがありません');

  g.cells.set(cells); g.hp.set(hp); g.seen.set(seen);
  g.time = num(d.time, 'time'); g.money = num(d.money, 'money'); g.earned = num(d.earned, 'earned');
  g.broken = num(d.broken, 'broken');
  g.started = !!d.started; g.won = !!d.won; g.wonAt = d.wonAt ?? null;
  for (const u of UPGRADES) g.lv[u.id] = Math.max(0, Math.min(u.max, Math.floor(d.lv?.[u.id] ?? 0)));
  g.revealed = d.revealed && typeof d.revealed === 'object' ? d.revealed : {};
  g.rng.s = num(d.rng, 'rng') | 0;
  g.stats.maxDepth = num(d.stats?.maxDepth ?? 0, 'maxDepth');
  g.stats.milestones = d.stats?.milestones && typeof d.stats.milestones === 'object' ? d.stats.milestones : {};
  g.stats.peakBreakRate = d.stats?.peakBreakRate || 0;

  g.bars = [];
  for (const b of d.bars) {
    for (const k of ['id', 'x', 'y', 'ax']) num(b[k], 'bar.' + k);
    g.bars.push({
      id: b.id, x: b.x, y: b.y, ax: b.ax, auto: !!b.auto, advance: b.advance !== false, active: b.active !== false,
      main: !!b.main, broken: b.broken || 0, paid: b.paid || 0,
      override: 0, pending: 0, launchT: 0.5, lastBreak: g.time, aim: 0, sideT: 0, sideX: b.x, front: 1, fill: 1, sweep: 0, frontT: 0, status: '',
    });
  }
  if (!g.bars.some(b => b.main)) g.bars[0].main = true;
  g.nextBarId = Math.max(num(d.nextBarId, 'nextBarId'), ...g.bars.map(b => b.id + 1));
  g.control = g.bars.some(b => b.id === d.control) ? d.control : g.bars[0].id;
  g.coreLeft = 0;
  for (let i = 0; i < N; i++) if (g.cells[i] === 6) g.coreLeft++;
  if (g.started) for (const bar of g.bars) if (bar.active) bar.pending = 1 + g.lv.count;
  g.balls = [];
  g.mapVersion++;
  return g;
}

// Thin wrapper over Web Storage. Works (without persistence) when storage is unavailable.
export function createStore(getStorage) {
  let storage = null;
  try {
    storage = getStorage();
    const k = '__bf_probe__';
    storage.setItem(k, '1'); storage.removeItem(k);
  } catch { storage = null; }
  return {
    available: !!storage,
    load() {
      if (!storage) return { game: null };
      let text;
      try { text = storage.getItem(SAVE_KEY); } catch { return { game: null, error: '保存データを読めません' }; }
      if (!text) return { game: null };
      try { return { game: deserialize(text) }; }
      catch (e) {
        try { storage.setItem(BACKUP_KEY, text); storage.removeItem(SAVE_KEY); } catch {}
        return { game: null, error: '保存データが壊れていたため新しく始めます（' + e.message + '）。元データは ' + BACKUP_KEY + ' に退避しました。' };
      }
    },
    save(g) {
      if (!storage) return false;
      try { storage.setItem(SAVE_KEY, serialize(g)); return true; } catch { return false; }
    },
    reset() {
      if (!storage) return;
      try { storage.removeItem(SAVE_KEY); } catch {}
    },
  };
}
