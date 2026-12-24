const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { WebSocketServer } = require('ws');

const { loadEnv } = require('./utils/env');
const { r2 } = require('./utils/odds');
const { StorageService } = require('./services/storage');
const { DEFAULT_STRATEGIES, isPresetTopOrOpenLeague } = require('./config/defaultStrategies');
const { MarketStore } = require('./feeds/marketStore');
const { MagicMarketsClient } = require('./feeds/magicMarketsClient');
const { DemoFeed } = require('./feeds/demoFeed');
const { StrategyEngine } = require('./engine/strategyEngine');
const { TelegramService, TelegramCommandPoller, verifyTelegramInitData } = require('./services/telegram');
const { CloudflareTunnelService } = require('./services/cloudflareTunnel');

loadEnv();

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function createApp({ dataDir, enableTunnel = false, enableTelegramPolling = false } = {}) {
  const storage = new StorageService(dataDir);
  let settings = storage.loadSettings(process.env);
  const getSettings = () => settings;
  let activeCompetitions = storage.loadActiveCompetitions();
  let activeCompSet = new Set(activeCompetitions.selected || []);
  const tunnel = new CloudflareTunnelService();
  let listeningPort = null;
  let menuSyncTimer = null;

  const marketStore = new MarketStore();
  const telegram = new TelegramService(getSettings);
  let engine;

  function isCompetitionActive(compName, eventId) {
    if (!activeCompetitions.enabled) return true;
    if (eventId && engine && engine.getPriorityEventIds().has(eventId)) return true;
    return activeCompSet.has(compName);
  }

  engine = new StrategyEngine({
    marketStore,
    storage,
    defaultStrategies: DEFAULT_STRATEGIES,
    telegram,
    getSettings,
    isCompetitionActive,
  });

  const magicClient = new MagicMarketsClient(
    marketStore,
    getSettings,
    () => engine.getPriorityEventIds(),
    isCompetitionActive
  );
  const demoFeed = new DemoFeed(marketStore);

  function getCatalogCompetitions() {
    const map = new Map();
    for (const ev of marketStore.events.values()) {
      const name = ev.competition_name || 'Sin competición';
      const cur = map.get(name) || {
        name,
        country: ev.competition_country || '',
        count: 0,
        isPreset: isPresetTopOrOpenLeague(name),
      };
      cur.count++;
      if (!cur.country && ev.competition_country) cur.country = ev.competition_country;
      map.set(name, cur);
    }
    return Array.from(map.values());
  }

  function startActiveFeed() {
    demoFeed.stop();
    magicClient.stop();
    if (settings.feedMode === 'magic') {
      magicClient.start();
    } else {
      demoFeed.start();
    }
  }

  function sanitizeSettings(s) {
    return {
      port: s.port,
      feedMode: s.feedMode,
      simulationOnly: s.simulationOnly,
      magicApiUrl: s.magicApiUrl,
      magicWsUrl: s.magicWsUrl,
      hasMagicApiKey: Boolean(s.magicApiKey),
      magicApiKeyMasked: s.magicApiKey ? `••••${s.magicApiKey.slice(-4)}` : '',
      monitorBeforeMin: s.monitorBeforeMin,
      maxRegisteredEvents: s.maxRegisteredEvents,
      hasTelegramToken: Boolean(s.telegramBotToken),
      telegramChatId: s.telegramChatId,
      telegramAllowedUserId: s.telegramAllowedUserId,
      telegramNotifyBets: s.telegramNotifyBets,
      miniAppPublicUrl: s.miniAppPublicUrl,
      autoCloudflareTunnel: Boolean(s.autoCloudflareTunnel),
      effectiveMiniAppUrl: s.miniAppPublicUrl || tunnel.status.url || '',
    };
  }

  function getEffectiveMiniAppUrl() {
    return settings.miniAppPublicUrl || tunnel.status.url || '';
  }

  async function waitForTunnelReady(url) {
    for (let i = 0; i < 4; i++) {
      if (!tunnel.running || tunnel.status.url !== url) return false;
      try {
        const res = await fetch(url, { redirect: 'manual' });
        if (res.status < 500) return true;
      } catch {}
      await new Promise((r) => setTimeout(r, 1500));
    }
    return tunnel.running && tunnel.status.url === url;
  }

  async function syncTelegramMenuIfConfigured(url, opts = {}) {
    if (!url || !settings.telegramBotToken) return;
    try {
      await telegram.syncMenuButton(url, opts);
      console.log(`[Telegram] Botón Mini App actualizado -> ${url}`);
    } catch (err) {
      console.warn(`[Telegram] No se pudo actualizar el botón Mini App automáticamente: ${err.message}`);
    }
  }

  function reconcileTunnel() {
    if (!enableTunnel || !listeningPort) return;
    if (settings.autoCloudflareTunnel && !settings.miniAppPublicUrl) {
      tunnel.start(listeningPort);
    } else {
      tunnel.stop();
    }
  }

  function buildStatePayload() {
    const trades = engine.enrichOpenTrades();
    const summary = storage.summarizeTrades(trades);
    const stratViews = engine.strategies.map((s) => {
      const settled = trades.filter((t) => t.status === 'SETTLED' && t.strategyId === s.id);
      const open = trades.filter((t) => t.status === 'OPEN' && t.strategyId === s.id);
      const wins = settled.filter((t) => t.netProfitUsdt > 0.0001).length;
      const losses = settled.filter((t) => t.netProfitUsdt < -0.0001).length;
      const net = r2(settled.reduce((a, t) => a + (t.netProfitUsdt || 0), 0));
      const risked = r2(settled.reduce((a, t) => a + (t.liabilityUsdt || 0), 0));
      return {
        ...s,
        stats: {
          openCount: open.length,
          settledCount: settled.length,
          wins,
          losses,
          strikeRate: settled.length ? r2((wins / settled.length) * 100) : 0,
          netUsdt: net,
          riskedUsdt: risked,
          roiPct: risked > 0 ? r2((net / risked) * 100) : 0,
          currentBankUsdt: engine._getStrategyBank(s),
        },
      };
    });

    const allEvents = marketStore.getAllEvents();
    const visibleEvents = activeCompetitions.enabled
      ? allEvents.filter((ev) => isCompetitionActive(ev.competition_name, ev.event_id))
      : allEvents;
    const totalCompetitions = new Set(allEvents.map((e) => e.competition_name || 'Sin competición')).size;

    return {
      feedStatus: marketStore.feedStatus,
      tunnelStatus: { ...tunnel.status },
      settings: sanitizeSettings(settings),
      competitionFilter: {
        enabled: activeCompetitions.enabled,
        selected: activeCompetitions.selected,
        selectedCount: activeCompetitions.selected.length,
        totalCompetitions,
        totalEvents: allEvents.length,
        visibleEvents: visibleEvents.length,
      },
      events: visibleEvents,
      mySelections: engine.mySelections,
      strategies: stratViews,
      trades: trades.slice(0, 200),
      summary,
      reports: engine.reports.slice(0, 80),
      serverTime: new Date().toISOString(),
    };
  }

  function isLocalRequest(req) {
    const forwarded = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'];
    if (forwarded) return false;
    const addr = req.socket?.remoteAddress || '';
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  }

  function checkAuth(req, parsedUrl) {
    if (isLocalRequest(req)) return { ok: true, local: true };
    if (!settings.telegramBotToken || !settings.telegramAllowedUserId) {
      return { ok: true, open: true };
    }
    const initData = req.headers['x-telegram-init-data'] || parsedUrl.searchParams.get('initData') || '';
    return verifyTelegramInitData(initData, settings.telegramBotToken, settings.telegramAllowedUserId);
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let data = '';
      req.on('data', (chunk) => {
        data += chunk;
        if (data.length > 1024 * 1024) {
          reject(new Error('Body too large'));
          req.destroy();
        }
      });
      req.on('end', () => {
        if (!data) return resolve({});
        try {
          resolve(JSON.parse(data));
        } catch {
          reject(new Error('JSON inválido'));
        }
      });
    });
  }

  function sendJson(res, statusCode, payload) {
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
  }

  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url, 'http://localhost');
      const pathname = parsedUrl.pathname;

      if (pathname.startsWith('/api/')) {
        const auth = checkAuth(req, parsedUrl);
        if (!auth.ok) {
          return sendJson(res, 401, { ok: false, error: `No autorizado (${auth.reason})` });
        }

        if (req.method === 'GET' && pathname === '/api/state') {
          return sendJson(res, 200, { ok: true, data: buildStatePayload() });
        }

        if (req.method === 'POST' && pathname === '/api/my-selections') {
          const b = await readBody(req);
          const map = engine.setMySelection(b.eventId, b.runner, b.selected, b.mode || null);
          magicClient.syncRegistrations();
          return sendJson(res, 200, { ok: true, data: map });
        }

        if (req.method === 'GET' && pathname === '/api/competitions') {
          return sendJson(res, 200, {
            ok: true,
            data: { active: activeCompetitions, catalog: getCatalogCompetitions() },
          });
        }

        if (req.method === 'POST' && pathname === '/api/competitions') {
          const b = await readBody(req);
          const saved = setActiveCompetitions(b);
          return sendJson(res, 200, { ok: true, data: saved });
        }

        if (req.method === 'POST' && pathname === '/api/manual-bet') {
          const b = await readBody(req);
          const trade = engine.placeManualBet(b);
          return sendJson(res, 200, { ok: true, data: trade });
        }

        const exitMatch = pathname.match(/^\/api\/trades\/([^/]+)\/exit$/);
        if (req.method === 'POST' && exitMatch) {
          const b = await readBody(req);
          const trade = engine.manualExitTrade(exitMatch[1], b.mode || 'HEDGE');
          return sendJson(res, 200, { ok: true, data: trade });
        }

        const settleMatch = pathname.match(/^\/api\/trades\/([^/]+)\/settle$/);
        if (req.method === 'POST' && settleMatch) {
          const b = await readBody(req);
          const trade = engine.settleTrade(settleMatch[1], [b.homeGoals ?? 0, b.awayGoals ?? 0]);
          return sendJson(res, 200, { ok: true, data: trade });
        }

        if (req.method === 'POST' && pathname === '/api/strategies') {
          const b = await readBody(req);
          const strat = engine.createStrategy(b);
          return sendJson(res, 201, { ok: true, data: strat });
        }

        if (req.method === 'POST' && pathname === '/api/strategies/restore-examples') {
          const out = engine.restoreExampleStrategies();
          return sendJson(res, 200, { ok: true, data: out });
        }

        if (req.method === 'POST' && pathname === '/api/strategies/import') {
          const b = await readBody(req);
          const items = Array.isArray(b) ? b : b.strategies;
          const out = engine.importStrategies(items);
          return sendJson(res, 200, { ok: true, data: out });
        }

        if (req.method === 'POST' && pathname === '/api/strategies/bulk-toggle') {
          const b = await readBody(req);
          const list = engine.bulkToggleStrategies(b);
          return sendJson(res, 200, { ok: true, data: list });
        }

        const dupMatch = pathname.match(/^\/api\/strategies\/([^/]+)\/duplicate$/);
        if (req.method === 'POST' && dupMatch) {
          const strat = engine.duplicateStrategy(dupMatch[1]);
          return sendJson(res, 201, { ok: true, data: strat });
        }

        const toggleMatch = pathname.match(/^\/api\/strategies\/([^/]+)\/toggle$/);
        if (req.method === 'POST' && toggleMatch) {
          const b = await readBody(req);
          const strat = engine.toggleStrategy(toggleMatch[1], b.enabled);
          return sendJson(res, 200, { ok: true, data: strat });
        }

        const restoreMatch = pathname.match(/^\/api\/strategies\/([^/]+)\/restore-defaults$/);
        if (req.method === 'POST' && restoreMatch) {
          const strat = engine.restoreStrategyDefaults(restoreMatch[1]);
          return sendJson(res, 200, { ok: true, data: strat });
        }

        const resetMatch = pathname.match(/^\/api\/strategies\/([^/]+)\/reset$/);
        if (req.method === 'POST' && resetMatch) {
          engine.resetStrategyStats(resetMatch[1]);
          return sendJson(res, 200, { ok: true });
        }

        const stratMatch = pathname.match(/^\/api\/strategies\/([^/]+)$/);
        if (req.method === 'PUT' && stratMatch) {
          const b = await readBody(req);
          const strat = engine.updateStrategy(stratMatch[1], b);
          return sendJson(res, 200, { ok: true, data: strat });
        }
        if (req.method === 'DELETE' && stratMatch) {
          const out = engine.deleteStrategy(stratMatch[1]);
          return sendJson(res, 200, { ok: true, data: out });
        }

        if (req.method === 'POST' && pathname === '/api/settings') {
          const b = await readBody(req);
          const prevFeed = settings.feedMode;
          const prevKey = settings.magicApiKey;

          settings = storage.saveSettings({
            ...settings,
            feedMode: b.feedMode || settings.feedMode,
            simulationOnly: true, // Seguridad: este módulo opera exclusivamente en simulación
            magicApiUrl: b.magicApiUrl || settings.magicApiUrl,
            magicWsUrl: b.magicWsUrl || settings.magicWsUrl,
            magicApiKey: b.magicApiKey ? String(b.magicApiKey).trim() : settings.magicApiKey,
            monitorBeforeMin: b.monitorBeforeMin !== undefined ? Number(b.monitorBeforeMin) : settings.monitorBeforeMin,
            maxRegisteredEvents: b.maxRegisteredEvents !== undefined ? Number(b.maxRegisteredEvents) : settings.maxRegisteredEvents,
            telegramBotToken: b.telegramBotToken ? String(b.telegramBotToken).trim() : settings.telegramBotToken,
            telegramChatId: b.telegramChatId !== undefined ? String(b.telegramChatId).trim() : settings.telegramChatId,
            telegramAllowedUserId: b.telegramAllowedUserId !== undefined ? String(b.telegramAllowedUserId).trim() : settings.telegramAllowedUserId,
            telegramNotifyBets: b.telegramNotifyBets !== undefined ? Boolean(b.telegramNotifyBets) : settings.telegramNotifyBets,
            miniAppPublicUrl: b.miniAppPublicUrl !== undefined ? String(b.miniAppPublicUrl).trim() : settings.miniAppPublicUrl,
            autoCloudflareTunnel: b.autoCloudflareTunnel !== undefined ? Boolean(b.autoCloudflareTunnel) : settings.autoCloudflareTunnel,
          });

          if (prevFeed !== settings.feedMode || prevKey !== settings.magicApiKey) {
            startActiveFeed();
          }
          reconcileTunnel();
          if (enableTelegramPolling && b.telegramBotToken) {
            tgPoller.stop().then(() => tgPoller.start()).catch(() => {});
          }
          if (b.telegramBotToken && getEffectiveMiniAppUrl()) {
            syncTelegramMenuIfConfigured(getEffectiveMiniAppUrl());
          }
          broadcastNow();
          return sendJson(res, 200, { ok: true, data: sanitizeSettings(settings) });
        }

        if (req.method === 'POST' && pathname === '/api/settings/test-magic') {
          const b = await readBody(req);
          const key = (b.magicApiKey || settings.magicApiKey || '').trim();
          const url = (b.magicApiUrl || settings.magicApiUrl).trim();
          if (!key) return sendJson(res, 400, { ok: false, error: 'Introduce tu MAGIC_API_KEY primero' });
          const xrates = await magicClient.verifyKey(url, key);
          return sendJson(res, 200, { ok: true, data: { status: 'connected', xratesCount: Array.isArray(xrates) ? xrates.length : 1 } });
        }

        if (req.method === 'POST' && pathname === '/api/settings/sync-telegram-menu') {
          const b = await readBody(req);
          const targetUrl = (b.miniAppPublicUrl ? String(b.miniAppPublicUrl).trim() : '') || getEffectiveMiniAppUrl();
          const resTg = await telegram.syncMenuButton(targetUrl);
          return sendJson(res, 200, { ok: true, data: resTg });
        }

        if (req.method === 'GET' && pathname === '/api/export/csv') {
          const excelEs = parsedUrl.searchParams.get('es') !== '0';
          const csv = storage.exportTradesCsv(engine.trades, { excelEs });
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="magic_simulacion_apuestas.csv"',
          });
          return res.end(csv);
        }

        return sendJson(res, 404, { ok: false, error: 'Ruta API no encontrada' });
      }

      // Archivos estáticos del panel / Mini App
      let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(PUBLIC_DIR, rel);
      if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404);
        return res.end('Not found');
      }
      const ext = path.extname(fullPath);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
  });

  const wss = new WebSocketServer({ noServer: true });
  let dirty = false;

  function setActiveCompetitions(nextData) {
    activeCompetitions = storage.saveActiveCompetitions(nextData);
    activeCompSet = new Set(activeCompetitions.selected || []);
    magicClient.syncRegistrations();
    for (const ev of marketStore.events.values()) {
      if (isCompetitionActive(ev.competition_name, ev.event_id)) {
        engine.evaluateEvent(ev);
      }
    }
    broadcastNow();
    return activeCompetitions;
  }

  const tgPoller = new TelegramCommandPoller({
    telegram,
    getSettings,
    getCatalogCompetitions,
    getActiveCompetitions: () => activeCompetitions,
    setActiveCompetitions,
    getStatusSummary: () => {
      const trades = engine.trades;
      const openTrades = trades.filter((t) => t.status === 'OPEN').length;
      const summary = storage.summarizeTrades(trades);
      const allEvents = marketStore.events.size;
      const visibleEvents = activeCompetitions.enabled
        ? [...marketStore.events.values()].filter((ev) => isCompetitionActive(ev.competition_name, ev.event_id)).length
        : allEvents;
      const f = marketStore.feedStatus;
      return {
        feedLabel: `${f.source === 'magic' ? 'MagicMarkets LIVE' : 'Demo'} · ${f.connected ? 'Conectado' : 'Desconectado'}`,
        filterEnabled: activeCompetitions.enabled,
        selectedCount: activeCompetitions.selected.length,
        totalCompetitions: getCatalogCompetitions().length,
        totalEvents: allEvents,
        visibleEvents,
        openTrades,
        totalNetUsdt: summary.totalNetUsdt || 0,
      };
    },
    getEffectiveMiniAppUrl,
  });

  function broadcastNow() {
    dirty = false;
    if (wss.clients.size === 0) return;
    const msg = JSON.stringify({ type: 'state', data: buildStatePayload() });
    for (const client of wss.clients) {
      if (client.readyState === 1) client.send(msg);
    }
  }

  const pushInterval = setInterval(() => {
    if (dirty) broadcastNow();
  }, 900);

  const markDirty = () => { dirty = true; };
  marketStore.on('eventUpdate', markDirty);
  marketStore.on('eventRemoved', markDirty);
  marketStore.on('status', markDirty);
  engine.on('stateChanged', () => broadcastNow());
  tunnel.on('status', markDirty);
  tunnel.on('url', (url) => {
    console.log(`[Cloudflare] Quick Tunnel activo: ${url}`);
    broadcastNow();
    if (menuSyncTimer) clearTimeout(menuSyncTimer);
    menuSyncTimer = setTimeout(async () => {
      menuSyncTimer = null;
      const ready = await waitForTunnelReady(url);
      if (ready) {
        await syncTelegramMenuIfConfigured(url, { notifyLaunch: true });
      }
    }, 1500);
  });

  server.on('upgrade', (req, socket, head) => {
    const parsedUrl = new URL(req.url, 'http://localhost');
    if (parsedUrl.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    const auth = checkAuth(req, parsedUrl);
    if (!auth.ok) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws);
    });
  });

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'state', data: buildStatePayload() }));
  });

  return {
    server,
    wss,
    marketStore,
    engine,
    storage,
    magicClient,
    demoFeed,
    tunnel,
    tgPoller,
    getCatalogCompetitions,
    setActiveCompetitions,
    start(portOverride) {
      const p = portOverride !== undefined ? portOverride : settings.port;
      startActiveFeed();
      if (enableTelegramPolling) tgPoller.start();
      return new Promise((resolve) => {
        server.listen(p, () => {
          listeningPort = server.address().port;
          reconcileTunnel();
          if (enableTunnel && settings.miniAppPublicUrl && !settings.autoCloudflareTunnel) {
            syncTelegramMenuIfConfigured(settings.miniAppPublicUrl, { notifyLaunch: true });
          }
          resolve(listeningPort);
        });
      });
    },
    async stop() {
      if (menuSyncTimer) {
        clearTimeout(menuSyncTimer);
        menuSyncTimer = null;
      }
      clearInterval(pushInterval);
      demoFeed.stop();
      magicClient.stop();
      engine.stop();
      await tgPoller.stop();
      await tunnel.stop();
      wss.close();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

if (require.main === module) {
  const app = createApp({ enableTunnel: true, enableTelegramPolling: true });
  app.start().then((port) => {
    console.log(`Magic Market Bot Manager (Simulación) escuchando en http://localhost:${port}`);
  });
  const shutdown = () => {
    app.stop().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp };
