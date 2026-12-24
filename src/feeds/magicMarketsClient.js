const WebSocket = require('ws');

class MagicMarketsClient {
  constructor(marketStore, getSettings, getPriorityIds, isCompetitionActive = null) {
    this.store = marketStore;
    this.getSettings = getSettings;
    this.getPriorityIds = getPriorityIds; // () => Set<event_id> (My S. + open bets)
    this.isCompetitionActive = isCompetitionActive; // (compName, eventId) => boolean
    this.ws = null;
    this.running = false;
    this.registered = new Set();
    this.pendingRegister = new Set();
    this.reconnectDelayMs = 2000;
    this.reconnectTimer = null;
    this.keepaliveTimer = null;
    this.syncTimer = null;
    this.effectiveMaxReg = null;
  }

  async verifyKey(apiUrl, apiKey) {
    const base = (apiUrl || 'https://magicmarkets.com/v2').replace(/\/+$/, '');
    const res = await fetch(`${base}/xrates/`, {
      headers: { 'X-Api-Key': apiKey },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.status !== 'ok') {
      throw new Error(body.code || `HTTP ${res.status}`);
    }
    return body.data;
  }

  start() {
    if (this.running) return;
    const settings = this.getSettings();
    if (!settings.magicApiKey) {
      this.store.setFeedStatus({
        source: 'magic',
        connected: false,
        synced: false,
        lastError: 'Falta MAGIC_API_KEY en Ajustes',
      });
      return;
    }
    this.running = true;
    this.effectiveMaxReg = settings.maxRegisteredEvents || 60;
    this._connect();
  }

  stop() {
    this.running = false;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.keepaliveTimer);
    clearInterval(this.syncTimer);
    this.registered.clear();
    this.pendingRegister.clear();
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.removeAllListeners();
        ws.on('error', () => {});
        if (ws.readyState === WebSocket.OPEN) {
          ws.close();
        } else {
          ws.terminate();
        }
      } catch {}
    }
    this.store.setFeedStatus({
      connected: false,
      synced: false,
      registeredCount: 0,
    });
  }

  _connect() {
    if (!this.running) return;
    const settings = this.getSettings();
    const wsBase = (settings.magicWsUrl || 'wss://magicmarkets.com/v2/stream').replace(/\?.*$/, '');
    const url = `${wsBase}?api_key=${encodeURIComponent(settings.magicApiKey)}`;

    this.store.setFeedStatus({ source: 'magic', connected: false, synced: false, lastError: null });
    this.ws = new WebSocket(url, { perMessageDeflate: true });

    this.ws.on('open', () => {
      this.reconnectDelayMs = 2000;
      this.registered.clear();
      this.pendingRegister.clear();
      this.store.setFeedStatus({ source: 'magic', connected: true, synced: false, lastError: null });

      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify(['echo', 'keepalive']));
        }
      }, 25000);

      clearInterval(this.syncTimer);
      this.syncTimer = setInterval(() => this.syncRegistrations(), 8000);
    });

    this.ws.on('message', (rawBuf) => {
      let frame;
      try {
        frame = JSON.parse(rawBuf.toString('utf8'));
      } catch {
        return;
      }
      if (!frame || !Array.isArray(frame.data)) return;
      this.store.setFeedStatus({ lastMessageAt: Date.now() });

      for (const entry of frame.data) {
        if (!Array.isArray(entry) || entry.length < 1) continue;
        const [tag, payload] = entry;
        switch (tag) {
          case 'event':
            this.store.upsertEvent(payload);
            break;
          case 'remove_event':
            if (payload?.event_id) {
              this.registered.delete(payload.event_id);
              this.store.removeEvent(payload.event_id);
            }
            break;
          case 'sync':
            this.store.setFeedStatus({ synced: true, sessionId: payload?.session_id || null });
            this.syncRegistrations();
            break;
          case 'clear_events':
            this.registered.clear();
            this.pendingRegister.clear();
            this.store.clearAll();
            this.store.setFeedStatus({ synced: false });
            break;
          case 'event_time':
            this.store.updateEventTime(payload);
            break;
          case 'event_score':
            this.store.updateEventScore(payload);
            break;
          case 'event_red_cards':
            this.store.updateEventRedCards(payload);
            break;
          case 'offer':
            this.store.applyOffer(payload);
            break;
          case 'remove_offer':
            this.store.removeOffer(payload);
            break;
          case 'info':
            if (payload?.registered_events !== undefined) {
              this.store.setFeedStatus({ registeredCount: payload.registered_events });
            }
            break;
          case 'response':
            if (payload?.status === 'error') {
              const code = payload.code || 'ws_error';
              this.store.setFeedStatus({ lastError: code });
              if (code === 'customer_event_limit_exceeded') {
                this.effectiveMaxReg = Math.max(5, this.registered.size - 2);
              }
            }
            break;
          default:
            break;
        }
      }
    });

    this.ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (d) => (body += d.toString()));
      res.on('end', () => {
        this.store.setFeedStatus({
          connected: false,
          synced: false,
          lastError: `WS HTTP ${res.statusCode}: ${body || 'auth/handshake error'}`,
        });
      });
    });

    this.ws.on('close', (code) => {
      clearInterval(this.keepaliveTimer);
      clearInterval(this.syncTimer);
      this.store.setFeedStatus({ connected: false, synced: false });
      if (this.running) {
        this.store.setFeedStatus({
          lastError: this.store.feedStatus.lastError || `WS cerrado (${code}), reintentando...`,
        });
        this.reconnectTimer = setTimeout(() => this._connect(), this.reconnectDelayMs);
        this.reconnectDelayMs = Math.min(30000, Math.round(this.reconnectDelayMs * 1.6));
      }
    });

    this.ws.on('error', (err) => {
      this.store.setFeedStatus({ lastError: err.message });
    });
  }

  syncRegistrations() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const settings = this.getSettings();
    const monitorMs = Number(settings.monitorBeforeMin || 30) * 60000;
    const maxCap = this.effectiveMaxReg || Number(settings.maxRegisteredEvents || 60);
    const priorityIds = this.getPriorityIds();
    const now = Date.now();

    const candidates = [];
    for (const ev of this.store.getAllEvents()) {
      const startMs = ev.start_time ? Date.parse(ev.start_time) : now;
      const isPriority = priorityIds.has(ev.event_id);
      if (!isPriority && this.isCompetitionActive && !this.isCompetitionActive(ev.competition_name, ev.event_id)) {
        continue;
      }
      const isLive = ev.ir_status === 'in_running';
      const isNearStart = startMs - now <= monitorMs && startMs - now >= -10800000;
      if (isPriority || isLive || isNearStart) {
        const score = (isPriority ? 1000000 : 0) + (isLive ? 500000 : 0) - Math.abs(startMs - now) / 1000;
        candidates.push({ ev, score });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const desired = new Set(candidates.slice(0, maxCap).map((c) => c.ev.event_id));

    for (const id of [...this.registered]) {
      if (!desired.has(id)) {
        this.ws.send(JSON.stringify(['unregister_event', 'fb', id]));
        this.registered.delete(id);
        const ev = this.store.events.get(id);
        if (ev) ev.registered = false;
      }
    }

    for (const id of desired) {
      if (!this.registered.has(id)) {
        this.ws.send(JSON.stringify(['register_event', 'fb', id]));
        this.registered.add(id);
        const ev = this.store.events.get(id);
        if (ev) ev.registered = true;
      }
    }

    this.store.setFeedStatus({ registeredCount: this.registered.size });
  }
}

module.exports = { MagicMarketsClient };
