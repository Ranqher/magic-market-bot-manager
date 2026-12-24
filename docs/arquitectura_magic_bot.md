# Arquitectura del Simulador Magic Market Bot Manager

## 1. Visión general
Este módulo en Node.js replica las reglas de **BF Bot Manager V3** (`docs/bfbm_manual.txt` §14) conectadas directamente al flujo en tiempo real de **MagicMarkets API v2** (0 % comisión, cuotas decimales y liquidez en USDT) en **Modo Simulación** (*paper trading*), con una interfaz web compatible como **Telegram Mini App** sobre Cloudflare Tunnel.

- **Puerto por defecto:** `3040` (no interfiere con otros procesos Node.js en `3000`).
- **Arranque:** `npm start` $\to$ abre localmente en `http://localhost:3040`.
- **Conversión de cuotas `against` (MagicMarkets $\leftrightarrow$ Lay Betfair):**
  - En MagicMarkets, `against,h` publica la cuota decimal $A$ del evento "No-Local", y el stake en USDT representa directamente tu **responsabilidad máxima**.
  - Equivalencia exacta a cuota Lay tradicional: $L = \frac{A}{A - 1}$, y beneficio neto con `0 %` de comisión: $+R \cdot (A - 1) = +\frac{R}{L - 1}$.

---

## 2. Las Dos Familias de Estrategias

### Familia 1 — `AUTO` (100 % Automática)
Aplica los filtros estadísticos validados en tu base histórica: **solo Ligas Domésticas Abiertas** (excluyendo copas nacionales, Champions/Europa/Conference League y selecciones), delay tras cambio de estado (`15–30 s`), control de `Back/Lay Ratio %`, `Overround` y liquidez mínima en USDT:
1. **`AUTO LH PRE` / `AUTO LA PRE`**: Lay pre-partido (`-5 min` a `-5 s`) solo en rango `1.40 – 1.65` (evitando favoritos extremos `< 1.39`).
2. **`AUTO LH LIVE 1-0` / `AUTO LA LIVE 0-1`**: Lay en vivo (min `1–80`, `0` rojas rival) cuando el favorito pre-partido (`1.30 – 1.70`) se pone `1-0` o `0-1` (Lay `1.15 – 1.46`).
3. **`AUTO 3D LH FREEBET` / `AUTO 3D LA FREEBET`** *(pausadas por defecto para comparar)*: Misma entrada `1-0`/`0-1`, con salida **Freebet 3D** al empatar/remontar (`minProfit >= 30%`): vuelca el beneficio en **Freebet al favorito** hasta el minuto `75`, y pasa a **Hedge repartido** entre `76–120`.

### Familia 2 — `SEMI` (Cadena de 4 eslabones cruzados + `3D` opcionales)
Solo requiere marcar la casilla **`⭐ My S.`** en el **primer eslabón** (`BH PRE` para apoyar al Local o `BA PRE` para apoyar al Visitante). Cada estrategia se mantiene separada en par `Local` / `Visitante` para aislar su `P/L`, `Strike %` y `ROI`, replicando el encadenamiento direccional de BFBM `2.0` / `PRO` (`onlyIfStrategyHasBetsId`):

- **Rama Local** (marcas `⭐ My S.` únicamente en Local `1`):
  1. **`SEMI BH PRE`** (`semi-bh-pre`): `BACK` Local pre-partido (`1.25 – 20.0`, `⭐ My S.`). Activa `SEMI LA PRE`.
  2. **`SEMI LA PRE`** (`semi-la-pre`): `LAY` Visitante pre-partido (`1.01 – 6.00`, si `SEMI BH PRE` apostó). Activa `SEMI BH LIVE`.
  3. **`SEMI BH LIVE`** (`semi-bh-underdog-01`): `BACK` Local en vivo (`2.00 – 100.0`, `0-1` o `0-2`, min `1–85`, si `SEMI LA PRE` apostó). Activa `SEMI LA LIVE`.
  4. **`SEMI LA LIVE`** (`semi-la-live-01`): `LAY` Visitante en vivo (`1.01 – 3.50`, `0-1` o `0-2`, min `1–85`, si `SEMI BH LIVE` apostó).
- **Rama Visitante** (marcas `⭐ My S.` únicamente en Visitante `2`):
  1. **`SEMI BA PRE`** (`semi-ba-pre`): `BACK` Visitante pre-partido (`1.25 – 20.0`, `⭐ My S.`). Activa `SEMI LH PRE`.
  2. **`SEMI LH PRE`** (`semi-lh-pre`): `LAY` Local pre-partido (`1.01 – 6.00`, si `SEMI BA PRE` apostó). Activa `SEMI BA LIVE`.
  3. **`SEMI BA LIVE`** (`semi-ba-underdog-10`): `BACK` Visitante en vivo (`2.00 – 100.0`, `1-0` o `2-0`, min `1–85`, si `SEMI LH PRE` apostó). Activa `SEMI LH LIVE`.
  4. **`SEMI LH LIVE`** (`semi-lh-live-10`): `LAY` Local en vivo (`1.01 – 3.50`, `1-0` o `2-0`, min `1–85`, si `SEMI BA LIVE` apostó).
- **Variantes 3D independientes** *(pausadas por defecto)*: **`SEMI 3D LH FREEBET`** / **`SEMI 3D LA FREEBET`** con `My S.` directo, Freebet al favorito hasta el min `75` y Hedge del `76–120`.

---

## 3. Cómo conectarlo como Mini App de Telegram usando tu Cloudflare actual
1. **Segundo bot en `@BotFather` (gratis):** crea un bot nuevo (ej. `MagicMarketManagerBot`) para obtener un `TELEGRAM_BOT_TOKEN` exclusivo y no chocar con el otro bot que ya corres.
2. **Tu `TELEGRAM_ALLOWED_USER_ID`:** pídele tu ID a `@userinfobot`. Cuando entres por Cloudflare, el servidor verifica criptográficamente `Telegram.WebApp.initData` con tu bot token y **solo deja entrar a tu User ID** (en `localhost:3040` entra directo).
3. **Añadir ruta en tu Cloudflare Tunnel existente:**
   - Si usas túnel con dominio propio en Zero Trust: agrega un *Public Hostname* nuevo (ej. `magic.tudominio.com`) apuntando a `http://localhost:3040`.
   - Si usas túnel rápido sin dominio: corre `cloudflared tunnel --url http://localhost:3040` en otra consola.
4. **Vincular el botón en 1 clic:** en la pestaña **Ajustes & Log** de `http://localhost:3040`, pega tu `TELEGRAM_BOT_TOKEN`, tu `User ID` y tu URL `https://...`, guarda y pulsa **Configurar Botón Mini App**.

---

## 4. Protecciones anti-VAR / aperturas fantasma
- **Confirmación de gol con Under 0.5 / 1.5** (`market.useOuConfirm`, `exit.useOuConfirm`): con `N` goles en el marcador, `Under L` con `L < N` debe estar suspendido/retirado/inexistente y `Under L` con `L > N` debe seguir vivo (mercado `ou`, `for|against,under,<línea>`). Si no coincide, **no se abre ni se hace Hedge** y se reintenta en el siguiente tick sin consumir `Máx / corredor`.
- **Mercado Under nunca visto:** `ouUnknownPolicy = ALLOW` (por defecto) o `BLOCK`.
- **Reapertura del libro 1X2:** si las cuotas 1X2 desaparecen (gol/VAR) y vuelven, se reinicia el `Delay estado/gol`.
