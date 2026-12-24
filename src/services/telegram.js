const crypto = require('crypto');

/**
 * Valida la firma oficial HMAC-SHA256 de Telegram WebApp initData.
 * Ref: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
function verifyTelegramInitData(initData, botToken, allowedUserId = '') {
  if (!initData || !botToken) return { ok: false, reason: 'missing_init_data_or_token' };
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return { ok: false, reason: 'missing_hash' };

  const pairs = [];
  for (const [k, v] of params.entries()) {
    if (k === 'hash') continue;
    pairs.push(`${k}=${v}`);
  }
  pairs.sort();
  const dataCheckString = pairs.join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const computed = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const a = Buffer.from(computed, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'invalid_signature' };
  }

  let user = null;
  try {
    user = JSON.parse(params.get('user') || 'null');
  } catch {
    user = null;
  }

  if (allowedUserId && String(user?.id || '') !== String(allowedUserId).trim()) {
    return { ok: false, reason: 'unauthorized_user_id', user };
  }

  return { ok: true, user };
}

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function truncateLabel(text, max = 56) {
  if (text.length <= max) return text;
  return text.slice(0, max - 1) + '…';
}

class TelegramService {
  constructor(getSettings) {
    this.getSettings = getSettings;
  }

  async _api(method, body = {}, signal = undefined) {
    const s = this.getSettings();
    if (!s.telegramBotToken) return { ok: false, skipped: true };
    try {
      const res = await fetch(`https://api.telegram.org/bot${s.telegramBotToken}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      return await res.json();
    } catch (err) {
      return { ok: false, description: err.message, aborted: err.name === 'AbortError' };
    }
  }

  async sendMessage(text, extra = {}) {
    const s = this.getSettings();
    if (!s.telegramChatId) return { ok: false, skipped: true };
    return this.sendMessageTo(s.telegramChatId, text, extra);
  }

  async sendMessageTo(chatId, text, extra = {}) {
    if (!chatId) return { ok: false, skipped: true };
    return this._api('sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...extra,
    });
  }

  async editMessageText(chatId, messageId, text, extra = {}) {
    return this._api('editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...extra,
    });
  }

  async answerCallbackQuery(callbackQueryId, text = '', showAlert = false) {
    const payload = { callback_query_id: callbackQueryId };
    if (text) payload.text = text;
    if (showAlert) payload.show_alert = true;
    return this._api('answerCallbackQuery', payload);
  }

  async setMyCommands(commands) {
    return this._api('setMyCommands', { commands });
  }

  async getUpdates({ offset = 0, timeout = 20, allowedUpdates = ['message', 'callback_query'], signal } = {}) {
    return this._api(
      'getUpdates',
      {
        offset,
        timeout,
        allowed_updates: allowedUpdates,
      },
      signal
    );
  }

  async syncMenuButton(customUrl, opts = {}) {
    const s = this.getSettings();
    const url = (customUrl || s.miniAppPublicUrl || '').trim();
    if (!s.telegramBotToken) throw new Error('Falta TELEGRAM_BOT_TOKEN');
    if (!/^https:\/\//i.test(url)) throw new Error('La URL de la Mini App debe empezar por https://');

    const menuButton = {
      type: 'web_app',
      text: 'Magic Bot',
      web_app: { url },
    };

    const data = await this._api('setChatMenuButton', { menu_button: menuButton });
    if (!data.ok) throw new Error(data.description || 'Error configurando Menu Button');

    // También actualizar chat_id privado explícitamente para invalidar la caché de Telegram Desktop/Mobile
    const privateIds = Array.from(new Set(
      [s.telegramChatId, s.telegramAllowedUserId]
        .map((x) => String(x || '').trim())
        .filter((x) => /^\d+$/.test(x))
    ));
    for (const cid of privateIds) {
      await this._api('setChatMenuButton', { chat_id: Number(cid), menu_button: menuButton });
    }

    if (opts.notifyLaunch && s.telegramChatId) {
      const chatStr = String(s.telegramChatId).trim();
      const text = `🟢 <b>Magic Market Bot Manager activo</b>\nModo Simulación (0% comisión)\nUsa /ligas para filtrar competiciones\n🌐 <code>${escHtml(url)}</code>`;
      const extra = /^\d+$/.test(chatStr)
        ? {
            reply_markup: {
              inline_keyboard: [
                [{ text: '📋 Elegir Competiciones (/ligas)', callback_data: 'lg:open' }],
                [{ text: '📊 Abrir Magic Market Bot', web_app: { url } }],
              ],
            },
          }
        : {};
      await this.sendMessage(text, extra);
    }

    return data;
  }
}

class TelegramCommandPoller {
  constructor({
    telegram,
    getSettings,
    getCatalogCompetitions,
    getActiveCompetitions,
    setActiveCompetitions,
    getStatusSummary,
    getEffectiveMiniAppUrl,
  }) {
    this.telegram = telegram;
    this.getSettings = getSettings;
    this.getCatalogCompetitions = getCatalogCompetitions;
    this.getActiveCompetitions = getActiveCompetitions;
    this.setActiveCompetitions = setActiveCompetitions;
    this.getStatusSummary = getStatusSummary;
    this.getEffectiveMiniAppUrl = getEffectiveMiniAppUrl;

    this.running = false;
    this.offset = 0;
    this.abortCtrl = null;
    this.loopPromise = null;

    this.compToIdx = new Map();
    this.idxToComp = [];
    this.nextQid = 1;
    this.queryMap = new Map([[0, '']]);
  }

  _getCompIdx(name) {
    if (this.compToIdx.has(name)) return this.compToIdx.get(name);
    const idx = this.idxToComp.length;
    this.idxToComp.push(name);
    this.compToIdx.set(name, idx);
    return idx;
  }

  _registerQuery(text) {
    const clean = String(text || '').trim();
    if (!clean) return 0;
    for (const [id, val] of this.queryMap.entries()) {
      if (val === clean) return id;
    }
    const id = this.nextQid++;
    this.queryMap.set(id, clean);
    if (this.queryMap.size > 50) {
      const oldest = this.queryMap.keys().next().value;
      if (oldest !== 0) this.queryMap.delete(oldest);
    }
    return id;
  }

  _isAuthorized(userId, chatId) {
    const s = this.getSettings();
    const allowedUser = String(s.telegramAllowedUserId || '').trim();
    const allowedChat = String(s.telegramChatId || '').trim();
    if (!allowedUser && !allowedChat) return true;
    if (allowedUser && String(userId) === allowedUser) return true;
    if (!allowedUser && allowedChat && String(chatId) === allowedChat) return true;
    return false;
  }

  _buildChecklistPayload(chatId, { view = 'a', page = 0, qid = 0 } = {}) {
    const catalog = this.getCatalogCompetitions();
    const active = this.getActiveCompetitions();
    const selectedSet = new Set(active.selected || []);

    const rawSearch = this.queryMap.get(Number(qid)) || '';
    const search = rawSearch.trim().toLowerCase();

    // Asegurar que competiciones ya marcadas sin eventos vivos sigan visibles en la vista 's'
    const catalogMap = new Map(catalog.map((c) => [c.name, c]));
    let pool = [...catalog];
    if (view === 's') {
      for (const name of selectedSet) {
        if (!catalogMap.has(name)) {
          pool.push({ name, country: '', count: 0, isPreset: false });
        }
      }
    }

    if (search) {
      pool = pool.filter((c) =>
        c.name.toLowerCase().includes(search) || String(c.country || '').toLowerCase().includes(search)
      );
    }

    if (view === 's') {
      pool = pool.filter((c) => selectedSet.has(c.name)).sort((a, b) => a.name.localeCompare(b.name));
    } else if (view === 'az') {
      pool = [...pool].sort((a, b) => a.name.localeCompare(b.name));
    } else {
      pool = [...pool].sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        if (Boolean(b.isPreset) !== Boolean(a.isPreset)) return b.isPreset ? 1 : -1;
        return a.name.localeCompare(b.name);
      });
    }

    const PAGE_SIZE = 10;
    const totalPages = Math.max(1, Math.ceil(pool.length / PAGE_SIZE));
    const safePage = Math.max(0, Math.min(Number(page) || 0, totalPages - 1));
    const slice = pool.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

    const statusLine = active.enabled
      ? `🟢 <b>ACTIVO</b> · Mostrando y operando solo <b>${selectedSet.size}</b> elegidas`
      : `⚪ <b>SIN FILTRO</b> · Mostrando todas las ligas (${catalog.length})`;

    const lines = [
      `📋 <b>Checklist de Competiciones</b>`,
      `Filtro: ${statusLine}`,
    ];
    if (rawSearch) {
      lines.push(`🔎 Búsqueda: <code>${escHtml(rawSearch)}</code>`);
    }
    lines.push(
      `Vista: ${view === 's' ? 'Solo marcadas' : view === 'az' ? 'Alfabética (A-Z)' : 'Más partidos'} · Pág. <b>${safePage + 1}/${totalPages}</b> (${pool.length} ligas)`,
      `<i>Toca una liga para marcar/desmarcar o escribe <code>/ligas spain</code> para filtrar.</i>`
    );

    const keyboard = [];
    for (const c of slice) {
      const idx = this._getCompIdx(c.name);
      const check = selectedSet.has(c.name) ? '✅' : '⬜';
      const prefix = c.country ? `[${c.country}] ` : '';
      const label = truncateLabel(`${check} ${prefix}${c.name} (${c.count})`);
      keyboard.push([{ text: label, callback_data: `lg:t:${idx}:${view}:${safePage}:${qid}` }]);
    }

    keyboard.push([
      { text: `${view === 'a' ? '• ' : ''}🔥 Partidos`, callback_data: `lg:v:a:0:${qid}` },
      { text: `${view === 'az' ? '• ' : ''}🔤 A-Z`, callback_data: `lg:v:az:0:${qid}` },
      { text: `${view === 's' ? '• ' : ''}✅ Marcadas (${selectedSet.size})`, callback_data: `lg:v:s:0:${qid}` },
    ]);

    if (totalPages > 1) {
      keyboard.push([
        { text: '⬅️ Ant', callback_data: `lg:v:${view}:${Math.max(0, safePage - 1)}:${qid}` },
        { text: `📄 ${safePage + 1}/${totalPages}`, callback_data: 'lg:noop' },
        { text: 'Sig ➡️', callback_data: `lg:v:${view}:${Math.min(totalPages - 1, safePage + 1)}:${qid}` },
      ]);
    }

    const markAllLabel = search && pool.length <= 25 ? `✅ Marcar (${pool.length})` : '✅ Marcar pág.';
    keyboard.push([
      { text: '⭐ Top + Abiertas', callback_data: `lg:pre:${qid}` },
      { text: markAllLabel, callback_data: `lg:all:${view}:${safePage}:${qid}` },
      { text: '🧹 Limpiar', callback_data: `lg:clr:${qid}` },
    ]);

    keyboard.push([
      active.enabled
        ? { text: `🟢 Filtro ACTIVO (tocar para ver TODAS)`, callback_data: `lg:m:0:${view}:${safePage}:${qid}` }
        : { text: `⚪ Activar filtro (${selectedSet.size} elegidas)`, callback_data: `lg:m:1:${view}:${safePage}:${qid}` },
    ]);

    const appUrl = this.getEffectiveMiniAppUrl ? this.getEffectiveMiniAppUrl() : '';
    if (/^https:\/\//i.test(appUrl) && /^\d+$/.test(String(chatId))) {
      keyboard.push([{ text: '📊 Abrir Magic Market Bot', web_app: { url: appUrl } }]);
    }

    return {
      text: lines.join('\n'),
      reply_markup: { inline_keyboard: keyboard },
      meta: { totalItems: pool.length, totalPages, safePage, sliceNames: slice.map((x) => x.name), filteredNames: pool.map((x) => x.name), hasSearch: Boolean(search) },
    };
  }

  _buildPanelPayload(chatId) {
    const st = this.getStatusSummary();
    const text = [
      `📊 <b>Magic Market Bot Manager</b> (Simulación 0% com)`,
      `Feed: <b>${escHtml(st.feedLabel)}</b>`,
      `Competiciones: <b>${st.filterEnabled ? `${st.selectedCount} filtradas` : `Todas (${st.totalCompetitions})`}</b>`,
      `Partidos visibles: <b>${st.visibleEvents}</b> de ${st.totalEvents}`,
      `Abiertas: <b>${st.openTrades}</b> · P/L: <b>${st.totalNetUsdt >= 0 ? '+' : ''}$${st.totalNetUsdt.toFixed(2)} USDT</b>`,
    ].join('\n');

    const keyboard = [[{ text: '📋 Configurar Competiciones (/ligas)', callback_data: 'lg:open' }]];
    const appUrl = this.getEffectiveMiniAppUrl ? this.getEffectiveMiniAppUrl() : '';
    if (/^https:\/\//i.test(appUrl) && /^\d+$/.test(String(chatId))) {
      keyboard.push([{ text: '📊 Abrir Magic Market Bot', web_app: { url: appUrl } }]);
    }
    return { text, reply_markup: { inline_keyboard: keyboard } };
  }

  async handleUpdate(upd) {
    if (!upd) return;

    if (upd.message && upd.message.text) {
      const msg = upd.message;
      const chatId = msg.chat?.id;
      const userId = msg.from?.id;
      if (!this._isAuthorized(userId, chatId)) return;

      const raw = String(msg.text).trim();
      const match = raw.match(/^\/([a-z0-9_]+)(?:@[a-z0-9_]+)?(?:\s+(.*))?$/i);
      if (!match) return;

      const cmd = match[1].toLowerCase();
      const arg = (match[2] || '').trim();

      if (cmd === 'ligas' || cmd === 'competiciones') {
        const qid = this._registerQuery(arg);
        const payload = this._buildChecklistPayload(chatId, { view: 'a', page: 0, qid });
        await this.telegram.sendMessageTo(chatId, payload.text, { reply_markup: payload.reply_markup });
        return;
      }

      if (cmd === 'panel' || cmd === 'start') {
        const payload = this._buildPanelPayload(chatId);
        await this.telegram.sendMessageTo(chatId, payload.text, { reply_markup: payload.reply_markup });
      }
      return;
    }

    if (upd.callback_query) {
      const cb = upd.callback_query;
      const chatId = cb.message?.chat?.id;
      const messageId = cb.message?.message_id;
      const userId = cb.from?.id;
      const data = String(cb.data || '');

      if (!data.startsWith('lg:')) return;
      if (!this._isAuthorized(userId, chatId)) {
        await this.telegram.answerCallbackQuery(cb.id, 'No autorizado para controlar este bot.', true);
        return;
      }

      if (data === 'lg:noop') {
        await this.telegram.answerCallbackQuery(cb.id);
        return;
      }

      if (data === 'lg:open') {
        const payload = this._buildChecklistPayload(chatId, { view: 'a', page: 0, qid: 0 });
        await this.telegram.sendMessageTo(chatId, payload.text, { reply_markup: payload.reply_markup });
        await this.telegram.answerCallbackQuery(cb.id);
        return;
      }

      const parts = data.split(':');
      const action = parts[1];
      let view = 'a';
      let page = 0;
      let qid = 0;
      let toast = '';

      if (action === 'v') {
        view = parts[2] || 'a';
        page = Number(parts[3] || 0);
        qid = Number(parts[4] || 0);
      } else if (action === 't') {
        const idx = Number(parts[2]);
        view = parts[3] || 'a';
        page = Number(parts[4] || 0);
        qid = Number(parts[5] || 0);
        const compName = this.idxToComp[idx];
        if (compName) {
          const cur = this.getActiveCompetitions();
          const set = new Set(cur.selected || []);
          let nextEnabled = cur.enabled;
          if (set.has(compName)) {
            set.delete(compName);
            if (set.size === 0) nextEnabled = false;
            toast = `Desmarcada: ${compName}`;
          } else {
            set.add(compName);
            nextEnabled = true;
            toast = `Marcada: ${compName}`;
          }
          this.setActiveCompetitions({ enabled: nextEnabled, selected: [...set] });
        }
      } else if (action === 'pre') {
        qid = Number(parts[2] || 0);
        const presets = this.getCatalogCompetitions().filter((c) => c.isPreset).map((c) => c.name);
        this.setActiveCompetitions({ enabled: presets.length > 0, selected: presets });
        view = 's';
        page = 0;
        toast = presets.length
          ? `Activadas ${presets.length} ligas Top/Abiertas`
          : 'No hay ligas Top/Abiertas cargadas aún';
      } else if (action === 'all') {
        view = parts[2] || 'a';
        page = Number(parts[3] || 0);
        qid = Number(parts[4] || 0);
        const snap = this._buildChecklistPayload(chatId, { view, page, qid });
        const cur = this.getActiveCompetitions();
        const set = new Set(cur.selected || []);
        const toAdd = snap.meta.hasSearch && snap.meta.filteredNames.length <= 25
          ? snap.meta.filteredNames
          : snap.meta.sliceNames;
        for (const name of toAdd) set.add(name);
        this.setActiveCompetitions({ enabled: set.size > 0, selected: [...set] });
        toast = `Marcadas +${toAdd.length} ligas (Total: ${set.size})`;
      } else if (action === 'clr') {
        qid = Number(parts[2] || 0);
        this.setActiveCompetitions({ enabled: false, selected: [] });
        view = 'a';
        page = 0;
        toast = 'Lista limpiada (mostrando todas)';
      } else if (action === 'm') {
        const targetEnabled = parts[2] === '1';
        view = parts[3] || 'a';
        page = Number(parts[4] || 0);
        qid = Number(parts[5] || 0);
        const cur = this.getActiveCompetitions();
        if (targetEnabled && (!cur.selected || cur.selected.length === 0)) {
          await this.telegram.answerCallbackQuery(cb.id, 'Marca al menos 1 competición primero.', true);
          return;
        }
        this.setActiveCompetitions({ enabled: targetEnabled, selected: cur.selected || [] });
        toast = targetEnabled ? 'Filtro activado' : 'Filtro desactivado (mostrando todas)';
      }

      const nextPayload = this._buildChecklistPayload(chatId, { view, page, qid });
      if (chatId && messageId) {
        await this.telegram.editMessageText(chatId, messageId, nextPayload.text, {
          reply_markup: nextPayload.reply_markup,
        });
      }
      await this.telegram.answerCallbackQuery(cb.id, toast);
    }
  }

  start() {
    if (this.running) return;
    const s = this.getSettings();
    if (!s.telegramBotToken) return;
    this.running = true;
    this.telegram.setMyCommands([
      { command: 'ligas', description: 'Checklist de competiciones para Mini App y estrategias' },
      { command: 'competiciones', description: 'Filtrar competiciones activas' },
      { command: 'panel', description: 'Ver resumen y abrir Mini App' },
    ]).catch(() => {});
    this.loopPromise = this._pollLoop();
  }

  async _pollLoop() {
    while (this.running) {
      const s = this.getSettings();
      if (!s.telegramBotToken) {
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }
      this.abortCtrl = new AbortController();
      const res = await this.telegram.getUpdates({
        offset: this.offset,
        timeout: 20,
        signal: this.abortCtrl.signal,
      });
      this.abortCtrl = null;
      if (!this.running) break;

      if (res && res.ok && Array.isArray(res.result)) {
        for (const upd of res.result) {
          this.offset = Math.max(this.offset, (upd.update_id || 0) + 1);
          try {
            await this.handleUpdate(upd);
          } catch (err) {
            console.warn('[TelegramBot] Error procesando update:', err.message);
          }
        }
      } else if (!res?.aborted) {
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  async stop() {
    this.running = false;
    if (this.abortCtrl) {
      try {
        this.abortCtrl.abort();
      } catch {}
      this.abortCtrl = null;
    }
    if (this.loopPromise) {
      await this.loopPromise.catch(() => {});
      this.loopPromise = null;
    }
  }
}

module.exports = { verifyTelegramInitData, TelegramService, TelegramCommandPoller };
