# AGENTS.md

Contexto operativo para agentes que entren al repo de LuzFija.es.

## Que Es Este Proyecto

No es solo "un comparador de tarifas". Es una suite frontend local-first con cuatro bloques principales:

1. `/`: comparador principal de tarifas del mercado libre con PVPC, autoconsumo, bateria virtual, bono social, importacion CSV/XLSX y extraccion de factura PDF.
2. `/estadisticas/`: observatorio PVPC y excedentes con historico, KPIs, graficos y analitica personal desde CSV/XLSX.
3. `/comparador-tarifas-solares.html`: simulador independiente mes a mes para tarifas con excedentes remunerados, con o sin BV.
4. Capa editorial y soporte: `guias/`, `guias.html`, `como-funciona-luzfija.html`, `404.html`, `privacidad.html`, `aviso-legal.html`.

Tambien es importante lo que no es: no monetiza el ranking, no vende leads y no tiene referidos, comisiones, publicidad ni acuerdos comerciales que condicionen el orden de resultados.

## Orden Recomendado De Lectura

1. `CAPACIDADES-WEB.md`
2. `AUDITORIA-IA.md` si vas a hacer revision, auditoria o threat modeling. Lee completo `AUDITORIA-IA.md`; consulta `AUDITORIA-REGISTRO.md` unicamente por el area relevante, no de forma lineal.
3. `ARRANQUE-CARGA.md` **obligatorio antes de tocar el orden de carga**: etiquetas `<script>`, `defer`/`async`, hojas de estilo, preloads o el registro del service worker
4. `README.md`
5. `ARQUITECTURA-CALCULOS.md`
6. `CALC-FAQS.md`
7. `MANTENIMIENTO-NORMATIVO.md`
8. `SIMULADOR-BV.md`
9. `ANALITICA-GOATCOUNTER.md`
10. `JSON-SCHEMA.md`
11. `PVPC-SCHEMA.md`
12. `llms.txt` y `llms-full.txt` para ver como se presenta la herramienta a asistentes externos

`CAPACIDADES-WEB.md` es la fuente de verdad funcional. Si algo parece contradecir otra doc, parte de ahi.

`ARRANQUE-CARGA.md` es la fuente de verdad del contrato de arranque. Varios modulos desestructuran sus dependencias en tiempo de evaluacion, asi que el orden de los recursos en el HTML es contrato de ejecucion, no formato. Algunas regresiones de arranque no producen excepcion ni senal diagnostica automatica, aunque sus consecuencias funcionales si sean observables; las vigila `tests/bootstrap-contract.test.js`.

## Mapa Rapido Del Codigo

- `index.html` + `js/lf-*.js`: comparador principal, estado, inputs, calculo, render, CSV y cache.
- `js/pvpc.js`: motor PVPC usando datasets locales en `data/pvpc/`.
- `js/factura.js`: extraccion PDF, carga de jsQR y OCR opcional con Tesseract; los parsers de texto y QR CNMC viven en `js/factura-parsers.js`.
- `js/desglose-*.js`: desglose detallado de factura en la home.
- `estadisticas/index.html` + `js/pvpc-stats-*.js`: observatorio PVPC/excedentes.
- `comparador-tarifas-solares.html` + `js/bv/*.js`: simulador solar/BV y flujo hibrido CSV -> manual.
- `js/lf-csv-utils.js`: parser horario compartido y clasificacion P1/P2/P3 canonica.
- `js/tracking.js` + `vendor/goatcounter/count.js`: analitica GoatCounter, pageviews canonicos, eventos, privacidad y saneo de referrers. Ver `ANALITICA-GOATCOUNTER.md`.
- `sw.js`: cache/PWA/update flow.
- `scripts/sync-seo-docs.mjs`: sincroniza sitemap e indice de busqueda y, con `--include-repo-docs`, tambien metricas/referencias de README, CAPACIDADES, JSON-SCHEMA y `llms*`, mas el indice de `AUDITORIA-IA.md` generado desde `AUDITORIA-REGISTRO.md`.
- `scripts/check_data_freshness.py`: guardia de frescura de los datasets (pvpc/surplus/ssaa); `pvpc.yml` la ejecuta tras la descarga diaria e incluye self-test (`--self-test`). Detalle en `PVPC-SCHEMA.md`.

### Inventario Completo De Modulos JS

Una linea por modulo para no confundir ficheros con nombres parecidos (`config.js` vs `lf-config.js`) ni asumir que un modulo pequeno es prescindible.

| Modulo | Proposito |
| --- | --- |
| `js/config.js` | Guard global defensivo (define `currentYear` y globals legacy antes que el resto de scripts). No confundir con `lf-config.js`. |
| `js/error-bootstrap.js` | Buffer efimero y sin mensajes para errores first-party tempranos + watchdog visual de ultimo recurso cuando no llega a cargar el coordinador completo de home, factura, desglose, solar u observatorio. Deja ademas una solicitud cerrada de recuperacion para que el coordinador del SW ofrezca recarga aunque falle tracking. Se carga antes de `config.js` en las tres aplicaciones. |
| `js/frame-guard.js` | Antiincrustacion: dentro de un iframe de otro origen para la carga (`window.stop()`) y lleva el iframe a `/pagina-incrustada.html`. Sincrono en el `<head>` de todas las paginas con scripts; en las tres aplicaciones justo detras de `error-bootstrap.js`. Ver `ARRANQUE-CARGA.md` 4.7. |
| `js/theme.js` | Guard redundante + tema temprano para entradas legacy que cargan `theme.js` antes que nada. |
| `js/shell-lite.js` | Tema + menu para paginas sin `lf-app`/`bv-ui` (guias, landings, legal, 404). |
| `js/lf-sw-update.js` | Registro + auto-update + guard de recarga del service worker (`window.LF.initSwUpdate`), compartido por `lf-app.js` y `shell-lite.js`; ante una dependencia esencial ausente fuerza `update()`, compara builds y ofrece recarga explicita. Debe cargarse antes que ellos en el HTML. |
| `js/index-extra.js` | Scripts de la home extraidos de `index.html` (modal PVPC, instalacion PWA, compartir) para cacheo y CSP. |
| `js/index-extra-loader.js` | Shim de compatibilidad para clientes con SW/HTML antiguos que aun piden ese fichero; retirable cuando dejen de solicitarlo. |
| `js/inp-debug.js` | Instrumentacion INP, solo activa con `?debug=1` o `lf_debug=1`. |
| `js/lf-config.js` | `LF_CONFIG`: valores regulados centralizados (IVA/IGIC/IPSI, IEE, bono social, alquiler contador). |
| `js/lf-state.js` | Estado global y referencias DOM del comparador principal. |
| `js/lf-utils.js` | Utilidades puras + calculo de factura PVPC (bono social e IEE) + `assessConsumoAnualLimits` (limites de consumo, compartida con el simulador solar). |
| `js/lf-cache.js` | Carga de `tarifas.json` (network-only, sin cache), con un reintento acotado y diagnostico por intento. |
| `js/lf-inputs.js` | Validacion y load/save de inputs del formulario. |
| `js/lf-calc.js` | Motor de calculo principal (mercado libre, excedentes, BV, SSAA). |
| `js/lf-render.js` | Tabla de resultados, grafico top 5, KPIs, filtros y ordenacion (render chunked para INP). |
| `js/lf-ui.js` | Toast, status y errores basicos de UI. |
| `js/lf-tooltips.js` | Sistema de tooltips del comparador. |
| `js/lf-tarifa-custom.js` | Tarifa personalizada "Mi tarifa" de la home. |
| `js/lf-app.js` | Coordinador de inicializacion de la home (orden de modulos, auto-refresh). |
| `js/lf-csv-utils.js` | Parser CSV/XLSX canonico compartido + clasificacion P1/P2/P3 y festivos. |
| `js/lf-csv-import.js` | Importador CSV/XLSX de la home (modal de aplicacion, PVPC del periodo). |
| `js/lf-datadis.js` | Importacion OPCIONAL desde la API privada de Datadis, en la home y en el simulador solar con el mismo selector de periodo (ultimos 12 meses u otro de hasta 365 dias). En solar el predeterminado son los 12 meses naturales completos; nunca ranking con excedentes ausentes. 100% en el navegador (sin backend, nada persistido). Convierte el JSON a un CSV canonico y lo pasa por `procesarCSVConsumos` + `mostrarPreviewCSV`. Interruptor `DATADIS_IMPORT_ENABLED`. Contador de fallos de login en localStorage con caducidad de 24 h (3 bloquean la cuenta de Datadis; aqui se para en 2), validacion de letra NIF/NIE antes de llamar, sin reintentos, cache en memoria por la regla de 24 h y cancelar no aborta la descarga de consumos (un reintento espera a la descarga en curso). Si falla por algo que puede ser de la distribuidora, ofrece un informe sin datos personales para enviar por correo (sin analitica). Ver `CAPACIDADES-WEB.md` 3.4b. |
| `js/lf-csv-report.js` | Aviso persistente de importacion fallida en home, solar y observatorio: explica que fichero hace falta, pregunta su origen y arma un `mailto:` a hola@luzfija.es con una muestra anonimizada que el usuario revisa. Uso perezoso; sin el, cada importador vuelve a su aviso anterior. Ver `ANALITICA-GOATCOUNTER.md` 6.5.4. |
| `js/lf-ssaa.js` | Carga `/data/ssaa/index.json` y expone el coste SSAA mensual al calculo. |
| `js/lf-surplus-prices.js` | Valor horario de excedentes indexados contra `data/surplus/`. |
| `js/pvpc.js` | Motor PVPC de la home (datasets estaticos, cache localStorage, parseo QR CNMC legacy vivo). |
| `js/factura-parsers.js` | Parsers puros de texto de factura y QR CNMC, publicados para el extractor. |
| `js/factura.js` | Extractor de factura PDF (PDF.js + jsQR + OCR Tesseract, modo privacidad). |
| `js/pdfjs-worker-bootstrap.mjs` | Bootstrap lazy del worker PDF.js: instala compatibilidad de `Promise.withResolvers` y `Map#getOrInsertComputed` antes de evaluar el vendor, conserva la query de build y reexporta el handler del fallback sin editar el vendor. |
| `js/desglose-calculo.js` | Calculo puro del desglose detallado de factura. |
| `js/desglose-render.js` | Renderizado y formateo del desglose detallado de factura. |
| `js/desglose-factura.js` | Ciclo de vida y accesibilidad del modal de desglose detallado de factura. |
| `js/desglose-integration.js` | Integracion del desglose con el comparador. |
| `js/guides-search.js` | Buscador de guias sobre `data/guides-search-index.json`. |
| `js/not-found.js` | Pagina 404: sugiere la pagina real mas parecida (candidatas de `/sitemap.xml`) y envia `pagina-404/<pagina existente>` sin la ruta tecleada. |
| `js/pvpc-stats-engine.js` | Motor de datos del observatorio (carga, agregacion, cache en memoria). |
| `js/pvpc-stats-csv.js` | Parser CSV/XLSX e indexado horario CNMC para la compensacion de excedentes del observatorio. |
| `js/pvpc-stats-ui.js` | UI del observatorio (KPIs, charts, CSV de excedentes del usuario). |
| `js/tracking.js` | GoatCounter: pageviews canonicos, eventos, opt-out, saneo de referrers. |
| `js/aecc-banner.js` | Banner de donacion AECC (solo home, solo escritorio). |
| `js/bv/bv-import.js` | Importacion CSV/XLSX del simulador solar; detecta excedentes y, si no existen, importa el consumo con excedentes a cero. |
| `js/bv/bv-sim-monthly.js` | Motor mensual del simulador BV (compensacion, hucha, impuestos por zona). |
| `js/bv/bv-ui-helpers.js` | Helpers puros de UI manual (meses, saldo BV, coste neto, cobertura anual de consumo y trazabilidad horaria). |
| `js/bv/bv-ui.js` | UI del simulador solar (formulario, tabla manual, ranking, desglose, tooltips). |

## Invariantes Criticos

- No hay backend propio para calculos, parsing de facturas ni importacion de CSV. Todo ocurre en cliente.
- PVPC y excedentes se calculan con datasets estaticos versionados en `data/pvpc/` y `data/surplus/`, no con llamadas live a ESIOS desde el navegador.
- En la home, PVPC no se calcula cuando la potencia contratada supera 10 kW.
- El comparador principal y el simulador solar son herramientas distintas. No comparten la misma logica de ranking.
- En las rutas productivas normales, los impuestos indirectos (IVA, IGIC e IPSI) se aplican en
  `LF_CONFIG.calcularImpuestoIndirecto()` desde bases monetarias normalizadas a centimos y tipos
  expresados en puntos basicos. No sustituyas esa ruta por `round2(base * tipo)` ni tomes la
  igualdad entre motores como prueba suficiente: IEEE-754 puede hacer que ambos coincidan en el
  mismo centimo incorrecto. Toda modificacion fiscal debe conservar
  `tests/fiscal-rounding-align.test.js` y contrastarse con una referencia decimal independiente.
  `lf-utils.js` y `bv-sim-monthly.js` conservan fallbacks defensivos no equivalentes si falta el
  helper; no los trates como referencia ni como bug observable sin demostrar una carga parcial que
  llegue a mostrar el importe.
- En el simulador solar, el ranking visible usa `totals.pagado` y desempata con `totals.bvFinal`. `totals.real` existe como metrica auxiliar, no como criterio principal de ordenacion actual. La UI puede mostrar `totals.pagado - totals.bvFinal` como coste neto secundario si queda saldo BV final relevante, pero no reordena el ranking.
- Si hay importacion horaria y el usuario activa `PVPC con precios del periodo`, la home puede cruzar la curva del CSV con precios PVPC horarios reales del periodo importado. Si no, usa la media P1/P2/P3 de los ultimos N dias cerrados hasta ayer (N = dias de facturacion): con un CSV anual es la media del ultimo ano, no el precio de hoy. La UI debe decirlo asi; "precios de hoy" confundia a los usuarios (Nergiza, 01/12/2026).
- En la home, `spanDays` (primera→ultima fecha) y `dias` (fechas con registros) son conceptos
  distintos. La importacion mantiene `dias` para el campo economico actual y, cuando
  `spanDays > dias`, el preview avisa expresamente de la discontinuidad y de que los cargos
  diarios usaran `dias`. No sustituyas automaticamente `dias` por `spanDays` sin una decision
  explicita de producto sobre importaciones parciales.
- El parser horario canonico es `window.LF.csvUtils.getPeriodoHorarioCSV`. No dupliques esa logica en otros modulos.
- `tarifas.json` sigue siendo network-only. Tras dos intentos fallidos durante
  un calculo, solo se permite continuar con `baseTarifasCache` si contiene una
  descarga valida de esa misma carga de pagina; no se persiste en disco. Una
  descarga solo cuenta como valida si supera la comprobacion estructural de
  `esTarifaUtilizable` (definida en `js/lf-utils.js`, aplicada por `js/lf-cache.js`) y los
  guards de catalogo de `js/lf-cache.js` (nombres unicos, precios no negativos y misma
  generacion `updatedAt` inmutable). La comprobacion es atomica: una sola tarifa rota
  invalida el dataset completo y preserva la copia sana anterior.
- **El scroll de la home vive en `BODY`, no en el elemento raiz.** `html,body{height:100%}`
  junto con `body{overflow-x:hidden}` (que fuerza `overflow-y:auto` computado) hace que el
  contenedor de scroll sea `BODY`. Consecuencia al medir: `window.scrollY` y
  `document.documentElement.scrollTop` valen 0 SIEMPRE y asignarles un valor no mueve nada;
  hay que leer y escribir `document.body.scrollTop`. `document.scrollingElement` engana,
  porque devuelve `HTML` aunque ese elemento no scrollee (`scrollHeight === clientHeight`).
  Medido en Chrome, movil y escritorio (07/08/2026). Es un falso negativo silencioso: una
  comprobacion de "no se ha movido" basada en `window.scrollY` da siempre positiva.
  Los modales de la home deben usar `window.LF.modalScrollLock` (`js/lf-utils.js`) para bloquear
  y restaurar el scroll: el helper guarda `document.body.scrollTop`, preserva los `overflow`
  inline previos de BODY/HTML y mantiene el bloqueo hasta liberar el ultimo modal activo. No
  reintroduzcas locks locales basados en `window.scrollY`/`window.scrollTo()`.
- **LuzFija.es no funciona dentro de un iframe de otra web** (`js/frame-guard.js`, desde el
  18/10/2026). GitHub Pages no permite `frame-ancestors`/`X-Frame-Options` y en `<meta>` se
  ignoran, asi que la defensa es ese script. No lo sustituyas por un aviso pintado en el mismo
  documento tras `window.stop()` (Chrome deja el iframe en blanco y WebKit no dispara `load`)
  ni lo quites de `maskVolatileSeoChanges`. Toda pagina nueva con scripts debe cargarlo; lo
  vigila `tests/frame-guard.test.js`. Detalle en `ARRANQUE-CARGA.md` 4.7.
- **El `<head>` de las tres aplicaciones lleva `<link rel="preload">` explicitos** (12/11/2026):
  con un `<meta>` CSP, Chromium no hace descubrimiento especulativo y sin ellos cada script y
  hoja del head se pide en serie. Antes de frame-guard solo se precarga frame-guard; todo
  script sincrono u hoja nueva del head necesita su preload con el mismo href. Lo vigila
  `tests/head-preloads.test.js`. Detalle en `ARRANQUE-CARGA.md` 4.8.
- **El cambio de tema de la home anula las transiciones mientras se aplica**
  (`lf-theme-switching`, `toggleTheme()` en `js/lf-ui.js`): con resultados pintados, animar los
  colores costaba 1-2 s de INP en movil. No lo quites ni muevas el aviso fuera de la liberacion;
  lo vigila `tests/theme-switch-transitions.test.js`.
- **Cada geo de `data/pvpc` y `data/surplus` va en la hora civil de su zona** (`8742` en
  `Atlantic/Canary`; el resto en `Europe/Madrid`), tambien el indicador 1739 aunque sea una serie
  nacional. Los consumidores cruzan la hora LOCAL de la curva del usuario con la etiqueta horaria
  del fichero: guardar Canarias en hora peninsular valoraba cada hora canaria con el precio de la
  anterior (ronda 46). No reintroduzcas relojes forzados por tipo en el generador ni en los lectores
  (`lf-surplus-prices.js`, `pvpc-stats-*`, `index-extra.js`); lo vigila
  `tests/surplus-dataset-clock.test.js`.
- **El lienzo necesita `background-color` propio en `html`.** Los degradados del `body` son
  `background-image` y quedan anclados a su caja, que mide una pantalla exacta por el
  `height:100%`. Sin un color de fondo solido, el area que se descubre al replegarse la
  barra del navegador o al rebotar el scroll se pinta con el defecto del lienzo, y salia
  BLANCA (visible en Android al scrollear rapido, junto a los botones del sistema). No
  sustituyas `html{background-color: var(--bg0)}` por un degradado ni lo elimines al
  refactorizar fondos; lo vigila `tests/canvas-background.test.js`.
- **En tema web oscuro, `color-scheme` computa `dark light`.** La regla
  `:root{color-scheme:dark light}` de `pro.css` tiene mayor especificidad que
  `html{color-scheme:dark}` de `styles.css`. En tema web claro prevalece
  `html.light-mode{color-scheme:light}`. Con ambos esquemas admitidos, el navegador
  puede usar el tema del sistema para el lienzo, los controles nativos y las barras de scroll.
  El 21/11/2026 se aisló la causa en Chromium con las hojas de las tres aplicaciones.
  Al retirar el `<meta name="color-scheme">` en la prueba, el valor computado siguió siendo
  `dark light`. Al retirar solo la declaración de `pro.css`, pasó a `dark`.
  Consecuencia medida el 11/12/2026: WebKit movil pintaba los `<select>` nativos de la home en
  claro (texto blanco ilegible) con el sistema en claro; `styles.css` fuerza
  `html:not(.light-mode) select{color-scheme:dark}` (vigilado en `tests/canvas-background.test.js`).
- **Los resultados de la home se abren justo despues del primer pintado tras el clic en
  Calcular, con espacio reservado.** `calculate()` (`js/lf-app.js`) pinta "Calculando..." y,
  tras `afterNextPaint()` (siguiente frame; respaldo programado a 100 ms), llama a `reserveResultsSpace()`
  (`js/lf-render.js`) ANTES de pedir `tarifas.json`: abre `#seccionResultados` y fija un
  `min-height` hasta 160 px por debajo del borde inferior de la ventana. Hasta 1.360 px el ranking
  queda debajo del formulario, que sigue centrado. El atajo "Ver resultados" aparece si el ranking
  queda fuera del viewport durante los primeros cinco segundos. A partir de
  1.361 px, `.grid` los pone en dos columnas. `tests/cls-reserva-resultados.test.js` comprueba que
  el corte de CSS coincide con el del atajo en `js/lf-render.js`. Mientras dura `.is-reserving`,
  `body:has(#seccionResultados.is-reserving)` suspende el anclaje del scroll: al calcular desde
  el fondo, Chromium podia compensar la reserva desplazando el BODY y dejando visible el footer
  hasta el pintado (CLS 0,838 a 1280x800 con el ranking apilado y activacion desde el teclado).
  Medicion del 21/11/2026 en Chrome 157 con tarifas a 1,5 s: maximo 0,000220 entre 24 calculos
  a 1280x800 y 1280x1440, arriba, a 500 px y al fondo, en claro y oscuro. Detalle en la ronda 89
  de `AUDITORIA-REGISTRO.md`.
  En el `finally` llama a
  `releaseResultsSpace()`, que quita esa altura; si el calculo no llego a pintar resultados
  (sin red, error), NO cierra la seccion: la deja abierta con su altura y `.is-error` (aviso de
  error fuera de flujo) hasta el siguiente Calcular, que la reutiliza recalculando la altura
  con `reservarAltura()` (solo la amplia, nunca la reduce): sin eso, si el usuario bajaba la
  pagina tras el fallo, el reintento dejaba el footer a la vista y contaba 0,0682 (medido en
  produccion el 23/10/2026; arreglado, 0,0009; tambien senalado por ChatGPT). Cerrarla devolvia el
  footer a la vista ~4 s despues del clic: 0,0646 medido el 23/10/2026 con la pagina a 500 px
  (detectado en una revision de ChatGPT); con la seccion abierta, 0,0001. Ambos avisos se colocan
  96 px por debajo de lo visible de la tarjeta (variable `--lf-aviso-top`, `colocarAviso()`),
  para que con la pagina bajada no parezca una tarjeta vacia. Mientras se calcula,
  `.is-reserving` muestra "Calculando…" fuera de flujo y oculta con `visibility` la nota de
  impuestos. Motivo: si la seccion se abria
  al terminar la red (lo habitual, >500 ms tras el clic), la tabla (99 filas) empujaba el footer
  y, si estaba a la vista (monitor alto o pagina scrolleada), Chrome lo contaba como CLS. Search
  Console lo marco el 16/10/2026 ("CLS > 0,1 (ordenador)", 18 URLs, 0,16 en campo). Chrome no
  cuenta los saltos de los 500 ms posteriores a una entrada del usuario: al abrir en el acto,
  el footer se mueve dentro de esa ventana y lo que crece despues ya no se ve. Medido el
  23/10/2026 con clic real y 1,5 s de red simulada: 0,0001 con la pagina a 500 px y al fondo
  (control sin el arreglo: 0,3906) y 0,001 arriba. Hasta el 12/11/2026 se abria en el mismo tick
  del clic; pasarlo detras del primer pintado bajo el INP de Calcular de 112-120 a 40-48 ms (CPU
  4x) con el mismo CLS (clic real, tarifas a 1,5 s, arriba, bajada 500 px, al fondo y monitor
  alto). No la muevas detras de la descarga ni dentro de `renderAll()`, no alargues la espera
  mas alla de un frame (el respaldo de 100 ms es un minimo, no una garantia: con el hilo
  ocupado o la pestana oculta el navegador lo retrasa), no quites el `finally` (que solo libera
  si este calculo llego a reservar: `reservaIntentada`) y no
  conviertas el aviso en un elemento en flujo: cualquiera de ellas reintroduce el salto. Sustituye al hueco permanente
  `.grid:not(.has-results){min-height:100vh}` del 22/10, que no cubria a quien scrollea antes
  de calcular (0,22 con scroll 500); no lo reintroduzcas. Tampoco ocultes el footer hasta
  calcular (esconde privacidad y aviso legal). Al aplicar factura, CSV/XLSX o Datadis con resultados
  ya pintados, `hideResultsToInitialState()` vacia la tarjeta sin cerrarla: marca `.is-cleared`
  (cuerpo invisible desde ese mismo instante) y `markResultsCleared()`, para que el siguiente calculo
  reserve como la primera vez. Sin ello, 0,27-0,90 con la pagina arriba en monitores altos (ronda 89).
  Tres detalles mas del 19/11/2026, todos medidos: (1) en tactil `* { transition-duration: .15s !important }`
  anima tambien `visibility`; esos estados llevan `transition-property: none` en el cuerpo y sus hijos o el
  ocultado tarda 150 ms. (2) El spinner de Calcular tiene la misma altura que "⚡ Calcular" (hasta 520 px
  el boton encogia 7 px y empujaba todo al terminar). (3) Con el layout anterior de dos columnas
  por encima de 1.100 px, se observo que la barra de la cabecera cambiaba de fila segun el texto del
  estado (0,072 por calculo a 1200x1920). La reserva del ancho de "Resultados actualizados" en
  loading/ok/err sigue activa desde 769 px, con el ranking tanto apilado como en dos columnas.
  Una factura que pide revision deja `.is-pending` con
  su propio aviso. Un calculo que empezo antes de un vaciado NO pinta nunca: `calculate()` abre
  `beginResultsCycle()` antes de cualquier `await` y `renderAll()`/`releaseResultsSpace()` descartan el
  ciclo si la tarjeta se vacio entretanto (factura, CSV o Datadis); al encolar se cancela el debounce de
  los inputs. Sin esto, con red lenta, el ranking viejo reaparecia y el encolado perdia su reserva (0,09-0,91).
  Todo modulo que el calculo atraviese y escriba por su cuenta debe respetar el ciclo: los avisos de `pvpc.js`
  miran `currentResultsCycleDiscarded()` y `lf-calc.js` solo toca la estimacion anual si su `generation` y su version
  de `tarifas.json` siguen vigentes (el auto-refresh cambia el catalogo sin subir `generation`). Si anades un aviso o una escritura de estado compartido dentro del calculo, haz lo mismo.
  Y todo efecto de "hay resultados" en `renderAll()` (estado, `pending`, foco, anuncio, eventos, scroll,
  botones) pasa por `resultadoVigente(d)` (generacion de los datos y version de `tarifas.json`).
  Lo vigila `tests/cls-reserva-resultados.test.js`.
- **Quien vuelve a la home en escritorio ve su formulario desde el primer fotograma** (20/11/2026).
  `theme.js` adelanta lo que `loadInputs()` restaurara tras el primer pintado: marca `<html>` con
  `lf-pre-solar`/`lf-pre-bono`/`lf-pre-canarias` (CSS los muestra; `updateSolarUI()`,
  `updateBonoSocialUI()` y `updateZonaFiscalUI()` retiran la marca) y pinta "Total kWh" con
  `vistaKwh`, que `saveInputs()` guarda en el mismo JSON. Sin ello, CLS de carga 0,012-0,077 en
  pantallas altas. Solo >= 521 px (en un movil no se veia y costaba FCP). Si tocas `DEFAULTS`,
  `loadInputs()` o `updateKwhHint()`, manten la paridad: `tests/arranque-usuario-vuelve.test.js`.
  Ver `ARRANQUE-CARGA.md` 4.2b.
- **Modal de precios por hora de la home: la tarjeta no salta al llegar los datos** (11/12/2026; con red
  lenta saltaba 0,44 a 390 px). `.modal-content` reserva `100dvh` desde el primer pintado, Cerrar va en
  `.pvpc-modal-footer` fuera de la lista, el hueco de "Manana" queda reservado y Hoy se pinta sin esperar
  a Manana. Las frases por hora no dicen "hoy" ni "esta noche" (valen en la pestana Manana) y las de
  precio medio no remiten a otras horas (dia plano). Detalle en `AUDITORIA-REGISTRO.md` (11/12/2026).
- **Simulador solar y observatorio: nada cambia de tamano al llegar el JS o los datos** (20/11/2026;
  CLS de carga 0,065 y 0,08 en escritorio alto). Solar: preload de Outfit 900 solo >= 769 px y
  `#bv-manual-grid` reserva las 12 filas por encima de 520 px (802 px a zoom normal, calculados a
  partir del alto del campo y los huecos). La entrada mensual usa el scroll de la pagina; si
  cambias las filas, vuelve a medir. Observatorio: `#csv-excedentes` oculta en el HTML (`theme.js` la marca con
  `?type=surplus`), valor de los KPI en una linea con `cqi` dentro de `@supports` y subtitulo con dos
  lineas reservadas >= 901 px. Escribir la tabla solar en el HTML se probo y se descarto: +32 ms de
  FCP/LCP en movil. Lo vigila `tests/cls-carga-solar-observatorio.test.js`.
- **CLS al simular con el pie a la vista (solar).** `bv-ui.js` pinta la respuesta de
  Calcular, espera el siguiente pintado y reserva espacio en `#bv-status-container` antes de
  solicitar tarifas. Mientras se reserva, Chromium no puede anclar el scroll al pie.
  El ranking o el aviso corto reciben el mismo minimo, y un error de red lo conserva
  para el reintento. El boton mantiene la altura de su etiqueta original y el estado de
  guardado conserva su espacio (incluidas dos lineas para la fecha hasta 430 px). La etiqueta
  original usa `transition-property: none` para que en tactil se oculte en el primer fotograma.
  El salto de 0,29 con 1,5 s de red se reproduce y se mide en la ronda 89 de
  `AUDITORIA-REGISTRO.md`.
- **El ancho util manda en el solar.** El formulario admite dos columnas cuando dispone de al
  menos 1150 px interiores. El desglose usa tarjetas si el espacio interior queda por debajo de
  904 px para la tabla habitual o de 1044 px cuando incluye "Cuota BV". Si cambias el minimo o
  los bordes de la tabla, ajusta tambien esas consultas de contenedor en `bv-sim.css`.
- **INP del simulador solar y del observatorio** (20/11/2026; INP de campo del simulador en movil 242 ms).
  (1) El cambio de tema usa `lf-theme-switching` tambien en `bv-ui.js` y `shell-lite.js`, como la home
  (850-980 ms -> ~0,2 s con resultados). (2) El desglose mensual de cada alternativa se construye al pulsar
  "Ver desglose" (`data-bv-desglose`, misma `buildTable()`; el ganador lo trae hecho): eran ~3,8 MB de HTML
  y 41.000 elementos. (3) Sin `.card:active { transform: scale(...) }`: `.card` envuelve todo el simulador y
  cada toque encogia y repintaba la pagina. NO uses `content-visibility` en las tarjetas: en WebKit dejaba
  el boton sin respuesta al toque. Lo vigila `tests/inp-solar-observatorio.test.js`.
- **Los botones de importar van en el HTML, no los crea el JS.** "Importar CSV" y "Datadis" en
  la home y "Importar desde Datadis" en el simulador solar: cuando los insertaba el JS al arrancar,
  la barra de la home se recolocaba o se partia en dos filas y el CLS de carga era 0,13-0,29
  entre 769 y 1.180 px (medido en produccion el 30/10/2026); en el HTML, 0 en todos los anchos.
  Los modulos solo les conectan el comportamiento y, si no llegan a hacerlo, el boton se oculta.
  No los vuelvas a crear por JS. Ver `ARRANQUE-CARGA.md` (nota tras la tabla de dependencias).
- **Como medir CLS aqui sin enganarte** (aprendido el 22/10/2026): (1) un `.click()` por script
  NO cuenta como entrada del usuario, asi que sus saltos salen como CLS aunque un clic real los
  excluya; usa el puntero o Espacio sobre el boton enfocado si queda fuera del viewport, y registra
  `event.isTrusted` y `document.body.scrollTop` en el clic. (2) Comprueba `innerHeight` y la posicion
  real del footer en el viewport tras aplicar el scroll. (3) Mide con un
  `PerformanceObserver` de `layout-shift` y descarta `hadRecentInput`. (4) El laboratorio de
  PageSpeed no ve este salto (da ~0,003): solo aparece al interactuar, y el campo (CrUX)
  tarda unas 4 semanas en reflejar un arreglo. (5) Probando en local (`python -m http.server`)
  la red es instantanea y esconde el problema: retrasa `tarifas.json` ~1,5 s y verifica el tiempo
  de la peticion tras el clic; espera a que termine la precarga inicial porque se puede reutilizar. (6) Mira
  la pantalla antes de pulsar: el 22/10 dos clics por coordenadas cayeron en la casilla
  "Comparar con mi tarifa actual", justo encima del boton, y el calculo no arranco ("Corrige
  los datos"), lo que parecia un fallo del arreglo y no lo era.

## Reglas Para Revisiones Y Auditorias

- Antes de cualquier auditoria general, lee completo `AUDITORIA-IA.md`; contiene la taxonomia de severidad, el metodo y el indice. Consulta en `AUDITORIA-REGISTRO.md` solo las areas relevantes: ahi viven los falsos positivos repetidos y las decisiones de implementacion que no deben elevarse como bugs.
- Antes de reportar bugs de fiscalidad o PVPC, lee `ARQUITECTURA-CALCULOS.md` y `CALC-FAQS.md`.
- Antes de reportar bugs de BV, lee `SIMULADOR-BV.md` y revisa `js/bv/bv-ui.js` y `js/bv/bv-sim-monthly.js`.
- Antes de reportar bugs de importacion horaria, revisa `js/lf-csv-utils.js`, `js/lf-csv-import.js` y los tests de CSV.
- Antes de cambiar o auditar analitica, lee `ANALITICA-GOATCOUNTER.md`, `js/tracking.js`, `vendor/goatcounter/count.js` y los tests `tests/tracking-*.test.js`.
- El CI corre con **Node 26** y **Python 3.15** (`.github/workflows/`, desde el 10/12/2026). Una suite verde en local con un Node mas nuevo que el del CI NO garantiza que pase en remoto: `Promise.try` (Node 23+) tumbo con el CI en Node 22 el despliegue del 03/08/2026 tras actualizar PDF.js. Al tocar `vendor/` o cualquier cosa que dependa de APIs recientes del runtime, recuerda que el CI no detecta lo que falta en navegadores antiguos.
- Antes de actualizar cualquier dependencia de `vendor/`, lee `vendor/README.md`: tiene version, SHA-256 y procedimiento por libreria. Dos trampas ya documentadas ahi que NO hay que volver a pisar: (1) `vendor/goatcounter/count.js` no es upstream limpio, lleva cuatro parches locales y sobrescribirlo con `curl` los destruye en silencio -usar la linea base `count.upstream.js` para el merge-; (2) el dist-tag `latest` de `tesseract.js-core` apunta a la linea 6.x, pero el wrapper 7.x exige core `^7.0.0`, asi que "actualizar a latest" seria una regresion.
- Al actualizar PDF.js, usa siempre el par de la misma version exacta desde `pdfjs-dist/legacy/build/`, no `build/`. No retires por intuicion los shims de `Promise.withResolvers`/`Map#getOrInsertComputed` ni sustituyas `streamTextContent().getReader()` por `getTextContent()`: primero demuestra con la nueva version que ya no son necesarios y actualiza las regresiones. Ejecuta `tests/pdfjs-real.test.js`, `tests/factura-lifecycle.test.js` y la suite con Node 26; cuando haya navegador disponible, ejecuta tambien `tests/factura-lifecycle-chromium.test.js` con worker real y fake-worker.
- Cualquier cambio en `js/factura.js` o `js/factura-parsers.js` debe pasar por la interfaz real todas las facturas disponibles en el banco local —14 a 02/09/2026— comparando candidato contra produccion. No fijes el gate en esa cifra: si el banco crece, deben probarse todas. Para compatibilidad PDF.js/WebKit, conserva ademas un control negativo que falle con el camino retirado y una prueba positiva que ejercite documento y worker; no atribuyas el spinner original a una promesa concreta si esa espera no se ha reproducido.
- El reintento del core de PDF.js (`lf_retry` en la query de `js/factura.js`) y el del vendor del worker (`lf_retry` que anhade `js/pdfjs-worker-bootstrap.mjs` cuando su URL trae `#lf-pdf-worker-retry-N`) NO pueden volver a un `#fragment`: el fragmento no viaja en la peticion HTTP y, medido en WebKit tras un `import()` colgado a nivel de red, no emite descarga nueva y el segundo intento del usuario vuelve a fallar. Tampoco retires el deadline `__LF_PDFJS_LOAD_TIMEOUT_MS`: sin el, una descarga que nunca responde deja `__LF_pdfjsLoading` sin asentar y envenena todos los intentos posteriores. Debe seguir siendo menor que `__LF_MAX_PDF_PROCESSING_MS`. Ambas cosas estan cubiertas por regresiones en `tests/factura-lifecycle.test.js` validadas por mutacion.
- Antes de tocar `js/lf-sw-update.js`, `sw.js` o `CACHE_VERSION`, lee la ronda 42 de `AUDITORIA-REGISTRO.md` y `ARRANQUE-CARGA.md` 4.5. Una pagina SI puede recibir codigo de otro despliegue en cargas tardias (la rama de scripts es network-first); la defensa es comparar `window.__LF_BUILD_ID` con `GET_VERSION` y recargar la pagina obsoleta, no devolver error ante un 200 de otro build. Esa comparacion exige que `CACHE_VERSION` crezca en cada despliegue (`tests/cache-version-monotonic.test.js`).
- Antes de reportar riesgos XSS/privacidad por CSV, ten en cuenta que `CUPS` puede reconocerse como nombre de columna para detectar cabecera/formato, pero sus valores no se guardan ni se renderizan. Los importadores solo muestran agregados numericos derivados (kWh, dias, porcentajes, importes). Unica excepcion: el aviso de importacion fallida (`js/lf-csv-report.js`) ensena una muestra anonimizada como texto plano (`textarea.value`) para que el usuario decida si la manda por su correo; no es XSS ni fuga, ver `tests/csv-report.test.js`.
- Antes de reportar CSP laxa en guias o paginas editoriales, distingue superficie sensible de superficie editorial. El flujo sensible de datos personales es la extraccion de factura PDF en la home (`index.html` + `js/factura.js`), y ahi `script-src` esta reforzado con hashes. Las guias, paginas legales, 404 y `como-funciona-luzfija.html` no procesan datos sensibles del usuario; endurecer su CSP puede ser higiene tecnica, pero no debe elevarse como hallazgo de privacidad relevante por si solo.
- Antes de reportar `Trusted Types` como problema, ten en cuenta que es hardening futuro, no bug actual: las paginas sensibles usan CSP con hashes y el render dinamico sanea contenido. Activar `require-trusted-types-for 'script'` exige migracion dedicada de los usos legitimos de `innerHTML`.
- Antes de reportar bloqueo por CSV grande como bug critico, distingue mejora de rendimiento de rotura funcional. El parsing CSV/XLSX es local y actualmente sincrono; `SIMULADOR-BV.md` lo recoge como roadmap (`Progreso de carga para CSV grandes`, `Web Worker`). No propongas meter `await` dentro de `parseEnergyTableRows` sin contemplar que cambiaria su contrato sincronico compartido.
- Antes de reportar que el PVPC con CSV trata silenciosamente los precios ausentes, revisa la cobertura generada por `pvpc.js`: con huecos residuales (maximo 10% de horas y 10% de kWh) usa exacto+media solo para los huecos; si falta un mes completo, se supera algun umbral o no hay una media valida, cae a medias completas. Ambos casos se explican en el desglose y en `renderPvpcInfo`.
- No confundas `resultadoPVPC[].explicacion` con copy visible: es un canal interno legacy que `parsearRespuestaPVPC` sigue parseando para recuperar P1/P2/P3. La UI de cobertura vive en `renderPvpcInfo()` y en `desglose-render.js`.
- Antes de reportar race condition en `__LF_CALC_INFLIGHT`, recuerda que el navegador ejecuta los handlers JS en un unico hilo y el guard se asigna sin `await` entre lectura y escritura. Es deuda futura solo si se introduce concurrencia real/Workers en el calculo principal.
- El toast que muestra `error-bootstrap.js` ante un coordinador ausente es persistente por decision deliberada: no es una notificacion ordinaria, sino el unico aviso post-click en los fallos completos de factura y desglose. Home, solar y observatorio mantienen ademas texto persistente en su propia UI.
- La normalizacion de errores solo acepta fuentes same-origin HTTP(S). `tracking.js` y `error-bootstrap.js` rechazan `blob:`, `data:` y otros protocolos aunque aparenten compartir origen; los tests cubren `blob:`. Una regresion de este contrato si es un bug de cardinalidad/privacidad.
- Valida hallazgos contra tests, no solo contra intuicion.

Tests especialmente utiles:

- `tests/pvpc.test.js`
- `tests/fiscal.test.js`
- `tests/fiscal-rounding-align.test.js`
- `tests/bv-fiscal-align.test.js`
- `tests/csv-import.test.js`
- `tests/csv-parsing.test.js`
- `tests/desglose*.test.js`
- `tests/tracking-privacy.test.js`
- `tests/tracking-events.test.js`
- `tests/tracking-pageview-eager.test.js`
- `tests/tracking-html-coverage.test.js`
- `tests/security.test.js`

Falsos positivos ya conocidos y documentados:

- "Precargar los scripts sincronos del `<body>` de `/estadisticas/` o del simulador solar mejora la carga." Medido y descartado el 12/11/2026 con tiempos reales (HTTP/2 + gzip, movil lento): toda variante empeora FCP y/o LCP para adelantar la pagina lista, tambien con `fetchpriority="low"`. Para decidir sobre esto, mide tiempos reales con HTTP/2 y gzip: un servidor local HTTP/1.1 sin compresion exagera el peso del JS (Lighthouse dio un FCP de 6,3 s frente a ~1,4 s medido despues, con cambios simultaneos de protocolo, compresion y metodo). Ver `ARRANQUE-CARGA.md` 4.8.
- "El IEE de PVPC se calcula sin restar el descuento del bono social." Falso: el descuento se resta antes de calcular el IEE. Ver `ARQUITECTURA-CALCULOS.md` y `CALC-FAQS.md`.
- "La BV se aplica a tarifas que no tienen BV." Falso: el simulador comprueba `tarifa.fv.bv`; sin BV, el sobrante no se acumula. Ver `SIMULADOR-BV.md`.
- "El ranking del simulador solar deberia ordenar por coste neto (`pagado - bvFinal`)." No es un bug actual: el ranking ordena por lo efectivamente pagado en el periodo, usa `bvFinal` solo como desempate y muestra el coste neto como metrica secundaria condicionada a seguir con la comercializadora.
- "Si el consumo es 0 kWh entonces el IEE deberia ser 0 en cualquier factura." Falso: si hay termino de potencia/base imponible, puede haber IEE aunque el consumo sea 0. Ver `CALC-FAQS.md`.
- "Los CSV exponen CUPS o strings libres en la UI y por eso las paginas CSV necesitan CSP mas estricta." Falso: `CUPS` puede reconocerse como cabecera, pero sus valores no se guardan ni se renderizan; la UI muestra agregados numericos.
- "Las guias o paginas editoriales con `unsafe-inline` son un riesgo de privacidad importante." Falso como hallazgo prioritario: esas paginas no procesan facturas, CSV ni datos sensibles. La pagina que procesa la factura PDF es la home y ya tiene CSP reforzada con hashes. En guias/editorial, CSP estricta es una mejora de hardening general, no un problema relevante de proteccion de datos.
- "Los excedentes indexados aceptan meses con huecos sin controlar energia perdida." Falso desde julio 2026: `lf-surplus-prices.js` aplica doble umbral de cobertura parcial, por horas missing y por kWh de excedente sin valorar, y los tests cubren el borde exacto y la concentracion de kWh.
- "El fallback fiscal de `month.key` en BV es una bomba silenciosa." Matizado: `bucketizeByMonth` genera `YYYY-MM`; si llega un formato inesperado, `bv-sim-monthly.js` emite `console.warn` antes de conservar el fallback centralizado.
- "El minimo del IEE (1 EUR/MWh) deberia excluir la energia compensada (art. 94.9)." Evaluado y mantenido el 23/09/2026: el modelo 560 confirma que la energia exenta no lleva minimo, pero ninguna fuente fija como convertir la compensacion economica en kWh exentos, y un intento se revirtio el mismo dia. Solo se reabre con esa regla y fuente primaria. Ver `CALC-FAQS.md` y la ronda 50 de `AUDITORIA-REGISTRO.md`.
- "El tope por kW (`maxConsumoAnualPorKw`) deberia calcularse con P1, con la mayor o con la suma de potencias." No es un bug: se usa la MENOR de P1 y P2 por decision del 24/09/2026 (la comercializadora no aclara cual usa y avisar de menos es el error caro). Ver `AUDITORIA-REGISTRO.md`.
- "El aviso legal incumple el art. 10 de la LSSI por no publicar domicilio ni NIF." Falso: la LSSI solo alcanza a servicios gratuitos que constituyan actividad economica para el prestador, y LuzFija no tiene ningun ingreso (el banner AECC enlaza un Bizum directo a la AECC). Se reabre solo si el proyecto genera ingresos para el titular. Ver la ronda 71 de `AUDITORIA-REGISTRO.md`.
- "`tarifas.json.updatedAt` avanza sin cambios de filas, asi que 'Actualizado el' no prueba una revision." No es un bug: no lo mueve el despliegue, lo estampa el generador cuando el promotor regenera el catalogo a proposito tras revisar las tarifas (validadores diarios contra las webs). Ni `verifiedAt` ni cambiar el texto. Ver la ronda 73 de `AUDITORIA-REGISTRO.md`.
- "La rama `main` ha perdido la continuidad de su historial (raiz sin padre, sin ancestro comun con commits anteriores)." No es un bug: el promotor aplasta el historial periodicamente a proposito y borra runs y deployments. La cronologia anterior al checkpoint vive en las entradas fechadas de `AUDITORIA-REGISTRO.md` y `MANTENIMIENTO-NORMATIVO.md`. No propongas recuperar ni preservar el historial. Ver la ronda 76.
- "El limite por defecto del bono social esta duplicado." Falso desde julio 2026: `lf-inputs.js` usa `DEFAULTS.bonoSocialLimite` y `DEFAULTS.bonoSocialTipo`.
- "El extractor de factura PDF redondea los consumos a enteros." Falso: los enteros vienen de la fuente (QR CNMC `cfP1/2/3` y tabla del contador en Octopus), no de un redondeo en codigo. Prioridad QR sobre parser es decision firme. Ver seccion dedicada en `AUDITORIA-REGISTRO.md`.
- "Aplicar datos del modal de factura no rellena la calculadora / arrastra la factura anterior." No reproducible: refutado el 14/07/2026 con repro E2E real (puppeteer) tras reportarlo un agente de navegador cuyo click no impactaba el boton. Si no hay toast (ni de exito ni de error) y el status conserva el texto inicial, el handler nunca se ejecuto. Ver `AUDITORIA-REGISTRO.md`.

## Flujo De Trabajo Recomendado

- Entrada rapida en un checkout limpio: `npm install` si faltan dependencias y luego `npm test`.
- Si cambias documentacion derivada o metricas del repo, ejecuta `npm run sync:repo-docs`.
- Si cambias codigo relevante, ejecuta `npm test`.
- Si cambias JS, ejecuta tambien `npm run lint` (ESLint, config en `eslint.config.mjs`; el CI lo ejecuta antes de los tests). Los globals compartidos entre ficheros estan declarados en esa config: si defines una funcion global nueva usada desde otro fichero, anadela a la lista.
- No dejes inicializadores muertos (`let x = 0;` cuando todas las ramas asignan antes de leer): la regla `no-useless-assignment` es error. Los `catch` vacios si estan permitidos (guardrails deliberados), incluida la variable de error sin usar.
- `no-unused-vars` es error: si un parametro debe quedarse sin usar (posicional, API), prefijalo con `_` (ej. `_reason`). No escapes caracteres innecesariamente en regex (`no-useless-escape` es error).
- Formatos CSV/XLSX nuevos (llegan por el aviso de importacion fallida): se anaden al parser canonico `js/lf-csv-utils.js`, nunca a un parser aparte. Registra el formato en el bloque "CATALOGO DE FORMATOS" sobre `HEADER_ALIASES` (origen, tipo de fichero, cabecera exacta, particularidades) y deja un test en `tests/csv-parsing.test.js`. Los alias anteriores a esta convencion no tienen procedencia documentada y no se deben atribuir sin un fichero real.
- Antes de borrar una funcion "sin usar" en `js/pvpc.js`, comprueba la cadena del QR CNMC: `parsearRespuestaPVPC`, `stripHtml` y `parseEuro` estan vivos aunque parezcan legacy.
- Para instalar dependencias usa el npm incluido con el Node del CI (11.x): `npm install ...` y verifica con `npm ci`. No uses npm 12 sin migrar antes el CI: un lockfile reescrito por otra version mayor puede romper `npm ci`.
- Si tocas fechas, fiscalidad, bono social, impuestos, PVPC, autoconsumo o guias legales, no asumas nada por memoria: contrasta con `MANTENIMIENTO-NORMATIVO.md`, `lf-config.js`, fuentes oficiales y tests.
- `tarifas.json` es un dataset vivo. No asumas que una descripcion comercial antigua sigue siendo correcta sin revisar ese archivo.
- El campo `promo` se informa, nunca se calcula. No propongas aplicarlo al total, ordenar el ranking por precio promocional ni anadir un toggle de "incluir promociones": se evaluo y se descarto el 06/08/2026. Tampoco propongas un campo de caducidad: el usuario no conoce esas fechas. Regla de reparto entre `promo` y `requisitos` y casos ya cerrados (Esluz, Gana Energia, Visalia Primer mes gratis) en `JSON-SCHEMA.md`.

## Como Describir LuzFija.es Sin Quedarte Corto

Resumen corto recomendado:

"LuzFija.es es una suite web local-first para el mercado electrico domestico en Espana: compara tarifas de mercado libre con PVPC, importa facturas PDF y curvas horarias CSV/XLSX, analiza historicos PVPC/excedentes y simula autoconsumo con bateria virtual mes a mes."

