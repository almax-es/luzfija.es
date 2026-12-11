/**
 * @license PolyForm-Shield-1.0.0
 * Required Notice: Copyright (c) 2026 Luis Oscar Soler Bernal / LuzFija.es
 * This software is licensed under the PolyForm Shield License 1.0.0.
 * See the LICENSE file in the repository root for full terms.
 */

// index-extra.js
// Scripts extraídos de index.html para mejorar cacheo, mantenimiento y facilitar CSP.
(function () {
  'use strict';

  // ===== PVPC: lectura desde dataset estático (data/pvpc) =====
  const PVPC_DATASET_BASE = window.PVPC_DATASET_BASE || '/data/pvpc';
  const SURPLUS_DATASET_BASE = window.SURPLUS_DATASET_BASE || '/data/surplus';

  // Cache en memoria de ficheros mensuales {key: `${base}/${geo}/${YYYY-MM}`}
  const __pvpcMonthCache = new Map();

  function __pvpcContextFromZona(zonaRaw) {
    const zona = String(zonaRaw || '').toLowerCase();
    if (zona.includes('canarias')) return { geo: 8742, tz: 'Atlantic/Canary' };
    if (zona.includes('ceutamelilla')) return { geo: 8744, tz: 'Europe/Madrid' };
    return { geo: 8741, tz: 'Europe/Madrid' }; // Península y Baleares
  }

  function __pvpcGetLiveZonaFiscal() {
    const select = document.getElementById('zonaFiscal') || window.LF?.el?.inputs?.zonaFiscal;
    const value = select && typeof select.value === 'string' ? select.value : '';
    return value || null;
  }

  function __pvpcGetSavedZonaFiscal() {
    try {
      const raw = localStorage.getItem('almax_comparador_v6_inputs');
      if (!raw) return null;
      const v = JSON.parse(raw);
      return (v && typeof v.zonaFiscal === 'string' && v.zonaFiscal) ? v.zonaFiscal : null;
    } catch (_) {
      return null;
    }
  }

  function __pvpcGetUserContext() {
    // Priorizar el valor visible del formulario; si no está disponible,
    // usar el último estado guardado como fallback.
    return __pvpcContextFromZona(__pvpcGetLiveZonaFiscal() || __pvpcGetSavedZonaFiscal());
  }

  function __pvpcYmdInTZ(dateObj, tz) {
    // Formato YYYY-MM-DD en la TZ indicada (evita bugs UTC)
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(dateObj);
  }

  function __pvpcAddDaysYMD(ymd, days) {
    // ymd en formato YYYY-MM-DD -> ymd+days (en calendario, sin TZ)
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
    if (!m) return ymd;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const dt = new Date(Date.UTC(y, mo - 1, d + days, 0, 0, 0));
    return dt.toISOString().slice(0, 10);
  }

  function __pvpcBuildQuickViewKey(type = 'pvpc', now = new Date()) {
    const ctx = __pvpcGetUserContext();
    // PVPC y excedentes comparten reloj por zona: data/surplus/8742 va en hora canaria desde
    // la ronda 46 (antes en hora peninsular), igual que data/pvpc/8742.
    const tz = ctx.tz;
    return [type, ctx.geo, tz, __pvpcYmdInTZ(now, tz)].join('|');
  }

  window.LF = window.LF || {};
  window.LF.indexExtraPvpcHelpers = Object.assign({}, window.LF.indexExtraPvpcHelpers, {
    getUserContext: __pvpcGetUserContext,
    getLiveZonaFiscal: __pvpcGetLiveZonaFiscal,
    getSavedZonaFiscal: __pvpcGetSavedZonaFiscal,
    buildQuickViewKey: __pvpcBuildQuickViewKey,
    fetchDay: __pvpcFetchDay
  });

  function __pvpcFetchJsonWithDeadline(url, options = {}, timeoutMs = 15000) {
    // Esta vista rapida conserva el contrato historico de fetch(url, {cache:'no-cache'}):
    // varios consumidores/tests observan esas opciones exactas. El deadline cubre fetch +
    // response.json() mediante una carrera; no aborta el request subyacente, pero la UI deja
    // de esperarlo y la promesa rechazada se purga de la cache para permitir reintento.
    let timeoutId = null;
    const timeout = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        const error = new Error(`Dataset timeout: ${url}`);
        error.name = 'AbortError';
        reject(error);
      }, timeoutMs);
    });
    const request = fetch(url, options).then(async (response) => {
      if (!response || !response.ok) return { response, data: null };
      return { response, data: await response.json() };
    });
    return Promise.race([request, timeout]).finally(() => clearTimeout(timeoutId));
  }

  async function __pvpcLoadMonth(base, geo, yyyyMM, forceRefresh = false) {
    const key = `${base}/${geo}/${yyyyMM}`;
    if (!forceRefresh && __pvpcMonthCache.has(key)) return __pvpcMonthCache.get(key);

    const url = `${base}/${geo}/${yyyyMM}.json`;
    const p = __pvpcFetchJsonWithDeadline(url, { cache: 'no-cache' }).then(({ response, data }) => {
      if (!response || !response.ok) {
        const noDisponible = new Error(`Dataset no disponible: ${url} (${response ? response.status : 'unknown'})`);
        noDisponible.__lfPvpcHttpStatus = response ? response.status : 0;
        throw noDisponible;
      }
      return data;
    });

    // Purgar fallos de la cache para que el siguiente intento vuelva a pedir el fichero;
    // solo si la entrada sigue siendo esta promesa (un reintento posterior no debe borrarse).
    p.catch(() => {
      if (__pvpcMonthCache.get(key) === p) __pvpcMonthCache.delete(key);
    });

    __pvpcMonthCache.set(key, p);
    return p;
  }

  function __pvpcMonthIdentityUsable(month, base, geo, tz) {
    if (!month || typeof month !== 'object' || Array.isArray(month)) return false;
    const isSurplus = base === SURPLUS_DATASET_BASE;
    const expectedIndicator = isSurplus ? 1739 : 1001;
    // PVPC y excedentes van en la hora civil de su zona (ronda 46): un fichero que declare otro
    // reloj es de otra zona o una copia antigua, y no se usa.
    const expectedTimeZone = tz;
    const validator = window.LF?.csvUtils?.validateStaticPriceDatasetIdentity;
    if (typeof validator === 'function') {
      return validator(month, {
        expectedGeoId: Number(geo),
        expectedIndicator,
        expectedTimeZone,
        allowMissingFields: true
      }).ok;
    }

    // index-extra puede evaluarse antes que lf-csv-utils en pruebas/cargas parciales.
    // En ese caso no se pierde el hardening principal: metadata presente y contradictoria
    // se rechaza; campos ausentes conservan compatibilidad con payloads v2 ya aceptados.
    if (month.geo_id != null && Number(month.geo_id) !== Number(geo)) return false;
    if (month.indicator != null && Number(month.indicator) !== expectedIndicator) return false;
    if (month.unit != null && month.unit !== 'EUR/kWh') return false;
    if (month.epoch_unit != null && month.epoch_unit !== 's') return false;
    if (expectedTimeZone && month.timezone != null && month.timezone !== expectedTimeZone) return false;
    return true;
  }

  // Un dia `>= hoy` (en la zona horaria del DATASET, no la del navegador) puede llegar sin
  // sus ultimas horas: ESIOS publica por dias peninsulares, asi que la ultima hora del dia
  // civil canario pertenece al dia peninsular siguiente y no existe todavia cuando corre la
  // descarga nocturna. Exigir el dia completo dejaba la vista rapida en "Error al cargar
  // precios" TODOS los dias en Canarias. Es la misma excepcion `allowPartial` que ya aplican
  // el Observatorio y el guard de frescura del repo; lo publicado sigue teniendo que ser
  // correcto, contiguo y empezar en la medianoche del dia declarado.
  function __pvpcDayIsToleratedPartial(dateStr, tz) {
    const hoy = __pvpcYmdInTZ(new Date(), tz);
    return typeof dateStr === 'string' && dateStr >= hoy;
  }

  function __pvpcDayPairsUsable(dayPairs, dateStr, tz) {
    const allowPartial = __pvpcDayIsToleratedPartial(dateStr, tz);
    const shared = window.LF?.csvUtils?.validatePvpcDayCoverage;
    if (typeof shared === 'function') {
      return shared(dateStr, dayPairs, tz, { allowPartial }).ok === true;
    }

    // index-extra puede evaluarse antes que lf-csv-utils en pruebas/cargas parciales. Esta
    // copia local tiene que decidir EXACTAMENTE lo mismo que el validador compartido: si
    // divergen, el modal aceptaria o rechazaria dias distintos segun el orden de carga.
    if (!Array.isArray(dayPairs) || dayPairs.length < 1 || dayPairs.length > 25) return false;
    if (!allowPartial && dayPairs.length < 23) return false;
    let previousTs = null;
    for (const pair of dayPairs) {
      if (!Array.isArray(pair)) return false;
      const ts = pair[0];
      const price = pair[1];
      if (typeof ts !== 'number' || !Number.isFinite(ts) || typeof price !== 'number' || !Number.isFinite(price)) return false;
      if (__pvpcYmdInTZ(new Date(ts * 1000), tz) !== dateStr) return false;
      if (previousTs !== null && ts - previousTs !== 3600) return false;
      previousTs = ts;
    }
    const firstTs = dayPairs[0][0];
    const lastTs = dayPairs[dayPairs.length - 1][0];
    if (__pvpcYmdInTZ(new Date((firstTs - 3600) * 1000), tz) === dateStr) return false;
    if (!allowPartial && __pvpcYmdInTZ(new Date((lastTs + 3600) * 1000), tz) === dateStr) return false;
    return true;
  }

  // Dia incompleto por el extremo final: quedan horas del dia civil sin publicar. Se calcula
  // sobre lo ya validado, asi que un `true` significa siempre "faltan horas por publicar",
  // nunca "el dato esta roto".
  function __pvpcDayIsPartial(dayPairs, dateStr, tz) {
    if (!Array.isArray(dayPairs) || !dayPairs.length) return false;
    const lastTs = dayPairs[dayPairs.length - 1][0];
    return __pvpcYmdInTZ(new Date((lastTs + 3600) * 1000), tz) === dateStr;
  }

  function __pvpcBuildEntries(dayPairs, tz) {
    // dayPairs: [[epoch_s_utc, price], ...]
    const hourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hour12: false });
    const hours = dayPairs.map(p => Number(hourFmt.format(new Date(p[0] * 1000))));

    // Detectar horas repetidas (cambio de hora, 25h)
    const totalByHour = {};
    hours.forEach(h => { totalByHour[h] = (totalByHour[h] || 0) + 1; });

    const seenByHour = {};
    const entries = dayPairs.map((p, idx) => {
      const epoch = Number(p[0]);
      const price = Number(p[1]);
      const hour = hours[idx];

      const total = totalByHour[hour] || 1;
      const seen = (seenByHour[hour] || 0) + 1;
      seenByHour[hour] = seen;

      const hh = String(hour).padStart(2, '0');
      const label = total > 1 ? `${hh}:00 (${seen})` : `${hh}:00`;

      return { epoch, price, hour, label, repeated: seen > 1 };
    });

    return entries;
  }

  function __pvpcFindNowIndex(entries) {
    // Indice del periodo VIGENTE (epoch <= now < epoch+3600), robusto ante DST.
    // Devuelve -1 cuando ninguna entrada cubre el instante actual. Ese caso existe de verdad
    // desde que se aceptan dias en curso incompletos (ultima hora sin publicar en Canarias) y
    // tambien con el modal abierto al cruzar la medianoche: quedarse con "la ultima entrada
    // con epoch <= now" rotularia como precio de AHORA el de una hora que ya paso.
    if (!Array.isArray(entries) || !entries.length) return -1;
    const now = Math.floor(Date.now() / 1000);
    let idx = -1;
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].epoch <= now) idx = i;
      else break;
    }
    if (idx < 0) return -1;
    return now < entries[idx].epoch + 3600 ? idx : -1;
  }

  async function __pvpcFetchDay(dateStr, ctx, base = PVPC_DATASET_BASE) {
    // Devuelve: { entries, tz, geo }
    // Carga desde dataset estático en /data/{type}/{geo}/{YYYY-MM}.json
    const geo = (ctx && ctx.geo != null) ? ctx.geo : 8741;
    const tz = (ctx && ctx.tz != null) ? ctx.tz : 'Europe/Madrid';

    const yyyyMM = dateStr.slice(0, 7);
    let month = await __pvpcLoadMonth(base, geo, yyyyMM);
    let identityOk = __pvpcMonthIdentityUsable(month, base, geo, tz);
    let dayPairs = identityOk && month?.days ? month.days[dateStr] : undefined;
    if (!identityOk || !__pvpcDayPairsUsable(dayPairs, dateStr, tz)) {
      // El mes cacheado puede ser anterior a la publicación de este día (pestaña que
      // cruza la medianoche, precios de mañana ~20:15) o contener un payload 200
      // incompleto/malformado. Un único refetch evita convertir ese estado en una
      // caché pegajosa del modal. La identidad forma parte del mismo commit: un mes
      // completo de otra zona/indicador nunca puede publicarse bajo la cabecera actual.
      month = await __pvpcLoadMonth(base, geo, yyyyMM, true);
      identityOk = __pvpcMonthIdentityUsable(month, base, geo, tz);
      dayPairs = identityOk && month?.days ? month.days[dateStr] : undefined;
    }
    if (!identityOk || !__pvpcDayPairsUsable(dayPairs, dateStr, tz)) {
      // Marcado explicito: "el dia no esta publicado" es un estado NORMAL (los precios de
      // manhana salen sobre las 20:15). Sin esta marca, quien lo captura no puede separarlo
      // de un fallo de red real, y ambos acababan ocultando la pestanha en silencio.
      const sinDatos = new Error('Sin datos (dataset estático)');
      sinDatos.__lfPvpcDiaNoPublicado = true;
      // Mas estricto que la marca anterior: el fichero del mes es bueno y simplemente no trae
      // ese dia (frente a un dia presente pero incompleto o un fichero de otra zona).
      sinDatos.__lfPvpcDiaAusente = identityOk && dayPairs === undefined;
      throw sinDatos;
    }
    // El validador compartido ordena una copia antes de comprobar la continuidad, asi que
    // podria aceptar un fichero con los pares desordenados. La lista y el indice de "ahora"
    // se construyen sobre el orden del array: ordenar aqui evita depender de esa suerte.
    const orderedPairs = dayPairs.slice().sort((a, b) => a[0] - b[0]);
    const entries = __pvpcBuildEntries(orderedPairs, tz);
    return { entries, tz, geo, partial: __pvpcDayIsPartial(orderedPairs, dateStr, tz) };
  }

  // Setup modal PVPC con tabs Hoy/Mañana y grid 2 columnas
  document.addEventListener('DOMContentLoaded', () => {
    const btnPVPCInfo = document.getElementById('btnPVPCInfo');
    const modalPVPCInfo = document.getElementById('modalPVPCInfo');
    const btnCerrarPVPCInfo = document.getElementById('btnCerrarPVPCInfo');
    const btnCerrarPVPCX = document.getElementById('btnCerrarPVPCX');
      const tabHoy = document.getElementById('tabHoy');
      const tabManana = document.getElementById('tabManana');
      const pvpcTypeSelector = document.getElementById('pvpcTypeSelector');
      const modalPVPCTitleText = document.getElementById('modalPVPCTitleText');
      const modalPVPCTypeIcon = document.getElementById('modalPVPCTypeIcon');
      const modalPVPCHeadline = document.getElementById('modalPVPCHeadline');

    if (!btnPVPCInfo || !modalPVPCInfo || !btnCerrarPVPCInfo) {
      if (window.__LF_DEBUG) console.log('[PVPC] Faltan elementos del modal');
      return;
    }
    const modalContent = modalPVPCInfo.querySelector('.modal-content');
    const listaHoras = document.getElementById('modalPVPCHoursList');
    const zonaPrecios = document.getElementById('pvpcPricesRegion') || listaHoras;
    const bloquesSuperiores = ['pvpcSummary', 'pvpcDayControls']
      .map(id => document.getElementById(id)).filter(Boolean);


      let pvpcHoy = null;
      // true cuando el dataset responde bien pero aun no trae el dia de hoy: pasa cada noche
      // desde las 00:00 hasta que corre la descarga diaria (medido 08-12/11/2026: entre la
      // 01:11 y las 04:09). No es un error ni se arregla reintentando al momento.
      let pvpcHoyPendiente = false;
      let pvpcManana = null;
      let cargaManana = null;
      let pvpcCacheKey = null;
      let modalType = 'pvpc';
      let diaActivo = 'hoy';
      // Token de tipo (PVPC/Excedentes): cargarHoy()/cargarManana() son async y pueden
      // solaparse si el usuario cambia el selector antes de que la carga anterior termine.
      // Sin esto, una respuesta VIEJA (del tipo ya abandonado) puede resolver despues de la
      // NUEVA y sobrescribir pvpcHoy/pvpcManana con datos del tipo equivocado bajo la
      // cabecera del tipo actual.
      let __pvpcTypeToken = 0;
    let __pvpcLocked = false;
    let __pvpcLockToken = null;
    let __pvpcFallbackState = null;
      function __pvpcLock(){
        if (__pvpcLocked) return;
        const shared = window.LF?.modalScrollLock;
        if (shared && typeof shared.lock === 'function') {
          __pvpcLockToken = shared.lock('pvpc');
        } else {
          const body = document.body;
          const html = document.documentElement;
          __pvpcFallbackState = {
            scrollTop: Number(body?.scrollTop) || 0,
            bodyOverflow: body?.style?.overflow || '',
            htmlOverflow: html?.style?.overflow || ''
          };
          if (body?.style) body.style.overflow = 'hidden';
          if (html?.style) html.style.overflow = 'hidden';
        }
        __pvpcLocked = true;
      }

      function getModalConfig(type) {
        if (type === 'surplus') {
          return {
            base: SURPLUS_DATASET_BASE,
            title: 'Excedentes - Precios por hora',
            icon: '☀️',
            headline: 'Precio de excedentes (autoconsumo)',
            planTitle: '☀️ Lo que vale tu excedente',
            showComments: false,
            // Al reves que el consumo: la hora mas cara es la que mejor paga lo vertido, asi que
            // va en verde y la mas barata en rojo (barras y Min/Max de la cabecera).
            higherIsBetter: true,
            // Sin reloj propio: el dia y las horas de excedentes van en la hora civil de la
            // zona, como el PVPC (data/surplus/8742 en hora canaria desde la ronda 46).
            tzOverride: null
          };
        }
        return {
          base: PVPC_DATASET_BASE,
          title: 'PVPC - Precios por hora',
          icon: '⚡',
          headline: 'Precio regulado de la luz',
          planTitle: '💡 Planifica tus consumos',
          showComments: true,
          higherIsBetter: false,
          tzOverride: null
        };
      }

      function applyModalType(type) {
        modalType = type;
        const cfg = getModalConfig(modalType);
        if (modalPVPCTitleText) modalPVPCTitleText.textContent = cfg.title;
        if (modalPVPCTypeIcon) modalPVPCTypeIcon.textContent = cfg.icon;
        if (modalPVPCHeadline) modalPVPCHeadline.textContent = cfg.headline;
        const planTitle = document.getElementById('pvpcPlanTitle');
        if (planTitle) planTitle.textContent = cfg.planTitle;
        // Min/Max de la cabecera con el mismo criterio que las barras: verde lo que conviene.
        const minLabel = document.getElementById('modalPVPCMinLabel');
        const maxLabel = document.getElementById('modalPVPCMaxLabel');
        if (minLabel) {
          minLabel.classList.toggle('u-color-green', !cfg.higherIsBetter);
          minLabel.classList.toggle('u-color-red', !!cfg.higherIsBetter);
        }
        if (maxLabel) {
          maxLabel.classList.toggle('u-color-red', !cfg.higherIsBetter);
          maxLabel.classList.toggle('u-color-green', !!cfg.higherIsBetter);
        }
      }

      // Los precios del resumen (ahora, minimo y maximo) solo los reescribe cambiarTab() cuando
      // hay datos. Sin vaciarlos al cambiar de estado, una carga fallida de Excedentes dejaba a la
      // vista los precios del PVPC bajo la cabecera de Excedentes (ronda 46, Canarias).
      function limpiarResumen() {
        ['modalPVPCNow', 'modalPVPCMin', 'modalPVPCMax'].forEach((id) => {
          const el = document.getElementById(id);
          if (el) el.textContent = '—';
        });
        ['modalPVPCNowHour', 'modalPVPCMinHour', 'modalPVPCMaxHour'].forEach((id) => {
          const el = document.getElementById(id);
          if (el) el.textContent = '';
        });
      }

      function liberarAlturaModal() {
        modalPVPCInfo.classList.remove('is-changing-price-type');
        if (modalContent) modalContent.style.height = '';
        if (zonaPrecios) zonaPrecios.style.minHeight = '';
        for (const bloque of bloquesSuperiores) bloque.style.minHeight = '';
      }

      function resetModalData({ mantenerAltura = false } = {}) {
        if (!mantenerAltura) liberarAlturaModal();
        pvpcHoy = null;
        pvpcHoyPendiente = false;
        pvpcManana = null;
        cargaManana = null;
        diaActivo = 'hoy';
        limpiarResumen();
        // El boton "Mañana" solo se muestra cuando cargarManana() tiene datos (mas abajo);
        // sin este reset, cambiar de tipo/zona a un estado que TODAVIA no tiene "mañana"
        // dejaba el boton visible de la carga anterior, aunque pvpcManana ya sea null.
        if (tabManana) tabManana.hidden = true;
        // Invalida cualquier cargarHoy()/cargarManana() todavia en vuelo de un estado
        // anterior (cambio de tipo PVPC/Excedentes, o de zona/cache key): su respuesta, si
        // llega despues, se descarta en vez de escribir sobre el estado actual.
        __pvpcTypeToken++;
      }
    function __pvpcUnlock(){
      if (!__pvpcLocked) return;
      const shared = window.LF?.modalScrollLock;
      if (__pvpcLockToken && shared && typeof shared.unlock === 'function') {
        shared.unlock(__pvpcLockToken);
      } else if (__pvpcFallbackState) {
        if (document.body?.style) document.body.style.overflow = __pvpcFallbackState.bodyOverflow;
        if (document.documentElement?.style) document.documentElement.style.overflow = __pvpcFallbackState.htmlOverflow;
        if (document.body) document.body.scrollTop = __pvpcFallbackState.scrollTop;
      }
      __pvpcLockToken = null;
      __pvpcFallbackState = null;
      __pvpcLocked = false;
    }


    // Texto de la lista cuando no hay precios de hoy que pintar.
      function mensajeSinPreciosHoy() {
        return pvpcHoyPendiente
          ? '<p class="u-loading-text">🕐 Los precios de hoy todavía no están disponibles. Vuelve a probar más tarde.</p>'
          : '<p class="u-loading-text">❌ Error al cargar precios. Inténtalo de nuevo.</p>';
      }

    // Cargar precios de HOY
      async function cargarHoy() {
        const myTypeToken = __pvpcTypeToken;
        pvpcHoyPendiente = false;
        try {
          const __ctx = __pvpcGetUserContext();
          const cfg = getModalConfig(modalType);
          const tz = cfg.tzOverride || __ctx.tz;
          const fechaStr = __pvpcYmdInTZ(new Date(), tz);

          const day = await __pvpcFetchDay(fechaStr, { ...__ctx, tz }, cfg.base);
          // El usuario cambio de tipo (PVPC/Excedentes) mientras esta peticion estaba en
          // vuelo: descartar la respuesta, ya es de un tipo abandonado.
          if (myTypeToken !== __pvpcTypeToken) return;
          const entries = day.entries;
        const precios = entries.map(e => e.price);

        const nowIdx = __pvpcFindNowIndex(entries);

        const precioMin = Math.min(...precios);
        const precioMax = Math.max(...precios);
        const idxMin = precios.indexOf(precioMin);
        const idxMax = precios.indexOf(precioMax);

        pvpcHoy = {
          fechaStr,
          entries,
          tz: day.tz,
          geo: day.geo,
          partial: day.partial === true,
          nowIdx,
          precioActual: entries[nowIdx] ? entries[nowIdx].price : null,
          precioMin,
          precioMax,
          idxMin,
          idxMax
        };
      } catch (e) {
        // Dia de hoy aun sin publicar (o, el dia 1, el mes entero: 404): estado esperado, se
        // explica como tal y no se registra como error.
        const pendiente = !!(e && (e.__lfPvpcDiaAusente || e.__lfPvpcHttpStatus === 404));
        if (myTypeToken === __pvpcTypeToken) pvpcHoyPendiente = pendiente;
        if (pendiente) {
          if (window.__LF_DEBUG) console.log('[PVPC] Hoy aun no publicado');
        } else {
          console.error('[PVPC] Error hoy:', e);
        }
      }
    }

    // Cargar precios de MAÑANA (si están disponibles en el dataset estático)
      async function cargarManana() {
        const myTypeToken = __pvpcTypeToken;
        try {
          const __ctx = __pvpcGetUserContext();
          const cfg = getModalConfig(modalType);
          const tz = cfg.tzOverride || __ctx.tz;

          const avisoPrevio = document.getElementById('pvpcMananaAviso');
          if (avisoPrevio) {
            avisoPrevio.textContent = '';
            avisoPrevio.style.display = 'none';
          }

          // Mañana en la TZ del usuario
          const hoyStr = __pvpcYmdInTZ(new Date(), tz);
          const fechaStr = __pvpcAddDaysYMD(hoyStr, 1);

          // Intentar cargar. Si no existe (aún no publicado/actualizado), salimos sin error visible.
          const day = await __pvpcFetchDay(fechaStr, { ...__ctx, tz }, cfg.base);
          // Mismo motivo que en cargarHoy(): descartar respuestas de un tipo abandonado.
          if (myTypeToken !== __pvpcTypeToken) return;
          const entries = day.entries;
        const precios = entries.map(e => e.price);

        const precioMin = Math.min(...precios);
        const precioMax = Math.max(...precios);
        const idxMin = precios.indexOf(precioMin);
        const idxMax = precios.indexOf(precioMax);

        pvpcManana = {
          fechaStr,
          entries,
          tz: day.tz,
          geo: day.geo,
          partial: day.partial === true,
          precioMin,
          precioMax,
          idxMin,
          idxMax
        };

        // Mostrar el botón de mañana si se cargaron los datos
        if (tabManana) tabManana.hidden = false;
      } catch (e) {
        // Dia aun no publicado: estado normal, sin aviso (la pestanha simplemente no aparece).
        // Cualquier otro error (red, timeout, HTTP no-ok, dataset corrupto) SI se avisa: de lo
        // contrario "manhana todavia no esta" y "no he podido cargarlo" se ven identicos.
        if (window.__LF_DEBUG) console.log('[PVPC] Mañana no disponible:', (e && e.message) || e);
        if (!(e && e.__lfPvpcDiaNoPublicado) && myTypeToken === __pvpcTypeToken) {
          const aviso = document.getElementById('pvpcMananaAviso');
          if (aviso) {
            aviso.textContent = 'No he podido comprobar los precios de mañana. Cierra y vuelve a abrir para reintentarlo.';
            aviso.style.display = 'block';
          }
        }
      }
    }

    function comprobarManana() {
      if (pvpcManana || cargaManana) return;
      const token = __pvpcTypeToken;
      cargaManana = cargarManana().finally(() => {
        if (token === __pvpcTypeToken) cargaManana = null;
      });
    }

    async function cargarDias(aperturaVigente) {
      const token = __pvpcTypeToken;
      listaHoras.innerHTML = '<p class="u-loading-text">⏳ Cargando...</p>';
      await cargarHoy();
      if (token !== __pvpcTypeToken) return;

      if (aperturaVigente()) {
        cambiarTab(diaActivo);
        if (diaActivo === 'hoy' && !pvpcHoy) listaHoras.innerHTML = mensajeSinPreciosHoy();
        modalPVPCInfo.classList.remove('is-changing-price-type');
      }
      // Hoy se pinta en cuanto llega. Mañana puede requerir otro mes y se comprueba aparte.
      // Si se cerró sin cambiar de tipo, completa la caché para la próxima apertura.
      comprobarManana();
    }

    // Tramo de cada hora dentro del dia, compartido por el color de la barra y el comentario
    // para que nunca se contradigan (barra verde con "hora cara"). Un tercio del rango por
    // cada lado; con todas las horas al mismo precio no hay minimo ni maximo que destacar.
    const TRAMOS_INVERSOS = { min: 'max', low: 'high', mid: 'mid', high: 'low', max: 'min' };

    function getTramoPrecio(precio, precioMin, precioMax) {
      const rango = precioMax - precioMin;
      if (!(rango > 0)) return 'mid';
      if (precio === precioMin) return 'min';
      if (precio === precioMax) return 'max';
      if (precio < precioMin + rango / 3) return 'low';
      if (precio > precioMax - rango / 3) return 'high';
      return 'mid';
    }

    // Cada lista cubre todas las horas de su franja, incluida la hora adicional de octubre.
    // Las de precio medio no pueden mandar a buscar horas mas baratas: en un dia de precio
    // plano todas las horas son 'mid' y no hay ninguna verde (lo vigila el test de colores).
    // Los extremos reutilizan las listas de precio bajo y alto, con su propio encabezado.
    const COMENTARIOS_PVPC = {
      madrugada: {
        low: ['⏲️ Que el temporizador fiche por ti', '🦉 Los búhos tienen premio', '🔋 El coche hace noche en el enchufe', '🧺 La lavadora hace el turno de noche', '🍽️ Los platos se friegan solos y baratos', '🚿 El termo calienta a precio de ganga', '🌙 La noche da un respiro al bolsillo'],
        mid: ['🌌 Ni chollo ni susto', '🧊 La nevera a lo suyo, tú a lo tuyo', '🌙 El precio va a media luz', '⏲️ El temporizador se encoge de hombros', '🦉 Madrugada del montón', '🌗 Ni luna llena ni luna nueva', '😐 Ni para descorchar ni para llorar'],
        high: ['🌙 La luna no trae rebajas', '⚡ La madrugada tampoco perdona', '⏸️ Temporizador, quieto parao', '🧺 La colada, en la sala de espera', '🔋 El coche, a dieta un rato', '📋 Antes de programar, ojea la lista', '🦉 Esta vez los búhos pagan el pato']
      },
      manana: {
        low: ['☀️ La mañana sale baratita', '🧺 Que dé vueltas la colada', '🍞 Si tocaba horno, este es el momento', '🧹 La plancha deja de dar pereza', '🔌 Patinete, portátil y móvil, a cargar', '🍟 La freidora de aire está de enhorabuena', '🍲 Vitro o inducción sin mirar el reloj', '🤖 El robot aspirador puede salir de paseo'],
        mid: ['🌤️ La mañana va a media marcha', '🗓️ El reloj te deja elegir', '🧺 Si toca colada, esta hora encaja', '⚖️ La barra se queda en tierra de nadie', '🙂 El precio pasa de puntillas', '🔌 Enchufa si te viene bien', '📰 Una hora sin titulares', '☕ Precio templado, como el café de la oficina'],
        high: ['🍞 El horno, castigado sin salir', '🧺 Que la lavadora se tome un respiro', '⚽ Plancha y secadora, al banquillo', '😓 El precio aprieta y el bolsillo suda', '💸 La mañana se ha puesto carita', '🔌 Lo que más gasta, a otra hora', '🚗 El coche puede buscar otro hueco', '⏳ Lo que no corra prisa, que espere']
      },
      tarde: {
        low: ['🍽️ Luz verde para el lavavajillas', '🧺 La colada tiene la tarde a favor', '🍰 Tarde de bizcocho a buen precio', '💨 La secadora puede darlo todo', '🔋 Si el coche está en casa, a enchufarlo', '😎 El bolsillo ni se despeina'],
        mid: ['🌤️ La tarde va a medio gas', '🎚️ El ecualizador, en el centro', '🙂 Precio de mitad de tabla', '🔌 Si esta hora te encaja, adelante', '⚖️ Ni fu ni fa', '📺 Tarde de sofá y precio normalito'],
        high: ['💨 La secadora puede esperar su turno', '🍳 El horno se queda de reserva', '🧘 Tareas domésticas, en modo zen', '🧺 La cesta aguanta un rato más', '💡 Solo las luces que estés usando', '🔍 Busca un hueco verde en la lista']
      },
      noche: {
        low: ['🍕 Pizza al horno sin cargo de conciencia', '🔋 Buena hora para enchufar el coche', '🌙 El lavavajillas tiene buena noche', '🧺 Última colada a buen precio'],
        mid: ['🌙 Noche de precio discreto', '🎬 El precio se queda en segundo plano', '🍽️ Si cuadra, que ruede el lavavajillas', '🌛 Noche sin sobresaltos en la barra'],
        high: ['🍳 Para cenar, sartén antes que horno', '🌃 El lavavajillas puede trasnochar', '🔌 El coche, que espere su momento', '💡 Lo que más tira del contador, a otra hora']
      }
    };

    function getComentario(tramo, { hour: hora, repeated: repetida }, semillaDia) {
      const franja = hora < 6 ? 'madrugada' : hora < 14 ? 'manana' : hora < 20 ? 'tarde' : 'noche';
      const lista = COMENTARIOS_PVPC[franja][tramo === 'min' ? 'low' : tramo === 'max' ? 'high' : tramo];
      // La segunda ocurrencia del cambio de hora ocupa un hueco libre en la madrugada.
      const posicion = repetida ? 6 : hora;
      const frase = lista[(posicion + semillaDia) % lista.length];
      if (tramo === 'min') return `🏆 <strong>HORA MÁS BARATA</strong> · ${frase}`;
      if (tramo === 'max') return `🚨 <strong>HORA MÁS CARA</strong> · ${frase}`;
      return frase;
    }

    // Renderizar lista (grid 2 columnas)
    function renderizarLista(datos, esHoy) {
      const { entries, precioMin, precioMax, idxMin, idxMax } = datos;
      // La lista de hoy se cachea por dia: la hora actual se resuelve en cada pintado, o al
      // reabrir el modal horas despues seguiria rotulando como "ahora" el precio de la primera apertura.
      const nowIdx = esHoy ? __pvpcFindNowIndex(entries) : datos.nowIdx;
      const precioActual = esHoy ? (entries[nowIdx] ? entries[nowIdx].price : null) : datos.precioActual;

      // Actualizar cabecera
      if (esHoy) {
        document.getElementById('modalPVPCLabel').textContent = 'Ahora';
        const hayPrecioActual = nowIdx >= 0 && typeof precioActual === 'number' && Number.isFinite(precioActual);
        // Sin entrada que cubra el instante actual no se rotula ningun precio como "ahora":
        // el de la ultima hora publicada seria el de una hora que ya paso.
        document.getElementById('modalPVPCNow').textContent = hayPrecioActual
          ? `${precioActual.toFixed(3).replace('.', ',')} €/kWh`
          : (datos.partial ? 'Pendiente de publicar' : 'Sin dato para esta hora');
        const labelNow = (hayPrecioActual && entries[nowIdx] && entries[nowIdx].label) || '--:--';
        document.getElementById('modalPVPCNowHour').textContent = `${labelNow}h`;
      } else {
        document.getElementById('modalPVPCLabel').textContent = 'Mañana';
        document.getElementById('modalPVPCNow').textContent = 'Precios del día siguiente';
        document.getElementById('modalPVPCNowHour').textContent = '';
      }

      const rango = precioMax - precioMin;
      document.getElementById('modalPVPCMin').textContent = `${precioMin.toFixed(3).replace('.', ',')}`;
      document.getElementById('modalPVPCMinHour').textContent = rango > 0 ? `${entries[idxMin].label}h` : '';
      document.getElementById('modalPVPCMax').textContent = `${precioMax.toFixed(3).replace('.', ',')}`;
      document.getElementById('modalPVPCMaxHour').textContent = rango > 0 ? `${entries[idxMax].label}h` : '';

      // Grid 2 columnas
      let col1 = '', col2 = '';

      // Dia en curso al que todavia le faltan horas por publicar: sin este aviso, la lista y
      // el minimo/maximo se leerian como la foto completa del dia.
      const avisoParcial = datos.partial ? `
        <div style="margin-bottom: 14px; padding: 10px 12px; border-radius: 10px; background: rgba(234,179,8,.10); border: 1px solid rgba(234,179,8,.35); color: var(--text); font-size: 12px; line-height: 1.4;">
          ⏳ Este día todavía no está completo: faltan las últimas horas por publicar. El mínimo y el máximo son los de las horas ya publicadas.
        </div>
      ` : '';

      // === NUEVO LINK OBSERVATORIO (ARRIBA) ===
      const observatorioLink = `
        <div style="margin-bottom: 20px;">
          <a href="/estadisticas/" style="display: flex; align-items: center; justify-content: center; gap: 10px; background: linear-gradient(135deg, var(--accent), #15803D); color: white; padding: 12px 20px; border-radius: 12px; text-decoration: none; font-weight: 700; font-size: 14px; box-shadow: 0 4px 12px rgba(139, 92, 246, 0.25); transition: transform 0.2s, box-shadow 0.2s;">
            <span style="font-size: 18px;">📊</span>
            <span>Ver Observatorio Histórico y Tendencias</span>
            <span style="opacity: 0.8;">→</span>
          </a>
        </div>
      `;

        const cfg = getModalConfig(modalType);
        // La fecha civil del dataset da la misma semilla en Peninsula y Canarias.
        const semillaDia = Date.parse(datos.fechaStr) / 86400000;
        entries.forEach((e, idx) => {
        const precio = e.price;
        const hora = e.hour;   // hora local (0-23), puede repetirse en DST
        const horaLabel = e.label;

        const isNow = esHoy && idx === nowIdx;
        // Suelo del 4 %: la hora minima media 0 y su barra (la del color mas significativo)
        // no se veia.
        const porcentaje = rango > 0 ? Math.max(4, ((precio - precioMin) / rango) * 100) : 50;

        // Consumo: barato en verde, caro en rojo. Excedentes: al reves (higherIsBetter).
        const tramo = getTramoPrecio(precio, precioMin, precioMax);
        const tramoColor = cfg.higherIsBetter ? TRAMOS_INVERSOS[tramo] : tramo;

          const comentario = cfg.showComments ? getComentario(tramo, e, semillaDia) : '';
          const comentarioHtml = cfg.showComments
            ? `${isNow ? '<strong style="color: var(--accent-text); font-size: 10px;">← AHORA</strong> • ' : ''}${comentario}`
            : (isNow ? '<strong style="color: var(--accent-text); font-size: 10px;">← AHORA</strong>' : '');

        const item = `
          <div style="padding: 10px 0; border-bottom: 1px solid var(--border); ${isNow ? 'background: rgba(255,180,50,.06); border-bottom: 1px solid rgba(255,180,50,.2);' : ''}" data-is-now="${isNow ? 'true' : 'false'}">
            <div style="display: grid; grid-template-columns: 60px minmax(4px, 1fr) 64px; gap: 8px; align-items: center;">
              <div style="font-weight: 700; font-size: ${isNow ? '14px' : '13px'}; color: ${isNow ? 'var(--accent-text)' : 'var(--text)'};">
                ${horaLabel}
              </div>
              <div style="height: 6px; background: var(--border); border-radius: 999px; overflow: hidden;">
                <div style="height: 100%; width: ${porcentaje}%; min-width: 4px; background: var(--pvpc-bar-${tramoColor}); border-radius: 999px;"></div>
              </div>
              <div class="u-fw-700 u-text-right u-text-12">
                ${precio.toFixed(3).replace('.', ',')}
              </div>
            </div>
            ${comentarioHtml ? `<div style="font-size: 11px; color: var(--muted); margin-top: 6px; padding-top: 6px; border-top: 1px solid rgba(255,255,255,.03); line-height: 1.3;">
                ${comentarioHtml}
              </div>` : ''}
            </div>
          `;

        if (hora < 12) col1 += item;
        else col2 += item;
      });

      // Cada hora necesita ~160 px (hora, barra y precio). Con `1fr 1fr` fijo, por debajo de
      // ~430 px de pantalla la columna 12:00-23:00 se salia del modal y quedaba cortada
      // (360 px: 38 px fuera; medido el 12/11/2026). Con auto-fit pasa a una columna.
      const html = `
        ${avisoParcial}
        ${observatorioLink}
        <div class="pvpc-horas-grid" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 16px;">
          <div>${col1}</div>
          <div>${col2}</div>
        </div>
      `;

      const lista = document.getElementById('modalPVPCHoursList');
      if (lista) {
        lista.innerHTML = html;
        lista.scrollTop = 0;
      }

      // Forzar scroll a arriba de forma múltiple para asegurar que funciona
      const forceScrollTop = () => {
        try {
          if (lista) lista.scrollTop = 0;
          if (modalContent) modalContent.scrollTop = 0;
          modalPVPCInfo.scrollTop = 0;
        } catch (_) {}
      };

      // Ejecutar varias veces para evitar que el navegador haga scroll automático
      forceScrollTop();
      requestAnimationFrame(() => {
        forceScrollTop();
        setTimeout(forceScrollTop, 50);
      });
    }

    // Cambiar tab
    function cambiarTab(tab) {
      diaActivo = tab;
      if (!tabHoy || !tabManana) return;

      // Estilos tabs
      if (tab === 'hoy') {
        tabHoy.style.background = 'var(--accent)';
        tabHoy.style.color = '#fff';
        tabHoy.classList.add('pvpc-tab-active', 'active');
        tabManana.style.background = 'transparent';
        tabManana.style.color = 'var(--text)';
        tabManana.classList.remove('pvpc-tab-active', 'active');
        if (pvpcHoy) renderizarLista(pvpcHoy, true);
      } else {
        tabHoy.style.background = 'transparent';
        tabHoy.style.color = 'var(--text)';
        tabHoy.classList.remove('pvpc-tab-active', 'active');
        tabManana.style.background = 'var(--accent)';
        tabManana.style.color = '#fff';
        tabManana.classList.add('pvpc-tab-active', 'active');
        if (pvpcManana) renderizarLista(pvpcManana, false);
      }
    }

      if (tabHoy) tabHoy.addEventListener('click', () => cambiarTab('hoy'));
      if (tabManana) tabManana.addEventListener('click', () => {
        if (pvpcManana) cambiarTab('manana');
      });

      if (pvpcTypeSelector) {
        pvpcTypeSelector.addEventListener('change', () => {
          // Mantén la caja y el espacio visible de los precios hasta cerrar,
          // incluso si la respuesta solo trae un aviso de error.
          if (modalContent && zonaPrecios && !modalContent.style.height) {
            const altoModal = modalContent.offsetHeight;
            const altoVisible = modalContent.getBoundingClientRect().bottom - zonaPrecios.getBoundingClientRect().top;
            const altoReservado = Math.max(0, Math.min(altoVisible + btnCerrarPVPCInfo.offsetHeight, zonaPrecios.offsetHeight));
            const alturasSuperiores = bloquesSuperiores.map(bloque => bloque.offsetHeight);
            modalContent.style.height = `${altoModal}px`;
            zonaPrecios.style.minHeight = `${altoReservado}px`;
            bloquesSuperiores.forEach((bloque, i) => { bloque.style.minHeight = `${alturasSuperiores[i]}px`; });
          }
          modalPVPCInfo.classList.add('is-changing-price-type');
          applyModalType(pvpcTypeSelector.value || 'pvpc');
          resetModalData({ mantenerAltura: true });
          pvpcCacheKey = null;
          const myOpenSeq = modalOpenSeq;
          void cargarDias(() => myOpenSeq === modalOpenSeq);
        });
        applyModalType(pvpcTypeSelector.value || 'pvpc');
      }

      const zonaFiscal = document.getElementById('zonaFiscal') || window.LF?.el?.inputs?.zonaFiscal;
      if (zonaFiscal && zonaFiscal.dataset.pvpcModalSyncBound !== '1') {
        zonaFiscal.dataset.pvpcModalSyncBound = '1';
        zonaFiscal.addEventListener('change', () => {
          resetModalData();
          pvpcCacheKey = null;
        });
      }

    // Abrir modal
    let elementoAnterior = null;
    let modalAbriendo = false;
    let modalHideTimer = 0;
    let modalReadyTimer = 0;
    let modalOpenSeq = 0;

    const modalCloseDelay = () => {
      const reduce = typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      return reduce ? 0 : 300;
    };

    const focusNoScroll = (el) => {
      if (!el || typeof el.focus !== 'function') return;
      try { el.focus({ preventScroll: true }); } catch (_) { el.focus(); }
    };

    btnPVPCInfo.addEventListener('click', async (e) => {
      // Prevenir comportamiento por defecto y propagación
      e.preventDefault();
      e.stopPropagation();

      // Prevenir doble clic mientras se está abriendo
      if (modalAbriendo || modalPVPCInfo.classList.contains('show')) return;
      modalAbriendo = true;
      const myOpenSeq = ++modalOpenSeq;

      // Un cierre anterior puede tener pendiente el display:none visual. Si el
      // modal se reabre antes de que venza, ese timer nunca debe cerrar la nueva
      // apertura.
      if (modalHideTimer) {
        clearTimeout(modalHideTimer);
        modalHideTimer = 0;
      }

      // Guardar elemento que tenía focus para restaurarlo después
      elementoAnterior = document.activeElement;

      // Mostrar modal inmediatamente (display: flex para que sea visible)
        modalPVPCInfo.style.display = 'flex';
        modalPVPCInfo.setAttribute('aria-hidden', 'false');

        // Diferir la clase .show y el trabajo pesado al siguiente frame
        // para que el navegador pinte la caja del modal antes (mejora INP)
        requestAnimationFrame(() => {
          if (myOpenSeq !== modalOpenSeq || modalPVPCInfo.getAttribute('aria-hidden') === 'true') return;
          const nextCacheKey = __pvpcBuildQuickViewKey(modalType);
          if (pvpcCacheKey !== nextCacheKey) {
            resetModalData();
            pvpcCacheKey = nextCacheKey;
          }
          modalPVPCInfo.classList.add('show');
          __pvpcLock();
          // El foco debe entrar en el diálogo al abrirse, sin depender de que
          // terminen las cargas PVPC. Con red lenta/atascada, esperar a cargar
          // dejaba el foco detrás de un aria-modal visible.
          focusNoScroll(btnCerrarPVPCX || btnCerrarPVPCInfo);

        // Scroll a arriba
        modalPVPCInfo.scrollTop = 0;
        if (modalContent) modalContent.scrollTop = 0;

        // El diálogo ya está abierto y tiene el foco, aunque siga esperando a la red.
        if (modalReadyTimer) clearTimeout(modalReadyTimer);
        modalReadyTimer = setTimeout(() => {
          modalReadyTimer = 0;
          if (myOpenSeq !== modalOpenSeq || !modalPVPCInfo.classList.contains('show')) return;
          modalAbriendo = false;
          modalReadyToClose = true;
        }, 150);

        if (pvpcHoy) {
          cambiarTab(diaActivo);
          comprobarManana();
        } else {
          void cargarDias(() => myOpenSeq === modalOpenSeq);
        }
      });
    });

    // Cerrar modal
    const cerrarModal = () => {
      const closeSeq = ++modalOpenSeq;
      modalAbriendo = false;
      modalReadyToClose = false; // Resetear flag
      if (modalReadyTimer) {
        clearTimeout(modalReadyTimer);
        modalReadyTimer = 0;
      }
      modalPVPCInfo.classList.remove('show');
      modalPVPCInfo.setAttribute('aria-hidden', 'true');
      __pvpcUnlock();

      // Semantica, foco y scroll se restauran al cerrar, no al terminar el fade.
      // Asi reduced-motion no deja un dialogo invisible expuesto durante 300 ms.
      const previousFocus = elementoAnterior;
      elementoAnterior = null;
      if (previousFocus && previousFocus.focus) previousFocus.focus();

      if (modalHideTimer) clearTimeout(modalHideTimer);
      modalHideTimer = setTimeout(() => {
        modalHideTimer = 0;
        if (closeSeq === modalOpenSeq && !modalPVPCInfo.classList.contains('show')) {
          modalPVPCInfo.style.display = 'none';
          liberarAlturaModal();
        }
      }, modalCloseDelay());
    };

    btnCerrarPVPCInfo.addEventListener('click', cerrarModal);
    if (btnCerrarPVPCX) btnCerrarPVPCX.addEventListener('click', cerrarModal);

    // Prevenir que el click de apertura cierre el modal inmediatamente
    let modalReadyToClose = false;

    modalPVPCInfo.addEventListener('click', (e) => {
      if (e.target === modalPVPCInfo && modalReadyToClose) {
        cerrarModal();
      }
    });

    // Cerrar con ESC y manejar focus-trap
    document.addEventListener('keydown', (e) => {
      if (modalPVPCInfo.classList.contains('show')) {
        if (e.key === 'Escape') {
          cerrarModal();
        } else if (e.key === 'Tab') {
          // Focus trap simple: mantener focus dentro del modal
          const focusables = Array.from(
            modalPVPCInfo.querySelectorAll(
              'a[href]:not([tabindex="-1"]), button:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([type="hidden"]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])'
            )
          ).filter(el => (el.offsetWidth || el.offsetHeight || el.getClientRects().length));

          if (!focusables.length) return;
          const firstFocusable = focusables[0];
          const lastFocusable = focusables[focusables.length - 1];

          if (e.shiftKey && document.activeElement === firstFocusable) {
            e.preventDefault();
            lastFocusable.focus();
          } else if (!e.shiftKey && document.activeElement === lastFocusable) {
            e.preventDefault();
            firstFocusable.focus();
          }
        }
      }
    });
  });


  // Ocultar breadcrumb "Inicio" en la página principal (es redundante aquí)
  document.addEventListener('DOMContentLoaded', () => {
    const breadcrumb = document.querySelector('nav[aria-label="Breadcrumb"]');
    if (breadcrumb && (window.location.pathname === '/' || window.location.pathname === '/index.html')) {
      breadcrumb.style.display = 'none';
    }
  });
})();
