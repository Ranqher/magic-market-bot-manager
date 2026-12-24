// Exporta el historial de apuestas a CSV (solo módulos nativos).
const fs = require('fs');
const path = require('path');
const D = path.join(__dirname, 'extracted', 'Bf Bot Manager V3');
const dec = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const tag = (x, t) => { const m = x.match(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`)); return m ? dec(m[1]) : ''; };
const blocks = (x, t) => [...x.matchAll(new RegExp(`<${t}(?:\\s[^>]*)?>[\\s\\S]*?</${t}>`, 'g'))].map(m => m[0]);

const sx = fs.readFileSync(path.join(D, 'multiple_strategies_conditions.xml'), 'utf8');
const strat = {};
for (const b of blocks(sx, 'BettingStrategy')) strat[tag(b, 'Identifier')] = { name: tag(b, 'Name'), group: tag(b, 'Group') };

const hx = fs.readFileSync(path.join(D, 'uk_bets_history.xml'), 'utf8');
const cols = [
  ['PlacedDate', 'Fecha apuesta'], ['StartTime', 'Inicio evento'], ['SettledDate', 'Fecha liquidación'],
  ['StrategyID', 'ID estrategia'], ['StrategyName', 'Estrategia'], ['Group', 'Grupo'], ['InCurrentConfig', 'Estrategia en config actual'],
  ['BetType', 'Tipo (BACK/LAY)'], ['EventTypeName', 'Deporte'], ['CompetitionName', 'Competición'],
  ['FullMarketName', 'Mercado completo'], ['MarketType', 'Tipo mercado'], ['SelectionName', 'Selección'],
  ['PriceRequested', 'Cuota solicitada'], ['AvgPrice', 'Cuota media'], ['Matched', 'Stake emparejado'],
  ['ProfitLoss', 'Beneficio/Pérdida'], ['Result', 'Resultado'], ['Status', 'Estado'], ['SimulatedBet', 'Simulada'],
  ['Commission', 'Comisión'], ['Currency', 'Moneda'], ['CountryCode', 'País'], ['MarketId', 'MarketId'], ['BetId', 'BetId'],
];
const numeric = new Set(['PriceRequested', 'AvgPrice', 'Matched', 'ProfitLoss', 'Commission']);

const rows = blocks(hx, 'BetHistoryItem').map(b => {
  const r = {};
  for (const [k] of cols) r[k] = tag(b, k);
  const s = strat[r.StrategyID];
  r.Group = s ? s.group : ''; r.InCurrentConfig = s ? 'Sí' : 'No';
  if (s && s.name) r.StrategyName = s.name;
  const pl = parseFloat(r.ProfitLoss);
  r.Result = r.Status !== 'SETTLED' ? 'Sin liquidar' : pl > 0 ? 'Ganada' : pl < 0 ? 'Perdida' : 'Neutra';
  r.SimulatedBet = r.SimulatedBet === 'true' ? 'Sí' : 'No';
  return r;
});
rows.sort((a, b) => a.PlacedDate.localeCompare(b.PlacedDate));

function write(file, sep, decComma) {
  const q = v => { v = String(v); return /[";,\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const lines = [cols.map(c => q(c[1])).join(sep)];
  for (const r of rows) lines.push(cols.map(([k]) => {
    let v = r[k];
    if (numeric.has(k) && decComma) v = v.replace('.', ',');
    return q(v);
  }).join(sep));
  fs.writeFileSync(path.join(__dirname, file), '\uFEFF' + lines.join('\r\n'), 'utf8');
}
write('historial_apuestas.csv', ',', false);
write('historial_apuestas_excel_es.csv', ';', true);
console.log(`Filas: ${rows.length}`);
