// Tabla oficial de ticks de MagicMarkets / Betfair (Manual BFBM p. 455 & MagicMarkets llms-full.txt)
const TICK_BANDS = [
  [1.01, 2, 0.01],
  [2, 3, 0.02],
  [3, 4, 0.05],
  [4, 6, 0.1],
  [6, 10, 0.2],
  [10, 20, 0.5],
  [20, 30, 1],
  [30, 50, 2],
  [50, 100, 5],
  [100, 1000, 10],
];

const LADDER = (() => {
  const list = [];
  for (const [min, max, step] of TICK_BANDS) {
    const steps = Math.round((max - min) / step);
    for (let i = 0; i < steps; i++) {
      list.push(Math.round((min + i * step) * 100) / 100);
    }
  }
  list.push(1000);
  return list;
})();

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const r4 = (n) => Math.round((Number(n) + Number.EPSILON) * 10000) / 10000;

/**
 * Ajusta una cuota decimal al tick válido más cercano según dirección ('nearest' | 'up' | 'down').
 */
function snapToTick(price, direction = 'nearest') {
  const p = Number(price);
  if (!Number.isFinite(p) || p <= 1.01) return 1.01;
  if (p >= 1000) return 1000;

  let lo = 0;
  let hi = LADDER.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (LADDER[mid] === p) return LADDER[mid];
    if (LADDER[mid] < p) lo = mid + 1;
    else hi = mid - 1;
  }
  // hi < p < lo
  if (direction === 'up') return LADDER[Math.min(lo, LADDER.length - 1)];
  if (direction === 'down') return LADDER[Math.max(hi, 0)];
  const lowVal = LADDER[Math.max(hi, 0)];
  const highVal = LADDER[Math.min(lo, LADDER.length - 1)];
  return Math.abs(p - lowVal) <= Math.abs(highVal - p) ? lowVal : highVal;
}

/**
 * Desplaza una cuota N ticks (positivo = cuota mayor, negativo = cuota menor).
 */
function shiftTicks(price, deltaTicks = 0) {
  const snapped = snapToTick(price, 'nearest');
  const idx = LADDER.indexOf(snapped);
  if (idx < 0) return snapped;
  const target = Math.max(0, Math.min(LADDER.length - 1, idx + Math.trunc(deltaTicks)));
  return LADDER[target];
}

/**
 * Convierte cuota decimal de MagicMarkets "against,X" (cuota del evento NO-X) a cuota Lay equivalente de Betfair.
 */
function againstToLay(againstPrice) {
  const a = Number(againstPrice);
  if (!Number.isFinite(a) || a <= 1.0001) return null;
  return r4(a / (a - 1));
}

/**
 * Convierte cuota Lay de Betfair a cuota decimal equivalente en MagicMarkets "against,X".
 */
function layToAgainst(layPrice) {
  const l = Number(layPrice);
  if (!Number.isFinite(l) || l <= 1.0001) return null;
  return r4(l / (l - 1));
}

/**
 * Ratio porcentual Back/Lay según BFBM §14.2.12: ((Lay / Back) - 1) * 100.
 */
function calcBackLayRatio(backPrice, layPrice) {
  if (!backPrice || !layPrice || backPrice <= 1 || layPrice <= 1) return null;
  return r2(((layPrice / backPrice) - 1) * 100);
}

/**
 * Overround Back y Lay del libro completo (Manual §14.1.9).
 */
function calcOverrounds(runners) {
  let backSum = 0;
  let laySum = 0;
  let validBack = true;
  let validLay = true;
  for (const q of runners) {
    if (q && q.back && q.back > 1) backSum += 100 / q.back;
    else validBack = false;
    if (q && q.lay && q.lay > 1) laySum += 100 / q.lay;
    else validLay = false;
  }
  return {
    backOverround: validBack ? r2(backSum) : null,
    layOverround: validLay ? r2(laySum) : null,
  };
}

/**
 * Calcula la operación de salida (HEDGE o FREEBET_3D) para una posición abierta (0% comisión).
 */
function calcExitTrade(initialBet, runnerQuotes, exitConfig = {}, matchMinute = 0) {
  if (!initialBet || !runnerQuotes) return null;
  const worseByTicks = Number(exitConfig.worseByTicks || 0);
  const freebetMaxMinute = Number(exitConfig.freebetMaxMinute ?? 75);
  const requestedMode = exitConfig.mode || 'HEDGE';
  const effectiveMode =
    requestedMode === 'FREEBET_3D' && matchMinute > freebetMaxMinute ? 'HEDGE' : requestedMode;

  if (initialBet.side === 'LAY') {
    const rawBack = runnerQuotes.back;
    if (!rawBack || rawBack <= 1.01) return null;
    const execBack = worseByTicks > 0 ? shiftTicks(rawBack, -worseByTicks) : rawBack;
    const R = initialBet.liabilityUsdt;
    const L0 = initialBet.odds;
    const W0 = initialBet.potentialProfitUsdt; // R / (L0 - 1)

    const hedgeStake = r2((W0 + R) / execBack);
    const hedgeEqualPL = r2(W0 - hedgeStake);
    const profitPct = W0 > 0 ? r2((hedgeEqualPL / W0) * 100) : 0;

    if (effectiveMode === 'FREEBET_3D') {
      const freeStake = r2(W0);
      return {
        mode: 'FREEBET_3D',
        requestedMode,
        exitSide: 'BACK',
        betType: runnerQuotes.backBetType,
        marketPrice: rawBack,
        execPrice: execBack,
        stakeUsdt: freeStake,
        liabilityUsdt: freeStake,
        availableLiquidityUsdt: runnerQuotes.backMaxUsdt || 0,
        hedgeEqualPL,
        profitPct,
        payoffIfRunnerWins: r2(-R + freeStake * (execBack - 1)),
        payoffIfRunnerLoses: r2(W0 - freeStake),
      };
    }

    return {
      mode: 'HEDGE',
      requestedMode,
      exitSide: 'BACK',
      betType: runnerQuotes.backBetType,
      marketPrice: rawBack,
      execPrice: execBack,
      stakeUsdt: hedgeStake,
      liabilityUsdt: hedgeStake,
      availableLiquidityUsdt: runnerQuotes.backMaxUsdt || 0,
      hedgeEqualPL,
      profitPct,
      payoffIfRunnerWins: hedgeEqualPL,
      payoffIfRunnerLoses: hedgeEqualPL,
    };
  }

  // Initial bet was BACK (ej. Underdog 1-0 abajo)
  const rawLay = runnerQuotes.lay;
  const rawAgainst = runnerQuotes.against;
  if (!rawLay || rawLay <= 1.01) return null;
  const execLay = worseByTicks > 0 ? shiftTicks(rawLay, worseByTicks) : rawLay;
  const execAgainst = layToAgainst(execLay) || rawAgainst;
  const S0 = initialBet.stakeUsdt;
  const B0 = initialBet.odds;
  const W0 = initialBet.potentialProfitUsdt; // S0 * (B0 - 1)

  const hedgeLayStake = (S0 * B0) / execLay;
  const hedgeLiability = r2(hedgeLayStake * (execLay - 1));
  const hedgeEqualPL = r2(hedgeLayStake - S0);
  const profitPct = W0 > 0 ? r2((hedgeEqualPL / W0) * 100) : 0;

  if (effectiveMode === 'FREEBET_3D') {
    const freeLiability = r2(S0 * (execLay - 1));
    return {
      mode: 'FREEBET_3D',
      requestedMode,
      exitSide: 'LAY',
      betType: runnerQuotes.againstBetType,
      marketPrice: rawLay,
      execPrice: execLay,
      againstPrice: execAgainst,
      stakeUsdt: r2(S0),
      liabilityUsdt: freeLiability,
      availableLiquidityUsdt: runnerQuotes.againstMaxUsdt || 0,
      hedgeEqualPL,
      profitPct,
      payoffIfRunnerWins: r2(W0 - freeLiability),
      payoffIfRunnerLoses: 0,
    };
  }

  return {
    mode: 'HEDGE',
    requestedMode,
    exitSide: 'LAY',
    betType: runnerQuotes.againstBetType,
    marketPrice: rawLay,
    execPrice: execLay,
    againstPrice: execAgainst,
    stakeUsdt: r2(hedgeLayStake),
    liabilityUsdt: hedgeLiability,
    availableLiquidityUsdt: runnerQuotes.againstMaxUsdt || 0,
    hedgeEqualPL,
    profitPct,
    payoffIfRunnerWins: hedgeEqualPL,
    payoffIfRunnerLoses: hedgeEqualPL,
  };
}

module.exports = {
  LADDER,
  r2,
  r4,
  snapToTick,
  shiftTicks,
  againstToLay,
  layToAgainst,
  calcBackLayRatio,
  calcOverrounds,
  calcExitTrade,
};
