// Analiza estrategias + historial de apuestas. Solo mÃ³dulos nativos de Node.
const fs = require('fs');
const path = require('path');
const D = path.join(__dirname, 'extracted', 'Bf Bot Manager V3');

const dec = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const tag = (x, t) => { const m = x.match(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`)); return m ? dec(m[1]) : ''; };
const blocks = (x, t) => [...x.matchAll(new RegExp(`<${t}(?:\\s[^>]*)?>[\\s\\S]*?</${t}>`, 'g'))].map(m => m[0]);
const num = v => { const n = parseFloat(v); return isNaN(n) ? 0 : n; };
const r2 = n => Math.round(n * 100) / 100;

// ---------- Estrategias ----------
function parseStrategies(file) {
  const xml = fs.readFileSync(file, 'utf8');
  return blocks(xml, 'BettingStrategy').map(b => {
    const sec = n => {
      const s = tag(b, n);
      return blocks(s, n.replace(/s$/, '')).map(c => tag(c, 'ShortCondSettingsDescription').trim().replace(/\s+/g, ' ')).filter(Boolean);
    };
    // Campos de nivel estrategia (despuÃ©s de las listas de condiciones)
    const tail = b.replace(/<(MarketConditions|SelectionConditions|PreStakeConditions|StakeConditions|BetConditions|StandaloneConditions)>[\s\S]*?<\/\1>/g, '');
    return {
      id: tag(b, 'Identifier'), name: tag(b, 'Name'), group: tag(b, 'Group'),
      wins: num(tag(tail, 'WinningBets')), losses: num(tag(tail, 'LosingBets')),
      saved: num(tag(tail, 'SavedStrategyProfitAndLoss')), allTime: num(tag(tail, 'AllTimeTotalStrategyProfitAndLoss')),
      stake: tag(tail, 'Stake'), minP: tag(tail, 'MinPrice'), maxP: tag(tail, 'MaxPrice'),
      myPrice: tag(tail, 'MyPrice'), amountToWin: tag(tail, 'AmountToWin'), liability: tag(tail, 'Liability'),
      persistence: tag(tail, 'Persistence'), orderType: tag(tail, 'OrderType'),
      maxPerRunner: tag(tail, 'MaxNumOfBetsPerRunner'), maxPerMarket: tag(tail, 'MaxNumOfBetsPerMarket'),
      maxPerEvent: tag(tail, 'MaxNumOfBetsPerEvent'), maxLiab: tag(tail, 'MaxBetLiability'),
      market: sec('MarketConditions'), selection: sec('SelectionConditions'),
      prestake: sec('PreStakeConditions'), stakeC: sec('StakeConditions'),
      bet: sec('BetConditions'), standalone: sec('StandaloneConditions'),
    };
  });
}
const strategies = parseStrategies(path.join(D, 'multiple_strategies_conditions.xml'));
const byId = Object.fromEntries(strategies.map(s => [s.id, s]));

// ---------- Historial ----------
const hx = fs.readFileSync(path.join(D, 'uk_bets_history.xml'), 'utf8');
const bets = blocks(hx, 'BetHistoryItem').map(b => ({
  sid: tag(b, 'StrategyID'), sname: tag(b, 'StrategyName'), type: tag(b, 'BetType'),
  matched: num(tag(b, 'Matched')), pl: num(tag(b, 'ProfitLoss')), price: num(tag(b, 'AvgPrice')),
  status: tag(b, 'Status'), sim: tag(b, 'SimulatedBet') === 'true', date: tag(b, 'PlacedDate'),
  mtype: tag(b, 'MarketType'), market: tag(b, 'MarketId'), comm: num(tag(b, 'Commission')), cur: tag(b, 'Currency'),
}));

function agg(list) {
  const o = { n: list.length, settled: 0, wins: 0, losses: 0, void: 0, staked: 0, pl: 0, markets: new Set(), back: 0, lay: 0, first: null, last: null, priceSum: 0 };
  for (const b of list) {
    o.staked += b.matched; o.pl += b.pl; o.markets.add(b.market); o.priceSum += b.price;
    if (b.type === 'BACK') o.back++; else o.lay++;
    if (b.status === 'SETTLED') { o.settled++; if (b.pl > 0) o.wins++; else if (b.pl < 0) o.losses++; else o.void++; }
    if (b.date) { if (!o.first || b.date < o.first) o.first = b.date; if (!o.last || b.date > o.last) o.last = b.date; }
  }
  return o;
}
const groups = {};
for (const b of bets) { const k = b.sid || b.sname; (groups[k] = groups[k] || []).push(b); }

const total = agg(bets);
const rows = Object.entries(groups).map(([k, l]) => ({ k, name: (byId[k] && byId[k].name) || l[0].sname, a: agg(l), s: byId[k] }))
  .sort((a, b) => b.a.pl - a.a.pl);

// ---------- Markdown ----------
const L = [];
const pct = (a, b) => b ? (100 * a / b).toFixed(1) + '%' : '-';
L.push('# Resumen de estrategias e historial â€” BF Bot Manager V3\n');
L.push(`Generado con \`analyze.js\` a partir de \`extracted/Bf Bot Manager V3/\`.\n`);
L.push('## 1. Historial global (`uk_bets_history`)\n');
L.push(`- Apuestas totales: **${total.n}** (liquidadas: ${total.settled}; simuladas: ${bets.filter(b => b.sim).length})`);
L.push(`- Aciertos: **${total.wins}** Â· Fallos: **${total.losses}** Â· Neutras/void: ${total.void} Â· Acierto: **${pct(total.wins, total.wins + total.losses)}**`);
L.push(`- Mercados distintos: ${total.markets.size} Â· Stake total emparejado: ${r2(total.staked)} Â· Back: ${total.back} / Lay: ${total.lay}`);
L.push(`- **Beneficio/PÃ©rdida neto: ${r2(total.pl)}** (${[...new Set(bets.map(b => b.cur))].join(', ')}) Â· ROI sobre stake: ${pct(total.pl, total.staked)}`);
L.push(`- Periodo: ${total.first} â†’ ${total.last}\n`);

L.push('## 2. MÃ©tricas por estrategia (ordenadas por P/L)\n');
L.push('| Estrategia | Grupo | Apuestas | Aciertos | Fallos | % Acierto | Back/Lay | Stake total | P/L | ROI | P/L guardado (AllTime) |');
L.push('|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|');
for (const r of rows) {
  const a = r.a;
  L.push(`| ${r.name} | ${r.s ? r.s.group : ''} | ${a.n} | ${a.wins} | ${a.losses} | ${pct(a.wins, a.wins + a.losses)} | ${a.back}/${a.lay} | ${r2(a.staked)} | **${r2(a.pl)}** | ${pct(a.pl, a.staked)} | ${r.s ? r2(r.s.allTime) : 'n/d'} |`);
}
L.push('\nNota: "P/L guardado" es el acumulado interno del bot (`AllTimeTotalStrategyProfitAndLoss`) y puede incluir apuestas anteriores al historial actual.\n');

L.push('## 3. Estrategias configuradas sin apuestas en el historial\n');
const noBets = strategies.filter(s => !groups[s.id]);
L.push(noBets.length ? noBets.map(s => `- ${s.name} (${s.group || 'sin grupo'}) â€” contador interno: ${s.wins} ganadas / ${s.losses} perdidas, P/L guardado ${s.allTime}`).join('\n') : '(ninguna)');
L.push('\n## 4. LÃ³gica de cada estrategia\n');
for (const s of strategies) {
  const a = groups[s.id] ? agg(groups[s.id]) : null;
  L.push(`### ${s.name}  \`${s.id}\``);
  L.push(`- Grupo: ${s.group || '-'} Â· Contador interno: ${s.wins}W/${s.losses}L Â· P/L acumulado guardado: ${s.allTime}`);
  if (a) L.push(`- Historial: ${a.n} apuestas, ${a.wins} aciertos, P/L ${r2(a.pl)}`);
  if (s.stake) L.push(`- **Stake**: ${s.stake}${s.amountToWin === 'true' ? ' (modo "amount to win")' : ''}${s.liability === 'true' ? ' (modo liability)' : ''} Â· precio ${s.minP}â€“${s.maxP} (${s.myPrice}) Â· ${s.persistence}/${s.orderType}`);
  L.push(`- LÃ­mites: ${s.maxPerRunner}/runner, ${s.maxPerMarket}/mercado, ${s.maxPerEvent}/evento; liability mÃ¡x. ${s.maxLiab}`);
  const list = (t, arr) => { if (arr.length) { L.push(`- **${t}**:`); arr.forEach(x => L.push(`  - ${x}`)); } };
  list('Filtros de mercado (entrada)', s.market);
  list('Condiciones de selecciÃ³n / entrada', s.selection);
  list('Condiciones pre-stake', s.prestake);
  list('Condiciones de stake', s.stakeC);
  list('Condiciones de apuesta / salida (cash-out, stop, etc.)', s.bet);
  list('Condiciones standalone', s.standalone);
  L.push('');
}
fs.writeFileSync(path.join(__dirname, 'resumen_estrategias.md'), L.join('\n'), 'utf8');
console.log(`Estrategias: ${strategies.length}, apuestas: ${bets.length}, P/L: ${r2(total.pl)}`);


