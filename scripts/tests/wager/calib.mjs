import { loadModel } from './load-model.mjs';
const rnd = () => { let u = 0, v = 0; while (!u) u = Math.random(); v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
// 32 runners: tiempo de clasificatoria = PB * 1.012 (un poco mas lentos que su PB)
const M0 = loadModel({});
const qt = {}; M0.SIM_RUNNER_NAMES.forEach((n, i) => { qt[n] = M0.parseRaceTime(M0.SIM_RUNNER_PBS[i]) * 1.012; });
const M = loadModel(qt);
const S = M.WG_RACE_SD, N = 60000;
const pairs = [[0, 1], [0, 15], [5, 9], [10, 20], [3, 31], [14, 15]];
let worst = 0;
for (const [i, j] of pairs) {
  const a = M.SIM_RUNNER_NAMES[i], b = M.SIM_RUNNER_NAMES[j];
  const m = { id: 'x', a, b, when: new Date(Date.now() + 1e8) };
  const specs = Object.fromEntries(M.wgPropSpecs(m).map(s => [s.stat, s]));
  const cnt = { diff: 0, time: 0, pb: 0, fast: 0 };
  const pa = M.wgPb(a), pb = M.wgPb(b);
  for (let k = 0; k < N; k++) {
    const tA = qt[a] * 1.02 + S * rnd(), tB = qt[b] * 1.02 + S * rnd();
    if (Math.abs(tA - tB) < 120) cnt.diff++;
    if (Math.min(tA, tB) < specs.time.line) cnt.time++;
    if (tA < pa || tB < pb) cnt.pb++;
    if ((tA < tB) === (qt[a] < qt[b])) cnt.fast++;
  }
  const ob = M.wgOdds(qt[a], qt[b]);
  const pFavOdds = 1 / Math.max(ob.a, ob.b) ; // no usado
  const fastIsA = qt[a] <= qt[b];
  const pModelFast = 1 / (qt[a] === qt[b] ? 2 : (fastIsA ? ob.a : ob.b)); // cuota justa de partido (sin clamp)
  const row = { par: `${a} vs ${b}`, diff: [specs.diff.p.toFixed(3), (cnt.diff / N).toFixed(3)], time: [specs.time.p.toFixed(3), (cnt.time / N).toFixed(3)],
    pb: specs.pb ? [specs.pb.p.toFixed(3), (cnt.pb / N).toFixed(3)] : null, favGana_real: (cnt.fast / N).toFixed(3), favGana_cuotaPartido: pModelFast.toFixed(3) };
  console.log(JSON.stringify(row));
  worst = Math.max(worst, Math.abs(specs.diff.p - cnt.diff / N), Math.abs(specs.time.p - cnt.time / N));
}
console.log('peor desvio diff/time (formula vs simulacion):', worst.toFixed(4), worst < 0.01 ? 'OK' : 'FALLA');
