// Merchant's Wager: publica las partidas con sus cuotas, las cierra con el resultado de la hoja y paga el bono de predicciones.
// Lo corre .github/workflows/wager-sync.yml cada pocos minutos, asi no depende de que haya un navegador abierto.
//
// Hace lo mismo que el boton "Sync" del panel de admin (wgAdminSync en js/script.js) y usa las MISMAS funciones de la pagina
// (scripts/lib/page-code.js las carga de js/script.js). Es seguro correrlo muchas veces: el SQL no repite nada.
// Necesita el secreto SUPABASE_SERVICE_KEY (clave de servicio de Supabase, ver README del workflow). Sin el, no hace nada.
const { loadPageCode } = require('./lib/page-code');

function makeRest(url, key, fetchFn) {
  const headers = { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };
  const check = async (res, what) => { if (!res.ok) throw new Error(`${what}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`); return res; };
  return {
    async get(pathAndQuery) {
      return (await check(await fetchFn(`${url}/rest/v1/${pathAndQuery}`, { headers, signal: AbortSignal.timeout(30000) }), 'GET ' + pathAndQuery.split('?')[0])).json();
    },
    async rpc(name, args) {
      await check(await fetchFn(`${url}/rest/v1/rpc/${name}`, { method: 'POST', headers, body: JSON.stringify(args), signal: AbortSignal.timeout(30000) }), 'RPC ' + name);
    },
  };
}

async function getAll(rest, table, columns, order) {   // PostgREST entrega como maximo 1000 filas por pedido
  const out = [];
  for (let offset = 0; ; offset += 1000) {
    const page = await rest.get(`${table}?select=${columns}&order=${order}&limit=1000&offset=${offset}`);
    out.push(...page);
    if (page.length < 1000) return out;
  }
}

// Una pasada completa. `page` es lo que devuelve loadPageCode (con las filas de la hoja ya cargadas); `rest` es el cliente de Supabase.
async function sync({ page, rest, log = () => {} }) {
  const cfg = (await rest.get('wager_config?select=*&id=eq.1'))[0];
  if (!cfg) { log('Falta la configuracion del Wager (wager_config): corre supabase/wager.sql.'); return { skipped: true }; }
  if (!cfg.active) { log('El Wager esta desactivado (wager_config.active = false).'); return { skipped: true }; }

  const markets = await getAll(rest, 'wager_markets', '*', 'match_id');
  const byId = new Map(markets.map(m => [m.match_id, m]));
  const matches = page.predMatches(), matchById = new Map(matches.map(m => [m.id, m]));
  let up = 0, st = 0, pp = 0;
  const same = (a, b) => Number(a) === Number(b);

  for (const m of matches) {
    const mk = byId.get(m.id);
    if (mk && mk.winner == null && page.predHasResult(m)) {
      await rest.rpc('wager_admin_settle', { p_match: m.id, p_winner: m.tA < m.tB ? 'a' : 'b' });
      st++; log(`Cerrada ${m.a} vs ${m.b}: gana ${m.tA < m.tB ? m.a : m.b}`);
    } else if (!page.predLocked(m) && m.when) {
      const o = page.wgOdds(page.wgQualTime(m.a), page.wgQualTime(m.b));
      if (o && (!mk || !same(mk.odds_a, o.a) || !same(mk.odds_b, o.b) || mk.a !== m.a || mk.b !== m.b || new Date(mk.start_at).getTime() !== m.when.getTime())) {
        await rest.rpc('wager_admin_upsert_market', { p_match: m.id, p_a: m.a, p_b: m.b, p_odds_a: o.a, p_odds_b: o.b, p_start: m.when.toISOString() });
        up++; log(`Publicada ${m.a} vs ${m.b}: ${o.a} / ${o.b}`);
      }
    }
    if (!page.predLocked(m) && m.when) {   // estadisticas de la partida
      for (const sp of page.wgPropSpecs(m)) {
        const pk = byId.get(sp.id);
        if (pk && pk.winner != null) continue;
        if (!pk || !same(pk.odds_a, sp.odds.a) || !same(pk.odds_b, sp.odds.b) || (sp.line != null && !same(pk.line, sp.line)) || pk.title !== sp.title || new Date(pk.start_at).getTime() !== m.when.getTime()) {
          await rest.rpc('wager_admin_upsert_prop', { p_id: sp.id, p_title: sp.title, p_stat: sp.stat, p_line: sp.line, p_parent: m.id,
            p_a: 'Yes', p_b: 'No', p_odds_a: sp.odds.a, p_odds_b: sp.odds.b, p_start: m.when.toISOString() });
          up++;
        }
      }
    }
  }
  for (const mk of markets) {   // estadisticas automaticas cuya partida ya termino
    if (mk.kind !== 'prop' || !mk.stat || mk.winner != null) continue;
    const m = matchById.get(mk.parent);
    if (!m || !page.predHasResult(m)) continue;
    const w = page.wgPropWinner(mk, m);
    if (!w) continue;
    await rest.rpc('wager_admin_settle', { p_match: mk.match_id, p_winner: w });
    st++;
  }

  if (cfg.pred_enabled) {   // bono de predicciones: una vez por partida terminada, solo pronosticos guardados antes de que empiece
    const paid = new Set((await rest.get('wager_pred_paid?select=match_id&limit=10000')).map(r => r.match_id));
    const due = matches.filter(m => page.predHasResult(m) && m.when && !paid.has(m.id));
    if (due.length) {
      const rows = await getAll(rest, 'predictions', 'user_id,match_id,pick,diff,updated_at', 'match_id,user_id');
      for (const m of due) {
        const list = [];
        rows.forEach(r => {
          if (r.match_id !== m.id || new Date(r.updated_at) >= m.when) return;
          const sc = page.scorePrediction({ pick: r.pick, diff: r.diff }, m);
          if (sc && sc.pts > 0) list.push({ user: r.user_id, pts: sc.pts });
        });
        await rest.rpc('wager_admin_pay_predictions', { p_match: m.id, p_rows: list });
        pp += list.length; log(`Bono de predicciones de ${m.a} vs ${m.b}: ${list.length} jugadores`);
      }
    }
  }
  return { up, st, pp };
}

async function main() {
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!key) { console.log('Falta el secreto SUPABASE_SERVICE_KEY: no hay nada que hacer (ver .github/workflows/wager-sync.yml).'); return; }
  const page = loadPageCode();
  const url = page.PRED_CONFIG.supabaseUrl;
  if (!page.SHEET_URLS.schedule) { console.log('La hoja del calendario todavia no esta configurada (SHEET_URLS.schedule en js/script.js): no hay partidas.'); return; }
  const [schedule, standings] = await Promise.all([page.fetchCSV(page.SHEET_URLS.schedule), page.SHEET_URLS.standings ? page.fetchCSV(page.SHEET_URLS.standings) : []]);
  page.setRows(schedule, standings);
  const r = await sync({ page, rest: makeRest(url, key, fetch), log: s => console.log(s) });
  console.log(r.skipped ? 'Nada para hacer.' : `Listo: ${r.up} publicadas o actualizadas, ${r.st} cerradas, ${r.pp} pagos de predicciones.`);
}

module.exports = { sync, makeRest };
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
