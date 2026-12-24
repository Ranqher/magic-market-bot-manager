const { EventEmitter } = require('events');
const { againstToLay, calcBackLayRatio, calcOverrounds, r2 } = require('../utils/odds');

function emptyRunner(key, label) {
  return {
    key,
    label,
    back: null,
    backMaxUsdt: 0,
    backBetType: null,
    against: null,
    againstMaxUsdt: 0,
    againstBetType: null,
    lay: null,
    backLayRatioPct: null,
  };
}

class MarketStore extends EventEmitter {
  constructor() {
    super();
    this.events = new Map(); // event_id -> normalized event object
    this.offersByEvent = new Map(); // event_id -> Map<bet_type, offer>
    this.feedStatus = {
      source: 'demo',
      connected: false,
      synced: false,
      sessionId: null,
      registeredCount: 0,
      lastMessageAt: null,
      lastError: null,
    };
  }

  setFeedStatus(patch) {
    Object.assign(this.feedStatus, patch);
    this.emit('status', this.feedStatus);
  }

  clearAll() {
    this.events.clear();
    this.offersByEvent.clear();
    this.emit('cleared');
  }

  upsertEvent(raw) {
    if (!raw || raw.sport !== 'fb' || raw.event_type === 'multirunner') return null;
    const id = raw.event_id;
    let ev = this.events.get(id);
    const now = Date.now();

    if (!ev) {
      ev = {
        event_id: id,
        sport: raw.sport,
        competition_id: raw.competition_id,
        competition_name: raw.competition_name || '',
        competition_country: raw.competition_country || '',
        home: raw.home || 'Home',
        away: raw.away || 'Away',
        event_name: raw.event_name || `${raw.home} vs. ${raw.away}`,
        start_time: raw.start_time,
        ir_status: raw.ir_status || 'pre_event',
        inRunningSinceTs: raw.ir_status === 'in_running' ? now : null,
        lastStatusChangeTs: now,
        liveTime: { period: null, minute: null },
        liveScore: [0, 0],
        redCards: [0, 0],
        preMatchBest: null,
        quotes: {
          h: emptyRunner('h', raw.home || 'Local'),
          d: emptyRunner('d', 'Empate'),
          a: emptyRunner('a', raw.away || 'Visitante'),
          cs00Back: null,
          backOverround: null,
          layOverround: null,
          totalLiquidityUsdt: 0,
        },
        registered: false,
        updatedAt: now,
      };
      this.events.set(id, ev);
    } else {
      const prevIr = ev.ir_status;
      ev.competition_name = raw.competition_name || ev.competition_name;
      ev.competition_country = raw.competition_country || ev.competition_country;
      ev.home = raw.home || ev.home;
      ev.away = raw.away || ev.away;
      ev.event_name = raw.event_name || ev.event_name;
      ev.start_time = raw.start_time || ev.start_time;
      ev.ir_status = raw.ir_status || ev.ir_status;
      ev.quotes.h.label = ev.home;
      ev.quotes.a.label = ev.away;
      if (prevIr !== ev.ir_status) {
        ev.lastStatusChangeTs = now;
        if (ev.ir_status === 'in_running' && !ev.inRunningSinceTs) {
          ev.inRunningSinceTs = now;
        }
      }
      ev.updatedAt = now;
    }

    this.emit('eventUpdate', ev);
    return ev;
  }

  removeEvent(eventId) {
    const ev = this.events.get(eventId);
    if (!ev) return;
    this.events.delete(eventId);
    this.offersByEvent.delete(eventId);
    this.emit('eventRemoved', ev);
  }

  updateEventTime(payload) {
    const ev = this.events.get(payload.event_id);
    if (!ev) return;
    const t = payload.time;
    if (Array.isArray(t) && t.length >= 2) {
      const period = String(t[0] || '').trim().toLowerCase();
      const rawMin = Number(t[1]);
      if (!period) {
        ev.liveTime = { period: null, minute: null };
      } else if (period === 'ht') {
        ev.liveTime = { period: 'ht', minute: 45 };
      } else if (period === '2h') {
        ev.liveTime = { period: '2h', minute: 45 + (Number.isFinite(rawMin) ? rawMin : 0) };
      } else {
        ev.liveTime = { period, minute: Number.isFinite(rawMin) ? rawMin : null };
      }
    } else {
      ev.liveTime = { period: null, minute: null };
    }
    ev.updatedAt = Date.now();
    this.emit('eventUpdate', ev);
  }

  updateEventScore(payload) {
    const ev = this.events.get(payload.event_id);
    if (!ev || !Array.isArray(payload.score)) return;
    const next = [Number(payload.score[0] || 0), Number(payload.score[1] || 0)];
    if (ev.liveScore[0] !== next[0] || ev.liveScore[1] !== next[1]) {
      ev.liveScore = next;
      ev.lastStatusChangeTs = Date.now();
      ev.updatedAt = Date.now();
      this.emit('eventUpdate', ev);
    }
  }

  updateEventRedCards(payload) {
    const ev = this.events.get(payload.event_id);
    if (!ev || !Array.isArray(payload.score)) return;
    const next = [Number(payload.score[0] || 0), Number(payload.score[1] || 0)];
    if (ev.redCards[0] !== next[0] || ev.redCards[1] !== next[1]) {
      ev.redCards = next;
      ev.lastStatusChangeTs = Date.now();
      ev.updatedAt = Date.now();
      this.emit('eventUpdate', ev);
    }
  }

  applyOffer(offer) {
    if (!offer || offer.sport !== 'fb') return;
    const ev = this.events.get(offer.event_id);
    if (!ev) return;

    let map = this.offersByEvent.get(offer.event_id);
    if (!map) {
      map = new Map();
      this.offersByEvent.set(offer.event_id, map);
    }
    map.set(offer.bet_type, offer);
    this._recomputeQuotes(ev, map);
    this.emit('eventUpdate', ev);
  }

  removeOffer(payload) {
    if (!payload || payload.sport !== 'fb') return;
    const ev = this.events.get(payload.event_id);
    const map = this.offersByEvent.get(payload.event_id);
    if (!ev || !map) return;
    map.delete(payload.bet_type);
    this._recomputeQuotes(ev, map);
    this.emit('eventUpdate', ev);
  }

  _recomputeQuotes(ev, map) {
    const pickTop = (betTypes) => {
      for (const bt of betTypes) {
        const off = map.get(bt);
        if (off && Array.isArray(off.price_list) && off.price_list.length > 0) {
          const top = off.price_list[0].effective;
          const totalLiq = off.price_list.reduce((a, l) => a + Number(l.effective?.max?.[1] || 0), 0);
          return {
            betType: bt,
            price: Number(top.price),
            maxUsdt: r2(Number(top.max?.[1] || 0)),
            totalLiqUsdt: r2(totalLiq),
          };
        }
      }
      return null;
    };

    const buildRunner = (key, label, forTypes, againstTypes) => {
      const r = emptyRunner(key, label);
      const fb = pickTop(forTypes);
      const ag = pickTop(againstTypes);
      if (fb) {
        r.back = fb.price;
        r.backMaxUsdt = fb.maxUsdt;
        r.backBetType = fb.betType;
      }
      if (ag) {
        r.against = ag.price;
        r.againstMaxUsdt = ag.maxUsdt;
        r.againstBetType = ag.betType;
        r.lay = againstToLay(ag.price);
      }
      r.backLayRatioPct = calcBackLayRatio(r.back, r.lay);
      return { r, liq: (fb?.totalLiqUsdt || 0) + (ag?.totalLiqUsdt || 0) };
    };

    const hRes = buildRunner('h', ev.home, ['for,h', 'for,win_90,h'], ['against,h', 'for,dc,d,a']);
    const dRes = buildRunner('d', 'Empate', ['for,d'], ['against,d', 'for,dc,h,a']);
    const aRes = buildRunner('a', ev.away, ['for,a', 'for,win_90,a'], ['against,a', 'for,dc,h,d']);
    const cs00 = pickTop(['for,cs,0,0']);

    const { backOverround, layOverround } = calcOverrounds([hRes.r, dRes.r, aRes.r]);
    ev.quotes = {
      h: hRes.r,
      d: dRes.r,
      a: aRes.r,
      cs00Back: cs00 ? cs00.price : null,
      backOverround,
      layOverround,
      totalLiquidityUsdt: r2(hRes.liq + dRes.liq + aRes.liq),
    };

    // Grabar mejor precio pre-partido (BFBM §9.1.7 p.297: mejor overround dentro de últimos 40m antes del inicio)
    if (ev.ir_status === 'pre_event' && backOverround && backOverround >= 100 && backOverround <= 130) {
      const startMs = ev.start_time ? Date.parse(ev.start_time) : 0;
      const minsToStart = startMs ? (startMs - Date.now()) / 60000 : 10;
      if (minsToStart <= 40) {
        const prevDiff = ev.preMatchBest ? Math.abs(ev.preMatchBest.backOverround - 100) : Infinity;
        const currDiff = Math.abs(backOverround - 100);
        if (currDiff <= prevDiff) {
          ev.preMatchBest = {
            h: { back: hRes.r.back, lay: hRes.r.lay },
            d: { back: dRes.r.back, lay: dRes.r.lay },
            a: { back: aRes.r.back, lay: aRes.r.lay },
            backOverround,
            recordedAt: Date.now(),
          };
        }
      }
    }

    // Estado de mercados Under (confirmación de goles / anti-VAR): visto alguna vez + vivo ahora
    if (!ev.ouSeen) ev.ouSeen = {};
    const ouState = {};
    for (const line of ['0.5', '1.5', '2.5']) {
      let alive = false;
      for (const bt of [`for,under,${line}`, `against,under,${line}`]) {
        const off = map.get(bt);
        if (off && Array.isArray(off.price_list) && off.price_list.length > 0) alive = true;
      }
      if (alive) ev.ouSeen[line] = true;
      ouState[line] = { seen: Boolean(ev.ouSeen[line]), alive };
    }
    ev.ouState = ouState;

    // Libro 1X2 suspendido (VAR/gol) -> al reabrir se reinicia el delay de cambio de estado
    if (ev.ir_status === 'in_running') {
      const liq = hRes.liq + dRes.liq + aRes.liq;
      if (liq > 0) {
        if (ev.bookSuspended) ev.lastStatusChangeTs = Date.now();
        ev.bookSuspended = false;
        ev.bookWasOpen = true;
      } else if (ev.bookWasOpen) {
        ev.bookSuspended = true;
      }
    }

    ev.updatedAt = Date.now();
  }

  getAllEvents() {
    return [...this.events.values()].sort((a, b) => {
      if (a.ir_status !== b.ir_status) return a.ir_status === 'in_running' ? -1 : 1;
      return String(a.start_time || '').localeCompare(String(b.start_time || ''));
    });
  }
}

module.exports = { MarketStore };
