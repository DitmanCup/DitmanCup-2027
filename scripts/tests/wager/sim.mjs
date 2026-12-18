import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import { loadModel } from './load-model.mjs';
import { fileURLToPath } from 'url';
const R = fileURLToPath(new URL('../../../supabase/', import.meta.url));
const SEED = Number(process.env.SEED || 7);
let s = SEED; const rand = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
const gauss = () => { let u = 0; while (!u) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); };
const uid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const ADMIN = '27e68739-f0d9-414e-a63f-f58ed15538d6';
const M0 = loadModel({}); const NAMES = M0.SIM_RUNNER_NAMES;
const qt = {}; NAMES.forEach((n, i) => { qt[n] = M0.parseRaceTime(M0.SIM_RUNNER_PBS[i]) * 1.012; });
const M = loadModel(qt);
const db = new PGlite();
await db.exec(`create role anon; create role authenticated; create schema auth; create table auth.users (id uuid primary key);
 create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.sub', true), '')::uuid $$;
 create function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.role', true), '') $$;`);
const NU = 92, users = Array.from({ length: NU }, (_, i) => uid(i + 1));
await db.exec(`insert into auth.users values ('${ADMIN}')` + users.map(u => `,('${u}')`).join(''));
await db.exec(fs.readFileSync(R + 'predictions.sql', 'utf8'));
await db.exec(`insert into public.profiles (user_id, name) values ` + users.map((u, i) => `('${u}', '${i < 32 ? NAMES[i] : 'viewer' + i}')`).join(','));
await db.exec(fs.readFileSync(R + 'wager.sql', 'utf8'));
await db.exec(`update public.wager_config set daily_enabled = true, pred_enabled = true;`);
if (process.env.PRICE_ROLE) await db.exec(`update public.shop_items set price = ${Number(process.env.PRICE_ROLE)} where id = 'discord-role'; update public.shop_items set price = ${Number(process.env.PRICE_VIP)} where id = 'twitch-vip';`);
await db.exec(`set role authenticated;`);
const as = async u => { await db.query(`select set_config('request.sub', $1, false)`, [u]); };
const call = async (u, sql, params) => { await as(u); try { await db.query(sql, params); return ''; } catch (e) { return e.message; } };
const STRATS = ['favorito', 'sorpresa', 'aleatorio', 'todo', 'props', 'conservador', 'inactivo'];
const strat = users.map((_, i) => STRATS[i % STRATS.length]);
const bal = {}; const refresh = async () => { await db.exec('reset role'); (await db.query(`select user_id, balance from public.wallets`)).rows.forEach(r => { bal[r.user_id] = Number(r.balance); }); await db.exec('set role authenticated'); };
await refresh();
const errs = {}; const bump = e => { const k = e.replace(/^error: /i, '').slice(0, 40); errs[k] = (errs[k] || 0) + 1; };
let dailyPaid = 0, stakesTotal = 0, bets = { n: 0, by: {} };
const stratStats = {}; STRATS.forEach(k => { stratStats[k] = { staked: 0, returned: 0, n: 0 }; });
const betOn = async (i, market, pick, stake, kind) => {
  const u = users[i]; stake = Math.floor(Math.min(stake, 10000, bal[u]));
  if (stake < 10) return;
  const e = await call(u, `select public.wager_place_bet($1, $2, $3)`, [market, pick, stake]);
  if (e) { bump(e); return; }
  bal[u] -= stake; stakesTotal += stake; bets.n++; bets.by[kind] = (bets.by[kind] || 0) + 1;
  stratStats[strat[i]].staked += stake; stratStats[strat[i]].n++;
};
const iso = ms => new Date(Date.now() + ms).toISOString();
// ---- torneo: campeon por runner ----
const tab = M.wgChampionTable();
const chs = tab.map((r, i) => ({ id: 'c' + (i + 1), label: r.name, odds: M.wgTourOdds(r.p) }));
console.log('overround campeon:', chs.reduce((a, c) => a + 1 / c.odds, 0).toFixed(2));
await call(ADMIN, `select public.wager_admin_upsert_tour('tour:champ', 'Champion', $1::jsonb, $2)`, [JSON.stringify(chs), iso(86400e3 * 30)]);
for (let i = 0; i < NU; i++) {
  const k = strat[i];
  if (k === 'favorito') await betOn(i, 'tour:champ', chs[0].id, bal[users[i]] * 0.05, 'tour');
  else if (k === 'aleatorio') await betOn(i, 'tour:champ', chs[Math.floor(rand() * 8)].id, bal[users[i]] * 0.05, 'tour');
  else if (k === 'sorpresa') await betOn(i, 'tour:champ', chs[16 + Math.floor(rand() * 16)].id, bal[users[i]] * 0.05, 'tour');
}
// ---- 21 dias de fase de grupos: 3 partidas por dia ----
const DAYS = Number(process.env.DAYS || 21), MPD = 3; let mcount = 0; const seenProp = { yes: 0, n: 0 };
const snaps = [];
let bought = new Set(), boughtDay = {}; const vip = new Set(), vipDay = {}; const ROLEP = Number(process.env.PRICE_ROLE || 15000), VIPP = Number(process.env.PRICE_VIP || 30000);
for (let d = 0; d < DAYS; d++) {
  if (d > 0) await db.exec(`reset role; update public.wallets set last_daily = last_daily - 1 where last_daily is not null; set role authenticated;`);
  // bono diario
  for (let i = 0; i < NU; i++) {
    if (rand() > (strat[i] === 'inactivo' ? 0.3 : 0.75)) continue;
    const b0 = bal[users[i]]; const e = await call(users[i], `select public.wager_claim_daily()`);
    if (e) { bump(e); continue; }
    await refresh(); dailyPaid += bal[users[i]] - b0;
  }
  await refresh();
  for (let g = 0; g < MPD; g++) {
    const pool = [...NAMES].sort(() => rand() - 0.5); const a = pool[0], b = pool[1]; mcount++;
    const mid = `G|${d}|${g}|${a}|${b}`;
    const o = M.wgOdds(qt[a], qt[b]); const m = { id: mid, a, b, when: new Date(Date.now() + 86400e3) };
    await call(ADMIN, `select public.wager_admin_upsert_market($1,$2,$3,$4,$5,$6)`, [mid, a, b, o.a, o.b, iso(86400e3)]);
    const specs = M.wgPropSpecs(m);
    for (const sp of specs) await call(ADMIN, `select public.wager_admin_upsert_prop($1,$2,$3,$4,$5,'Yes','No',$6,$7,$8)`, [sp.id, sp.title, sp.stat, sp.line, mid, sp.odds.a, sp.odds.b, iso(86400e3)]);
    const favA = qt[a] <= qt[b];
    for (let i = 0; i < NU; i++) {
      const u = users[i], k = strat[i], B = bal[u];
      if (k === 'favorito') await betOn(i, mid, favA ? 'a' : 'b', B * 0.10, 'match');
      else if (k === 'sorpresa') await betOn(i, mid, favA ? 'b' : 'a', B * 0.10, 'match');
      else if (k === 'aleatorio') await betOn(i, mid, rand() < 0.5 ? 'a' : 'b', B * (0.05 + rand() * 0.15), 'match');
      else if (k === 'todo') { if (g === 0) await betOn(i, mid, rand() < 0.5 ? 'a' : 'b', B, 'match'); }
      else if (k === 'conservador') await betOn(i, mid, favA ? 'a' : 'b', B * 0.02, 'match');
      else if (k === 'props') for (const sp of specs) await betOn(i, sp.id, 'a', B * 0.04, 'prop');
    }
    // resultado
    const tA = qt[a] * 1.02 + 150 * gauss(), tB = qt[b] * 1.02 + 150 * gauss(); const res = { a, b, tA, tB };
    await call(ADMIN, `select public.wager_admin_settle($1,$2)`, [mid, tA < tB ? 'a' : 'b']);
    for (const sp of specs) { const w = M.wgPropWinner({ stat: sp.stat, line: sp.line }, res); await call(ADMIN, `select public.wager_admin_settle($1,$2)`, [sp.id, w]); seenProp.n++; if (w === 'a') seenProp.yes++; }
    // predicciones: 40% de los usuarios; acierta el ganador con prob del favorito y a veces la diferencia
    const under = favA ? 'b' : 'a', winner = tA < tB ? 'a' : 'b', rows = [];
    for (let i = 0; i < NU; i++) if (rand() < 0.4 && strat[i] !== 'inactivo') {
      const pick = rand() < 0.6 ? (favA ? 'a' : 'b') : under; if (pick !== winner) continue;
      const diffOk = rand() < 0.15; rows.push({ user: users[i], pts: diffOk ? 8 : (winner === under ? 5 : 3) });
    }
    await call(ADMIN, `select public.wager_admin_pay_predictions($1, $2::jsonb)`, [mid, JSON.stringify(rows)]);
  }
  await refresh();
  // tienda: quien llega a 15000 compra el rol de Discord (una vez)
  for (let i = 0; i < NU; i++) if (!vip.has(i) && bal[users[i]] >= VIPP && bought.has(i)) { const e = await call(users[i], `select public.wager_buy('twitch-vip')`); if (!e) { vip.add(i); vipDay[i] = d + 1; await refresh(); } else bump(e); }
  for (let i = 0; i < NU; i++) if (!bought.has(i) && bal[users[i]] >= ROLEP) { const e = await call(users[i], `select public.wager_buy('discord-role')`); if (!e) { bought.add(i); boughtDay[i] = d + 1; await refresh(); } else bump(e); }
  const v = users.map(u => bal[u]).sort((x, y) => x - y);
  snaps.push({ dia: d + 1, mediana: v[v.length >> 1], p10: v[Math.floor(v.length * 0.1)], p90: v[Math.floor(v.length * 0.9)], max: v[v.length - 1], quebrados: v.filter(x => x < 10).length });
}
// ---- campeon ----
let r = rand(), champ = tab[tab.length - 1].name; for (const row of tab) { r -= row.p; if (r <= 0) { champ = row.name; break; } }
await call(ADMIN, `select public.wager_admin_settle('tour:champ', $1)`, ['c' + (tab.findIndex(x => x.name === champ) + 1)]);
await refresh();
// ---- reportes ----
await db.exec(`reset role;`);
const q1 = async sql => (await db.query(sql)).rows[0];
const sumBal = Number((await q1(`select sum(balance) s from public.wallets`)).s);
const st = await q1(`select coalesce(sum(stake),0) st, coalesce(sum(payout),0) po, count(*) n, count(*) filter (where status='won') w from public.wager_bets`);
const gr = await q1(`select coalesce(sum(amount) filter (where reason='welcome'),0) w, coalesce(sum(amount) filter (where reason='prediction'),0) p from public.wager_grants`);
const shop = Number((await q1(`select coalesce(sum(i.price),0) s from public.shop_purchases p join public.shop_items i on i.id = p.item_id`)).s);
const expected = Number(gr.w) + Number(gr.p) + dailyPaid - Number(st.st) + Number(st.po) - shop;
console.log('\nCONSERVACION: saldo total', sumBal, 'esperado', expected, sumBal === expected ? 'OK' : 'FALLA (dif ' + (sumBal - expected) + ')');
const negs = Number((await q1(`select count(*) n from public.wallets where balance < 0`)).n);
console.log('saldos negativos:', negs, negs === 0 ? 'OK' : 'FALLA');
const openBets = Number((await q1(`select count(*) n from public.wager_bets where status='open'`)).n);
console.log('apuestas sin liquidar:', openBets, openBets === 0 ? 'OK' : 'FALLA');
console.log(`apuestas: ${st.n} (ganadas ${st.w}), apostado ${st.st}, pagado ${st.po}, retorno global ${(Number(st.po) / Number(st.st) * 100).toFixed(1)} %`);
console.log('apuestas por tipo:', JSON.stringify(bets.by), '| props que salieron Si:', (seenProp.yes / seenProp.n * 100).toFixed(0) + ' %');
console.log('fuentes de PTAS: bienvenida', gr.w, '| bono diario', dailyPaid, '| predicciones', gr.p, '| tienda (sumidero)', shop);
console.log('errores del servidor durante la simulacion:', JSON.stringify(errs));
console.log('\nEvolucion (mediana / p10 / p90 / max / quebrados):'); snaps.filter((_, i) => i % 5 === 0 || i === DAYS - 1).forEach(x => console.log(' dia', String(x.dia).padStart(2), x.mediana, x.p10, x.p90, x.max, x.quebrados));
const fin = {}; STRATS.forEach(k => { fin[k] = []; }); users.forEach((u, i) => fin[strat[i]].push(bal[u]));
console.log('\nSaldo final por estrategia (mediana / min / max):');
STRATS.forEach(k => { const v = fin[k].sort((a, b) => a - b); console.log(' ', k.padEnd(12), v[v.length >> 1], v[0], v[v.length - 1]); });
const reached = { n: bought.size, dias: Object.values(boughtDay).sort((a, b) => a - b) };
console.log('\nllegaron al rol de Discord (15000):', reached.n, 'de', NU, '| dias en que lo compraron:', reached.dias.join(','));
console.log('con VIP de Twitch (' + VIPP + '):', vip.size, 'de', NU, '| dias:', Object.values(vipDay).sort((a, b) => a - b).join(','));
console.log('gano el campeon:', champ);
if (sumBal !== expected || negs || openBets) process.exitCode = 1;
