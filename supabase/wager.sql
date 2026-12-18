-- Merchant's Wager: Pesetas (PTAS), apuestas a las partidas y tienda.
-- PTAS son una moneda de juego: se ganan con el bono diario y apostando, NO se compran ni se canjean por plata.
--
-- PASO (una sola vez): Supabase -> SQL Editor -> pegar TODO este archivo -> Run. Se puede repetir sin problema.
-- Hace falta haber corrido antes predictions.sql (mismo login y mismo proyecto).
--
-- Al correrlo queda ACTIVO para todos. Para pausar:  update public.wager_config set active = false;
--
-- Todo el dinero se mueve SOLO dentro de las funciones de abajo (security definer): desde el navegador no se puede
-- escribir en wallets, apuestas ni compras, asi que nadie puede regalarse PTAS ni cambiar las cuotas.

create table if not exists public.wager_config (
  id      int primary key default 1 check (id = 1),
  active  boolean not null default false,
  daily   int not null default 1000 check (daily >= 0),   -- PTAS del bono diario
  min_bet int not null default 10 check (min_bet >= 1)
);
-- El bono diario arranca APAGADO: se activa a mano cuando empieza el torneo (update public.wager_config set daily_enabled = true;)
alter table public.wager_config add column if not exists daily_enabled boolean not null default false;
insert into public.wager_config (id, active) values (1, true) on conflict (id) do update set active = true;   -- activo para todos

create table if not exists public.wallets (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  balance    bigint not null default 0 check (balance >= 0),
  last_daily date,                                          -- ultimo bono diario (dia de Uruguay)
  updated_at timestamptz not null default now()
);

-- Cada partida que se puede apostar, con la cuota fijada por la pagina (solo el admin las carga).
create table if not exists public.wager_markets (
  match_id   text primary key check (char_length(match_id) between 1 and 200),
  a          text not null,
  b          text not null,
  odds_a     numeric(8,2) not null check (odds_a >= 1),    -- multiplicador si gana A (apuesta x cuota)
  odds_b     numeric(8,2) not null check (odds_b >= 1),
  start_at   timestamptz not null,
  winner     text check (winner in ('a', 'b', 'void')),    -- 'void' = se anula y se devuelve lo apostado
  settled_at timestamptz
);

create table if not exists public.wager_bets (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  match_id   text not null references public.wager_markets(match_id) on delete cascade,
  pick       text not null check (pick in ('a', 'b')),
  stake      int not null check (stake > 0),
  odds       numeric(8,2) not null,                         -- cuota que tenia al apostar
  status     text not null default 'open' check (status in ('open', 'won', 'lost', 'void')),
  payout     int not null default 0,
  created_at timestamptz not null default now(),
  unique (user_id, match_id)                                -- una apuesta por partida
);

create table if not exists public.shop_items (
  id          text primary key check (id ~ '^[a-z0-9_-]{1,40}$'),
  kind        text not null check (kind in ('badge', 'discord_role', 'twitch_vip')),
  name        text not null,
  description text not null default '',
  price       int not null check (price >= 0),
  icon        text not null default '',                     -- emoji del badge
  active      boolean not null default true,
  sort        int not null default 0
);

create table if not exists public.shop_purchases (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  item_id    text not null references public.shop_items(id),
  price      int not null,
  created_at timestamptz not null default now(),
  fulfilled  boolean not null default false,                -- roles de Discord / VIP de Twitch: se marcan cuando se entregan
  unique (user_id, item_id)
);

alter table public.wager_config   enable row level security;
alter table public.wallets        enable row level security;
alter table public.wager_markets  enable row level security;
alter table public.wager_bets     enable row level security;
alter table public.shop_items     enable row level security;
alter table public.shop_purchases enable row level security;

create or replace function public.wager_is_admin() returns boolean
-- Admin = tu cuenta, o el proceso automatico de GitHub Actions (clave de servicio de Supabase, rol 'service_role': nunca llega a un navegador).
language sql stable as $$ select coalesce(auth.role(), '') = 'service_role' or auth.uid() = '27e68739-f0d9-414e-a63f-f58ed15538d6'::uuid $$;

-- Lectura: configuracion, saldos (ranking), partidas y tienda son publicas. Nadie escribe directo.
drop policy if exists wager_config_read   on public.wager_config;
drop policy if exists wallets_read        on public.wallets;
drop policy if exists wager_markets_read  on public.wager_markets;
drop policy if exists shop_items_read     on public.shop_items;
create policy wager_config_read  on public.wager_config  for select using (true);
create policy wallets_read       on public.wallets       for select using (true);
create policy wager_markets_read on public.wager_markets for select using (true);
create policy shop_items_read    on public.shop_items    for select using (active or public.wager_is_admin());

-- Apuestas: cada uno ve las suyas; las de los demas, recien cuando la partida empezo (para que nadie copie).
drop policy if exists wager_bets_read on public.wager_bets;
create policy wager_bets_read on public.wager_bets for select using (
  auth.uid() = user_id
  or exists (select 1 from public.wager_markets m where m.match_id = wager_bets.match_id and m.start_at <= now())
);

-- Compras: cada uno ve las suyas, el admin ve todas, y los badges se ven publicos (se muestran junto al nombre).
drop policy if exists shop_purchases_read on public.shop_purchases;
create policy shop_purchases_read on public.shop_purchases for select using (
  auth.uid() = user_id
  or public.wager_is_admin()
  or exists (select 1 from public.shop_items i where i.id = shop_purchases.item_id and i.kind = 'badge')
);

-- ---------- Funciones ----------

-- Bono diario (una vez por dia de Uruguay). Devuelve el saldo nuevo.
create or replace function public.wager_claim_daily() returns bigint
language plpgsql security definer set search_path = public as $$
declare
  cfg public.wager_config;
  today date := (now() at time zone 'America/Montevideo')::date;
  w public.wallets;
  new_streak int;
  bonus int;
begin
  if auth.uid() is null then raise exception 'login'; end if;
  select * into cfg from public.wager_config where id = 1;
  if not cfg.active then raise exception 'inactive'; end if;
  if not cfg.daily_enabled then raise exception 'daily_off'; end if;
  insert into public.wallets (user_id) values (auth.uid()) on conflict do nothing;
  select * into w from public.wallets where user_id = auth.uid() for update;
  if w.last_daily = today then raise exception 'already_claimed'; end if;
  new_streak := case when w.last_daily = today - 1 then w.streak + 1 else 1 end;   -- dias seguidos (si salteas uno, vuelve a 1)
  bonus := cfg.daily + floor(cfg.daily * cfg.streak_pct / 100.0 * (least(new_streak, cfg.streak_max + 1) - 1))::int;
  update public.wallets set balance = balance + bonus, last_daily = today, streak = new_streak, updated_at = now()
    where user_id = auth.uid() returning * into w;
  return w.balance;
end $$;

-- Apostar: descuenta ya las PTAS y guarda la cuota de ese momento. Devuelve el saldo nuevo.
create or replace function public.wager_place_bet(p_match text, p_pick text, p_stake int) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  cfg public.wager_config;
  mk  public.wager_markets;
  w   public.wallets;
  pick_odds numeric;
begin
  if auth.uid() is null then raise exception 'login'; end if;
  select * into cfg from public.wager_config where id = 1;
  if not cfg.active then raise exception 'inactive'; end if;
  select * into mk from public.wager_markets where match_id = p_match;
  if not found then raise exception 'no_market'; end if;
  if mk.kind = 'tour' then   -- apuesta de torneo: la opcion es el id de una de las "choices"
    select (c ->> 'odds')::numeric into pick_odds from jsonb_array_elements(mk.choices) c where c ->> 'id' = p_pick;
    if pick_odds is null then raise exception 'bad_pick'; end if;
  else
    if p_pick not in ('a', 'b') then raise exception 'bad_pick'; end if;
    pick_odds := case when p_pick = 'a' then mk.odds_a else mk.odds_b end;
  end if;
  if mk.winner is not null or mk.start_at <= now() then raise exception 'closed'; end if;
  if p_stake is null or p_stake < cfg.min_bet then raise exception 'min_bet'; end if;
  if p_stake > cfg.max_bet then raise exception 'max_bet'; end if;
  insert into public.wallets (user_id) values (auth.uid()) on conflict do nothing;
  select * into w from public.wallets where user_id = auth.uid() for update;
  if w.balance < p_stake then raise exception 'funds'; end if;
  begin
    insert into public.wager_bets (user_id, match_id, pick, stake, odds)
      values (auth.uid(), p_match, p_pick, p_stake, pick_odds);
  exception when unique_violation then raise exception 'already_bet';
  end;
  update public.wallets set balance = balance - p_stake, updated_at = now() where user_id = auth.uid() returning * into w;
  return w.balance;
end $$;

-- Comprar en la tienda. Devuelve el saldo nuevo.
create or replace function public.wager_buy(p_item text) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  cfg public.wager_config;
  it  public.shop_items;
  w   public.wallets;
begin
  if auth.uid() is null then raise exception 'login'; end if;
  select * into cfg from public.wager_config where id = 1;
  if not cfg.active then raise exception 'inactive'; end if;
  select * into it from public.shop_items where id = p_item and active;
  if not found then raise exception 'no_item'; end if;
  insert into public.wallets (user_id) values (auth.uid()) on conflict do nothing;
  select * into w from public.wallets where user_id = auth.uid() for update;
  if w.balance < it.price then raise exception 'funds'; end if;
  begin
    insert into public.shop_purchases (user_id, item_id, price, fulfilled)
      values (auth.uid(), it.id, it.price, it.kind = 'badge');   -- los badges se entregan solos
  exception when unique_violation then raise exception 'already_owned';
  end;
  update public.wallets set balance = balance - it.price, updated_at = now() where user_id = auth.uid() returning * into w;
  return w.balance;
end $$;

-- ADMIN: publicar una partida con sus cuotas (no se toca si ya tiene apuestas o ya termino).
create or replace function public.wager_admin_upsert_market(p_match text, p_a text, p_b text, p_odds_a numeric, p_odds_b numeric, p_start timestamptz)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.wager_is_admin() then raise exception 'admin'; end if;
  insert into public.wager_markets (match_id, a, b, odds_a, odds_b, start_at)
    values (p_match, p_a, p_b, p_odds_a, p_odds_b, p_start)
  on conflict (match_id) do update
    set a = excluded.a, b = excluded.b, odds_a = excluded.odds_a, odds_b = excluded.odds_b, start_at = excluded.start_at
    where public.wager_markets.winner is null
      and not exists (select 1 from public.wager_bets bt where bt.match_id = public.wager_markets.match_id);
end $$;

-- ADMIN: cerrar una partida ('a', 'b' o 'void') y pagar. Devuelve cuantas apuestas se liquidaron.
create or replace function public.wager_admin_settle(p_match text, p_winner text) returns int
language plpgsql security definer set search_path = public as $$
declare n int; mk public.wager_markets;
begin
  if not public.wager_is_admin() then raise exception 'admin'; end if;
  select * into mk from public.wager_markets where match_id = p_match;
  if not found then return 0; end if;
  if p_winner is null then raise exception 'bad_winner'; end if;
  if p_winner <> 'void' then
    if mk.kind = 'tour' then
      if not exists (select 1 from jsonb_array_elements(mk.choices) c where c ->> 'id' = p_winner) then raise exception 'bad_winner'; end if;
    elsif p_winner not in ('a', 'b') then raise exception 'bad_winner';
    end if;
  end if;
  update public.wager_markets set winner = p_winner, settled_at = now() where match_id = p_match and winner is null;
  if not found then return 0; end if;
  update public.wager_bets set
    status = case when p_winner = 'void' then 'void' when pick = p_winner then 'won' else 'lost' end,
    payout = case when p_winner = 'void' then stake when pick = p_winner then floor(stake * odds)::int else 0 end
  where match_id = p_match and status = 'open';
  get diagnostics n = row_count;
  update public.wallets w set balance = w.balance + s.total, updated_at = now()
    from (select user_id, sum(payout) as total from public.wager_bets where match_id = p_match and payout > 0 group by user_id) s
    where w.user_id = s.user_id;
  return n;
end $$;

-- ADMIN: marcar una compra (rol de Discord / VIP de Twitch) como entregada.
create or replace function public.wager_admin_fulfill(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.wager_is_admin() then raise exception 'admin'; end if;
  update public.shop_purchases set fulfilled = true where id = p_id;
end $$;

-- ---------- Bienvenida, regalos del admin y bono por predicciones ----------
-- Bienvenida: cada cuenta nueva recibe welcome_bonus PTAS una sola vez (al crearse su perfil). Las cuentas que ya existian
-- las recibe el bloque del final de esta seccion, que se puede repetir sin problema (cada cuenta cobra una sola vez).
-- Predicciones: cada punto del juego de predicciones paga pred_ptas PTAS (los puntos los calcula la pagina, el servidor paga una sola vez por persona y partida).
-- Apuesta maxima por partida (en PTAS). Se cambia con: update public.wager_config set max_bet = 5000;
alter table public.wager_config add column if not exists max_bet int not null default 10000 check (max_bet >= 1);
-- Racha del bono diario: cada dia seguido suma streak_pct % del bono, hasta streak_max dias de aumento (10 % y 5 dias = hasta +50 %).
alter table public.wager_config add column if not exists streak_pct int not null default 10 check (streak_pct between 0 and 100);
alter table public.wager_config add column if not exists streak_max int not null default 5  check (streak_max between 0 and 30);
alter table public.wallets      add column if not exists streak int not null default 0;
alter table public.wager_config add column if not exists welcome_enabled boolean not null default true;
alter table public.wager_config add column if not exists welcome_bonus   int not null default 5000 check (welcome_bonus >= 0);
alter table public.wager_config add column if not exists pred_ptas       int not null default 100  check (pred_ptas >= 0);
-- El bono de predicciones arranca APAGADO: se activa a mano cuando empieza el torneo (update public.wager_config set pred_enabled = true;)
alter table public.wager_config add column if not exists pred_enabled    boolean not null default false;
alter table public.wallets      add column if not exists welcome_given   boolean not null default false;

-- Registro de todo lo que se regala (bienvenida, regalos del admin, bono por predicciones).
create table if not exists public.wager_grants (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  amount     int not null check (amount > 0),
  reason     text not null check (reason in ('welcome', 'admin', 'prediction')),
  note       text not null default '',
  match_id   text,
  created_at timestamptz not null default now()
);
create unique index if not exists wager_grants_pred_once on public.wager_grants (user_id, match_id) where reason = 'prediction';
-- Partidas cuyo bono de predicciones ya se pago (para no pagarlo dos veces).
create table if not exists public.wager_pred_paid (
  match_id text primary key,
  players  int not null default 0,
  paid_at  timestamptz not null default now()
);
alter table public.wager_grants    enable row level security;
alter table public.wager_pred_paid enable row level security;
drop policy if exists wager_grants_read    on public.wager_grants;
drop policy if exists wager_pred_paid_read on public.wager_pred_paid;
create policy wager_grants_read    on public.wager_grants    for select using (auth.uid() = user_id or public.wager_is_admin());
create policy wager_pred_paid_read on public.wager_pred_paid for select using (true);

-- Interna: acredita PTAS y lo anota. Si ya se pago (indice unico de predicciones) falla antes de tocar el saldo.
create or replace function public.wager_credit(p_user uuid, p_amount int, p_reason text, p_note text, p_match text)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.wager_grants (user_id, amount, reason, note, match_id) values (p_user, p_amount, p_reason, coalesce(p_note, ''), p_match);
  insert into public.wallets (user_id) values (p_user) on conflict do nothing;
  update public.wallets set balance = balance + p_amount, updated_at = now() where user_id = p_user;
end $$;

-- Interna: bienvenida una sola vez por cuenta.
create or replace function public.wager_give_welcome(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare cfg public.wager_config;
begin
  select * into cfg from public.wager_config where id = 1;
  if not found or not cfg.welcome_enabled or cfg.welcome_bonus <= 0 then return; end if;
  insert into public.wallets (user_id) values (p_user) on conflict do nothing;
  update public.wallets set welcome_given = true where user_id = p_user and not welcome_given;
  if found then perform public.wager_credit(p_user, cfg.welcome_bonus, 'welcome', 'Welcome bonus', null); end if;
end $$;

create or replace function public.wager_profile_welcome() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.wager_give_welcome(new.user_id);
  return new;
end $$;
drop trigger if exists wager_profile_welcome on public.profiles;
create trigger wager_profile_welcome after insert on public.profiles for each row execute function public.wager_profile_welcome();

-- ADMIN: regalar PTAS a una o varias cuentas. Devuelve a cuantas se les dio.
create or replace function public.wager_admin_grant(p_users uuid[], p_amount int, p_note text default '') returns int
language plpgsql security definer set search_path = public as $$
declare u uuid; n int := 0;
begin
  if not public.wager_is_admin() then raise exception 'admin'; end if;
  if p_amount is null or p_amount < 1 or p_amount > 1000000 then raise exception 'bad_amount'; end if;
  foreach u in array coalesce(p_users, '{}'::uuid[]) loop
    if exists (select 1 from auth.users where id = u) then
      perform public.wager_credit(u, p_amount, 'admin', left(coalesce(p_note, ''), 200), null);
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- ADMIN: pagar el bono de predicciones de una partida terminada. p_rows = [{"user": uuid, "pts": n}, ...] con los puntos
-- que calculo la pagina. Paga pts x pred_ptas a cada uno, una sola vez por partida. Devuelve a cuantos pago.
create or replace function public.wager_admin_pay_predictions(p_match text, p_rows jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare cfg public.wager_config; r jsonb; pts int; v uuid; n int := 0;
begin
  if not public.wager_is_admin() then raise exception 'admin'; end if;
  select * into cfg from public.wager_config where id = 1;
  if not cfg.pred_enabled then raise exception 'pred_off'; end if;
  begin
    insert into public.wager_pred_paid (match_id) values (p_match);
  exception when unique_violation then return 0;
  end;
  if cfg.pred_ptas > 0 then
    for r in select value from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
      pts := (r ->> 'pts')::int; v := (r ->> 'user')::uuid;
      if pts between 1 and 50 and exists (select 1 from auth.users where id = v) then
        begin
          perform public.wager_credit(v, pts * cfg.pred_ptas, 'prediction', 'Prediction ' || pts || ' pts', p_match);
          n := n + 1;
        exception when unique_violation then null;
        end;
      end if;
    end loop;
  end if;
  update public.wager_pred_paid set players = n where match_id = p_match;
  return n;
end $$;

-- A las cuentas que ya existian se les da la bienvenida ahora (una sola vez cada una).
do $$
declare r record;
begin
  for r in select user_id from public.profiles loop
    perform public.wager_give_welcome(r.user_id);
  end loop;
end $$;

-- Las funciones solo las puede llamar quien este logueado.
revoke all on function public.wager_claim_daily(), public.wager_place_bet(text, text, int), public.wager_buy(text),
  public.wager_admin_upsert_market(text, text, text, numeric, numeric, timestamptz),
  public.wager_admin_settle(text, text), public.wager_admin_fulfill(bigint) from public, anon;
grant execute on function public.wager_claim_daily(), public.wager_place_bet(text, text, int), public.wager_buy(text),
  public.wager_admin_upsert_market(text, text, text, numeric, numeric, timestamptz),
  public.wager_admin_settle(text, text), public.wager_admin_fulfill(bigint) to authenticated;

-- Tienda inicial (precios y textos se cambian aca sin tocar la pagina; "active = false" oculta un articulo).
insert into public.shop_items (id, kind, name, description, price, icon, sort) values
  ('discord-role', 'discord_role', 'Rol de Discord', 'Rol exclusivo en el servidor de Discord.', 15000, '', 40),
  ('twitch-vip',   'twitch_vip',   'VIP en Twitch',  'VIP en el canal de Twitch.',               30000, '', 50)
on conflict (id) do nothing;

-- Precios nuevos (la simulacion de 42 dias mostro que 15.000 / 30.000 eran muy baratos). Solo se cambian si siguen en el valor viejo.
update public.shop_items set price = 30000 where id = 'discord-role' and price = 15000;
update public.shop_items set price = 80000 where id = 'twitch-vip'   and price = 30000;

-- Por ahora la tienda tiene solo el rol de Discord y el VIP de Twitch: los badges quedan ocultos (se pueden reactivar con active = true).
update public.shop_items set active = false where kind = 'badge';

-- Funciones nuevas: las de admin las llama quien este logueado (y adentro se verifica que sea el admin); las internas, nadie.
revoke all on function public.wager_admin_grant(uuid[], int, text), public.wager_admin_pay_predictions(text, jsonb) from public, anon;
grant execute on function public.wager_admin_grant(uuid[], int, text), public.wager_admin_pay_predictions(text, jsonb) to authenticated;
revoke all on function public.wager_credit(uuid, int, text, text, text), public.wager_give_welcome(uuid), public.wager_profile_welcome() from public, anon, authenticated;


-- ============================================================================
-- Apuestas de estadisticas (props): preguntas de dos opciones ademas de "quien gana".
--   * Automaticas por partida (stat = 'pb' | 'diff' | 'time'): la pagina las publica y las liquida con los tiempos de la hoja.
--   * Manuales (stat nulo): las crea y las cierra el admin desde su panel, con la cuota que elija (entre 1.01 y 15).
-- Usan el mismo motor que las partidas (opcion 'a' / 'b', una apuesta por pregunta, apuesta maxima, pago = apuesta x cuota).
-- ============================================================================
alter table public.wager_markets add column if not exists kind   text not null default 'match';
alter table public.wager_markets add column if not exists stat   text;      -- pb / diff / time (nulo en las manuales)
alter table public.wager_markets add column if not exists title  text;      -- manual: la pregunta; automatica: "Runner 1 vs Runner 2"
alter table public.wager_markets add column if not exists parent text;      -- partida a la que pertenece (automaticas)
alter table public.wager_markets add column if not exists line   numeric;   -- umbral en segundos (diff: 120, time: tiempo del ganador)
do $$ begin
  alter table public.wager_markets add constraint wager_markets_kind_chk2 check (kind in ('match', 'prop', 'tour'));
exception when duplicate_object then null; end $$;

-- ADMIN: crear o actualizar una estadistica. No se toca si ya tiene apuestas o ya se cerro.
create or replace function public.wager_admin_upsert_prop(
  p_id text, p_title text, p_stat text, p_line numeric, p_parent text,
  p_a text, p_b text, p_odds_a numeric, p_odds_b numeric, p_start timestamptz
) returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.wager_is_admin() then raise exception 'admin'; end if;
  if coalesce(char_length(p_id), 0) not between 1 and 200 or p_start is null then raise exception 'bad_market'; end if;
  if p_stat is not null and p_stat not in ('pb', 'diff', 'time') then raise exception 'bad_market'; end if;
  if coalesce(char_length(btrim(p_title)), 0) not between 1 and 160 then raise exception 'bad_market'; end if;
  if coalesce(char_length(btrim(p_a)), 0) not between 1 and 60 or coalesce(char_length(btrim(p_b)), 0) not between 1 and 60 then raise exception 'bad_market'; end if;
  if lower(btrim(p_a)) = lower(btrim(p_b)) then raise exception 'bad_market'; end if;
  if p_odds_a is null or p_odds_b is null or p_odds_a < 1.01 or p_odds_b < 1.01 or p_odds_a > 15 or p_odds_b > 15 then raise exception 'bad_odds'; end if;
  insert into public.wager_markets (match_id, kind, stat, title, parent, line, a, b, odds_a, odds_b, start_at)
    values (p_id, 'prop', p_stat, btrim(p_title), p_parent, p_line, btrim(p_a), btrim(p_b), p_odds_a, p_odds_b, p_start)
  on conflict (match_id) do update
    set title = excluded.title, stat = excluded.stat, parent = excluded.parent, line = excluded.line, a = excluded.a, b = excluded.b,
        odds_a = excluded.odds_a, odds_b = excluded.odds_b, start_at = excluded.start_at
    where public.wager_markets.kind = 'prop' and public.wager_markets.winner is null
      and not exists (select 1 from public.wager_bets bt where bt.match_id = public.wager_markets.match_id);
end $$;

-- ADMIN: borrar una estadistica que todavia no tiene apuestas (si ya tiene, hay que anularla para devolver lo apostado).
create or replace function public.wager_admin_delete_market(p_id text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.wager_is_admin() then raise exception 'admin'; end if;
  if exists (select 1 from public.wager_bets where match_id = p_id) then raise exception 'has_bets'; end if;
  delete from public.wager_markets where match_id = p_id and kind = 'prop' and winner is null;
end $$;

revoke all on function public.wager_admin_upsert_prop(text, text, text, numeric, text, text, text, numeric, numeric, timestamptz),
  public.wager_admin_delete_market(text) from public, anon;
grant execute on function public.wager_admin_upsert_prop(text, text, text, numeric, text, text, text, numeric, numeric, timestamptz),
  public.wager_admin_delete_market(text) to authenticated;

-- ============================================================================
-- Apuestas de torneo (kind = 'tour'): una pregunta con varias opciones (campeon, que split da mas problemas, etc.).
-- Las opciones van en "choices": [{"id": "c1", "label": "Nombre", "odds": 3.5}, ...]. Cuota fija, igual que el resto.
-- ============================================================================
alter table public.wager_markets add column if not exists choices jsonb;
alter table public.wager_markets drop constraint if exists wager_markets_winner_check;   -- antes solo 'a' / 'b' / 'void'
alter table public.wager_bets    drop constraint if exists wager_bets_pick_check;        -- antes solo 'a' / 'b'
alter table public.wager_markets drop constraint if exists wager_markets_kind_chk;
do $$ begin
  alter table public.wager_markets add constraint wager_markets_kind_chk2 check (kind in ('match', 'prop', 'tour'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.wager_markets add constraint wager_markets_winner_len check (winner is null or char_length(winner) between 1 and 40);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.wager_bets add constraint wager_bets_pick_len check (char_length(pick) between 1 and 40);
exception when duplicate_object then null; end $$;

create or replace function public.wager_admin_upsert_tour(p_id text, p_title text, p_choices jsonb, p_start timestamptz)
returns void language plpgsql security definer set search_path = public as $$
declare c jsonb; n int := 0; ids text[] := '{}'; labels text[] := '{}'; o numeric; first_a jsonb; first_b jsonb;
begin
  if not public.wager_is_admin() then raise exception 'admin'; end if;
  if coalesce(char_length(p_id), 0) not between 1 and 200 or p_start is null then raise exception 'bad_market'; end if;
  if coalesce(char_length(btrim(p_title)), 0) not between 1 and 160 then raise exception 'bad_market'; end if;
  if p_choices is null or jsonb_typeof(p_choices) <> 'array' then raise exception 'bad_choices'; end if;
  for c in select * from jsonb_array_elements(p_choices) loop
    n := n + 1;
    if jsonb_typeof(c) <> 'object' or jsonb_typeof(c -> 'odds') <> 'number' then raise exception 'bad_choices'; end if;
    o := (c ->> 'odds')::numeric;
    if o < 1.01 or o > 15 then raise exception 'bad_odds'; end if;
    if coalesce(char_length(c ->> 'id'), 0) not between 1 and 40 or coalesce(char_length(btrim(c ->> 'label')), 0) not between 1 and 60 then raise exception 'bad_choices'; end if;
    if (c ->> 'id') = any(ids) or lower(btrim(c ->> 'label')) = any(labels) or (c ->> 'id') = 'void' then raise exception 'bad_choices'; end if;
    ids := ids || (c ->> 'id'); labels := labels || lower(btrim(c ->> 'label'));
    if n = 1 then first_a := c; elsif n = 2 then first_b := c; end if;
  end loop;
  if n < 2 or n > 40 then raise exception 'bad_choices'; end if;
  insert into public.wager_markets (match_id, kind, title, choices, a, b, odds_a, odds_b, start_at)
    values (p_id, 'tour', btrim(p_title), p_choices, btrim(first_a ->> 'label'), btrim(first_b ->> 'label'),
            (first_a ->> 'odds')::numeric, (first_b ->> 'odds')::numeric, p_start)
  on conflict (match_id) do update
    set title = excluded.title, choices = excluded.choices, a = excluded.a, b = excluded.b,
        odds_a = excluded.odds_a, odds_b = excluded.odds_b, start_at = excluded.start_at
    where public.wager_markets.kind = 'tour' and public.wager_markets.winner is null
      and not exists (select 1 from public.wager_bets bt where bt.match_id = public.wager_markets.match_id);
end $$;

revoke all on function public.wager_admin_upsert_tour(text, text, jsonb, timestamptz) from public, anon;
grant execute on function public.wager_admin_upsert_tour(text, text, jsonb, timestamptz) to authenticated;

-- El proceso automatico (service_role) puede llamar a las funciones que publican y cierran partidas y pagan predicciones.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.wager_admin_upsert_market(text, text, text, numeric, numeric, timestamptz),
      public.wager_admin_settle(text, text),
      public.wager_admin_upsert_prop(text, text, text, numeric, text, text, text, numeric, numeric, timestamptz),
      public.wager_admin_pay_predictions(text, jsonb) to service_role;
  end if;
end $$;
