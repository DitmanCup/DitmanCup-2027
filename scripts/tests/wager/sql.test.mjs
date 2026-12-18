import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import { fileURLToPath } from 'url';
const R = fileURLToPath(new URL('../../../supabase/', import.meta.url));
const db = new PGlite();
const ADMIN = '27e68739-f0d9-414e-a63f-f58ed15538d6';
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333';
await db.exec(`
 create role anon; create role authenticated;
 create schema auth;
 create table auth.users (id uuid primary key);
 create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.sub', true), '')::uuid $$;
 create function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.role', true), '') $$;
 insert into auth.users values ('${ADMIN}'), ('${U1}'), ('${U2}'), ('${U3}');
`);
// Estado previo: U1 y U2 ya tenian perfil (cuentas existentes) y U1 tambien billetera con saldo
await db.exec(fs.readFileSync(R + 'predictions.sql', 'utf8'));
await db.exec(`insert into public.profiles (user_id, name) values ('${U1}', 'Uno'), ('${U2}', 'Dos');`);
await db.exec(fs.readFileSync(R + 'wager.sql', 'utf8'));   // primera vez: debe dar bienvenida a U1 y U2
const bal = async u => Number((await db.query(`select balance from public.wallets where user_id='${u}'`)).rows[0]?.balance ?? -1);
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA'), m); if (!c) process.exitCode = 1; };
ok(await bal(U1) === 5000 && await bal(U2) === 5000, 'cuentas existentes reciben 5000 al correr el SQL');
ok(await bal(U3) === -1, 'cuenta sin perfil no recibe nada');
await db.exec(fs.readFileSync(R + 'wager.sql', 'utf8'));   // repetir: no debe dar de nuevo
ok(await bal(U1) === 5000 && await bal(U2) === 5000, 'repetir el SQL no duplica la bienvenida');
await db.exec(`insert into public.profiles (user_id, name) values ('${U3}', 'Tres');`);
ok(await bal(U3) === 5000, 'perfil nuevo recibe 5000 por el trigger');
await db.exec(`insert into public.profiles (user_id, name) values ('${U3}', 'Tres') on conflict (user_id) do update set name = excluded.name;`);
ok(await bal(U3) === 5000, 'el upsert de login no vuelve a dar bienvenida');
const as = async (u, sql) => { await db.exec(`set request.sub = '${u}'; set role authenticated;`); try { return await db.query(sql); } finally { await db.exec(`reset role;`); } };
// grant: no admin
let err = ''; try { await as(U1, `select public.wager_admin_grant(array['${U2}']::uuid[], 1000, 'x')`); } catch (e) { err = e.message; }
ok(/admin/.test(err), 'regalo de un no-admin se rechaza (' + err + ')');
// grant: admin
const g = await as(ADMIN, `select public.wager_admin_grant(array['${U1}','${U2}']::uuid[], 1000, 'runners')`);
ok(Object.values(g.rows[0])[0] === 2 && await bal(U1) === 6000 && await bal(U2) === 6000, 'admin regala 1000 a dos cuentas');
err = ''; try { await as(ADMIN, `select public.wager_admin_grant(array['${U1}']::uuid[], 0, '')`); } catch (e) { err = e.message; }
ok(/bad_amount/.test(err), 'monto 0 se rechaza');
// predicciones
await db.exec(`update public.wager_config set pred_enabled = true;`);
const rows = JSON.stringify([{ user: U1, pts: 8 }, { user: U2, pts: 3 }, { user: U3, pts: 5 }]);
const p1 = await as(ADMIN, `select public.wager_admin_pay_predictions('m1', '${rows}'::jsonb)`);
ok(Object.values(p1.rows[0])[0] === 3 && await bal(U1) === 6800 && await bal(U2) === 6300 && await bal(U3) === 5500, 'bono de predicciones: 8pts=800, 3pts=300, 5pts=500');
const p2 = await as(ADMIN, `select public.wager_admin_pay_predictions('m1', '${rows}'::jsonb)`);
ok(Object.values(p2.rows[0])[0] === 0 && await bal(U1) === 6800, 'pagar dos veces la misma partida no duplica');
// un jugador nuevo en una partida ya pagada no cobra; en otra partida si
const p3 = await as(ADMIN, `select public.wager_admin_pay_predictions('m2', '${JSON.stringify([{ user: U1, pts: 3 }])}'::jsonb)`);
ok(Object.values(p3.rows[0])[0] === 1 && await bal(U1) === 7100, 'otra partida paga normal');
err = ''; try { await as(U1, `select public.wager_admin_pay_predictions('m9', '[]'::jsonb)`); } catch (e) { err = e.message; }
ok(/admin/.test(err), 'pagar predicciones siendo no-admin se rechaza');
// un usuario no puede llamar las internas
err = ''; try { await as(U1, `select public.wager_credit('${U1}', 999999, 'admin', '', null)`); } catch (e) { err = e.message; }
ok(/permission denied/.test(err), 'wager_credit no se puede llamar desde el navegador (' + err.slice(0, 40) + ')');
// un usuario no puede tocar saldos directo
err = ''; try { await as(U1, `update public.wallets set balance = 999999 where user_id = '${U1}'`); } catch (e) { err = e.message; }
const afterUpd = await bal(U1);
ok(afterUpd === 7100, 'no se puede escribir en wallets directo (saldo sigue en ' + afterUpd + ')');
// ledger
const led = await db.query(`select reason, count(*)::int c, sum(amount)::int s from public.wager_grants group by reason order by reason`);
console.log(JSON.stringify(led.rows));
// una apuesta y la liquidacion siguen funcionando
await db.exec(`reset role; set request.sub = '${ADMIN}'; set role authenticated;`);
await db.query(`select public.wager_admin_upsert_market('mx','A','B',1.5,2.5, now() + interval '1 day')`);
await db.exec(`reset role; set request.sub = '${U1}'; set role authenticated;`);
await db.query(`select public.wager_place_bet('mx','a',1000)`);
await db.exec(`reset role; set request.sub = '${ADMIN}'; set role authenticated;`);
await db.query(`select public.wager_admin_settle('mx','a')`);
await db.exec(`reset role;`);
ok(await bal(U1) === 7100 - 1000 + 1500, 'las apuestas siguen pagando bien (cuota 1.5)');
// tope de apuesta
await db.exec(`reset role; update public.wallets set balance = 50000 where user_id = '${U2}';`);
await db.exec(`set request.sub = '${ADMIN}'; set role authenticated;`);
await db.query(`select public.wager_admin_upsert_market('cap','A','B',1.5,2.5, now() + interval '1 day')`);
await db.exec(`reset role; set request.sub = '${U2}'; set role authenticated;`);
let e2 = ''; try { await db.query(`select public.wager_place_bet('cap','a',10001)`); } catch (e) { e2 = e.message; }
ok(/max_bet/.test(e2), 'apostar 10001 se rechaza por tope');
await db.query(`select public.wager_place_bet('cap','a',10000)`);
await db.exec(`reset role;`);
ok(await bal(U2) === 40000, 'apostar exactamente 10000 se acepta');
// ===== estadisticas (props) =====
const tryAs = async (u, sql) => { try { await as(u, sql); return ''; } catch (e) { return e.message; } };
const fut = `now() + interval '2 days'`;
const up = (id, extra = {}) => `select public.wager_admin_upsert_prop('${id}', '${extra.title ?? 'A vs B'}', ${extra.stat ? `'${extra.stat}'` : 'null'}, ${extra.line ?? 'null'}, ${extra.parent ? `'${extra.parent}'` : 'null'}, '${extra.a ?? 'Yes'}', '${extra.b ?? 'No'}', ${extra.oa ?? 1.8}, ${extra.ob ?? 2.1}, ${fut})`;
ok(/admin/.test(await tryAs(U1, up('m|1#diff', { stat: 'diff', line: 120 }))), 'un no-admin no puede crear estadisticas');
ok(/bad_odds/.test(await tryAs(ADMIN, up('p1', { oa: 15.01 }))), 'cuota sobre 15 se rechaza');
ok(/bad_odds/.test(await tryAs(ADMIN, up('p1', { ob: 1.0 }))), 'cuota bajo 1.01 se rechaza');
ok(/bad_market/.test(await tryAs(ADMIN, up('p1', { a: 'Si', b: 'si' }))), 'opciones iguales se rechazan');
ok(/bad_market/.test(await tryAs(ADMIN, up('p1', { stat: 'otra' }))), 'stat desconocida se rechaza');
ok(/bad_market/.test(await tryAs(ADMIN, up('p1', { title: '' }))), 'pregunta vacia se rechaza');
await as(ADMIN, up('m|1#diff', { stat: 'diff', line: 120, parent: 'm|1', title: 'Uno vs Dos' }));
await as(ADMIN, up('x:man', { title: 'Se rompe el record?', a: 'Si', b: 'No', oa: 3, ob: 1.3 }));
let r = (await db.query(`select kind, stat, line, parent, odds_a from public.wager_markets where match_id in ('m|1#diff','x:man') order by 1, 2`)).rows;
ok(r.length === 2 && r.every(x => x.kind === 'prop'), 'estadisticas creadas como prop');
await as(ADMIN, up('m|1#diff', { stat: 'diff', line: 120, parent: 'm|1', title: 'Uno vs Dos', oa: 2.2 }));
ok(Number((await db.query(`select odds_a from public.wager_markets where match_id='m|1#diff'`)).rows[0].odds_a) === 2.2, 'sin apuestas, las cuotas se actualizan');
// apostar
await db.exec(`reset role; update public.wallets set balance = 20000 where user_id in ('${U1}','${U2}','${U3}');`);
await as(U1, `select public.wager_place_bet('m|1#diff','a',1000)`);
await as(U2, `select public.wager_place_bet('m|1#diff','b',500)`);
await as(U3, `select public.wager_place_bet('x:man','a',200)`);
ok(/max_bet/.test(await tryAs(U1, `select public.wager_place_bet('x:man','a',10001)`)), 'el tope de 10000 tambien rige en estadisticas');
ok(/already_bet/.test(await tryAs(U1, `select public.wager_place_bet('m|1#diff','b',100)`)), 'una apuesta por pregunta');
// con apuestas, las cuotas no cambian y no se puede borrar
await as(ADMIN, up('m|1#diff', { stat: 'diff', line: 120, parent: 'm|1', title: 'Uno vs Dos', oa: 9 }));
ok(Number((await db.query(`select odds_a from public.wager_markets where match_id='m|1#diff'`)).rows[0].odds_a) === 2.2, 'con apuestas, la cuota queda fija');
ok(/has_bets/.test(await tryAs(ADMIN, `select public.wager_admin_delete_market('m|1#diff')`)), 'no se borra una estadistica con apuestas');
ok(/admin/.test(await tryAs(U1, `select public.wager_admin_delete_market('x:man')`)), 'un no-admin no puede borrar');
// cerrar: Si gana -> U1 cobra 1000*2.2
const b1 = await bal(U1), b2 = await bal(U2);
await as(ADMIN, `select public.wager_admin_settle('m|1#diff','a')`);
ok(await bal(U1) === b1 + 2200 && await bal(U2) === b2, 'gana Si: U1 cobra apuesta x cuota (2200), U2 no cobra');
// anular manual: devuelve
const b3 = await bal(U3);
await as(ADMIN, `select public.wager_admin_settle('x:man','void')`);
ok(await bal(U3) === b3 + 200, 'anular devuelve lo apostado');
// borrar una sin apuestas
await as(ADMIN, up('x:vacia', { title: 'Otra', a: 'Si', b: 'No' }));
await as(ADMIN, `select public.wager_admin_delete_market('x:vacia')`);
ok((await db.query(`select 1 from public.wager_markets where match_id='x:vacia'`)).rows.length === 0, 'una apuesta sin jugadas se borra');
// no se pisa una partida normal con el mismo id
await as(ADMIN, `select public.wager_admin_upsert_market('pm','A','B',1.5,2.5, ${fut})`);
await as(ADMIN, up('pm', { title: 'pisar' }));
ok((await db.query(`select kind from public.wager_markets where match_id='pm'`)).rows[0].kind === 'match', 'upsert_prop no pisa una partida');
// permisos de funciones
ok(/permission denied/.test(await tryAs(U1, `select public.wager_credit('${U1}', 5, 'admin', 'x', null)`)), 'wager_credit sigue cerrada');
// anon no puede
await db.exec(`reset role; set role anon;`);
let ea = ''; try { await db.query(up('z')); } catch (e) { ea = e.message; } await db.exec(`reset role;`);
ok(/permission denied/.test(ea), 'anon no puede llamar a upsert_prop');
// ===== apuestas de torneo (varias opciones) y racha =====
const ch = (arr) => JSON.stringify(arr.map(([id, label, odds]) => ({ id, label, odds }))).replace(/'/g, "''");
const tour = (id, arr, title = 'Quien gana') => `select public.wager_admin_upsert_tour('${id}', '${title}', '${ch(arr)}'::jsonb, ${fut})`;
ok(/admin/.test(await tryAs(U1, tour('t1', [['c1', 'A', 2], ['c2', 'B', 3]]))), 'tour: un no-admin no puede crear');
ok(/bad_choices/.test(await tryAs(ADMIN, tour('t1', [['c1', 'A', 2]]))), 'tour: menos de 2 opciones se rechaza');
ok(/bad_choices/.test(await tryAs(ADMIN, tour('t1', [['c1', 'A', 2], ['c1', 'B', 3]]))), 'tour: ids repetidos se rechazan');
ok(/bad_choices/.test(await tryAs(ADMIN, tour('t1', [['c1', 'A', 2], ['c2', 'a', 3]]))), 'tour: nombres repetidos se rechazan');
ok(/bad_choices/.test(await tryAs(ADMIN, tour('t1', [['c1', 'A', 2], ['void', 'B', 3]]))), 'tour: el id void esta reservado');
ok(/bad_odds/.test(await tryAs(ADMIN, tour('t1', [['c1', 'A', 2], ['c2', 'B', 15.5]]))), 'tour: cuota sobre 15 se rechaza');
ok(/bad_odds/.test(await tryAs(ADMIN, tour('t1', [['c1', 'A', 2], ['c2', 'B', 1]]))), 'tour: cuota bajo 1.01 se rechaza');
ok(/bad_choices/.test(await tryAs(ADMIN, `select public.wager_admin_upsert_tour('t1', 'x', '{"a":1}'::jsonb, ${fut})`)), 'tour: opciones que no son lista se rechazan');
await as(ADMIN, tour('t1', [['c1', 'Joker', 3], ['c2', 'Sawken', 5], ['c3', 'Frit', 8], ['c4', 'Otros', 2.5]]));
ok((await db.query(`select kind, jsonb_array_length(choices) n from public.wager_markets where match_id='t1'`)).rows[0].n === 4, 'tour creada con 4 opciones');
await db.exec(`reset role; update public.wallets set balance = 30000 where user_id in ('${U1}','${U2}','${U3}');`);
ok(/bad_pick/.test(await tryAs(U1, `select public.wager_place_bet('t1','a',100)`)), 'tour: a/b no valen como opcion');
ok(/bad_pick/.test(await tryAs(U1, `select public.wager_place_bet('t1','zzz',100)`)), 'tour: opcion inexistente se rechaza');
ok(/max_bet/.test(await tryAs(U1, `select public.wager_place_bet('t1','c2',10001)`)), 'tour: tope de apuesta');
await as(U1, `select public.wager_place_bet('t1','c2',1000)`);   // Sawken x5
await as(U2, `select public.wager_place_bet('t1','c1',2000)`);   // Joker x3
await as(U3, `select public.wager_place_bet('t1','c4',500)`);    // Otros x2.5
ok(Number((await db.query(`select odds from public.wager_bets where match_id='t1' and user_id='${U1}'`)).rows[0].odds) === 5, 'la apuesta guarda la cuota de la opcion elegida');
await as(ADMIN, tour('t1', [['c1', 'Joker', 1.5], ['c2', 'Sawken', 1.5]]));   // con apuestas: no cambia
ok((await db.query(`select jsonb_array_length(choices) n from public.wager_markets where match_id='t1'`)).rows[0].n === 4, 'tour con apuestas no se edita');
ok(/bad_winner/.test(await tryAs(ADMIN, `select public.wager_admin_settle('t1','a')`)), 'tour: cerrar con a/b se rechaza');
ok(/bad_winner/.test(await tryAs(ADMIN, `select public.wager_admin_settle('t1','nada')`)), 'tour: cerrar con opcion inexistente se rechaza');
const t1 = await bal(U1), t2 = await bal(U2), t3 = await bal(U3);
await as(ADMIN, `select public.wager_admin_settle('t1','c2')`);
ok(await bal(U1) === t1 + 5000 && await bal(U2) === t2 && await bal(U3) === t3, 'tour: gana c2, U1 cobra 1000 x 5 y los demas pierden');
ok((await db.query(`select string_agg(status, ',' order by user_id) s from public.wager_bets where match_id='t1'`)).rows[0].s === 'won,lost,lost', 'estados de las apuestas del torneo');
// tour anulada devuelve
await as(ADMIN, tour('t2', [['c1', 'A', 2], ['c2', 'B', 3]]));
await as(U1, `select public.wager_place_bet('t2','c1',300)`);
const q1 = await bal(U1);
await as(ADMIN, `select public.wager_admin_settle('t2','void')`);
ok(await bal(U1) === q1 + 300, 'tour anulada devuelve lo apostado');
// las partidas siguen aceptando solo a/b
await as(ADMIN, `select public.wager_admin_upsert_market('pm2','A','B',1.5,2.5, ${fut})`);
ok(/bad_pick/.test(await tryAs(U1, `select public.wager_place_bet('pm2','c1',100)`)), 'una partida normal sigue aceptando solo a/b');
// racha del bono diario
await db.exec(`update public.wager_config set daily_enabled = true, daily = 1000, streak_pct = 10, streak_max = 5;`);
await db.exec(`update public.wallets set last_daily = null, streak = 0 where user_id = '${U2}'; update public.wallets set balance = 0 where user_id = '${U2}';`);
const claim = async () => { await as(U2, `select public.wager_claim_daily()`); };
const days = [];
for (let d = 0; d < 8; d++) {
  const b0 = await bal(U2); await claim(); days.push(await bal(U2) - b0);
  ok(/already_claimed/.test(await tryAs(U2, `select public.wager_claim_daily()`)), 'no se cobra dos veces el mismo dia (dia ' + (d + 1) + ')');
  await db.exec(`update public.wallets set last_daily = last_daily - 1 where user_id = '${U2}';`);   // pasa un dia
}
ok(JSON.stringify(days) === JSON.stringify([1000, 1100, 1200, 1300, 1400, 1500, 1500, 1500]), 'racha: 1000,1100,...,1500 y tope en +50% (' + days.join(',') + ')');
await db.exec(`update public.wallets set last_daily = last_daily - 3 where user_id = '${U2}';`);   // salteo dias
{ const b0 = await bal(U2); await claim(); ok(await bal(U2) - b0 === 1000, 'racha: si salteas un dia vuelve a 1000'); }
await db.exec(`update public.wager_config set daily_enabled = false;`);
// precios de la tienda
{ const p = Object.fromEntries((await db.query(`select id, price from public.shop_items where id in ('discord-role','twitch-vip')`)).rows.map(r => [r.id, Number(r.price)]));
  ok(p['discord-role'] === 30000 && p['twitch-vip'] === 80000, 'precios nuevos de la tienda: rol 30000, VIP 80000');
  await db.exec(`update public.shop_items set price = 45000 where id = 'discord-role';`);
  await db.exec(fs.readFileSync(R + 'wager.sql', 'utf8'));
  ok(Number((await db.query(`select price from public.shop_items where id='discord-role'`)).rows[0].price) === 45000, 'correr el SQL de nuevo no pisa un precio cambiado a mano'); }
