// Carga el modelo REAL de cuotas desde js/script.js (sin copiarlo), para probarlo en Node
import fs from 'fs';
const SRC = fs.readFileSync(new URL('../../../js/script.js', import.meta.url), 'utf8');

function fn(name) {   // texto de "function name(...) { ... }" por conteo de llaves
  const i = SRC.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('no esta ' + name);
  let j = SRC.indexOf('{', SRC.indexOf(')', i)), d = 0;
  for (let k = j; k < SRC.length; k++) {
    if (SRC[k] === '{') d++;
    else if (SRC[k] === '}' && --d === 0) return SRC.slice(i, k + 1);
  }
  throw new Error('llaves ' + name);
}
function line(prefix) {
  const i = SRC.indexOf('\n' + prefix);
  if (i < 0) throw new Error('no esta ' + prefix);
  return SRC.slice(i + 1, SRC.indexOf('\n', i + 1));
}
function arr(name) {
  const i = SRC.indexOf('const ' + name + ' = [');
  return SRC.slice(i, SRC.indexOf('];', i) + 2);
}

export function loadModel(qualTimes) {
  const code = [
    arr('SIM_RUNNER_NAMES'), arr('SIM_RUNNER_PBS'),
    line('const WG_MATCH_EDGE'), line('const WG_K'), line('const WG_ODDS_MIN'), line('const WG_CLOSE_SECS'), line('const WG_RACE_SD'), line('const WG_PROP_EDGE'), line('const WG_RACE_SLOW'),
    line('const WG_TOUR_K'),
    fn('parseRaceTime'), fn('wgOdds'), fn('wgNormCdf'), fn('wgPb'), fn('wgPropOdds'), fn('wgPropSpecs'), fn('wgPropWinner'),
    fn('wgChampionTable'), line('const wgTourOdds'),
    'return { wgOdds, wgPropSpecs, wgPropWinner, wgChampionTable, wgTourOdds, wgPb, wgNormCdf, parseRaceTime, SIM_RUNNER_NAMES, SIM_RUNNER_PBS, WG_RACE_SD, WG_CLOSE_SECS, WG_ODDS_MAX, WG_ODDS_MIN };',
  ].join('\n');
  // wgQualTime se inyecta; WG_ODDS_MAX tambien (esta en la misma linea que WG_ODDS_MIN)
  return new Function('wgQualTime', code)(n => qualTimes[n] || null);
}
