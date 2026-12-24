const { EventEmitter } = require('events');
const crypto = require('crypto');
const { calcExitTrade, shiftTicks, r2, r4 } = require('../utils/odds');
const { makeBaseStrategy } = require('../config/defaultStrategies');

const LAY_HOME_SAFE_SCORES = new Set(['0-0', '1-1', '2-2', '3-3', '0-1', '0-2', '0-3', '1-2', '1-3', '2-3']);
const LAY_AWAY_SAFE_SCORES = new Set(['0-0', '1-1', '2-2', '3-3', '1-0', '2-0', '3-0', '2-1', '3-1', '3-2']);

class StrategyEngine extends EventEmitter {
  constructor({ marketStore, storage, defaultStrategies, telegram, getSettings, isCompetitionActive = null }) {
    super();
    this.store = marketStore;
    this.storage = storage;
    this.telegram = telegram;
    this.getSettings = getSettings;
    this.isCompetitionActive = isCompetitionActive;
    this._defaultStrategies = defaultStrategies || [];

    this.strategies = this.storage.loadStrategies(defaultStrategies);
    this.mySelections = this.storage.loadMySelections(); // { [event_id]: { h: bool, d: bool, a: bool } }
    this.trades = this.storage.loadTrades();
    this.reports = this.storage.loadReports(); // Últimos reportes de evaluación persistentes (§14.8)
    this._lastReportKey = new Map();
    this._reportsSaveTimer = null;
    this._reportsDirty = false;

    this.store.on('eventUpdate', (ev) => this.evaluateEvent(ev));
    this.store.on('eventRemoved', (ev) => {
      const elapsedMin = ev?.start_time ? (Date.now() - Date.parse(ev.start_time)) / 60000 : 0;
      if (ev && ev.ir_status === 'in_running' && ((ev.liveTime?.minute || 0) >= 85 || elapsedMin >= 100)) {
        const open = this.trades.filter((t) => t.status === 'OPEN' && t.eventId === ev.event_id);
        for (const t of open) this.settleTrade(t.id, ev.liveScore);
      }
    });

    this._tickTimer = setInterval(() => this._heartbeatEvaluate(), 5000);
    if (typeof this._tickTimer.unref === 'function') this._tickTimer.unref();
  }

  _heartbeatEvaluate() {
    const now = Date.now();
    for (const ev of this.store.events.values()) {
      if (ev.ir_status === 'in_running') {
        this.evaluateEvent(ev);
      } else if (ev.ir_status === 'pre_event') {
        const startMs = ev.start_time ? Date.parse(ev.start_time) : 0;
        if (ev.registered || (startMs && Math.abs(startMs - now) <= 12 * 60000)) {
          this.evaluateEvent(ev);
        }
      }
    }
  }

  _scheduleReportsSave() {
    this._reportsDirty = true;
    if (this._reportsSaveTimer) return;
    this._reportsSaveTimer = setTimeout(() => {
      this._reportsSaveTimer = null;
      this.flushReports();
    }, 1500);
    if (typeof this._reportsSaveTimer.unref === 'function') this._reportsSaveTimer.unref();
  }

  flushReports() {
    if (this._reportsSaveTimer) {
      clearTimeout(this._reportsSaveTimer);
      this._reportsSaveTimer = null;
    }
    if (this._reportsDirty) {
      this._reportsDirty = false;
      this.storage.saveReports(this.reports);
    }
  }

  stop() {
    if (this._tickTimer) {
      clearInterval(this._tickTimer);
      this._tickTimer = null;
    }
    this.flushReports();
  }

  _logReport(strategy, ev, success, message) {
    const dedupeKey = `${strategy.id}::${ev.event_id}`;
    const last = this._lastReportKey.get(dedupeKey);
    if (last === `${success}:${message}`) return;
    this._lastReportKey.set(dedupeKey, `${success}:${message}`);
    this.reports.unshift({
      ts: new Date().toISOString(),
      strategyId: strategy.id,
      strategyName: strategy.name,
      family: strategy.family,
      eventId: ev.event_id,
      eventName: ev.event_name,
      success,
      message,
    });
    if (this.reports.length > 200) this.reports.length = 200;
    this._scheduleReportsSave();
  }

  getMySelectionMode(eventId, runner) {
    const val = this.mySelections[eventId]?.[runner];
    if (!val) return null;
    if (val === 'BACK' || val === 'LAY') return val;
    return 'ANY';
  }

  isMySelection(eventId, runner) {
    return Boolean(this.mySelections[eventId] && this.mySelections[eventId][runner]);
  }

  setMySelection(eventId, runner, selected, mode = null) {
    if (!['h', 'd', 'a'].includes(runner)) return this.mySelections;
    const cur = this.mySelections[eventId] || { h: false, d: false, a: false };
    if (!selected) {
      cur[runner] = false;
    } else if (mode === 'BACK' || mode === 'LAY') {
      cur[runner] = mode;
    } else {
      cur[runner] = true;
    }
    if (!cur.h && !cur.d && !cur.a) delete this.mySelections[eventId];
    else this.mySelections[eventId] = cur;
    this.storage.saveMySelections(this.mySelections);

    const ev = this.store.events.get(eventId);
    if (ev) this.evaluateEvent(ev);
    this.emit('stateChanged');
    return this.mySelections;
  }

  _resolveFavoriteOrder(ev, safetyCfg = {}) {
    const keys = ['h', 'a', 'd'];
    const by = safetyCfg.favoriteBy || 'CHANCE';
    if (by === 'POSITION') return keys;
    const src = (safetyCfg.usePreMatchFavorite && ev.preMatchBest) ? ev.preMatchBest : ev.quotes;
    const scored = keys.map((k) => {
      const rq = src?.[k] || {};
      const b = Number(rq.back || 0);
      const l = Number(rq.lay || 0);
      let score = -Infinity;
      if (by === 'BACK') {
        score = b > 1 ? -b : -Infinity;
      } else if (by === 'LAY') {
        score = l > 1 ? -l : -Infinity;
      } else {
        if (b > 1 && l > 1) score = 1 / ((b + l) / 2);
        else if (b > 1) score = 1 / b;
        else if (l > 1) score = 1 / l;
      }
      return { k, score };
    });
    const valid = scored.filter((x) => Number.isFinite(x.score));
    if (!valid.length) return keys;
    valid.sort((a, b) => b.score - a.score);
    return valid.map((x) => x.k);
  }

  getPriorityEventIds() {
    const ids = new Set(Object.keys(this.mySelections));
    for (const t of this.trades) {
      if (t.status === 'OPEN') ids.add(t.eventId);
    }
    return ids;
  }

  _getStrategyBank(strat) {
    const sk = strat.staking || {};
    const initial = Number(sk.initialBankUsdt ?? 100);
    const settled = this.trades.filter((t) => {
      if (t.status !== 'SETTLED') return false;
      return sk.sharedFamilyBank ? t.family === strat.family : t.strategyId === strat.id;
    });
    const pl = settled.reduce((a, t) => a + (t.netProfitUsdt || 0), 0);
    return r2(Math.max(1, initial + pl));
  }

  _computeStake(strat, quotes, runner, side) {
    const sk = strat.staking || {};
    let amount = Number(sk.fixedAmountUsdt || 1);
    if (sk.mode === 'PERCENT_BANK') {
      const bank = this._getStrategyBank(strat);
      amount = r2((bank * Number(sk.percentOfBank || 1)) / 100);
      if (sk.useRatchet) {
        amount = Math.max(amount, Number(sk.maxStakeUsdt || amount));
        if (amount > Number(sk.maxStakeUsdt || 0)) {
          sk.maxStakeUsdt = amount;
          this.storage.saveStrategies(this.strategies);
        }
      }
    }
    amount = Math.max(0.1, r2(amount));

    const q = quotes[runner];
    const worseTicks = Number(strat.price?.worseByTicks || 0);
    const improveTicks = Number(strat.price?.improveByTicks || 0);
    const maxBetCap = Number(strat.safety?.maxBetLiabilityUsdt ?? 0);

    if (side === 'LAY') {
      let execLay = q.lay;
      if (worseTicks > 0) execLay = shiftTicks(execLay, worseTicks);
      if (improveTicks > 0) execLay = shiftTicks(execLay, -improveTicks);
      const useLiability = sk.layStakeType
        ? sk.layStakeType === 'LIABILITY'
        : sk.useLiabilityForLay !== false;
      let liabilityUsdt = useLiability ? amount : r2(amount * (execLay - 1));
      if (maxBetCap > 0 && liabilityUsdt > maxBetCap) liabilityUsdt = r2(maxBetCap);
      const stakeUsdt = r2(liabilityUsdt / Math.max(0.01, execLay - 1));
      return {
        odds: execLay,
        againstPrice: q.against,
        betType: q.againstBetType || `against,${runner}`,
        stakeUsdt,
        liabilityUsdt,
        potentialProfitUsdt: stakeUsdt,
        availableLiquidityUsdt: q.againstMaxUsdt || 0,
        requiredLiquidityUsdt: liabilityUsdt,
      };
    }

    let execBack = q.back;
    if (worseTicks > 0) execBack = shiftTicks(execBack, -worseTicks);
    if (improveTicks > 0) execBack = shiftTicks(execBack, improveTicks);
    let stakeUsdt = sk.backStakeType === 'TO_WIN'
      ? r2(amount / Math.max(0.01, execBack - 1))
      : amount;
    if (maxBetCap > 0 && stakeUsdt > maxBetCap) stakeUsdt = r2(maxBetCap);
    return {
      odds: execBack,
      againstPrice: null,
      betType: q.backBetType || `for,${runner}`,
      stakeUsdt,
      liabilityUsdt: stakeUsdt,
      potentialProfitUsdt: r2(stakeUsdt * (execBack - 1)),
      availableLiquidityUsdt: q.backMaxUsdt || 0,
      requiredLiquidityUsdt: stakeUsdt,
    };
  }

  /**
   * Confirmación de gol por mercado Under (anti-VAR / aperturas fantasma).
   * Con N goles: Under L (L<N) debe estar muerta/suspendida/inexistente; Under L (L>N) debe seguir viva.
   */
  _ouConfirm(ev, cfg = {}) {
    const lines = Array.isArray(cfg.ouConfirmLines) && cfg.ouConfirmLines.length ? cfg.ouConfirmLines : [0.5, 1.5];
    const policy = cfg.ouUnknownPolicy === 'BLOCK' ? 'BLOCK' : 'ALLOW';
    const n = Number(ev.liveScore?.[0] || 0) + Number(ev.liveScore?.[1] || 0);
    for (const L of lines) {
      const st = ev.ouState && ev.ouState[String(Number(L).toFixed(1))];
      if (!st || !st.seen) {
        if (policy === 'BLOCK') return { ok: false, reason: `sin mercado Under ${L} para confirmar gol` };
        continue;
      }
      const expectedDead = Number(L) < n;
      if (st.alive && expectedDead) return { ok: false, reason: `Under ${L} sigue vivo con ${n} gol(es): gol no confirmado (VAR/feed)` };
      if (!st.alive && !expectedDead) return { ok: false, reason: `Under ${L} suspendido/retirado con ${n} gol(es): esperando confirmación` };
    }
    return { ok: true };
  }

  _passesLeagueFilter(marketCfg, compName) {
    if (!marketCfg.useLeagueFilter) return true;
    const low = String(compName || '').toLowerCase();
    const excludes = marketCfg.excludeCompKeywords || [];
    if (excludes.some((k) => k && low.includes(String(k).toLowerCase()))) return false;
    const allows = marketCfg.allowCompKeywords || [];
    if (allows.length > 0 && !allows.some((k) => k && low.includes(String(k).toLowerCase()))) return false;
    return true;
  }

  /**
   * Evalúa todas las estrategias para un evento siguiendo estrictamente el orden de 6 fases del Manual BFBM §14:
   * 1. Safety -> 2. After Bet (Exit/Hedge/Freebet) -> 3. Market -> 4. Selection -> 5. Price -> 6. Staking.
   */
  evaluateEvent(ev) {
    if (!ev || !ev.quotes) return;
    const compAllowed = !this.isCompetitionActive || this.isCompetitionActive(ev.competition_name, ev.event_id);
    if (!compAllowed && !this.trades.some((t) => t.status === 'OPEN' && t.eventId === ev.event_id)) {
      return;
    }
    const now = Date.now();
    const scoreStr = `${ev.liveScore[0]}-${ev.liveScore[1]}`;
    const minute = ev.liveTime?.minute;

    for (const strat of this.strategies) {
      if (!strat.enabled || strat.family === 'MANUAL') continue;

      // ---- PHASE 1: SAFETY ----
      const openForStrat = this.trades.filter((t) => t.status === 'OPEN' && t.strategyId === strat.id);
      const openExposure = openForStrat.reduce((a, t) => a + (t.liabilityUsdt || 0), 0);
      if (openExposure >= Number(strat.safety?.maxOpenExposureUsdt ?? 100)) {
        this._logReport(strat, ev, false, 'Safety: exposición abierta máxima alcanzada');
        continue;
      }

      // ---- PHASE 2: AFTER BET (HEDGE / FREEBET 3D) ----
      this._evaluateExits(strat, ev, scoreStr, minute, now);
      if (!compAllowed) continue;

      // ---- PHASE 3: MARKET CONDITIONS ----
      const m = strat.market || {};
      if (!this._passesLeagueFilter(m, ev.competition_name)) {
        continue; // silencioso para no inundar reportes con ligas excluidas
      }

      const delayMs = Number(m.statusChangeDelaySec || 0) * 1000;
      if (delayMs > 0 && now - (ev.lastStatusChangeTs || 0) < delayMs) {
        this._logReport(strat, ev, false, `Market: espera de ${m.statusChangeDelaySec}s tras cambio de estado`);
        continue;
      }

      const phase = m.phase || 'LIVE';
      const inPreWindow = (() => {
        if (ev.ir_status !== 'pre_event') return false;
        const startMs = ev.start_time ? Date.parse(ev.start_time) : 0;
        const secToStart = (startMs - now) / 1000;
        return secToStart <= Number(m.preStartBeforeSec || 300) && secToStart >= Number(m.preStopBeforeSec || 5);
      })();

      if (phase === 'PRE') {
        if (!inPreWindow) continue;
      } else if (phase === 'LIVE' || (phase === 'PRE_AND_LIVE' && ev.ir_status === 'in_running')) {
        if (ev.ir_status !== 'in_running') continue;
        if (now - (ev.inRunningSinceTs || now) < Number(m.liveAfterStartSec || 0) * 1000) continue;
        const maxIpMin = Number(m.maxInPlayDurationMin || 0);
        if (maxIpMin > 0 && ev.inRunningSinceTs && (now - ev.inRunningSinceTs) / 60000 > maxIpMin) continue;
        if (m.useMinuteFilter !== false) {
          if (minute === null || minute === undefined) {
            this._logReport(strat, ev, false, 'Market: sin reloj de minuto en vivo');
            continue;
          }
          if (minute < Number(m.minuteMin ?? 0) || minute > Number(m.minuteMax ?? 90)) continue;
        }
        if (Array.isArray(m.allowedScores) && m.allowedScores.length > 0 && !m.allowedScores.includes(scoreStr)) {
          continue;
        }
      } else if (phase === 'PRE_AND_LIVE') {
        if (!inPreWindow) continue;
      }

      const hg = Number(ev.liveScore[0] || 0);
      const ag = Number(ev.liveScore[1] || 0);
      if (m.maxHomeGoals !== null && m.maxHomeGoals !== undefined && m.maxHomeGoals !== '' && hg > Number(m.maxHomeGoals)) {
        continue;
      }
      if (m.maxAwayGoals !== null && m.maxAwayGoals !== undefined && m.maxAwayGoals !== '' && ag > Number(m.maxAwayGoals)) {
        continue;
      }

      if (ev.ir_status === 'in_running' && m.useOuConfirm !== false) {
        const c = this._ouConfirm(ev, m);
        if (!c.ok) {
          this._logReport(strat, ev, false, `Market: ${c.reason}`);
          continue;
        }
      }

      if (Number(m.minMarketLiquidityUsdt || 0) > 0 && (ev.quotes.totalLiquidityUsdt || 0) < Number(m.minMarketLiquidityUsdt)) {
        this._logReport(strat, ev, false, `Market: liquidez total $${ev.quotes.totalLiquidityUsdt} < $${m.minMarketLiquidityUsdt}`);
        continue;
      }

      if (m.useOverroundFilter) {
        const bo = ev.quotes.backOverround;
        const lo = ev.quotes.layOverround;
        if (ev.ir_status === 'pre_event') {
          if (bo === null || lo === null || bo < m.minBackOverround || bo > m.maxBackOverround || lo < m.minLayOverround || lo > m.maxLayOverround) {
            this._logReport(strat, ev, false, `Market: Overround fuera de rango (${bo}%/${lo}%)`);
            continue;
          }
        } else {
          const hasAny = bo !== null || lo !== null;
          const boInvalid = bo !== null && (bo < m.minBackOverround || bo > m.maxBackOverround);
          const loInvalid = lo !== null && (lo < m.minLayOverround || lo > m.maxLayOverround);
          if (!hasAny || boInvalid || loInvalid) {
            this._logReport(strat, ev, false, `Market: Overround fuera de rango (${bo ?? 'n/d'}%/${lo ?? 'n/d'}%)`);
            continue;
          }
        }
      }

      if (m.onlyIfStrategyHasBetsId) {
        const has = this.trades.some((t) => t.eventId === ev.event_id && t.strategyId === m.onlyIfStrategyHasBetsId);
        if (!has) continue;
      }
      if (m.blockIfStrategyHasBetsId) {
        const blocked = this.trades.some((t) => t.eventId === ev.event_id && t.strategyId === m.blockIfStrategyHasBetsId);
        if (blocked) continue;
      }

      // ---- PHASE 4: SELECTION CONDITIONS ----
      const sel = strat.selection || {};
      const favOrder = (sel.runner === 'FAV_1' || sel.runner === 'UND_1' || m.preMatchTarget === 'FAV_1')
        ? this._resolveFavoriteOrder(ev, strat.safety)
        : ['h', 'a', 'd'];

      const candidates = sel.runner === 'ANY_MY_S'
        ? ['h', 'd', 'a'].filter((r) => this.isMySelection(ev.event_id, r))
        : sel.runner === 'FAV_1'
          ? [favOrder[0]]
          : sel.runner === 'UND_1'
            ? [favOrder[favOrder.length - 1]]
            : [sel.runner];

      const mktCount = this.trades.filter((t) => t.strategyId === strat.id && t.eventId === ev.event_id).length;
      if (mktCount >= Number(strat.safety?.maxBetsPerMarket || 2)) continue;

      for (const r of candidates) {
        if (!r) continue;
        const myMode = this.getMySelectionMode(ev.event_id, r);
        if (sel.requireMySelection && !myMode) continue;

        let effectiveSide = sel.side || 'LAY';
        if (effectiveSide === 'MY_S_SIDE') {
          if (myMode === 'BACK' || myMode === 'LAY') {
            effectiveSide = myMode;
          } else {
            this._logReport(strat, ev, false, `Selection ${r}: My S. está en modo ANY; elige BACK o LAY en el marcador`);
            continue;
          }
        } else if (sel.requireMySelection && (myMode === 'BACK' || myMode === 'LAY') && myMode !== effectiveSide) {
          continue;
        }

        const runnerCount = this.trades.filter(
          (t) => t.strategyId === strat.id && t.eventId === ev.event_id && t.runner === r
        ).length;
        if (runnerCount >= Number(strat.safety?.maxBetsPerRunner || 1)) continue;

        // Validar trigger según marcador y equipo seleccionado
        const ownGoals = r === 'h' ? hg : r === 'a' ? ag : null;
        const oppGoals = r === 'h' ? ag : r === 'a' ? hg : null;
        const tm = sel.triggerMode || 'NORMAL';
        if (tm === 'LEADING_BY_1') {
          if (r === 'd' || ownGoals !== 1 || oppGoals !== 0) continue;
        } else if (tm === 'LEADING_BY_2') {
          if (r === 'd' || ownGoals - oppGoals < 2) continue;
        } else if (tm === 'ANY_LEADING') {
          if (r === 'd' || ownGoals <= oppGoals) continue;
        } else if (tm === 'NOT_WINNING') {
          if (r === 'd' || ownGoals > oppGoals) continue;
        } else if (tm === 'UNDERDOG_1DOWN') {
          if (r === 'd' || ownGoals !== 0 || oppGoals !== 1) continue;
        } else if (tm === 'TRAILING_ANY') {
          if (r === 'd' || ownGoals >= oppGoals) continue;
        } else if (tm === 'DRAWING') {
          if (hg !== ag) continue;
        }

        // Tarjetas rojas (BFBM §14.1.37)
        const ownReds = r === 'h' ? ev.redCards[0] : r === 'a' ? ev.redCards[1] : 0;
        const oppReds = r === 'h' ? ev.redCards[1] : r === 'a' ? ev.redCards[0] : 0;
        if (oppReds > Number(m.maxOpponentRedCards ?? 99)) {
          this._logReport(strat, ev, false, `Selection ${r}: rojas rival (${oppReds}) > ${m.maxOpponentRedCards}`);
          continue;
        }
        if (ownReds > Number(m.maxOwnRedCards ?? 99)) continue;

        // Pre-match recorded price check (BFBM §14.1.8)
        if (m.checkPreMatchPrice) {
          const targetRunner = m.preMatchTarget === 'FAV_1'
            ? favOrder[0]
            : (m.preMatchTarget === 'h' || m.preMatchTarget === 'a')
              ? m.preMatchTarget
              : r;
          const pre = ev.preMatchBest && ev.preMatchBest[targetRunner];
          const prePrice = pre
            ? (m.preMatchPriceSide === 'LAY' ? (pre.lay || pre.back) : (pre.back || pre.lay))
            : null;
          if (!prePrice || prePrice < Number(m.preMatchMinOdds) || prePrice > Number(m.preMatchMaxOdds)) {
            this._logReport(strat, ev, false, `Market: cuota pre-partido ${targetRunner} (${prePrice || 'n/d'}) fuera de ${m.preMatchMinOdds}-${m.preMatchMaxOdds}`);
            continue;
          }
        }

        const q = ev.quotes[r];
        if (!q) continue;
        const currentPrice = effectiveSide === 'LAY' ? q.lay : q.back;
        if (!currentPrice || currentPrice < Number(sel.minOdds) || currentPrice > Number(sel.maxOdds)) {
          this._logReport(strat, ev, false, `Selection ${r}: cuota ${effectiveSide} (${currentPrice || 'n/d'}) fuera de ${sel.minOdds}-${sel.maxOdds}`);
          continue;
        }

        if (sel.useBackLayRatio !== false) {
          if (q.backLayRatioPct === null || q.backLayRatioPct > Number(sel.maxBackLayRatioPct ?? 25)) {
            this._logReport(strat, ev, false, `Selection ${r}: B/L Ratio ${q.backLayRatioPct}% > ${sel.maxBackLayRatioPct}%`);
            continue;
          }
        }

        // Filtro cuota del rival (BFBM §14.2.17 — estilo CG/PRO)
        if (sel.checkOpponentOdds && (r === 'h' || r === 'a')) {
          const oppKey = r === 'h' ? 'a' : 'h';
          const oppQ = ev.quotes[oppKey];
          const oppPrice = sel.opponentPriceSide === 'BACK' ? oppQ?.back : oppQ?.lay;
          if (!oppPrice || oppPrice < Number(sel.opponentMinOdds ?? 1.01) || oppPrice > Number(sel.opponentMaxOdds ?? 1000)) {
            this._logReport(strat, ev, false, `Selection ${r}: cuota rival ${oppKey} (${oppPrice || 'n/d'}) fuera de ${sel.opponentMinOdds}-${sel.opponentMaxOdds}`);
            continue;
          }
        }

        if (sel.confirmCs00Dead && ev.quotes.cs00Back && ev.quotes.cs00Back < 500) {
          continue;
        }

        // ---- PHASE 5 & 6: PRICE & STAKING ----
        const sized = this._computeStake(strat, ev.quotes, r, effectiveSide);
        if (sized.availableLiquidityUsdt < Math.max(Number(m.minLiquidityUsdt || 0), sized.requiredLiquidityUsdt)) {
          this._logReport(strat, ev, false, `Staking ${r}: liquidez ${sized.availableLiquidityUsdt} USDT insuficiente`);
          continue;
        }

        const trade = {
          id: crypto.randomUUID().slice(0, 8),
          createdAt: new Date().toISOString(),
          strategyId: strat.id,
          strategyName: strat.name,
          family: strat.family,
          eventId: ev.event_id,
          eventName: ev.event_name,
          competitionName: ev.competition_name,
          runner: r,
          runnerLabel: q.label,
          side: effectiveSide,
          betType: sized.betType,
          odds: sized.odds,
          againstPrice: sized.againstPrice,
          stakeUsdt: sized.stakeUsdt,
          liabilityUsdt: sized.liabilityUsdt,
          potentialProfitUsdt: sized.potentialProfitUsdt,
          availableLiquidityUsdt: sized.availableLiquidityUsdt,
          entryScore: scoreStr,
          entryMinute: ev.ir_status === 'in_running' ? (minute ?? 0) : 0,
          entryPhase: ev.ir_status === 'pre_event' ? 'PRE' : 'LIVE',
          simulated: this.getSettings().simulationOnly !== false,
          status: 'OPEN',
          exitBet: null,
          finalScore: null,
          netProfitUsdt: null,
          settledAt: null,
          triggerNote: `${ev.ir_status === 'pre_event' ? 'PRE' : 'LIVE'} ${scoreStr} @${sized.odds} (Liq $${sized.availableLiquidityUsdt})`,
        };

        this.trades.unshift(trade);
        this.storage.saveTrades(this.trades);
        this._logReport(strat, ev, true, `SIMULADA ${trade.side} ${trade.runnerLabel} @${trade.odds} ($${trade.liabilityUsdt} riesgo)`);
        this._notifyTelegram(
          `🟡 <b>[${strat.family}] ${strat.name}</b>\n${ev.event_name} (${ev.competition_name})\n${trade.side} <b>${trade.runnerLabel}</b> @ <b>${trade.odds}</b>\nRiesgo: $${trade.liabilityUsdt} USDT | Marcador: ${scoreStr} (${trade.entryMinute}')`
        );
        this.emit('tradeCreated', trade);
        this.emit('stateChanged');
      }
    }
  }

  _evaluateExits(strat, ev, scoreStr, minute, now) {
    const ex = strat.exit;
    if (!ex || ex.mode === 'NONE') return;
    if (ev.ir_status !== 'in_running') return;
    if (ex.useExitMinuteFilter !== false) {
      if (minute === null || minute === undefined) return;
      if (minute < Number(ex.minuteMin ?? 1) || minute > Number(ex.minuteMax ?? 120)) return;
    }

    const delayMs = Number(strat.market?.statusChangeDelaySec || 15) * 1000;
    if (delayMs > 0 && now - (ev.lastStatusChangeTs || 0) < delayMs) return;

    if (ex.useOuConfirm !== false) {
      const c = this._ouConfirm(ev, strat.market || {});
      if (!c.ok) {
        if (this.trades.some((t) => t.status === 'OPEN' && t.strategyId === strat.id && t.eventId === ev.event_id && !t.exitBet)) {
          this._logReport(strat, ev, false, `Exit: ${c.reason}`);
        }
        return;
      }
    }

    const openTrades = this.trades.filter(
      (t) => t.status === 'OPEN' && t.strategyId === strat.id && t.eventId === ev.event_id && !t.exitBet
    );

    for (const trade of openTrades) {
      const q = ev.quotes[trade.runner];
      let calc = calcExitTrade(trade, q, ex, minute ?? 0);
      if (!calc) continue;

      // Stop-Loss (BFBM HedgeOnMaxLoss): fuerza HEDGE sin depender del filtro de marcador
      let stopLossTriggered = false;
      if (ex.useMaxLoss && Number(ex.maxLossPct || 0) > 0 && trade.liabilityUsdt > 0) {
        const lossLimit = -(trade.liabilityUsdt * Number(ex.maxLossPct)) / 100;
        if (calc.hedgeEqualPL <= lossLimit) {
          calc = calcExitTrade(trade, q, { ...ex, mode: 'HEDGE' }, minute ?? 0) || calc;
          stopLossTriggered = true;
        }
      }

      if (!stopLossTriggered) {
        if (ex.useExitScoreFilter !== false) {
          let scoreAllowed = false;
          if (trade.side === 'LAY') {
            if (strat.selection?.runner === 'ANY_MY_S' && (!ex.allowedScores || ex.allowedScores.length === 0)) {
              scoreAllowed = trade.runner === 'h'
                ? LAY_HOME_SAFE_SCORES.has(scoreStr)
                : LAY_AWAY_SAFE_SCORES.has(scoreStr);
            } else if (strat.selection?.runner === 'ANY_MY_S' && Array.isArray(ex.allowedScores) && ex.allowedScores.length === LAY_HOME_SAFE_SCORES.size) {
              scoreAllowed = trade.runner === 'h'
                ? LAY_HOME_SAFE_SCORES.has(scoreStr)
                : LAY_AWAY_SAFE_SCORES.has(scoreStr);
            } else {
              scoreAllowed = (ex.allowedScores || []).length === 0 || ex.allowedScores.includes(scoreStr);
            }
          } else {
            scoreAllowed = (ex.allowedScores || []).length === 0 || ex.allowedScores.includes(scoreStr);
          }
          if (!scoreAllowed) continue;
        }

        const useMinProf = ex.useMinProfit !== false;
        const minPct = useMinProf ? Number(ex.minProfitPct ?? 0) : 0;
        const belowOdds = Number(ex.hedgeBelowOdds || 0);
        const aboveOdds = Number(ex.hedgeAboveOdds || 0);
        const priceCond =
          (useMinProf && minPct > 0 && calc.profitPct >= minPct) ||
          (belowOdds > 0 && calc.execPrice <= belowOdds) ||
          (aboveOdds > 0 && calc.execPrice >= aboveOdds) ||
          (!useMinProf && belowOdds === 0 && aboveOdds === 0) ||
          (useMinProf && minPct === 0 && belowOdds === 0 && aboveOdds === 0 && calc.profitPct > 0);
        if (!priceCond) continue;
      }

      const reqLiq = calc.exitSide === 'LAY' ? calc.liabilityUsdt : calc.stakeUsdt;
      if (calc.availableLiquidityUsdt < reqLiq) {
        this._logReport(strat, ev, false, `Exit ${calc.mode}: liquidez insuficiente (${calc.availableLiquidityUsdt} < ${reqLiq})`);
        continue;
      }

      trade.exitBet = {
        ...calc,
        score: scoreStr,
        minute,
        createdAt: new Date().toISOString(),
      };
      this.storage.saveTrades(this.trades);
      this._logReport(
        strat,
        ev,
        true,
        `EXIT ${calc.mode} ${calc.exitSide} ${trade.runnerLabel} @${calc.execPrice} (Green=${calc.payoffIfRunnerWins} / ${calc.payoffIfRunnerLoses})`
      );
      this._notifyTelegram(
        `🟢 <b>EXIT ${calc.mode} — ${strat.name}</b>\n${ev.event_name} (${scoreStr}, ${minute}')\n${calc.exitSide} ${trade.runnerLabel} @ <b>${calc.execPrice}</b> ($${calc.stakeUsdt})\nSi gana: $${calc.payoffIfRunnerWins} | Si no: $${calc.payoffIfRunnerLoses}`
      );
      this.emit('tradeUpdated', trade);
      this.emit('stateChanged');
    }
  }

  placeManualBet({ eventId, runner, side, amountUsdt = 1, useLiability = true }) {
    const ev = this.store.events.get(eventId);
    if (!ev) throw new Error('Evento no encontrado');
    const q = ev.quotes[runner];
    if (!q) throw new Error('Selección inválida');

    const amt = Math.max(0.1, r2(Number(amountUsdt || 1)));
    let tradePayload;
    if (side === 'LAY') {
      if (!q.lay || q.lay <= 1.01) throw new Error('Sin cuota Lay disponible');
      const liabilityUsdt = useLiability ? amt : r2(amt * (q.lay - 1));
      const stakeUsdt = r2(liabilityUsdt / (q.lay - 1));
      tradePayload = {
        odds: q.lay,
        againstPrice: q.against,
        betType: q.againstBetType || `against,${runner}`,
        stakeUsdt,
        liabilityUsdt,
        potentialProfitUsdt: stakeUsdt,
        availableLiquidityUsdt: q.againstMaxUsdt || 0,
      };
    } else {
      if (!q.back || q.back <= 1.01) throw new Error('Sin cuota Back disponible');
      tradePayload = {
        odds: q.back,
        againstPrice: null,
        betType: q.backBetType || `for,${runner}`,
        stakeUsdt: amt,
        liabilityUsdt: amt,
        potentialProfitUsdt: r2(amt * (q.back - 1)),
        availableLiquidityUsdt: q.backMaxUsdt || 0,
      };
    }

    const scoreStr = `${ev.liveScore[0]}-${ev.liveScore[1]}`;
    const trade = {
      id: crypto.randomUUID().slice(0, 8),
      createdAt: new Date().toISOString(),
      strategyId: 'manual-bets',
      strategyName: 'Manual bets',
      family: 'MANUAL',
      eventId: ev.event_id,
      eventName: ev.event_name,
      competitionName: ev.competition_name,
      runner,
      runnerLabel: q.label,
      side,
      ...tradePayload,
      entryScore: scoreStr,
      entryMinute: ev.ir_status === 'in_running' ? (ev.liveTime?.minute || 0) : 0,
      entryPhase: ev.ir_status === 'in_running' ? 'LIVE' : 'PRE',
      simulated: true,
      status: 'OPEN',
      exitBet: null,
      finalScore: null,
      netProfitUsdt: null,
      settledAt: null,
      triggerNote: `Manual ${scoreStr} @${tradePayload.odds}`,
    };

    this.trades.unshift(trade);
    this.storage.saveTrades(this.trades);
    this.emit('tradeCreated', trade);
    this.emit('stateChanged');
    return trade;
  }

  manualExitTrade(tradeId, mode = 'HEDGE') {
    const trade = this.trades.find((t) => t.id === tradeId);
    if (!trade || trade.status !== 'OPEN') throw new Error('Operación no abierta');
    if (trade.exitBet) throw new Error('La operación ya tiene salida');
    const ev = this.store.events.get(trade.eventId);
    if (!ev) throw new Error('El evento ya no está en el feed');
    const q = ev.quotes[trade.runner];
    const minute = ev.liveTime?.minute ?? 0;
    const calc = calcExitTrade(trade, q, { mode, worseByTicks: 0, freebetMaxMinute: 120 }, minute);
    if (!calc) throw new Error('Sin cuota contraria disponible para cerrar');

    trade.exitBet = {
      ...calc,
      score: `${ev.liveScore[0]}-${ev.liveScore[1]}`,
      minute,
      createdAt: new Date().toISOString(),
    };
    this.storage.saveTrades(this.trades);
    this.emit('tradeUpdated', trade);
    this.emit('stateChanged');
    return trade;
  }

  settleTrade(tradeId, finalScoreArr) {
    const trade = this.trades.find((t) => t.id === tradeId);
    if (!trade || trade.status === 'SETTLED') return trade;

    const [hg, ag] = finalScoreArr.map((n) => Number(n));
    const winner = hg > ag ? 'h' : ag > hg ? 'a' : 'd';
    const runnerWon = winner === trade.runner;

    let pl = trade.side === 'BACK'
      ? (runnerWon ? trade.potentialProfitUsdt : -trade.stakeUsdt)
      : (runnerWon ? -trade.liabilityUsdt : trade.potentialProfitUsdt);

    if (trade.exitBet) {
      const ex = trade.exitBet;
      if (ex.exitSide === 'BACK') {
        pl += runnerWon ? ex.stakeUsdt * (ex.execPrice - 1) : -ex.stakeUsdt;
      } else {
        pl += runnerWon ? -ex.liabilityUsdt : ex.stakeUsdt;
      }
    }

    trade.finalScore = `${hg}-${ag}`;
    trade.netProfitUsdt = r2(pl);
    trade.status = 'SETTLED';
    trade.settledAt = new Date().toISOString();
    this.storage.saveTrades(this.trades);
    this.emit('tradeUpdated', trade);
    this.emit('stateChanged');
    return trade;
  }

  /**
   * Calcula valoración en vivo (Hedge & Freebet 3D) para posiciones abiertas.
   */
  enrichOpenTrades() {
    return this.trades.map((t) => {
      if (t.status !== 'OPEN') return t;
      const ev = this.store.events.get(t.eventId);
      if (!ev) return t;
      const q = ev.quotes[t.runner];
      const minute = ev.liveTime?.minute ?? 0;
      const hedgePreview = !t.exitBet ? calcExitTrade(t, q, { mode: 'HEDGE', worseByTicks: 0 }, minute) : null;
      const freebetPreview = !t.exitBet
        ? calcExitTrade(t, q, { mode: 'FREEBET_3D', worseByTicks: 0, freebetMaxMinute: 120 }, minute)
        : null;
      return {
        ...t,
        liveScore: `${ev.liveScore[0]}-${ev.liveScore[1]}`,
        liveMinute: minute,
        hedgePreview,
        freebetPreview,
      };
    });
  }

  toggleStrategy(id, enabled) {
    const strat = this.strategies.find((s) => s.id === id);
    if (!strat) throw new Error('Estrategia no encontrada');
    strat.enabled = Boolean(enabled);
    this.storage.saveStrategies(this.strategies);
    this.emit('stateChanged');
    return strat;
  }

  updateStrategy(id, patch) {
    const strat = this.strategies.find((s) => s.id === id);
    if (!strat) throw new Error('Estrategia no encontrada');
    if (patch.name !== undefined) strat.name = String(patch.name).trim() || strat.name;
    if (patch.family === 'AUTO' || patch.family === 'SEMI') strat.family = patch.family;
    if (patch.description !== undefined) strat.description = String(patch.description);
    if (patch.enabled !== undefined) strat.enabled = Boolean(patch.enabled);
    if (patch.safety) Object.assign(strat.safety, patch.safety);
    if (patch.market) Object.assign(strat.market, patch.market);
    if (patch.selection) Object.assign(strat.selection, patch.selection);
    if (patch.price) Object.assign(strat.price, patch.price);
    if (patch.staking) Object.assign(strat.staking, patch.staking);
    if (patch.exit) Object.assign(strat.exit, patch.exit);
    this.storage.saveStrategies(this.strategies);
    this.emit('stateChanged');
    return strat;
  }

  createStrategy(payload = {}) {
    const id = `strat-${crypto.randomBytes(3).toString('hex')}`;
    const family = payload.family === 'AUTO' ? 'AUTO' : 'SEMI';
    const strat = makeBaseStrategy({
      ...payload,
      id,
      family,
      name: String(payload.name || 'Nueva Estrategia').trim(),
      enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : false,
    });
    const manualIdx = this.strategies.findIndex((s) => s.id === 'manual-bets');
    if (manualIdx >= 0) this.strategies.splice(manualIdx, 0, strat);
    else this.strategies.push(strat);
    this.storage.saveStrategies(this.strategies);
    this.emit('stateChanged');
    return strat;
  }

  duplicateStrategy(id) {
    const orig = this.strategies.find((s) => s.id === id);
    if (!orig) throw new Error('Estrategia no encontrada');
    if (orig.family === 'MANUAL') throw new Error('No se puede duplicar el contenedor manual');
    const copy = JSON.parse(JSON.stringify(orig));
    copy.id = `strat-${crypto.randomBytes(3).toString('hex')}`;
    copy.name = `${orig.name} (Copia)`;
    copy.enabled = false;
    const idx = this.strategies.findIndex((s) => s.id === id);
    this.strategies.splice(idx + 1, 0, copy);
    this.storage.saveStrategies(this.strategies);
    this.emit('stateChanged');
    return copy;
  }

  deleteStrategy(id) {
    if (id === 'manual-bets') throw new Error('No se puede eliminar el contenedor Manual bets');
    const idx = this.strategies.findIndex((s) => s.id === id);
    if (idx < 0) throw new Error('Estrategia no encontrada');
    this.strategies.splice(idx, 1);
    this.storage.saveStrategies(this.strategies);
    this.emit('stateChanged');
    return { deletedId: id };
  }

  restoreExampleStrategies() {
    const existingIds = new Set(this.strategies.map((s) => s.id));
    let added = 0;
    const manualIdx = () => this.strategies.findIndex((s) => s.id === 'manual-bets');
    for (const def of this._defaultStrategies) {
      if (existingIds.has(def.id)) continue;
      const cloned = JSON.parse(JSON.stringify(def));
      const mIdx = manualIdx();
      if (mIdx >= 0 && cloned.id !== 'manual-bets') this.strategies.splice(mIdx, 0, cloned);
      else this.strategies.push(cloned);
      added++;
    }
    if (added > 0) {
      this.storage.saveStrategies(this.strategies);
      this.emit('stateChanged');
    }
    return { added, strategies: this.strategies };
  }

  importStrategies(items) {
    if (!Array.isArray(items) || items.length === 0) {
      throw new Error('El archivo no contiene un array válido de estrategias');
    }
    const existingIds = new Set(this.strategies.map((s) => s.id));
    let imported = 0;
    for (const raw of items) {
      if (!raw || raw.family === 'MANUAL' || raw.id === 'manual-bets') continue;
      const nextId = (raw.id && !existingIds.has(raw.id))
        ? String(raw.id)
        : `strat-${crypto.randomBytes(3).toString('hex')}`;
      existingIds.add(nextId);
      const strat = makeBaseStrategy({
        ...raw,
        id: nextId,
        family: raw.family === 'AUTO' ? 'AUTO' : 'SEMI',
        name: String(raw.name || 'Estrategia importada').trim(),
        enabled: false,
      });
      const mIdx = this.strategies.findIndex((s) => s.id === 'manual-bets');
      if (mIdx >= 0) this.strategies.splice(mIdx, 0, strat);
      else this.strategies.push(strat);
      imported++;
    }
    if (imported > 0) {
      this.storage.saveStrategies(this.strategies);
      this.emit('stateChanged');
    }
    return { imported, strategies: this.strategies };
  }

  resetStrategyStats(id) {
    this.trades = this.trades.filter((t) => t.strategyId !== id);
    const strat = this.strategies.find((s) => s.id === id);
    if (strat?.staking) {
      strat.staking.maxStakeUsdt = strat.staking.fixedAmountUsdt || 1;
      this.storage.saveStrategies(this.strategies);
    }
    this.storage.saveTrades(this.trades);
    this.emit('stateChanged');
  }

  bulkToggleStrategies({ family = 'ALL', enabled = true } = {}) {
    for (const strat of this.strategies) {
      if (strat.family === 'MANUAL') continue;
      if (family && family !== 'ALL' && strat.family !== family) continue;
      strat.enabled = Boolean(enabled);
    }
    this.storage.saveStrategies(this.strategies);
    this.emit('stateChanged');
    return this.strategies;
  }

  restoreStrategyDefaults(id) {
    const strat = this.strategies.find((s) => s.id === id);
    if (!strat) throw new Error('Estrategia no encontrada');
    const tpl = this._defaultStrategies.find((d) => d.id === id);
    if (!tpl) throw new Error('Esta estrategia no tiene plantilla de fábrica');
    const cloned = JSON.parse(JSON.stringify(tpl));
    const wasEnabled = strat.enabled;
    strat.name = cloned.name;
    strat.description = cloned.description;
    strat.safety = cloned.safety;
    strat.market = cloned.market;
    strat.selection = cloned.selection;
    strat.price = cloned.price;
    strat.staking = cloned.staking;
    strat.exit = cloned.exit;
    strat.enabled = wasEnabled;
    this.storage.saveStrategies(this.strategies);
    this.emit('stateChanged');
    return strat;
  }

  _notifyTelegram(text) {
    if (!this.getSettings().telegramNotifyBets) return;
    this.telegram.sendMessage(text).catch(() => {});
  }
}

module.exports = { StrategyEngine };
