const fs = require('fs');
const path = require('path');
const { r2 } = require('../utils/odds');

class StorageService {
  constructor(dataDir = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data')) {
    this.dataDir = dataDir;
    fs.mkdirSync(this.dataDir, { recursive: true });
    const seedDir = path.join(__dirname, '..', '..', 'data');
    if (path.resolve(this.dataDir) !== path.resolve(seedDir)) {
      for (const name of ['strategies.json', 'active_competitions.json']) {
        const dest = path.join(this.dataDir, name);
        const src = path.join(seedDir, name);
        if (!fs.existsSync(dest) && fs.existsSync(src)) {
          fs.copyFileSync(src, dest);
        }
      }
    }
  }

  filePath(name) {
    return path.join(this.dataDir, name);
  }

  readJson(name, fallback) {
    const p = this.filePath(name);
    if (!fs.existsSync(p)) return fallback;
    try {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch {
      return fallback;
    }
  }

  writeJson(name, data) {
    const p = this.filePath(name);
    const tmp = p + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, p);
  }

  loadSettings(env = process.env) {
    const saved = this.readJson('settings.json', {});
    return {
      port: Number(env.PORT || saved.port || 3040),
      feedMode: saved.feedMode || (env.MAGIC_API_KEY ? 'magic' : 'demo'),
      simulationOnly: saved.simulationOnly !== false,
      magicApiUrl: saved.magicApiUrl || env.MAGIC_API_URL || 'https://magicmarkets.com/v2',
      magicWsUrl: saved.magicWsUrl || env.MAGIC_WS_URL || 'wss://magicmarkets.com/v2/stream',
      magicApiKey: saved.magicApiKey !== undefined ? saved.magicApiKey : (env.MAGIC_API_KEY || ''),
      monitorBeforeMin: Number(saved.monitorBeforeMin ?? 30),
      maxRegisteredEvents: Number(saved.maxRegisteredEvents ?? 60),
      telegramBotToken: saved.telegramBotToken !== undefined ? saved.telegramBotToken : (env.TELEGRAM_BOT_TOKEN || ''),
      telegramChatId: saved.telegramChatId !== undefined ? saved.telegramChatId : (env.TELEGRAM_CHAT_ID || ''),
      telegramAllowedUserId: saved.telegramAllowedUserId !== undefined ? saved.telegramAllowedUserId : (env.TELEGRAM_ALLOWED_USER_ID || ''),
      telegramNotifyBets: saved.telegramNotifyBets !== undefined
        ? Boolean(saved.telegramNotifyBets)
        : (env.TELEGRAM_NOTIFY_BETS === 'true'),
      miniAppPublicUrl: saved.miniAppPublicUrl !== undefined ? saved.miniAppPublicUrl : (env.MINIAPP_PUBLIC_URL || ''),
      autoCloudflareTunnel: saved.autoCloudflareTunnel !== undefined
        ? Boolean(saved.autoCloudflareTunnel)
        : (env.AUTO_CLOUDFLARE_TUNNEL !== 'false'),
    };
  }

  saveSettings(settings) {
    this.writeJson('settings.json', settings);
    return settings;
  }

  loadStrategies(defaultStrategies) {
    const saved = this.readJson('strategies.json', null);
    if (!Array.isArray(saved) || saved.length === 0) {
      const cloned = JSON.parse(JSON.stringify(defaultStrategies));
      this.writeJson('strategies.json', cloned);
      return cloned;
    }
    // Respetar eliminaciones del usuario; asegurar únicamente el contenedor manual-bets
    let changed = false;
    if (!saved.some((s) => s.id === 'manual-bets')) {
      const manualDef = defaultStrategies.find((d) => d.id === 'manual-bets');
      if (manualDef) {
        saved.push(JSON.parse(JSON.stringify(manualDef)));
        changed = true;
      }
    }
    if (changed) this.writeJson('strategies.json', saved);
    return saved;
  }

  saveStrategies(strategies) {
    this.writeJson('strategies.json', strategies);
  }

  loadMySelections() {
    return this.readJson('my_selections.json', {});
  }

  saveMySelections(map) {
    this.writeJson('my_selections.json', map);
  }

  loadTrades() {
    return this.readJson('trades.json', []);
  }

  saveTrades(trades) {
    this.writeJson('trades.json', trades);
  }

  loadReports() {
    const raw = this.readJson('reports.json', []);
    return Array.isArray(raw) ? raw.slice(0, 200) : [];
  }

  saveReports(reports) {
    const trimmed = Array.isArray(reports) ? reports.slice(0, 200) : [];
    this.writeJson('reports.json', trimmed);
    return trimmed;
  }

  loadActiveCompetitions() {
    const raw = this.readJson('active_competitions.json', null);
    if (!raw || typeof raw !== 'object') {
      return { enabled: false, selected: [] };
    }
    const selected = Array.isArray(raw.selected)
      ? Array.from(new Set(raw.selected.map((x) => String(x || '').trim()).filter(Boolean)))
      : [];
    return { enabled: Boolean(raw.enabled), selected };
  }

  saveActiveCompetitions(data) {
    const clean = {
      enabled: Boolean(data?.enabled),
      selected: Array.isArray(data?.selected)
        ? Array.from(new Set(data.selected.map((x) => String(x || '').trim()).filter(Boolean)))
        : [],
    };
    this.writeJson('active_competitions.json', clean);
    return clean;
  }

  summarizeTrades(trades) {
    const settled = trades.filter((t) => t.status === 'SETTLED');
    const byComp = {};
    const byStrat = {};
    const add = (map, key, t) => {
      const g = (map[key] = map[key] || {
        key,
        ops: 0,
        wins: 0,
        losses: 0,
        pushes: 0,
        riskedUsdt: 0,
        netUsdt: 0,
        withExit: 0,
      });
      g.ops++;
      if (t.netProfitUsdt > 0.0001) g.wins++;
      else if (t.netProfitUsdt < -0.0001) g.losses++;
      else g.pushes++;
      if (t.exitBet) g.withExit++;
      g.riskedUsdt = r2(g.riskedUsdt + (t.liabilityUsdt || 0));
      g.netUsdt = r2(g.netUsdt + (t.netProfitUsdt || 0));
    };

    for (const t of settled) {
      add(byComp, t.competitionName || '(Sin competición)', t);
      add(byStrat, t.strategyName || t.strategyId, t);
    }

    const totalNet = r2(settled.reduce((a, t) => a + (t.netProfitUsdt || 0), 0));
    const totalRisked = r2(settled.reduce((a, t) => a + (t.liabilityUsdt || 0), 0));
    const wins = settled.filter((t) => t.netProfitUsdt > 0.0001).length;
    const losses = settled.filter((t) => t.netProfitUsdt < -0.0001).length;

    return {
      totalTrades: trades.length,
      openTrades: trades.filter((t) => t.status === 'OPEN').length,
      settledTrades: settled.length,
      wins,
      losses,
      strikeRate: settled.length ? r2((wins / settled.length) * 100) : 0,
      totalRiskedUsdt: totalRisked,
      totalNetUsdt: totalNet,
      roiPct: totalRisked > 0 ? r2((totalNet / totalRisked) * 100) : 0,
      byCompetition: Object.values(byComp).sort((a, b) => b.netUsdt - a.netUsdt),
      byStrategy: Object.values(byStrat).sort((a, b) => b.netUsdt - a.netUsdt),
    };
  }

  exportTradesCsv(trades, { excelEs = true } = {}) {
    const sep = excelEs ? ';' : ',';
    const headers = [
      'Fecha', 'ID', 'Familia', 'Estrategia', 'Competición', 'Partido', 'Selección',
      'Tipo', 'Cuota Entrada', 'Cuota Against MM', 'Stake USDT', 'Responsabilidad USDT',
      'Liquidez Disponible USDT', 'Marcador Entrada', 'Minuto Entrada',
      'Salida Tipo', 'Salida Cuota', 'Salida Stake', 'Marcador Final',
      'P/L Neto USDT', 'Estado', 'Simulada', 'Motivo'
    ];
    const fmtNum = (v) => {
      if (v === null || v === undefined || v === '') return '';
      const s = String(v);
      return excelEs ? s.replace('.', ',') : s;
    };
    const esc = (v) => {
      const s = String(v ?? '');
      return /[";,\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = [headers.map(esc).join(sep)];
    for (const t of trades) {
      const row = [
        t.createdAt,
        t.id,
        t.family,
        t.strategyName,
        t.competitionName,
        t.eventName,
        t.runnerLabel,
        t.side,
        fmtNum(t.odds),
        fmtNum(t.againstPrice || ''),
        fmtNum(t.stakeUsdt),
        fmtNum(t.liabilityUsdt),
        fmtNum(t.availableLiquidityUsdt),
        t.entryScore || '',
        t.entryMinute ?? '',
        t.exitBet ? t.exitBet.mode : 'NONE',
        fmtNum(t.exitBet ? t.exitBet.execPrice : ''),
        fmtNum(t.exitBet ? t.exitBet.stakeUsdt : ''),
        t.finalScore || '',
        fmtNum(t.netProfitUsdt ?? ''),
        t.status,
        t.simulated ? 'Sí' : 'No',
        t.triggerNote || '',
      ];
      lines.push(row.map(esc).join(sep));
    }
    return '\uFEFF' + lines.join('\r\n');
  }
}

module.exports = { StorageService };
