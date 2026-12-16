// Tuning values and pure formulas. Changing numbers here does not require touching game logic.
export const W = 120, H = 240, N = W * H;
export const DEFAULT_SEED = 20261216;
export const START = { x: 60, y: 4 };
export const MAX_BARS = 8;

export const T = Object.freeze({ EMPTY: 0, SOFT: 1, STONE: 2, HARD: 3, TNT: 4, ORE: 5, CORE: 6, GEM: 7 });

// hp/value are the base numbers; both grow with depth (see hpFor / valueFor).
export const CELL = [
  { name: '空洞', hp: 0, value: 0, color: '#000000' },
  { name: '土塊', hp: 1, value: 1, color: '#4f9fd0' },
  { name: '岩盤', hp: 3, value: 2, color: '#8a78d6' },
  { name: '鋼壁', hp: 16, value: 6, color: '#c0814a' },
  { name: '爆薬', hp: 2, value: 3, color: '#f0605e' },
  { name: '鉱脈', hp: 6, value: 16, color: '#f0cf55' },
  { name: 'コア', hp: 0, value: 0, color: '#ffffff' },
  { name: '結晶', hp: 30, value: 120, color: '#5df0c4' },
];

export const DEPTH_FREE = 16;      // rows near the start that do not scale
export const HP_GROWTH = 1.036;    // per row
export const VALUE_GROWTH = 1.017; // per row
export const CORE = { cx: 60, cy: 228, hp: 6e4 };

export const depthOf = y => Math.max(0, y - DEPTH_FREE);
export function hpFor(t, y) {
  if (t === T.CORE) return CORE.hp;
  return CELL[t].hp * Math.pow(HP_GROWTH, depthOf(y));
}
export function valueFor(t, y) {
  return CELL[t].value * Math.pow(VALUE_GROWTH, depthOf(y));
}

// Effect of each upgrade level.
export const stat = {
  damage: lv => (1 + lv) * Math.pow(1.1, lv),
  speed: lv => 8 * (1 + 0.12 * lv),
  width: lv => 3 + 0.6 * lv,
  zoneW: lv => Math.min(W, 17 + 3 * lv),
  zoneH: lv => 13 + 2 * lv,
  balls: lv => 1 + lv,
  blastRadius: lv => (lv >= 3 ? 2 : 1),
  blastFrac: lv => (lv ? 0.2 + 0.12 * lv : 0),
  splitChance: lv => 0.05 * lv,
  splitCap: lv => 3 * lv,
};

export const DEPLOY = { base: 200, growth: 2.5, refund: 0.5 };

export const UPGRADES = [
  { id: 'power', group: 'ball', name: '威力', base: 8, growth: 1.45, max: 40, fx: lv => '1打 ' + fmt(stat.damage(lv)) },
  { id: 'speed', group: 'ball', name: '球速', base: 10, growth: 1.5, max: 15, fx: lv => stat.speed(lv).toFixed(1) + ' マス/秒' },
  { id: 'count', group: 'ball', name: 'ボール数', base: 20, growth: 3, max: 8, fx: lv => stat.balls(lv) + ' 個/バー' },
  { id: 'width', group: 'bar', name: 'バー幅', base: 8, growth: 1.55, max: 12, fx: lv => stat.width(lv).toFixed(1) + ' マス' },
  { id: 'range', group: 'bar', name: '作業範囲', base: 20, growth: 2, max: 14, fx: lv => stat.zoneW(lv) + '×' + stat.zoneH(lv) + ' マス' },
  { id: 'auto', group: 'auto', name: '自動追尾', base: 80, max: 1, fx: lv => (lv ? '解放済み' : 'バーが着地点を予測して打ち返す') },
  { id: 'advance', group: 'auto', name: '自動前進', base: 150, max: 1, requires: 'auto', fx: lv => (lv ? '解放済み' : '前方が片付くと自動で前進') },
  { id: 'remote', group: 'auto', name: '遠隔配備', base: 5000, max: 1, requires: 'auto', fx: lv => (lv ? '解放済み' : '繋がっていない空洞にも配備') },
  { id: 'pierce', group: 'special', name: '貫通弾', base: 600, growth: 3.5, max: 5, fx: lv => '破壊時に ' + lv + ' 枚まで直進' },
  { id: 'blast', group: 'special', name: '爆裂弾', base: 3000, growth: 3.5, max: 5, requires: 'pierce', fx: lv => (lv ? '周囲' + stat.blastRadius(lv) + 'マスに ' + Math.round(stat.blastFrac(lv) * 100) + '%' : '着弾時に周囲へ追加ダメージ') },
  { id: 'split', group: 'special', name: '分裂弾', base: 12000, growth: 3.5, max: 5, requires: 'blast', fx: lv => (lv ? '破壊時 ' + Math.round(stat.splitChance(lv) * 100) + '% で分裂' : '破壊時に一時的な子弾を生成') },
];

export function fmt(n) {
  if (!isFinite(n)) return '∞';
  const a = Math.abs(n);
  if (a < 1000) return a < 10 && a % 1 ? n.toFixed(1) : Math.floor(n).toString();
  const units = ['K', 'M', 'B', 'T', 'Qa', 'Qi'];
  let u = -1, v = a;
  while (v >= 1000 && u < units.length - 1) { v /= 1000; u++; }
  return (n < 0 ? '-' : '') + (v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : Math.floor(v)) + units[u];
}

export function fmtTime(sec) {
  sec = Math.floor(sec);
  const m = Math.floor(sec / 60), s = sec % 60;
  return m + ':' + String(s).padStart(2, '0');
}
