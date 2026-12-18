// Prueba de punta a punta del proceso automatico (scripts/wager-sync.js): hoja de ejemplo -> funciones reales de la pagina -> SQL real
// en un Postgres local, entrando como "service_role" (la clave de servicio) y no como el admin de la pagina.
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const { loadPageCode } = require('../../lib/page-code.js');
const { sync } = require('../../wager-sync.js');
const R = fileURLToPath(new URL('../../../supabase/', import.meta.url));

const ADMIN = '27e68739-f0d9-414e-a63f-f58ed15538d6';
const U = [1, 2, 3].map(n => `0000000${n}-0000-4000-8000-000000000000`);
const db = new PGlite();
await db.exec(`create role anon; create role authenticated; create role service_role; create schema auth; create table auth.users (id uuid primary key);
 create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.sub', true), '')::uuid $$;
 create function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.role', true), '') $$;
 insert into auth.users values ('${ADMIN}'), ('${U[0]}'), ('${U[1]}'), ('${U[2]}');`);
await db.exec(fs.readFileSync(R + 'predictions.sql', 'utf8'));
await db.exec(`insert into public.profiles (user_id, name) values ('${U[0]}', 'Uno'), ('${U[1]}', 'Dos'), ('${U[2]}', 'Tres');`);
await db.exec(fs.readFileSync(R + 'wager.sql', 'utf8'));
await db.exec(`update public.wager_config set pred_enabled = true;`);
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA'), m); if (!c) process.exitCode = 1; };
const bal = async u => Number((await db.query(`select balance from public.wallets where user_id='${u}'`)).rows[0].balance);

// --- cliente "REST" que habla con el SQL local como service_role ---
const calls = [];
const rest = {
  async get(p) {
    const [table, qs] = p.split('?'); const q = new URLSearchParams(qs || '');
    const lim = Number(q.get('limit') || 1000), off = Number(q.get('offset') || 0);
    await db.exec(`reset role`);
    return (await db.query(`select * from public.${table} order by 1 limit ${lim} offset ${off}`)).rows
      .map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && /odds|line/.test(k) ? Number(v) : v)])));
  },
  async rpc(name, args) {
    calls.push(name);
    const keys = Object.keys(args);
    const sql = `select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`;
    const vals = keys.map(k => args[k] !== null && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k]);
    await db.exec(`set role service_role; select set_config('request.role', 'service_role', false); select set_config('request.sub', '', false);`);
    try { await db.query(sql.replace(/\$(\d+)/g, (m, n) => (typeof args[keys[n - 1]] === 'object' && args[keys[n - 1]] !== null ? `$${n}::jsonb` : m)), vals); }
    finally { await db.exec(`reset role`); }
  },
};

// --- hoja de ejemplo ---
const standings = [['Runner', 'Time'], ['JokerUY', '1:22:30'], ['Sawken', '1:23:10'], ['Frit', '1:23:40'], ['Razie', '1:26:00']]
  .slice(1).map(([Runner, Time]) => ({ Runner, Time }));
const T0 = Date.now();   // la hoja trae horarios fijos: no deben moverse entre pasadas
const hours = h => new Date(T0 + h * 3600e3).toISOString();
const sched = (when, tA = '', tB = '') => [
  { Fecha: '1', Grupo: '1', 'Corredor 1': 'JokerUY', 'Corredor 2': 'Sawken', Horario: when, 'Tiempo 1': tA, 'Tiempo 2': tB },
  { Fecha: '1', Grupo: '2', 'Corredor 1': 'Frit', 'Corredor 2': 'Razie', Horario: hours(30) },
];
const page = loadPageCode();
const run = async (rows) => { page.setRows(rows, standings); calls.length = 0; return sync({ page, rest }); };

// 1) publica las dos partidas y sus estadisticas
const when1 = hours(2);
let r = await run(sched(when1));
const mk = (await db.query(`select kind, count(*) n from public.wager_markets group by kind order by kind`)).rows.map(x => x.kind + ':' + x.n).join(',');
ok(mk === 'match:2,prop:6', 'publica 2 partidas y 6 estadisticas (' + mk + ')');
ok(r.up === 8 && r.st === 0, 'primera pasada: 8 publicadas');
// 2) segunda pasada: no repite nada
r = await run(sched(when1));
ok(calls.length === 0 && r.up === 0, 'segunda pasada sin cambios no llama a la base (' + calls.length + ' llamadas: ' + calls.join(',') + ')');
// 3) la clave de servicio no sirve para lo que no es del proceso
await db.exec(`set role service_role; select set_config('request.role', 'service_role', false);`);
let e = ''; try { await db.query(`select public.wager_credit('${U[0]}', 1000000, 'admin', 'x', null)`); } catch (x) { e = x.message; } await db.exec(`reset role`);
ok(/permission denied/.test(e), 'service_role no puede acreditar PTAS directo (wager_credit sigue cerrada)');
// un usuario logueado normal sigue sin poder usar las funciones de admin
await db.exec(`set role authenticated; select set_config('request.role', 'authenticated', false); select set_config('request.sub', '${U[0]}', false);`);
e = ''; try { await db.query(`select public.wager_admin_settle('x', 'a')`); } catch (x) { e = x.message; } await db.exec(`reset role`);
ok(/admin/.test(e), 'un usuario comun sigue sin poder cerrar partidas');

// 4) apuestas y pronosticos antes del partido
const mid = (await db.query(`select match_id from public.wager_markets where kind='match' order by match_id limit 1`)).rows[0].match_id;
const betAs = async (u, id, pick, stake) => { await db.exec(`set role authenticated; select set_config('request.role','authenticated',false); select set_config('request.sub','${u}',false);`); try { await db.query(`select public.wager_place_bet($1,$2,$3)`, [id, pick, stake]); } finally { await db.exec(`reset role`); } };
await betAs(U[0], mid, 'a', 1000); await betAs(U[1], mid, 'b', 500);
const diffId = mid + '#diff'; await betAs(U[2], diffId, 'a', 200);
const before = [await bal(U[0]), await bal(U[1]), await bal(U[2])];
await db.exec(`insert into public.predictions (user_id, match_id, pick, diff, start_at) values ('${U[0]}', '${mid}', 'a', 90, '${when1}'), ('${U[1]}', '${mid}', 'b', null, '${when1}');
  alter table public.predictions disable trigger predictions_guard;
  insert into public.predictions (user_id, match_id, pick, diff, start_at, updated_at) values ('${U[2]}', '${mid}', 'a', null, '${when1}', '${when1}'::timestamptz + interval '1 hour');
  alter table public.predictions enable trigger predictions_guard;`);   // el tercero pronostico despues del inicio: no cuenta

// 5) termina el partido: JokerUY gana por 100 s (tiempos de la hoja, horario ya pasado)
const past = when1;   // mismo horario real de la partida; la hoja ya trae los tiempos
const tA = '1:21:00', tB = '1:22:40';   // 100 s de diferencia
r = await run(sched(past, tA, tB));
const row = (await db.query(`select winner from public.wager_markets where match_id='${mid}'`)).rows[0];
ok(row.winner === 'a', 'la partida se cierra con el ganador de la hoja');
const st = (await db.query(`select pick, status from public.wager_bets where match_id='${mid}' order by user_id`)).rows.map(x => x.pick + ':' + x.status).join(',');
ok(st === 'a:won,b:lost', 'apuestas liquidadas (' + st + ')');
const diffRow = (await db.query(`select winner from public.wager_markets where match_id='${diffId}'`)).rows[0];
ok(diffRow.winner === 'a', 'la estadistica "diferencia menor a 2 min" se cierra en Si (100 s)');
const props = (await db.query(`select match_id, winner from public.wager_markets where kind='prop' and parent='${mid}' order by match_id`)).rows;
ok(props.every(p => p.winner === 'a' || p.winner === 'b'), 'las 3 estadisticas de la partida quedan cerradas (' + props.map(p => p.match_id.split('#')[1] + '=' + p.winner).join(',') + ')');
// PB: 1:21:00 contra el PB de JokerUY (1:21:04.81) es PB nuevo
ok(props.find(p => p.match_id.endsWith('#pb')).winner === 'a', 'PB nuevo detectado (1:21:00 es menos que 1:21:04.81)');
const after = [await bal(U[0]), await bal(U[1]), await bal(U[2])];
const pts = (await db.query(`select user_id, amount from public.wager_grants where reason='prediction' order by user_id`)).rows;
ok(pts.length === 1 && pts[0].amount === 800, 'bono de predicciones: Uno acerto el ganador y la diferencia (8 pts = 800); Dos fallo y Tres pronostico tarde: no cobran (' + pts.map(p => p.amount) + ')');
const payoutU1 = after[0] - before[0];
ok(payoutU1 > 1000 + 800 - 1 && payoutU1 < 1000 * 15 + 800 + 1, 'Uno cobro su apuesta ganada mas el bono (' + payoutU1 + ')');
const oddsDiff = Number((await db.query(`select odds from public.wager_bets where user_id='${U[2]}'`)).rows[0].odds);
ok(after[1] === before[1] && after[2] === before[2] + Math.floor(200 * oddsDiff), 'Dos no cobra nada; Tres cobro su estadistica (x' + oddsDiff + ')');
// 6) otra pasada: no vuelve a pagar nada
const paidBefore = Number((await db.query(`select sum(balance) s from public.wallets`)).rows[0].s);
r = await run(sched(past, tA, tB));
const paidAfter = Number((await db.query(`select sum(balance) s from public.wallets`)).rows[0].s);
ok(paidBefore === paidAfter && r.st === 0 && r.pp === 0, 'volver a correr no paga ni cierra dos veces');
// 7) con el Wager apagado no hace nada
await db.exec(`update public.wager_config set active = false;`);
r = await run(sched(hours(5)));
ok(r.skipped === true && calls.length === 0, 'con wager_config.active = false no toca nada');
