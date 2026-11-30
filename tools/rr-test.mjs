#!/usr/bin/env node
/*
 * Checks for rr.html — the two-strap RR comparison page.
 *
 *   node tools/rr-test.mjs
 *
 * Loads the pure analysis block out of rr.html and runs it against simulated
 * straps whose true beats are known, so every number the page reports is checked
 * against an answer worked out independently here. Exits non-zero on any failure.
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(ROOT, 'rr.html'), 'utf8');
let failed = 0;
const ok = (cond, msg) => { console.log((cond ? 'ok    ' : 'FAIL  ') + msg); if (!cond) failed++; };
const near = (x, want, tol, msg) => ok(Math.abs(x - want) <= tol, `${msg}: ${(+x).toFixed(3)} (want ${want} ± ${tol})`);

// 1. the inline script parses and stays self-contained
const script = /<script>([\s\S]*)<\/script>/.exec(html)[1];
const dir = mkdtempSync(join(tmpdir(), 'rr-'));
try {
  writeFileSync(join(dir, 'inline.js'), script);
  execFileSync(process.execPath, ['--check', join(dir, 'inline.js')], { stdio: 'pipe' });
  ok(true, 'inline script parses');
} catch (e) { ok(false, 'inline script has a syntax error:\n' + String(e.stderr || e.message)); }
finally { rmSync(dir, { recursive: true, force: true }); }
ok(!/(?:src|href)\s*=\s*["'](https?:)?\/\//i.test(html), 'no external asset references');

// 2. load the analysis block
const a0 = script.indexOf('/* --- analysis:start'), a1 = script.indexOf('/* --- analysis:end');
const names = ['RR_UNIT', 'parseHRM', 'buildBeats', 'tracksBeats', 'flagArtifacts', 'rmssd', 'signature', 'breathingWave',
  'matchBeats', 'analyseSensor', 'comparePair', 'verdictFor', 'toRawCsv', 'fromRawCsv'];
const L = new Function(script.slice(a0, a1) + '\nreturn {' + names.join(',') + '};')();

// deterministic randomness
function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const R = rng(+(process.env.SEED || 7)), gauss = () => (R() + R() + R() + R() - 2) * 1.73;

// a true heart: 6 breaths/min wave of ±75 ms on 1000 ms, plus slow drift and noise
function heart(minutes, waveMs = 75) {
  const beats = []; let t = 0;
  while (t < minutes * 60000) {
    const rr = 1000 + waveMs * Math.sin(2 * Math.PI * t / 10000) + 25 * Math.sin(2 * Math.PI * t / 97000) + gauss() * 9;
    t += rr; beats.push({ t, rr });
  }
  return beats;
}
/*
 * A strap. mode 'polar': one notification a second; 'perbeat': each beat.
 * Returns notifications plus the indices of notifications that were dropped.
 */
function strap(H, o = {}) {
  const { mode = 'polar', empties = true, batch = 0, delay = 0, drift = 0, lose = 0, late = 0, miss = 0, smooth = 0, fakeBpm = false, lat = [20, 60], start = 0 } = o;
  const out = [], lost = [], acc = [];
  let flushAt = 1000, pend = 0, ema = null, sm = null, lastAt = 0, sent = 0, lates = 0, misses = 0, runs = 0;
  const send = at => {
    at += delay;
    if (R() < late) { at += 900; lates++; }
    at = Math.max(at, lastAt); lastAt = at;
    const n = { t: at, bpm: Math.round(ema || 60), contact: true, raw: acc.splice(0) };
    if (R() < lose) lost.push({ n, idx: sent }); else out.push(n);
    sent++;
  };
  for (const b of H) {
    while (mode === 'polar' && flushAt <= b.t) {
      if ((acc.length || empties) && flushAt > start) send(flushAt + lat[0] + R() * (lat[1] - lat[0]));
      flushAt += 1000;
    }
    if (b.t < start) continue;
    let rr = b.rr * (1 + drift);
    if (miss && R() < miss) { pend += rr; misses++; continue; }
    if (pend) runs++;          // a run of misses shows up only once a beat carries it
    rr += pend; pend = 0;
    ema = ema === null ? 60000 / rr : ema * 0.8 + 0.2 * 60000 / rr;
    sm = sm === null ? rr : sm * smooth + rr * (1 - smooth);
    acc.push(fakeBpm ? Math.round(61440 / Math.round(ema)) : Math.round(sm / L.RR_UNIT));
    if (mode === 'perbeat' && !(acc.length < 2 && R() < batch)) send(b.t + lat[0] + R() * (lat[1] - lat[0]));
  }
  return { notifs: out, lost, lates, misses, runs };
}
const dv = bytes => new DataView(new Uint8Array(bytes).buffer);

// 3. parsing the Heart Rate Measurement characteristic
{
  let p = L.parseHRM(dv([0x16, 62, 0x00, 0x04, 0x00, 0x02]));
  ok(p.bpm === 62 && p.contact === true && p.raw.join() === '1024,512', 'parse: uint8 HR, contact, two RR values');
  p = L.parseHRM(dv([0x11, 0x2c, 0x01, 0x00, 0x04]));
  ok(p.bpm === 300 && p.contact === null && p.raw.join() === '1024', 'parse: uint16 HR, no contact feature');
  p = L.parseHRM(dv([0x1C, 70, 0x10, 0x00, 0xe8, 0x03, 0x01]));
  ok(p.contact === false && p.energy === 16 && p.raw.join() === '1000', 'parse: energy field skipped, odd trailing byte ignored, no contact');
  p = L.parseHRM(dv([0x00, 55]));
  ok(p.bpm === 55 && p.raw.length === 0, 'parse: BPM only, no RR');
}

// 4. RMSSD and SDNN against a hand calculation
{
  const raws = [1024, 1034, 1024, 1034, 1024, 1034, 1024];
  const notifs = raws.map((r, i) => ({ t: (i + 1) * 1010, raw: [r] }));
  const S = L.analyseSensor(notifs);
  const ms = raws.map(r => r * 1000 / 1024), d = ms.slice(1).map((x, i) => x - ms[i]);
  const want = Math.sqrt(d.reduce((s, x) => s + x * x, 0) / d.length);
  near(S.rmssd, want, 1e-9, 'RMSSD matches hand calculation');
  const m = ms.reduce((s, x) => s + x, 0) / ms.length;
  near(S.sdnn, Math.sqrt(ms.reduce((s, x) => s + (x - m) ** 2, 0) / (ms.length - 1)), 1e-9, 'SDNN matches hand calculation');
}

// 5. beat timeline: lost notifications become gaps; late ones and cadence slips do not
for (const empties of [true, false]) {
  const H = heart(10), label = empties ? 'Polar-style, sends empties' : 'once a second, skips empties';
  const s = strap(H, { mode: 'polar', empties, lose: 0.01, late: 0.01 });
  const B = L.buildBeats(s.notifs);
  // which received notification follows each loss with beats? its first beat must be a gap
  const firstBeat = new Map(); let bi = 0;
  s.notifs.forEach(n => { if (n.raw.length) { firstBeat.set(n, bi); bi += n.raw.length; } });
  const all = [...s.notifs.map(n => ({ n, lost: false })), ...s.lost.map(x => ({ n: x.n, lost: true }))].sort((p, q) => p.n.t - q.n.t);
  let need = 0, caught = 0;
  all.forEach((e, k) => {
    if (!e.lost || !e.n.raw.length) return;
    const nxt = all.slice(k + 1).find(f => !f.lost && f.n.raw.length);
    if (!all.slice(0, k).some(f => !f.lost && f.n.raw.length)) return;   // lost before the first beat arrived: nothing to break
    // a late packet just before a loss is indistinguishable from a loss just before
    // a late packet, so the mark may land one packet early; that costs one difference
    const prv = all.slice(0, k).reverse().find(f => !f.lost && f.n.raw.length);
    const early = prv && all.slice(0, k).reverse().find(f => !f.lost) === prv && B[firstBeat.get(prv.n)].gap;
    if (nxt) { need++; if (B[firstBeat.get(nxt.n)].gap || early) caught++; }
  });
  const gaps = B.filter(b => b.gap).length;
  ok(need > 0 && caught === need, `${label}: all ${need} losses that cost beats are gaps`);
  ok(gaps - caught <= (empties ? s.lates : s.lates + B.length * 0.12),
    `${label}: ${gaps - caught} extra gap marks (harmless: each costs one successive difference)`);
  // between gaps, spacing comes from summed intervals, so it must be exact to the truth.
  // Map each stretch onto the true beats by sequence: find where its first five
  // intervals occur in the truth, then walk forward beat for beat.
  const Hraw = H.map(h => Math.round(h.rr / L.RR_UNIT));
  const segsB = []; B.forEach((b, i) => { if (i === 0 || b.gap) segsB.push([]); segsB[segsB.length - 1].push(b); });
  let worst = 0;
  for (const sg of segsB) {
    if (sg.length < 25) continue;
    const body = sg.slice(2);   // the first beats can belong to a packet marked one early (see buildBeats)
    let at = -1;
    for (let q = 0; q + 5 < Hraw.length && at < 0; q++)
      if (Math.abs(H[q].t - body[0].t) < 3000 && [0, 1, 2, 3, 4].every(k => Hraw[q + k] === body[k].raw)) at = q;
    if (at < 0) { worst = Infinity; continue; }
    const e = body.map((b, k) => b.t - H[at + k].t), m = Math.min(...e);
    worst = Math.max(worst, Math.max(...e) - m);
  }
  // each interval is rounded to 1/1024 s, so summed spacing random-walks ~0.28·√n ms;
  // the matcher's running offset absorbs that. Anything worse is a real error.
  ok(worst < 4 * 0.28 * Math.sqrt(B.length), `${label}: beat spacing within each stretch exact to ${worst.toFixed(2)} ms (rounding walk bound ${(4 * 0.28 * Math.sqrt(B.length)).toFixed(1)})`);
}

// 6. a doubled interval (missed beat) is an artifact; normal RSA swings are not
{
  const H = heart(6);
  const S = L.analyseSensor(strap(H, { mode: 'perbeat' }).notifs);
  ok(S.artifacts === 0, `clean strap, ±75 ms breathing swing: ${S.artifacts} artifacts`);
  // two misses in a row make one tripled interval: one artifact per run of misses
  const sm = strap(H, { mode: 'perbeat', miss: 0.02 }), M = L.analyseSensor(sm.notifs);
  ok(sm.runs >= 2 && M.artifacts === sm.runs, `strap missing 2% of beats: ${M.artifacts} artifacts for ${sm.runs} runs of missed beats (${sm.misses} beats)`);
}

// 6b. regressions found in the browser demo: a per-beat strap that batches and
// drops packets must still read as per-beat, and a missed beat that also starts a
// gap must not become the reference that flags every normal beat after it
{
  const H = heart(8);
  const per = strap(H, { mode: 'perbeat', batch: 0.3, lose: 0.02, late: 0.02, miss: 0.01, lat: [30, 120] });
  ok(L.tracksBeats(per.notifs) === true, 'lossy, batching per-beat strap reads as per-beat');
  ok(L.tracksBeats(strap(H, { mode: 'polar', lose: 0.02, late: 0.02 }).notifs) === false, 'Polar-style strap reads as clocked');
  ok(L.tracksBeats(strap(H, { mode: 'polar', empties: false, lose: 0.02 }).notifs) === false, 'clocked strap without empty packets reads as clocked');
  const M = L.analyseSensor(per.notifs);
  ok(M.artifacts <= per.runs + 2, `no artifact cascade after gaps: ${M.artifacts} artifacts for ${per.runs} runs of missed beats`);
  const S = L.analyseSensor(strap(H, { mode: 'perbeat', batch: 0.3 }).notifs);
  ok(S.gaps === 0, `batched beats on a clean per-beat strap are not gaps (${S.gaps})`);
}

// 7. the breathing wave is found at the right rate and size
{
  const S = L.analyseSensor(strap(heart(8), { mode: 'perbeat' }).notifs);
  near(S.wave.perMin, 6, 0.15, 'breathing wave rate (breaths/min)');
  near(S.wave.ampMs, 75, 8, 'breathing wave amplitude (ms)');
}

// 8. signatures: genuine timing vs intervals computed from whole BPM
{
  const H = heart(8);
  const real = L.analyseSensor(strap(H).notifs), fake = L.analyseSensor(strap(H, { fakeBpm: true }).notifs);
  ok(real.sig.intBpmShare < 0.15, `genuine strap whole-BPM share ${(100 * real.sig.intBpmShare).toFixed(1)}%`);
  ok(fake.sig.intBpmShare > 0.95, `BPM-derived strap whole-BPM share ${(100 * fake.sig.intBpmShare).toFixed(1)}%`);
  near(real.sig.resolutionMs, 1000 / 1024, 1e-9, 'resolution of a 1/1024 s strap');
  const v = L.verdictFor(real, fake, L.comparePair(real, fake));
  ok(v.level === 'bad' && /whole-number/.test(v.lines.join(' ')), 'verdict calls out the BPM-derived strap');
  ok(!/Record at least/.test(v.lines.join(' ')), 'a long recording that will not pair is not told to record longer');
  const short = L.analyseSensor(strap(heart(3)).notifs), short2 = L.analyseSensor(strap(heart(3), { mode: 'perbeat' }).notifs);
  ok(/Record at least/.test(L.verdictFor(short, short2, L.comparePair(short, short2)).lines[0]), 'a 3-minute recording is told to record longer');
}

// 9. two good straps on one heart: Polar-style A, per-beat B with drift, losses, late packets, missed beats
{
  const H = heart(10);
  const am = strap(H, { mode: 'polar', lose: 0.01, late: 0.01 }), A = L.analyseSensor(am.notifs);
  const bm = strap(H, { mode: 'perbeat', drift: 8e-5, lose: 0.01, late: 0.01, miss: 0.004, lat: [30, 120] }), B = L.analyseSensor(bm.notifs);
  const C = L.comparePair(A, B);
  const lostBeats = [...am.lost, ...bm.lost].reduce((t, x) => t + x.n.raw.length, 0) + bm.misses;
  const ceiling = 100 * (1 - lostBeats / A.n);
  if (process.env.DEBUG) {
    const mA = new Set(C.pairs.map(p => p[0])); let run = null; const runs = [];
    A.beats.forEach((b, i) => { if (!mA.has(i)) { if (run && run.e === i - 1) run.e = i; else { run = { s: i, e: i, t: Math.round(b.t / 1000) }; runs.push(run); } } });
    console.log('unmatched A runs', runs.map(r => `${r.t}s×${r.e - r.s + 1}`).join(' '));
    console.log('A gaps', A.beats.filter(b => b.gap).map(b => Math.round(b.t / 1000)).join(' '), '| B gaps', B.beats.filter(b => b.gap).map(b => Math.round((b.t - C.offsetMs) / 1000)).join(' '));
  }
  ok(C.matchedPct > ceiling - 1.5, `beats matched ${C.matchedPct.toFixed(1)}% (radio and misses allow at most ${ceiling.toFixed(1)}%)`);
  ok(C.detA + C.detB <= bm.misses + 1, `only B's ${bm.misses} missed beats show as detection differences (A only ${C.detA}, B only ${C.detB})`);
  ok(C.detectPct >= 100 * (1 - (bm.misses + 1) / A.n), `beats both straps detected, radio losses aside: ${C.detectPct.toFixed(1)}% (B missed ${bm.misses})`);
  near(C.bias, -0.08, 0.3, 'mean difference A−B (80 ppm drift on 1000 ms = −0.08 ms)');
  if (process.env.DEBUG) {
    const bad = C.pairs.map((p, k) => [p, k]).filter(([p, k]) => C.valid[k] && Math.abs(A.beats[p[0]].rr - B.beats[p[1]].rr) > 2);
    if (bad.length) { const [p0] = bad[0]; const pr = new Map(C.pairs.map(p => [p[0], p[1]]));
      for (let i = p0[0] - 4; i <= p0[0] + 4; i++) { const j = pr.get(i); console.log('   A', i, A.beats[i].raw, A.beats[i].gap ? 'gap' : '   ', A.flags[i] ? 'art' : '   ', '->', j === undefined ? '-' : `B ${j} ${B.beats[j].raw}${B.beats[j].gap ? ' gap' : ''}`); }
      console.log('   B', B.beats.slice(p0[1] - 5, p0[1] + 5).map((x, k) => `${p0[1] - 5 + k}:${x.raw}${x.gap ? 'g' : ''}${B.flags[p0[1] - 5 + k] ? 'a' : ''}`).join(' ')); }
    console.log('bad pairs', bad.length, bad.slice(0, 8).map(([p]) => `A${p[0]}:${A.beats[p[0]].raw}/B${p[1]}:${B.beats[p[1]].raw} res ${(B.beats[p[1]].t - A.beats[p[0]].t).toFixed(0)}`).join('  '));
  }
  ok(Math.abs(C.loa[0]) < 2 && Math.abs(C.loa[1]) < 2, `limits of agreement ${C.loa[0].toFixed(2)} to ${C.loa[1].toFixed(2)} ms (quantisation only)`);
  ok(C.rmssdDiffPct < 2, `RMSSD on matched beats differs ${C.rmssdDiffPct.toFixed(2)}%`);
  const v = L.verdictFor(A, B, C), want = C.detectPct >= 99 ? 'good' : 'mid';
  ok(v.level === want, `verdict ${want} for ${bm.misses} missed beats — ` + v.lines[0]);
}

// 10. a strap that smooths its intervals is caught by RMSSD and the breathing wave
{
  const H = heart(10);
  const A = L.analyseSensor(strap(H).notifs), B = L.analyseSensor(strap(H, { mode: 'perbeat', smooth: 0.6 }).notifs);
  const C = L.comparePair(A, B), v = L.verdictFor(A, B, C);
  ok(C.rmssdDiffPct > 20, `smoothing strap: RMSSD differs ${C.rmssdDiffPct.toFixed(1)}%`);
  ok(B.wave.ampMs < 0.95 * A.wave.ampMs, `smoothing strap: breathing wave ±${B.wave.ampMs.toFixed(0)} vs ±${A.wave.ampMs.toFixed(0)} ms`);
  ok(v.level === 'bad', 'verdict: not interchangeable — ' + v.lines[0]);
}

// 10a. found on real straps: a Polar H10 delivered every interval 2–3 s after a
// Coospo delivered the same one. The first version searched ±1.5 s, paired every
// beat with the wrong one, and called two near-identical straps not interchangeable.
for (const lag of [2600, -2600, 4500]) {
  const H = heart(8);
  const am = strap(H, { mode: 'polar', lose: 0.01, delay: Math.max(0, lag) }), A = L.analyseSensor(am.notifs);
  const bm = strap(H, { mode: 'polar', empties: true, lose: 0.01, delay: Math.max(0, -lag) }), B = L.analyseSensor(bm.notifs);
  const C = L.comparePair(A, B), v = L.verdictFor(A, B, C);
  const ceiling = 100 * (1 - [...am.lost, ...bm.lost].reduce((t, x) => t + x.n.raw.length, 0) / A.n);
  if (process.env.DEBUG) {
    const bad = C.pairs.filter((p, k) => C.valid[k] && Math.abs(A.beats[p[0]].rr - B.beats[p[1]].rr) > 1.5);
    if (bad.length) { const i0 = bad[0][0]; const pr = new Map(C.pairs.map(p => [p[0], p[1]]));
      for (let i = i0 - 4; i <= i0 + 4; i++) { const j = pr.get(i); console.log('   A', i, A.beats[i].raw, A.beats[i].gap ? 'gap' : '', '->', j === undefined ? '-' : `B ${j} ${B.beats[j].raw}${B.beats[j].gap ? ' gap' : ''} res ${(B.beats[j].t - A.beats[i].t).toFixed(1)}`); }
      const j0 = bad[0][1]; console.log('   B around', B.beats.slice(j0 - 4, j0 + 5).map((b, k) => `${j0 - 4 + k}:${b.raw}${b.gap ? 'g' : ''}`).join(' ')); }
    { const mA = new Set(C.pairs.map(p => p[0])); let run = null; const runs = [];
      A.beats.forEach((x, i) => { if (!mA.has(i)) { if (run && run.e === i - 1) run.e = i; else { run = { s: i, e: i, t: Math.round(x.t / 1000) }; runs.push(run); } } });
      console.log('   unmatched A', runs.map(r => `${r.t}s×${r.e - r.s + 1}`).join(' '), '| A gaps', A.beats.filter(x => x.gap).map(x => Math.round(x.t / 1000)).join(' '), '| B gaps(A time)', B.beats.filter(x => x.gap).map(x => Math.round((x.t - C.offsetMs) / 1000)).join(' ')); }
    console.log('lag', lag, 'detA', C.detA, 'detB', C.detB, 'detect', C.detectPct.toFixed(2), 'off pairs', bad.map(p => `${Math.round(A.beats[p[0]].t / 1000)}s:${A.beats[p[0]].raw}/${B.beats[p[1]].raw}${A.beats[p[0]].gap ? 'gA' : ''}${B.beats[p[1]].gap ? 'gB' : ''}`).join(' '));
  }
  ok(Math.abs(C.bias) < 0.5 && Math.abs(C.loa[1]) < 2 && C.matchedPct > ceiling - 2.5,
    `strap ${lag > 0 ? 'A' : 'B'} ${Math.abs(lag)} ms behind: bias ${C.bias.toFixed(2)} ms, LoA ${C.loa[0].toFixed(1)} to ${C.loa[1].toFixed(1)}, matched ${C.matchedPct.toFixed(1)}%`);
  ok(v.level === 'good', `…and the verdict is interchangeable`);
}

// 10b. perfect timing but 3% missed beats: detection, not radio, so it counts
{
  const H = heart(10);
  const A = L.analyseSensor(strap(H).notifs), sb = strap(H, { mode: 'perbeat', miss: 0.06 });
  const B = L.analyseSensor(sb.notifs), C = L.comparePair(A, B), v = L.verdictFor(A, B, C);
  // misses in the first or last two seconds fall outside the compared window
  // at 6% misses some fall in runs, and a tripled interval costs extra differences
  ok(C.detA + C.detB <= 1.4 * sb.misses + 2 && C.detA + C.detB >= sb.misses - 3, `${sb.misses} missed beats → ${C.detA + C.detB} counted as detection errors`);
  ok(v.level === 'bad', 'verdict on a strap that misses 6% of beats — ' + v.lines[0]);
}

// 10c. a long session with a strap that misses beats: every miss moves one strap's
// beat count against the other, ~50 by the end. A band fixed to the opening lag
// drifted out and doubled the count; the band now follows time.
{
  const H = heart(30);
  const A = L.analyseSensor(strap(H, { lose: 0.005 }).notifs), sb = strap(H, { mode: 'perbeat', miss: 0.03, lose: 0.005 });
  const B = L.analyseSensor(sb.notifs), C = L.comparePair(A, B);
  ok(C.detA + C.detB <= 1.3 * sb.misses + 3 && Math.abs(C.loa[1]) < 2, `30 min, ${sb.misses} missed beats → ${C.detA + C.detB} detection differences, LoA ±${Math.abs(C.loa[1]).toFixed(1)} ms`);
}

// 11. B starts 40 s late and loses a 6 s burst: matching recovers
{
  const H = heart(8);
  const A = L.analyseSensor(strap(H).notifs);
  const sb = strap(H, { mode: 'perbeat', start: 40000, lat: [30, 120] });
  sb.notifs = sb.notifs.filter(n => n.t < 200000 || n.t > 206000);
  const B = L.analyseSensor(sb.notifs), C = L.comparePair(A, B);
  ok(B.gaps >= 1, `burst loss marked as ${B.gaps} gap(s)`);
  ok(C.matchedPct > 97 && Math.abs(C.bias) < 0.5, `late start + burst loss: matched ${C.matchedPct.toFixed(1)}%, bias ${C.bias.toFixed(2)} ms`);
}

// 12. raw CSV round-trips to identical results
{
  const H = heart(6);
  const rec = { A: strap(H).notifs, B: strap(H, { mode: 'perbeat' }).notifs, names: { A: 'Polar H10 1A2B', B: 'Coospo, H808S' }, started: '2026-11-29T21:00:00Z' };
  rec.A[3].contact = null; rec.B[5].contact = false; rec.B[7].raw = [];
  [...rec.A, ...rec.B].forEach(n => { n.t = Math.round(n.t * 1000) / 1000; });   // as the page stores them
  const back = L.fromRawCsv(L.toRawCsv(rec));
  const c1 = L.comparePair(L.analyseSensor(rec.A), L.analyseSensor(rec.B));
  const c2 = L.comparePair(L.analyseSensor(back.A), L.analyseSensor(back.B));
  ok(back.A.length === rec.A.length && back.B.length === rec.B.length, 'CSV: every notification survives');
  ok(back.A[3].contact === null && back.B[5].contact === false && back.B[7].raw.length === 0, 'CSV: contact states and empty RR survive');
  ok(back.names.B === 'Coospo, H808S' && back.started === rec.started, 'CSV: names (with a comma) and start time survive');
  ok(c2.bias === c1.bias && c2.n === c1.n && c2.rmssdA === c1.rmssdA, 'CSV: comparison identical after round trip');
}

console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.');
process.exitCode = failed ? 1 : 0;
