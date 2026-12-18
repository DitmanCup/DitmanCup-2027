# Pruebas del Merchant's Wager

Prueban el SQL real (`supabase/wager.sql`) en un Postgres local (PGlite) y el modelo de cuotas real (`js/script.js`).
No tocan Supabase ni la pagina. Instalar una vez: `npm i @electric-sql/pglite` dentro de esta carpeta.

- `sql.test.mjs`: unas 70 comprobaciones (bienvenida, regalos, tope de apuesta, estadisticas, torneo, racha diaria, permisos). Debe terminar sin "FALLA".
- `sim.mjs`: 92 jugadores con 7 estrategias durante N dias contra el SQL real. Controla que el dinero cuadre al peso, que no haya saldos negativos ni apuestas sin cerrar. Variables: `SEED`, `DAYS` (21), `PRICE_ROLE`, `PRICE_VIP`.
- `worker.test.mjs`: el proceso automatico de GitHub Actions (scripts/wager-sync.js) de punta a punta: hoja de ejemplo, SQL real, entrando como service_role.
- `calib.mjs`: compara las formulas de las estadisticas con una simulacion Monte Carlo (desvio maximo esperado menor a 1 %).
- `ev.mjs`: valor esperado de apostar siempre al favorito / al sorpresa (debe ser menor o igual a 1).

Ejemplo: `DAYS=42 PRICE_ROLE=30000 PRICE_VIP=80000 SEED=7 node sim.mjs`
