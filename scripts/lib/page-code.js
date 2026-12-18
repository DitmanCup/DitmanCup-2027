// Carga desde js/script.js las funciones REALES que deciden partidas, cuotas y puntos, para usarlas fuera del navegador
// (el proceso automatico de GitHub Actions y las pruebas). Asi hay una sola fuente de verdad: lo que cambie en la pagina cambia aca.
// Extrae cada funcion o constante por nombre; si alguna se renombra o se borra, falla con un mensaje claro en vez de calcular mal.
const fs = require('fs');
const path = require('path');

function loadPageCode(file) {
  const SRC = fs.readFileSync(file || path.join(__dirname, '..', '..', 'js', 'script.js'), 'utf8');

  const fn = name => {   // "function name(...) { ... }" o "async function name(...) { ... }", por conteo de llaves
    let i = SRC.indexOf('function ' + name + '(');
    if (i < 0) throw new Error('page-code: no encuentro la funcion ' + name + ' en js/script.js');
    if (SRC.slice(i - 6, i) === 'async ') i -= 6;
    const open = SRC.indexOf('{', SRC.indexOf(')', i));
    let depth = 0;
    for (let k = open; k < SRC.length; k++) {
      if (SRC[k] === '{') depth++;
      else if (SRC[k] === '}' && --depth === 0) return SRC.slice(i, k + 1);
    }
    throw new Error('page-code: llaves sin cerrar en ' + name);
  };
  const line = prefix => {   // una linea que empieza con "prefix" (const X = ...;)
    const i = SRC.indexOf('\n' + prefix);
    if (i < 0) throw new Error('page-code: no encuentro "' + prefix + '" en js/script.js');
    return SRC.slice(i + 1, SRC.indexOf('\n', i + 1));
  };
  const block = (prefix, end) => {   // un bloque de varias lineas hasta "end" (por ejemplo "};")
    const i = SRC.indexOf('\n' + prefix);
    if (i < 0) throw new Error('page-code: no encuentro "' + prefix + '" en js/script.js');
    return SRC.slice(i + 1, SRC.indexOf(end, i) + end.length);
  };

  const code = [
    'let lastScheduleRows = null, lastStandingsRows = null;',
    "const t = () => '__none__';   // en el navegador devuelve el texto traducido; aca solo importa que no coincida con ninguna columna",
    line('const SHEET_ID'), line('const sheetCsv'), block('const SHEET_URLS = {', '};'),
    line('const SCHEDULE_TZ_OFFSET'), block('const PRED_CONFIG = {', '};'),
    block('const SIM_RUNNER_NAMES = [', '];'), block('const SIM_RUNNER_PBS = [', '];'),
    line('const WG_MATCH_EDGE'), line('const WG_K'), line('const WG_ODDS_MIN'), line('const WG_CLOSE_SECS'), line('const WG_RACE_SD'),
    line('const WG_PROP_EDGE'), line('const WG_RACE_SLOW'),
    fn('pickVal'), fn('pickKey'), fn('parseScheduleTime'), fn('parseRaceTime'), fn('predSlug'), fn('parseCSV'), fn('csvToObjects'), fn('fetchCSV'),
    fn('predRank'), fn('predMatches'), line('const predHasResult'), line('const predLocked'), fn('predUnderdog'), fn('scorePrediction'),
    fn('wgQualTime'), fn('wgOdds'), fn('wgNormCdf'), fn('wgPb'), fn('wgPropOdds'), fn('wgPropSpecs'), fn('wgPropWinner'),
    `return { setRows(schedule, standings) { lastScheduleRows = schedule; lastStandingsRows = standings; },
      predMatches, predHasResult, predLocked, scorePrediction, wgOdds, wgQualTime, wgPropSpecs, wgPropWinner, fetchCSV, csvToObjects,
      SHEET_URLS, PRED_CONFIG, WG_ODDS_MAX: typeof WG_ODDS_MAX !== 'undefined' ? WG_ODDS_MAX : null };`,
  ].join('\n');
  return new Function('fetch', code)(globalThis.fetch);
}

module.exports = { loadPageCode };
