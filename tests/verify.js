const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  snapToTick,
  shiftTicks,
  againstToLay,
  layToAgainst,
  calcBackLayRatio,
  calcOverrounds,
  calcExitTrade,
} = require('../src/utils/odds');
const { StorageService } = require('../src/services/storage');
const { DEFAULT_STRATEGIES } = require('../src/config/defaultStrategies');
const { MarketStore } = require('../src/feeds/marketStore');
const { StrategyEngine } = require('../src/engine/strategyEngine');
const { createApp } = require('../src/server');
const { extractQuickTunnelUrl } = require('../src/services/cloudflareTunnel');

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mmbm-test-'));
}

async function testOddsAndExits() {
  // 1. Ticks y conversiones against <-> lay
  assert.strictEqual(shiftTicks(2.0, 1), 2.02);
  assert.strictEqual(shiftTicks(2.0, -1), 1.99);
  assert.strictEqual(shiftTicks(10.0, 1), 10.5);
  assert.strictEqual(snapToTick(7.15, 'up'), 7.2);

  const ag122 = layToAgainst(1.22);
  assert(Math.abs(againstToLay(ag122) - 1.22) < 0.001);
  assert.strictEqual(calcBackLayRatio(1.20, 1.22), 1.67);

  const ov = calcOverrounds([{ back: 1.99, lay: 2.00 }, { back: 6.80, lay: 7.00 }, { back: 2.84, lay: 2.86 }]);
  assert(ov.backOverround >= 100 && ov.backOverround <= 101);
  assert(ov.layOverround >= 99 && ov.layOverround <= 100);

  // 2. Verificación exacta caso real Heidenheim v Olimpija (LAY 1.22 con $1 riesgo -> Freebet BACK 2.74)
  const initialLay = {
    side: 'LAY',
    odds: 1.22,
    liabilityUsdt: 1.0,
    stakeUsdt: 4.55,
    potentialProfitUsdt: 4.55,
  };
  const qNow = { back: 2.74, backMaxUsdt: 50, backBetType: 'for,h' };

  const freebet = calcExitTrade(initialLay, qNow, { mode: 'FREEBET_3D', freebetMaxMinute: 75, worseByTicks: 0 }, 55);
  assert.strictEqual(freebet.mode, 'FREEBET_3D');
  assert.strictEqual(freebet.stakeUsdt, 4.55);
  assert.strictEqual(freebet.payoffIfRunnerLoses, 0);
  assert(Math.abs(freebet.payoffIfRunnerWins - 6.92) < 0.05);

  const lateHedge = calcExitTrade(initialLay, qNow, { mode: 'FREEBET_3D', freebetMaxMinute: 75, worseByTicks: 0 }, 82);
  assert.strictEqual(lateHedge.mode, 'HEDGE');
  assert.strictEqual(lateHedge.payoffIfRunnerWins, lateHedge.payoffIfRunnerLoses);
  assert(lateHedge.payoffIfRunnerWins > 2.5);
  console.log('✓ Test 1: Odds, Ticks, Overrounds y matemática Hedge/Freebet 3D OK');
}

function pushMatch(store, { id, comp, home, away, ir, min, score, reds, hBack, hLay, dBack, dLay, aBack, aLay, liq = 100, preHBack = null }) {
  store.upsertEvent({
    event_type: 'normal',
    sport: 'fb',
    event_id: id,
    competition_id: 1,
    competition_name: comp,
    competition_country: 'XE',
    home,
    away,
    event_name: `${home} vs. ${away}`,
    ir_status: ir,
    start_time: new Date(Date.now() + (ir === 'pre_event' ? 120000 : -1200000)).toISOString(),
  });
  const ev = store.events.get(id);
  ev.lastStatusChangeTs = Date.now() - 60000; // Superar delay
  if (ev.inRunningSinceTs) ev.inRunningSinceTs = Date.now() - 60000;
  if (preHBack) {
    ev.preMatchBest = { h: { back: preHBack, lay: preHBack + 0.02 }, d: { back: 5, lay: 5.4 }, a: { back: 9, lay: 10 }, backOverround: 103 };
  }
  if (ir === 'in_running') {
    store.updateEventTime({ event_id: id, time: ['1h', min] });
    store.updateEventScore({ event_id: id, score });
    store.updateEventRedCards({ event_id: id, score: reds || [0, 0] });
    ev.lastStatusChangeTs = Date.now() - 60000;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  for (const [k, b, l] of [['h', hBack, hLay], ['d', dBack, dLay], ['a', aBack, aLay]]) {
    store.applyOffer({
      sport: 'fb', event_id: id, bet_type: `for,${k}`, market_type: 'wdw', in_running: ir === 'in_running',
      price_list: [{ effective: { price: b, min: ['USDT', 1], max: ['USDT', liq] }, updated_ts: nowSec }],
    });
    store.applyOffer({
      sport: 'fb', event_id: id, bet_type: `against,${k}`, market_type: 'wdw', in_running: ir === 'in_running',
      price_list: [{ effective: { price: layToAgainst(l), min: ['USDT', 1], max: ['USDT', liq] }, updated_ts: nowSec }],
    });
  }
  return ev;
}

async function testAutoAndSemiFamilies() {
  const dir = makeTmpDir();
  const storage = new StorageService(dir);
  const store = new MarketStore();
  const telegram = { sendMessage: async () => ({ ok: true }) };
  const engine = new StrategyEngine({
    marketStore: store,
    storage,
    defaultStrategies: DEFAULT_STRATEGIES,
    telegram,
    getSettings: () => storage.loadSettings({}),
  });

  // Habilitar también las estrategias 3D para probar el flujo completo
  engine.toggleStrategy('auto-3d-lh-freebet', true);
  engine.toggleStrategy('semi-3d-lh-freebet', true);

  // A) Champions League debe ser rechazada por AUTO
  pushMatch(store, {
    id: 'ucl-1', comp: 'UEFA Champions League', home: 'Bayern', away: 'Slovan',
    ir: 'in_running', min: 20, score: [1, 0], preHBack: 1.08,
    hBack: 1.04, hLay: 1.05, dBack: 18, dLay: 20, aBack: 48, aLay: 55,
  });
  assert.strictEqual(engine.trades.filter((t) => t.eventId === 'ucl-1').length, 0, 'AUTO no debe entrar en Champions');

  // B) Liga doméstica abierta con 1-0 -> AUTO LH LIVE 1-0 y AUTO 3D LH FREEBET deben disparar; SEMI NO todavía
  pushMatch(store, {
    id: 'epl-1', comp: 'English Premier League', home: 'Arsenal', away: 'Brentford',
    ir: 'in_running', min: 25, score: [1, 0], preHBack: 1.45,
    hBack: 1.20, hLay: 1.22, dBack: 6.8, dLay: 8.6, aBack: 15, aLay: 16.5,
  });
  const eplTrades1 = engine.trades.filter((t) => t.eventId === 'epl-1');
  assert.strictEqual(eplTrades1.filter((t) => t.family === 'AUTO').length, 2);
  assert.strictEqual(eplTrades1.filter((t) => t.family === 'SEMI').length, 0, 'SEMI no debe entrar sin My S.');

  // C) Marcar Arsenal (h) y Brentford (a) en My S. en un evento que nació ya en LIVE -> SEMI 3D (sin cadena) sí entra,
  // pero las estrategias encadenadas SEMI BA LIVE y SEMI LH LIVE NO entran porque faltan sus eslabones PRE
  engine.setMySelection('epl-1', 'h', true);
  engine.setMySelection('epl-1', 'a', true);
  const eplTrades2 = engine.trades.filter((t) => t.eventId === 'epl-1');
  assert(eplTrades2.some((t) => t.strategyId === 'semi-3d-lh-freebet' && t.side === 'LAY' && t.runner === 'h'));
  assert(!eplTrades2.some((t) => t.strategyId === 'semi-ba-underdog-10'), 'SEMI BA LIVE no debe disparar sin SEMI LH PRE');
  assert(!eplTrades2.some((t) => t.strategyId === 'semi-lh-live-10'), 'SEMI LH LIVE no debe disparar sin SEMI BA LIVE');

  // D) Cae el empate 1-1 en minuto 55 (MagicMarkets envía ['2h', 10]) -> las dos estrategias 3D deben ejecutar FREEBET_3D
  const ev = store.events.get('epl-1');
  store.updateEventTime({ event_id: 'epl-1', time: ['1h', 20] });
  assert.strictEqual(ev.liveTime.minute, 20);
  store.updateEventTime({ event_id: 'epl-1', time: ['ht', 5] });
  assert.strictEqual(ev.liveTime.minute, 45);
  store.updateEventTime({ event_id: 'epl-1', time: ['', 0] });
  assert.strictEqual(ev.liveTime.minute, null);
  store.updateEventTime({ event_id: 'epl-1', time: ['2h', 37] });
  assert.strictEqual(ev.liveTime.minute, 82);
  store.updateEventTime({ event_id: 'epl-1', time: ['2h', 10] });
  assert.strictEqual(ev.liveTime.minute, 55);
  store.updateEventScore({ event_id: 'epl-1', score: [1, 1] });
  ev.lastStatusChangeTs = Date.now() - 60000;
  store.applyOffer({
    sport: 'fb', event_id: 'epl-1', bet_type: 'for,h', market_type: 'wdw', in_running: true,
    price_list: [{ effective: { price: 2.36, min: ['USDT', 1], max: ['USDT', 100] }, updated_ts: Math.floor(Date.now() / 1000) }],
  });

  const fbAuto = engine.trades.find((t) => t.eventId === 'epl-1' && t.strategyId === 'auto-3d-lh-freebet');
  const fbSemi = engine.trades.find((t) => t.eventId === 'epl-1' && t.strategyId === 'semi-3d-lh-freebet');
  assert(fbAuto.exitBet && fbAuto.exitBet.mode === 'FREEBET_3D', 'AUTO 3D debe hacer Freebet en 1-1 min 55');
  assert(fbSemi.exitBet && fbSemi.exitBet.mode === 'FREEBET_3D', 'SEMI 3D debe hacer Freebet en 1-1 min 55');

  // Liquidar 2-1 (gana el favorito) -> las 3D Freebet cobran grande; las Lay puras pierden -1
  for (const t of engine.trades.filter((x) => x.eventId === 'epl-1')) {
    engine.settleTrade(t.id, [2, 1]);
  }
  assert(fbAuto.netProfitUsdt > 4.0, '3D Freebet gana cuando remonta el favorito 2-1');

  // E) Verificar autoliquidación por tiempo transcurrido (>=100 min) aunque el feed omita el minuto exacto al cerrar
  const ev2 = pushMatch(store, {
    id: 'bund-settle', comp: 'Germany Bundesliga', home: 'Dortmund', away: 'Bochum',
    ir: 'in_running', min: 70, score: [1, 0], preHBack: 1.45,
    hBack: 1.22, hLay: 1.24, dBack: 6.8, dLay: 8.6, aBack: 15, aLay: 16.5,
  });
  assert(engine.trades.some((t) => t.eventId === 'bund-settle' && t.status === 'OPEN'));
  ev2.start_time = new Date(Date.now() - 115 * 60000).toISOString();
  ev2.liveTime = { period: '2h', minute: null };
  ev2.liveScore = [1, 1];
  store.removeEvent('bund-settle');
  assert(
    engine.trades.filter((t) => t.eventId === 'bund-settle').every((t) => t.status === 'SETTLED' && t.finalScore === '1-1'),
    'Debe autoliquidar si elapsedMin >= 100 aunque minute sea null'
  );

  // F) Entrada LIVE válida aunque el outsider tenga back: null (backOverround === null, layOverround válido)
  const ev3 = pushMatch(store, {
    id: 'ere-partial-book', comp: 'Netherlands Premier Division (Eredivisie)', home: 'PSV', away: 'RKC',
    ir: 'in_running', min: 30, score: [1, 0], preHBack: 1.45,
    hBack: 1.20, hLay: 1.22, dBack: 7.0, dLay: 8.8, aBack: 25, aLay: 30,
  });
  store.removeOffer({ sport: 'fb', event_id: 'ere-partial-book', bet_type: 'for,a' });
  assert.strictEqual(ev3.quotes.backOverround, null);
  assert(ev3.quotes.layOverround !== null && ev3.quotes.layOverround <= 100);
  engine.evaluateEvent(ev3);
  assert(
    engine.trades.some((t) => t.eventId === 'ere-partial-book' && t.strategyId === 'auto-lh-live-10'),
    'Debe permitir entrada LIVE si falta back del outsider pero layOverround y favorito son válidos'
  );

  // G) Cadena SEMI de 4 eslabones: Rama Local, Rama Visitante (favorito 1.35) y Corte de cadena
  // G1) Rama Local: marcar My S. SOLO en 'h' -> BH PRE (BACK h) -> LA PRE (LAY a) -> BH LIVE (BACK h 0-1) -> LA LIVE (LAY a 0-1)
  const chHome = pushMatch(store, {
    id: 'chain-home', comp: 'Spain La Liga', home: 'Betis', away: 'Villarreal',
    ir: 'pre_event', min: 0, score: [0, 0],
    hBack: 2.40, hLay: 2.44, dBack: 3.40, dLay: 3.50, aBack: 3.00, aLay: 3.10,
  });
  engine.setMySelection('chain-home', 'h', true);
  const chHomePre = engine.trades.filter((t) => t.eventId === 'chain-home');
  assert(chHomePre.some((t) => t.strategyId === 'semi-bh-pre' && t.side === 'BACK' && t.runner === 'h' && t.odds === 2.40), 'Rama Local 1/4: SEMI BH PRE debe disparar');
  assert(chHomePre.some((t) => t.strategyId === 'semi-la-pre' && t.side === 'LAY' && t.runner === 'a' && Math.abs(t.odds - 3.10) < 0.01), 'Rama Local 2/4: SEMI LA PRE debe disparar en el mismo pase');

  chHome.ir_status = 'in_running';
  chHome.inRunningSinceTs = Date.now() - 60000;
  store.updateEventTime({ event_id: 'chain-home', time: ['1h', 25] });
  store.updateEventScore({ event_id: 'chain-home', score: [0, 1] });
  chHome.lastStatusChangeTs = Date.now(); // Simula suspensión real tras gol mientras llegan nuevas cuotas
  const nowSecG = Math.floor(Date.now() / 1000);
  for (const [k, b, l] of [['h', 5.20, 5.40], ['d', 3.80, 4.00], ['a', 1.72, 1.75]]) {
    store.applyOffer({
      sport: 'fb', event_id: 'chain-home', bet_type: `for,${k}`, market_type: 'wdw', in_running: true,
      price_list: [{ effective: { price: b, min: ['USDT', 1], max: ['USDT', 100] }, updated_ts: nowSecG }],
    });
    store.applyOffer({
      sport: 'fb', event_id: 'chain-home', bet_type: `against,${k}`, market_type: 'wdw', in_running: true,
      price_list: [{ effective: { price: layToAgainst(l), min: ['USDT', 1], max: ['USDT', 100] }, updated_ts: nowSecG }],
    });
  }
  chHome.lastStatusChangeTs = Date.now() - 60000;
  engine.evaluateEvent(chHome);
  const chHomeAll = engine.trades.filter((t) => t.eventId === 'chain-home');
  assert(chHomeAll.some((t) => t.strategyId === 'semi-bh-underdog-01' && t.side === 'BACK' && t.runner === 'h' && t.odds === 5.20), 'Rama Local 3/4: SEMI BH LIVE debe disparar');
  assert(chHomeAll.some((t) => t.strategyId === 'semi-la-live-01' && t.side === 'LAY' && t.runner === 'a' && Math.abs(t.odds - 1.75) < 0.01), 'Rama Local 4/4: SEMI LA LIVE debe disparar');

  // G2) Rama Visitante con favorito 1.35: marcar My S. SOLO en 'a' -> BA PRE -> LH PRE (LAY h 5.40 <= 6.00) -> BA LIVE -> LH LIVE
  const chAway = pushMatch(store, {
    id: 'chain-away', comp: 'Spain La Liga', home: 'Alaves', away: 'Barcelona',
    ir: 'pre_event', min: 0, score: [0, 0],
    hBack: 5.20, hLay: 5.40, dBack: 4.20, dLay: 4.40, aBack: 1.35, aLay: 1.37,
  });
  engine.setMySelection('chain-away', 'a', true);
  const chAwayPre = engine.trades.filter((t) => t.eventId === 'chain-away');
  assert(chAwayPre.some((t) => t.strategyId === 'semi-ba-pre' && t.side === 'BACK' && t.runner === 'a' && t.odds === 1.35), 'Rama Visitante 1/4: SEMI BA PRE debe disparar');
  assert(chAwayPre.some((t) => t.strategyId === 'semi-lh-pre' && t.side === 'LAY' && t.runner === 'h' && Math.abs(t.odds - 5.40) < 0.01), 'Rama Visitante 2/4: SEMI LH PRE debe disparar (5.40 <= 6.00)');

  chAway.ir_status = 'in_running';
  chAway.inRunningSinceTs = Date.now() - 60000;
  store.updateEventTime({ event_id: 'chain-away', time: ['1h', 30] });
  store.updateEventScore({ event_id: 'chain-away', score: [1, 0] });
  chAway.lastStatusChangeTs = Date.now();
  for (const [k, b, l] of [['h', 2.36, 2.40], ['d', 3.40, 3.50], ['a', 2.50, 2.56]]) {
    store.applyOffer({
      sport: 'fb', event_id: 'chain-away', bet_type: `for,${k}`, market_type: 'wdw', in_running: true,
      price_list: [{ effective: { price: b, min: ['USDT', 1], max: ['USDT', 100] }, updated_ts: nowSecG }],
    });
    store.applyOffer({
      sport: 'fb', event_id: 'chain-away', bet_type: `against,${k}`, market_type: 'wdw', in_running: true,
      price_list: [{ effective: { price: layToAgainst(l), min: ['USDT', 1], max: ['USDT', 100] }, updated_ts: nowSecG }],
    });
  }
  chAway.lastStatusChangeTs = Date.now() - 60000;
  engine.evaluateEvent(chAway);
  const chAwayAll = engine.trades.filter((t) => t.eventId === 'chain-away');
  assert(chAwayAll.some((t) => t.strategyId === 'semi-ba-underdog-10' && t.side === 'BACK' && t.runner === 'a' && t.odds === 2.50), 'Rama Visitante 3/4: SEMI BA LIVE debe disparar');
  assert(chAwayAll.some((t) => t.strategyId === 'semi-lh-live-10' && t.side === 'LAY' && t.runner === 'h' && Math.abs(t.odds - 2.40) < 0.01), 'Rama Visitante 4/4: SEMI LH LIVE debe disparar');

  // G3) Corte de cadena: rival con Lay > 6.00 bloquea SEMI LH PRE y corta BA LIVE y LH LIVE
  const chBreak = pushMatch(store, {
    id: 'chain-break', comp: 'Spain La Liga', home: 'Valladolid', away: 'Real Madrid',
    ir: 'pre_event', min: 0, score: [0, 0],
    hBack: 7.50, hLay: 8.00, dBack: 5.00, dLay: 5.30, aBack: 1.28, aLay: 1.30,
  });
  engine.setMySelection('chain-break', 'a', true);
  assert(engine.trades.some((t) => t.eventId === 'chain-break' && t.strategyId === 'semi-ba-pre'), 'Corte: SEMI BA PRE debe disparar');
  assert(!engine.trades.some((t) => t.eventId === 'chain-break' && t.strategyId === 'semi-lh-pre'), 'Corte: SEMI LH PRE NO debe disparar (Lay 8.00 > 6.00)');

  chBreak.ir_status = 'in_running';
  chBreak.inRunningSinceTs = Date.now() - 60000;
  store.updateEventTime({ event_id: 'chain-break', time: ['1h', 20] });
  store.updateEventScore({ event_id: 'chain-break', score: [1, 0] });
  chBreak.lastStatusChangeTs = Date.now();
  for (const [k, b, l] of [['h', 2.24, 2.30], ['d', 3.40, 3.50], ['a', 2.40, 2.48]]) {
    store.applyOffer({
      sport: 'fb', event_id: 'chain-break', bet_type: `for,${k}`, market_type: 'wdw', in_running: true,
      price_list: [{ effective: { price: b, min: ['USDT', 1], max: ['USDT', 100] }, updated_ts: nowSecG }],
    });
    store.applyOffer({
      sport: 'fb', event_id: 'chain-break', bet_type: `against,${k}`, market_type: 'wdw', in_running: true,
      price_list: [{ effective: { price: layToAgainst(l), min: ['USDT', 1], max: ['USDT', 100] }, updated_ts: nowSecG }],
    });
  }
  chBreak.lastStatusChangeTs = Date.now() - 60000;
  engine.evaluateEvent(chBreak);
  assert(!engine.trades.some((t) => t.eventId === 'chain-break' && t.strategyId === 'semi-ba-underdog-10'), 'Corte: SEMI BA LIVE NO debe disparar si no entró SEMI LH PRE');
  assert(!engine.trades.some((t) => t.eventId === 'chain-break' && t.strategyId === 'semi-lh-live-10'), 'Corte: SEMI LH LIVE NO debe disparar si no entró SEMI BA LIVE');

  // H) Confirmación de gol con Under 0.5/1.5 (anti-VAR) y delay tras suspensión
  const putOu = (id, line, alive, evId, ir = true) => {
    const nowS = Math.floor(Date.now() / 1000);
    if (alive) {
      store.applyOffer({
        sport: 'fb', event_id: evId, bet_type: `for,under,${line}`, market_type: 'ou', in_running: ir,
        price_list: [{ effective: { price: 3.0, min: ['USDT', 1], max: ['USDT', 100] }, updated_ts: nowS }],
      });
    } else {
      store.removeOffer({ sport: 'fb', event_id: evId, bet_type: `for,under,${line}` });
    }
  };
  const evOu = pushMatch(store, {
    id: 'ou-guard', comp: 'Germany Bundesliga', home: 'Mainz', away: 'Koln',
    ir: 'pre_event', min: 0, score: [0, 0], preHBack: 1.45,
    hBack: 1.45, hLay: 1.47, dBack: 4.5, dLay: 4.8, aBack: 7.0, aLay: 7.6,
  });
  putOu('x', 0.5, true, 'ou-guard', false);
  putOu('x', 1.5, true, 'ou-guard', false);
  evOu.ir_status = 'in_running';
  evOu.inRunningSinceTs = Date.now() - 60000;
  store.updateEventTime({ event_id: 'ou-guard', time: ['1h', 20] });
  store.updateEventScore({ event_id: 'ou-guard', score: [1, 0] });
  const livePrices = (evId, h, d, a) => {
    for (const [k, b, l] of [['h', h[0], h[1]], ['d', d[0], d[1]], ['a', a[0], a[1]]]) {
      store.applyOffer({
        sport: 'fb', event_id: evId, bet_type: `for,${k}`, market_type: 'wdw', in_running: true,
        price_list: [{ effective: { price: b, min: ['USDT', 1], max: ['USDT', 100] }, updated_ts: Math.floor(Date.now() / 1000) }],
      });
      store.applyOffer({
        sport: 'fb', event_id: evId, bet_type: `against,${k}`, market_type: 'wdw', in_running: true,
        price_list: [{ effective: { price: layToAgainst(l), min: ['USDT', 1], max: ['USDT', 100] }, updated_ts: Math.floor(Date.now() / 1000) }],
      });
    }
  };
  livePrices('ou-guard', [1.20, 1.22], [6.8, 8.6], [15, 16.5]);
  evOu.lastStatusChangeTs = Date.now() - 60000;
  engine.evaluateEvent(evOu);
  assert(!engine.trades.some((t) => t.eventId === 'ou-guard' && t.strategyId === 'auto-lh-live-10'), 'Under 0.5 sigue vivo con 1-0: gol no confirmado, no debe entrar');

  putOu('x', 0.5, false, 'ou-guard'); // gol confirmado: Under 0.5 retirado
  evOu.lastStatusChangeTs = Date.now() - 60000;
  engine.evaluateEvent(evOu);
  assert(engine.trades.some((t) => t.eventId === 'ou-guard' && t.strategyId === 'auto-lh-live-10'), 'Con Under 0.5 retirado y Under 1.5 vivo debe entrar');

  // Under 1.5 retirado con 1-0 (inconsistente) bloquea otra entrada
  const evOu2 = pushMatch(store, {
    id: 'ou-guard-2', comp: 'Germany Bundesliga', home: 'Union', away: 'Bochum',
    ir: 'pre_event', min: 0, score: [0, 0], preHBack: 1.45,
    hBack: 1.45, hLay: 1.47, dBack: 4.5, dLay: 4.8, aBack: 7.0, aLay: 7.6,
  });
  putOu('x', 0.5, true, 'ou-guard-2', false);
  putOu('x', 1.5, true, 'ou-guard-2', false);
  evOu2.ir_status = 'in_running';
  evOu2.inRunningSinceTs = Date.now() - 60000;
  store.updateEventTime({ event_id: 'ou-guard-2', time: ['1h', 30] });
  store.updateEventScore({ event_id: 'ou-guard-2', score: [1, 0] });
  putOu('x', 0.5, false, 'ou-guard-2');
  putOu('x', 1.5, false, 'ou-guard-2');
  livePrices('ou-guard-2', [1.20, 1.22], [6.8, 8.6], [15, 16.5]);
  evOu2.lastStatusChangeTs = Date.now() - 60000;
  engine.evaluateEvent(evOu2);
  assert(!engine.trades.some((t) => t.eventId === 'ou-guard-2' && t.strategyId === 'auto-lh-live-10'), 'Under 1.5 suspendido con 1-0 no debe permitir entrada');

  // Política BLOCK si nunca se vio mercado Under
  engine.updateStrategy('auto-lh-live-10', { market: { ouUnknownPolicy: 'BLOCK' } });
  pushMatch(store, {
    id: 'ou-unknown', comp: 'Germany Bundesliga', home: 'Bremen', away: 'Augsburg',
    ir: 'in_running', min: 30, score: [1, 0], preHBack: 1.45,
    hBack: 1.20, hLay: 1.22, dBack: 6.8, dLay: 8.6, aBack: 15, aLay: 16.5,
  });
  assert(!engine.trades.some((t) => t.eventId === 'ou-unknown' && t.strategyId === 'auto-lh-live-10'), 'ouUnknownPolicy=BLOCK debe bloquear sin mercado Under');
  engine.updateStrategy('auto-lh-live-10', { market: { ouUnknownPolicy: 'ALLOW' } });

  // Suspensión total del libro 1X2 y reapertura reinicia el delay
  const evSusp = pushMatch(store, {
    id: 'susp-1', comp: 'Germany Bundesliga', home: 'Heidenheim', away: 'Kiel',
    ir: 'in_running', min: 30, score: [0, 0], preHBack: 1.45,
    hBack: 1.50, hLay: 1.52, dBack: 4.8, dLay: 5.2, aBack: 8, aLay: 9,
  });
  for (const k of ['h', 'd', 'a']) {
    store.removeOffer({ sport: 'fb', event_id: 'susp-1', bet_type: `for,${k}` });
    store.removeOffer({ sport: 'fb', event_id: 'susp-1', bet_type: `against,${k}` });
  }
  assert.strictEqual(evSusp.bookSuspended, true);
  evSusp.lastStatusChangeTs = Date.now() - 60000;
  livePrices('susp-1', [1.50, 1.52], [4.8, 5.2], [8, 9]);
  assert(Date.now() - evSusp.lastStatusChangeTs < 2000, 'Al reabrir el libro debe reiniciarse el delay de estado');

  engine.stop();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('✓ Test 2: Familias AUTO (filtros liga/pre, reloj 2h, book parcial) y SEMI (cadena 4 eslabones + corte + Freebet 3D) + guardia Under/VAR OK');
}

async function testServerApi() {
  const dir = makeTmpDir();
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ feedMode: 'demo' }));
  const app = createApp({ dataDir: dir });
  const port = await app.start(0);
  try {
    const base = `http://127.0.0.1:${port}`;
    const stRes = await fetch(`${base}/api/state`).then((r) => r.json());
    assert.strictEqual(stRes.ok, true);
    assert(stRes.data.tunnelStatus && stRes.data.tunnelStatus.enabled === false, 'enableTunnel=false por defecto en tests');
    assert.strictEqual(typeof stRes.data.settings.autoCloudflareTunnel, 'boolean');
    assert(stRes.data.events.length >= 5, 'DemoFeed debe cargar partidos de prueba');
    assert(stRes.data.strategies.some((s) => s.family === 'AUTO'));
    assert(stRes.data.strategies.some((s) => s.family === 'SEMI'));

    const evId = stRes.data.events[0].event_id;
    const mysRes = await fetch(`${base}/api/my-selections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId: evId, runner: 'h', selected: true }),
    }).then((r) => r.json());
    assert.strictEqual(mysRes.data[evId].h, true);

    const betRes = await fetch(`${base}/api/manual-bet`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId: evId, runner: 'h', side: 'LAY', amountUsdt: 2 }),
    }).then((r) => r.json());
    assert.strictEqual(betRes.ok, true);
    assert.strictEqual(betRes.data.liabilityUsdt, 2);

    const csvText = await fetch(`${base}/api/export/csv?es=1`).then((r) => r.text());
    assert(csvText.includes('Fecha;ID;Familia;Estrategia'));
    assert(csvText.includes('Manual bets'));

    const putRes = await fetch(`${base}/api/strategies/auto-lh-live-10`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        safety: { maxOpenExposureUsdt: 75 },
        market: { allowCompKeywords: ['premier league', 'serie a'] },
        selection: { minOdds: 1.22 },
        exit: { mode: 'HEDGE' },
      }),
    }).then((r) => r.json());
    assert.strictEqual(putRes.ok, true);
    assert.strictEqual(putRes.data.safety.maxOpenExposureUsdt, 75);
    assert.strictEqual(putRes.data.selection.minOdds, 1.22);
    assert.strictEqual(putRes.data.exit.mode, 'HEDGE');

    const bulkPause = await fetch(`${base}/api/strategies/bulk-toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ family: 'AUTO', enabled: false }),
    }).then((r) => r.json());
    assert.strictEqual(bulkPause.ok, true);
    assert(bulkPause.data.filter((s) => s.family === 'AUTO').every((s) => s.enabled === false));

    const bulkStart = await fetch(`${base}/api/strategies/bulk-toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ family: 'AUTO', enabled: true }),
    }).then((r) => r.json());
    assert(bulkStart.data.filter((s) => s.family === 'AUTO').every((s) => s.enabled === true));

    const restoreRes = await fetch(`${base}/api/strategies/auto-lh-live-10/restore-defaults`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }).then((r) => r.json());
    assert.strictEqual(restoreRes.ok, true);
    assert.strictEqual(restoreRes.data.safety.maxOpenExposureUsdt, 50);
    assert.strictEqual(restoreRes.data.selection.minOdds, 1.15);
    assert.strictEqual(restoreRes.data.exit.mode, 'NONE');

    console.log(`✓ Test 3: Servidor HTTP/WS en puerto ${port}, API /api/state, My S., Manual Bet, CSV y Edición/Bulk/Restore de Estrategias OK`);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testCloudflareTunnelParser() {
  assert.strictEqual(
    extractQuickTunnelUrl('INF Requesting new quick Tunnel on trycloudflare.com... https://api.trycloudflare.com/tunnel'),
    null,
    'Debe ignorar api.trycloudflare.com'
  );
  assert.strictEqual(
    extractQuickTunnelUrl('INF |  https://gentle-river-1234.trycloudflare.com                             |'),
    'https://gentle-river-1234.trycloudflare.com',
    'Debe extraer URL aleatoria *.trycloudflare.com'
  );
  console.log('✓ Test 4: Parser de Quick Tunnel Cloudflare OK');
}

async function testTelegramCompetitionChecklist() {
  const dir = makeTmpDir();
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
    feedMode: 'demo',
    telegramChatId: '40774881',
  }));
  const app = createApp({ dataDir: dir });
  const port = await app.start(0);
  try {
    app.demoFeed.stop();
    app.marketStore.clearAll();
    app.engine.trades = [];

    pushMatch(app.marketStore, {
      id: 'eng-1', comp: 'England Premier League', home: 'Arsenal', away: 'Fulham',
      ir: 'in_running', min: 25, score: [1, 0], preHBack: 1.45,
      hBack: 1.22, hLay: 1.24, dBack: 6.5, dLay: 7.4, aBack: 14, aLay: 16,
    });
    pushMatch(app.marketStore, {
      id: 'ger-1', comp: 'Germany Bundesliga', home: 'Bayern', away: 'Mainz',
      ir: 'pre_event', min: 0, score: [0, 0],
      hBack: 1.42, hLay: 1.45, dBack: 5.0, dLay: 5.4, aBack: 7.0, aLay: 7.8,
    });
    pushMatch(app.marketStore, {
      id: 'jam-1', comp: 'Jamaica National Premier League (Digicel League)', home: 'Portmore', away: 'Arnett',
      ir: 'pre_event', min: 0, score: [0, 0],
      hBack: 1.50, hLay: 1.54, dBack: 4.0, dLay: 4.4, aBack: 6.2, aLay: 7.0,
    });
    pushMatch(app.marketStore, {
      id: 'ucl-test', comp: 'UEFA Champions League', home: 'Real Madrid', away: 'Celtic',
      ir: 'pre_event', min: 0, score: [0, 0],
      hBack: 1.35, hLay: 1.38, dBack: 5.4, dLay: 6.0, aBack: 8.5, aLay: 9.5,
    });

    const sent = [];
    const edits = [];
    app.tgPoller.telegram = {
      sendMessageTo: async (chatId, text, extra) => {
        sent.push({ chatId, text, extra });
        return { ok: true };
      },
      editMessageText: async (chatId, messageId, text, extra) => {
        edits.push({ chatId, messageId, text, extra });
        return { ok: true };
      },
      answerCallbackQuery: async () => ({ ok: true }),
    };

    // 1. Comando /ligas
    await app.tgPoller.handleUpdate({
      message: { chat: { id: 40774881 }, from: { id: 40774881 }, text: '/ligas' },
    });
    assert.strictEqual(sent.length, 1);
    const allButtons = sent[0].extra.reply_markup.inline_keyboard.flat();
    assert(allButtons.every((b) => !b.callback_data || Buffer.byteLength(b.callback_data, 'utf8') <= 64));
    assert(allButtons.some((b) => b.callback_data === 'lg:pre:0'), 'Debe incluir preset Top + Abiertas');

    // 2. Pulsar preset ⭐ Top + Abiertas
    await app.tgPoller.handleUpdate({
      callback_query: {
        id: 'cb-pre',
        from: { id: 40774881 },
        message: { chat: { id: 40774881 }, message_id: 10 },
        data: 'lg:pre:0',
      },
    });
    assert.strictEqual(edits.length, 1);

    const base = `http://127.0.0.1:${port}`;
    const st1 = await fetch(`${base}/api/state`).then((r) => r.json());
    assert.strictEqual(st1.data.competitionFilter.enabled, true);
    const visibleComps = st1.data.events.map((e) => e.competition_name);
    assert(visibleComps.includes('England Premier League'));
    assert(visibleComps.includes('Germany Bundesliga'));
    assert(!visibleComps.includes('Jamaica National Premier League (Digicel League)'));
    assert(!visibleComps.includes('UEFA Champions League'));

    // 3. Desmarcar Germany Bundesliga via callback lg:t:...
    const gerToggleBtn = allButtons.find((b) => b.text.includes('Germany Bundesliga'));
    assert(gerToggleBtn, 'Debe haber botón para Germany Bundesliga');
    await app.tgPoller.handleUpdate({
      callback_query: {
        id: 'cb-tog',
        from: { id: 40774881 },
        message: { chat: { id: 40774881 }, message_id: 10 },
        data: gerToggleBtn.callback_data,
      },
    });

    const st2 = await fetch(`${base}/api/state`).then((r) => r.json());
    const visible2 = st2.data.events.map((e) => e.event_id);
    assert(visible2.includes('eng-1'));
    assert(!visible2.includes('ger-1'), 'Germany Bundesliga desmarcada no debe mostrarse');

    // 4. Estrategia AUTO no debe entrar en liga no marcada (jam-1), pero marcar My S. sí lo hace visible
    const preTradeCount = app.engine.trades.filter((t) => t.eventId === 'jam-1').length;
    assert.strictEqual(preTradeCount, 0, 'Motor no debe operar en ligas fuera de checklist');
    await fetch(`${base}/api/my-selections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId: 'jam-1', runner: 'h', selected: true }),
    });
    const st3 = await fetch(`${base}/api/state`).then((r) => r.json());
    assert(st3.data.events.some((e) => e.event_id === 'jam-1'), 'Un evento marcado en My S. sigue visible');

    console.log('✓ Test 5: Checklist Telegram (/ligas), filtrado Mini App y bloqueo en motor OK');
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function testCustomStrategyBuilder() {
  const dir = makeTmpDir();
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ feedMode: 'demo' }));
  const app = createApp({ dataDir: dir });
  const port = await app.start(0);
  try {
    app.demoFeed.stop();
    app.marketStore.clearAll();
    app.engine.trades = [];
    const base = `http://127.0.0.1:${port}`;

    // 1. Crear estrategia personalizada SEMI estilo BFBM
    const created = await fetch(`${base}/api/strategies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'MI SEMI CG TEST',
        family: 'SEMI',
        enabled: true,
        market: {
          phase: 'LIVE',
          liveAfterStartSec: 0,
          statusChangeDelaySec: 0,
          useMinuteFilter: false,
          allowedScores: [],
          minLiquidityUsdt: 5,
          useLeagueFilter: false,
        },
        selection: {
          requireMySelection: true,
          runner: 'ANY_MY_S',
          side: 'MY_S_SIDE',
          triggerMode: 'NOT_WINNING',
          minOdds: 2.5,
          maxOdds: 20,
          useBackLayRatio: false,
          checkOpponentOdds: true,
          opponentPriceSide: 'LAY',
          opponentMinOdds: 3.5,
          opponentMaxOdds: 1000,
        },
        staking: {
          mode: 'FIXED',
          fixedAmountUsdt: 2,
          backStakeType: 'STAKE',
        },
        exit: {
          mode: 'HEDGE',
          useMinProfit: false,
          useMaxLoss: true,
          maxLossPct: 40,
          useExitMinuteFilter: false,
          useExitScoreFilter: false,
          worseByTicks: 0,
        },
      }),
    }).then((r) => r.json());
    assert.strictEqual(created.ok, true);
    const sid = created.data.id;

    // 2. Duplicar y eliminar verificando persistencia de borrado
    const dup = await fetch(`${base}/api/strategies/${sid}/duplicate`, { method: 'POST', body: '{}' }).then((r) => r.json());
    assert.strictEqual(dup.ok, true);
    assert(dup.data.id !== sid);
    const del = await fetch(`${base}/api/strategies/${dup.data.id}`, { method: 'DELETE' }).then((r) => r.json());
    assert.strictEqual(del.ok, true);

    // Borrar también una de ejemplo y comprobar que no reaparece al recargar desde StorageService
    const delEx = await fetch(`${base}/api/strategies/semi-lh-pre`, { method: 'DELETE' }).then((r) => r.json());
    assert.strictEqual(delEx.ok, true);
    const reloaded = app.storage.loadStrategies(DEFAULT_STRATEGIES);
    assert(!reloaded.some((x) => x.id === 'semi-lh-pre'), 'Estrategia borrada no debe reaparecer');
    assert(reloaded.some((x) => x.id === sid), 'Estrategia personalizada debe persistir');

    // 3. Partido SIN reloj de minuto (useMinuteFilter=false) con rival LAY < 3.5 -> debe bloquearse
    const ev = pushMatch(app.marketStore, {
      id: 'cg-test-1', comp: 'Spain La Liga', home: 'Getafe', away: 'Sevilla',
      ir: 'in_running', min: 10, score: [0, 0],
      hBack: 3.1, hLay: 3.2, dBack: 3.2, dLay: 3.3, aBack: 2.8, aLay: 2.9,
    });
    ev.liveTime = { period: null, minute: null };
    ev.lastStatusChangeTs = 0;
    ev.inRunningSinceTs = 0;

    await fetch(`${base}/api/my-selections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId: 'cg-test-1', runner: 'h', selected: true, mode: 'BACK' }),
    });
    assert.strictEqual(
      app.engine.trades.filter((t) => t.strategyId === sid).length,
      0,
      'Debe bloquear porque LAY rival (2.9) < 3.5'
    );

    // 4. Rival sube LAY a 3.8 (>= 3.5) -> debe disparar BACK h @3.1 sin reloj de minuto
    app.marketStore.applyOffer({
      sport: 'fb', event_id: 'cg-test-1', bet_type: 'against,a', market_type: 'wdw', in_running: true,
      price_list: [{ effective: { price: layToAgainst(3.8), min: ['USDT', 1], max: ['USDT', 100] }, updated_ts: Math.floor(Date.now() / 1000) }],
    });
    const t = app.engine.trades.find((x) => x.strategyId === sid && x.eventId === 'cg-test-1');
    assert(t && t.side === 'BACK' && t.runner === 'h' && t.odds === 3.1 && t.stakeUsdt === 2, 'Debe entrar BACK h usando My S. mode');

    // 5. Cuota Lay de Getafe sube a 6.4 -> pérdida igualada ~ -1.03 (-51.5% <= -40%) -> Stop-Loss HEDGE
    app.marketStore.applyOffer({
      sport: 'fb', event_id: 'cg-test-1', bet_type: 'against,h', market_type: 'wdw', in_running: true,
      price_list: [{ effective: { price: layToAgainst(6.4), min: ['USDT', 1], max: ['USDT', 100] }, updated_ts: Math.floor(Date.now() / 1000) }],
    });
    assert(t.exitBet && t.exitBet.mode === 'HEDGE' && t.exitBet.hedgeEqualPL <= -0.8, 'Stop-Loss debe cerrar en HEDGE');

    console.log('✓ Test 6: Constructor BFBM (crear/duplicar/borrar, My S. B/L, rival, sin reloj y Stop-Loss) OK');
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

(async () => {
  await testOddsAndExits();
  await testAutoAndSemiFamilies();
  await testServerApi();
  testCloudflareTunnelParser();
  await testTelegramCompetitionChecklist();
  await testCustomStrategyBuilder();
  console.log('\nTODAS LAS PRUEBAS PASARON.');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
