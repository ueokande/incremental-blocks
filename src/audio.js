// Tiny WebAudio synth. Created lazily after a user gesture; rate limited so mass destruction stays pleasant.
export class Sfx {
  constructor(settings) { this.settings = settings; this.ac = null; this.last = {}; this.budget = 0; this.t = 0; }

  unlock() {
    if (this.ac) { if (this.ac.state === 'suspended') this.ac.resume(); return; }
    try { this.ac = new (window.AudioContext || window.webkitAudioContext)(); } catch { this.ac = null; }
  }

  tone(freq, dur, type = 'square', gain = 0.06, slide = 0) {
    const ac = this.ac;
    if (!ac || this.settings.volume <= 0) return;
    const t = ac.currentTime, o = ac.createOscillator(), gn = ac.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq * slide), t + dur);
    gn.gain.setValueAtTime(gain * this.settings.volume, t);
    gn.gain.exponentialRampToValueAtTime(1e-4, t + dur);
    o.connect(gn).connect(ac.destination); o.start(t); o.stop(t + dur + 0.02);
  }

  play(kind, arg) {
    if (!this.ac) return;
    const now = performance.now();
    if (now - this.t > 1000) { this.t = now; this.budget = 0; }
    if (this.budget > 28) return;
    const gap = { break: 35, hit: 60, bounce: 40, tnt: 80, blast: 120 }[kind] ?? 0;
    if (now - (this.last[kind] || 0) < gap) return;
    this.last[kind] = now; this.budget++;
    switch (kind) {
      case 'break': this.tone(420 + (arg || 0) * 70 + Math.random() * 60, 0.07, 'square', 0.035); break;
      case 'hit': this.tone(180, 0.04, 'triangle', 0.03); break;
      case 'bounce': this.tone(300, 0.05, 'sine', 0.05); break;
      case 'tnt': this.tone(110, 0.25, 'sawtooth', 0.05, 0.3); break;
      case 'blast': this.tone(200, 0.08, 'triangle', 0.02, 0.5); break;
      case 'buy': this.tone(660, 0.08, 'sine', 0.06, 1.5); break;
      case 'deploy': this.tone(520, 0.15, 'triangle', 0.07, 1.6); break;
      case 'win': [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => this.tone(f, 0.35, 'triangle', 0.08), i * 140)); break;
      case 'error': this.tone(140, 0.12, 'square', 0.04); break;
    }
  }

  consume(events) {
    for (const e of events) {
      if (e.type === 'break') this.play('break', e.t);
      else if (e.type === 'bounce') this.play('bounce');
      else if (e.type === 'tnt') this.play('tnt');
      else if (e.type === 'win') this.play('win');
    }
  }
}
