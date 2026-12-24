// Resumen por competición: 1 unidad por operación, comisión 6,55 % sobre ganancias, solo SETTLED.
const fs = require('fs');
const path = require('path');
const SRC = 'c:/Users/Hades/Desktop/bfbm 2024 -2026 minigun.csv';
const COMM = 0.0655;
const num = s => parseFloat(String(s).replace(/\./g, '').replace(',', '.')) || 0;
const numPlain = s => parseFloat(String(s).replace(',', '.')) || 0; // cuotas: "1,33"

const lines = fs.readFileSync(SRC, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
const head = lines[0].split(';');
const idx = n => head.indexOf(n);
const I = { comp: idx('Competición'), type: idx('Tipo (BACK/LAY)'), odds: idx('Cuota media'), pl: idx('Beneficio/Pérdida'), st: idx('Estado'), strat: idx('Estrategia'), res: idx('Resultado') };

const groups = {};
const byStrat = {};
let total = 0, skipped = 0;
function add(map, key, o) {
  const g = (map[key] = map[key] || { n: 0, w: 0, l: 0, gross: 0, comm: 0, net: 0 });
  g.n++; if (o.win) g.w++; else g.l++;
  g.gross += o.gross; g.comm += o.comm; g.net += o.net;
}
for (const line of lines.slice(1)) {
  const c = line.split(';');
  if (c[I.st] !== 'SETTLED') { skipped++; continue; }
  const odds = numPlain(c[I.odds]);
  const win = numPlain(c[I.pl]) > 0;
  const back = c[I.type] === 'BACK';
  // 1 unidad = responsabilidad
  const gross = win ? (back ? odds - 1 : 1 / (odds - 1)) : -1;
  const comm = win ? gross * COMM : 0;
  const o = { win, gross, comm, net: gross - comm };
  add(groups, c[I.comp] || '(sin competición)', o);
  add(byStrat, c[I.strat], o);
  total++;
}
const fmt = n => n.toFixed(2).replace('.', ',');
const row = (k, g) => `| ${k} | ${g.n} | ${g.w} | ${g.l} | ${(100 * g.w / g.n).toFixed(1).replace('.', ',')}% | ${fmt(g.gross)} | ${fmt(-g.comm)} | **${fmt(g.net)}** | ${(100 * g.net / g.n).toFixed(1).replace('.', ',')}% |`;
const tot = Object.values(groups).reduce((a, g) => ({ n: a.n + g.n, w: a.w + g.w, l: a.l + g.l, gross: a.gross + g.gross, comm: a.comm + g.comm, net: a.net + g.net }), { n: 0, w: 0, l: 0, gross: 0, comm: 0, net: 0 });
const hdr = '| {K} | Ops | Ganadas | Perdidas | % Acierto | Bruto (u) | Comisión (u) | Neto (u) | ROI/op |\n|---|--:|--:|--:|--:|--:|--:|--:|--:|';
const table = (map, label) => hdr.replace('{K}', label) + '\n' + Object.entries(map).sort((a, b) => b[1].net - a[1].net).map(([k, g]) => row(k, g)).join('\n');

const md = `# Resumen Minigun 2024–2026 por competición

- Fuente: \`bfbm 2024 -2026 minigun.csv\` · solo \`SETTLED\` (${total} ops; ${skipped} excluidas)
- 1 unidad de **stake** por operación (cuota media). Ganada BACK: \`cuota−1\`; ganada LAY: \`+1\`; perdida BACK: \`−1\`; perdida LAY: \`−(cuota−1)\`
- Comisión 6,55 % aplicada sobre la ganancia de cada operación ganada
- Ganada/perdida según el signo de \`Beneficio/Pérdida\` del CSV

## Total
${table({ 'TOTAL': tot }, 'Total')}

## Por competición (ordenado por neto)
${table(groups, 'Competición')}

## Por estrategia
${table(byStrat, 'Estrategia')}
`;
const out = path.join(__dirname, '..', 'docs', 'resumen_minigun_por_competicion.md');
fs.writeFileSync(out, md, 'utf8');
console.log(md.split('\n').slice(0, 14).join('\n'), '\n...\nOps', total, 'Neto', tot.net.toFixed(2));

