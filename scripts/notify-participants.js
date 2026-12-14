// Mantiene en Discord un embed "CURRENT REGISTERED PARTICIPANTS" con los runners anotados por pais.
// Lee un CSV publicado (solo la columna de paises, sin nombres) y manda o edita el mensaje por webhook.
// Env:
//   PARTICIPANTS_CSV_URL           URL del CSV publicado de la pestana "Countries"
//   PARTICIPANTS_CSV_FILE          (pruebas) ruta a un CSV local en vez de la URL
//   DISCORD_PARTICIPANTS_WEBHOOK   URL del webhook del canal
//   DRY_RUN=1                      solo muestra el embed, no manda nada
// El id del mensaje se guarda en data/participants-message.json para editarlo en la proxima corrida.
const fs = require('fs');
const path = require('path');

const COLOR = 0x2A4BA0; // azul del torneo
const FORM_URL = 'https://forms.gle/fCxAgJ7MiwwNLEex7';
const STATE = path.join(__dirname, '..', 'data', 'participants-message.json');

// [codigo ISO, nombre a mostrar, ...alias en minusculas]
const COUNTRIES = [
  ['AR', 'Argentina', 'argentina'], ['BR', 'Brazil', 'brazil', 'brasil'], ['MX', 'Mexico', 'mexico', 'méxico'],
  ['US', 'United States', 'usa', 'us', 'united states', 'estados unidos', 'eeuu', 'ee.uu.', 'united states of america'],
  ['UY', 'Uruguay', 'uruguay'], ['CL', 'Chile', 'chile'], ['CO', 'Colombia', 'colombia'], ['PE', 'Peru', 'peru', 'perú'],
  ['EC', 'Ecuador', 'ecuador'], ['BO', 'Bolivia', 'bolivia'], ['PY', 'Paraguay', 'paraguay'], ['VE', 'Venezuela', 'venezuela'],
  ['CR', 'Costa Rica', 'costa rica'], ['PA', 'Panama', 'panama', 'panamá'], ['GT', 'Guatemala', 'guatemala'],
  ['DO', 'Dominican Republic', 'dominican republic', 'republica dominicana', 'república dominicana'],
  ['CU', 'Cuba', 'cuba'], ['SV', 'El Salvador', 'el salvador'], ['HN', 'Honduras', 'honduras'], ['NI', 'Nicaragua', 'nicaragua'],
  ['CA', 'Canada', 'canada', 'canadá'], ['ES', 'Spain', 'spain', 'españa', 'espana'], ['PT', 'Portugal', 'portugal'],
  ['FR', 'France', 'france', 'francia'], ['DE', 'Germany', 'germany', 'alemania', 'deutschland'], ['IT', 'Italy', 'italy', 'italia'],
  ['GB', 'United Kingdom', 'uk', 'united kingdom', 'england', 'scotland', 'wales', 'great britain', 'reino unido', 'inglaterra'],
  ['IE', 'Ireland', 'ireland', 'irlanda'], ['NL', 'Netherlands', 'netherlands', 'holland', 'paises bajos', 'países bajos'],
  ['BE', 'Belgium', 'belgium', 'belgica', 'bélgica'], ['CH', 'Switzerland', 'switzerland', 'suiza'], ['AT', 'Austria', 'austria'],
  ['SE', 'Sweden', 'sweden', 'suecia'], ['NO', 'Norway', 'norway', 'noruega'], ['DK', 'Denmark', 'denmark', 'dinamarca'],
  ['FI', 'Finland', 'finland', 'finlandia'], ['PL', 'Poland', 'poland', 'polonia'], ['CZ', 'Czechia', 'czechia', 'czech republic'],
  ['RU', 'Russia', 'russia', 'russian', 'rusia'], ['UA', 'Ukraine', 'ukraine', 'ucrania'], ['TR', 'Turkey', 'turkey', 'turkiye', 'türkiye', 'turquia'],
  ['GR', 'Greece', 'greece', 'grecia'], ['RO', 'Romania', 'romania', 'rumania'], ['HU', 'Hungary', 'hungary', 'hungria'],
  ['DZ', 'Algeria', 'algeria', 'argelia'], ['MA', 'Morocco', 'morocco', 'marruecos'], ['EG', 'Egypt', 'egypt', 'egipto'],
  ['TN', 'Tunisia', 'tunisia', 'tunez'], ['ZA', 'South Africa', 'south africa', 'sudafrica'], ['NG', 'Nigeria', 'nigeria'],
  ['IN', 'India', 'india'], ['PK', 'Pakistan', 'pakistan'], ['BD', 'Bangladesh', 'bangladesh'], ['ID', 'Indonesia', 'indonesia', 'indonesia id'],
  ['PH', 'Philippines', 'philippines', 'filipinas'], ['MY', 'Malaysia', 'malaysia', 'malasia'], ['SG', 'Singapore', 'singapore', 'singapur'],
  ['TH', 'Thailand', 'thailand', 'tailandia'], ['VN', 'Vietnam', 'vietnam'], ['JP', 'Japan', 'japan', 'japon', 'japón'],
  ['KR', 'South Korea', 'south korea', 'korea', 'corea del sur'], ['CN', 'China', 'china'], ['TW', 'Taiwan', 'taiwan'],
  ['AU', 'Australia', 'australia'], ['NZ', 'New Zealand', 'new zealand', 'nueva zelanda'], ['IL', 'Israel', 'israel'],
  ['SA', 'Saudi Arabia', 'saudi arabia', 'arabia saudita'], ['AE', 'United Arab Emirates', 'uae', 'united arab emirates'],
  ['JO', 'Jordan', 'jordan', 'jordania'], ['LB', 'Lebanon', 'lebanon', 'libano', 'líbano'], ['IQ', 'Iraq', 'iraq', 'irak'], ['IR', 'Iran', 'iran', 'irán'],
  ['KW', 'Kuwait', 'kuwait'], ['QA', 'Qatar', 'qatar', 'catar'], ['BH', 'Bahrain', 'bahrain'], ['OM', 'Oman', 'oman'], ['SY', 'Syria', 'syria', 'siria'],
  ['LY', 'Libya', 'libya', 'libia'], ['SD', 'Sudan', 'sudan'], ['KE', 'Kenya', 'kenya'], ['GH', 'Ghana', 'ghana'], ['ET', 'Ethiopia', 'ethiopia'],
  ['LK', 'Sri Lanka', 'sri lanka'], ['NP', 'Nepal', 'nepal'], ['MN', 'Mongolia', 'mongolia'], ['HK', 'Hong Kong', 'hong kong'],
  ['KZ', 'Kazakhstan', 'kazakhstan', 'kazajistan'], ['BY', 'Belarus', 'belarus', 'bielorrusia'], ['GE', 'Georgia', 'georgia'], ['AM', 'Armenia', 'armenia'],
  ['AZ', 'Azerbaijan', 'azerbaijan'], ['RS', 'Serbia', 'serbia'], ['HR', 'Croatia', 'croatia', 'croacia'], ['BG', 'Bulgaria', 'bulgaria'],
  ['SK', 'Slovakia', 'slovakia', 'eslovaquia'], ['SI', 'Slovenia', 'slovenia', 'eslovenia'], ['LT', 'Lithuania', 'lithuania', 'lituania'],
  ['LV', 'Latvia', 'latvia', 'letonia'], ['EE', 'Estonia', 'estonia'], ['IS', 'Iceland', 'iceland', 'islandia'], ['LU', 'Luxembourg', 'luxembourg', 'luxemburgo'],
  ['PR', 'Puerto Rico', 'puerto rico'], ['JM', 'Jamaica', 'jamaica'], ['TT', 'Trinidad and Tobago', 'trinidad and tobago', 'trinidad'], ['HT', 'Haiti', 'haiti'],
].map(([code, name, ...alias]) => ({ code, name, alias }));

const strip = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9. ]/g, ' ').replace(/\s+/g, ' ').trim();
const byAlias = new Map();
for (const c of COUNTRIES) for (const a of [c.name.toLowerCase(), ...c.alias]) byAlias.set(strip(a), c);
const flag = code => String.fromCodePoint(...[...code].map(ch => 0x1F1E6 + ch.charCodeAt(0) - 65));

function parseCsvFirstColumn(text) {
  const out = [];
  for (const line of text.replace(/\r/g, '').split('\n')) {
    let cell = line.startsWith('"') ? (line.match(/^"((?:[^"]|"")*)"/) || [, ''])[1].replace(/""/g, '"') : line.split(',')[0];
    cell = cell.trim();
    if (cell) out.push(cell);
  }
  return out;
}

function buildEmbed(rawCountries) {
  const counts = new Map(); const unknown = [];
  for (const raw of rawCountries) {
    if (/^(country|pais|país)$/i.test(raw)) continue;
    const c = byAlias.get(strip(raw));
    if (c) counts.set(c, (counts.get(c) || 0) + 1); else unknown.push(raw);
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0) + unknown.length;
  const lines = [...counts].sort((a, b) => b[1] - a[1] || a[0].name.localeCompare(b[0].name))
    .map(([c, n]) => `${flag(c.code)} ${c.name}: ${n}`);
  if (unknown.length) lines.push(`🏳️ Other: ${unknown.length}`);
  lines.push('', `Not registered yet? **[Fill out the form](${FORM_URL})**`);
  return { unknown, embed: { title: `CURRENT REGISTERED PARTICIPANTS: ${total}`, description: lines.join('\n'), color: COLOR } };
}

(async () => {
  let text;
  if (process.env.PARTICIPANTS_CSV_FILE) text = fs.readFileSync(process.env.PARTICIPANTS_CSV_FILE, 'utf8');
  else if (process.env.PARTICIPANTS_CSV_URL) {
    const r = await fetch(process.env.PARTICIPANTS_CSV_URL);
    if (!r.ok) throw new Error('No pude leer el CSV: HTTP ' + r.status);
    text = await r.text();
  } else { console.log('Falta PARTICIPANTS_CSV_URL (o PARTICIPANTS_CSV_FILE).'); return; }

  const { embed, unknown } = buildEmbed(parseCsvFirstColumn(text));
  if (unknown.length) console.log('Paises sin reconocer (agregar a COUNTRIES): ' + unknown.join(' | '));
  if (process.env.DRY_RUN) { console.log(embed.title + '\n' + embed.description); return; }

  const url = process.env.DISCORD_PARTICIPANTS_WEBHOOK;
  if (!url) { console.log('Falta DISCORD_PARTICIPANTS_WEBHOOK: no se manda nada.'); return; }
  const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {};
  const hash = require('crypto').createHash('sha1').update(JSON.stringify(embed)).digest('hex');
  if (state.id && state.hash === hash) { console.log('Sin cambios, no se edita.'); return; }

  const body = JSON.stringify({ username: 'Ditman Cup', embeds: [embed], allowed_mentions: { parse: [] } });
  const headers = { 'Content-Type': 'application/json' };
  let res = state.id ? await fetch(`${url}/messages/${state.id}`, { method: 'PATCH', headers, body }) : null;
  if (!res || res.status === 404) res = await fetch(url + '?wait=true', { method: 'POST', headers, body });
  if (!res.ok) throw new Error(`Discord respondio ${res.status}: ${await res.text()}`);
  const msg = await res.json();
  fs.writeFileSync(STATE, JSON.stringify({ id: msg.id, hash }, null, 2) + '\n');
  console.log(`Embed ${state.id ? 'editado' : 'enviado'} (${embed.title}).`);
})().catch(e => { console.error(e.message); process.exit(1); });
