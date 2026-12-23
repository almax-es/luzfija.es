# Arranque Y Orden De Carga

Ultima actualizacion: 2026-11-20

Contrato de arranque de las tres aplicaciones de LuzFija.es. Documenta QUE orden
existe, POR QUE existe y QUE se rompe si se altera.

Este documento no describe preferencias de estilo: describe dependencias reales
verificadas contra el codigo. El orden de los recursos en el HTML forma parte del
contrato de ejecucion, no del formato del fichero.

Lectura relacionada:

- `AGENTS.md`: mapa operativo e inventario de modulos.
- `AUDITORIA-REGISTRO.md`: seccion `Carga Diferida Del JavaScript De La Home` y seccion
  `SEO, Datos Estructurados Y Core Web Vitals`.
- `CAPACIDADES-WEB.md` seccion 8: service worker y resiliencia ante cargas parciales.

Los tests que vigilan este contrato viven en `tests/bootstrap-contract.test.js`.
Deliberadamente NO usan numeros de linea: el contrato son relaciones entre
ficheros, no posiciones concretas.

## 1. Por Que Existe Este Contrato

La home no usa un grafo de modulos ESM. Sus scripts clasicos publican y consumen
APIs sobre `window.LF` (y `window.BVSim`, `window.PVPC_STATS`,
`window.__LF_DesgloseFactura`, `window.__LF_FacturaParsers`); muchos estan
encapsulados en IIFEs, pero no todos.

Varios modulos **desestructuran sus dependencias en tiempo de evaluacion**:

```js
// js/lf-calc.js
const {
  clampNonNeg, round2, formatMoney,
  __LF_getFiscalContext, getInputValues
} = window.LF;
```

Esa lectura ocurre UNA sola vez, cuando el navegador ejecuta el fichero. Si el
productor todavia no se ha ejecutado hay dos desenlaces distintos, y conviene no
confundirlos:

- **`window.LF` existe pero le falta la propiedad** (algun otro modulo ya creo el
  namespace): el consumidor captura `undefined` de forma permanente. No lanza
  excepcion, no hay reintento y no hay recuperacion posible sin recargar la
  pagina. Es el caso silencioso, y el peligroso.
- **`window.LF` no existe todavia**: `const { ... } = window.LF` lanza
  `TypeError` y aborta el IIFE completo. Es ruidoso (queda en consola y en la
  telemetria de errores), pero deja el modulo entero sin ejecutar.

Cual de los dos ocurre depende de si algun creador del namespace ha corrido
antes. En la home corren cuatro; ver seccion 3.1.

Por eso el orden de ejecucion de las etiquetas `<script>` es parte del contrato,
no un detalle cosmetico.

## 2. Orden Real De Arranque

### 2.1 `/` (home)

Todos los scripts del `<body>` llevan `defer`, asi que se ejecutan en orden de
documento despues del parseo y antes de `DOMContentLoaded`.

```
HEAD (bloqueante, sin defer)
  <meta CSP>                      script-src 'self' + sha256 (inline + JSON-LD)
  <script inline>                 currentYear + filtro unhandledrejection legacy
  preload js/frame-guard.js       solo descarga; se baja igual en un iframe ajeno (4.8)
  js/error-bootstrap.js           buffer + watchdog + fallback visual de tema
  js/frame-guard.js               antiincrustacion: en iframe ajeno para y va al aviso (4.7)
  preload config.js, theme.js, styles.css, pro.css, desglose-factura.css, fonts.css,
          outfit-latin-400 (LCP movil) y outfit-latin-900 (LCP escritorio)   (4.8)
  js/config.js                    currentYear, guard GoatCounter, PVPC_DATASET_BASE
  [bloques application/ld+json]   inertes, tambien hasheados en la CSP
  js/theme.js                     aplica .light-mode a <html>
  styles.css                      \
  pro.css                          | cascada estricta (ver seccion 4.4)
  desglose-factura.css            /
  fonts.css

BODY (todos con defer, en orden de documento)
  js/tracking.js                  drena __LF_EARLY_ERRORS, publica __LF_trackDetail
  js/lf-config.js                 window.LF_CONFIG
  js/lf-utils.js                  crea window.LF; utilidades puras
  js/lf-ssaa.js
  js/lf-csv-utils.js              window.LF.csvUtils
  js/lf-csv-report.js             window.LF.csvReport (uso perezoso, ver 3.1)
  js/lf-state.js                  el, state, DEFAULTS, JSON_URL, LS_KEY, THEME_KEY, $
  js/lf-ui.js                     [desestructura en eval]
  js/lf-tooltips.js               [desestructura en eval]
  js/lf-cache.js                  [desestructura en eval]
  js/lf-inputs.js                 [desestructura en eval]
  js/lf-calc.js                   [desestructura en eval]
  js/lf-render.js                 [desestructura en eval]
  js/lf-csv-import.js             [desestructura en eval]
  js/lf-datadis.js                importacion opcional desde Datadis (uso perezoso)
  js/lf-tarifa-custom.js          [desestructura en eval]
  js/pvpc.js                      captura LF_CONFIG.round2 en eval; resto perezoso
  js/factura-parsers.js           window.__LF_FacturaParsers
  js/factura.js                   [lo consume en eval, con guard]
  js/desglose-calculo.js          \
  js/desglose-render.js            | namespace compartido `|| {}`,
  js/desglose-factura.js           | tolerantes entre si
  js/desglose-integration.js      /
  js/lf-sw-update.js              window.LF.initSwUpdate
  js/lf-app.js                    [consume en eval APIs de los modulos lf-*]
  js/index-extra.js               modal PVPC, autonomo
  js/aecc-banner.js
  js/lf-esios-updates.js           fechas de fuentes, consulta perezosa

DOMContentLoaded (orden de listeners registrados)
  error-bootstrap  applyFailedScriptFallbacks(); no-op si ningun <script> fallo
  lf-app.js        initElements(), listeners, fetchTarifas, auto-refresh
  index-extra.js   modal PVPC
```

### 2.2 `/comparador-tarifas-solares.html`

Los scripts del `<body>` NO llevan `defer` salvo los dos ultimos, asi que el
orden real de ejecucion mezcla parseo y cola diferida.

```
HEAD
  <meta CSP> -> preload frame-guard.js -> error-bootstrap.js -> frame-guard.js
  -> preload config.js, theme.js, styles.css, pro.css, desglose-factura.css, fonts.css,
     bv-sim.css, comparador-solar-mejorado.css, woff2 400, woff2 900 solo >= 769 px (4.8)
  -> config.js -> [JSON-LD x3] -> theme.js
  -> [JSON-LD] -> styles.css -> pro.css -> desglose-factura.css -> fonts.css -> bv-sim.css
  -> comparador-solar-mejorado.css

  Los bloques JSON-LD son inertes (no ejecutan), asi que el que queda detras de
  `theme.js` no altera el contrato de tema antes del CSS.

BODY (sin defer, durante el parseo)
  tracking.js -> lf-config.js -> lf-utils.js -> lf-ssaa.js -> lf-csv-utils.js
  -> lf-csv-report.js -> lf-surplus-prices.js -> bv/bv-import.js -> bv/bv-sim-monthly.js
  -> bv/bv-ui-helpers.js -> bv/bv-ui.js -> lf-datadis.js

BODY (con defer, despues de todo lo anterior)
  lf-sw-update.js -> shell-lite.js -> lf-esios-updates.js

DOMContentLoaded
  bv-ui.js registra su listener durante el parseo, asi que corre PRIMERO.
  shell-lite.js corre despues y ademas difiere con setTimeout(0).
  Los botones de tema y menu quedan marcados con `data-bv-bound`; shell-lite usa
  esa misma senal para ceder tambien `btnClearCache` al simulador y no registrar
  un segundo handler directo sobre el listener delegado de bv-ui.
```

Esta pagina no lleva el guard inline de `currentYear` en el `<head>`; lo cubre
`config.js`.

### 2.3 `/estadisticas/`

```
HEAD
  <meta CSP> -> <script inline> -> preload frame-guard.js -> error-bootstrap.js -> frame-guard.js
  -> preload config.js, theme.js y las cinco hojas (4.8) -> config.js -> theme.js
  -> fonts.css -> styles.css -> pro.css
  -> estadisticas/estadisticas.css -> estadisticas/estadisticas-mejorado.css

BODY
  tracking.js (sin defer)
  lf-sw-update.js (defer)
  shell-lite.js (defer)
  vendor/chartjs/chart.umd.js (sin defer)
  lf-config.js, lf-csv-utils.js, lf-csv-report.js, lf-surplus-prices.js,
  pvpc-stats-engine.js, pvpc-stats-csv.js, pvpc-stats-ui.js (sin defer)
  lf-esios-updates.js (defer)

Orden REAL de ejecucion
  tracking -> chart -> lf-config -> lf-csv-utils -> lf-csv-report -> lf-surplus-prices -> pvpc-stats-engine
  -> pvpc-stats-csv -> pvpc-stats-ui -> [cola defer] lf-sw-update -> shell-lite -> lf-esios-updates
```

Aqui `fonts.css` va antes que `styles.css`, al reves que en las otras dos
entradas. Es inocuo porque `fonts.css` solo declara `@font-face` y la variable
`--lf-font-sans`, sin selectores en conflicto. Sigue siendo una asimetria real:
no la tomes como precedente para reordenar el resto.

## 3. Grafo Productor -> Consumidor

Un consumidor "en eval" captura el valor al ejecutarse el fichero y exige que su
productor ya se haya ejecutado. Un consumidor "DOM ready" o "perezoso" lo
resuelve mas tarde: exige que la dependencia exista antes de ese punto de uso,
pero no necesariamente que su etiqueta preceda a la etiqueta del consumidor.

### 3.1 Home

| Productor | Consumidor | Simbolos | Momento | Se rompe |
| --- | --- | --- | --- | --- |
| `lf-config.js` | `lf-calc.js` | `window.LF_CONFIG` | eval | fiscalidad: IVA/IGIC/IPSI, IEE, bono social |
| `lf-config.js` | `pvpc.js`, `desglose-calculo.js`, `desglose-render.js` | `window.LF_CONFIG.round2` | eval, con fallback no equivalente | redondeo monetario: el fallback omite `Number.EPSILON` y puede desviar un centimo en limites `x.xx5` |
| `lf-config.js` | `lf-utils.js` | `window.LF_CONFIG.calcularImpuestoIndirecto` | perezoso, con fallback no equivalente | PVPC/bono social: el fallback defensivo aplica el tipo con coma flotante y puede diferir un centimo en medios centimos exactos |
| `lf-utils.js` | `lf-inputs.js`, `lf-calc.js`, `lf-render.js`, `lf-csv-import.js`, `lf-tarifa-custom.js` | `parseNum`, `clampNonNeg`, `round2`, `formatMoney`, `escapeHtml`, `esNumericoValido`, `animateCounter`, `createSuccessParticles`, `formatValueForDisplay` | eval | utilidades puras y formateo de toda la UI |
| `lf-state.js` | `lf-ui.js`, `lf-tooltips.js`, `lf-cache.js`, `lf-inputs.js`, `lf-render.js`, `lf-tarifa-custom.js` | `el`, `state`, `DEFAULTS`, `SERVER_PARAMS`, `LS_KEY`, `JSON_URL`, `THEME_KEY`, `$` | eval | referencias DOM y estado global del comparador |
| `lf-csv-utils.js` | `lf-csv-import.js` | `window.LF.csvUtils` (`assertRelevantXlsxFormulasResolved` incluido) | eval | importacion CSV/XLSX, formulas XLSX sin cache y clasificacion P1/P2/P3 |
| `lf-csv-utils.js` | `desglose-integration.js` | `window.LF.csvUtils.fetchJsonWithTimeout` | perezoso, fail-closed | deadline de la descarga de `tarifas.json`: sin el helper no se descarga, para no arriesgar un fetch que no resuelva nunca |
| `lf-csv-report.js` | `lf-csv-import.js` | `window.LF.csvReport` | perezoso, con fallback | aviso persistente de importacion fallida y reporte del archivo; sin el modulo vuelve el toast de siempre |
| `lf-csv-import.js` | `lf-datadis.js` | `window.LF.procesarCSVConsumos`, `window.LF.mostrarPreviewCSV` | perezoso, con guard | importacion directa desde Datadis; sin ellas `initDatadisImport` OCULTA el boton (que viene en el HTML) y queda el importador de CSV |
| `lf-datadis.js` | `lf-app.js` | `window.LF.initDatadisImport` | perezoso, con guard | boton "Importar de Datadis" (en el HTML, ver la nota tras esta tabla); sin el modulo (offline, SW antiguo) `lf-app.js` lo oculta (`ocultarSiInerte`) |
| `lf-ui.js` | `lf-cache.js`, `lf-inputs.js`, `lf-render.js`, `lf-csv-import.js`, `lf-tarifa-custom.js` | `toast`, `setStatus`, `showError`, `clearErrorStyles`, `applyButtonState` | eval | avisos, estado de carga y marcado de errores |
| `lf-tooltips.js` | `lf-render.js` | `initTooltips`, `bindTooltipElement` | eval | tooltips de la tabla de resultados |
| `lf-inputs.js` | `lf-calc.js` | `__LF_getFiscalContext`, `getInputValues` | eval | contexto fiscal del motor de calculo |
| `factura-parsers.js` | `factura.js` | `window.__LF_FacturaParsers` | eval, con guard | extraccion de factura PDF |
| `lf-sw-update.js` | `lf-app.js` | `window.LF.initSwUpdate` | eval, **sin aviso** | registro del SW, PWA, offline y auto-update |
| `lf-state`, `lf-utils`, `lf-ui`, `lf-tooltips`, `lf-cache`, `lf-inputs`, `lf-calc`, `lf-render`, `lf-csv-import`, `lf-tarifa-custom` | `lf-app.js` | APIs de estado, UI, calculo y render | eval | coordinador completo de la home |

`lf-utils.js`, `lf-ssaa.js`, `lf-csv-utils.js` y `lf-state.js` ejecutan cada uno
`window.LF = window.LF || {}`. Los cuatro preceden a `lf-ui.js`, que es el primer
consumidor que desestructura. Esa redundancia es la razon de que
`const { el } = window.LF` no pueda lanzar `TypeError` en produccion salvo que
fallen los cuatro a la vez. **Es una propiedad del orden actual, no del codigo:
adelantar `lf-ui.js` la destruiria.**

Los cuatro ficheros de desglose se montan sobre
`window.__LF_DesgloseFactura = window.__LF_DesgloseFactura || {}` y resuelven sus
funciones de forma perezosa. Ese grupo si es reordenable internamente. No hay
motivo para hacerlo.

### 3.2 Solar

| Productor | Consumidor | Simbolos | Momento | Se rompe |
| --- | --- | --- | --- | --- |
| `lf-config.js` | `bv/bv-sim-monthly.js` | `window.LF_CONFIG.INDEXED_SURPLUS_REFERENCE_PRICE` | eval, con fallback `0.02` | referencia para excedentes indexados sin curva horaria |
| `lf-config.js` | `bv/bv-sim-monthly.js` | `window.LF_CONFIG.calcularImpuestoIndirecto` | perezoso, con fallback no equivalente | IVA/IGIC/IPSI: el fallback defensivo conserva la multiplicacion flotante y no es la ruta fiscal canonica |
| `lf-csv-utils.js` | `bv/bv-import.js` | `window.LF.csvUtils` (`assertRelevantXlsxFormulasResolved` incluido) | eval | importacion CSV/XLSX del simulador y rechazo de formulas XLSX relevantes sin cache |
| `lf-csv-utils.js` | `bv/bv-sim-monthly.js` | `csvUtils.getPeriodoHorarioCSV` | perezoso, error explicito | clasificacion horaria del motor mensual |
| `lf-csv-utils.js` | `bv/bv-sim-monthly.js` | `csvUtils.fetchJsonWithTimeout` | perezoso, fail-closed | deadline de la descarga de `tarifas.json` en `loadTarifasBV()`: sin el helper no se descarga, para no dejar el simulador esperando a un fetch que no resuelva |
| `bv/bv-ui-helpers.js` | `bv/bv-ui.js` | `window.BVSim.manualUi` | DOM ready, con guard | tabla manual, saldo BV y coste neto |
| `lf-surplus-prices.js` | `bv/bv-ui.js` | `window.LF.surplusPrices` | perezoso | excedentes indexados contra `data/surplus/` |
| `lf-csv-report.js` | `bv/bv-ui.js` | `window.LF.csvReport` | perezoso, con fallback | aviso persistente de importacion fallida; sin el modulo vuelve el toast |
| `bv/bv-ui.js` | `lf-datadis.js` | `window.BVSim.importarFichero` | DOM ready, con guard | boton "Importar desde Datadis" del simulador (en el HTML): bv-ui publica `importarFichero` en su DOMContentLoaded, registrado antes que el de lf-datadis (va detras, sin defer); sin el, `initDatadisImport` oculta el boton, y si falta `lf-datadis.js` lo oculta bv-ui |
| `lf-sw-update.js` | `shell-lite.js` | `window.LF.initSwUpdate` | eval, **sin aviso** | registro del SW en la ruta solar |

**Botones de importar en el HTML, no creados por JS (30/10/2026).** "Importar CSV" y "Datadis" en
la home (`#btnSubirCSV`, `#btnImportarDatadis`, dentro de `.actions-center`) e "Importar desde
Datadis" en el simulador (`#bvImportarDatadis`) vienen en el HTML; `lf-csv-import.js` y
`lf-datadis.js` solo les conectan el comportamiento (marcan `data-lf-listo`). Cuando los creaba
el JS al arrancar, la barra de la home se recolocaba o partia en dos filas: CLS de carga 0,13-0,29
entre 769 y 1.180 px de ancho (medido en produccion el 30/10/2026, el del CSV ya de antes y el de
Datadis ampliando el rango); en el HTML, 0 en todos los anchos. Si su modulo no los conecta se
OCULTAN (`lf-app.js` `ocultarSiInerte`, `bv-ui.js` e `initDatadisImport`): nunca un boton que no
hace nada. No vuelvas a crearlos por JS. Lo vigila `tests/datadis-import.test.js`.

### 3.3 Observatorio

| Productor | Consumidor | Simbolos | Momento | Se rompe |
| --- | --- | --- | --- | --- |
| `pvpc-stats-csv.js` | `pvpc-stats-ui.js` | `window.__LF_PvpcStatsCsv` | eval, con guard | CSV de excedentes del usuario |
| `pvpc-stats-engine.js` | `pvpc-stats-ui.js` | `window.PVPC_STATS` | perezoso, con guard | carga y agregacion de datos |
| `vendor/chartjs/chart.umd.js` | `pvpc-stats-ui.js` | `window.Chart` | perezoso, con guard | graficos de evolucion y perfil horario |
| `lf-config.js` | `lf-surplus-prices.js` | `window.LF_CONFIG.roundMoneyProducts` | perezoso, con fallback no equivalente | valor monetario exacto de excedentes mensuales y del periodo |
| `lf-csv-utils.js` | `pvpc-stats-csv.js` | `window.LF.csvUtils` (`assertRelevantXlsxFormulasResolved` incluido) | perezoso, error explicito | parseo CSV/XLSX de excedentes, normalizacion horaria y formulas relevantes sin cache |
| `lf-csv-report.js` | `pvpc-stats-ui.js` | `window.LF.csvReport` | perezoso, con fallback | aviso persistente de importacion fallida; sin el modulo la nota conserva el mensaje completo |
| `lf-sw-update.js` | `shell-lite.js` | `window.LF.initSwUpdate` | eval, **sin aviso** | registro del SW en el observatorio |

## 4. Invariantes

### 4.1 Cadena temprana del `<head>`

`error-bootstrap.js` -> `config.js` -> `theme.js`, los tres **sin `defer` ni
`async`**, en las tres aplicaciones.

- `error-bootstrap.js` debe ser el primer script externo. Registra el listener de
  `error` en fase de captura, asi que solo ve los fallos de los scripts que se
  cargan DESPUES de el. Ademas actua como watchdog cuando un coordinador entero
  no llega a ejecutarse y por tanto no puede mostrar su propio guard. Si falla
  especificamente la descarga de `theme.js`, aplica de inmediato la parte visual
  minima del tema guardado, antes de que el parser avance hasta el CSS.
- `config.js` publica `currentYear`, `PVPC_DATASET_BASE` y `SSAA_DATASET_URL`, y
  envuelve `goatcounter.count` antes de que `tracking.js` cree ese objeto.
- Ponerles `defer` los moveria detras del parseo completo: perderian la ventana
  de errores tempranos que existen para capturar.
- `frame-guard.js` va entre `error-bootstrap.js` y `config.js`, tambien sin `defer` ni
  `async`: detras del bootstrap para que un fallo de su descarga quede registrado, y delante
  de todo lo demas para que en un iframe ajeno no llegue a ejecutarse nada mas. Ver 4.7.

El contenido del script inline del `<head>` esta hasheado en la CSP. Editarlo
exige regenerar el hash y, si no se hace, falla
`tests/csp-inline-hash.test.js`. Mover el bloque sin cambiar su contenido no
altera el hash, aunque si puede romper las invariantes de posicion del bootstrap.

### 4.2 Tema antes del CSS

`theme.js` debe ir **antes del primer `<link rel="stylesheet">`** y **sin `defer`
ni `async`**, en todas las paginas que lo cargan.

Aplica la clase `.light-mode` sobre `<html>` antes de que se construya el CSSOM.
Con `defer`, o colocado detras de las hojas de estilo, la clase puede llegar
despues del primer pintado: eso **puede permitir un primer pintado con el tema
predeterminado y provocar un flash de tema, segun el momento de carga y
pintado**. No esta garantizado en todas las cargas (depende de red, cache y de
cuando decida pintar el navegador), pero es un riesgo real que no se puede
descartar por observacion puntual, y el coste de mantener la invariante es cero.

Si el fichero esta correctamente colocado pero su descarga falla en una de las
tres aplicaciones, `error-bootstrap.js` reproduce inmediatamente la
inicializacion visual minima (`almax_theme`, `.light-mode` y globals compartidos)
y encola el `error-script-load`. No reintenta ni sustituye el resto de
responsabilidades de `theme.js`; por eso el fichero y su orden siguen siendo
obligatorios.

Colocarlo con `defer` o detras del CSS sigue siendo una regresion puramente
visual: ningun calculo falla, ninguna consola avisa y ninguna telemetria la
registra. Si aparece, solo se detecta mirando.

### 4.2b Estado temprano del formulario de la home (usuario que vuelve)

Desde el 20/11/2026 `theme.js` tambien adelanta, SOLO en la home y en anchos >= 521 px, lo
que `loadInputs()` (`lf-inputs.js`, en `DOMContentLoaded`) restaurara despues del primer
pintado. Sin ello, en pantallas altas los bloques de placas solares, bono social y vivienda
en Canarias y las dos pastillas del indicador "Total kWh" aparecian ~190 ms despues y
empujaban el footer visible (CLS de carga 0,012-0,077):

- Marca `<html>` con `lf-pre-solar`, `lf-pre-bono` y `lf-pre-canarias` a partir de lo
  guardado (`almax_comparador_v6_inputs`) o de una configuracion compartida en la URL, con
  las mismas reglas que `loadInputs()` (claves de `SHAREABLE_INPUT_KEYS`; `asBool`).
  `styles.css` muestra esos bloques con `!important` sobre su `display:none` en linea, y
  `updateSolarUI()`, `updateBonoSocialUI()` y `updateZonaFiscalUI()` retiran la marca al
  tomar el control. En `load` se retiran siempre (carga parcial sin `lf-inputs.js`).
- Pinta `#kwhHint` con los textos que `saveInputs()` guardo en el mismo JSON (`vistaKwh`),
  con la estructura de `updateKwhHint()`, mediante un `MutationObserver` que espera a que
  exista `#btnCalc` (el parser ya cerro el indicador) y entrega antes del siguiente pintado.

En el observatorio, `theme.js` marca `<html>` con `lf-pre-excedentes` si la URL trae
`?type=surplus` (misma regla que `parseParams()`): la seccion de CSV de excedentes viene oculta
en el HTML y el CSS la muestra con la marca; `pvpc-stats-ui.js` la retira al arrancar
(`syncCsvSectionVisibility`). Antes se decidia al llegar los datos y todo subia ~300 px.

Por que no en movil (<= 520 px, el corte del formulario a una columna): alli el salto quedaba
fuera de la pantalla (CLS 0) y pintar mas en el primer fotograma costaba ~50 ms de FCP con CPU
4x. En tablets y ventanas estrechas si se veia (768x1024: 0,002-0,023), por eso el corte no es 769. Por que no una altura reservada: las
pastillas ocupan una o dos filas segun las cifras. Si cambias `DEFAULTS`, `loadInputs()`,
`updateKwhHint()` o el `display` con que se muestran esos bloques, cambia tambien esta
prediccion: la vigila `tests/arranque-usuario-vuelve.test.js` (paridad con `loadInputs()`).

### 4.3 Orden de ejecucion y `defer`

Para las dependencias marcadas como **eval** en la seccion 3, la invariante es:
**el productor debe EJECUTARSE antes que el fichero consumidor.** Las
dependencias marcadas como **DOM ready** o **perezoso** se resuelven mas tarde y
solo exigen que el productor exista antes de ese punto de uso. El orden
productor -> consumidor que conserva hoy el HTML para estas ultimas es una
politica conservadora, no una necesidad tecnica de evaluacion.

El orden de ejecucion no es el orden del documento. Para scripts clasicos
insertados por el parser, el navegador ejecuta:

1. primero **todos los que no llevan `defer`**, en orden de documento, durante el
   parseo;
2. despues **todos los diferidos**, en orden de documento, antes de
   `DOMContentLoaded`.

Para un par con consumo en eval salen cuatro combinaciones, y **solo una es
insegura independientemente del orden documental**:

| Productor | Consumidor | Condicion de seguridad |
| --- | --- | --- |
| sin `defer` | sin `defer` | seguro **solo si** el productor aparece antes en el documento |
| con `defer` | con `defer` | seguro **solo si** el productor aparece antes en el documento |
| sin `defer` | con `defer` | seguro **aunque** el consumidor aparezca antes en el documento: el productor corre durante el parseo y el consumidor despues |
| con `defer` | sin `defer` | **inseguro siempre**: el consumidor corre durante el parseo, antes que el productor diferido, sin importar el orden en el HTML |

La fila peligrosa es la ultima, y es contraintuitiva: el HTML puede leerse
perfectamente ordenado y aun asi el consumidor gana. Regla operativa para
dependencias en eval: **nunca combines un productor diferido con un consumidor
no diferido.**

`async` queda fuera de este modelo. Un script `async` se ejecuta en cuanto
termina su descarga, sin garantia de orden respecto a los demas; por tanto no
permite garantizar una dependencia productor -> consumidor. Esta prohibido en
las tres aplicaciones y tiene test propio.

#### Contrato propio de la home (mas estricto que lo anterior)

Ademas de la regla general, **todos** los `<script src>` del `<body>` de
`index.html` llevan `defer`. Es un contrato del repositorio, deliberadamente mas
conservador que la necesidad tecnica: segun la tabla, algunas combinaciones
mixtas conservarian correctamente una dependencia aislada, pero mantener el
`<body>` homogeneo hace que el orden de ejecucion coincida con el orden de
lectura del HTML y evita tener que razonar sobre colas diferidas en cada revision.

Mezclar ahi un script sin `defer` lo adelantaria por delante de todos los demas.
Si fuera `lf-app.js`, `window.LF` no existiria todavia y la calculadora quedaria
deshabilitada.

### 4.4 Cascada CSS

El orden real y necesario es:

```
styles.css  ->  pro.css  ->  CSS especifico de pagina
```

`pro.css` es una capa de correccion sobre `styles.css`, y el CSS especifico de
cada aplicacion es una capa de identidad sobre `pro.css`. Los tres solapamientos
conocidos tienen especificidad identica, asi que el ganador lo decide solo el
orden de carga:

| Selector | Regla en la capa previa | Regla en la capa posterior | Gana |
| --- | --- | --- | --- |
| `.container` | `styles.css`: `max-width:1400px` | `pro.css`: `max-width:100%` | `pro.css` |
| `.container` | `pro.css`: `max-width:100%` | `estadisticas.css`: `max-width:1480px` | `estadisticas.css` |
| `.desglose-modal` | `pro.css`: `max-width:calc(100vw - 32px)` | `desglose-factura.css`: `max-width:900px` | `desglose-factura.css` |

Consecuencias de invertir el orden: el observatorio pierde su ancho maximo y el
modal de desglose pasa a ocupar casi toda la pantalla en escritorio.

Nota de estado: por la primera fila, en la home y en el simulador solar el tope
de `1400px` de `styles.css` esta anulado hoy. Queda registrado como hecho
verificado, no como propuesta de cambio.

### 4.5 Service Worker

`lf-sw-update.js` debe ejecutarse antes que sus dos consumidores: `lf-app.js` en
la home y `shell-lite.js` en solar y observatorio.

Ambos consumidores hacen:

```js
if (window.LF && typeof window.LF.initSwUpdate === 'function') { ... }
```

El `if` es correcto como defensa, pero convierte el error de orden en un no-op
sin **ninguna senal diagnostica**: no lanza excepcion, no escribe en consola y no
emite `init-incompleto/*`.

Conviene separar dos cosas que es facil mezclar:

- **Sintoma funcional observable**: si lo hay. El sitio se queda sin registro de
  service worker, sin precache, sin modo offline y sin auto-update de despliegue.
  Todo eso se puede comprobar.
- **Senal diagnostica inmediata**: no la hay. Nada avisa de que haya ocurrido.

Lo que distingue a esta invariante de las demas de la seccion 5.2 no es que sea
inobservable, sino **cuando y como se observa**: sus consecuencias no aparecen en
la primera visita ni en la superficie visible de la pagina. Salen a la luz en una
segunda visita, sin red, o al desplegar una version nueva, y para entonces se
atribuyen con facilidad a la red o a la cache del navegador.

Por eso tiene test propio. El punto 6 de la seccion 7 es la comprobacion manual
mas directa; los puntos 7 y 8 tambien la delatan de forma indirecta.

Un fallo transitorio del `register()` inicial tampoco deja ya la pestana sin SW
hasta la siguiente navegacion. `requestSwUpdate()` conserva el throttle de 15 s,
pero si en un trigger posterior (`online`, `focus`, `visible` o intervalo) no hay
registro existente, vuelve a ejecutar `register(swUrl, { updateViaCache: 'none' })`
y enlaza el mismo ciclo `waiting/updatefound` que en el registro inicial. Esto no
cambia la politica de recarga automatica tras un arranque incompleto: solo recupera
el registro normal del Service Worker dentro de la misma sesion.

#### Pagina de un build anterior al SW que la controla

Una pagina puede ejecutar a la vez su HTML de un build y codigo cargado tarde de otro: la rama de
scripts de `sw.js` es *network-first* y GitHub Pages ignora el `?v=`, asi que una peticion tardia
con el `v` antiguo recibe los bytes publicados ahora. La defensa no es rechazar esa respuesta (no
hay de donde sacar los bytes antiguos), sino **recargar la pagina obsoleta**:

- El build de la pagina es `window.__LF_BUILD_ID`, que `tracking.js` toma del `?v=` con el que el
  HTML pidio el propio `tracking.js` (no del contenido recibido). Por eso `tracking.js` debe ir
  antes de `lf-sw-update.js` en home, solar y observatorio.
- `lf-sw-update.js` compara ese build con `GET_VERSION` del controlador al arrancar, en el primer
  `controllerchange` (un visitante nuevo puede recibir un HTML antiguo del CDN mientras se instala
  el SW nuevo) y, si el SW no respondio, en `visible`/`focus`/`online`/intervalo. Solo si el SW es
  **mas nuevo** marca la pagina como obsoleta y usa la recarga existente.
- La recarga no se hace si la pagina ya es del build del SW activo o posterior: la primera visita
  tras un despliegue (HTML nuevo por red, SW nuevo activado despues) ya no se recarga sola.
- Las comparaciones son de texto sobre `AAAAMMDD-HHMMSS`: **`CACHE_VERSION` debe crecer en cada
  despliegue** (`tests/cache-version-monotonic.test.js`).
- La calculadora (`calcular-factura-luz.html`) tiene su propio registro inline del SW y las guias no
  usan el coordinador: esta comprobacion no aplica ahi.

Detalle, pruebas en Chrome y transicion real en `AUDITORIA-REGISTRO.md` (ronda 42).

#### Coherencia de build en fallback de scripts y workers

Los recursos first-party que llevan `?v=YYYYMMDD-HHMMSS` no pueden usar como
fallback ejecutable una copia perteneciente a otra identidad de `CACHE_VERSION`.
El escenario relevante es una navegacion *network-first* en la que un SW antiguo
sirve un HTML nuevo y falla solo la descarga de uno de sus scripts: devolver el
script antiguo con HTTP 200 evita todos los guards de `error-bootstrap.js` y puede
mezclar contratos de evaluacion sin ninguna excepcion.

Por eso, si un `script` o `worker` versionado pide un `v` distinto al
`CACHE_VERSION` del worker controlador, `sw.js` falla cerrado en vez de entregar
un modulo funcional de su cache. Hay dos excepciones deliberadas:
`error-bootstrap.js` y `lf-sw-update.js`. Ambos forman la via de recuperacion y
pueden servirse desde la cache del worker anterior para conservar el watchdog,
el aviso y la actualizacion/recarga cuando el resto de la cadena queda bloqueado.
Ningun modulo de calculo, importacion, parsing o render comparte esa excepcion.

El fallback cubre tambien el **cuerpo cortado a mitad**. `fetch()` resuelve con las
cabeceras, asi que un 200 cuya conexion se pierde durante la descarga no rechaza.
Antes de entregar la respuesta de red, la rama de scripts/estilos/workers lee entero
un clon (`await fresh.clone().arrayBuffer()`); si la lectura falla, cae al mismo
fallback y con las mismas reglas de build. Hasta el 06/10/2026 `cachePutSafe` se
tragaba ese error y el SW devolvia la respuesta rota aunque hubiera copia sana: hojas
de estilo sin cargar (8 casos en GoatCounter, todos Safari) y, con un script, la
calculadora degradada. Reproducido en WebKit y Chromium con un servidor que corta el
cuerpo, con control negativo contra el `sw.js` anterior. No anade latencia: el
`cache.put` del clon ya obligaba a esperar el cuerpo completo antes de responder.
Regresiones en `tests/sw-runtime-resilience.test.js`.

Desde el 07/10/2026 (ronda 64) la misma lectura (`bodyArrivesWhole`) protege tambien la
navegacion HTML, los datos regulados (`data/pvpc`, `data/surplus`, `data/ssaa`, censo
CNMC) y el indice de guias con `llms*.txt`. Solo se lee un 2xx: un 404/410 se entrega
tal cual y nunca se cambia por una copia antigua. En navegacion, un HTML cortado solo se
sustituye por la copia de ESA pagina o por el `index.html` de su directorio; nunca cae a
`INDEX_PATH`, porque la home servida bajo `/guias/...` resuelve sus `js/...` relativos
contra el directorio equivocado y sale rota. Sin copia propia, `Response.error()`. Sin
el arreglo, Chromium dejaba la pagina en blanco, en WebKit el enlace no navegaba y un
JSON de PVPC cortado sacaba al PVPC del ranking, todo con copia sana en cache.
`tarifas.json`, la sonda `__lfprobe` y el stale-while-revalidate de estaticos quedan
fuera a proposito (network-only por contrato, o ya sirven la copia cacheada primero).

La misma regla vale para TODA navegacion que no llega sana (5xx, cuerpo cortado o sin red):
`matchNavigationFallback()` prueba la copia de esa pagina, el `index.html` de su
directorio y, solo para paginas del mismo directorio que la home, `INDEX_PATH`. Una guia
nunca visitada abierta sin red muestra la pagina "sin conexion" del navegador en vez de
una home rota bajo `/guias/` (decidido el 07/10/2026, ronda 64).

Dentro del mismo build, el fallback usa `ignoreSearch: true`: el precache guarda
los first-party con URL estable (sin `?v=`), mientras un vendor lazy como PDF.js
puede quedar guardado en runtime con la query de build. Ambas claves son sanas
dentro de la misma `CACHE_NAME`. Esto permite reutilizar PDF.js offline despues
de una carga online completa sin abrir la puerta a ejecutar bytes de otro build.
La primera carga offline de un vendor lazy que nunca se descargo sigue sin estar
garantizada y no debe resolverse inflando el precache preventivamente.

`factura.js` mantiene PDF.js fuera del arranque general. Al abrir el modal inicia
una precarga oportunista y no bloqueante del core para aprovechar el tiempo que
el usuario tarda en elegir el archivo; al subir la factura vuelve a esperar esa
misma carga o la reintenta si fallo. `__LF_pdfjsLoading` evita descargas duplicadas.
Esta precarga solo pide codigo first-party: no accede a la factura ni activa OCR.
Antes de evaluar el core, `factura.js` instala compatibilidad para
`Promise.withResolvers` y `Map#getOrInsertComputed`. Tras cargarlo, configura como
`workerSrc` `js/pdfjs-worker-bootstrap.mjs?v=<build>`; el bootstrap repite ambas
dentro del realm del worker antes de importar `pdf.worker.min.mjs` con la misma
query. Ademas reexporta
`WorkerMessageHandler`: esa exportacion es contrato, porque PDF.js la usa como
fallback cuando no puede crear un Worker dedicado. No sustituyas el bootstrap
por un script sin exportar, no apuntes `workerSrc` de nuevo al vendor y no
retires ninguno de los shims sin demostrarlo contra la build real en
`tests/pdfjs-real.test.js` y `tests/factura-lifecycle.test.js`.

La build vendorizada debe proceder siempre de `pdfjs-dist/legacy/build/` y core
y worker deben conservar la misma version exacta. La extraccion de texto usa
`streamTextContent().getReader()` deliberadamente: `getTextContent()` consume
internamente el stream mediante iteracion asincrona y falla en versiones de
Safari/WebKit que tienen `getReader()` pero carecen de ese iterador. Este camino
es tambien contrato de compatibilidad, no una preferencia de estilo.

El procesado PDF inicial que arranca al subir el archivo —no el OCR opcional—
programa un watchdog de ultimo recurso a los 90 s (`__LF_MAX_PDF_PROCESSING_MS` y
`__LF_startProcessingWatchdog` en `js/factura.js`). Cuando su callback puede
ejecutarse, invalida la operacion, libera `window.__LF_FACTURA_BUSY`, oculta el
loader, restaura el area de subida y avisa de que la factura tarda demasiado; los
aborters registrados cancelan `loadingTask` y renders cuando es posible. Existe
porque las promesas del pipeline PDF (`import()`, `getDocument`, `render` y lectura
de texto) no traen un deadline comun.

No es una interrupcion preventiva del hilo: un temporizador JavaScript no puede
cortar una llamada sincronica que ya este ejecutandose —por ejemplo, una pasada de
`jsQR`— y actuara al recuperar WebKit el bucle de eventos. Tampoco limita el OCR,
que tiene su propio ciclo de cancelacion y puede necesitar mas tiempo. El watchdog
se incorporo al atender los reportes de spinner en iPhone para que una espera
asincrona futura termine en un estado visible. El control negativo con el codigo
anterior reprodujo la incompatibilidad de WebKit y, con facturas reales, tambien la
espera muda: el loader siguio visible durante los 45 s muestreados sin mostrar
aviso alguno. Con la fixture sintetica, en cambio, fallaba rapido y con error
visible, porque no entra al barrido QR por imagen. Lo que no se instrumento es el
estado concreto de los dispositivos que reportaron el problema. El comportamiento del watchdog esta cubierto
por `tests/factura-lifecycle.test.js`; si cambias el plazo, el alcance o el texto
del aviso, actualiza tambien esas regresiones.

El `import()` del core tiene ademas su propio deadline de 60 s
(`__LF_PDFJS_LOAD_TIMEOUT_MS`), por debajo del watchdog para dar un error
atribuible en vez de que lo tape el corte general. No es redundante: `import()`
no se puede cancelar y, si la red deja la peticion pendiente para siempre, la
promesa nunca se asienta. Como `__LF_pdfjsLoading` solo se limpia en un `finally`
que exige que la promesa termine, sin deadline esa promesa queda envenenada y
todos los intentos posteriores del usuario esperan a un muerto, incluso despues
de que el watchdog haya recuperado la interfaz.

Por eso el reintento cambia la **query** (`lf_retry=N`) y no solo el fragmento:
medido en WebKit, tras un `import()` colgado a nivel de red un `#fragment` nuevo
no emite ninguna peticion HTTP nueva y el segundo intento vuelve a fallar. `v` se
conserva intacto para no romper el guard de build del Service Worker, y la query
extra solo aparece despues de un fallo.

El mismo principio rige el vendor del worker: con `#lf-pdf-worker-retry-N` en su URL,
`pdfjs-worker-bootstrap.mjs` pide `pdf.worker.min.mjs` con `lf_retry=N` (conservando `v`). En
modo fake-worker ese `import()` corre en la pagina y Chromium memoriza el fallido, asi que repetir
la misma URL dejaba la lectura de PDF rota toda la sesion tras un solo corte de red. La URL del
propio bootstrap sigue reintentandose por fragmento.

Limite conocido y deliberado: si la precarga sigue en vuelo cuando el usuario
selecciona la factura y esa precarga acaba fallando, ese PRIMER procesamiento
comparte la misma promesa y falla con ella; la peticion HTTP nueva llega en el
intento siguiente. No se anade un `catch` que caiga a un import nuevo dentro del
mismo intento porque sumaria hasta otros 60 s antes de mostrar nada y el watchdog
saltaria igual a los 90 s. Lo que importa es que el estado ya no puede quedar
envenenado indefinidamente: tras el error, el siguiente intento arranca limpio.

En los handlers runtime, Cache Storage es una mejora de resiliencia y no un
requisito para llegar a la red. Si `caches.open(CACHE_NAME)` falla por cuota,
privacidad o indisponibilidad de la API, navegaciones, scripts, estilos, workers,
datos y estaticos same-origin continúan por `fetch()` sin lectura ni escritura de
cache. Esta degradacion no se aplica a `install`: el precache obligatorio sigue
siendo estricto y atomico, de modo que un worker incompleto no toma el control.


#### Política de fallback HTTP para datos runtime

`sw.js` usa *network-first* para `data/pvpc/`, `data/surplus/`, `data/ssaa/`, el censo local
de comercializadoras CNMC, el índice de búsqueda de guías y las referencias de asistente.
El censo sigue además en el precache para que su primera consulta funcione offline, pero la ruta
runtime permite recibir un commit de datos sin esperar a cambiar `CACHE_VERSION`. `fetch()` no
rechaza una Promise por un 503,
por lo que el worker distingue explícitamente estados HTTP:

- **408, 429 y 5xx**: degradación transitoria. Si existe una respuesta `2xx` sana en Cache
  Storage del build activo, se sirve esa copia; si no existe, se devuelve el error de red.
- **404 y 410**: ausencia/retirada real. Se conserva la respuesta del origen y no se
  resucita una copia antigua.
- **Excepción de red**: se usa únicamente una copia cacheada con `ok === true`; si no hay,
  se devuelve `Response.error()`.

Esta capa mejora resiliencia, pero no sustituye las validaciones de negocio: `pvpc.js` falla
cerrado ante periodos estándar incompletos y `lf-ssaa.js` distingue dato regulado ausente de
coste cero. Además, una respuesta HTTP 200 se valida antes de quedar fijada en las cachés de
negocio de SSAA, excedentes, Observatorio e índice de guías: JSON vacío o estructuralmente
malformado se trata como fallo reintentable. Así también queda protegido el primer visitante,
que todavía no tiene caché local.

### 4.6 Privacidad durante el arranque

`error-bootstrap.js` encola unicamente `{ kind, source, line, col }`. `kind`
distingue JavaScript y cargas first-party de script, estilo, preload, imagen o
medio, sin ampliar la forma del registro. No guarda mensajes, stacks ni URLs
completas; solo acepta recursos `http:`/`https:` del mismo origen. `tracking.js`
drena esa cola, emite el evento primario y un contexto cerrado con aplicacion,
estado online, navegador, controlador/version del SW, cache y Resource Timing
cuando esas APIs estan disponibles. Despues aplica opt-out y saneo.

Cualquier cambio en el buffer temprano debe conservar esa forma: es lo que
permite diagnosticar cargas parciales sin enviar datos del usuario.

En paralelo al buffer de telemetria, el bootstrap puede dejar hasta ocho
solicitudes funcionales cerradas `{ app, dependency, build, phase }` en
`__LF_PENDING_INIT_RECOVERY`. No contienen mensajes, URLs, stacks ni valores del
usuario. Cuando carga `lf-sw-update.js`, fuerza `registration.update()`, consulta
`GET_VERSION` y ofrece `Recargar ahora`; una diferencia entre el build de pagina
y SW se presenta como pestana obsoleta. `phase` solo admite `initial` o
`runtime`: unicamente `initial` habilita el reintento automatico. Un script
dinamico que falla despues de completar el arranque conserva su diagnostico de
carga, pero delega la recuperacion en su cargador especifico. `tracking.js`, el
sender de GoatCounter y los vendors lazy de PDF/XLSX/OCR/QR se excluyen de la
recuperacion de pagina: son opcionales o ya tienen reintento propio. El banner
`index-extra.js` y `aecc-banner.js` tambien son UI opcional: su fallo conserva
`error-script-load/*` para diagnostico, pero no convierte una calculadora
plenamente operativa en un `init-incompleto` ni consume el unico auto-reload de
la pestana.

### 4.7 Antiincrustacion (`frame-guard.js`)

LuzFija.es no funciona dentro de un iframe de otra web. GitHub Pages no deja enviar
`X-Frame-Options` ni `frame-ancestors`, y esa directiva se ignora en una CSP de `<meta>`, asi
que la defensa es `js/frame-guard.js`:

- **Donde**: en las 36 paginas con scripts, sincrono en el `<head>` y antes de la primera hoja de
  estilo. En las tres aplicaciones va justo detras de `error-bootstrap.js`; en el resto es el
  primer `<script>` del documento. Las dos redirecciones del simulador (`script-src 'none'`) no lo
  llevan: llevan a la pagina solar, que si. Lo fija `tests/frame-guard.test.js`, que tambien
  obliga a cualquier pagina nueva.
- **Que hace**: si algun ancestro es de otro origen (`location.ancestorOrigins`; sin
  ella, en navegadores antiguos, sube por la cadena de padres y leer la ubicacion de uno de otro
  origen lanza `SecurityError`, asi que tambien bloquea un ancestro ajeno intermedio), llama a
  `window.stop()` y lleva el iframe a `/pagina-incrustada.html?desde=<ruta>`. No se ejecuta
  ningun script posterior: ni la app, ni `tracking.js` (no se cuenta visita), ni descargas de
  `tarifas.json` o `data/`. Abierta normalmente o en un iframe del propio origen no hace nada.
- **Pagina de aviso**: estatica, `noindex`, sin app, sin analitica y sin fuentes propias (en un
  iframe con sandbox el origen es opaco y las fuentes fallarian por CORS). Su boton lleva a la
  pagina original: navega la ventana superior y, si el sandbox lo impide, abre una pestana nueva.
  `desde` solo se acepta si resuelve al propio origen (no es una redireccion abierta). Abierta
  fuera de un iframe ajeno, redirige a la pagina pedida.
- **Por que no se pinta el aviso en el mismo documento**: medido el 18/10/2026, tras
  `window.stop()` Chrome no vuelve a pintar el iframe (sin frames de `requestAnimationFrame`,
  queda en blanco) y en WebKit el iframe no dispara `load`, de modo que la pagina que incrusta
  se queda cargando. Navegar a un documento normal funciona en los tres motores.
- **Service worker**: `frame-guard.js` y `pagina-incrustada.html` van en `CORE_ASSETS`. El aviso
  tiene que estar garantizado: sin red y sin el aviso en cache, la navegacion caeria a
  `index.html` servido en la ruta del aviso, donde el guard no para la carga (cree estar en el
  aviso) y la app arrancaria dentro del iframe ajeno. Senalado en revision externa el 18/10/2026.
- **Fallo de descarga**: `error-bootstrap.js` lo trata como opcional (como `tracking.js`): queda
  `error-script-load/frame-guard/*` y no hay recuperacion ni recarga, porque la pagina abierta
  normalmente funciona igual sin el.
- **Fechas SEO**: `maskVolatileSeoChanges` ignora la linea del guard; darlo de alta no puede
  sellar como "actualizadas" las paginas.
- **Limites**: un iframe con `sandbox` sin `allow-scripts` no ejecuta el guard, pero tampoco la
  app. Copiar el codigo a otro dominio no lo para el guard, lo cubre la licencia.

### 4.8 Preloads explicitos del `<head>` (meta CSP sin descubrimiento especulativo)

**Causa** (medida y confirmada en el codigo de Chromium el 12/11/2026): con un
`<meta http-equiv="Content-Security-Policy">`, el escaner de precarga de Chromium no
pide nada. `html_preload_scanner.cc` (`if (!RuntimeEnabledFeatures::
AllowPreloadingWithCSPMetaTagEnabled())`, comentario "Don't preload anything if a CSP
meta tag is found") resetea el tokenizer y devuelve; la feature es `status:
"experimental"`, apagada en estable. Ocurre con cualquier contenido de la CSP y en
cualquier posicion del `<head>`. Consecuencia: cada script sincrono y cada hoja se
descubria solo cuando el parser llegaba a ella, en serie (traza de PageSpeed:
error-bootstrap 208-380 ms, frame-guard 385-497, config 500-684, theme 688-847 y el CSS
desde 852). Es un comportamiento de Chromium, no una regla de HTML; Firefox y Safari no
estan medidos.

**Contrato**:

- El parser procesa los `<link rel="preload">` antes de bloquearse en el siguiente
  `<script>`, asi que arrancan la descarga sin cambiar el orden de EJECUCION de 4.1-4.4.
- Antes de `frame-guard.js` solo se precarga el propio `frame-guard.js`: dentro de un
  iframe ajeno se descarga igualmente. El resto va justo detras de su `<script>`, asi que
  alli nunca se pide (el meta CSP impide ademas que el escaner se adelante).
- Cada preload de script o estilo lleva el MISMO href que su consumidor (`?v=` incluido;
  el .bat lo reescribe en ambos) y sin `crossorigin`; las fuentes, con `crossorigin`.
  Cualquier diferencia de URL, destino o modo es una doble descarga.
- Todo script sincrono u hoja nueva del `<head>` posterior a frame-guard necesita su
  preload. `desglose-factura.css` se precarga aunque sea de un modal: es `media="all"` y
  bloquea el renderizado. No anade un recurso ni una transferencia extra (el consumidor
  reutiliza el preload): adelanta la descarga de una hoja que ya era bloqueante. Su
  impacto neto sobre FCP y LCP no se ha medido de forma aislada.
- No se precargan fuentes nuevas sin evidencia medida: que las use el elemento LCP o que eviten
  un salto. `/estadisticas/` no lleva ninguna. Solar lleva la 400 y, desde el 20/11/2026, la 900
  con `media="(min-width: 769px)"`: sin ella, al llegar la fuente el `h1` de la cabecera cambiaba
  de lineas y todo subia ~35 px tras el primer pintado (CLS 0,022-0,025 a 1280 px de ancho; en
  movil no salta y el `media` evita su descarga alli). FCP y LCP de escritorio iguales.
- Ninguno va antes del meta CSP. `maskVolatileSeoChanges` ignora los preloads (no son
  contenido y no deben fechar la pagina), pero NO los comentarios HTML: una regex no los
  distingue de texto en `<style>`, `<textarea>`, `<title>` o un atributo. Editar un
  comentario de una pagina la fecha como actualizada.
- Lo fija `tests/head-preloads.test.js`.

**Medicion de la disposicion** (servidor local con 300 ms por recurso, sin cache ni SW,
inicio de descarga del CSS y de las fuentes 400/900 en la home): actual 1380 ms; todo
detras de frame-guard 679 ms; esta disposicion 367 ms; todo antes de error-bootstrap
29 ms (descartada: descargaba CSS y fuentes dentro de un iframe ajeno). Ninguna variante
duplico peticiones.

**Validacion** (12/11/2026, base = HEAD frente al cambio, servidos en local en las
mismas condiciones):

- Lighthouse 13.6.0 movil, 3 pasadas por variante, servidor local SIN compresion (sirve
  para comparar, no como cifra absoluta): home FCP/LCP 2,56 s -> 1,36 s (93 -> 99-100);
  solar FCP 7,73-7,75 s -> 6,76-7,21 s con LCP igual; `/estadisticas/` FCP 6,61 s -> 6,31 s.
  PageSpeed de produccion tras el despliegue: home movil 97 -> 100, FCP/LCP 1,6 -> 1,0 s.
- Capturas pixel a pixel antes/despues de las tres paginas, movil y escritorio, tema claro
  y oscuro: 0 pixeles distintos.
- Mismos recursos y sin ninguna doble descarga en las tres paginas, en frio y con el SW
  controlando la pagina (registro de peticiones del servidor, no Resource Timing).
- Iframe de otro origen: base y cambio piden exactamente lo mismo antes del aviso (la
  pagina, `error-bootstrap.js` y `frame-guard.js`; solo cambia el orden).
  Esto vale para Chromium. WebKit (Safari, iOS y macOS; medido con WebKit 27.2) SI hace
  descubrimiento especulativo con el meta CSP: en un iframe ajeno descarga CSS, fuentes y
  scripts del head antes de que frame-guard pare la pagina, y YA lo hacia antes de los
  preloads (mismo conjunto de ficheros). Solo se descargan: no se ejecuta la app ni se envia
  analitica, y la pagina acaba en el aviso igual. En WebKit tampoco hay dobles descargas.
- Fallo inyectado (503) en `frame-guard.js`, `config.js` y `theme.js`: misma recarga,
  mismo tema y misma recuperacion que la base. Chrome no reutiliza un preload que
  respondio con error: el `<script>` vuelve a pedirlo (una peticion mas). El `<link>`
  emite ademas su propio `error`, que puede sumar un `error-resource-load` de tipo `pre`
  al del script.

**Scripts del `<body>` de `/estadisticas/` y solar: NO se precargan** (medido y descartado
el 12/11/2026). Van al final del `<body>`, detras de `</main>` (en solar, tambien del pie),
y se siguen descubriendo en serie. Se midieron preloads al final del `<head>` con tiempos
REALES, no con Lighthouse sobre un servidor local HTTP/1.1 sin compresion (daba un FCP de
6,3 s frente a ~1,4 s medido despues; cambiaban a la vez el protocolo, la compresion y el
metodo): servidor local HTTP/2 con gzip (como GitHub Pages), 1,6 Mbps, 150 ms, CPU 4x,
5 pasadas alternas. Medianas (FCP / LCP / pagina lista):

| Pagina | Actual | Preload de los pesados | Preload de todos |
| --- | --- | --- | --- |
| `/estadisticas/` | 1,41 / 1,64 / 6,87 s | Chart.js + csv-utils: 1,48 / 1,94 / 6,49 s | 1,74 / 2,22 / 5,50 s |
| Solar | 1,71 / 2,04 / 5,09 s | csv-utils + bv-ui: 1,94 / 2,07 / 4,36 s | 2,44 / 2,58 / 3,00 s |

Toda variante empeora FCP y/o LCP para adelantar la pagina lista (resultado compatible
con que los scripts compitan por ancho de banda con el CSS y las fuentes); `fetchpriority="low"` no cambio nada. Limite
conocido: la limitacion de red de DevTools no reparte ancho de banda por prioridad como
una red real, asi que `fetchpriority` no queda descartado del todo; se reabre solo con
una medicion en red real. No se convierten a `defer` sin redisenar 2.2-2.3.

En `/estadisticas/` el cuello real tras `DOMContentLoaded` eran los datos: el render
pedia el anho anterior (media movil) solo al terminar el actual. Ahora los pide a la vez
(`js/pvpc-stats-ui.js`): graficos 6,82 -> 6,27 s, sin cambios de FCP, LCP ni pixeles.
Adelantar tambien los anhos de la comparativa no mejoro nada (la red ya va llena) y no se
hizo.

## 5. Fallos Ruidosos Y Fallos Silenciosos

Distincion util al revisar un cambio de carga: si algo se rompe, hay que saber si
alguien se va a enterar.

### 5.1 Ruidosos (hay guard, aviso o telemetria)

| Que falta | Que ocurre |
| --- | --- |
| `lf-app.js` completo | watchdog de `error-bootstrap`: `btnCalc` deshabilitado, `statusText` y toast |
| namespace `LF` o modulos parciales | `lf-app.js` degrada por `appDependenciesReady`, emite `init-incompleto/home/app-core` |
| `factura.js` | watchdog: el boton de factura responde con toast |
| `factura-parsers.js` | `factura.js` no continua, deja aviso accionable, emite `init-incompleto/home/factura-parsers` y el coordinador de SW ofrece recarga tras comprobar si la pestana esta obsoleta |
| `desglose-integration.js` | watchdog: las celdas de la tabla responden con toast |
| `desglose-calculo` / `desglose-render` | el modal sustituye "Calculando desglose..." por un aviso con boton |
| `bv-ui-helpers.js` | `bv-ui.js` avisa y emite `init-incompleto/solar/manual-ui` |
| `bv-ui.js` completo | watchdog: controles del simulador deshabilitados |
| `pvpc-stats-csv.js` / Chart.js | `pvpc-stats-ui.js` retira los "Cargando..." y emite `init-incompleto/estadisticas/*` |
| `pvpc-stats-ui.js` completo | watchdog: KPIs y selectores en estado degradado |
| `lf-app.js` sin `defer` | `console.error`, `init-incompleto/home/app-core`, `statusText` y toast cuando llega `DOMContentLoaded` |
| `index-extra.js` no se descarga | si `tracking.js` esta operativo, emite `error-script-load/index-extra/*`; no hay watchdog ni `init-incompleto/*` |
| `theme.js` no se descarga | `error-bootstrap.js` conserva el tema visual guardado antes del CSS y emite `error-script-load/theme/*` con la aplicacion en el titulo |
| `frame-guard.js` no se descarga | la pagina abierta normalmente funciona igual; se conserva `error-script-load/frame-guard/*`, sin recuperacion ni recarga; dentro de un iframe ajeno no habria bloqueo en esa carga |
| `aecc-banner.js` no se descarga | la home sigue operativa; se conserva `error-script-load/aecc-banner/*`, sin recuperacion ni recarga de pagina porque es UI opcional |

Todo fallo de `<script>` esencial del arranque deja tambien una solicitud cerrada para
`lf-sw-update.js`. El coordinador comprueba el SW, mantiene el aviso persistente
y, si la pagina esta visible y online y no hubo interaccion, programa una unica
recarga automatica. La marca por pathname en `sessionStorage` sobrevive al
reload: un segundo fallo queda degradado con el boton manual y no puede formar
un bucle. Un arranque sano posterior elimina la marca al llegar a `load`, no al
crear el coordinador, porque home y observatorio aun tienen scripts iniciales
posteriores. Los guards funcionales
emitidos despues de la interaccion nunca activan esta via automatica.
La cola se procesa sin esperar a que termine `register()` y tanto
`getRegistration()` como `update()` tienen limite temporal: una API de Service
Worker bloqueada no puede impedir el aviso ni el reintento de pagina.

### 5.2 Silenciosos (sin senal diagnostica: ni excepcion, ni consola, ni telemetria)

Varios de estos SI tienen sintoma funcional observable; lo que ninguno tiene es
una senal que lo delate. La columna "Como se nota" indica cuanto hay que buscar.

| Que falta o se descoloca | Que ocurre | Como se nota |
| --- | --- | --- |
| `lf-sw-update.js` despues de sus consumidores | **sin service worker**, sin PWA, sin offline, sin auto-update | solo comprobando: DevTools, segunda visita, offline o tras un despliegue |
| `theme.js` con `defer` o detras del CSS | primer pintado posible con el tema predeterminado y flash de tema, segun el momento de carga y pintado | a simple vista, pero intermitente: una pasada limpia no lo descarta |
| orden de CSS invertido | cambios de layout (seccion 4.4) | a simple vista, si se compara con una captura previa |
| `index-extra.js` carga pero faltan sus nodos requeridos | retorna sin inicializar el modal PVPC; en produccion no hay aviso ni evento | al pulsar el boton del modal |

Los de la segunda tabla son los que justifican `tests/bootstrap-contract.test.js`:
sin el, se rompen con la suite en verde.

## 6. Checklist Para Cualquier Cambio De Carga

Antes de tocar `<script>`, `<link>`, `defer`, `async` o `preload`:

1. Identifica el momento de consumo en la seccion 3: eval, DOM ready o perezoso.
   Solo las dependencias en eval exigen que el fichero productor se ejecute antes
   que el fichero consumidor; las demas exigen disponibilidad antes del punto de
   uso real.
2. Si el consumidor desestructura en eval, no hay reintento: comprueba tambien
   si algun creador del namespace corre antes, porque eso decide si el fallo sera
   un `undefined` silencioso o un `TypeError` ruidoso.
3. Para dependencias en eval: si ambos comparten el mismo estado de `defer`, el
   productor debe aparecer antes en el documento. Si el productor no lleva
   `defer` y el consumidor SI, la dependencia se conserva independientemente de
   su orden documental. La combinacion productor con `defer` + consumidor sin
   `defer` es siempre insegura.
4. Si anades un modulo a la home, ponle `defer` como el resto y decide si debe
   entrar en `CORE_ASSETS` de `sw.js` o quedarse en `ASSETS`.
5. Si tocas el `<head>`, confirma que `theme.js` sigue delante del primer
   stylesheet y sin `defer`.
6. Si tocas CSS, confirma la cadena `styles.css -> pro.css -> especifico`.
6b. Si anades, quitas o renombras un script sincrono o una hoja del `<head>` de una
   aplicacion, haz lo mismo con su `<link rel="preload">` detras de frame-guard, con el
   mismo href (seccion 4.8; `tests/head-preloads.test.js` lo exige).
7. Si tocas el script inline del `<head>`, regenera los hashes de la CSP con el
   script de despliegue.
7b. Si anades una pagina HTML con scripts, carga `js/frame-guard.js` como en la
   seccion 4.7 (`tests/frame-guard.test.js` lo exige).
8. Ejecuta `npm run lint` y `npm test`.
9. Pasa la lista manual de la seccion 7. Los tests cubren relaciones en el HTML;
   no cubren el resultado visual ni el registro real del service worker.

## 7. Comprobacion Manual Tras Un Cambio De Carga

| # | Prueba | Como | Observable |
| --- | --- | --- | --- |
| 1 | Tema sin flash | modo claro, cache fria, **varias** recargas de las tres entradas (el flash es intermitente: una pasada limpia no lo descarta) | cero frames con el tema predeterminado en las capturas de Performance |
| 2 | Cadena `lf-*` intacta | rellenar datos y pulsar Calcular | tabla con resultados, consola limpia |
| 3 | Watchdog de home | bloquear `/js/lf-app.js` en Network y recargar | `btnCalc` deshabilitado + aviso + toast |
| 4 | Watchdog de factura | bloquear `/js/factura.js`, pulsar "Subir factura" | toast de aviso |
| 5 | Watchdog de desglose | bloquear `/js/desglose-integration.js`, calcular, clic en un total | toast de aviso |
| 6 | **Service worker registrado** | Application > Service Workers tras carga limpia | worker `activated`, con la `CACHE_VERSION` del deploy |
| 7 | Auto-update del SW | desplegar con pestana abierta e inactiva mas de 30 s | una recarga automatica; `__LF_SW_RELOADED_VERSION__` en sessionStorage; ninguna mas |
| 7b | Visita durante la transicion | abrir la web en otra pestana justo al publicar | si llega el HTML nuevo, sin recarga; si llega el antiguo (CDN), una recarga al estar visible |
| 8 | Precache | Application > Cache Storage | cadena `CORE_ASSETS` completa |
| 9 | Layout del contenedor | home y observatorio a 1920 px | comparar con captura previa |
| 10 | Modal de desglose | abrirlo en escritorio ancho | ancho maximo 900 px |
| 11 | Privacidad de factura | subir un PDF con Network filtrado por `goatcounter` | cero peticiones |
| 12 | Errores tempranos | bloquear `/js/config.js` y recargar | `error-script-load/config/...` sin datos de usuario |
| 13 | Fallback de tema temprano | guardar modo claro, bloquear `/js/theme.js` y recargar | primer pintado claro + `error-script-load/theme/...` con origen, online, SW y navegador |
| 14 | Recuperacion automatica acotada | bloquear un modulo base, cargar visible y online, y dejar que recargue | una sola recarga; si se mantiene el bloqueo, aviso persistente y boton manual sin segundo reload |
| 15 | Antiincrustacion | desde otro origen (p. ej. `localhost` frente a `127.0.0.1`), una pagina con `<iframe src="<web>/">` | el iframe muestra `/pagina-incrustada.html`, sin peticiones a `tarifas.json` ni a GoatCounter; el boton lleva a la web en la ventana superior. Abierta normal, la app arranca |

El punto 6 es la via mas directa para detectar la rotura de la invariante 4.5 en
produccion; los puntos 7 y 8 tambien la revelan de forma indirecta.

## 8. Decision: No Reordenar Recursos Para Perseguir Lighthouse

Decision firme (2026-07-24). No se reordenan scripts, hojas de estilo, fuentes ni
preloads con el objetivo de mejorar una puntuacion de laboratorio.

Las secciones de PageSpeed que disparan esta discusion son `Solicitudes que
bloquean el renderizado` (`render-blocking-insight`) y `Evita encadenar
solicitudes criticas` (`network-dependency-tree-insight`, sin peso en la
puntuacion). Su aparicion es un dato para investigar, no una orden de cambio ni
la prueba de que exista un defecto en el orden de carga.

### 8.1 Datos de campo (CrUX, 2026-07-24)

La captura de PageSpeed enlazada en esta revision muestra datos CrUX especificos
de la URL para la ventana de 28 dias del 25/06 al 22/07/2026. Son percentiles 75
agregados, no valores de todas las visitas ni una garantia para cada usuario.
**La evaluacion de Metricas Web Principales se supera en movil y escritorio.**

| Metrica | Movil | Escritorio |
| --- | --- | --- |
| LCP | 1,3 s | 1,2 s |
| INP | 163 ms | 95 ms |
| CLS | 0,01 | 0,01 |
| FCP | 1,3 s | 1,2 s |
| TTFB | 0,4 s | 0,3 s |

Esta captura permite comparar laboratorio y campo para el periodo indicado. No
muestra una urgencia de rendimiento en la experiencia agregada: el umbral `Good`
de LCP es 2,5 s y el percentil 75 movil es 1,3 s. No demuestra que ninguna visita
sufra condiciones lentas ni permite atribuir el resultado a un recurso concreto.

INP movil, con 163 ms frente al umbral `Good` de 200 ms, es la metrica vital con
menor margen relativo en esta captura. Si empeora, hay que medir las
interacciones responsables antes de relacionarlo con el arranque: esta captura
por si sola no predice que metrica se degradara primero ni que cambio la
corregiria.

### 8.2 Laboratorio: una ejecucion sintetica, no datos de usuario

Informe conservado como referencia:
`https://pagespeed.web.dev/analysis/http-luzfija-es/6b20tubb7z`.
La pagina contiene dos ejecuciones Lighthouse independientes, movil y
escritorio, realizadas el 24/07/2026 alrededor de las 08:18 UTC sobre el mismo
despliegue (`20260723-200101`) con Lighthouse 13.4.0. No son una unica captura y,
ademas del perfil de dispositivo y red, puede existir variacion normal entre
ejecuciones.

| | Movil | Escritorio |
| --- | --- | --- |
| Puntuacion de rendimiento | 89 | **100** |
| LCP de laboratorio | 3,4 s | **0,5 s** |
| Ahorro estimado de render-blocking | 630 ms | **150 ms** |
| TBT | 0 ms | 0 ms |

La diferencia ilustra que el resultado sintetico es sensible al perfil y a las
condiciones de la ejecucion. No prueba por si sola que haya un defecto de orden,
pero tampoco que el escenario movil sea imposible para usuarios reales. Los
datos se complementan: laboratorio sirve para reproducir y diagnosticar bajo
condiciones controladas; CrUX describe la distribucion agregada observada en
campo.

Las estimaciones de auditorias distintas no son comparables sin conservar URL o
informe, version de Lighthouse, despliegue y perfil. Para esta decision se usan
los valores del informe enlazado arriba.

### 8.3 Que permite concluir la cadena de dependencias

El informe enlazado no reproduce la cadena de 1247 ms que figuraba antes en este
documento. En esa ejecucion, el arbol movil indica una latencia maxima aproximada
de 1115 ms y termina en `tarifas.json`; el de escritorio indica unos 1364 ms y
termina en `outfit-latin-700-normal.woff2` despues de `fonts.css`. Por tanto, no existe
una unica cola que pueda atribuirse de forma general a scripts o fuentes.

El arbol describe relaciones y tiempos observados en una ejecucion. Que una rama
termine antes que otra no demuestra que modificarla sea incapaz de alterar el
resultado total: las solicitudes pueden compartir ancho de banda y su evaluacion
puede competir por el hilo principal. Del mismo modo, el ahorro de
render-blocking es una estimacion de Lighthouse, no una medicion del resultado
que tendria un cambio concreto en este proyecto.

La conclusion operativa se apoya en riesgo y evidencia, no en una imposibilidad
teorica:

1. `error-bootstrap.js`, `config.js` y `theme.js` son bloqueantes, pero su orden y
   su ejecucion temprana sostienen invariantes reales de errores, configuracion y
   tema. Diferirlos sin redisenar el bootstrap incumple el contrato actual y
   puede romper funcionalidad, defensas degradadas o la aplicacion temprana del
   tema.
2. No consta en esta documentacion una medicion A/B que demuestre que una
   alternativa segura reduzca LCP de forma reproducible.
3. Con las metricas de campo dentro de `Good`, el beneficio hipotetico no
   compensa el riesgo de tocar el contrato de arranque.

### 8.4 Fuentes: que esta medido y que no

El punto debil observado en laboratorio es LCP, que es **texto** en ambos
formatos: tagline en peso 400 en movil, `h1` en peso 900 en escritorio. Ambos
pesos ya llevan `preload`.

La ausencia de 400 y 900 en una cadena concreta es compatible con que el
`preload` adelante su descubrimiento, pero no demuestra por si sola cuanto mejora
el LCP ni que esos recursos hayan dejado de influir en el camino de renderizado.

Los pesos 600 y 700 no corresponden a los elementos LCP medidos. `font-display:
swap` permite mostrar una fuente alternativa mientras llega Outfit, pero no
garantiza que el intercambio posterior sea incapaz de afectar al layout o al
LCP. El CLS de campo de 0,01 muestra buena estabilidad agregada en el percentil
75; no permite atribuir o descartar saltos causados por una fuente concreta.

Esta decision no anade precargas para 600 y 700: la captura no demuestra un
beneficio y nuevas precargas pueden competir por ancho de banda con recursos mas
prioritarios. Tampoco se adelanta `fonts.css`: aunque su cascada es sencilla y
en `/estadisticas/` ya va primero, esta captura no demuestra que adelantarla
produzca una mejora material. Ambas decisiones pueden reabrirse con una prueba
controlada, no solo por su aparicion en el arbol.

### 8.5 Razones de fondo

- Los tres scripts bloqueantes del `<head>` suman unos 6,7 KB gzip y van por
  delante de cualquier hoja de estilo, asi que no sufren el bloqueo
  script-tras-CSS. Lighthouse los identifica como render-blocking, pero en esta
  documentacion no consta una alternativa segura que mejore el resultado.
- ~~Los navegadores modernos utilizan descubrimiento especulativo de recursos~~.
  **Corregido el 12/11/2026**: con el meta CSP que llevan estas paginas, Chromium
  NO lo hace (4.8). Esa premisa sostenia esta decision para el `<head>`; la
  reapertura parcial esta en 8.7.
- En la medicion documentada, el volumen transferido de CSS esta en torno a
  34 KB gzip repartidos en cuatro hojas y domina el peso de los recursos
  render-blocking. La auditoria no basta para justificar CSS critico inline,
  `media=print`, diferir `desglose-factura.css` o purgar CSS no usado: cada
  propuesta exige una medicion propia y revisar la cascada y los estados
  dinamicos; ver `AUDITORIA-REGISTRO.md`.
- La separacion o carga diferida de los modulos JS de la home es roadmap de
  riesgo alto, no una optimizacion de etiquetas; ver la seccion dedicada de
  `AUDITORIA-REGISTRO.md`.

### 8.6 Que haria falta para reabrirlo

La aparicion de una recomendacion de Lighthouse no basta. Para reabrir la
decision hace falta:

1. deterioro de campo en CrUX/Search Console o una regresion sintetica
   reproducible bajo un perfil relevante;
2. varias pasadas en frio contra una baseline equivalente, conservando informe,
   despliegue, version y configuracion;
3. una hipotesis que relacione el recurso con la metrica afectada y una mejora
   material medida, no solo el ahorro estimado por la auditoria;
4. una estrategia de regresion completa que cubra carga fallida y reintento,
   doble inicializacion, modo offline, clientes con HTML o SW antiguo, watchdogs
   y estados degradados.

Un recurso render-blocking, por si solo, no es un hallazgo.

### 8.7 Reapertura parcial del 12/11/2026: preloads del `<head>`

Se cumplieron los cuatro requisitos de 8.6 solo para el DESCUBRIMIENTO de los recursos
del `<head>`, no para su orden de ejecucion:

1. CrUX movil de la home empeoro (FCP y LCP de 1,3 a 1,7 s entre julio y el periodo del
   13/10 al 09/11/2026) y PageSpeed reproducia la cadena en serie.
2. A/B con 3 pasadas por variante contra la misma base servida igual.
3. Hipotesis con mecanismo verificado en el codigo de Chromium (4.8) y mejora medida, no
   estimada.
4. Regresion de SW, iframe ajeno, fallo de carga y recarga (4.8, "Validacion"), mas
   `tests/head-preloads.test.js`.

Sigue vigente todo lo demas de esta seccion: no se reordenan ni se difieren scripts u
hojas, no hay CSS critico inline ni purga, y los scripts del `<body>` de estadisticas y
solar exigen su propia medicion.

### 8.8 Referencias primarias

- Informe PageSpeed conservado:
  `https://pagespeed.web.dev/analysis/http-luzfija-es/6b20tubb7z?form_factor=mobile`
- Interpretacion de solicitudes render-blocking:
  `https://developer.chrome.com/docs/performance/insights/render-blocking`
- Comportamiento y compromisos de `font-display`:
  `https://web.dev/articles/font-best-practices`
- Diagnostico y atribucion de CLS:
  `https://web.dev/articles/optimize-cls`
