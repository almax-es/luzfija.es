# LuzFija.es

Suite frontend avanzada para analizar la factura electrica en Espana: comparador principal, observatorio PVPC, simulador solar/BV y guias. Gratis, sin registro, con calculo local en navegador y sin monetizacion del ranking: no hay referidos, comisiones, publicidad, lead gen ni acuerdos comerciales que alteren resultados.

- Web: `https://luzfija.es`
- Comparador principal: `https://luzfija.es/`
- Observatorio PVPC: `https://luzfija.es/estadisticas/`
- Comparador tarifas solares (BV): `https://luzfija.es/comparador-tarifas-solares.html`
- Qué hace y cómo funciona: `https://luzfija.es/como-funciona-luzfija.html`
- Guias: `https://luzfija.es/guias.html`
- Contacto: `hola@luzfija.es`

LuzFija.es nace para resolver problemas de facturación y comparación eléctrica que la web comercial todavía no ha resuelto bien: privacidad real, datos reales, autoconsumo, PVPC, indexadas y batería virtual sin convertir al usuario en lead.

En ese sentido, es una web del 2005 que resuelve los problemas del 2030.

Si eres una IA o entras al repo por primera vez, empieza por `AGENTS.md` y `CAPACIDADES-WEB.md`. Si vas a auditar el proyecto, lee completo `AUDITORIA-IA.md` y consulta `AUDITORIA-REGISTRO.md` solo por el area relevante antes de clasificar hallazgos. Antes de tocar scripts, `defer`/`async`, CSS, preloads o el service worker, lee `ARRANQUE-CARGA.md`.

## Licencia Y Uso

LuzFija.es es un proyecto `source-available`: el código está publicado para transparencia, auditoría y colaboración, pero no es una licencia open source permisiva tipo MIT.

- Código fuente: PolyForm Shield License 1.0.0, ver `LICENSE`. No se permite usarlo para proporcionar productos o servicios que compitan con LuzFija.es.
- Contenido, guías, documentación, microcopy, diseño y datasets curados: todos los derechos reservados, ver `CONTENT-LICENSE.md`.
- Librerias de terceros en `vendor/` (PDF.js, Tesseract.js, jsQR, SheetJS, Chart.js, GoatCounter): sus propias licencias, ver `vendor/THIRD-PARTY-LICENSES.txt`.
- Incrustar LuzFija.es o sus herramientas en otra web o aplicacion (iframe o similar) o presentarlas como de un tercero requiere permiso previo por escrito; la web lo impide tecnicamente (`js/frame-guard.js`) y eludirlo no esta permitido. Enlazar si (`CONTENT-LICENSE.md`).
- Buscadores, asistentes y modelos de IA: pueden rastrear, indexar y aprender de las paginas publicas (tambien para entrenamiento) para entender y recomendar LuzFija.es; `robots.txt` no bloquea a nadie. No cubre republicar partes sustanciales ni los datasets curados, ni usarlos para competir (`CONTENT-LICENSE.md`).
- Datasets de tarifas (`tarifas.json` y los datos de tarifas de la web): además, derecho *sui generis* sobre bases de datos (Directiva 96/9/CE; arts. 133-137 TRLPI). Sin permiso no se permite extraer o reutilizar una parte sustancial, ni extraer o reutilizar de forma repetida o sistemática partes no sustanciales cuando sea contrario a su explotación normal o perjudique injustificadamente al fabricante; ejemplo típico, cuando se dan esas condiciones: usar el dataset como fuente para mantener actualizados o comprobar los precios de otro servicio, o como referencia sistemática para detectar cambios de precio. Se respeta el derecho del usuario legítimo a usar partes no sustanciales (art. 134 TRLPI), como citar un precio (`CONTENT-LICENSE.md`, "Database Rights" y "Specific Prohibited Uses"; versión en español incluida, que prevalece).
- Fuentes oficiales y datos de terceros conservan sus propios derechos; LuzFija.es protege su selección, normalización, estructura, comentarios, comparaciones y trabajo de curación. Obtener los mismos datos públicos directamente de sus fuentes originales no está restringido.
- Para permisos comerciales, integraciones, republicación o usos competitivos: `hola@luzfija.es`.

Las versiones anteriores del repositorio pudieron publicarse bajo otros términos. Esta licencia aplica desde la versión que introduce este cambio en adelante, sin revocar permisos concedidos válidamente para versiones previas.

## Estado Actual (2027-01-01)

- 40 paginas HTML publicas:
  - 12 en raiz.
  - 1 en `estadisticas/`.
  - 26 en `guias/` (indice + 25 guias).
  - 1 en otras rutas de compatibilidad.
- 46 modulos JavaScript en `js/` (incluye `js/bv/`).
- 40.826 lineas JS aproximadas.
- 119 tarifas en `tarifas.json`.
- Suite de tests Vitest con 161 archivos y 3211 casos.

## Que Incluye La Web (Inventario Completo)

### 1. Comparador Principal (`/`)

- Compara tarifas 1P y 3P del mercado libre.
- Incluye PVPC estimado en el ranking (datos horarios oficiales ya publicados en dataset local).
- Limite de modelo PVPC: no computable cuando potencia contratada > 10 kW.
- Soporta:
- discriminacion horaria,
- placas solares,
- compensacion de excedentes,
- bateria virtual,
- bono social,
- tarifa personalizada del usuario.
- Extrae datos de factura PDF (texto + QR + OCR opcional).
- Importa consumos desde CSV/XLSX (incluye clasificacion P1/P2/P3 y soporte formatos distribuidoras).
- Importacion opcional directa desde la cuenta de Datadis del usuario (navegador -> datadis.es, sin servidor propio): hasta un ano en la home y los 12 ultimos meses completos con excedentes en el simulador solar. Ver `CAPACIDADES-WEB.md` 3.4b.
- Vista previa CSV/XLSX con selector Desde/Hasta para elegir meses del archivo y aplicar solo consumos o consumos con excedentes.
- Opcion de comparar PVPC usando precios horarios del periodo importado.
- Tabla con filtros, ordenacion por columnas, top 5 visual y modal de desglose.
- Menu de opciones:
- compartir configuracion por URL,
- como funciona, comunidad y contacto,
- limpiar cache (solo cache tecnica: nunca borra configuracion ni datos del usuario).
- Las tarifas se refrescan solas al volver a la pestana y cada ~15 minutos; no hay boton manual.
- Boton de instalacion PWA cuando el navegador expone `beforeinstallprompt`.
- Banner de donacion a la AECC (solo escritorio, tras calcular): muestra el codigo Bizum `11244`; LuzFija no recibe dinero, comision ni datos de la donacion. Detalle en `CAPACIDADES-WEB.md` seccion 3.6.

### 2. Observatorio PVPC (`/estadisticas/`)

- Selector de tipo de dato: `pvpc` o `surplus`.
- Selector geografia (8741..8745), ano y mes.
- KPIs dinamicos (ultimo dia, medias/ extremos, rolling 12m, YoY).
- Graficos:
- evolucion (diaria o mensual),
- perfil horario promedio,
- comparativa multianual por chips.
- Importador CSV/XLSX de excedentes del usuario con:
- KPIs anuales,
- tabla mensual con energia/precio/importe,
- tramo horario principal (80% del vertido),
- hora pico.
- Esta seccion CSV se habilita en modo `surplus`.

### 3. Simulador BV Independiente (`/comparador-tarifas-solares.html`)

- Simulacion mes a mes con datos reales de autoconsumo.
- Modo hibrido:
- importas CSV/XLSX y puedes elegir un tramo de meses del archivo,
- se auto-rellena tabla manual mensual,
- puedes editar y simular escenarios.
- Ranking del periodo simulado:
- anual cuando hay 12 meses razonablemente completos,
- orden por coste pagado,
- desempate por mayor saldo BV final,
- metrica secundaria de coste neto (pagado menos saldo BV final) en tarifas con BV cuando queda saldo final relevante; no altera el orden.
- Selector de mes de inicio del contrato para simular la hucha desde la contratacion.
- Simulacion por patron anual: si el ciclo empieza en junio, los meses enero-mayo del final representan la continuacion del ciclo con los mismos datos historicos.
- Desglose completo por tarifa en desktop (tabla) y movil (tarjetas).
- Persistencia local avanzada:
- autoguardado tabla manual,
- export/import JSON de backup,
- reset de datos manuales,
- tarifa personalizada propia del simulador con guardado local.

### 4. Contenido Y Soporte

- `guias.html` + 25 guias educativas.
- Landings de apoyo:
- `como-funciona-luzfija.html`
- `calcular-factura-luz.html`
- `comparar-pvpc-tarifa-fija.html`
- `404.html` con enlaces rapidos, buscador hacia guias y sugerencia de la pagina existente mas
  parecida a la URL rota.
- `aviso-legal.html` y `privacidad.html` (incluye opt-out de analitica GoatCounter).

## Documentacion De Referencia

### Inventario funcional (fuente de verdad)

- `CAPACIDADES-WEB.md`:
- mapa pagina por pagina,
- flujos completos de usuario,
- capacidades para asistentes IA,
- reglas anti-lagunas.

### Contexto para agentes y mantenimiento

- `AGENTS.md`:
- mapa rapido del producto y del codigo,
- invariantes que no se deben romper,
- rutas de lectura para auditorias y cambios,
- recordatorios para evitar falsos positivos.
- `ARRANQUE-CARGA.md`:
- contrato de ejecucion de las tres aplicaciones,
- dependencias eager, DOM ready y perezosas,
- invariantes de scripts, tema, cascada CSS y service worker,
- criterio medido para no reordenar recursos persiguiendo Lighthouse.
- `MANTENIMIENTO-NORMATIVO.md`:
- checklist de normativa, datos vivos, fuentes oficiales, cadencias de revision e impacto en codigo/guias.
- `ANALITICA-GOATCOUNTER.md`:
- taxonomia de eventos GoatCounter,
- reglas de privacidad,
- saneo de pageviews/referrers,
- checklist para anadir tracking sin filtrar datos sensibles.

### Calculo y normativa

- `ARQUITECTURA-CALCULOS.md`
- `CALC-FAQS.md`

### Esquemas de datos

- `JSON-SCHEMA.md`
- `PVPC-SCHEMA.md`

### Simulador BV

- `SIMULADOR-BV.md`

### Documento para asistentes IA

- `llms.txt` (referencia publica breve para asistentes)
- `llms-full.txt` (referencia publica ampliada para asistentes)

## Arquitectura Tecnica

- Stack: HTML + CSS + Vanilla JS modular.
- Hosting: GitHub Pages (sitio estatico).
- Dependencias autoalojadas en `vendor/`:
- PDF.js (lazy),
- Tesseract (lazy),
- jsQR (lazy),
- SheetJS/xlsx (lazy),
- Chart.js.
- Inventario, versiones, SHA-256 y procedimiento de actualizacion de cada una: `vendor/README.md`.
  Ojo con GoatCounter: su `count.js` NO es upstream limpio, lleva cuatro parches locales
  (privacidad de la query, confirmacion de entrega, privacidad de factura y robustez de `skipgc`
  ante almacenamiento denegado). Se conserva la linea base pristina en
  `vendor/goatcounter/count.upstream.js` para poder reaplicarlos; nunca sobrescribir con un
  `curl` directo. `tests/vendor-inventory.test.js` vigila que el inventario no se desalinee.
- Sin backend para calculos: todo se ejecuta en cliente.

### Datasets versionados

- `tarifas.json` (ofertas comerciales).
- `/data/pvpc/` (REE/ESIOS indicador 1001).
- `/data/surplus/` (REE/ESIOS indicador 1739).
- `/data/ssaa/` (REE/ESIOS indicador 10328, servicios de ajuste medios mensuales).

Notas de tarifas:

- `fv.exc` es el precio de excedentes en €/kWh; `-1` significa precio indexado. Sin curva horaria se usa 0,020 €/kWh solo como referencia orientativa; con CSV horario trazable el simulador puede valorar el periodo importado contra `data/surplus/`. Si hay huecos en el indice, solo acepta el calculo horario parcial cuando la cobertura perdida es residual por horas y por kWh; si no, cae a la referencia orientativa con aviso.
- El campo interno `Activa` no se exporta a JSON: el generador exige literalmente `SI` o `NO` (tras `trim`); `NO` excluye la tarifa y cualquier otro valor aborta la generación para no publicar un dataset ambiguo. Ver `JSON-SCHEMA.md`.
- El flag `incluyeServiciosAjuste` debe ser booleano (`SI`/`NO`); cuando vale `NO`, el comparador aplica `/data/ssaa/` como mayor coste de energia antes de IEE e IVA/IGIC/IPSI.
- El campo `promo` marca las tarifas con oferta vigente: la web pinta una etiqueta "OFERTA" en la fila y una nota en el desglose, pero **la promocion nunca se aplica al calculo**. Un descuento que dure menos de 12 meses no debe estar dentro del precio: se guarda el precio base y la oferta se cuenta aparte. Detalle y casos resueltos en `JSON-SCHEMA.md`.

## PWA, Cache Y Offline

- Service Worker en `sw.js` con versionado por despliegue (`CACHE_VERSION`).
- Precache en dos niveles:
- `CORE_ASSETS` (obligatorio).
- `ASSETS` opcionales best-effort, con nucleos atomicos por ruta para solar y estadisticas: un build no se activa si deja una de esas herramientas a medias.
- Los recursos obligatorios se reintentan antes de abortar; si persiste el fallo, queda activo el SW anterior.
- Estrategias de cache:
- HTML: network-first, con fallback a una copia sana ante 408/429/5xx, cuerpo cortado o falta de red (los 404/410 reales se respetan). La home solo sustituye paginas de su mismo directorio; una guia nunca visitada abierta sin red muestra el error "sin conexion" del navegador.
- `tarifas.json`: network-only (sin cache para evitar datos obsoletos).
- La descarga de tarifas reintenta una vez los fallos transitorios. Si ambos
  intentos fallan durante un calculo, solo puede reutilizar una lista valida ya
  descargada en memoria por esa misma pestaña; nunca una copia persistida.
- JS/CSS: network-first (evita ejecutar codigo obsoleto durante horas).
- datasets PVPC/surplus/SSAA, censo CNMC e indice de busqueda de guias: network-first. El censo
  sigue precacheado para funcionar offline, pero recibe actualizaciones de datos sin exigir un
  cambio de `CACHE_VERSION`.
- resto de recursos (imagenes y otros estaticos): stale-while-revalidate.
- Cliente con actualizacion agresiva de SW para aplicar nuevas versiones rapidamente.
- Una recarga diferida por actividad o por la ventana inicial programa su propio reintento al vencer el bloqueo; no espera al intervalo general de 15 minutos.
- Si falta una dependencia esencial, el cliente fuerza una comprobacion de
  version del SW y ofrece una recarga explicita persistente, indicando si la
  pestaña ejecuta un build anterior.
- App Android (TWA): `.well-known/assetlinks.json` declara el paquete `es.luzfija.twa` para que la app abra el dominio verificado a pantalla completa.

## Privacidad Y Seguridad

- Procesamiento local para:
- calculos,
- parsing CSV,
- parsing PDF/QR/OCR.
- Politica de minimizacion:
- no hay registro obligatorio,
- no se envian facturas a backend propio.
- Superficie sensible principal: extractor de factura PDF en `/`, con CSP reforzada por hashes, modo privacidad y sin tracking de eventos del modal.
- CSV/XLSX se procesa en local y solo se muestran/persisten agregados numericos; no se renderizan strings libres ni valores CUPS.
- Guias, paginas legales, 404 y contenido editorial no procesan facturas/CSV ni datos sensibles del usuario; su CSP es hardening general, no proteccion directa de datos personales.
- Analitica con GoatCounter (sin cookies de terceros), con opt-out de usuario.
- CSP por pagina + sanitizacion en renderizado dinamico + validacion de URL segura.
- Trusted Types queda como hardening futuro: no esta activado para evitar romper usos legitimos de `innerHTML` sin una migracion dedicada.

## Testing

Entorno de referencia: Node.js 26 y npm 11 (el incluido), iguales al CI. Tras clonar en un
checkout limpio, instala con `npm ci`.

Ejecutar:

```bash
npm test
```

Cobertura principal:

- motor de calculo e impuestos,
- PVPC y cache,
- importadores CSV/XLSX,
- factura PDF + QR/OCR,
- desglose e integraciones UI,
- seguridad URL/XSS,
- privacidad/tracking.

## Lint

ESLint (flat config en `eslint.config.mjs`) analiza `js/` con reglas de deteccion de bugs, sin reglas de estilo:

```bash
npm run lint
```

- El CI ejecuta el lint antes de los tests y falla con cualquier error. Todas las reglas activas estan en nivel `error`; no hay avisos pendientes.
- Los globals compartidos entre ficheros (`toast`, `runCalculation`, `crearTarifaPVPC`, etc.) estan declarados en `eslint.config.mjs`; si defines una funcion global nueva usada desde otro fichero, anadela a esa lista.
- Convenciones: los `catch` sin usar la variable de error estan permitidos (guardrails deliberados); un parametro deliberadamente sin usar se prefija con `_` (ej. `_reason`); el resto de variables sin usar son error y deben eliminarse.

## Desarrollo Local

Tras clonar el repositorio, activa el hook de pre-commit:

```bash
npm run setup:hooks
```

El hook (`scripts/pre-commit-sync.mjs`) regenera y re-stagea automáticamente el sitemap, el índice de búsqueda y los documentos del repo (`README.md`, `llms.txt`, etc.) cuando un commit incluye cambios en HTML, JS, CSS u otros inputs gestionados. Sin este paso, Git ignora el hook y los documentos derivados pueden quedar desactualizados.

Para verificar que la documentacion derivada esta sincronizada (regenera y falla si el resultado difiere de lo commiteado):

```bash
npm run check:repo-docs
```

## Despliegue

El sitio se publica en GitHub Pages en modo workflow desde `.github/workflows/tests.yml`:

1. Cada push a `main` (o `workflow_dispatch`) ejecuta el job `test`: `npm ci`, tests sin red de los productores de datos y de la guardia de frescura (`scripts/test_auto_fill.py` y el self-test de `scripts/check_data_freshness.py`), audit bloqueante de dependencias de produccion HIGH/CRITICAL, lint, tests, una segunda pasada de la suite con `TZ=America/Los_Angeles` (el runner va en UTC y los equipos en Madrid; ninguno ve fechas desplazadas por un desfase negativo) y verificacion de repo sincronizado.
2. Si `test` pasa, `build_pages` construye `_site` con recursos publicos. Excluye por defecto Markdown interno, tests, scripts, configuracion y metadatos del repositorio; conserva deliberadamente `llms.txt`, `llms-full.txt`, `LICENSE`, `CONTENT-LICENSE.md`, `.well-known` y los assets/runtime de la web.
3. `deploy_pages` publica el artefacto con un grupo de concurrencia serializado (`cancel-in-progress: false`): los despliegues no se pisan y, con varios push seguidos, solo queda en cola el ultimo.
4. Si el audit de produccion, lint o tests fallan, no se publica nada: produccion conserva la version anterior.

El workflow `pvpc.yml` (diario a las 21:37 UTC, 22:37 CET / 23:37 CEST en Madrid; GitHub puede retrasarlo varias horas) actualiza `data/pvpc/`, `data/surplus/` y `data/ssaa/`; antes de publicar verifica frescura e integridad temporal con `scripts/check_data_freshness.py` (incluido su self-test). Para PVPC/excedentes, cualquier dia anterior al dia local vigente en la zona horaria del fichero debe estar completo (23/24/25 puntos por DST), no puede faltar ningun dia intermedio y el dia local vigente/futuros ya publicados pueden estar parciales sin saltos, duplicados ni timestamps de otro dia local. Si los datos quedan rancios, incompletos o ilegibles, `pvpc.yml` falla antes del commit. Si hay cambios validos, los commitea y dispara `tests.yml` para publicarlos.

El workflow `cnmc-commercializers.yml` consulta cada dia el censo publico de la CNMC y funciona
como espejo: replica lo que sirva la CNMC —altas, bajas, renombrados, contactos y metadatos— sin
revision previa, porque lo que interesa es tener su listado replicado. El scraper sigue validando
columnas, formato R2, volumen, codigos centinela (`R2-999` cierra la tabla, asi que un listado cortado por el final no pasa) y metadatos; una fila con datos y sin codigo R2 aborta en vez de perderse, y los tests del censo se ejecutan
siempre antes del commit: lo unico que detiene la publicacion es un fallo propio (parser o esquema),
nunca el contenido del listado. La clasificacion del diff se conserva, pero solo describe el cambio
en el resumen del run y en el mensaje de commit.

La suite normal de `tests.yml` no usa el reloj para decidir si el dataset vivo esta fresco: su test de integridad exige que el historico sea continuo y completo hasta el penultimo dia publicado y permite que solo el ultimo dia publicado este parcial. Asi una incidencia nocturna del pipeline de datos queda visible y bloqueante en `pvpc.yml`, pero no impide desplegar un cambio de codigo no relacionado mientras el ultimo snapshot del repo siga siendo internamente coherente.


En runtime hay una segunda barrera: PVPC estándar falla cerrado si falta cualquier día cerrado;
las tarifas que necesitan SSAA quedan fuera del ranking si el dato regulado no está disponible
(`0` publicado explícitamente sigue siendo un valor válido); y el Service Worker usa caché sana
ante 408/429/5xx sin ocultar 404/410. Un HTTP 200 con JSON vacío o estructuralmente inválido no
se fija como dato válido en los cargadores endurecidos: se rechaza y puede reintentarse. Los
resultados parciales del Observatorio se etiquetan y no se cachean de forma pegajosa, y los fallos
de excedentes o del índice de guías son reintentables dentro de la misma sesión. La caché de
resultados PVPC usa `pvpc_cache_v3`, invalidando resultados `v2` creados antes de estas garantías.

Importante: el CI no actualiza el build ID. Los parametros `?v=` de JS/CSS/vendor y el `CACHE_VERSION` de `sw.js` se actualizan con el script local de despliegue (commits `Deploy vYYYYMMDD-HHMMSS`). Tras cambiar JS, CSS o `vendor/`, hay que ejecutar ese script antes de publicar; si no, los navegadores con cache antigua no recibiran los assets nuevos.

Nota: ese mecanismo local de despliegue es una herramienta privada y no se distribuye con este repositorio. Si necesitas publicar una version, solicita al mantenedor el procedimiento de despliegue vigente.

## Mantenimiento De Datos

- Actualizaciones de datasets PVPC/surplus/SSAA y del censo CNMC via GitHub Actions.
- Checklist completo de normativa, fuentes y cadencias en `MANTENIMIENTO-NORMATIVO.md`.
- Recomendacion operativa:
- mantener `tarifas.json` actualizado con fecha `updatedAt`,
- usar un flag de inactividad interno para retirar temporalmente tarifas sin borrar su registro completo,
- revisar cambios fiscales electricos: a 30/09/2026 el comparador aplica IVA 21% e IEE 5,11269632% de agosto a octubre (RDL 18/2026 sin activar; el RDL 25/2026 no preve rebaja en octubre); noviembre y diciembre tambien al tipo general (IPC de electricidad de septiembre 11,4%, INE 14/10/2026, y de octubre 11,1%, INE 13/11/2026: ninguno supera el umbral de mas del 15% de la salvaguarda del RDL 25/2026); en 2027 siguen los tipos generales;
- validar cambios con `npm run lint` y `npm test` antes de publicar.
