/**
 * @license PolyForm-Shield-1.0.0
 * Required Notice: Copyright (c) 2026 Luis Oscar Soler Bernal / LuzFija.es
 * This software is licensed under the PolyForm Shield License 1.0.0.
 * See the LICENSE file in the repository root for full terms.
 */
// Service Worker básico para LuzFija.es
// Estrategia: App Shell (Pre-cache) + Runtime Caching (Contenido bajo demanda)

// IMPORTANTE: Al hacer deploy, actualiza CACHE_VERSION con la fecha/hora actual para forzar actualización.
// Bump this on every deploy to force clients to pick up the latest precache.
const CACHE_VERSION = "20261223-174956";
const CACHE_NAME = `luzfija-static-${CACHE_VERSION}`;
// El build 20260620-051941 contenía un handler del simulador solar que podía
// llamar `target.closest()` sobre un target no-Element. A diferencia de las
// pestañas nuevas, esas pestañas viejas no cargan lf-sw-update.js y pueden
// permanecer abiertas durante semanas. Al activar este SW, migramos solo esas
// pestañas del simulador a los assets corregidos. La condición es deliberadamente
// exacta y se puede retirar cuando deje de haber clientes con esa caché.
const LEGACY_SOLAR_CLOSEST_CACHE = "luzfija-static-20260620-051941";


// Scope (para que funcione igual en dominio raíz y en subcarpetas de GitHub Pages)
const SCOPE = self.registration.scope;
const INDEX_PATH_URL = new URL("index.html", SCOPE);
const INDEX_PATH = INDEX_PATH_URL.pathname;
const TARIFAS_PATH = new URL("tarifas.json", SCOPE).pathname;
const GUIDES_SEARCH_INDEX_PATH = new URL("data/guides-search-index.json", SCOPE).pathname;
const CNMC_COMMERCIALIZERS_PATH = new URL("data/cnmc-commercializers.json", SCOPE).pathname;
const GOAT_SCRIPT_PATH = new URL("vendor/goatcounter/count.js", SCOPE).pathname;
// Estos dos scripts forman la via de recuperacion de una pagina parcialmente
// actualizada. Si un HTML nuevo sigue controlado unos instantes por el SW del
// build anterior y la red falla justo al pedirlos, permitir su copia cacheada
// mantiene el watchdog/recarga. Ningun modulo funcional comparte esta excepcion.
const CROSS_BUILD_RECOVERY_PATHS = new Set([
  new URL("js/error-bootstrap.js", SCOPE).pathname,
  new URL("js/lf-sw-update.js", SCOPE).pathname
]);
const ASSISTANT_REFERENCE_PATHS = new Set([
  new URL("llms.txt", SCOPE).pathname,
  new URL("llms-full.txt", SCOPE).pathname
]);

// ASSETS completos del sitio para precache best-effort.
const ASSETS = [
  "./",
  "index.html",
  "styles.css",
  "pro.css",
  "fonts.css",
  "fonts/outfit-latin-100-normal.woff2",
  "fonts/outfit-latin-200-normal.woff2",
  "fonts/outfit-latin-300-normal.woff2",
  "fonts/outfit-latin-400-normal.woff2",
  "fonts/outfit-latin-500-normal.woff2",
  "fonts/outfit-latin-600-normal.woff2",
  "fonts/outfit-latin-700-normal.woff2",
  "fonts/outfit-latin-800-normal.woff2",
  "fonts/outfit-latin-900-normal.woff2",
  // Scripts de configuración
  "js/theme.js",
  "js/config.js",
  "js/error-bootstrap.js",
  "js/frame-guard.js",
  "js/lf-config.js",
  // Módulos LuzFija (Core)
  "js/lf-utils.js",
  "js/lf-ssaa.js",
  "js/lf-csv-utils.js",
  // Aviso persistente + reporte de importaciones fallidas (home, solar y observatorio).
  // Fuera de CORE_ASSETS y de REQUIRED_ROUTE_GROUPS a proposito: si falta, los tres
  // importadores vuelven a su aviso anterior y la importacion sigue funcionando.
  "js/lf-csv-report.js",
  "js/lf-esios-updates.js", // Información de las fuentes, opcional para el funcionamiento de los cálculos.
  "js/lf-surplus-prices.js",
  "js/lf-state.js",
  "js/lf-ui.js",
  "js/lf-tooltips.js",
  "js/lf-cache.js",
  "js/lf-inputs.js",
  "js/lf-calc.js",
  "js/lf-render.js",
  "js/lf-csv-import.js",
  // Importacion opcional desde Datadis: uso perezoso, fuera de CORE_ASSETS. Sin el, no aparece el boton.
  "js/lf-datadis.js",
  "js/lf-tarifa-custom.js",
  "js/lf-sw-update.js",
  "js/lf-app.js",
  "js/pvpc.js",
  "js/factura-parsers.js",
  "js/factura.js",
  "js/pdfjs-worker-bootstrap.mjs",
  "js/index-extra.js",
  "js/index-extra-loader.js",
  "js/tracking.js",
  "js/aecc-banner.js",
  "js/shell-lite.js",
  "js/guides-search.js",
  "js/not-found.js",
  "js/desglose-calculo.js",
  "js/desglose-render.js",
  "js/desglose-factura.js",
  "js/desglose-integration.js",
  // Observatorio PVPC
  "estadisticas/index.html",
  "estadisticas/estadisticas.css",
  "estadisticas/estadisticas-mejorado.css",
  "js/pvpc-stats-engine.js",
  "js/pvpc-stats-csv.js",
  "js/pvpc-stats-ui.js",
  "vendor/chartjs/chart.umd.js",
  // Simulador Batería Virtual
  "comparador-tarifas-solares.html",
  "simulador-bateria-virtual.html",
  "simulador/index.html",
  "bv-sim.css",
  "comparador-solar-mejorado.css",
  "js/bv/bv-ui-helpers.js",
  "js/bv/bv-ui.js",
  "js/bv/bv-sim-monthly.js",
  "js/bv/bv-import.js",
  // Páginas principales
  "guias.html",
  "guias/index.html", // Índice de guías (ligero)
  "data/guides-search-index.json",
  "data/cnmc-commercializers.json",
  "calcular-factura-luz.html",
  "comparar-pvpc-tarifa-fija.html",
  "privacidad.html",
  "aviso-legal.html",
  "como-funciona-luzfija.html",
  "404.html",
  "pagina-incrustada.html", // Aviso de js/frame-guard.js para iframes de otras webs
  // Recursos base
  "manifest.webmanifest",
  "logo-512.png",
  "icon-maskable-512.png",
  "icon-192.png",
  "og.png",
  "img/aecc-logo.svg",
  "favicon.ico",
  "apple-touch-icon.png",
  "desglose-factura.css",
  "vendor/jsqr/jsQR.js"
];

// Núcleo obligatorio para que la app principal arranque incluso offline.
// Si alguno falla, cancelamos instalación para no activar un SW roto.
const CORE_ASSETS = [
  "./",
  "index.html",
  "styles.css",
  "pro.css",
  "fonts.css",
  "fonts/outfit-latin-400-normal.woff2",
  "js/error-bootstrap.js",
  "js/frame-guard.js",
  // El aviso al que frame-guard.js lleva los iframes ajenos. Obligatorio: si faltara sin red,
  // la navegacion caeria a index.html servido en esa ruta, donde el guard NO para la carga
  // (cree estar en el aviso) y la app arrancaria dentro del iframe ajeno.
  "pagina-incrustada.html",
  "js/theme.js",
  "js/config.js",
  "js/lf-config.js",
  "js/lf-utils.js",
  "js/lf-ssaa.js",
  "js/lf-csv-utils.js",
  "js/lf-surplus-prices.js",
  "js/lf-state.js",
  "js/lf-ui.js",
  "js/lf-tooltips.js",
  "js/lf-cache.js",
  "js/lf-inputs.js",
  "js/lf-calc.js",
  "js/lf-render.js",
  "js/lf-csv-import.js",
  "js/lf-tarifa-custom.js",
  "js/lf-sw-update.js",
  "js/lf-app.js",
  "js/pvpc.js",
  // La home los carga siempre y tienen dependencias de orden estrictas.
  // Deben instalarse de forma atomica con el shell: si falta uno, activar el
  // SW nuevo dejaria factura/desglose a medias y produciria errores en cascada.
  "js/factura-parsers.js",
  "js/factura.js",
  "js/desglose-calculo.js",
  "js/desglose-render.js",
  "js/desglose-factura.js",
  "js/desglose-integration.js",
  "js/tracking.js",
  "manifest.webmanifest",
  "favicon.ico",
  "icon-192.png",
  "apple-touch-icon.png"
];

const CORE_ASSET_SET = new Set(CORE_ASSETS);
const OPTIONAL_ASSETS = ASSETS.filter((p) => !CORE_ASSET_SET.has(p));
const REQUIRED_ROUTE_GROUPS = {
  solar: [
    "comparador-tarifas-solares.html",
    "bv-sim.css",
    "comparador-solar-mejorado.css",
    "js/shell-lite.js",
    "js/bv/bv-ui-helpers.js",
    "js/bv/bv-ui.js",
    "js/bv/bv-sim-monthly.js",
    "js/bv/bv-import.js"
  ],
  estadisticas: [
    "estadisticas/index.html",
    "estadisticas/estadisticas.css",
    "estadisticas/estadisticas-mejorado.css",
    "js/shell-lite.js",
    "js/pvpc-stats-engine.js",
    "js/pvpc-stats-csv.js",
    "js/pvpc-stats-ui.js",
    "vendor/chartjs/chart.umd.js"
  ]
};

const PRECACHE_REQUIRED_ATTEMPTS = 3;
const PRECACHE_OPTIONAL_ATTEMPTS = 2;

function waitFor(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function addToCacheWithRetry(cache, asset, attempts) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      // El nombre de cache identifica el build, pero los assets se guardan con
      // URL estable (sin ?v=). Forzar `reload` evita que el HTTP cache del
      // navegador (max-age=600 en producción) introduzca bytes de un deploy
      // anterior dentro de la cache recién nombrada.
      const request = new Request(new URL(asset, SCOPE), { cache: "reload" });
      await cache.add(request);
      return;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await waitFor(150 * attempt);
    }
  }
  throw lastError || new Error(`No se pudo precachear ${asset}`);
}

async function precacheRequired(cache, assets) {
  for (const asset of assets) {
    await addToCacheWithRetry(cache, asset, PRECACHE_REQUIRED_ATTEMPTS);
  }
}

async function precacheOptional(cache, assets) {
  if (!assets.length) return;
  const failed = [];
  await Promise.all(
    assets.map(async (asset) => {
      try {
        await addToCacheWithRetry(cache, asset, PRECACHE_OPTIONAL_ATTEMPTS);
      } catch (_) {
        failed.push(asset);
      }
    })
  );

  if (failed.length) {
    // No abortamos instalación por extras: se llenarán en runtime según navegación.
    console.warn("[SW] Optional precache failures:", failed.length, failed.join(", "));
  }
  return failed;
}

function assertRequiredRouteGroups(failedAssets) {
  if (!failedAssets || !failedAssets.length) return;
  const failedSet = new Set(failedAssets);
  const incompleteGroups = Object.entries(REQUIRED_ROUTE_GROUPS)
    .filter(([, assets]) => assets.some((asset) => failedSet.has(asset)))
    .map(([name]) => name);
  if (incompleteGroups.length) {
    throw new Error(`Precache incompleto para rutas: ${incompleteGroups.join(", ")}`);
  }
}

async function reloadLegacySolarClients(cacheKeys) {
  if (!cacheKeys.includes(LEGACY_SOLAR_CLOSEST_CACHE)) return;

  const solarPath = new URL("comparador-tarifas-solares.html", SCOPE).pathname;
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  await Promise.all(clients.map(async (client) => {
    try {
      if (new URL(client.url).pathname === solarPath) await client.navigate(client.url);
    } catch (_) {
      // El cliente puede cerrarse entre matchAll() y navigate().
    }
  }));
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await precacheRequired(cache, CORE_ASSETS);
      const optionalFailures = await precacheOptional(cache, OPTIONAL_ASSETS);
      // Solar y estadísticas pueden tolerar extras ausentes, pero no una cadena
      // funcional partida. Si falla su núcleo, conservar el SW anterior y volver
      // a intentar la instalación en la siguiente comprobación de actualización.
      assertRequiredRouteGroups(optionalFailures);
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Limpieza de caches antiguas: esto asegura que tras un bump,
      // la caché se purga y se fuerza a red para archivos no listados en ASSETS.
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
      await self.clients.claim();
      await reloadLegacySolarClients(keys);
    })()
  );
});

// Listener para mensajes del cliente (actualizar en demanda / consultar versión)
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
  // GET_VERSION: el cliente usa CACHE_VERSION como identidad del deploy para su
  // guard anti-bucle de recarga (una recarga por versión y pestaña).
  if (event.data && event.data.type === "GET_VERSION") {
    if (event.ports && event.ports[0]) {
      event.ports[0].postMessage({ version: CACHE_VERSION });
    }
  }
});

async function cachePutSafe(cache, req, res) {
  try {
    if (cache && res && res.ok) await cache.put(req, res.clone());
  } catch (_) {
    /* ignore */
  }
}

// fetch() resuelve con las cabeceras: un 200 cuyo cuerpo se corta a mitad no rechaza
// hasta que alguien lo lee. Leer un clon entero distingue ese caso antes de entregar la
// respuesta (ver la rama de scripts). Solo se mira un 2xx: un 404/410 se entrega tal cual
// y no debe convertirse en fallback a una copia antigua.
async function bodyArrivesWhole(res) {
  if (!res || !res.ok) return true;
  try {
    await res.clone().arrayBuffer();
    return true;
  } catch (_) {
    return false;
  }
}

async function openRuntimeCacheSafe() {
  try {
    return await caches.open(CACHE_NAME);
  } catch (_) {
    // Cache Storage es una mejora de disponibilidad, no un requisito para
    // alcanzar la red. Un fallo de la API no debe convertir network-first en
    // "cache-first-or-fail" para una pestaña que sigue online.
    return null;
  }
}

function isTransientHttpFailure(response) {
  return Boolean(response && (response.status === 408 || response.status === 429 || response.status >= 500));
}

async function matchHealthyCache(cache, req) {
  try {
    const cached = await cache.match(req, { ignoreSearch: true });
    return cached && cached.ok ? cached : null;
  } catch (_) {
    return null;
  }
}

// El precache guarda "estadisticas/index.html" y "guias/index.html", pero el
// usuario navega a "/estadisticas/" y "/guias/". Esas claves no coinciden, asi
// que sin normalizar la ruta de directorio la navegacion offline se saltaba su
// propia copia y caia al INDEX_PATH raiz, sirviendo la home en su lugar.
// Se resuelve contra la URL de la peticion (no contra "/") para no asumir que el
// worker vive en el dominio raiz: en un scope tipo "/sub/" sigue siendo correcto.
async function matchDirectoryIndex(cache, url) {
  if (!cache || !url.pathname.endsWith("/")) return undefined;
  return cache.match(new URL("index.html", url).href, { ignoreSearch: true });
}

// Copia con la que sustituir una navegacion que no ha llegado sana: la de ESA pagina, la
// del index.html de su directorio o, como ultimo recurso, la home. La home solo vale para
// paginas de su mismo directorio: sus recursos son relativos (js/..., styles.css) y
// servida bajo /guias/... los resuelve contra /guias/js/ y sale rota, con el aviso de
// recuperacion (medido en Chromium el 07/10/2026, ronda 64). En otro directorio, mejor el
// error de red del navegador, que al menos dice que falta conexion.
async function matchNavigationFallback(cache, req, url) {
  if (!cache) return undefined;
  return (await cache.match(req, { ignoreSearch: true })) ||
    (await matchDirectoryIndex(cache, url)) ||
    (new URL(".", url).pathname === new URL(".", INDEX_PATH_URL).pathname
      ? await cache.match(INDEX_PATH)
      : undefined);
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith(new URL("api/", SCOPE).pathname)) return;

  // Sonda diagnóstica: red pura, sin leer ni escribir Cache Storage. Debe ir
  // antes que todas las estrategias por destination/pathname porque fetch()
  // crea peticiones con destination="" y, sin esta rama, mediría el fallback
  // del propio SW en lugar del estado de la red.
  if (url.searchParams.get("__lfprobe") === "1") {
    event.respondWith(
      fetch(req, { cache: "no-store" }).catch(() => Response.error())
    );
    return;
  }

  // Navegación (HTML): network-first
  // Esto asegura que si entras a una guía (no precacheada), se intente bajar la última versión.
  // Si falla (offline), intentará servirla si ya la visitaste antes (estará en caché runtime).
  if (req.mode === "navigate" || req.destination === "document") {
    event.respondWith(
      (async () => {
        const cache = await openRuntimeCacheSafe();
        try {
          const fresh = await fetch(req);
          // fetch() resuelve también ante HTTP 4xx/5xx. Para errores transitorios
          // del servidor o rate limiting, preferir una copia visitada y sana.
          // Los 404/410 reales se conservan para no revivir páginas retiradas.
          if (fresh.status === 408 || fresh.status === 429 || fresh.status >= 500) {
            return (await matchNavigationFallback(cache, req, url)) || fresh;
          }
          // Cuerpo cortado a mitad: la pagina quedaba en blanco (Chromium) o el enlace no
          // navegaba (WebKit) aunque hubiera copia sana. Al catch, con el mismo fallback que
          // sin red. Con cache disponible no anade latencia: cachePutSafe ya esperaba el
          // cuerpo completo antes de responder.
          if (!(await bodyArrivesWhole(fresh))) throw new Error("cuerpo cortado");
          await cachePutSafe(cache, req, fresh);
          return fresh;
        } catch (_) {
          return (await matchNavigationFallback(cache, req, url)) || Response.error();
        }
      })()
    );
    return;
  }

  // Scripts/CSS: network-first para evitar ejecutar JS/CSS obsoleto durante horas.
  // Mantiene fallback a caché para modo offline.
  if (req.destination === "script" || req.destination === "style" || req.destination === "worker") {
    event.respondWith(
      (async () => {
        const cache = await openRuntimeCacheSafe();
        try {
          const fresh = await fetch(req, { cache: "no-cache" });
          // fetch() no rechaza en HTTP 4xx/5xx. No entregar una respuesta de
          // error si tenemos el asset sano en la cache del build activo.
          if (!fresh.ok) throw new Error(`HTTP ${fresh.status}`);
          // fetch() resuelve con las cabeceras: un 200 cuyo cuerpo se corta a mitad
          // (conexion perdida, app de iOS a segundo plano) no rechaza aqui. Leer un
          // clon entero ANTES de entregar la respuesta lleva ese caso al fallback de
          // abajo; antes cachePutSafe se tragaba el error y se devolvia la respuesta
          // rota aunque hubiera copia sana (hojas de estilo sin cargar en Safari,
          // reproducido en WebKit y Chromium el 06/10/2026). No anade latencia:
          // cachePutSafe ya esperaba a leer el clon completo antes de responder.
          await fresh.clone().arrayBuffer();
          await cachePutSafe(cache, req, fresh);
          return fresh;
        } catch (_) {
          // El sender de GoatCounter sigue siendo network-only: sin red no puede
          // enviar y no queremos ejecutar copias antiguas. tracking.js sí debe
          // recuperarse desde la caché del build activo para poder observar el
          // resto de fallos de carga; activate purga las cachés de builds previos.
          if (url.pathname === GOAT_SCRIPT_PATH) {
            return Response.error();
          }
          // Recursos versionados (?v=...): un SW de otro build no puede
          // satisfacer silenciosamente una pagina nueva con JS/worker viejo (ni
          // una pagina vieja con bytes nuevos de su cache activa). Si la version
          // solicitada no coincide con la identidad de este worker, fallar cerrado:
          // error-bootstrap / los guards funcionales podran pedir recuperacion.
          //
          // Para el MISMO build usamos ignoreSearch. El precache guarda first-party
          // con URL estable sin ?v= y los vendors lazy (p.ej. PDF.js) pueden quedar
          // cacheados en runtime con ?v=. Ambas representaciones pertenecen a esta
          // CACHE_NAME y deben seguir disponibles offline.
          if (url.search) {
            const requestedBuild = url.searchParams.get("v");
            const executableResource = req.destination === "script" || req.destination === "worker";
            if (executableResource && requestedBuild && requestedBuild !== CACHE_VERSION &&
                !CROSS_BUILD_RECOVERY_PATHS.has(url.pathname)) {
              return Response.error();
            }
            return (await matchHealthyCache(cache, req)) || Response.error();
          }
          return (await matchHealthyCache(cache, req)) || Response.error();
        }
      })()
    );
    return;
  }

  // Tarifas: SIEMPRE red (sin caché)
  if (url.pathname === TARIFAS_PATH) {
    event.respondWith(
      (async () => {
        try {
          return await fetch(req, { cache: "no-store" });
        } catch (_) {
          return Response.error();
        }
      })()
    );
    // Limpiar cualquier resto cacheado de tarifas
    event.waitUntil(
      (async () => {
        try {
          const cache = await caches.open(CACHE_NAME);
          await cache.delete(new Request(TARIFAS_PATH));
        } catch (_) {}
      })()
    );
    return;
  }

  // Índice de búsqueda de guías: network-first para no mezclar una UI nueva con un índice viejo.
  if (url.pathname === GUIDES_SEARCH_INDEX_PATH || ASSISTANT_REFERENCE_PATHS.has(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await openRuntimeCacheSafe();
        try {
          const fresh = await fetch(req, { cache: "no-store" });
          if (isTransientHttpFailure(fresh)) {
            return (await matchHealthyCache(cache, req)) || fresh;
          }
          // Cuerpo cortado: al catch, con la misma copia sana que un fallo de red.
          if (!(await bodyArrivesWhole(fresh))) throw new Error("cuerpo cortado");
          await cachePutSafe(cache, req, fresh);
          return fresh;
        } catch (_) {
          return (await matchHealthyCache(cache, req)) || Response.error();
        }
      })()
    );
    return;
  }

  // Datos regulados y censo CNMC: network-first. Un 408/429/5xx es una
  // degradación transitoria, no una prueba de que el recurso haya desaparecido:
  // si existe una copia 200 del build activo, se usa como fallback. Los 404/410
  // se respetan para no resucitar datasets retirados o rutas inexistentes.
  if (url.pathname === CNMC_COMMERCIALIZERS_PATH || url.pathname.includes('/data/pvpc/') || url.pathname.includes('/data/surplus/') || url.pathname.includes('/data/ssaa/')) {
    event.respondWith(
      (async () => {
        const cache = await openRuntimeCacheSafe();
        try {
          const fresh = await fetch(req, { cache: "no-store" });
          if (isTransientHttpFailure(fresh)) {
            return (await matchHealthyCache(cache, req)) || fresh;
          }
          // Cuerpo cortado: al catch, con la misma copia sana que un fallo de red.
          if (!(await bodyArrivesWhole(fresh))) throw new Error("cuerpo cortado");
          await cachePutSafe(cache, req, fresh);
          return fresh;
        } catch (_) {
          return (await matchHealthyCache(cache, req)) || Response.error();
        }
      })()
    );
    return;
  }

  // Resto (imágenes y otros estáticos): stale-while-revalidate
  // Se cachean "al vuelo" la primera vez que se visitan.
  event.respondWith(
    (async () => {
      const cache = await openRuntimeCacheSafe();
      const cached = cache ? await cache.match(req, { ignoreSearch: true }) : undefined;
      const fetchPromise = fetch(req).then(async (fresh) => {
        await cachePutSafe(cache, req, fresh);
        return fresh;
      });
      if (cached) {
        event.waitUntil(fetchPromise.catch(() => {}));
        return cached;
      }
      try {
        return await fetchPromise;
      } catch (_) {
        return Response.error();
      }
    })()
  );
});
