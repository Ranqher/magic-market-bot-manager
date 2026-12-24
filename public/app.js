const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
if (tg) {
  tg.ready();
  tg.expand();
}

const PREF_KEY = 'mmbm_ui_prefs_v2';
function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
  } catch {
    return {};
  }
}
function savePrefs(patch) {
  try {
    const next = { ...loadPrefs(), ...patch };
    localStorage.setItem(PREF_KEY, JSON.stringify(next));
  } catch {}
}

const prefs = loadPrefs();
let state = null;
let activeTab = prefs.activeTab || 'markets';
let marketStatusFilter = prefs.marketStatusFilter || 'all';
let marketDateFilter = prefs.marketDateFilter || 'all';
let competitionFilter = prefs.competitionFilter || 'all';
let marketSort = prefs.marketSort || 'time';
let searchTerm = '';
let expandAllMarkets = Boolean(prefs.expandAllMarkets);
let showAllMarketRows = false;
let stratFamilyFilter = prefs.stratFamilyFilter || 'ALL';

const expandedMarkets = new Set();
const expandedStrats = new Set();
const stratInspectorTab = new Map(); // stratId -> 'rules' | 'bets' | 'reports'
let lastCompSig = '';

const OPEN_DOMESTIC_KEYWORDS = [
  'england premier league', 'english premier league', 'germany bundesliga', 'france ligue 1',
  'eredivisie', 'scotland premier league', 'scottish premiership', 'portugal primeira liga',
  'denmark superliga', 'sweden allsvenskan', 'allsvenskan', 'norway eliteserien', 'eliteserien',
  'belgium 1st division a', 'first division a', 'switzerland super league', 'swiss super league',
  'greece super league', 'greek super league',
];
const EXCLUDED_COMP_KEYWORDS = [
  'cup', 'copa', 'pokal', 'taca', 'coupe', 'trophy', 'shield', 'champions league', 'europa',
  'conference', 'nations league', 'qualifiers', 'friendly', 'women', 'swpl',
  'bundesliga 2', 'super league 2', 'league 2', 'premier league 2', 'u19', 'u20', 'u21', 'u23', 'reserve', 'reserves',
];

function authHeaders() {
  const h = { 'Content-Type': 'application/json' };
  if (tg && tg.initData) h['X-Telegram-Init-Data'] = tg.initData;
  return h;
}

async function api(url, opts = {}) {
  const res = await fetch(url, { ...opts, headers: { ...authHeaders(), ...(opts.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data.data;
}

function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const qs = tg && tg.initData ? `?initData=${encodeURIComponent(tg.initData)}` : '';
  const ws = new WebSocket(`${proto}://${location.host}/ws${qs}`);
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'state') {
      state = msg.data;
      renderAll();
    }
  };
  ws.onclose = () => setTimeout(connectWs, 2500);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function fmtDateTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  const datePart = d.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit' });
  const timePart = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `${datePart} ${timePart}`;
}

function fmtMatchDateParts(iso) {
  if (!iso) {
    return { dayKey: 'none', dayPrefix: '', shortDate: '-', time: '-', groupHeader: 'Sin fecha', dayDiff: 999 };
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return { dayKey: 'none', dayPrefix: '', shortDate: '-', time: '-', groupHeader: 'Sin fecha', dayDiff: 999 };
  }
  const now = new Date();
  const startOf = (dt) => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  const dayDiff = Math.round((startOf(d) - startOf(now)) / 86400000);
  const shortDate = d.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit' });
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const dayPrefix = dayDiff === 0
    ? 'Hoy'
    : dayDiff === 1
      ? 'Mañ'
      : dayDiff === -1
        ? 'Ayer'
        : d.toLocaleDateString('es-ES', { weekday: 'short' }).replace('.', '');
  const cap = (txt) => txt.charAt(0).toUpperCase() + txt.slice(1);
  const groupHeader = dayDiff === 0
    ? `Hoy · ${cap(d.toLocaleDateString('es-ES', { weekday: 'long', day: '2-digit', month: '2-digit' }))}`
    : dayDiff === 1
      ? `Mañana · ${cap(d.toLocaleDateString('es-ES', { weekday: 'long', day: '2-digit', month: '2-digit' }))}`
      : cap(d.toLocaleDateString('es-ES', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' }));
  const dayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { dayKey, dayPrefix: cap(dayPrefix), shortDate, time, groupHeader, dayDiff };
}

function isOpenLeague(comp) {
  const s = String(comp || '').toLowerCase();
  if (EXCLUDED_COMP_KEYWORDS.some((b) => s.includes(b))) return false;
  return OPEN_DOMESTIC_KEYWORDS.some((k) => s.includes(k));
}

function countMySelections() {
  if (!state?.mySelections) return 0;
  let n = 0;
  for (const m of Object.values(state.mySelections)) {
    if (m.h) n++;
    if (m.d) n++;
    if (m.a) n++;
  }
  return n;
}

function calcChancePct(rq) {
  if (!rq || !rq.back || !rq.lay) return null;
  const mid = (rq.back + rq.lay) / 2;
  if (mid <= 0) return null;
  return (100 / mid).toFixed(1);
}

function getFirstFav(ev) {
  const candidates = [
    { code: '1', key: 'h', q: ev.quotes?.h },
    { code: 'X', key: 'd', q: ev.quotes?.d },
    { code: '2', key: 'a', q: ev.quotes?.a },
  ].filter((c) => c.q && c.q.back);
  if (!candidates.length) return null;
  candidates.sort((a, b) => a.q.back - b.q.back);
  return candidates[0];
}

function setActiveView(tab) {
  activeTab = tab;
  savePrefs({ activeTab });
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.drawer-nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.navTab === tab));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
  renderAll();
}

function syncToolbarControls() {
  document.getElementById('marketStatusSelect').value = marketStatusFilter;
  document.getElementById('marketDateSelect').value = marketDateFilter;
  document.getElementById('marketSortSelect').value = marketSort;
  document.getElementById('stratFamilySelect').value = stratFamilyFilter;
  const btnExp = document.getElementById('btnToggleExpandAllMarkets');
  btnExp.textContent = expandAllMarkets ? '− Contraer lista' : '+ Expandir cuotas';
}

function syncCompetitionDropdown() {
  if (!state) return;
  const counts = new Map();
  for (const ev of state.events) {
    const name = ev.competition_name || 'Sin competición';
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const entries = Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  const sig = `${entries.map(([k, v]) => `${k}:${v}`).join('|')}::sel=${competitionFilter}`;
  if (sig === lastCompSig) return;
  lastCompSig = sig;

  const sel = document.getElementById('competitionSelect');
  let opts = `<option value="all">Competición: Todas (${state.events.length})</option>`;
  if (competitionFilter !== 'all' && !counts.has(competitionFilter)) {
    opts += `<option value="${esc(competitionFilter)}">${esc(competitionFilter)} (0)</option>`;
  }
  for (const [name, cnt] of entries) {
    opts += `<option value="${esc(name)}">${esc(name)} (${cnt})</option>`;
  }
  sel.innerHTML = opts;
  sel.value = competitionFilter;
}

function renderTopbar() {
  if (!state) return;
  const f = state.feedStatus;
  const dot = document.getElementById('feedDot');
  dot.className = 'dot' + (f.connected ? ' live' : '');
  const srcLabel = f.source === 'magic' ? 'MagicMarkets LIVE' : 'Demo Sandbox';
  const cf = state.competitionFilter;
  const t = state.tunnelStatus || {};
  const tunnelTag = state.settings?.effectiveMiniAppUrl
    ? ` · Túnel: ${state.settings.effectiveMiniAppUrl.replace(/^https:\/\//, '')}`
    : (t.enabled ? ' · Túnel: iniciando...' : '');

  document.getElementById('feedQuickLine').textContent =
    `${f.source === 'magic' ? 'LIVE' : 'Demo'} · ${f.registeredCount} ev${cf?.enabled ? ` · 📋 ${cf.selectedCount} ligas` : ''}`;

  document.getElementById('feedSubtitle').textContent =
    `${srcLabel} · ${f.connected ? 'Conectado' : 'Desconectado'} · ${f.registeredCount} eventos suscritos${tunnelTag}${f.lastError ? ' · ' + f.lastError : ''}`;

  const dcs = document.getElementById('drawerCompSummary');
  if (dcs && cf) {
    dcs.textContent = cf.enabled
      ? `Filtro ACTIVO: ${cf.selectedCount} de ${cf.totalCompetitions} ligas (${cf.visibleEvents}/${cf.totalEvents} partidos)`
      : `Mostrando todas (${cf.totalCompetitions} ligas · ${cf.totalEvents} partidos)`;
  }

  document.getElementById('mysCountBadge').textContent = `⭐ ${countMySelections()} My S.`;
  const pl = state.summary?.totalNetUsdt || 0;
  const plBadge = document.getElementById('totalPlBadge');
  plBadge.textContent = `${pl >= 0 ? '+' : ''}${pl.toFixed(2)} USDT`;
  plBadge.className = 'badge pl ' + (pl >= 0 ? 'pos' : 'neg');
}

function renderMarkets() {
  if (!state) return;
  syncCompetitionDropdown();

  const betsByEvent = new Map();
  for (const tr of state.trades) {
    const arr = betsByEvent.get(tr.eventId) || [];
    arr.push(tr);
    betsByEvent.set(tr.eventId, arr);
  }

  const q = searchTerm.trim().toLowerCase();
  const nowMs = Date.now();
  const list = state.events.filter((ev) => {
    if (marketStatusFilter === 'live' && ev.ir_status !== 'in_running') return false;
    if (marketStatusFilter === 'pre' && ev.ir_status !== 'pre_event') return false;
    if (marketStatusFilter === 'mys' && !state.mySelections[ev.event_id]) return false;
    if (marketStatusFilter === 'open_leagues' && !isOpenLeague(ev.competition_name)) return false;
    if (marketStatusFilter === 'with_bets' && !betsByEvent.has(ev.event_id)) return false;
    if (competitionFilter !== 'all' && (ev.competition_name || 'Sin competición') !== competitionFilter) return false;
    if (marketDateFilter !== 'all' && ev.ir_status !== 'in_running') {
      const startMs = ev.start_time ? Date.parse(ev.start_time) : 0;
      if (marketDateFilter === 'today') {
        const dp = fmtMatchDateParts(ev.start_time);
        if (dp.dayDiff > 0) return false;
      } else if (marketDateFilter === '48h' && startMs && startMs - nowMs > 48 * 3600000) {
        return false;
      } else if (marketDateFilter === '72h' && startMs && startMs - nowMs > 72 * 3600000) {
        return false;
      }
    }
    if (q && !`${ev.event_name} ${ev.competition_name} ${ev.competition_country || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });

  list.sort((a, b) => {
    if (marketSort === 'comp') {
      const c = String(a.competition_name || '').localeCompare(String(b.competition_name || ''));
      if (c !== 0) return c;
    } else if (marketSort === 'liq') {
      return (b.quotes?.totalLiquidityUsdt || 0) - (a.quotes?.totalLiquidityUsdt || 0);
    } else if (marketSort === 'fav') {
      const fa = getFirstFav(a)?.q.back || 999;
      const fb = getFirstFav(b)?.q.back || 999;
      return fa - fb;
    }
    const aLive = a.ir_status === 'in_running' ? 0 : 1;
    const bLive = b.ir_status === 'in_running' ? 0 : 1;
    if (aLive !== bLive) return aLive - bLive;
    return new Date(a.start_time || 0) - new Date(b.start_time || 0);
  });

  document.getElementById('marketsCountInfo').textContent =
    list.length === state.events.length ? `${list.length} partidos` : `${list.length}/${state.events.length}`;
  const tbody = document.getElementById('marketsTbody');
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:var(--muted);padding:16px">No hay partidos que coincidan con el filtro seleccionado.</td></tr>`;
    return;
  }

  const MAX_INITIAL_ROWS = 150;
  const truncated = !showAllMarketRows && list.length > MAX_INITIAL_ROWS;
  const visibleList = truncated ? list.slice(0, MAX_INITIAL_ROWS) : list;

  let lastDaySection = '';
  const rowsHtml = visibleList.map((ev) => {
    const isLive = ev.ir_status === 'in_running';
    const isExpanded = expandAllMarkets || expandedMarkets.has(ev.event_id);
    const evBets = betsByEvent.get(ev.event_id) || [];
    const hasMyS = Boolean(state.mySelections[ev.event_id]);
    const dp = fmtMatchDateParts(ev.start_time);

    let dayHeaderRow = '';
    if (marketSort === 'time') {
      const sectionKey = isLive ? 'LIVE' : dp.dayKey;
      if (sectionKey !== lastDaySection) {
        lastDaySection = sectionKey;
        const sectionTitle = isLive ? '🟢 EN VIVO AHORA (IN-PLAY)' : `📅 ${dp.groupHeader}`;
        dayHeaderRow = `<tr class="bfbm-day-row"><td colspan="8">${esc(sectionTitle)}</td></tr>`;
      }
    }

    const dateStatusHtml = isLive
      ? `<div class="date-status-cell">
           <span class="match-clock live">IP ${ev.liveTime?.minute ?? '?'}'</span>
           <span class="match-date-sub">${dp.shortDate} · ${dp.time}</span>
         </div>`
      : `<div class="date-status-cell">
           <span class="match-date-main">${dp.dayPrefix} ${dp.shortDate}</span>
           <span class="match-clock">${dp.time}</span>
         </div>`;

    const reds = ev.redCards || [0, 0];
    const redTxt = (reds[0] || reds[1]) ? ` 🟥${reds[0]}-${reds[1]}` : '';
    const fav = getFirstFav(ev);
    const favText = fav ? `${fav.code} @${fav.q.back.toFixed(2)}` : '-';

    const qh = ev.quotes.h;
    const qd = ev.quotes.d;
    const qa = ev.quotes.a;
    const quickOddsHtml = `
      <div class="quick-odds-strip">
        <span class="q-chip" data-expand-ev="${esc(ev.event_id)}" title="Abrir cuadrícula de selección">
          1: <b>${qh.back ? qh.back.toFixed(2) : '-'}</b>/<span class="lay-mini">${qh.lay ? qh.lay.toFixed(2) : '-'}</span>
        </span>
        <span class="q-chip" data-expand-ev="${esc(ev.event_id)}">
          X: <b>${qd.back ? qd.back.toFixed(2) : '-'}</b>/<span class="lay-mini">${qd.lay ? qd.lay.toFixed(2) : '-'}</span>
        </span>
        <span class="q-chip" data-expand-ev="${esc(ev.event_id)}">
          2: <b>${qa.back ? qa.back.toFixed(2) : '-'}</b>/<span class="lay-mini">${qa.lay ? qa.lay.toFixed(2) : '-'}</span>
        </span>
      </div>
    `;

    const mainRow = `
      <tr class="bfbm-row ${evBets.length ? 'has-bets' : ''}">
        <td>
          <button type="button" class="expand-btn ${isExpanded ? 'open' : ''}" data-expand-ev="${esc(ev.event_id)}"
            title="Ver cuotas y casilla My S.">${isExpanded ? '−' : '+'}</button>
          ${evBets.length ? `<span class="bet-cog" title="${evBets.length} apuesta(s) simulada(s)">⚙ ${evBets.length}</span>` : ''}
        </td>
        <td>${dateStatusHtml}</td>
        <td>
          <span class="comp-tag">${ev.competition_country ? esc(ev.competition_country) + ' · ' : ''}${esc(ev.competition_name)}${redTxt}</span>
          <div class="ev-title">${hasMyS ? '⭐ ' : ''}${esc(ev.home)} vs ${esc(ev.away)}</div>
        </td>
        <td><span class="score-pill">${ev.liveScore[0]} - ${ev.liveScore[1]}</span></td>
        <td><b>${favText}</b></td>
        <td>${quickOddsHtml}</td>
        <td>${ev.quotes.backOverround ?? '-'}%</td>
        <td>$${Math.round(ev.quotes.totalLiquidityUsdt || 0)}</td>
      </tr>
    `;

    if (!isExpanded) return dayHeaderRow + mainRow;

    const preInfo = ev.preMatchBest
      ? `Pre-Match grabado: 1@${ev.preMatchBest.h?.back || '-'} · X@${ev.preMatchBest.d?.back || '-'} · 2@${ev.preMatchBest.a?.back || '-'}`
      : 'Pre-Match: aún sin grabar';
    const betsNote = evBets.length
      ? `Apuestas en este mercado: ${evBets.map((b) => `${b.strategyName} (${b.side} ${b.runnerLabel} @${b.odds})`).join(' · ')}`
      : '';

    const selRows = ['h', 'd', 'a'].map((rKey) => {
      const rq = ev.quotes[rKey];
      const rawMyS = state.mySelections[ev.event_id]?.[rKey];
      const checked = Boolean(rawMyS);
      const curMode = rawMyS === 'BACK' ? 'BACK' : rawMyS === 'LAY' ? 'LAY' : 'ANY';
      const modeCls = curMode === 'BACK' ? 'back' : curMode === 'LAY' ? 'lay' : '';
      const chance = calcChancePct(rq);
      const preVal = ev.preMatchBest?.[rKey]?.back;
      return `
        <tr>
          <td style="text-align:center">
            <div class="mys-cell">
              <input type="checkbox" class="mys-cb" title="Marcar en My Selections" ${checked ? 'checked' : ''}
                data-mys="${esc(ev.event_id)}" data-runner="${rKey}" />
              ${checked ? `<button type="button" class="mys-mode-btn ${modeCls}" data-mys-mode="${esc(ev.event_id)}" data-runner="${rKey}" data-cur-mode="${curMode}" title="Modo My S. (clic para alternar ANY / LAY / BACK)">${curMode}</button>` : ''}
            </div>
          </td>
          <td><b>${esc(rq.label)}</b> <small style="color:var(--muted)">(${rKey === 'h' ? 'Local 1' : rKey === 'd' ? 'Empate X' : 'Visitante 2'})</small></td>
          <td>${chance ? `${chance}%` : '-'}</td>
          <td>${preVal ? preVal.toFixed(2) : '-'}</td>
          <td>
            <button class="odds-btn back inline-odds-btn" ${rq.back ? '' : 'disabled'}
              data-bet-ev="${esc(ev.event_id)}" data-runner="${rKey}" data-side="BACK">
              <span class="p">${rq.back ? rq.back.toFixed(2) : '-'}</span>
              <span class="s">$${Math.round(rq.backMaxUsdt || 0)}</span>
            </button>
          </td>
          <td>
            <button class="odds-btn lay inline-odds-btn" ${rq.lay ? '' : 'disabled'}
              data-bet-ev="${esc(ev.event_id)}" data-runner="${rKey}" data-side="LAY">
              <span class="p">${rq.lay ? rq.lay.toFixed(2) : '-'}</span>
              <span class="s">${rq.against ? `ag ${rq.against.toFixed(2)} · ` : ''}$${Math.round(rq.againstMaxUsdt || 0)}</span>
            </button>
          </td>
          <td>${rq.backLayRatioPct !== null ? rq.backLayRatioPct + '%' : '-'}</td>
        </tr>
      `;
    }).join('');

    const detailRow = `
      <tr class="bfbm-detail-row">
        <td colspan="8">
          <div class="subgrid-meta">
            <span>Inicio: ${fmtDateTime(ev.start_time)} · ${preInfo} · Overround Back ${ev.quotes.backOverround ?? '-'}% / Lay ${ev.quotes.layOverround ?? '-'}%</span>
            ${betsNote ? `<span style="color:var(--green)">${esc(betsNote)}</span>` : ''}
          </div>
          <table class="selections-subgrid">
            <thead>
              <tr>
                <th style="width:48px;text-align:center">My S.</th>
                <th>Selección (Runner)</th>
                <th>Chance</th>
                <th>Pre</th>
                <th>Back (A favor)</th>
                <th>Lay (En contra)</th>
                <th>B/L %</th>
              </tr>
            </thead>
            <tbody>${selRows}</tbody>
          </table>
        </td>
      </tr>
    `;

    return dayHeaderRow + mainRow + detailRow;
  }).join('');

  tbody.innerHTML = truncated
    ? rowsHtml + `<tr><td colspan="8" style="text-align:center;padding:10px"><button type="button" class="btn secondary" data-show-all-markets="1">Mostrar todos (${list.length} partidos; mostrando primeros ${MAX_INITIAL_ROWS})</button></td></tr>`
    : rowsHtml;
}

function stratNameById(id) {
  return state?.strategies?.find((x) => x.id === id)?.name || id;
}

function renderStrategyInspector(s) {
  const activeSub = stratInspectorTab.get(s.id) || 'rules';
  const stratBets = state.trades.filter((t) => t.strategyId === s.id);
  const stratReports = (state.reports || []).filter((r) => r.strategyId === s.id);

  let bodyHtml = '';
  if (activeSub === 'rules') {
    const sf = s.safety || {};
    const m = s.market || {};
    const sel = s.selection || {};
    const pr = s.price || {};
    const sk = s.staking || {};
    const ex = s.exit || {};
    const runnerMap = {
      h: 'Local (1)', a: 'Visitante (2)', d: 'Empate (X)',
      ANY_MY_S: 'Cualquiera en My S.', FAV_1: '1º Favorito', UND_1: 'Underdog',
    };
    const sideMap = { LAY: 'LAY', BACK: 'BACK', MY_S_SIDE: 'Según My S.' };
    const trigMap = {
      NORMAL: 'Normal (marcadores)',
      LEADING_BY_1: 'Ganando 1-0 / 0-1',
      LEADING_BY_2: 'Ganando 2+ goles',
      ANY_LEADING: 'Cualquier ventaja',
      NOT_WINNING: 'No va ganando',
      UNDERDOG_1DOWN: 'Perdiendo 0-1 / 1-0',
      TRAILING_ANY: 'Va perdiendo',
      DRAWING: 'Empatando',
    };
    const phaseTxt = m.phase === 'PRE'
      ? `PRE (${m.preStartBeforeSec}s–${m.preStopBeforeSec}s)`
      : m.phase === 'PRE_AND_LIVE'
        ? `PRE+LIVE (${m.useMinuteFilter === false ? 'sin filtro min' : `min ${m.minuteMin}–${m.minuteMax}`})`
        : `LIVE (${m.useMinuteFilter === false ? 'sin filtro min' : `min ${m.minuteMin}–${m.minuteMax}`})`;

    bodyHtml = `
      <div class="rules-blocks">
        <div class="rule-box">
          <h4>1. Safety &amp; Límites (§9.1.7)</h4>
          <div class="rule-kv"><span>Máx / corredor</span><b>${sf.maxBetsPerRunner ?? 1}</b></div>
          <div class="rule-kv"><span>Máx / mercado</span><b>${sf.maxBetsPerMarket ?? 2}</b></div>
          <div class="rule-kv"><span>Riesgo máx/apuesta</span><b>$${sf.maxBetLiabilityUsdt ?? 50} USDT</b></div>
          <div class="rule-kv"><span>Exposición abierta máx</span><b>$${sf.maxOpenExposureUsdt ?? 50} USDT</b></div>
          <div class="rule-kv"><span>Favorito por</span><b>${sf.favoriteBy || 'CHANCE'}${sf.usePreMatchFavorite ? ' (Pre)' : ''}</b></div>
          <div class="rule-note">${esc(s.description || 'Sin descripción')}</div>
        </div>

        <div class="rule-box">
          <h4>2. Market Conditions (§14.1)</h4>
          <div class="rule-kv"><span>Fase</span><b>${phaseTxt}</b></div>
          <div class="rule-kv"><span>Delay estado/gol</span><b>${m.statusChangeDelaySec ?? 0}s</b></div>
          <div class="rule-kv"><span>Marcadores entrada</span><b>${(m.allowedScores || []).length ? esc(m.allowedScores.join(', ')) : 'Cualquiera'}</b></div>
          <div class="rule-kv"><span>Rojas rival / propia</span><b>&le;${m.maxOpponentRedCards ?? 0} / &le;${m.maxOwnRedCards ?? 1}</b></div>
          <div class="rule-kv"><span>Liquidez mín runner/mkt</span><b>$${m.minLiquidityUsdt ?? 0} / $${m.minMarketLiquidityUsdt ?? 0}</b></div>
          <div class="rule-kv"><span>Cuota Pre-Match</span><b>${m.checkPreMatchPrice ? `${m.preMatchTarget || 'BET_RUNNER'} ${m.preMatchPriceSide || 'BACK'} ${m.preMatchMinOdds}–${m.preMatchMaxOdds}` : 'No exige'}</b></div>
          <div class="rule-kv"><span>Overround Back/Lay</span><b>${m.useOverroundFilter ? `${m.minBackOverround}-${m.maxBackOverround}% / ${m.minLayOverround}-${m.maxLayOverround}%` : 'No'}</b></div>
          <div class="rule-kv"><span>Confirmar gol (Under 0.5/1.5)</span><b>${m.useOuConfirm === false ? 'No' : `Sí · sin mercado: ${m.ouUnknownPolicy === 'BLOCK' ? 'bloquea' : 'permite'}`}</b></div>
          ${m.onlyIfStrategyHasBetsId ? `<div class="rule-kv"><span>Solo si apostó</span><b>${esc(stratNameById(m.onlyIfStrategyHasBetsId))}</b></div>` : ''}
          ${m.blockIfStrategyHasBetsId ? `<div class="rule-kv"><span>Bloquea si apostó</span><b>${esc(stratNameById(m.blockIfStrategyHasBetsId))}</b></div>` : ''}
          <div class="rule-kv"><span>Filtro Ligas interno</span><b>${m.useLeagueFilter ? 'Activado' : 'Todas'}</b></div>
          ${m.useLeagueFilter ? `<div class="rule-note"><b>Permitidas:</b> ${esc((m.allowCompKeywords || []).join(', ') || 'Todas')}</div>
            <div class="rule-note"><b>Excluidas:</b> ${esc((m.excludeCompKeywords || []).join(', ') || 'Ninguna')}</div>` : ''}
        </div>

        <div class="rule-box">
          <h4>3. Selection &amp; Price (§14.2–14.3)</h4>
          <div class="rule-kv"><span>Exige ⭐ My S.</span><b>${sel.requireMySelection ? 'Sí (Semiauto)' : 'No (Auto)'}</b></div>
          <div class="rule-kv"><span>Tipo / Corredor</span><b>${sideMap[sel.side] || sel.side} · ${runnerMap[sel.runner] || sel.runner}</b></div>
          <div class="rule-kv"><span>Trigger vivo</span><b>${trigMap[sel.triggerMode] || sel.triggerMode || 'NORMAL'}</b></div>
          <div class="rule-kv"><span>Rango cuotas</span><b>${sel.minOdds} – ${sel.maxOdds}</b></div>
          <div class="rule-kv"><span>Back/Lay Ratio</span><b>${sel.useBackLayRatio === false ? 'Desactivado' : `&le; ${sel.maxBackLayRatioPct ?? 18}%`}</b></div>
          ${sel.checkOpponentOdds ? `<div class="rule-kv"><span>Cuota rival</span><b>${sel.opponentPriceSide || 'LAY'} ${sel.opponentMinOdds}–${sel.opponentMaxOdds}</b></div>` : ''}
          <div class="rule-kv"><span>Ajuste ticks</span><b>-${pr.improveByTicks ?? 0} / +${pr.worseByTicks ?? 0}</b></div>
          <div class="rule-kv"><span>Confirmar CS 0-0 &ge; 500</span><b>${sel.confirmCs00Dead ? 'Sí' : 'No'}</b></div>
        </div>

        <div class="rule-box">
          <h4>4. Staking &amp; Salida 3D/Hedge (§14.4–14.5)</h4>
          <div class="rule-kv"><span>Modo Staking</span><b>${sk.mode === 'PERCENT_BANK' ? `${sk.percentOfBank}% Banca` : `Fijo $${sk.fixedAmountUsdt}`}</b></div>
          <div class="rule-kv"><span>LAY / BACK</span><b>${sk.layStakeType || (sk.useLiabilityForLay !== false ? 'LIABILITY' : 'STAKE')} / ${sk.backStakeType || 'STAKE'}</b></div>
          <div class="rule-kv"><span>Ratchet / Banca fam.</span><b>${sk.useRatchet ? 'Ratchet ON' : 'OFF'} · ${sk.sharedFamilyBank ? 'Compartida' : 'Propia'}</b></div>
          <div class="rule-kv"><span>Modo Salida</span><b>${ex.mode || 'NONE'}</b></div>
          ${ex.mode && ex.mode !== 'NONE' ? `
            <div class="rule-kv"><span>TP / SL</span><b>${ex.useMinProfit !== false ? `${ex.minProfitPct ?? 0}%` : 'OFF'} / ${ex.useMaxLoss ? `-${ex.maxLossPct ?? 50}%` : 'OFF'}</b></div>
            ${Number(ex.hedgeBelowOdds || 0) > 0 || Number(ex.hedgeAboveOdds || 0) > 0 ? `<div class="rule-kv"><span>Cuota cierre</span><b>${ex.hedgeBelowOdds > 0 ? `&le;${ex.hedgeBelowOdds} ` : ''}${ex.hedgeAboveOdds > 0 ? `&ge;${ex.hedgeAboveOdds}` : ''}</b></div>` : ''}
            <div class="rule-kv"><span>Freebet / Ticks</span><b>min &le; ${ex.freebetMaxMinute ?? 75} · +${ex.worseByTicks ?? 0} ticks</b></div>
            <div class="rule-note"><b>Marcadores salida:</b> ${ex.useExitScoreFilter === false ? 'Cualquiera' : esc((ex.allowedScores || []).join(', ') || 'Todos')}</div>
          ` : ''}
        </div>
      </div>
    `;
  } else if (activeSub === 'bets') {
    bodyHtml = stratBets.length
      ? `<div class="table-wrap"><table><thead><tr><th>Estado</th><th>Partido</th><th>Entrada</th><th>Riesgo</th><th>Salida</th><th>FT</th><th>P/L</th></tr></thead><tbody>` +
        stratBets.slice(0, 50).map((t) => `<tr>
          <td>${t.status}</td>
          <td>${esc(t.eventName)}</td>
          <td>${t.side} ${esc(t.runnerLabel)} @${t.odds} (${t.entryScore})</td>
          <td>$${t.liabilityUsdt}</td>
          <td>${t.exitBet ? `${t.exitBet.mode} @${t.exitBet.execPrice}` : '-'}</td>
          <td>${t.finalScore || '-'}</td>
          <td class="${(t.netProfitUsdt || 0) >= 0 ? 'pos' : 'neg'}">${t.netProfitUsdt !== null ? `${t.netProfitUsdt >= 0 ? '+' : ''}$${t.netProfitUsdt}` : 'Abierta'}</td>
        </tr>`).join('') + `</tbody></table></div>`
      : `<p style="color:var(--muted);margin:4px 0">Esta estrategia aún no ha ejecutado operaciones simuladas.</p>`;
  } else {
    bodyHtml = stratReports.length
      ? `<div class="reports-list">${stratReports.slice(0, 40).map((r) => `
          <div class="report-item ${r.success ? 'ok' : ''}">
            <span>${fmtTime(r.ts)}</span>
            <b>${esc(r.eventName)}</b>
            <span>— ${esc(r.message)}</span>
          </div>`).join('')}</div>`
      : `<p style="color:var(--muted);margin:4px 0">Sin reportes recientes para esta estrategia todavía.</p>`;
  }

  return `
    <div class="strat-inspector">
      <div class="inspector-tabs">
        <button type="button" class="inspector-tab ${activeSub === 'rules' ? 'active' : ''}" data-insp-strat="${esc(s.id)}" data-insp-tab="rules">Reglas &amp; Construcción</button>
        <button type="button" class="inspector-tab ${activeSub === 'bets' ? 'active' : ''}" data-insp-strat="${esc(s.id)}" data-insp-tab="bets">Apuestas (${stratBets.length})</button>
        <button type="button" class="inspector-tab ${activeSub === 'reports' ? 'active' : ''}" data-insp-strat="${esc(s.id)}" data-insp-tab="reports">Reportes §14.8 (${stratReports.length})</button>
        ${s.family !== 'MANUAL' ? `<button type="button" class="btn small primary" style="margin-left:auto" data-strat-edit="${esc(s.id)}">✏ Modificar Parámetros</button>` : ''}
      </div>
      ${bodyHtml}
    </div>
  `;
}

function renderStrategies() {
  if (!state) return;
  const items = state.strategies.filter((s) => stratFamilyFilter === 'ALL' || s.family === stratFamilyFilter);
  document.getElementById('stratsCountInfo').textContent = `${items.length} estrategias`;

  const tbody = document.getElementById('strategiesTbody');
  const tfoot = document.getElementById('strategiesTfoot');

  let sumOpen = 0;
  let sumWins = 0;
  let sumSettled = 0;
  let sumNet = 0;

  tbody.innerHTML = items.map((s) => {
    const st = s.stats;
    sumOpen += st.openCount || 0;
    sumWins += st.wins || 0;
    sumSettled += st.settledCount || 0;
    sumNet += st.netUsdt || 0;

    const m = s.market || {};
    const sel = s.selection || {};
    const ex = s.exit || {};
    const isExpanded = expandedStrats.has(s.id);
    const famCls = s.family === 'AUTO' ? 'auto' : s.family === 'SEMI' ? 'semi' : 'manual';

    const quickRule = s.family === 'MANUAL'
      ? 'Apuestas manuales desde cuotas'
      : `${m.phase} · ${sel.side} ${sel.runner} (${sel.minOdds}–${sel.maxOdds})${sel.requireMySelection ? ' · ⭐MyS' : ''}${m.onlyIfStrategyHasBetsId ? ` · 🔗${stratNameById(m.onlyIfStrategyHasBetsId)}` : ''}${m.useLeagueFilter ? ' · Ligas' : ''}${ex.mode && ex.mode !== 'NONE' ? ` · ${ex.mode}` : ''}`;

    const statusBtn = s.family === 'MANUAL'
      ? `<span class="status-pill started">ACTIVA</span>`
      : `<button type="button" class="status-pill ${s.enabled ? 'started' : 'paused'}"
            data-strat-toggle-btn="${esc(s.id)}" data-next-enabled="${!s.enabled}">
            ${s.enabled ? '▶ STARTED' : '⏸ PAUSED'}
         </button>`;

    const mainRow = `
      <tr class="bfbm-row ${s.enabled ? '' : 'is-paused'}">
        <td>
          <button type="button" class="expand-btn ${isExpanded ? 'open' : ''}" data-expand-strat="${esc(s.id)}"
            title="Ver construcción, reglas y apuestas">${isExpanded ? '−' : '+'}</button>
        </td>
        <td>
          <span class="fam-tag ${famCls}">${esc(s.family)}</span>
          <b>${esc(s.name)}</b>
          <span class="comp-tag">${esc(s.description || '')}</span>
        </td>
        <td>${statusBtn}</td>
        <td style="white-space:normal;min-width:180px">${esc(quickRule)}</td>
        <td>${st.openCount}</td>
        <td>${st.wins} / ${st.settledCount}</td>
        <td>${st.strikeRate}%</td>
        <td>$${st.currentBankUsdt}</td>
        <td class="${st.netUsdt >= 0 ? 'pos' : 'neg'}"><b>${st.netUsdt >= 0 ? '+' : ''}$${st.netUsdt.toFixed(2)}</b></td>
        <td>
          <div class="btn-row" style="margin-top:0;flex-wrap:nowrap">
            ${s.family !== 'MANUAL' ? `<button type="button" class="btn small secondary" data-strat-edit="${esc(s.id)}" title="Abrir Constructor">✏</button>` : ''}
            ${s.family !== 'MANUAL' ? `<button type="button" class="btn small secondary" data-strat-dup="${esc(s.id)}" title="Duplicar estrategia">⧉</button>` : ''}
            <button type="button" class="btn small secondary" data-strat-reset="${esc(s.id)}" title="Reiniciar historial simulado">↺</button>
            ${s.family !== 'MANUAL' ? `<button type="button" class="btn small danger" data-strat-del="${esc(s.id)}" title="Eliminar estrategia">🗑</button>` : ''}
          </div>
        </td>
      </tr>
    `;

    if (!isExpanded) return mainRow;
    return mainRow + `<tr class="bfbm-detail-row"><td colspan="10">${renderStrategyInspector(s)}</td></tr>`;
  }).join('');

  const totalStrike = sumSettled > 0 ? ((sumWins / sumSettled) * 100).toFixed(1) : '0.0';
  tfoot.innerHTML = items.length ? `
    <tr>
      <td colspan="4">Total visible (${items.length} estrategias)</td>
      <td>${sumOpen}</td>
      <td>${sumWins} / ${sumSettled}</td>
      <td>${totalStrike}%</td>
      <td>-</td>
      <td class="${sumNet >= 0 ? 'pos' : 'neg'}">${sumNet >= 0 ? '+' : ''}$${sumNet.toFixed(2)}</td>
      <td></td>
    </tr>
  ` : '';
}

function renderTradesAndStats() {
  if (!state) return;
  const sm = state.summary;
  document.getElementById('summaryStrip').innerHTML = `
    <div class="kpi-box"><span>Operaciones</span><strong>${sm.settledTrades} cerradas / ${sm.openTrades} abiertas</strong></div>
    <div class="kpi-box"><span>Acierto</span><strong>${sm.wins}W - ${sm.losses}L (${sm.strikeRate}%)</strong></div>
    <div class="kpi-box"><span>Riesgo Total</span><strong>$${sm.totalRiskedUsdt.toFixed(2)} USDT</strong></div>
    <div class="kpi-box"><span>Beneficio Neto (0%)</span><strong class="${sm.totalNetUsdt >= 0 ? 'pos' : 'neg'}">${sm.totalNetUsdt >= 0 ? '+' : ''}$${sm.totalNetUsdt.toFixed(2)} (${sm.roiPct}%)</strong></div>
  `;

  const openTrades = state.trades.filter((t) => t.status === 'OPEN');
  const openEl = document.getElementById('openTradesList');
  if (!openTrades.length) {
    openEl.innerHTML = `<div class="card">No hay posiciones abiertas en simulación ahora mismo.</div>`;
  } else {
    openEl.innerHTML = openTrades.map((t) => {
      const hp = t.hedgePreview;
      const fp = t.freebetPreview;
      const exitInfo = t.exitBet
        ? `<div class="pill" style="color:var(--green)">Salida ${t.exitBet.mode} @${t.exitBet.execPrice} ($${t.exitBet.stakeUsdt}) · Si gana: $${t.exitBet.payoffIfRunnerWins} / Si no: $${t.exitBet.payoffIfRunnerLoses}</div>`
        : `<div class="btn-row">
            <button class="btn small secondary" ${hp ? '' : 'disabled'} data-trade-exit="${t.id}" data-mode="HEDGE">
              Hedge ahora ${hp ? `(${hp.hedgeEqualPL >= 0 ? '+' : ''}$${hp.hedgeEqualPL})` : ''}
            </button>
            <button class="btn small secondary" ${fp ? '' : 'disabled'} data-trade-exit="${t.id}" data-mode="FREEBET_3D">
              Freebet 3D ${fp ? `(+$${fp.payoffIfRunnerWins} / $0)` : ''}
            </button>
            <button class="btn small primary" data-trade-settle="${t.id}">Liquidar FT</button>
          </div>`;
      return `
        <div class="card">
          <div class="match-head">
            <span><b>[${esc(t.family)}] ${esc(t.strategyName)}</b> · ${esc(t.competitionName)}</span>
            <span>${t.liveScore ? `${t.liveScore} (${t.liveMinute}')` : t.entryScore}</span>
          </div>
          <div class="match-title-row">
            <span>${esc(t.eventName)} — ${t.side} ${esc(t.runnerLabel)} @${t.odds}</span>
            <span>Riesgo $${t.liabilityUsdt}</span>
          </div>
          <div class="match-meta">
            <span>Entrada: ${t.entryPhase} ${t.entryScore} (${t.entryMinute}')</span>
            <span>Liquidez libro: $${t.availableLiquidityUsdt}</span>
          </div>
          ${exitInfo}
        </div>
      `;
    }).join('');
  }

  const renderAggTable = (rows, label) => {
    if (!rows || !rows.length) return '<p style="color:var(--muted)">Sin operaciones liquidadas aún.</p>';
    return `<table><thead><tr><th>${label}</th><th>Ops</th><th>W/L</th><th>Riesgo</th><th>Neto</th><th>ROI</th></tr></thead><tbody>` +
      rows.map((r) => {
        const roi = r.riskedUsdt > 0 ? ((r.netUsdt / r.riskedUsdt) * 100).toFixed(1) : '0.0';
        return `<tr><td>${esc(r.key)}</td><td>${r.ops}</td><td>${r.wins}/${r.losses}</td><td>$${r.riskedUsdt}</td><td class="${r.netUsdt >= 0 ? 'pos' : 'neg'}">${r.netUsdt >= 0 ? '+' : ''}$${r.netUsdt}</td><td>${roi}%</td></tr>`;
      }).join('') + `</tbody></table>`;
  };

  document.getElementById('compTableWrap').innerHTML = renderAggTable(sm.byCompetition, 'Competición');
  document.getElementById('stratTableWrap').innerHTML = renderAggTable(sm.byStrategy, 'Estrategia');

  const settled = state.trades.filter((t) => t.status === 'SETTLED').slice(0, 50);
  document.getElementById('settledTableWrap').innerHTML = settled.length
    ? `<table><thead><tr><th>Estrategia</th><th>Partido</th><th>Selección</th><th>Cuota</th><th>Riesgo</th><th>Salida</th><th>FT</th><th>P/L</th></tr></thead><tbody>` +
      settled.map((t) => `<tr>
        <td>${esc(t.strategyName)}</td><td>${esc(t.eventName)}</td><td>${t.side} ${esc(t.runnerLabel)}</td>
        <td>${t.odds}</td><td>$${t.liabilityUsdt}</td><td>${t.exitBet ? t.exitBet.mode : '-'}</td>
        <td>${t.finalScore || '-'}</td><td class="${t.netProfitUsdt >= 0 ? 'pos' : 'neg'}">${t.netProfitUsdt >= 0 ? '+' : ''}$${t.netProfitUsdt}</td>
      </tr>`).join('') + `</tbody></table>`
    : '<p style="color:var(--muted)">Sin historial liquidado aún.</p>';
}

function populateSettingsOnce() {
  if (!state || document.getElementById('magicForm').dataset.loaded === '1') return;
  const s = state.settings;
  const mf = document.getElementById('magicForm');
  mf.dataset.loaded = '1';
  mf.feedMode.value = s.feedMode;
  mf.magicApiUrl.value = s.magicApiUrl;
  mf.magicWsUrl.value = s.magicWsUrl;
  mf.monitorBeforeMin.value = s.monitorBeforeMin;
  mf.maxRegisteredEvents.value = s.maxRegisteredEvents;
  document.getElementById('apiKeyHint').textContent = s.hasMagicApiKey ? `(guardada ${s.magicApiKeyMasked})` : '(sin key)';

  const tf = document.getElementById('telegramForm');
  tf.telegramAllowedUserId.value = s.telegramAllowedUserId || '';
  tf.telegramChatId.value = s.telegramChatId || '';
  tf.miniAppPublicUrl.value = s.miniAppPublicUrl || '';
  tf.autoCloudflareTunnel.checked = s.autoCloudflareTunnel !== false;
  tf.telegramNotifyBets.checked = Boolean(s.telegramNotifyBets);
  document.getElementById('tgTokenHint').textContent = s.hasTelegramToken ? '(guardado)' : '(sin token)';
  renderTunnelHint();
}

function renderTunnelHint() {
  if (!state) return;
  const el = document.getElementById('tunnelHint');
  if (!el) return;
  const s = state.settings || {};
  const t = state.tunnelStatus || {};
  if (s.miniAppPublicUrl) {
    el.textContent = `(fija: ${s.miniAppPublicUrl})`;
  } else if (t.url) {
    el.textContent = `(túnel activo: ${t.url})`;
  } else if (t.lastError) {
    el.textContent = `(error túnel: ${t.lastError})`;
  } else if (t.enabled) {
    el.textContent = '(iniciando quick tunnel...)';
  } else {
    el.textContent = '';
  }
}

function renderReports() {
  if (!state) return;
  const el = document.getElementById('reportsList');
  el.innerHTML = (state.reports || []).map((r) => `
    <div class="report-item ${r.success ? 'ok' : ''}">
      <span>${fmtTime(r.ts)}</span>
      <b>${esc(r.strategyName)}</b>
      <span>${esc(r.eventName)}</span>
      <span>— ${esc(r.message)}</span>
    </div>
  `).join('') || '<p style="color:var(--muted)">Sin reportes todavía.</p>';
}

function renderAll() {
  renderTopbar();
  if (activeTab === 'markets') renderMarkets();
  if (activeTab === 'strategies') renderStrategies();
  if (activeTab === 'trades') renderTradesAndStats();
  if (activeTab === 'reports') renderReports();
  if (activeTab === 'settings') {
    populateSettingsOnce();
    renderTunnelHint();
  }
}

// Menú Hamburguesa
function openDrawer() {
  document.getElementById('navDrawer').classList.add('open');
  document.getElementById('navDrawer').setAttribute('aria-hidden', 'false');
  document.getElementById('drawerBackdrop').classList.remove('hidden');
}
function closeDrawer() {
  document.getElementById('navDrawer').classList.remove('open');
  document.getElementById('navDrawer').setAttribute('aria-hidden', 'true');
  document.getElementById('drawerBackdrop').classList.add('hidden');
}

document.getElementById('btnOpenDrawer').addEventListener('click', openDrawer);
document.getElementById('btnCloseDrawer').addEventListener('click', closeDrawer);
document.getElementById('drawerBackdrop').addEventListener('click', closeDrawer);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeDrawer();
});
document.getElementById('navDrawer').addEventListener('click', (e) => {
  const navBtn = e.target.closest('button[data-nav-tab]');
  if (navBtn) {
    setActiveView(navBtn.dataset.navTab);
    closeDrawer();
  }
});

// Checklist visual de Competiciones (sincronizada con /ligas)
let compModalCatalog = [];
let compModalSelected = new Set();

function renderCompChecklistModal() {
  const q = document.getElementById('compSearchInput').value.trim().toLowerCase();
  const wrap = document.getElementById('compChecklistWrap');
  const sorted = [...compModalCatalog].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.name.localeCompare(b.name);
  });
  const items = q
    ? sorted.filter((c) => c.name.toLowerCase().includes(q) || String(c.country || '').toLowerCase().includes(q))
    : sorted;
  wrap.innerHTML = items.map((c) => {
    const checked = compModalSelected.has(c.name) ? 'checked' : '';
    return `
      <label class="comp-check-item">
        <span class="comp-check-left">
          <input type="checkbox" data-comp-name="${esc(c.name)}" ${checked} />
          <span>${c.country ? `[${esc(c.country)}] ` : ''}${esc(c.name)}${c.isPreset ? ' ⭐' : ''}</span>
        </span>
        <span class="comp-check-count">${c.count}</span>
      </label>
    `;
  }).join('') || '<p style="color:var(--muted);padding:8px">Sin resultados.</p>';
  document.getElementById('compSelCount').textContent = `${compModalSelected.size} elegidas`;
}

document.getElementById('btnOpenCompModal').addEventListener('click', async () => {
  closeDrawer();
  try {
    const data = await api('/api/competitions');
    compModalCatalog = data.catalog || [];
    compModalSelected = new Set(data.active?.selected || []);
    const catalogNames = new Set(compModalCatalog.map((c) => c.name));
    for (const s of compModalSelected) {
      if (!catalogNames.has(s)) compModalCatalog.push({ name: s, country: '', count: 0, isPreset: false });
    }
    document.getElementById('compFilterEnabled').checked = Boolean(data.active?.enabled);
    document.getElementById('compSearchInput').value = '';
    renderCompChecklistModal();
    document.getElementById('compModal').classList.remove('hidden');
  } catch (err) {
    alert(err.message);
  }
});
document.getElementById('btnCloseCompModal').onclick = () => document.getElementById('compModal').classList.add('hidden');
document.getElementById('compSearchInput').addEventListener('input', renderCompChecklistModal);
document.getElementById('compChecklistWrap').addEventListener('change', (e) => {
  const cb = e.target.closest('input[data-comp-name]');
  if (!cb) return;
  if (cb.checked) {
    compModalSelected.add(cb.dataset.compName);
    document.getElementById('compFilterEnabled').checked = true;
  } else {
    compModalSelected.delete(cb.dataset.compName);
  }
  document.getElementById('compSelCount').textContent = `${compModalSelected.size} elegidas`;
});
document.getElementById('btnCompPresetTop').addEventListener('click', () => {
  compModalSelected = new Set(compModalCatalog.filter((c) => c.isPreset).map((c) => c.name));
  document.getElementById('compFilterEnabled').checked = compModalSelected.size > 0;
  renderCompChecklistModal();
});
document.getElementById('btnCompClear').addEventListener('click', () => {
  compModalSelected.clear();
  document.getElementById('compFilterEnabled').checked = false;
  renderCompChecklistModal();
});
document.getElementById('btnSaveCompetitions').addEventListener('click', async () => {
  try {
    const enabled = document.getElementById('compFilterEnabled').checked && compModalSelected.size > 0;
    await api('/api/competitions', {
      method: 'POST',
      body: JSON.stringify({ enabled, selected: [...compModalSelected] }),
    });
    document.getElementById('compModal').classList.add('hidden');
    state = await api('/api/state');
    lastCompSig = '';
    renderAll();
  } catch (err) {
    alert(err.message);
  }
});

// Controles de filtro en Mercados (dentro del menú hamburguesa + buscador superior)
document.getElementById('marketStatusSelect').addEventListener('change', (e) => {
  marketStatusFilter = e.target.value;
  showAllMarketRows = false;
  savePrefs({ marketStatusFilter });
  renderMarkets();
  closeDrawer();
});
document.getElementById('marketDateSelect').addEventListener('change', (e) => {
  marketDateFilter = e.target.value;
  showAllMarketRows = false;
  savePrefs({ marketDateFilter });
  renderMarkets();
  closeDrawer();
});
document.getElementById('competitionSelect').addEventListener('change', (e) => {
  competitionFilter = e.target.value;
  showAllMarketRows = false;
  savePrefs({ competitionFilter });
  renderMarkets();
  closeDrawer();
});
document.getElementById('marketSortSelect').addEventListener('change', (e) => {
  marketSort = e.target.value;
  savePrefs({ marketSort });
  renderMarkets();
  closeDrawer();
});
document.getElementById('searchInput').addEventListener('input', (e) => {
  searchTerm = e.target.value;
  showAllMarketRows = false;
  renderMarkets();
});
document.getElementById('btnToggleExpandAllMarkets').addEventListener('click', () => {
  expandAllMarkets = !expandAllMarkets;
  if (!expandAllMarkets) expandedMarkets.clear();
  savePrefs({ expandAllMarkets });
  syncToolbarControls();
  renderMarkets();
});

// Interacciones dentro de la lista BFBM de Mercados
document.getElementById('marketsTbody').addEventListener('change', async (e) => {
  const cb = e.target.closest('input[data-mys]');
  if (!cb) return;
  try {
    state.mySelections = await api('/api/my-selections', {
      method: 'POST',
      body: JSON.stringify({ eventId: cb.dataset.mys, runner: cb.dataset.runner, selected: cb.checked }),
    });
    renderTopbar();
    renderMarkets();
  } catch (err) {
    alert(err.message);
  }
});

document.getElementById('marketsTbody').addEventListener('click', async (e) => {
  const modeBtn = e.target.closest('button[data-mys-mode]');
  if (modeBtn) {
    const order = ['ANY', 'LAY', 'BACK'];
    const cur = modeBtn.dataset.curMode || 'ANY';
    const next = order[(order.indexOf(cur) + 1) % order.length];
    try {
      state.mySelections = await api('/api/my-selections', {
        method: 'POST',
        body: JSON.stringify({
          eventId: modeBtn.dataset.mysMode,
          runner: modeBtn.dataset.runner,
          selected: true,
          mode: next,
        }),
      });
      renderMarkets();
    } catch (err) {
      alert(err.message);
    }
    return;
  }

  const betBtn = e.target.closest('button[data-bet-ev]');
  if (betBtn) {
    const ev = state.events.find((x) => x.event_id === betBtn.dataset.betEv);
    if (!ev) return;
    const r = betBtn.dataset.runner;
    const side = betBtn.dataset.side;
    const q = ev.quotes[r];
    const f = document.getElementById('manualBetForm');
    f.eventId.value = ev.event_id;
    f.runner.value = r;
    f.side.value = side;
    document.getElementById('betModalTitle').textContent = `${side} ${q.label}`;
    document.getElementById('betModalInfo').innerHTML = `
      <div><b>${esc(ev.event_name)}</b> (${ev.liveScore[0]}-${ev.liveScore[1]})</div>
      <div>Cuota: <b>${side === 'LAY' ? q.lay : q.back}</b> · Liquidez libro: <b>$${side === 'LAY' ? q.againstMaxUsdt : q.backMaxUsdt} USDT</b></div>
    `;
    document.getElementById('betModal').classList.remove('hidden');
    return;
  }

  const showAllBtn = e.target.closest('button[data-show-all-markets]');
  if (showAllBtn) {
    showAllMarketRows = true;
    renderMarkets();
    return;
  }

  const expEl = e.target.closest('[data-expand-ev]');
  if (expEl) {
    const evId = expEl.dataset.expandEv;
    if (expandAllMarkets) {
      expandAllMarkets = false;
      savePrefs({ expandAllMarkets });
      syncToolbarControls();
    }
    if (expandedMarkets.has(evId)) expandedMarkets.delete(evId);
    else expandedMarkets.add(evId);
    renderMarkets();
  }
});

document.getElementById('btnCloseBetModal').onclick = () => document.getElementById('betModal').classList.add('hidden');
document.getElementById('manualBetForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    await api('/api/manual-bet', {
      method: 'POST',
      body: JSON.stringify({
        eventId: f.eventId.value,
        runner: f.runner.value,
        side: f.side.value,
        amountUsdt: Number(f.amountUsdt.value || 1),
        useLiability: true,
      }),
    });
    document.getElementById('betModal').classList.add('hidden');
  } catch (err) {
    alert(err.message);
  }
});

// Constructor de Estrategias BFBM (Tabs, Plantillas, Matriz Marcadores y CRUD)
const MATRIX_SCORES = [];
for (let h = 0; h <= 3; h++) {
  for (let a = 0; a <= 3; a++) MATRIX_SCORES.push(`${h}-${a}`);
}

const SCORE_PRESETS = {
  clear: [],
  lead1: ['1-0', '0-1'],
  lead2: ['2-0', '0-2'],
  draws: ['0-0', '1-1', '2-2', '3-3'],
  homeWin: ['1-0', '2-0', '2-1', '3-0', '3-1', '3-2'],
  awayWin: ['0-1', '0-2', '1-2', '0-3', '1-3', '2-3'],
  homeNotWin: ['0-0', '1-1', '2-2', '3-3', '0-1', '0-2', '0-3', '1-2', '1-3', '2-3'],
  awayNotWin: ['0-0', '1-1', '2-2', '3-3', '1-0', '2-0', '3-0', '2-1', '3-1', '3-2'],
};

const BUILDER_TEMPLATES = {
  blank: {
    name: 'MI SEMI CUSTOM',
    family: 'SEMI',
    description: 'Estrategia semiautomática personalizada con casilla My S.',
    safety: { maxBetsPerRunner: 1, maxBetsPerMarket: 2, maxBetLiabilityUsdt: 50, maxOpenExposureUsdt: 50, favoriteBy: 'CHANCE', usePreMatchFavorite: false },
    market: { phase: 'LIVE', preStartBeforeSec: 300, preStopBeforeSec: 5, liveAfterStartSec: 15, maxInPlayDurationMin: 0, useMinuteFilter: true, minuteMin: 1, minuteMax: 85, statusChangeDelaySec: 15, allowedScores: [], maxOpponentRedCards: 0, maxOwnRedCards: 1, maxHomeGoals: null, maxAwayGoals: null, checkPreMatchPrice: false, preMatchTarget: 'BET_RUNNER', preMatchPriceSide: 'BACK', preMatchMinOdds: 1.3, preMatchMaxOdds: 1.7, useOverroundFilter: false, minBackOverround: 100, maxBackOverround: 120, minLayOverround: 80, maxLayOverround: 100, useLeagueFilter: false, allowCompKeywords: [], excludeCompKeywords: [], minLiquidityUsdt: 10, minMarketLiquidityUsdt: 0, onlyIfStrategyHasBetsId: '', blockIfStrategyHasBetsId: '' },
    selection: { requireMySelection: true, runner: 'ANY_MY_S', side: 'MY_S_SIDE', triggerMode: 'NORMAL', minOdds: 1.15, maxOdds: 4.0, useBackLayRatio: true, maxBackLayRatioPct: 15, checkOpponentOdds: false, opponentPriceSide: 'LAY', opponentMinOdds: 3.55, opponentMaxOdds: 1000, confirmCs00Dead: false },
    price: { worseByTicks: 0, improveByTicks: 0 },
    staking: { mode: 'FIXED', fixedAmountUsdt: 1, initialBankUsdt: 100, percentOfBank: 1, useLiabilityForLay: true, layStakeType: 'LIABILITY', backStakeType: 'STAKE', useRatchet: false, sharedFamilyBank: false },
    exit: { mode: 'NONE', useMinProfit: true, minProfitPct: 30, useMaxLoss: false, maxLossPct: 50, hedgeBelowOdds: 0, hedgeAboveOdds: 0, freebetMaxMinute: 75, useExitMinuteFilter: true, minuteMin: 1, minuteMax: 120, worseByTicks: 2, useExitScoreFilter: true, allowedScores: [] },
  },
  semi_lay_fav: {
    name: 'SEMI LH LIVE 1-0',
    family: 'SEMI',
    description: 'Lay al Local (1) marcado en My S. cuando va ganando 1-0 (duplica con ⧉ para Visitante 0-1).',
    market: { phase: 'LIVE', minuteMin: 1, minuteMax: 80, statusChangeDelaySec: 15, allowedScores: ['1-0'], maxOpponentRedCards: 0, minLiquidityUsdt: 10, useLeagueFilter: false },
    selection: { requireMySelection: true, runner: 'h', side: 'LAY', triggerMode: 'NORMAL', minOdds: 1.14, maxOdds: 1.50, useBackLayRatio: true, maxBackLayRatioPct: 15 },
    exit: { mode: 'NONE' },
  },
  semi_back_high: {
    name: 'SEMI BH UNDERDOG 0-1',
    family: 'SEMI',
    description: 'Back cuota alta al Local (1) en My S. si cae 0-1, con Hedge bajo 3.50 (duplica para BA 1-0).',
    market: { phase: 'LIVE', minuteMin: 1, minuteMax: 82, statusChangeDelaySec: 15, allowedScores: ['0-1'], maxOwnRedCards: 0, maxOpponentRedCards: 1, minLiquidityUsdt: 5, useLeagueFilter: false },
    selection: { requireMySelection: true, runner: 'h', side: 'BACK', triggerMode: 'NORMAL', minOdds: 8.0, maxOdds: 100, useBackLayRatio: true, maxBackLayRatioPct: 15 },
    staking: { mode: 'FIXED', fixedAmountUsdt: 1, backStakeType: 'STAKE' },
    exit: { mode: 'HEDGE', useMinProfit: false, hedgeBelowOdds: 3.5, useExitMinuteFilter: true, minuteMin: 1, minuteMax: 120, useExitScoreFilter: false, allowedScores: [] },
  },
  cg_opp_filter: {
    name: 'SEMI CG BH (RIVAL >= 3.55)',
    family: 'SEMI',
    description: 'Estilo CG/PRO: Back al Local (1) en My S. mientras no gane y cuota Lay del rival >= 3.55.',
    market: { phase: 'LIVE', minuteMin: 1, minuteMax: 88, statusChangeDelaySec: 15, allowedScores: [], maxOpponentRedCards: 0, minLiquidityUsdt: 8, useLeagueFilter: false },
    selection: { requireMySelection: true, runner: 'h', side: 'BACK', triggerMode: 'NOT_WINNING', minOdds: 2.5, maxOdds: 1000, useBackLayRatio: true, maxBackLayRatioPct: 18, checkOpponentOdds: true, opponentPriceSide: 'LAY', opponentMinOdds: 3.55, opponentMaxOdds: 1000 },
    exit: { mode: 'HEDGE', useMinProfit: true, minProfitPct: 40, useExitScoreFilter: false, allowedScores: [] },
  },
  fb_3d: {
    name: 'SEMI 3D LH FREEBET',
    family: 'SEMI',
    description: 'Lay Local (1) en 1-0 y Freebet 3D al Local si empatan antes del min 75 (duplica para LA 0-1).',
    market: { phase: 'LIVE', minuteMin: 1, minuteMax: 80, statusChangeDelaySec: 15, allowedScores: ['1-0'], maxOpponentRedCards: 0, minLiquidityUsdt: 10, useLeagueFilter: false },
    selection: { requireMySelection: true, runner: 'h', side: 'LAY', triggerMode: 'NORMAL', minOdds: 1.15, maxOdds: 1.50, useBackLayRatio: true, maxBackLayRatioPct: 18 },
    exit: { mode: 'FREEBET_3D', useMinProfit: true, minProfitPct: 30, freebetMaxMinute: 75, useExitMinuteFilter: true, minuteMin: 1, minuteMax: 120, worseByTicks: 2, useExitScoreFilter: true, allowedScores: SCORE_PRESETS.homeNotWin },
  },
};

let isCreatingStrategy = false;

function renderScoreMatrix(containerId, inputEl) {
  const box = document.getElementById(containerId);
  if (!box || !inputEl) return;
  const active = new Set(inputEl.value.split(',').map((x) => x.trim()).filter(Boolean));
  box.innerHTML = MATRIX_SCORES.map((sc) =>
    `<button type="button" class="score-btn ${active.has(sc) ? 'active' : ''}" data-score="${sc}">${sc}</button>`
  ).join('');
}

function setBuilderTab(tabKey) {
  document.querySelectorAll('#builderTabs .builder-tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.btab === tabKey);
  });
  document.querySelectorAll('#stratEditForm .builder-pane').forEach((p) => {
    p.classList.toggle('active', p.dataset.bpane === tabKey);
  });
}

function populateStrategyDependencySelects(currentId) {
  const onlyIf = document.getElementById('onlyIfStratSelect');
  const blockIf = document.getElementById('blockIfStratSelect');
  const list = (state?.strategies || []).filter((x) => x.family !== 'MANUAL' && x.id !== currentId);
  const opts = `<option value="">Ninguna</option>` + list.map((x) =>
    `<option value="${esc(x.id)}">[${esc(x.family)}] ${esc(x.name)}</option>`
  ).join('');
  if (onlyIf) onlyIf.innerHTML = opts;
  if (blockIf) blockIf.innerHTML = opts;
}

function fillStrategyModal(s, { isNew = false } = {}) {
  isCreatingStrategy = isNew;
  const f = document.getElementById('stratEditForm');
  const sf = s.safety || {};
  const m = s.market || {};
  const sel = s.selection || {};
  const pr = s.price || {};
  const sk = s.staking || {};
  const ex = s.exit || {};

  populateStrategyDependencySelects(isNew ? '' : s.id);
  document.getElementById('templateBar').classList.toggle('hidden', !isNew);
  document.getElementById('btnRestoreStratDefaults').classList.toggle('hidden', isNew);
  document.getElementById('btnSaveStrategy').textContent = isNew ? 'Crear Estrategia' : 'Guardar Cambios';

  f.id.value = isNew ? '' : s.id;
  f.name.value = s.name || '';
  f.family.value = s.family === 'AUTO' ? 'AUTO' : 'SEMI';
  f.description.value = s.description || '';
  f.maxBetsPerRunner.value = sf.maxBetsPerRunner ?? 1;
  f.maxBetsPerMarket.value = sf.maxBetsPerMarket ?? 2;
  f.maxBetLiabilityUsdt.value = sf.maxBetLiabilityUsdt ?? 50;
  f.maxOpenExposureUsdt.value = sf.maxOpenExposureUsdt ?? 50;
  f.favoriteBy.value = sf.favoriteBy || 'CHANCE';
  f.usePreMatchFavorite.checked = Boolean(sf.usePreMatchFavorite);

  f.phase.value = m.phase || 'LIVE';
  f.preStartBeforeSec.value = m.preStartBeforeSec ?? 300;
  f.preStopBeforeSec.value = m.preStopBeforeSec ?? 5;
  f.liveAfterStartSec.value = m.liveAfterStartSec ?? 15;
  f.maxInPlayDurationMin.value = m.maxInPlayDurationMin ?? 0;
  f.useMinuteFilter.checked = m.useMinuteFilter !== false;
  f.minuteMin.value = m.minuteMin ?? 1;
  f.minuteMax.value = m.minuteMax ?? 80;
  f.statusChangeDelaySec.value = m.statusChangeDelaySec ?? 15;
  f.minLiquidityUsdt.value = m.minLiquidityUsdt ?? 15;
  f.minMarketLiquidityUsdt.value = m.minMarketLiquidityUsdt ?? 0;
  f.maxOpponentRedCards.value = m.maxOpponentRedCards ?? 0;
  f.maxOwnRedCards.value = m.maxOwnRedCards ?? 1;
  f.maxHomeGoals.value = m.maxHomeGoals !== null && m.maxHomeGoals !== undefined ? m.maxHomeGoals : '';
  f.maxAwayGoals.value = m.maxAwayGoals !== null && m.maxAwayGoals !== undefined ? m.maxAwayGoals : '';
  f.allowedScores.value = (m.allowedScores || []).join(', ');
  f.checkPreMatchPrice.checked = Boolean(m.checkPreMatchPrice);
  f.preMatchTarget.value = m.preMatchTarget || 'BET_RUNNER';
  f.preMatchPriceSide.value = m.preMatchPriceSide || 'BACK';
  f.preMatchMinOdds.value = m.preMatchMinOdds ?? 1.30;
  f.preMatchMaxOdds.value = m.preMatchMaxOdds ?? 1.70;
  f.useOverroundFilter.checked = Boolean(m.useOverroundFilter);
  f.useOuConfirm.checked = m.useOuConfirm !== false;
  f.ouUnknownPolicy.value = m.ouUnknownPolicy === 'BLOCK' ? 'BLOCK' : 'ALLOW';
  f.minBackOverround.value = m.minBackOverround ?? 100;
  f.maxBackOverround.value = m.maxBackOverround ?? 120;
  f.minLayOverround.value = m.minLayOverround ?? 80;
  f.maxLayOverround.value = m.maxLayOverround ?? 100;
  f.onlyIfStrategyHasBetsId.value = m.onlyIfStrategyHasBetsId || '';
  f.blockIfStrategyHasBetsId.value = m.blockIfStrategyHasBetsId || '';
  f.useLeagueFilter.checked = Boolean(m.useLeagueFilter);
  f.allowCompKeywords.value = (m.allowCompKeywords || []).join(', ');
  f.excludeCompKeywords.value = (m.excludeCompKeywords || []).join(', ');

  f.side.value = sel.side || 'LAY';
  f.runner.value = sel.runner || 'ANY_MY_S';
  f.triggerMode.value = sel.triggerMode || 'NORMAL';
  f.minOdds.value = sel.minOdds ?? 1.15;
  f.maxOdds.value = sel.maxOdds ?? 1.46;
  f.useBackLayRatio.checked = sel.useBackLayRatio !== false;
  f.maxBackLayRatioPct.value = sel.maxBackLayRatioPct ?? 18;
  f.requireMySelection.checked = Boolean(sel.requireMySelection);
  f.confirmCs00Dead.checked = Boolean(sel.confirmCs00Dead);
  f.checkOpponentOdds.checked = Boolean(sel.checkOpponentOdds);
  f.opponentPriceSide.value = sel.opponentPriceSide || 'LAY';
  f.opponentMinOdds.value = sel.opponentMinOdds ?? 3.55;
  f.opponentMaxOdds.value = sel.opponentMaxOdds ?? 1000;

  f.priceWorseByTicks.value = pr.worseByTicks ?? 0;
  f.priceImproveByTicks.value = pr.improveByTicks ?? 0;
  f.stakingMode.value = sk.mode || 'FIXED';
  f.fixedAmountUsdt.value = sk.fixedAmountUsdt ?? 1;
  f.initialBankUsdt.value = sk.initialBankUsdt ?? 100;
  f.percentOfBank.value = sk.percentOfBank ?? 1;
  f.layStakeType.value = sk.layStakeType || (sk.useLiabilityForLay !== false ? 'LIABILITY' : 'STAKE');
  f.backStakeType.value = sk.backStakeType || 'STAKE';
  f.useRatchet.checked = Boolean(sk.useRatchet);
  f.sharedFamilyBank.checked = Boolean(sk.sharedFamilyBank);

  f.exitMode.value = ex.mode || 'NONE';
  f.exitUseMinProfit.checked = ex.useMinProfit !== false;
  f.exitMinProfitPct.value = ex.minProfitPct ?? 30;
  f.exitUseMaxLoss.checked = Boolean(ex.useMaxLoss);
  f.exitMaxLossPct.value = ex.maxLossPct ?? 50;
  f.hedgeBelowOdds.value = ex.hedgeBelowOdds ?? 0;
  f.hedgeAboveOdds.value = ex.hedgeAboveOdds ?? 0;
  f.freebetMaxMinute.value = ex.freebetMaxMinute ?? 75;
  f.exitUseMinuteFilter.checked = ex.useExitMinuteFilter !== false;
  f.exitMinuteMin.value = ex.minuteMin ?? 1;
  f.exitMinuteMax.value = ex.minuteMax ?? 120;
  f.exitWorseByTicks.value = ex.worseByTicks ?? 2;
  f.exitUseScoreFilter.checked = ex.useExitScoreFilter !== false;
  f.exitUseOuConfirm.checked = ex.useOuConfirm !== false;
  f.exitAllowedScores.value = (ex.allowedScores || []).join(', ');

  renderScoreMatrix('entryScoreMatrix', f.allowedScores);
  renderScoreMatrix('exitScoreMatrix', f.exitAllowedScores);
  setBuilderTab('general');

  document.getElementById('modalTitle').textContent = isNew ? 'Nueva Estrategia (Constructor BFBM)' : `Constructor: ${s.name}`;
  document.getElementById('stratModal').classList.remove('hidden');
}

document.getElementById('builderTabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-btab]');
  if (b) setBuilderTab(b.dataset.btab);
});

document.getElementById('btnNewStrategy').addEventListener('click', () => {
  document.getElementById('stratTemplateSelect').value = 'blank';
  fillStrategyModal(BUILDER_TEMPLATES.blank, { isNew: true });
});

document.getElementById('btnApplyTemplate').addEventListener('click', () => {
  const key = document.getElementById('stratTemplateSelect').value || 'blank';
  const base = BUILDER_TEMPLATES.blank;
  const tpl = BUILDER_TEMPLATES[key] || base;
  const merged = {
    ...base,
    ...tpl,
    safety: { ...base.safety, ...(tpl.safety || {}) },
    market: { ...base.market, ...(tpl.market || {}) },
    selection: { ...base.selection, ...(tpl.selection || {}) },
    price: { ...base.price, ...(tpl.price || {}) },
    staking: { ...base.staking, ...(tpl.staking || {}) },
    exit: { ...base.exit, ...(tpl.exit || {}) },
  };
  fillStrategyModal(merged, { isNew: true });
});

function wireScoreMatrix(containerId, inputName) {
  const box = document.getElementById(containerId);
  const f = document.getElementById('stratEditForm');
  const inp = f[inputName];
  box.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-score]');
    if (!btn) return;
    const sc = btn.dataset.score;
    const cur = new Set(inp.value.split(',').map((x) => x.trim()).filter(Boolean));
    if (cur.has(sc)) cur.delete(sc);
    else cur.add(sc);
    inp.value = [...cur].join(', ');
    renderScoreMatrix(containerId, inp);
  });
  inp.addEventListener('input', () => renderScoreMatrix(containerId, inp));
}
wireScoreMatrix('entryScoreMatrix', 'allowedScores');
wireScoreMatrix('exitScoreMatrix', 'exitAllowedScores');

document.getElementById('stratEditForm').addEventListener('click', (e) => {
  const presetBtn = e.target.closest('button[data-preset]');
  if (!presetBtn) return;
  const target = presetBtn.closest('[data-score-target]')?.dataset.scoreTarget;
  const scores = SCORE_PRESETS[presetBtn.dataset.preset] || [];
  const f = document.getElementById('stratEditForm');
  if (target === 'exit') {
    f.exitAllowedScores.value = scores.join(', ');
    renderScoreMatrix('exitScoreMatrix', f.exitAllowedScores);
  } else {
    f.allowedScores.value = scores.join(', ');
    renderScoreMatrix('entryScoreMatrix', f.allowedScores);
  }
});

document.getElementById('btnRestoreExamples').addEventListener('click', async () => {
  try {
    const out = await api('/api/strategies/restore-examples', { method: 'POST', body: '{}' });
    alert(out.added > 0 ? `Se restauraron ${out.added} estrategia(s) de ejemplo.` : 'Todas las estrategias de ejemplo ya están presentes.');
  } catch (err) {
    alert(err.message);
  }
});

document.getElementById('btnExportStratsJson').addEventListener('click', () => {
  const list = (state?.strategies || []).filter((s) => s.family !== 'MANUAL').map(({ stats, ...rest }) => rest);
  const blob = new Blob([JSON.stringify(list, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'estrategias_magic_bfbm.json';
  a.click();
  URL.revokeObjectURL(a.href);
});

document.getElementById('btnImportStratsJson').addEventListener('click', () => {
  document.getElementById('importStratsFile').click();
});
document.getElementById('importStratsFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const items = Array.isArray(parsed) ? parsed : [parsed];
    const out = await api('/api/strategies/import', {
      method: 'POST',
      body: JSON.stringify({ strategies: items }),
    });
    alert(`Se importaron ${out.imported} estrategia(s) (en pausa por seguridad).`);
  } catch (err) {
    alert('Error importando JSON: ' + err.message);
  }
});

document.getElementById('stratFamilySelect').addEventListener('change', (e) => {
  stratFamilyFilter = e.target.value;
  savePrefs({ stratFamilyFilter });
  renderStrategies();
});

async function runBulkToggle(enabled) {
  try {
    await api('/api/strategies/bulk-toggle', {
      method: 'POST',
      body: JSON.stringify({ family: stratFamilyFilter, enabled }),
    });
  } catch (err) {
    if (err.status === 404 && state?.strategies) {
      const targets = state.strategies.filter((s) => s.family !== 'MANUAL' && (stratFamilyFilter === 'ALL' || s.family === stratFamilyFilter));
      for (const s of targets) {
        await api(`/api/strategies/${encodeURIComponent(s.id)}/toggle`, {
          method: 'POST',
          body: JSON.stringify({ enabled }),
        });
      }
      return;
    }
    alert(err.message);
  }
}

document.getElementById('btnStartAllStrats').addEventListener('click', () => runBulkToggle(true));
document.getElementById('btnPauseAllStrats').addEventListener('click', () => runBulkToggle(false));

document.getElementById('strategiesTbody').addEventListener('click', async (e) => {
  const expBtn = e.target.closest('[data-expand-strat]');
  if (expBtn) {
    const id = expBtn.dataset.expandStrat;
    if (expandedStrats.has(id)) expandedStrats.delete(id);
    else expandedStrats.add(id);
    renderStrategies();
    return;
  }

  const inspBtn = e.target.closest('[data-insp-strat]');
  if (inspBtn) {
    stratInspectorTab.set(inspBtn.dataset.inspStrat, inspBtn.dataset.inspTab);
    renderStrategies();
    return;
  }

  const togBtn = e.target.closest('button[data-strat-toggle-btn]');
  if (togBtn) {
    await api(`/api/strategies/${encodeURIComponent(togBtn.dataset.stratToggleBtn)}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled: togBtn.dataset.nextEnabled === 'true' }),
    });
    return;
  }

  const dupBtn = e.target.closest('button[data-strat-dup]');
  if (dupBtn) {
    try {
      await api(`/api/strategies/${encodeURIComponent(dupBtn.dataset.stratDup)}/duplicate`, { method: 'POST', body: '{}' });
    } catch (err) { alert(err.message); }
    return;
  }

  const delBtn = e.target.closest('button[data-strat-del]');
  if (delBtn) {
    if (!confirm('¿Eliminar permanentemente esta estrategia? (Puedes volver a crearla o restaurar ejemplos)')) return;
    try {
      await api(`/api/strategies/${encodeURIComponent(delBtn.dataset.stratDel)}`, { method: 'DELETE' });
    } catch (err) { alert(err.message); }
    return;
  }

  const resetBtn = e.target.closest('button[data-strat-reset]');
  if (resetBtn) {
    if (!confirm('¿Reiniciar historial simulado de esta estrategia?')) return;
    await api(`/api/strategies/${encodeURIComponent(resetBtn.dataset.stratReset)}/reset`, { method: 'POST', body: '{}' });
    return;
  }

  const editBtn = e.target.closest('button[data-strat-edit]');
  if (editBtn) {
    const s = state.strategies.find((x) => x.id === editBtn.dataset.stratEdit);
    if (s) fillStrategyModal(s, { isNew: false });
  }
});

document.getElementById('btnCloseModal').onclick = () => document.getElementById('stratModal').classList.add('hidden');
document.getElementById('btnRestoreStratDefaults').addEventListener('click', async () => {
  const id = document.getElementById('stratEditForm').id.value;
  if (!id || !confirm('¿Restaurar todos los parámetros originales de esta estrategia?')) return;
  try {
    const restored = await api(`/api/strategies/${encodeURIComponent(id)}/restore-defaults`, {
      method: 'POST',
      body: '{}',
    });
    if (restored) fillStrategyModal(restored, { isNew: false });
  } catch (err) {
    alert(err.message);
  }
});

document.getElementById('stratEditForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const parseCsv = (val) => val.split(',').map((x) => x.trim()).filter(Boolean);
  const parseOptInt = (val) => (String(val).trim() === '' ? null : Number(val));
  const payload = {
    name: f.name.value,
    family: f.family.value,
    description: f.description.value,
    safety: {
      maxBetsPerRunner: Number(f.maxBetsPerRunner.value),
      maxBetsPerMarket: Number(f.maxBetsPerMarket.value),
      maxBetLiabilityUsdt: Number(f.maxBetLiabilityUsdt.value || 0),
      maxOpenExposureUsdt: Number(f.maxOpenExposureUsdt.value),
      favoriteBy: f.favoriteBy.value,
      usePreMatchFavorite: f.usePreMatchFavorite.checked,
    },
    market: {
      phase: f.phase.value,
      preStartBeforeSec: Number(f.preStartBeforeSec.value),
      preStopBeforeSec: Number(f.preStopBeforeSec.value),
      liveAfterStartSec: Number(f.liveAfterStartSec.value),
      maxInPlayDurationMin: Number(f.maxInPlayDurationMin.value || 0),
      useMinuteFilter: f.useMinuteFilter.checked,
      minuteMin: Number(f.minuteMin.value),
      minuteMax: Number(f.minuteMax.value),
      statusChangeDelaySec: Number(f.statusChangeDelaySec.value),
      minLiquidityUsdt: Number(f.minLiquidityUsdt.value),
      minMarketLiquidityUsdt: Number(f.minMarketLiquidityUsdt.value || 0),
      maxOpponentRedCards: Number(f.maxOpponentRedCards.value),
      maxOwnRedCards: Number(f.maxOwnRedCards.value),
      maxHomeGoals: parseOptInt(f.maxHomeGoals.value),
      maxAwayGoals: parseOptInt(f.maxAwayGoals.value),
      allowedScores: parseCsv(f.allowedScores.value),
      useLeagueFilter: f.useLeagueFilter.checked,
      allowCompKeywords: parseCsv(f.allowCompKeywords.value),
      excludeCompKeywords: parseCsv(f.excludeCompKeywords.value),
      checkPreMatchPrice: f.checkPreMatchPrice.checked,
      preMatchTarget: f.preMatchTarget.value,
      preMatchPriceSide: f.preMatchPriceSide.value,
      preMatchMinOdds: Number(f.preMatchMinOdds.value),
      preMatchMaxOdds: Number(f.preMatchMaxOdds.value),
      useOverroundFilter: f.useOverroundFilter.checked,
      useOuConfirm: f.useOuConfirm.checked,
      ouConfirmLines: [0.5, 1.5],
      ouUnknownPolicy: f.ouUnknownPolicy.value,
      minBackOverround: Number(f.minBackOverround.value),
      maxBackOverround: Number(f.maxBackOverround.value),
      minLayOverround: Number(f.minLayOverround.value),
      maxLayOverround: Number(f.maxLayOverround.value),
      onlyIfStrategyHasBetsId: f.onlyIfStrategyHasBetsId.value,
      blockIfStrategyHasBetsId: f.blockIfStrategyHasBetsId.value,
    },
    selection: {
      side: f.side.value,
      runner: f.runner.value,
      triggerMode: f.triggerMode.value,
      minOdds: Number(f.minOdds.value),
      maxOdds: Number(f.maxOdds.value),
      useBackLayRatio: f.useBackLayRatio.checked,
      maxBackLayRatioPct: Number(f.maxBackLayRatioPct.value),
      requireMySelection: f.requireMySelection.checked,
      confirmCs00Dead: f.confirmCs00Dead.checked,
      checkOpponentOdds: f.checkOpponentOdds.checked,
      opponentPriceSide: f.opponentPriceSide.value,
      opponentMinOdds: Number(f.opponentMinOdds.value),
      opponentMaxOdds: Number(f.opponentMaxOdds.value),
    },
    price: {
      worseByTicks: Number(f.priceWorseByTicks.value),
      improveByTicks: Number(f.priceImproveByTicks.value),
    },
    staking: {
      mode: f.stakingMode.value,
      fixedAmountUsdt: Number(f.fixedAmountUsdt.value),
      initialBankUsdt: Number(f.initialBankUsdt.value),
      percentOfBank: Number(f.percentOfBank.value),
      useLiabilityForLay: f.layStakeType.value === 'LIABILITY',
      layStakeType: f.layStakeType.value,
      backStakeType: f.backStakeType.value,
      useRatchet: f.useRatchet.checked,
      sharedFamilyBank: f.sharedFamilyBank.checked,
    },
    exit: {
      mode: f.exitMode.value,
      useMinProfit: f.exitUseMinProfit.checked,
      minProfitPct: Number(f.exitMinProfitPct.value),
      useMaxLoss: f.exitUseMaxLoss.checked,
      maxLossPct: Number(f.exitMaxLossPct.value),
      hedgeBelowOdds: Number(f.hedgeBelowOdds.value),
      hedgeAboveOdds: Number(f.hedgeAboveOdds.value),
      freebetMaxMinute: Number(f.freebetMaxMinute.value),
      useExitMinuteFilter: f.exitUseMinuteFilter.checked,
      minuteMin: Number(f.exitMinuteMin.value),
      minuteMax: Number(f.exitMinuteMax.value),
      worseByTicks: Number(f.exitWorseByTicks.value),
      useExitScoreFilter: f.exitUseScoreFilter.checked,
      useOuConfirm: f.exitUseOuConfirm.checked,
      allowedScores: parseCsv(f.exitAllowedScores.value),
    },
  };

  try {
    if (isCreatingStrategy || !f.id.value) {
      await api('/api/strategies', { method: 'POST', body: JSON.stringify({ ...payload, enabled: false }) });
    } else {
      await api(`/api/strategies/${encodeURIComponent(f.id.value)}`, { method: 'PUT', body: JSON.stringify(payload) });
    }
    document.getElementById('stratModal').classList.add('hidden');
  } catch (err) {
    alert(err.message);
  }
});

// Trades actions (Exit & Settle)
document.getElementById('openTradesList').addEventListener('click', async (e) => {
  const exitBtn = e.target.closest('button[data-trade-exit]');
  if (exitBtn) {
    try {
      await api(`/api/trades/${exitBtn.dataset.tradeExit}/exit`, {
        method: 'POST',
        body: JSON.stringify({ mode: exitBtn.dataset.mode }),
      });
    } catch (err) { alert(err.message); }
    return;
  }
  const settleBtn = e.target.closest('button[data-trade-settle]');
  if (settleBtn) {
    const score = prompt('Marcador final (ej. 1-1 o 2-1):', '1-1');
    if (!score) return;
    const parts = score.split('-').map((n) => parseInt(n.trim(), 10));
    if (parts.length !== 2 || parts.some(isNaN)) return alert('Formato inválido, usa ej: 1-1');
    await api(`/api/trades/${settleBtn.dataset.tradeSettle}/settle`, {
      method: 'POST',
      body: JSON.stringify({ homeGoals: parts[0], awayGoals: parts[1] }),
    });
  }
});

document.getElementById('btnExportCsv').onclick = () => {
  const qs = tg && tg.initData ? `&initData=${encodeURIComponent(tg.initData)}` : '';
  window.open(`/api/export/csv?es=1${qs}`, '_blank');
};
document.getElementById('btnDrawerExportCsv').onclick = () => {
  closeDrawer();
  document.getElementById('btnExportCsv').click();
};

// Settings forms
document.getElementById('magicForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const msg = document.getElementById('magicStatusMsg');
  try {
    await api('/api/settings', {
      method: 'POST',
      body: JSON.stringify({
        feedMode: f.feedMode.value,
        magicApiKey: f.magicApiKey.value,
        magicApiUrl: f.magicApiUrl.value,
        magicWsUrl: f.magicWsUrl.value,
        monitorBeforeMin: Number(f.monitorBeforeMin.value),
        maxRegisteredEvents: Number(f.maxRegisteredEvents.value),
      }),
    });
    f.magicApiKey.value = '';
    msg.textContent = 'Ajustes guardados y feed actualizado.';
  } catch (err) { msg.textContent = 'Error: ' + err.message; }
});

document.getElementById('btnTestMagic').onclick = async () => {
  const f = document.getElementById('magicForm');
  const msg = document.getElementById('magicStatusMsg');
  msg.textContent = 'Probando clave...';
  try {
    const r = await api('/api/settings/test-magic', {
      method: 'POST',
      body: JSON.stringify({ magicApiKey: f.magicApiKey.value, magicApiUrl: f.magicApiUrl.value }),
    });
    msg.textContent = `Conexión OK (${r.status})`;
  } catch (err) { msg.textContent = 'Fallo: ' + err.message; }
};

document.getElementById('telegramForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const msg = document.getElementById('tgStatusMsg');
  try {
    await api('/api/settings', {
      method: 'POST',
      body: JSON.stringify({
        telegramBotToken: f.telegramBotToken.value,
        telegramAllowedUserId: f.telegramAllowedUserId.value,
        telegramChatId: f.telegramChatId.value,
        miniAppPublicUrl: f.miniAppPublicUrl.value,
        autoCloudflareTunnel: f.autoCloudflareTunnel.checked,
        telegramNotifyBets: f.telegramNotifyBets.checked,
      }),
    });
    f.telegramBotToken.value = '';
    msg.textContent = 'Ajustes de Telegram guardados.';
  } catch (err) { msg.textContent = 'Error: ' + err.message; }
});

document.getElementById('btnSyncTgMenu').onclick = async () => {
  const f = document.getElementById('telegramForm');
  const msg = document.getElementById('tgStatusMsg');
  msg.textContent = 'Configurando botón en Telegram...';
  try {
    await api('/api/settings/sync-telegram-menu', {
      method: 'POST',
      body: JSON.stringify({ miniAppPublicUrl: f.miniAppPublicUrl.value }),
    });
    msg.textContent = 'Botón Mini App actualizado en tu bot de Telegram.';
  } catch (err) { msg.textContent = 'Error: ' + err.message; }
};

syncToolbarControls();
setActiveView(activeTab);
api('/api/state').then((data) => {
  state = data;
  renderAll();
  connectWs();
});
