const TOP5_LEAGUE_KEYWORDS = [
  'england premier league',
  'english premier league',
  'spain la liga',
  'italy serie a',
  'germany bundesliga',
  'france ligue 1',
];

const OPEN_DOMESTIC_KEYWORDS = [
  'england premier league',
  'english premier league',
  'germany bundesliga',
  'france ligue 1',
  'eredivisie',
  'scotland premier league',
  'scottish premiership',
  'portugal primeira liga',
  'denmark superliga',
  'sweden allsvenskan',
  'allsvenskan',
  'norway eliteserien',
  'eliteserien',
  'belgium 1st division a',
  'first division a',
  'switzerland super league',
  'swiss super league',
  'greece super league',
  'greek super league',
];

const EXCLUDED_COMP_KEYWORDS = [
  'cup',
  'copa',
  'pokal',
  'taca',
  'coupe',
  'trophy',
  'shield',
  'champions league',
  'europa',
  'conference',
  'nations league',
  'qualifiers',
  'friendly',
  'women',
  'swpl',
  'bundesliga 2',
  'super league 2',
  'league 2',
  'premier league 2',
  'u19',
  'u20',
  'u21',
  'u23',
  'reserve',
  'reserves',
];

function isPresetTopOrOpenLeague(compName) {
  const low = String(compName || '').toLowerCase();
  if (!low) return false;
  if (EXCLUDED_COMP_KEYWORDS.some((k) => low.includes(k))) return false;
  return TOP5_LEAGUE_KEYWORDS.some((k) => low.includes(k)) || OPEN_DOMESTIC_KEYWORDS.some((k) => low.includes(k));
}

const LAY_HOME_EXIT_SCORES = ['0-0', '1-1', '2-2', '3-3', '0-1', '0-2', '0-3', '1-2', '1-3', '2-3'];
const LAY_AWAY_EXIT_SCORES = ['0-0', '1-1', '2-2', '3-3', '1-0', '2-0', '3-0', '2-1', '3-1', '3-2'];

function makeBaseStrategy(overrides = {}) {
  const base = {
    id: overrides.id,
    name: overrides.name,
    family: overrides.family || 'SEMI', // 'AUTO' | 'SEMI' | 'MANUAL'
    enabled: overrides.enabled !== false,
    description: overrides.description || '',
    // Phase 1: Safety (§9.1.7)
    safety: {
      maxBetsPerRunner: 1,
      maxBetsPerMarket: 2,
      maxBetLiabilityUsdt: 50,
      maxOpenExposureUsdt: 50,
      favoriteBy: 'CHANCE', // 'CHANCE' | 'BACK' | 'LAY' | 'POSITION'
      usePreMatchFavorite: false,
    },
    // Phase 3: Market conditions (BFBM §14.1)
    market: {
      phase: 'LIVE', // 'PRE' | 'LIVE' | 'PRE_AND_LIVE'
      preStartBeforeSec: 300, // 5m antes (TimeToBet §14.1.10)
      preStopBeforeSec: 5,    // 5s antes
      liveAfterStartSec: 15,  // espera tras In-Play
      maxInPlayDurationMin: 0, // 0 = sin límite de reloj real en vivo
      useMinuteFilter: true,   // Football - Match minute (§14.1.26)
      minuteMin: 1,
      minuteMax: 80,
      statusChangeDelaySec: 15, // Market status change delay (§14.1.57)
      allowedScores: [],        // BetWhenScore (§14.1.20)
      maxOpponentRedCards: 0,   // MatchEvent RedCard (§14.1.37)
      maxOwnRedCards: 1,
      maxHomeGoals: null,       // MatchEvent Goal Home <= N
      maxAwayGoals: null,       // MatchEvent Goal Away <= N
      checkPreMatchPrice: false, // MinMaxPrice from before in-play (§14.1.8)
      preMatchTarget: 'BET_RUNNER', // 'BET_RUNNER' | 'h' | 'a' | 'FAV_1'
      preMatchPriceSide: 'BACK',    // 'BACK' | 'LAY'
      preMatchMinOdds: 1.30,
      preMatchMaxOdds: 1.70,
      useOuConfirm: true,        // Confirmar gol con Under 0.5/1.5 (anti-VAR / aperturas fantasma)
      ouConfirmLines: [0.5, 1.5],
      ouUnknownPolicy: 'ALLOW',  // 'ALLOW' | 'BLOCK' si el mercado Under nunca se vio
      useOverroundFilter: false, // Overrounds (§14.1.9)
      minBackOverround: 100,
      maxBackOverround: 120,
      minLayOverround: 80,
      maxLayOverround: 100,
      useLeagueFilter: false,
      allowCompKeywords: [...OPEN_DOMESTIC_KEYWORDS],
      excludeCompKeywords: [...EXCLUDED_COMP_KEYWORDS],
      minLiquidityUsdt: 15,     // Liquidez real mínima disponible en libro del runner
      minMarketLiquidityUsdt: 0, // Liquidez total mínima del mercado 1X2
      onlyIfStrategyHasBetsId: '', // OnlyIfStrategyHasBets (§14.1.17)
      blockIfStrategyHasBetsId: '',
    },
    // Phase 4: Selection conditions (BFBM §14.2)
    selection: {
      requireMySelection: false, // SelectionsFilter My S. (§14.2.5 / §14.2.19)
      runner: 'h',               // 'h' | 'a' | 'd' | 'ANY_MY_S' | 'FAV_1' | 'UND_1'
      side: 'LAY',               // 'BACK' | 'LAY' | 'MY_S_SIDE'
      triggerMode: 'NORMAL',     // 'NORMAL' | 'LEADING_BY_1' | 'LEADING_BY_2' | 'ANY_LEADING' | 'NOT_WINNING' | 'UNDERDOG_1DOWN' | 'TRAILING_ANY' | 'DRAWING'
      minOdds: 1.15,             // MinMaxSelectionPrice (§14.2.13)
      maxOdds: 1.46,
      useBackLayRatio: true,     // BackLayRatio (§14.2.12)
      maxBackLayRatioPct: 18,
      checkOpponentOdds: false,  // BetIfSpecificSelectionInRange (cuota del rival en 1X2)
      opponentPriceSide: 'LAY',  // 'LAY' | 'BACK'
      opponentMinOdds: 3.55,
      opponentMaxOdds: 1000,
      confirmCs00Dead: false,    // BetIfSpecificSelectionInRange CS 0-0 (§14.2.17)
    },
    // Phase 5: Price settings (BFBM §14.3)
    price: {
      worseByTicks: 0,
      improveByTicks: 0,
    },
    // Phase 6: Staking (BFBM §14.4)
    staking: {
      mode: 'FIXED',             // 'FIXED' | 'PERCENT_BANK'
      fixedAmountUsdt: 1,
      initialBankUsdt: 100,
      percentOfBank: 1,
      useRatchet: false,
      maxStakeUsdt: 1,
      useLiabilityForLay: true,  // LiabilityAmountToWin (§14.4.3): 1u = 1 USDT riesgo
      layStakeType: 'LIABILITY', // 'LIABILITY' | 'STAKE'
      backStakeType: 'STAKE',    // 'STAKE' | 'TO_WIN'
      sharedFamilyBank: false,
    },
    // Phase 2: After-bet exit (BFBM §14.5.2)
    exit: {
      mode: 'NONE',              // 'NONE' | 'HEDGE' | 'FREEBET_3D'
      useMinProfit: true,
      minProfitPct: 30,
      useMaxLoss: false,         // Stop-Loss (HedgeOnMaxLoss)
      maxLossPct: 50,
      hedgeBelowOdds: 0,         // Cerrar cuando cuota <= X
      hedgeAboveOdds: 0,         // Cerrar cuando cuota >= X
      freebetMaxMinute: 75,      // Minuto límite para volcar Freebet 3D al favorito; luego Hedge
      useExitMinuteFilter: true,
      useOuConfirm: true,
      minuteMin: 1,
      minuteMax: 120,
      worseByTicks: 2,
      useExitScoreFilter: true,
      allowedScores: [...LAY_HOME_EXIT_SCORES],
    },
  };

  return {
    ...base,
    ...overrides,
    safety: { ...base.safety, ...(overrides.safety || {}) },
    market: { ...base.market, ...(overrides.market || {}) },
    selection: { ...base.selection, ...(overrides.selection || {}) },
    price: { ...base.price, ...(overrides.price || {}) },
    staking: { ...base.staking, ...(overrides.staking || {}) },
    exit: { ...base.exit, ...(overrides.exit || {}) },
  };
}

const DEFAULT_STRATEGIES = [
  // ======================== FAMILIA 1: AUTO (100% AUTOMÁTICA) ========================
  makeBaseStrategy({
    id: 'auto-lh-pre',
    name: 'AUTO LH PRE',
    family: 'AUTO',
    enabled: true,
    description: 'Lay automático pre-partido al Local (1.40–1.65) solo en ligas domésticas abiertas.',
    market: {
      ...makeBaseStrategy({}).market,
      phase: 'PRE',
      preStartBeforeSec: 300,
      preStopBeforeSec: 5,
      statusChangeDelaySec: 30,
      useOverroundFilter: true,
      useLeagueFilter: true,
      minLiquidityUsdt: 15,
    },
    selection: {
      ...makeBaseStrategy({}).selection,
      requireMySelection: false,
      runner: 'h',
      side: 'LAY',
      minOdds: 1.40,
      maxOdds: 1.65,
      maxBackLayRatioPct: 15,
    },
  }),

  makeBaseStrategy({
    id: 'auto-la-pre',
    name: 'AUTO LA PRE',
    family: 'AUTO',
    enabled: true,
    description: 'Lay automático pre-partido al Visitante (1.40–1.65) solo en ligas domésticas abiertas.',
    market: {
      ...makeBaseStrategy({}).market,
      phase: 'PRE',
      preStartBeforeSec: 300,
      preStopBeforeSec: 5,
      statusChangeDelaySec: 30,
      useOverroundFilter: true,
      useLeagueFilter: true,
      minLiquidityUsdt: 15,
    },
    selection: {
      ...makeBaseStrategy({}).selection,
      requireMySelection: false,
      runner: 'a',
      side: 'LAY',
      minOdds: 1.40,
      maxOdds: 1.65,
      maxBackLayRatioPct: 15,
    },
  }),

  makeBaseStrategy({
    id: 'auto-lh-live-10',
    name: 'AUTO LH LIVE 1-0',
    family: 'AUTO',
    enabled: true,
    description: 'Lay automático en vivo al favorito Local (pre 1.30–1.70) cuando va ganando 1-0 (min 1–80, 0 rojas rival).',
    market: {
      ...makeBaseStrategy({}).market,
      phase: 'LIVE',
      liveAfterStartSec: 15,
      minuteMin: 1,
      minuteMax: 80,
      statusChangeDelaySec: 15,
      allowedScores: ['1-0'],
      maxOpponentRedCards: 0,
      checkPreMatchPrice: true,
      preMatchMinOdds: 1.30,
      preMatchMaxOdds: 1.70,
      useOverroundFilter: true,
      useLeagueFilter: true,
      minLiquidityUsdt: 15,
    },
    selection: {
      ...makeBaseStrategy({}).selection,
      requireMySelection: false,
      runner: 'h',
      side: 'LAY',
      minOdds: 1.15,
      maxOdds: 1.46,
      maxBackLayRatioPct: 18,
    },
  }),

  makeBaseStrategy({
    id: 'auto-la-live-01',
    name: 'AUTO LA LIVE 0-1',
    family: 'AUTO',
    enabled: true,
    description: 'Lay automático en vivo al favorito Visitante (pre 1.30–1.70) cuando va ganando 0-1 (min 1–80, 0 rojas rival).',
    market: {
      ...makeBaseStrategy({}).market,
      phase: 'LIVE',
      liveAfterStartSec: 15,
      minuteMin: 1,
      minuteMax: 80,
      statusChangeDelaySec: 15,
      allowedScores: ['0-1'],
      maxOpponentRedCards: 0,
      checkPreMatchPrice: true,
      preMatchMinOdds: 1.30,
      preMatchMaxOdds: 1.70,
      useOverroundFilter: true,
      useLeagueFilter: true,
      minLiquidityUsdt: 15,
    },
    selection: {
      ...makeBaseStrategy({}).selection,
      requireMySelection: false,
      runner: 'a',
      side: 'LAY',
      minOdds: 1.15,
      maxOdds: 1.46,
      maxBackLayRatioPct: 18,
    },
  }),

  makeBaseStrategy({
    id: 'auto-3d-lh-freebet',
    name: 'AUTO 3D LH FREEBET',
    family: 'AUTO',
    enabled: false, // Pausada por defecto para comparar puro vs 3D sin duplicar exposición si el usuario prefiere
    description: 'Variante 3D automática: Lay al favorito Local en 1-0 y al empatar/perder (min <=75) vuelca Freebet al Local.',
    market: {
      ...makeBaseStrategy({}).market,
      phase: 'LIVE',
      liveAfterStartSec: 15,
      minuteMin: 1,
      minuteMax: 80,
      statusChangeDelaySec: 15,
      allowedScores: ['1-0'],
      maxOpponentRedCards: 0,
      checkPreMatchPrice: true,
      preMatchMinOdds: 1.30,
      preMatchMaxOdds: 1.70,
      useOverroundFilter: true,
      useLeagueFilter: true,
      minLiquidityUsdt: 15,
    },
    selection: {
      ...makeBaseStrategy({}).selection,
      requireMySelection: false,
      runner: 'h',
      side: 'LAY',
      minOdds: 1.15,
      maxOdds: 1.46,
      maxBackLayRatioPct: 18,
    },
    exit: {
      mode: 'FREEBET_3D',
      minProfitPct: 30,
      hedgeBelowOdds: 0,
      freebetMaxMinute: 75,
      minuteMin: 1,
      minuteMax: 120,
      worseByTicks: 2,
      allowedScores: [...LAY_HOME_EXIT_SCORES],
    },
  }),

  makeBaseStrategy({
    id: 'auto-3d-la-freebet',
    name: 'AUTO 3D LA FREEBET',
    family: 'AUTO',
    enabled: false,
    description: 'Variante 3D automática: Lay al favorito Visitante en 0-1 y al empatar/perder (min <=75) vuelca Freebet al Visitante.',
    market: {
      ...makeBaseStrategy({}).market,
      phase: 'LIVE',
      liveAfterStartSec: 15,
      minuteMin: 1,
      minuteMax: 80,
      statusChangeDelaySec: 15,
      allowedScores: ['0-1'],
      maxOpponentRedCards: 0,
      checkPreMatchPrice: true,
      preMatchMinOdds: 1.30,
      preMatchMaxOdds: 1.70,
      useOverroundFilter: true,
      useLeagueFilter: true,
      minLiquidityUsdt: 15,
    },
    selection: {
      ...makeBaseStrategy({}).selection,
      requireMySelection: false,
      runner: 'a',
      side: 'LAY',
      minOdds: 1.15,
      maxOdds: 1.46,
      maxBackLayRatioPct: 18,
    },
    exit: {
      mode: 'FREEBET_3D',
      minProfitPct: 30,
      hedgeBelowOdds: 0,
      freebetMaxMinute: 75,
      minuteMin: 1,
      minuteMax: 120,
      worseByTicks: 2,
      allowedScores: [...LAY_AWAY_EXIT_SCORES],
    },
  }),

  // ======================== FAMILIA 2: SEMI (CADENA DE 4 ESLABONES + 3D OPCIONALES) ========================
  makeBaseStrategy({
    id: 'semi-bh-pre',
    name: 'SEMI BH PRE',
    family: 'SEMI',
    enabled: true,
    description: 'Cadena SEMI Local (1/4): Back pre-partido (1.25–20) al Local (1) marcado en ⭐ My S. Activa SEMI LA PRE.',
    market: {
      ...makeBaseStrategy({}).market,
      phase: 'PRE',
      preStartBeforeSec: 300,
      preStopBeforeSec: 5,
      statusChangeDelaySec: 15,
      useOverroundFilter: false,
      useLeagueFilter: false,
      minLiquidityUsdt: 5,
      onlyIfStrategyHasBetsId: '',
    },
    selection: {
      ...makeBaseStrategy({}).selection,
      requireMySelection: true,
      runner: 'h',
      side: 'BACK',
      triggerMode: 'NORMAL',
      minOdds: 1.25,
      maxOdds: 20,
      maxBackLayRatioPct: 18,
    },
    staking: {
      ...makeBaseStrategy({}).staking,
      fixedAmountUsdt: 1,
      useLiabilityForLay: false,
      backStakeType: 'STAKE',
    },
  }),

  makeBaseStrategy({
    id: 'semi-ba-pre',
    name: 'SEMI BA PRE',
    family: 'SEMI',
    enabled: true,
    description: 'Cadena SEMI Visitante (1/4): Back pre-partido (1.25–20) al Visitante (2) marcado en ⭐ My S. Activa SEMI LH PRE.',
    market: {
      ...makeBaseStrategy({}).market,
      phase: 'PRE',
      preStartBeforeSec: 300,
      preStopBeforeSec: 5,
      statusChangeDelaySec: 15,
      useOverroundFilter: false,
      useLeagueFilter: false,
      minLiquidityUsdt: 5,
      onlyIfStrategyHasBetsId: '',
    },
    selection: {
      ...makeBaseStrategy({}).selection,
      requireMySelection: true,
      runner: 'a',
      side: 'BACK',
      triggerMode: 'NORMAL',
      minOdds: 1.25,
      maxOdds: 20,
      maxBackLayRatioPct: 18,
    },
    staking: {
      ...makeBaseStrategy({}).staking,
      fixedAmountUsdt: 1,
      useLiabilityForLay: false,
      backStakeType: 'STAKE',
    },
  }),

  makeBaseStrategy({
    id: 'semi-la-pre',
    name: 'SEMI LA PRE',
    family: 'SEMI',
    enabled: true,
    description: 'Cadena SEMI Local (2/4): Lay pre-partido al Visitante (1.01–6.00) si SEMI BH PRE tiene apuesta. Activa SEMI BH LIVE.',
    market: {
      ...makeBaseStrategy({}).market,
      phase: 'PRE',
      preStartBeforeSec: 300,
      preStopBeforeSec: 5,
      statusChangeDelaySec: 15,
      useOverroundFilter: false,
      useLeagueFilter: false,
      minLiquidityUsdt: 5,
      onlyIfStrategyHasBetsId: 'semi-bh-pre',
    },
    selection: {
      ...makeBaseStrategy({}).selection,
      requireMySelection: false,
      runner: 'a',
      side: 'LAY',
      triggerMode: 'NORMAL',
      minOdds: 1.01,
      maxOdds: 6.0,
      maxBackLayRatioPct: 18,
    },
    staking: {
      ...makeBaseStrategy({}).staking,
      fixedAmountUsdt: 1,
      useLiabilityForLay: true,
      layStakeType: 'LIABILITY',
    },
  }),

  makeBaseStrategy({
    id: 'semi-lh-pre',
    name: 'SEMI LH PRE',
    family: 'SEMI',
    enabled: true,
    description: 'Cadena SEMI Visitante (2/4): Lay pre-partido al Local (1.01–6.00) si SEMI BA PRE tiene apuesta. Activa SEMI BA LIVE.',
    market: {
      ...makeBaseStrategy({}).market,
      phase: 'PRE',
      preStartBeforeSec: 300,
      preStopBeforeSec: 5,
      statusChangeDelaySec: 15,
      useOverroundFilter: false,
      useLeagueFilter: false,
      minLiquidityUsdt: 5,
      onlyIfStrategyHasBetsId: 'semi-ba-pre',
    },
    selection: {
      ...makeBaseStrategy({}).selection,
      requireMySelection: false,
      runner: 'h',
      side: 'LAY',
      triggerMode: 'NORMAL',
      minOdds: 1.01,
      maxOdds: 6.0,
      maxBackLayRatioPct: 18,
    },
    staking: {
      ...makeBaseStrategy({}).staking,
      fixedAmountUsdt: 1,
      useLiabilityForLay: true,
      layStakeType: 'LIABILITY',
    },
  }),

  makeBaseStrategy({
    id: 'semi-bh-underdog-01',
    name: 'SEMI BH LIVE',
    family: 'SEMI',
    enabled: true,
    description: 'Cadena SEMI Local (3/4): Back en vivo al Local (2.00–100) con 0-1 o 0-2 si SEMI LA PRE apostó. Activa SEMI LA LIVE.',
    market: {
      ...makeBaseStrategy({}).market,
      phase: 'LIVE',
      liveAfterStartSec: 10,
      minuteMin: 1,
      minuteMax: 85,
      statusChangeDelaySec: 15,
      allowedScores: ['0-1', '0-2'],
      maxOpponentRedCards: 1,
      maxOwnRedCards: 0,
      useOverroundFilter: false,
      useLeagueFilter: false,
      minLiquidityUsdt: 5,
      onlyIfStrategyHasBetsId: 'semi-la-pre',
    },
    selection: {
      ...makeBaseStrategy({}).selection,
      requireMySelection: false,
      runner: 'h',
      side: 'BACK',
      triggerMode: 'NORMAL',
      minOdds: 2.0,
      maxOdds: 100,
      maxBackLayRatioPct: 20,
    },
    staking: {
      ...makeBaseStrategy({}).staking,
      fixedAmountUsdt: 1,
      useLiabilityForLay: false,
      backStakeType: 'STAKE',
    },
    exit: {
      mode: 'NONE',
      minProfitPct: 0,
      hedgeBelowOdds: 3.5,
      freebetMaxMinute: 75,
      minuteMin: 1,
      minuteMax: 120,
      worseByTicks: 2,
      allowedScores: ['1-1', '2-2', '1-0', '2-0', '2-1', '3-1', '3-2'],
    },
  }),

  makeBaseStrategy({
    id: 'semi-ba-underdog-10',
    name: 'SEMI BA LIVE',
    family: 'SEMI',
    enabled: true,
    description: 'Cadena SEMI Visitante (3/4): Back en vivo al Visitante (2.00–100) con 1-0 o 2-0 si SEMI LH PRE apostó. Activa SEMI LH LIVE.',
    market: {
      ...makeBaseStrategy({}).market,
      phase: 'LIVE',
      liveAfterStartSec: 10,
      minuteMin: 1,
      minuteMax: 85,
      statusChangeDelaySec: 15,
      allowedScores: ['1-0', '2-0'],
      maxOpponentRedCards: 1,
      maxOwnRedCards: 0,
      useOverroundFilter: false,
      useLeagueFilter: false,
      minLiquidityUsdt: 5,
      onlyIfStrategyHasBetsId: 'semi-lh-pre',
    },
    selection: {
      ...makeBaseStrategy({}).selection,
      requireMySelection: false,
      runner: 'a',
      side: 'BACK',
      triggerMode: 'NORMAL',
      minOdds: 2.0,
      maxOdds: 100,
      maxBackLayRatioPct: 20,
    },
    staking: {
      ...makeBaseStrategy({}).staking,
      fixedAmountUsdt: 1,
      useLiabilityForLay: false,
      backStakeType: 'STAKE',
    },
    exit: {
      mode: 'NONE',
      minProfitPct: 0,
      hedgeBelowOdds: 3.5,
      freebetMaxMinute: 75,
      minuteMin: 1,
      minuteMax: 120,
      worseByTicks: 2,
      allowedScores: ['1-1', '2-2', '0-1', '0-2', '1-2', '1-3', '2-3'],
    },
  }),

  makeBaseStrategy({
    id: 'semi-la-live-01',
    name: 'SEMI LA LIVE',
    family: 'SEMI',
    enabled: true,
    description: 'Cadena SEMI Local (4/4): Lay en vivo al Visitante (1.01–3.50) con 0-1 o 0-2 si SEMI BH LIVE tiene apuesta.',
    market: {
      ...makeBaseStrategy({}).market,
      phase: 'LIVE',
      liveAfterStartSec: 10,
      minuteMin: 1,
      minuteMax: 85,
      statusChangeDelaySec: 15,
      allowedScores: ['0-1', '0-2'],
      maxOpponentRedCards: 0,
      maxOwnRedCards: 1,
      checkPreMatchPrice: false,
      useOverroundFilter: false,
      useLeagueFilter: false,
      minLiquidityUsdt: 5,
      onlyIfStrategyHasBetsId: 'semi-bh-underdog-01',
    },
    selection: {
      ...makeBaseStrategy({}).selection,
      requireMySelection: false,
      runner: 'a',
      side: 'LAY',
      triggerMode: 'NORMAL',
      minOdds: 1.01,
      maxOdds: 3.5,
      maxBackLayRatioPct: 20,
    },
    staking: {
      ...makeBaseStrategy({}).staking,
      fixedAmountUsdt: 1,
      useLiabilityForLay: true,
      layStakeType: 'LIABILITY',
    },
  }),

  makeBaseStrategy({
    id: 'semi-lh-live-10',
    name: 'SEMI LH LIVE',
    family: 'SEMI',
    enabled: true,
    description: 'Cadena SEMI Visitante (4/4): Lay en vivo al Local (1.01–3.50) con 1-0 o 2-0 si SEMI BA LIVE tiene apuesta.',
    market: {
      ...makeBaseStrategy({}).market,
      phase: 'LIVE',
      liveAfterStartSec: 10,
      minuteMin: 1,
      minuteMax: 85,
      statusChangeDelaySec: 15,
      allowedScores: ['1-0', '2-0'],
      maxOpponentRedCards: 0,
      maxOwnRedCards: 1,
      checkPreMatchPrice: false,
      useOverroundFilter: false,
      useLeagueFilter: false,
      minLiquidityUsdt: 5,
      onlyIfStrategyHasBetsId: 'semi-ba-underdog-10',
    },
    selection: {
      ...makeBaseStrategy({}).selection,
      requireMySelection: false,
      runner: 'h',
      side: 'LAY',
      triggerMode: 'NORMAL',
      minOdds: 1.01,
      maxOdds: 3.5,
      maxBackLayRatioPct: 20,
    },
    staking: {
      ...makeBaseStrategy({}).staking,
      fixedAmountUsdt: 1,
      useLiabilityForLay: true,
      layStakeType: 'LIABILITY',
    },
  }),

  makeBaseStrategy({
    id: 'semi-3d-lh-freebet',
    name: 'SEMI 3D LH FREEBET',
    family: 'SEMI',
    enabled: false,
    description: 'Semiautomática 3D: Lay al Local (1) en My S. con 1-0 y Freebet al Local si empatan/remontan (min <=75).',
    market: {
      ...makeBaseStrategy({}).market,
      phase: 'LIVE',
      liveAfterStartSec: 15,
      minuteMin: 1,
      minuteMax: 80,
      statusChangeDelaySec: 15,
      allowedScores: ['1-0'],
      maxOpponentRedCards: 0,
      useOverroundFilter: false,
      useLeagueFilter: false,
      minLiquidityUsdt: 10,
    },
    selection: {
      ...makeBaseStrategy({}).selection,
      requireMySelection: true,
      runner: 'h',
      side: 'LAY',
      triggerMode: 'NORMAL',
      minOdds: 1.14,
      maxOdds: 1.50,
      maxBackLayRatioPct: 18,
    },
    exit: {
      mode: 'FREEBET_3D',
      minProfitPct: 30,
      hedgeBelowOdds: 0,
      freebetMaxMinute: 75,
      minuteMin: 1,
      minuteMax: 120,
      worseByTicks: 2,
      allowedScores: [...LAY_HOME_EXIT_SCORES],
    },
  }),

  makeBaseStrategy({
    id: 'semi-3d-la-freebet',
    name: 'SEMI 3D LA FREEBET',
    family: 'SEMI',
    enabled: false,
    description: 'Semiautomática 3D: Lay al Visitante (2) en My S. con 0-1 y Freebet al Visitante si empatan/remontan (min <=75).',
    market: {
      ...makeBaseStrategy({}).market,
      phase: 'LIVE',
      liveAfterStartSec: 15,
      minuteMin: 1,
      minuteMax: 80,
      statusChangeDelaySec: 15,
      allowedScores: ['0-1'],
      maxOpponentRedCards: 0,
      useOverroundFilter: false,
      useLeagueFilter: false,
      minLiquidityUsdt: 10,
    },
    selection: {
      ...makeBaseStrategy({}).selection,
      requireMySelection: true,
      runner: 'a',
      side: 'LAY',
      triggerMode: 'NORMAL',
      minOdds: 1.14,
      maxOdds: 1.50,
      maxBackLayRatioPct: 18,
    },
    exit: {
      mode: 'FREEBET_3D',
      minProfitPct: 30,
      hedgeBelowOdds: 0,
      freebetMaxMinute: 75,
      minuteMin: 1,
      minuteMax: 120,
      worseByTicks: 2,
      allowedScores: [...LAY_AWAY_EXIT_SCORES],
    },
  }),

  // ======================== MANUAL BETS ========================
  makeBaseStrategy({
    id: 'manual-bets',
    name: 'Manual bets',
    family: 'MANUAL',
    enabled: true,
    description: 'Contenedor de apuestas simuladas colocadas manualmente desde la tabla de cuotas.',
  }),
];

module.exports = {
  TOP5_LEAGUE_KEYWORDS,
  OPEN_DOMESTIC_KEYWORDS,
  EXCLUDED_COMP_KEYWORDS,
  isPresetTopOrOpenLeague,
  makeBaseStrategy,
  DEFAULT_STRATEGIES,
};
