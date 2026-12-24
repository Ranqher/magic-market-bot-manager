# Especificación Técnica de Estrategias — BF Bot Manager V3

Documento generado al cruzar los archivos XML de configuración y respaldo en `@extracted/Bf Bot Manager V3/` con el manual oficial `docs/bf_bot_manager_manual_version_3_0.pdf` (edición 3.1.30, 632 páginas), extraído en `docs/bfbm_manual.txt`.

---

## 1. Arquitectura de Ejecución y Ajustes Globales del Bot

### 1.1 Ciclo de evaluación de reglas (Manual §14, pp. 329–331)
Cada vez que el bot descarga precios del mercado desde la API de Betfair (o datos diferidos en modo simulación), evalúa todas las estrategias activas en el siguiente orden estricto. Dentro de cada pestaña, las reglas se ejecutan **de arriba hacia abajo**:

1. **Safety rules** (`StandaloneConditions` / límites globales): bloquean la estrategia si se incumple un límite de seguridad o permiten notificaciones (p. ej. `TelegramCondition`).
2. **After bet rules** (`BetConditions`): supervisan las apuestas iniciales ya colocadas para ejecutar cierres o coberturas (`HedgeCondition`).
3. **Market conditions** (`MarketConditions`): filtran el mercado completo. Si **una sola** regla de mercado falla, se omite todo el mercado.
4. **Selection conditions** (`SelectionConditions`): evalúan cada corredor/selección por separado y asignan el tipo de apuesta (`BACK` o `LAY`).
5. **Price settings** (`PreStakeConditions`): calculan la cuota solicitada (`PriceRuleCondition`).
6. **Staking rules** (`StakeConditions`): calculan el tamaño de apuesta/responsabilidad (`PercentOfBettingBankCondition`, `LiabilityAmountToWinCondition`, `TipsCondition`) y envían la orden al exchange.

> **Nota de ordenación en Staking (Manual pp. 330, 526):** En las estrategias con `TipsCondition`, `TipsCondition` aparece antes que `PercentOfBettingBankCondition` y `LiabilityAmountToWinCondition` (el manual advierte que `Level/initial stake` o `Percent of betting bank` deben situarse primero si se usan puntos de tipster multiplicativos; aquí `IgnoreTipStake=false` e `IgnoreTipPoints=false`, por lo que si los CSV traen puntos o stake explícitos pueden interactuar con el cálculo).

### 1.2 Convenciones internas del XML en `@extracted`
- **Tiempos en `.NET TimeSpan` ticks:** `1 segundo = 10.000.000 ticks` (`1e7`). Ejemplos reales en nuestras configuraciones: `50000000` = 5 s, `100000000` = 10 s, `150000000` = 15 s, `300000000` = 30 s, `18000000000` = 30 min, `36000000000` = 1 h, `71400000000` = 1 h 59 min, `90000000000` = 2 h 30 min, `249000000000` = 6 h 55 min.
- **Posiciones de corredor (`RunnerPosition` / `SelectionIndex`) en Fútbol (Manual §14.2.3, p. 444 y verificado en `results.xml`):**
  - En `MATCH_ODDS`: posición `1` = Equipo Local (*Home*), posición `2` = Equipo Visitante (*Away*), posición `3` = Empate (*Draw*).
  - En `OVER_UNDER_X`: posición `1` = *Under*, posición `2` = *Over*.
  - En `CORRECT_SCORE` (usado por `BetIfSpecificSelectionInRangeCondition` con `SelectionIndex` base-0):
    - `SelectionIndex="0"` (posición 1) = **`0 - 0`**
    - `SelectionIndex="1"` (posición 2) = **`0 - 1`**
    - `SelectionIndex="2"` (posición 3) = **`0 - 2`**
    - `SelectionIndex="4"` (posición 5) = **`1 - 0`**
    - `SelectionIndex="5"` (posición 6) = **`1 - 1`**
    - `SelectionIndex="8"` (posición 9) = **`2 - 0`**
    - `SelectionIndex="16"` (posición 17) = *Any Other Home Win* (*Any Unquoted* en el manual, p. 466)
- **Determinación de favoritos y registro de datos (Manual §9.1.7–9.1.8, pp. 296–301):**
  - `FavoriteSelectionType`: `Chance` en casi todas las estrategias (`chance = 1 / ((BackPrice + LayPrice) / 2)`), salvo 8 estrategias (`CG LA`, `CG LH`, `CG CO LA`, `CG CO LH`, `PRO LH PRE`, `PRO LH LIVE`, `PRO CO LH PRE`, `PRO CO LH LIVE`) que tienen `RunnerPosition`. Como las 36 estrategias automatizadas seleccionan por `RunnerByPosition` y no por `FavoriteByPosition`, esta diferencia no altera la selección apostada.
  - `UseFavoritePositionsFromBeforeInPlay="false"` en las 36 estrategias automatizadas (`true` solo en `Manual bets`).
  - Grabación de precios (`RD*`): en las 36 estrategias automatizadas `RDRecordPricesBeforeInPlay="true"`, `RDRecordPricesDuringInPlay="false"`, `RDBackLayRatio="25"` (%) y `RDTimeToStartRecordingMinMaxPrices="18000000000"` (30 minutos antes del inicio).
  - Límites de exposición por estrategia: `MaxBetLiability="2000"` en todas; `MaxNumOfBetsPerEvent="10000"`; `MaxNumOfBetsPerRunner` = `3` (`VOLUMEN`, `3D`, `PRO CO LA LIVE`) o `4` (`CG`, resto de `CG CO`, `PRO`, `PRO CO`); `MaxNumOfBetsPerMarket` = `100` (`VOLUMEN`, `3D`) o `50` (`CG`, `CG CO`, `PRO`, `PRO CO`).

### 1.3 Configuración global del bot (`@extracted/Bf Bot Manager V3/*.xml`)

| Archivo XML | Propósito y referencia en Manual | Parámetros exactos configurados |
|---|---|---|
| `autoload_settings.xml` | Autocarga de mercados (Manual §7.1.2, pp. 156–157) | Perfil `GENERAL` activo: carga mercados de **Fútbol** (`EventType Id=1`) para los próximos **3 días** (`Days=3`), exclusivamente `MATCH_ODDS` y `CORRECT_SCORE`, en **33 competiciones** (ligas europeas principales y secundarias, UCL, UEL, UECL, Libertadores, Sudamericana, Brasileirão Serie A, etc.). Recarga automática cada **06:55:00** (`249000000000` ticks). |
| `market_monitoring.xml` | Monitorización y refresco API (Manual §7.5.12, pp. 242–249) | Empieza a monitorizar **10 minutos antes** del inicio (`6000000000` ticks), con tasa de refresco de **1000 ms** (`RefreshRateIntervalMS=1000`, 5 mercados/petición = 300 chequeos/min), timeout a In-Play de **45 s**, tipo `UNTIL_CLOSED`, límite de **10.000 mercados** simultáneos (`NumberOfMarketsToMonitor=10000`). Limpieza: elimina mercados cerrados **sin apuestas** (`RemoveClosedMarketsWithoutAnyBets=true`), mercados cerrados tras `2592000000000` ticks (72 h), y mantiene historial hasta 48 h si aplica. **Nota crítica:** Aunque las estrategias tienen `RD` a 30 min, `market_monitoring.xml` solo descarga precios desde **10 min antes** del inicio (`p. 242, 301`). |
| `steamers_drifters_settings.xml` | Registro global Steamers/Drifters (Manual §10.1, p. 311) | Ratio máximo Back/Lay `15%` (`SteamersDriftersBackLayRatio=15`) sobre mercados `MATCH_ODDS`. |
| `tips_schedules.xml` | Importación automática de tips (Manual §7.3.22, p. 194 y §14.4.7, pp. 524–526) | 2 URLs inactivas (`botskipper.com`, `noplacar.com.br`) y **1 archivo local activo**: `C:\Users\Hades\Desktop\Nube General\BFBM\BL_247.csv` recargado cada **60 segundos** (`ReloadInterval=600000000` ticks). En el workspace existe `Bf Bot Manager V3/bl_247.csv` con columnas `Provider, EventId, MarketId, SelectionId, BetType, SelectionName` (valores `back_24/7`, `lay_24/7`, `BetType=UNKNOWN`). |
| `selected_tips_columns.xml` | Columnas de tips seleccionadas (Manual §7.3.18, pp. 181–191) | Activas (`Selected=true`): `Provider`, `EventId`, `MarketId`, `SelectionId`, `BetType`, `SelectionName`. Ignora `Price`, `Size`, `Points`, `MinPrice`, `MaxPrice`, `BSP`. |
| `upload_tips_settings.xml` | Subida FTP de tips (Manual §7.5.10 / FTP) | Activo (`AutoUpload=true`), cada **24 horas** (`864000000000` ticks) por FTP a `ftpupload.net` (`htdocs/bl_247`). |

---

## 2. Catálogo Maestro de Reglas y Parámetros XML (Cruzado con el Manual v3.0)

En `multiple_strategies_conditions.xml` y `temp_duplicated_strategies.xml` intervienen **24 clases `xsi:type`** distintas (22 reglas de condición, 1 estrategia manual `ManualBetsStrategy` y 1 sub-condición anidada `IPDataConditionCondition` dentro de `HedgeCondition`).

### 2.1 Market Conditions (`<MarketConditions>`) — Filtros globales del mercado

1. **`EventTypeCondition`** — *Events filter* (**Manual §14.1.1, p. 336**)
   - **Lógica:** Permite apostar únicamente en los IDs de deporte de Betfair listados en `<Events><string>`.
   - **En nuestras estrategias:** `<Events><string>1</string></Events>` = **Fútbol** (en las 36 estrategias).

2. **`MarketTypeCondition`** — *Markets filter* (**Manual §14.1.2, pp. 337–340**)
   - **Lógica:** Filtra el tipo de mercado exacto en `<Markets><string>` (soporta filtros por texto *like*, *In-Play*, *BSP* y exclusión de submercados).
   - **En nuestras estrategias:** `MATCH_ODDS` en las 36 estrategias (`OnlyInPlayMarkets=false`, `OnlyBSPMarkets=false`, `AllowBettingOnFootballHomeTeam=true`, `AllowBettingOnFootballHomeAwayTeam=false`).

3. **`TimeToBetCondition`** — *Time to bet* (**Manual §14.1.10, pp. 351–352**)
   - **Lógica:** Define la ventana temporal respecto al inicio programado del evento (*Start Time* / paso a *In-Play*). Depende de que el mercado esté cargado y siendo monitorizado.
   - **Parámetros XML clave:**
     - `BetBeforeInPlay` + `BeforeInPlay` (ticks antes del inicio) + `StopBeforeInPlay` + `StopBeforeInPlayTicks` (cuándo detenerse antes del inicio) + `KeepBettingInPlay` (si sigue en vivo).
     - `BetAfterInPlay` + `AfterInPlay` (espera tras ponerse en vivo) + `BettingInPlay` (duración máxima permitida en vivo).
     - `IgnoreDate=true`, todos los días de la semana activos, `OnlyBettingDuringSelectedHours=false`.
   - **En nuestras estrategias:**
     - **PRE (`VOLUMEN PRE`, `3D PRE`, `PRO PRE`):** `BetBeforeInPlay=true` desde `300s` (5 min) antes del inicio y `StopBeforeInPlay=true` a `5s` antes del inicio (salvo `PRO CO LH PRE` con `KeepBettingInPlay=true`, `BettingInPlay=9000s` [2h 30m]).
     - **LIVE (`VOLUMEN LIVE`, `3D LIVE`, `CG`, `CG CO`, `PRO LIVE`, `PRO CO LIVE`):** `BetBeforeInPlay=false`, `BetAfterInPlay=true` a partir de `10s` (`VOLUMEN`/`3D`) o `5s` (`CG`/`CG CO`/`PRO`/`PRO CO`) tras pasar a In-Play, con ventana `BettingInPlay` de `3600s` (1h en `VOLUMEN`/`3D`), `7140s` (1h 59m en `CG`/`CG CO`) o `9000s` (2h 30m en `PRO`/`PRO CO`). *(Nota: en `VOLUMEN`/`3D` donde `TimeRuleCondition` llega al min 80–85, si `BettingInPlay=3600s` está activo como límite real en el bot, tras 60 min de reloj real desde el inicio del In-Play dejaría de apostar; el manual señala en p. 377 que `Time to bet` usa tiempo transcurrido desde In-Play incluyendo el descanso de ~15 min).*

4. **`TimeRuleCondition`** — *Football - Match minute* (**Manual §14.1.26, pp. 376–378**)
   - **Lógica:** Permite apostar únicamente cuando el minuto oficial del partido (recibido del feed de 3.ª parte / SportMonks o Inplayscanner) está dentro del rango `[MinValue, MaxValue]`. Si no hay feed de minuto en vivo, **bloquea** la apuesta (a diferencia de `TimeToBetCondition`, p. 377).
   - **En nuestras estrategias:**
     - Nivel mercado (entrada): `0–85` min (`PP/3D LH/LA LIVE`), `0–80` min (`PP/3D ☣`, `PRO LIVE`, `PRO CO LIVE`), `0–90` min (`CG`, `CG CO`).
     - Anidado dentro de `HedgeCondition` (salida): `0–120` min en `CG CO` y `PRO CO`, y doble bloque `0–89` + `90–120` min en `3D`.

5. **`IPDataConditionCondition`** — *Football – In play statistics* (**Manual §14.1.32, pp. 382–387**)
   - **Lógica:** Filtra por estadísticas en vivo (SportMonks, actualizadas cada 30 s). Permite comparar estadísticas de Local/Visitante/Total contra umbrales `[Min, Max]` o entre equipos.
   - **En nuestras estrategias:** Aparece **1 vez**, anidado en el segundo `HedgeCondition` de `3D LA LIVE ☣` (`240928-WBB3N9`), con `IpDataType="MINUTES"`, `Team="Total"`, `Min="0"`, `Max="89"`, `WhenStatsSatisfied="true"` (equivalente funcional a exigir minuto de estadística `0–89` para ese hedge).

6. **`MarketStatusChangeCondition`** — *Market status change delay* (**Manual §14.1.57, p. 425**)
   - **Lógica:** Bloquea la colocación de apuestas durante `<Delay>` ticks después de cualquier cambio de estado del mercado (p. ej. suspensión tras un gol o tarjeta roja, o transición a In-Play), dando margen a que el feed de marcador/estadísticas (refresco cada 30 s) se actualice y evitar apostar con el marcador desfasado.
   - **En nuestras estrategias:** `300000000` ticks (**30 s**) en estrategias PRE (`VOLUMEN PRE`, `3D PRE`) y `150000000` ticks (**15 s**) en estrategias LIVE (`VOLUMEN LIVE`, `3D LIVE`, `CG`, `PRO PRE/LIVE`, y `CG BH`/`CG BA`/`CG LH`; ausente en `CG LA`, `CG CO` y `PRO CO LIVE`).

7. **`MatchEventCondition`** — *Football – Match events* (**Manual §14.1.37, pp. 405–407**)
   - **Lógica:** Comprueba el conteo de eventos (`MatchEventType`: `Goal`, `RedCard`, etc.) de `Team` (`Home` o `Away`) entre `[FromMinute, ToMinute]` usando `Operator` (`LessOrEqual`, etc.) contra `NumberOfMatchEvents`.
   - **En nuestras estrategias:**
     - **Control de tarjetas rojas (`RedCard`, min 0–90):**
       - `VOLUMEN`, `3D`, `CG CO`, `CG BH`, `CG BA`, `CG LH`: exige `<= 1` tarjeta roja del equipo objetivo (las estrategias sobre Local `LH`/`BH` vigilan rojas del `Away`; las sobre Visitante `LA`/`BA` vigilan rojas del `Home`, salvo `CG CO BH` que vigila `Home <= 1`).
       - `PRO` y `PRO CO`: más estricto, exige **`0` tarjetas rojas** (`<= 0`, min 0–90; las `BH`/`LA` sobre `Home`, las `BA`/`LH` sobre `Away`).
     - **Excepción en `CG LA` (`240929-L6YDV8`):** Además de no tener `RedCard`, usa `MatchEventType="Goal"`, `Team="Home"`, `Operator="LessOrEqual"`, `NumberOfMatchEvents="1"` (0–90 min): solo entra Lay Away si el equipo local lleva **≤ 1 gol** anotado.

8. **`BetWhenScoreCondition`** — *Football - Bet when score* (**Manual §14.1.20, pp. 362–364**)
   - **Lógica:** Solo permite apostar si el marcador actual (`CheckHTScore=false`) coincide con alguno de los `<SelectedScores>`. Por defecto usa el servicio nativo de live scores de 3.ª parte (SportMonks); si `CheckBothLiveScoreServices=false`, no exige confirmación cruzada con Futodds/Inplaytrading/Correct Score.
   - **En nuestras estrategias:**
     - `VOLUMEN LIVE` y `3D LIVE` (no tóxicos): `LH` exige ventaja local `1-0` o `2-0`; `LA` exige ventaja visitante `0-1` o `0-2`.
     - `VOLUMEN LIVE ☣` y `3D LIVE ☣`: restringen solo a ventaja de 2 goles (`2-0` en `LH ☣`, `0-2` en `LA ☣`).
     - `CG` y `CG CO` Lay (`LH`/`LA`): marcadores con ventaja local (`1-0, 2-0, 2-1, 3-1, 3-2, 4-2, 4-3, 5-3, 5-4` en `LH`) o visitante (`0-1, 0-2, 1-2, 1-3, 2-3, 2-4, 3-4, 3-5, 4-5` en `LA`).
     - `CG` y `CG CO` Back (`BH`/`BA`): en `BH` cuando Local NO va ganando (empates o derrotas hasta 4-5: `0-0, 0-1, 0-2, 1-1, 1-2, 1-3, 2-2, 2-3, 2-4, 3-3, 3-4, 3-5, 4-4, 4-5`); en `BA` cuando Visitante gana/empata/pierde (casi todos los marcadores de `0-0` a `5-5`).
     - `PRO LIVE` y `PRO CO LIVE`: `1-0, 2-0` en `LH`/`BA` y `0-1, 0-2` en `LA`/`BH`.

9. **`TradedVolumeCondition`** — *Traded volume* (**Manual §14.1.11, p. 353**)
   - **Lógica:** Omite el mercado si el volumen igualado está fuera del umbral. Con `CheckTradedVolumeFromBeforeInPlay=true`, evalúa el volumen acumulado **antes** de entrar en In-Play (ideal para estrategias Live que solo quieren partidos líquidos pre-partido).
   - **En nuestras estrategias:** Presente en las **12 estrategias de `VOLUMEN` y `3D`**: `SkipIfTradedVolumeBelow="true"`, `BelowThan="5000"` (**≥ \$5.000** igualados en el mercado `MATCH_ODDS`, comprobado desde pre-partido).

10. **`MinMaxPriceCondition`** — *Min/max required price for selection on market* (**Manual §14.1.8, pp. 345–348**)
    - **Lógica:** Regla a nivel **mercado**: si la selección indicada no está en el rango `[MinPrice, MaxPrice]`, se descarta todo el mercado. Con `CheckPricesFromBeforeInPlay="true"`, evalúa los precios grabados con mejor overround en los 5 minutos previos al inicio (o ventana configurada, pp. 297, 347).
    - **En nuestras estrategias:** Presente en las **12 estrategias de `VOLUMEN` y `3D`**: exige que el favorito elegido (`RunnerByPosition="1"` en `LH`, `RunnerByPosition="2"` en `LA`) tuviera pre-partido cuota **1.01 – 1.70** (`BackPrice` en 11 de ellas; `LayPrice` en `PP LH LIVE`). Es decir, solo entra cuando el equipo sobre el que se hace Lay era **favorito claro pre-partido** ($\le 1.70$).

11. **`OverroundCondition`** — *Overrounds* (**Manual §14.1.9, pp. 348–350**)
    - **Lógica:** Mide la madurez/liquidez del libro completo sumando probabilidades implícitas:
      $$\text{Overround}_{\text{Back}} = \sum_{i} \frac{100}{\text{Back}_i}, \qquad \text{Overround}_{\text{Lay}} = \sum_{i} \frac{100}{\text{Lay}_i}$$
      En mercados de 1 ganador (`MATCH_ODDS`), un mercado sano tiene Back Overround ligeramente superior al 100% y Lay Overround ligeramente inferior al 100%.
    - **En nuestras estrategias:** Presente en las **6 estrategias LIVE con confirmación de libro** (`PP LH LIVE`, `PP LA LIVE`, `3D LH LIVE`, `3D LA LIVE`, `3D LH LIVE ☣`, `3D LA LIVE ☣`): exige `Back Overround` entre **100% – 120%** y `Lay Overround` entre **80% – 100%**.

12. **`OnlyIfStrategyHasBetsConditionV2`** — *Only if selected strategies have bets* (**Manual §14.1.17, pp. 358–360**)
    - **Lógica:** Acopla estrategias entre sí en modo **trigger** (`DoNot="false"`) o **blocker** (`DoNot="true"`). Comprueba si las `SelectedStrategies` tienen apuestas en estado `SimpleBetStatus` (`Matched`, `Unmatched`) sobre el mismo **evento** (`SameMarket="false"`, es decir, cualquier mercado del mismo partido) o mismo mercado (`SameMarket="true"`), combinando múltiples estrategias con `StrategiesAndOr` (`And`/`Or`).
    - **En nuestras estrategias:** Es el núcleo de los grupos **`CG`**, **`CG CO`**, **`PRO`** y **`PRO CO`**:
      - `CG BH` bloquea si `CG LA` ya apostó (`DoNot=true`); `CG BA` bloquea si `CG LH` ya apostó.
      - `CG CO` dispara (`DoNot=false`) solo si su homóloga `CG` ya tiene apuesta en ese evento (y `CG CO BH`/`BA` además bloquean si `CG LA`/`LH` ya apostó).
      - `PRO LIVE` y `PRO CO` (Pre y Live) disparan únicamente si la estrategia base `PRO PRE` correspondiente ya tiene apuesta en ese partido (`Matched` en `PRO BH LIVE`; `Matched` o `Unmatched` en las demás).

---

### 2.2 Selection Conditions (`<SelectionConditions>`) — Filtros por selección y tipo de apuesta

13. **`UnmatchedBetsCondition`** — *Max number of Unmatched bets per runner* (**Manual §14.2.15, p. 463**)
    - **Lógica:** Impide apostar en un corredor si ya tiene $\ge N$ apuestas sin igualar (*Unmatched*) de esta estrategia.
    - **En nuestras estrategias:** `MaxNumOfUnmatchedBetsPerRunner="1"` en las 36 estrategias automatizadas.

14. **`MatchedBetsCondition`** — *Max number of Matched bets per runner* (**Manual §14.2.18, p. 467**)
    - **Lógica:** Impide apostar en un corredor si ya tiene $\ge N$ apuestas igualadas (*Matched*) de esta estrategia.
    - **En nuestras estrategias:** `MaxNumOfMatchedBetsPerRunner="1"` en las 36 estrategias automatizadas (combinado con la anterior, limita a 1 entrada activa por corredor aunque `MaxNumOfBetsPerRunner` en la ficha general sea 3 o 4 para permitir apuestas de hedge).

15. **`MinMaxSelectionPriceCondition`** — *Min/max selection price* (**Manual §14.2.13, pp. 457–459**)
    - **Lógica:** Verifica la cuota actual del corredor candidato (al contrario que `MinMaxPriceCondition`, solo filtra la selección evaluada).
    - **En nuestras estrategias:**
      - `VOLUMEN PRE` y `3D PRE`: Lay `1.01 – 1.60` sobre `RunnerByPosition` 1 (LH) o 2 (LA).
      - `VOLUMEN LIVE` y `3D LIVE` (no tóxicos): Lay `1.01 – 1.46`.
      - `VOLUMEN LIVE ☣` y `3D LIVE ☣`: Lay `1.01 – 1.20` (cuota muy baja tras ventaja 2-0 / 0-2).
      - `CG`, `CG CO`, `PRO`, `PRO CO` Lay (`LH`/`LA`): Lay `1.01 – 3.50`.
      - `CG`, `CG CO` Back (`BH`/`BA`) y `PRO LIVE`/`PRO CO LIVE` Back: Back `2.50 – 1000`.
      - `PRO PRE` y `PRO CO PRE` Back (`BH`/`BA`): Back `2.10 – 1000` (en `PRO CO BH/BA PRE` es `2.50 – 1000`).

16. **`BackLayRatioCondition`** — *Back and Lay price ratio* (**Manual §14.2.12, pp. 454–456**)
    - **Lógica:** Evita horquillas (*spreads*) ilíquidas comprobando la diferencia porcentual entre la mejor cuota Lay y la mejor cuota Back:
      $$\text{Odds Ratio} = \left(\frac{\text{Lay Price}}{\text{Back Price}} - 1\right) \times 100\%$$
    - **En nuestras estrategias:** `UseRatio=true`, `BestBackPriceEnum=First`, `BestLayPriceEnum=First`. Configurado en **`15%`** en `3D LH PRE` (`3D LA PRE` no la incluye) y en **`20%`** en `PP LH LIVE`, `PP LA LIVE`, `3D LH LIVE`, `3D LA LIVE`, `3D LH LIVE ☣`, `3D LA LIVE ☣`.

17. **`BetIfSpecificSelectionInRangeCondition`** — *Bet if specific market selection is in price range* (**Manual §14.2.17, pp. 466–467**)
    - **Lógica:** Permite apostar solo si una selección específica (indicada por `SelectionIndex` base-0) de otro mercado (o del mismo mercado) está dentro de `[MinPrice, MaxPrice]`. Requiere que el mercado consultado también esté cargado y monitorizado en el bot (`autoload_settings.xml` carga `MATCH_ODDS` y `CORRECT_SCORE` precisamente por esto).
    - **En nuestras estrategias (dos usos distintos):**
      1. **Confirmación de gol en Betfair vía `CORRECT_SCORE` (en `VOLUMEN LIVE`):**
         - `PP LH LIVE` y `PP LA LIVE`: exige que `SelectionIndex="0"` (`0 - 0`) en `CORRECT_SCORE` tenga `BackPrice` entre **`500 – 1000`**, confirmando en el exchange que el `0 - 0` está liquidado/imposible (hubo al menos 1 gol) sin depender solo del live score de 3.ª parte.
         - `PP LH LIVE ☣` (marcador `2 - 0`): exige `SelectionIndex="4"` (`1 - 0` según `results.xml`) en `CORRECT_SCORE` con `BackPrice` **`500 – 1000`** (confirma que el `1 - 0` ya fue superado).
         - `PP LA LIVE ☣` (marcador `0 - 2`): exige `SelectionIndex="1"` (`0 - 1` según `results.xml`) en `CORRECT_SCORE` con `BackPrice` **`500 – 1000`** (confirma que el `0 - 1` ya fue superado).
      2. **Filtro de cuota del rival en `MATCH_ODDS` (en `CG BH`, `CG BA`, `CG CO BH`, `CG CO BA`):**
         - Cuando la estrategia hace **BACK** al Local (`BH`, `RunnerPosition=1` a Back `2.5–1000`), exige que la selección contraria `SelectionIndex="1"` (Visitante) en `MATCH_ODDS` tenga `LayPrice` **`3.55 – 1000`** (evita apostar si el rival es favorito fuerte o si el empate/rival concentra la cuota baja). Inversamente, en `BA` exige `SelectionIndex="0"` (Local) con `LayPrice` **`3.55 – 1000`**.

18. **`BetTypeByRunnerPositionCondition`** — *Bet type by runner position* (**Manual §14.2.3, pp. 443–445**)
    - **Lógica:** Asigna el tipo de apuesta (`BACK` o `LAY`) a la posición fija en el orden del mercado Betfair (`RunnerPosition`: `1` = Home, `2` = Away en `MATCH_ODDS`). `OnlyOneBetPerRunnerPosition="false"` permite que el hedge o futuras rondas operen en ese mismo corredor.
    - **En nuestras estrategias:** Presente en las 36 estrategias (`LAY` pos 1 en `LH`, `LAY` pos 2 en `LA`, `BACK` pos 1 en `BH`, `BACK` pos 2 en `BA`).

---

### 2.3 Price Settings (`<PreStakeConditions>`) — Fijación de cuota

19. **`PriceRuleCondition`** — *Price rules* (**Manual §14.3.2, pp. 504–505**)
    - **Lógica:** Determina la cuota inicial solicitada a Betfair y opcionalmente la mejora o empeora en ticks o %.
    - **En nuestras estrategias:** Idéntica en las 36 estrategias: `InitialPriceChoice="ActualPrice"` (toma el mejor Back disponible para Back y mejor Lay disponible para Lay), `UseStartPrices="false"`, `TicksToImprove=0`, `TicksToWorsen=0`, `PercentsToImprove=0`, `PercentsToWorsen=0`.

---

### 2.4 Staking Plans (`<StakeConditions>`) — Gestión de capital y tips

20. **`TipsCondition`** — *Bet on imported selections/tips* (**Manual §14.4.7, pp. 518–526**)
    - **Lógica:** Restringe la estrategia a apostar únicamente en selecciones importadas en la pestaña *Manage Tips* cuyo `Provider` (sensible a mayúsculas/minúsculas) figure en `ProvidersCSV`. Cada tip único solo admite **1 apuesta** por estrategia/proveedor.
    - **En nuestras estrategias (8 estrategias de `CG` y `PRO PRE`):**
      - `CG LA`, `CG LH`, `PRO LA PRE`, `PRO LH PRE`: `ProvidersCSV="lay_bot, lay1_bot, lay2_bot, lay3_bot"` (en `PRO LA/LH PRE` pone literalmente `contra_bot, contra1_bot, contra2_bot, contra2_bot`, con `contra2_bot` repetido).
      - `CG BH`, `CG BA`, `PRO BH PRE`, `PRO BA PRE`: `ProvidersCSV="back_bot, back1_bot, back2_bot, back3_bot"` en `CG`, y `favor_bot, favor1_bot, favor2_bot, favor3_bot` en `PRO`.
      - En las 8 está todo `IgnoreTip* = false` (no ignora tipo, stake, puntos, precio ni rango si el CSV los trajera).

21. **`PercentOfBettingBankCondition`** — *Percent of betting bank and ratchet staking* (**Manual §14.4.4, pp. 513–515**)
    - **Lógica:** Calcula el monto base como un porcentaje de la banca actual (`InitialBettingBank` + P/L liquidado; excluye apuestas sin liquidar).
      - Si `UseSelectedStrategies="true"`, la banca se ajusta sumando el P/L liquidado de todas las estrategias listadas en `SelectedStrategies`. Si es `"false"`, solo usa el P/L de la propia estrategia (aunque en el XML queden IDs residuales).
      - Si `UseRatchetStaking="true"`, la banca/stake solo puede subir y **nunca disminuye** ante pérdidas (almacenando el máximo alcanzado en `MaxStake`).
    - **Configuraciones en nuestras estrategias:**
      - **`VOLUMEN` (6):** Banca \$40, `1%`, `UseSelectedStrategies=true` (compartida entre las 6 `VOLUMEN`), sin Ratchet (`$0.40` base).
      - **`3D` (6):** Banca \$100, `0.1%`, `UseSelectedStrategies=true` (compartida entre 10 estrategias `3D`, incluidas 4 `3D BA/BH` históricas ya borradas), **Ratchet activado** (`MaxStake="0.10745"`, es decir, el stake/liability subió de `$0.10` a `$0.10745` cuando la banca alcanzó `$107.45`).
      - **`CG`, `CG CO`, `PRO LA/LH PRE`, `PRO LA/LH LIVE`, `PRO CO LA/LH PRE`, `PRO CO LA/LH LIVE`:** Banca \$100, `0.4%`, **`UseSelectedStrategies=false`** (banca individual por estrategia = `$0.40` base), sin Ratchet.
      - **`PRO BH/BA PRE`, `PRO BH/BA LIVE`:** Banca \$100, `0.1%`, `UseSelectedStrategies=true` (compartida con `PRO`, `CG` y las históricas `C BLA`/`C BLH`), **Ratchet activado** (`MaxStake="0.10031"`).
      - **`PRO CO BH/BA PRE`, `PRO CO BH/BA LIVE`:** Banca \$100, `0.1%`, `UseSelectedStrategies=true` (compartida con `PRO CO`, `CG CO` y las históricas `X C BLA`/`X C BLH`), **Ratchet activado** (`MaxStake="0.10142"`).

22. **`LiabilityAmountToWinCondition`** — *Liability or amount to win* (**Manual §14.4.3, pp. 509–512**)
    - **Lógica:** Transforma el monto calculado por la regla de staking en responsabilidad fija (*Liability*) o beneficio objetivo (*Target Profit*). Con `Liability="true"` en apuestas `LAY`, el monto del staking plan es la **pérdida máxima arriesgada**; el stake enviado a Betfair se calcula como:
      $$\text{Lay Stake} = \frac{\text{Liability}}{\text{Odds} - 1}$$
    - **En nuestras estrategias:** Activo con `Liability="true"` en **todas las 24 estrategias Lay** (`VOLUMEN`, `3D`, `CG LA/LH`, `CG CO LA/LH`, `PRO LA/LH`, `PRO CO LA/LH`), y ausente en todas las estrategias **Back** (`BH`/`BA`), donde el stake del bank se apuesta directamente.

---

### 2.5 After Bet Rules (`<BetConditions>`) — Salida / Gestión de posición

23. **`HedgeCondition`** — *Hedge or close position* (**Manual §14.5.2, pp. 572–591**)
    - **Lógica:** Coloca una apuesta contraria para igualar el beneficio/pérdida en todos los resultados (*Green-up* / *Red-up*, `UseClosePosition="false"`).
    - **Parámetros comunes en nuestras 18 estrategias con Hedge (`3D`, `CG CO`, `PRO CO`):**
      - `UseORLogic="false"` (**lógica `AND`**: deben cumplirse **todas** las condiciones habilitadas simultáneamente: en vivo + apuesta inicial igualada + marcador en `SelectedScores` + beneficio mínimo `%` + sub-condiciones de minuto en `<MarketConditions>`).
      - `HedgeOnlyIfInitialBetIsMatched="true"` y `HedgeOnlyDuringInPlay="true"`.
      - `HedgeCalculationType="Trade"`: calcula el stake de cobertura usando **solo** la apuesta de este trade individual de esta estrategia (aislado de otras estrategias o apuestas manuales, pp. 576, 578).
      - `PriceType="ActualPrice"` y `WorseByXTicks="2"`: pide 2 ticks peor que la cuota disponible para maximizar el igualado inmediato en vivo (p. 589).
      - `RepeatHedge="true"`, `RepeatHedgeXTimes="1"` (salvo `3D LH PRE` Hedge #2 con `2x` y `PRO CO LH PRE` con `3x`): si la orden de hedge queda sin igualar, cancela y reintenta hasta $X$ veces al precio actual.
      - `HedgeOnMaxLoss="false"` (`MaxLoss=20` inactivo): **no existe stop-loss automático configurado** en ninguna estrategia; la salida es solo por *take-profit* (`HedgeOnMinProfit="true"`) cuando el marcador favorece a la apuesta.
      - **`MinProfit` (`HedgeOnMinProfit="true"`):** Porcentaje del **beneficio máximo potencial** de la apuesta inicial que debe poder asegurarse con el hedge (Manual p. 573: si arriesgas £10 Lay o ganas £40 máximo y `MinProfit=25%`, hace hedge cuando puede asegurar £10 iguales en todos los resultados):
        - En **`3D`**: `40%` en PRE (`3D LH PRE`, `3D LA PRE`), `30%` en LIVE (`3D LH LIVE`, `3D LA LIVE`), `20%` en LIVE ☣ (`3D LH LIVE ☣`, `3D LA LIVE ☣`), con doble `HedgeCondition` (ventana `0–89` min y ventana `90–120` min; en `3D LA LIVE ☣` la ventana `0–89` usa `IPDataConditionCondition` por minutos de estadística).
        - En **`CG CO`**: `40%` en Back (`CG CO BH`, `CG CO BA`), `30%` en Lay (`CG CO LA`, `CG CO LH`), con ventana `0–120` min.
        - En **`PRO CO`**: `20%` en Back (`PRO CO BH/BA` Pre y Live), `30%` en Lay (`PRO CO LA/LH` Pre y Live), con ventana `0–120` min.
      - **`SelectedScores` (`HedgeOnScore="true"`):** Solo cierra si el marcador corresponde a la zona favorable/segura de la apuesta:
        - En Lay Home (`LH`) y Back Away (`BA`): empates o victorias visitantes (`0-0, 0-1..0-5, 1-1..1-5, 2-2..2-5, 3-3..3-5, 4-4, 4-5, 5-5`).
        - En Lay Away (`LA`) y Back Home (`BH`): empates o victorias locales (`0-0, 1-0, 1-1, 2-0, 2-1, 2-2, ..., 5-5`; en `3D LA PRE` Hedge #1 `90–120m` faltan los marcadores `5-0..5-4`, quedando 16 scores), excepto en `CG CO BH`/`PRO CO BH` donde exigen **victoria local estricta** (`1-0, 2-0, 2-1, ..., 5-4`, sin empates) y en `CG CO BA`/`PRO CO BA PRE`/`PRO CO BA LIVE` donde exigen **victoria visitante estricta** (`0-1, 0-2, ..., 4-5`, sin empates).

---

### 2.6 Standalone Conditions & Manual Strategy

24. **`TelegramCondition`** — *Telegram integration* (**Manual §14.6.8, pp. 609–619**)
    - **Lógica:** Publica notificaciones en un grupo de Telegram (`ChatId="-1001517847555"`) **únicamente en Modo Real** (`p. 609, 618`).
    - **En nuestras estrategias (15 estrategias):** Inactivo (`Init=false`) en `PP LA PRE`; envía apuesta inicial (`PublishInitialBets=true`) en `PP LH LIVE ☣`, `PP LA LIVE ☣`, todas las `CG` (4) y todas las `PRO` (8). Además, `PRO LA PRE`, `PRO LH PRE`, `PRO LA LIVE` y `PRO LH LIVE` tienen activo `PublishSettledBets=true`.

25. **`ManualBetsStrategy`** — *Manual bets strategy* (**Manual §9.2.7, p. 310**)
    - **Lógica:** Contenedor del sistema para registrar P/L y apuestas ejecutadas manualmente desde la cuadrícula o *Ladder View*. No tiene reglas automáticas; parámetros por defecto en XML: `Stake=10`, rango `1.01–20`, `MyPrice=BackPrice`, `Persistence=LAPSE`, `OrderType=MARKET_ON_CLOSE`, `UseFavoritePositionsFromBeforeInPlay=true`.

---

## 3. Especificación Completa de las 37 Estrategias Activas

### 3.1 Familia `VOLUMEN` (6 estrategias — sin Hedge automático, van a resolución)
Todas operan en `Football` / `MATCH_ODDS`, requieren **volumen pre-partido $\ge \$5.000$**, que el favorito seleccionado tuviera **cuota pre-partido `1.01–1.70`**, `<= 1` tarjeta roja del rival, `MaxNumOfBetsPerRunner=3`, `MaxNumOfBetsPerMarket=100`, banca compartida de **\$40 al 1% en Liability** (`$0.40` de riesgo por apuesta), sin salida (`Hedge`) automática.

| Nombre | ID | Momento | Selección y Apuesta | Rango Cuota Entrada | Filtros Clave de Mercado / Selección | Delay cambio estado | Telegram |
|---|---|---|---|---|---|---|---|
| **PP LH PRE** | `220504-9TWRDK` | Pre (`-5m` a `-5s`) | **LAY Home** (Pos 1) | Lay `1.01–1.60` | Pre Back Pos 1 `1.01–1.70`; Roja Away `<=1` | 30 s | No |
| **PP LA PRE** | `220504-JGKUB7` | Pre (`-5m` a `-5s`) | **LAY Away** (Pos 2) | Lay `1.01–1.60` | Pre Back Pos 2 `1.01–1.70`; Roja Home `<=1` | 30 s | Sí (`Init=false`) |
| **PP LH LIVE** | `220504-3N8NKW` | Live (`+10s`, max 1h IP, min `0–85`) | **LAY Home** (Pos 1) | Lay `1.01–1.46` | Score **`1-0, 2-0`**; CS `0-0` Back `500–1000`; Overround `100–120% / 80–100%`; B/L Ratio `<=20%`; Pre Lay Pos 1 `1.01–1.70`; Roja Away `<=1` | 15 s | No |
| **PP LA LIVE** | `220504-W8LMZF` | Live (`+10s`, max 1h IP, min `0–85`) | **LAY Away** (Pos 2) | Lay `1.01–1.46` | Score **`0-1, 0-2`**; CS `0-0` Back `500–1000`; Overround `100–120% / 80–100%`; B/L Ratio `<=20%`; Pre Back Pos 2 `1.01–1.70`; Roja Home `<=1` | 15 s | No |
| **PP LH LIVE ☣** | `230129-8WYGS9` | Live (`+10s`, max 1h IP, min `0–80`) | **LAY Home** (Pos 1) | Lay `1.01–1.20` | Score **`2-0`**; CS `1-0` (`SelectionIndex=4`) Back `500–1000`; Pre Back Pos 1 `1.01–1.70`; Roja Away `<=1` | 15 s | Sí (`Init=true`) |
| **PP LA LIVE ☣** | `230129-Q8WV5W` | Live (`+10s`, max 1h IP, min `0–80`) | **LAY Away** (Pos 2) | Lay `1.01–1.20` | Score **`0-2`**; CS `0-1` (`SelectionIndex=1`) Back `500–1000`; Pre Back Pos 2 `1.01–1.70`; Roja Home `<=1` | 15 s | Sí (`Init=true`) |

---

### 3.2 Familia `3D` (6 estrategias — versión con Hedge automático de `VOLUMEN`)
Misma lógica base de entrada que `VOLUMEN` (sin la regla de `CORRECT_SCORE`), añadiendo **`BackLayRatioCondition`** (`15%` en `3D LH PRE`; `20%` en las 4 `3D LIVE`), banca compartida **\$100 al 0.1% con Ratchet** (`MaxStake=0.10745`, compartida con las 4 estrategias históricas borradas `3D BA/BH PRE/LIVE`) y **2 bloques `HedgeCondition`** (`0–89` min y `90–120` min, lógica `AND`, 2 ticks peor, `Trade` individual).

| Nombre | ID | Entrada (diferencias respecto a `VOLUMEN`) | Regla de Salida (Hedge #1 `90–120m` + Hedge #2 `0–89m`) |
|---|---|---|---|
| **3D LH PRE** | `240928-STEQBX` | Igual a `PP LH PRE` + `BackLayRatio <= 15%`. | **MinProfit = 40%**. Hedge #1 (`90–120m`, `1x`, 21 scores empates/victoria visitante `0-0..5-5`); Hedge #2 (`0–89m`, `2x`, mismos 21 scores). |
| **3D LA PRE** | `240928-5JKK7C` | Igual a `PP LA PRE` (sin `BackLayRatioCondition`). | **MinProfit = 40%**. Hedge #1 (`90–120m`, `1x`, 16 scores `0-0, 1-0..4-4, 5-5`); Hedge #2 (`0–89m`, `1x`, 21 scores empates/victoria local `0-0..5-5`). |
| **3D LH LIVE** | `240928-394V2R` | Igual a `PP LH LIVE`, pero Pre check `BackPrice` `1.01–1.70` y sin `CORRECT_SCORE`. | **MinProfit = 30%**. Hedge #1 (`90–120m`, `1x`, 21 scores empates/victoria visitante); Hedge #2 (`0–89m`, `1x`, igual). |
| **3D LA LIVE** | `240928-VZ7HXE` | Igual a `PP LA LIVE`, sin `CORRECT_SCORE`. | **MinProfit = 30%**. Hedge #1 (`90–120m`, `1x`, 21 scores empates/victoria local); Hedge #2 (`0–89m`, `1x`, igual). |
| **3D LH LIVE ☣** | `240928-5PDGZL` | Igual a `PP LH LIVE ☣`, añade `Overround` (`100–120% / 80–100%`) y `BackLayRatio <= 20%`, sin `CORRECT_SCORE`. | **MinProfit = 20%**. Hedge #1 (`90–120m`, `1x`, 21 scores empates/victoria visitante); Hedge #2 (`0–89m`, `1x`, igual). |
| **3D LA LIVE ☣** | `240928-WBB3N9` | Igual a `PP LA LIVE ☣`, añade `Overround` (`100–120% / 80–100%`) y `BackLayRatio <= 20%`, sin `CORRECT_SCORE`. | **MinProfit = 20%**. Hedge #1 (`90–120m`, `1x`, 21 scores empates/victoria local); Hedge #2 usa `IPDataConditionCondition` (`MINUTES 0–89`). |

---

### 3.3 Familias `CG` (4 estrategias) y `CG CO` (4 estrategias) — Tips en vivo + Cobertura acoplada
Las estrategias `CG` operan In-Play (`+5s` hasta `1h 59m`, min `0–90`), `MaxNumOfBetsPerRunner=4`, `MaxNumOfBetsPerMarket=50`, banca individual **\$100 al 0.4%** (`$0.40`), `Telegram Init=true`. Las `CG CO` replican el disparador en vivo exigiendo mediante `OnlyIfStrategyHasBetsConditionV2` que la `CG` padre tenga apuesta en el evento, sin usar `TipsCondition`, y añaden **Hedge automático (`0–120` min, `AND`, 2 ticks peor, `1x`)**.

| Nombre | ID | Tipo / Runner | Rango Cuota | Reglas de Entrada (Tips, Marcador, Acoplamiento, Rival) | Salida (`Hedge`) |
|---|---|---|---|---|---|
| **CG LA** | `240929-L6YDV8` | **LAY Away** (Pos 2) | Lay `1.01–3.50` (`Liability`) | Tips `lay_bot..lay3_bot`; Delay 15 s; Score `0-1, 0-2, 1-2..4-5`; **Goles Home `<= 1`** (sin regla roja). | Sin Hedge |
| **CG LH** | `241002-MHMLDA` | **LAY Home** (Pos 1) | Lay `1.01–3.50` (`Liability`) | Tips `lay_bot..lay3_bot`; Delay 15 s; Score `1-0, 2-0, 2-1..5-4`; Roja Away `<= 1`. | Sin Hedge |
| **CG BH** | `240929-4EX5KW` | **BACK Home** (Pos 1) | Back `2.50–1000` | Tips `back_bot..back3_bot`; Delay 15 s; Bloquea si `CG LA` tiene apuesta; Score empate/derrota (`0-0..4-5`); Roja Home `<= 1`; **Away Lay `3.55–1000`**. | Sin Hedge |
| **CG BA** | `241001-A5U3GJ` | **BACK Away** (Pos 2) | Back `2.50–1000` | Tips `back_bot..back3_bot`; Delay 15 s; Bloquea si `CG LH` tiene apuesta; Score `0-0..5-5`; Roja Away `<= 1`; **Home Lay `3.55–1000`**. | Sin Hedge |
| **CG CO LA** | `241002-X4YACE` | **LAY Away** (Pos 2) | Lay `1.01–3.50` (`Liability`) | **Trigger:** `CG LA` tiene apuesta; Score `0-1..4-5`; Roja Home `<= 1`. Sin delay ni tips. | `MinProfit 30%`, `0–120m`, empates/victoria local |
| **CG CO LH** | `241002-ZD7F99` | **LAY Home** (Pos 1) | Lay `1.01–3.50` (`Liability`) | **Trigger:** `CG LH` tiene apuesta; Score `1-0..5-4`; Roja Away `<= 1`. *(Idéntica en `temp_duplicated_strategies.xml`)*. | `MinProfit 30%`, `0–120m`, empates/victoria visitante |
| **CG CO BH** | `241002-FFLT5R` | **BACK Home** (Pos 1) | Back `2.50–1000` | **Trigger:** `CG BH` tiene apuesta y `CG LA` NO tiene; Score `0-0..4-5`; Roja Home `<= 1`; Away Lay `3.55–1000`. | `MinProfit 40%`, `0–120m`, **solo victoria Home** (`1-0..5-4`) |
| **CG CO BA** | `241002-RPLDK4` | **BACK Away** (Pos 2) | Back `2.50–1000` | **Trigger:** `CG BA` tiene apuesta y `CG LH` NO tiene; Score `0-0..5-5`; Roja Away `<= 1`; Home Lay `3.55–1000`. | `MinProfit 40%`, `0–120m`, **solo victoria Away** (`0-1..4-5`) |

---

### 3.4 Familias `PRO` (8 estrategias) y `PRO CO` (8 estrategias) — Tips Pre-partido + Refuerzo Live + Cash-Out
Arquitectura en dos capas:
- **Capa `PRO PRE` (4):** Consumen CSV de tipsters (`contra*` para Lay, `favor*` para Back) entre `-5m` y `-5s` antes del inicio (delay `15 s`, `0` tarjetas rojas).
- **Capa `PRO LIVE` (4):** Solo disparan si su `PRO PRE` correspondiente ya apostó (`OnlyIfStrategyHasBetsConditionV2`), entre min `0–80` (`+5s` tras In-Play, hasta 2h 30m), cuando el equipo apostado va **perdiendo por 1 o 2 goles** (`0-1, 0-2` o `1-0, 2-0`, promediando en contra del marcador).
- **Capas `PRO CO PRE` (4) y `PRO CO LIVE` (4):** Espejan cada estrategia `PRO` (disparadas por ella via `OnlyIfStrategyHasBetsConditionV2`) añadiendo **`HedgeCondition` (`0–120` min, `AND`, 2 ticks peor, `Trade`)**.
- **Banca y Staking:** Todas las `LA`/`LH` usan banca individual **\$100 al 0.4% en Liability** (`UseSelectedStrategies=false`); todas las `BH`/`BA` usan banca compartida **\$100 al 0.1% con Ratchet** (`UseSelectedStrategies=true`: `MaxStake=0.10031` en `PRO`, `MaxStake=0.10142` en `PRO CO`).

| Nombre | ID | Momento | Tipo / Runner | Cuota | Trigger / Tips / Score / Rojas (`0`) | Salida (`Hedge`) y Telegram |
|---|---|---|---|---|---|---|
| **PRO BH PRE** | `220131-MS6QYP` | Pre (`-5m` a `-5s`) | **BACK Home** (1) | `2.1–1000` | Tips `favor_bot..favor3_bot`; Roja Home `<=0` | Sin Hedge · TG `Init` |
| **PRO BA PRE** | `240930-D2V7L7` | Pre (`-5m` a `-5s`) | **BACK Away** (2) | `2.1–1000` | Tips `favor_bot..favor3_bot`; Roja Away `<=0` | Sin Hedge · TG `Init` |
| **PRO LA PRE** | `211211-GU489D` | Pre (`-5m` a `-5s`) | **LAY Away** (2) | `1.01–3.5` (`Liab`) | Tips `contra_bot..contra2_bot`; Roja Home `<=0` | Sin Hedge · TG `Init + Settled` |
| **PRO LH PRE** | `241002-W32QGJ` | Pre (`-5m` a `-5s`) | **LAY Home** (1) | `1.01–3.5` (`Liab`) | Tips `contra_bot..contra2_bot`; Roja Away `<=0` | Sin Hedge · TG `Init + Settled` |
| **PRO BH LIVE** | `241119-6MXPN5` | Live (`+5s`, min `0–80`) | **BACK Home** (1) | `2.5–1000` | Trigger `PRO BH PRE` (`Matched`); Score `0-1, 0-2`; Roja Home `<=0` | Sin Hedge · TG `Init` |
| **PRO BA LIVE** | `241119-YBBH79` | Live (`+5s`, min `0–80`) | **BACK Away** (2) | `2.5–1000` | Trigger `PRO BA PRE` (`Matched/Unmatched`); Score `1-0, 2-0`; Roja Away `<=0` | Sin Hedge · TG `Init` |
| **PRO LA LIVE** | `241119-R79CWV` | Live (`+5s`, min `0–80`) | **LAY Away** (2) | `1.01–3.5` (`Liab`) | Trigger `PRO LA PRE` (`Matched/Unmatched`); Score `0-1, 0-2`; Roja Home `<=0` | Sin Hedge · TG `Init + Settled` |
| **PRO LH LIVE** | `241119-TLU674` | Live (`+5s`, min `0–80`) | **LAY Home** (1) | `1.01–3.5` (`Liab`) | Trigger `PRO LH PRE` (`Matched/Unmatched`); Score `1-0, 2-0`; Roja Away `<=0` | Sin Hedge · TG `Init + Settled` |
| **PRO CO BH PRE** | `241002-H4BYWN` | Pre (`-5m` a `-5s`) | **BACK Home** (1) | `2.1–1000` | Trigger `PRO BH PRE` (`Matched/Unmatched`) | **Hedge `20%`** (`0–120m`), victoria Home (`1-0..5-4`) |
| **PRO CO BA PRE** | `241002-HTB5WW` | Pre (`-5m` a `-5s`) | **BACK Away** (2) | `2.5–1000` | Trigger `PRO BA PRE` (`Matched/Unmatched`) | **Hedge `20%`** (`0–120m`), victoria Away (`0-1..4-5`) |
| **PRO CO LA PRE** | `241002-8PET98` | Pre (`-5m` a `-5s`) | **LAY Away** (2) | `1.01–3.5` (`Liab`) | Trigger `PRO LA PRE` (`Matched/Unmatched`) | **Hedge `30%`** (`0–120m`), empates/victoria Home |
| **PRO CO LH PRE** | `241002-K82E4K` | Pre (`-5m` + `KeepIP` 2h30) | **LAY Home** (1) | `1.01–3.5` (`Liab`) | Trigger `PRO LH PRE` (`Matched/Unmatched`) | **Hedge `30%`** (`0–120m`, **`3x`**), empates/victoria Away |
| **PRO CO BH LIVE** | `241119-HUU3LD` | Live (`+5s`, min `0–80`) | **BACK Home** (1) | `2.5–1000` | Trigger `PRO BH PRE`; Score `0-1, 0-2`; Roja Home `<=0` | **Hedge `20%`** (`0–120m`), victoria Home (`1-0..5-4`) |
| **PRO CO BA LIVE** | `241119-54VUM8` | Live (`+5s`, min `0–80`) | **BACK Away** (2) | `2.5–1000` | Trigger `PRO BA PRE`; Score `1-0, 2-0`; Roja Away `<=0` | **Hedge `20%`** (`0–120m`), victoria Away (`0-1..4-5`) |
| **PRO CO LA LIVE** | `241119-7HBYEE` | Live (`+5s`, min `0–80`) | **LAY Away** (2) | `1.01–3.5` (`Liab`) | Trigger `PRO LA LIVE` (`Matched/Unmatched`); Score `0-1, 0-2`; Roja Home `<=0` | **Hedge `30%`** (`0–120m`), empates/victoria Home |
| **PRO CO LH LIVE** | `241119-74HHGF` | Live (`+5s`, min `0–80`) | **LAY Home** (1) | `1.01–3.5` (`Liab`) | Trigger `PRO LH LIVE` (`Matched/Unmatched`); Score `1-0, 2-0`; Roja Away `<=0` | **Hedge `30%`** (`0–120m`), empates/victoria Away |

---

## 4. Anexo: Reglas Adicionales en Historial de Backups (`strategies_backup/*.xml`)

El análisis de los 203 respaldos diarios (`2022-12-21` a `2025-02-17`, 143 estrategias únicas que explican el 100% de las 120 estrategias del historial `uk_bets_history.xml`) revela **26 clases `xsi:type` adicionales** que formaron parte de estrategias previas:

| Categoría XML | Clase `xsi:type` | Nombre en Manual v3.0 y Página | Función principal según Manual |
|---|---|---|---|
| **Market** | `CompetitionCondition` | *Competitions filter* (§14.1.4, p. 341) | Restringe apuestas a ligas/competiciones seleccionadas (ej. Bundesliga, A-League). |
| **Market** | `CountryCondition` | *Country Filter* (§14.1.3, p. 340) | Filtra eventos por país (ej. Reino Unido, Irlanda). |
| **Market** | `UnsettledMarketsCondition` | *Unsettled markets* (§14.1.12, p. 353) | Impide nuevas apuestas si hay $\ge N$ mercados con apuestas sin liquidar (clave en planes de recuperación). |
| **Market** | `NumberOfWinnersCondition` | *Number of winners* (§14.1.13, p. 354) | Filtra mercados por número exacto de ganadores (ej. mercados Place de 3 plazas). |
| **Market** | `LiveScoresAvailableConditionV2` | *Only if live scores are available* (§14.1.31, p. 381) | Exige disponibilidad confirmada de feed de marcador en vivo. |
| **Market** | `BetOnNextOverUnderMarketCondition` | *Football – Bet on next over/under market* (§14.1.39, p. 408) | Habilita apuestas sobre la línea `goles actuales + 0.5` (ej. O/U 0.5 con 0-0, O/U 1.5 con 1-0). |
| **Market** | `RaceTimeCondition` | *Racing - Race in play time* (§14.1.42, p. 410) | Opera en el último % estimado de duración de una carrera usando velocidad media por 100 m. |
| **Selection** | `BetTypeByFavoritePositionCondition` | *Bet type by favorite position* (§14.2.2, p. 441) | Asigna Back/Lay al favorito n.º $X$ ordenado por probabilidad/cuota (vs orden fijo). |
| **Selection** | `DefaultBetTypeCondition` | *Default bet type* (§14.2.4, p. 445) | Asigna un tipo de apuesta por defecto a toda selección que pase los filtros sin tipo previo. |
| **Selection** | `MyFavoritesCondition` | *Bet on “My Selections” only* (§14.2.5, p. 448) | Apuesta únicamente en selecciones marcadas manualmente en la columna `My S.`. |
| **Selection** | `ManualBetTypeCondition` | *Manual bet type* (§14.2.6, p. 450) | Usa las casillas manuales Back/Lay marcadas en la cuadrícula de selecciones. |
| **Selection** | `PriceMovementCondition` | *Price change – Steamers and Drifters* (§14.2.14, p. 459) | Detecta caídas (*Steamers*) o subidas (*Drifters*) por % o ticks respecto a precios grabados. |
| **Selection** | `SelectionsFilterCondition` | *Selections filter* (§14.2.19, p. 468) | Filtro combinado (`AND`/`OR`/lógica inversa) para selecciones (`My S.`, fútbol, caballos). |
| **Selection** | `HorsesFilterCondition` | *Filter horses by (BF), (C), (D) and (CD)* (§14.2.25, p. 478) | Filtra caballos por insignias oficiales *Beaten Favourite*, *Course*, *Distance*. |
| **Selection** | `RunnerAtMarketCondition` | *Runner at win/place market rule* (§14.2.28, p. 479) | Cruza precio y posición de favorito entre el mercado *Win* y *Place* en carreras. |
| **Stake** | `LevelStakeCondition` | *Level/initial stake* (§14.4.1, p. 507) | Stake fijo por apuesta (ej. \$1.00). |
| **Stake** | `BetPersistenceCondition` | *Bets persistence* (§14.4.2, p. 508) | Define persistencia en el exchange al pasar a In-Play: `Cancel`, `Keep` o `Take SP` (*Market/Limit on Close*). |
| **Stake** | `OverallPLParlayCondition` | *Overall P/L Parlay* (§14.4.9, p. 528) | Reinvierte un % del beneficio acumulado sobre el stake durante $N$ mercados antes de reiniciar. |
| **Stake** | `DutchingTargetProfitCondition` | *Dutching for target profit* (§14.4.11/16, pp. 530, 534) | Reparte stakes entre múltiples selecciones para lograr exposición o beneficio objetivo uniforme. |
| **Stake** | `NumOfQualifiedSelectionsCondition` | *Min/max number of qualified selections* (§14.4.13, p. 532) | Exige un rango exacto de selecciones calificadas (típico junto a Dutching). |
| **Stake** | `OverallLossRecoveryCondition` | *Overall loss recovery* (§14.4.21, p. 541) | Recupera un % de pérdidas acumuladas en los siguientes mercados, sujeto a tope de responsabilidad. |
| **Stake** | `OverallPLSimpleSequenceCondition` | *Overall P/L Simple Sequence* (§14.4.27, p. 551) | Progresión por secuencia numérica según aciertos/fallos de mercado y rangos de cuota. |
| **Stake** | `FirstAndLastStakingCondition` | *First and last recovery* (§14.4.29, p. 554) | Recuperación escalonada por pasos desde un stake mínimo hasta un tope de responsabilidad. |
| **Bet** | `TradeOutBetCondition` | *Trade out (second) bet* (§14.5.5, p. 594) | Coloca inmediatamente una 2.ª apuesta contraria sin igualar (*limit order*) a cuota fija o mejorada por ticks/% tras igualarse la inicial. |
| **Standalone** | `WinsLossesCondition` | *Pause/restart after wins/loses* (§14.6.3, p. 602) | Pausa o reinicia la estrategia tras $X$ aciertos o fallos consecutivos. |
| **Standalone** | `AutoRestartCondition` | *Auto restart* (§14.6.5, p. 604) | Reinicia la estrategia a una hora diaria fija (limpiando historial de sesión, secuencias y banca). |
