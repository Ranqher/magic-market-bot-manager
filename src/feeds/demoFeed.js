const { layToAgainst, snapToTick } = require('../utils/odds');

/**
 * Sandbox local con partidos realistas de ligas domésticas y copas/UEFA
 * para probar AUTO, SEMI (My S.) y 3D Freebet sin necesitar API Key aún.
 */
class DemoFeed {
  constructor(marketStore) {
    this.store = marketStore;
    this.timer = null;
    this.tickCount = 0;
    this.scenarios = [];
  }

  start() {
    this.stop();
    this.tickCount = 0;
    this.store.clearAll();
    this.store.setFeedStatus({
      source: 'demo',
      connected: true,
      synced: true,
      sessionId: 'demo-sandbox-v3',
      lastError: null,
    });

    const now = Date.now();
    this.scenarios = [
      {
        event_id: 'demo-epl-1',
        competition_id: 1,
        competition_name: 'England Premier League',
        competition_country: 'XE',
        home: 'Arsenal',
        away: 'Brentford',
        start_time: new Date(now + 140000).toISOString(), // Empieza en 2m 20s -> dispara AUTO LH PRE
        ir_status: 'pre_event',
        minute: 0,
        score: [0, 0],
        reds: [0, 0],
        layOdds: [1.55, 5.2, 8.6],
        liq: [180, 120, 95],
        script: [
          { tick: 8, ir: 'in_running', period: '1h', min: 1, layOdds: [1.56, 5.1, 8.4] },
          { tick: 15, period: '1h', min: 19, score: [1, 0], layOdds: [1.24, 7.6, 20.0] },
          { tick: 28, period: '2h', min: 16, score: [1, 1], layOdds: [2.42, 3.6, 4.1] },
          { tick: 40, period: '2h', min: 38, score: [2, 1], layOdds: [1.14, 11.0, 34.0] },
        ],
      },
      {
        event_id: 'demo-bun-1',
        competition_id: 59,
        competition_name: 'Germany Bundesliga',
        competition_country: 'DE',
        home: 'Leverkusen',
        away: 'Augsburg',
        start_time: new Date(now - 2400000).toISOString(),
        ir_status: 'in_running',
        period: '1h',
        minute: 28,
        score: [1, 0],
        reds: [0, 0],
        preRecorded: [1.38, 5.6, 11.0],
        layOdds: [1.22, 8.0, 24.0],
        liq: [210, 90, 65],
        script: [
          { tick: 10, period: '1h', min: 39, layOdds: [1.25, 7.0, 20.0] },
          { tick: 20, period: '2h', min: 11, score: [1, 1], layOdds: [2.22, 3.65, 4.5] },
          { tick: 32, period: '2h', min: 34, score: [1, 2], layOdds: [9.0, 5.2, 1.48] },
        ],
      },
      {
        event_id: 'demo-ere-1',
        competition_id: 94,
        competition_name: 'Netherlands Premier Division (Eredivisie)',
        competition_country: 'NL',
        home: 'NAC Breda',
        away: 'PSV',
        start_time: new Date(now - 1800000).toISOString(),
        ir_status: 'in_running',
        period: '1h',
        minute: 22,
        score: [0, 1],
        reds: [0, 0],
        preRecorded: [9.5, 5.6, 1.42],
        layOdds: [19.0, 7.8, 1.24],
        liq: [55, 80, 195],
        script: [
          { tick: 12, period: '2h', min: 7, score: [1, 1], layOdds: [4.8, 3.85, 2.02] },
          { tick: 26, period: '2h', min: 36, score: [2, 1], layOdds: [1.48, 5.0, 9.6] },
        ],
      },
      {
        event_id: 'demo-l1-1',
        competition_id: 55,
        competition_name: 'France Ligue 1',
        competition_country: 'FR',
        home: 'Rennes',
        away: 'Monaco',
        start_time: new Date(now + 180000).toISOString(), // Pre-match Away ~1.62
        ir_status: 'pre_event',
        minute: 0,
        score: [0, 0],
        reds: [0, 0],
        layOdds: [6.4, 4.6, 1.62],
        liq: [75, 85, 160],
        script: [
          { tick: 10, ir: 'in_running', period: '1h', min: 2, layOdds: [6.2, 4.5, 1.63] },
          { tick: 18, period: '1h', min: 26, score: [0, 1], layOdds: [16.0, 6.8, 1.30] },
        ],
      },
      {
        event_id: 'demo-sco-1',
        competition_id: 105,
        competition_name: 'Scotland Premier League',
        competition_country: 'XS',
        home: 'Celtic',
        away: 'Hearts',
        start_time: new Date(now - 900000).toISOString(),
        ir_status: 'in_running',
        period: '1h',
        minute: 14,
        score: [1, 0],
        reds: [0, 0],
        preRecorded: [1.34, 6.0, 12.0],
        layOdds: [1.19, 8.6, 26.0],
        liq: [150, 70, 48],
        script: [
          { tick: 16, period: '1h', min: 35, layOdds: [1.22, 7.6, 21.0] },
          { tick: 28, period: '2h', min: 19, score: [1, 1], layOdds: [2.04, 3.8, 5.1] },
        ],
      },
      {
        event_id: 'demo-ucl-1',
        competition_id: 228,
        competition_name: 'UEFA Champions League',
        competition_country: 'EU',
        home: 'Bayern Munich',
        away: 'Slovan Bratislava',
        start_time: new Date(now + 120000).toISOString(),
        ir_status: 'pre_event',
        minute: 0,
        score: [0, 0],
        reds: [0, 0],
        layOdds: [1.08, 13.5, 36.0],
        liq: [520, 140, 60],
        script: [
          { tick: 9, ir: 'in_running', period: '1h', min: 1, layOdds: [1.07, 14.5, 38.0] },
          { tick: 17, period: '1h', min: 14, score: [1, 0], layOdds: [1.04, 21.0, 55.0] },
        ],
      },
      {
        event_id: 'demo-cup-1',
        competition_id: 305,
        competition_name: 'Spanish Copa del Rey',
        competition_country: 'ES',
        home: 'Athletic Bilbao',
        away: 'Alaves',
        start_time: new Date(now + 150000).toISOString(),
        ir_status: 'pre_event',
        minute: 0,
        score: [0, 0],
        reds: [0, 0],
        layOdds: [1.54, 4.1, 6.8],
        liq: [110, 65, 40],
        script: [],
      },
    ];

    for (const sc of this.scenarios) {
      this._pushScenario(sc, true);
    }

    this.timer = setInterval(() => this._step(), 2500);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  _pushScenario(sc, init = false) {
    this.store.upsertEvent({
      event_type: 'normal',
      sport: 'fb',
      event_id: sc.event_id,
      competition_id: sc.competition_id,
      competition_name: sc.competition_name,
      competition_country: sc.competition_country,
      home: sc.home,
      away: sc.away,
      event_name: `${sc.home} vs. ${sc.away}`,
      ir_status: sc.ir_status,
      start_time: sc.start_time,
    });

    const ev = this.store.events.get(sc.event_id);
    if (ev) {
      ev.registered = true;
      if (init && sc.preRecorded) {
        const [hb, db, ab] = sc.preRecorded.map((l) => snapToTick(l - 0.02, 'down'));
        ev.preMatchBest = {
          h: { back: hb, lay: sc.preRecorded[0] },
          d: { back: db, lay: sc.preRecorded[1] },
          a: { back: ab, lay: sc.preRecorded[2] },
          backOverround: 103.5,
          recordedAt: Date.now() - 60000,
        };
      }
    }

    if (sc.ir_status === 'in_running') {
      this.store.updateEventTime({ event_id: sc.event_id, time: [sc.period || '1h', sc.minute] });
      this.store.updateEventScore({ event_id: sc.event_id, score: sc.score });
      this.store.updateEventRedCards({ event_id: sc.event_id, score: sc.reds });
    }

    const keys = ['h', 'd', 'a'];
    keys.forEach((k, idx) => {
      const layP = sc.layOdds[idx];
      const backP = snapToTick(Math.max(1.01, layP - (layP < 2 ? 0.02 : layP < 6 ? 0.1 : 0.5)), 'down');
      const agP = layToAgainst(layP);
      const liq = sc.liq[idx];
      const nowSec = Math.floor(Date.now() / 1000);
      this.store.applyOffer({
        sport: 'fb',
        event_id: sc.event_id,
        bet_type: `for,${k}`,
        market_type: 'wdw',
        in_running: sc.ir_status === 'in_running',
        price_list: [
          { effective: { price: backP, min: ['USDT', 1], max: ['USDT', liq] }, updated_ts: nowSec },
        ],
      });
      this.store.applyOffer({
        sport: 'fb',
        event_id: sc.event_id,
        bet_type: `against,${k}`,
        market_type: 'wdw',
        in_running: sc.ir_status === 'in_running',
        price_list: [
          { effective: { price: agP, min: ['USDT', 1], max: ['USDT', liq] }, updated_ts: nowSec },
        ],
      });
    });
    this.store.setFeedStatus({ registeredCount: this.scenarios.length, lastMessageAt: Date.now() });
  }

  _step() {
    this.tickCount++;
    for (const sc of this.scenarios) {
      if (sc.script) {
        for (const evStep of sc.script) {
          if (evStep.tick === this.tickCount) {
            if (evStep.ir) sc.ir_status = evStep.ir;
            if (evStep.period) sc.period = evStep.period;
            if (evStep.min !== undefined) sc.minute = evStep.min;
            if (evStep.score) sc.score = evStep.score;
            if (evStep.layOdds) sc.layOdds = evStep.layOdds;
          }
        }
      }
      if (sc.ir_status === 'in_running' && sc.minute < 90 && this.tickCount % 3 === 0) {
        sc.minute = Math.min(90, sc.minute + 1);
      }
      this._pushScenario(sc, false);
    }
  }
}

module.exports = { DemoFeed };
