import { loadModel } from './load-model.mjs';
const M0 = loadModel({}); const N = M0.SIM_RUNNER_NAMES;
const qt = {}; N.forEach((n, i) => { qt[n] = M0.parseRaceTime(M0.SIM_RUNNER_PBS[i]) * 1.012; });
const M = loadModel(qt);
// EV exacto (normal) de apostar siempre al favorito, siempre al sorpresa y a un lado al azar, promediando todos los cruces posibles
let fav = 0, und = 0, n = 0, worst = 0;
for (let i = 0; i < 32; i++) for (let j = i + 1; j < 32; j++) {
  const a = N[i], b = N[j], o = M.wgOdds(qt[a], qt[b]); const favA = qt[a] <= qt[b];
  const pFav = M.wgNormCdf(Math.abs(qt[a] - qt[b]) / (M.WG_RACE_SD * Math.SQRT2));
  const oF = favA ? o.a : o.b, oU = favA ? o.b : o.a;
  fav += pFav * oF; und += (1 - pFav) * oU; n++;
  worst = Math.max(worst, pFav * oF, (1 - pFav) * oU);
}
console.log('EV promedio favorito', (fav / n).toFixed(3), '| sorpresa', (und / n).toFixed(3), '| mejor caso individual', worst.toFixed(3));
