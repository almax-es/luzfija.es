/**
 * @license PolyForm-Shield-1.0.0
 * Required Notice: Copyright (c) 2026 Luis Oscar Soler Bernal / LuzFija.es
 * This software is licensed under the PolyForm Shield License 1.0.0.
 * See the LICENSE file in the repository root for full terms.
 */

/**
 * INTEGRACIÓN DEL DESGLOSE DE FACTURA
 *
 * CORRECCIONES APLICADAS:
 * - Fechas calculadas dinámicamente (no hardcodeadas)
 * - Parser numérico robusto (soporta formatos: 1.234,56 / 1234.56 / 1234,56)
 * - MEJORA: Icono 💡 visible para indicar que el precio es clickeable
 */

(function() {
  'use strict';

  // Sistema de debug (activar con ?debug=1)
  const DEBUG = window.location.search.includes('debug=1') || window.__LF_DEBUG;
  const lfDbg = (...args) => DEBUG && console.log('[DESGLOSE]', ...args);

  let tarifasCache = null;

  // ✅ Parser robusto para números (compatible con app.js)
  function parseNum(v) {
    if (v == null || v === '') return 0;

    // Usar parser global de la app si está disponible
    if (window.LF && typeof window.LF.parseNum === 'function') {
      return window.LF.parseNum(v);
    }

    // Parser de respaldo robusto
    let s = String(v).trim().replace(/[\s\u00A0]/g, '');
    if (!s) return 0;

    s = s.replace(/[^0-9,.-]/g, '');
    if (!s) return 0;

    const hasComma = s.includes(',');
    const hasDot = s.includes('.');

    if (hasComma && hasDot) {
      const lastComma = s.lastIndexOf(',');
      const lastDot = s.lastIndexOf('.');
      const decimalSep = lastComma > lastDot ? ',' : '.';
      const thousandSep = decimalSep === ',' ? '.' : ',';

      s = s.split(thousandSep).join('');
      const i = s.lastIndexOf(decimalSep);
      if (i !== -1) {
        s = s.slice(0, i).replace(new RegExp('\\' + decimalSep, 'g'), '') + '.' + s.slice(i + 1);
      }
    } else if (hasComma) {
      if (/^-?\d{1,3}(,\d{3}){2,}$/.test(s)) s = s.replace(/,/g, '');
      else {
        const i = s.lastIndexOf(',');
        s = s.slice(0, i).replace(/,/g, '') + '.' + s.slice(i + 1);
      }
    } else if (hasDot) {
      if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
      else {
        const i = s.lastIndexOf('.');
        s = s.slice(0, i).replace(/\./g, '') + '.' + s.slice(i + 1);
      }
    }

    const n = Number.parseFloat(s);
    return Number.isFinite(n) ? n : 0;
  }

  // ✅ Calcular fechas reales basadas en los días de facturación
  // usando la misma fecha fiscal del cálculo principal.
  function calcularFechasPeriodo(dias, fechaFinRef) {
    const diasNum = Math.max(1, Math.round(parseNum(dias) || 30));
    const fechaFinYmd = (window.LF_CONFIG && typeof window.LF_CONFIG.resolveFiscalDateYmd === 'function')
      ? window.LF_CONFIG.resolveFiscalDateYmd(fechaFinRef)
      : '';

    let fechaFin;
    if (/^\d{4}-\d{2}-\d{2}$/.test(fechaFinYmd)) {
      const [yyyy, mm, dd] = fechaFinYmd.split('-').map(Number);
      fechaFin = new Date(yyyy, mm - 1, dd);
    } else {
      fechaFin = new Date();
    }

    // Fecha inicio = fechaFin - dias + 1
    const fechaInicio = new Date(fechaFin);
    fechaInicio.setDate(fechaInicio.getDate() - diasNum + 1);

    const formatear = (d) => {
      const dd = String(d.getDate()).padStart(2, '0');
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const yyyy = d.getFullYear();
      return `${dd}/${mm}/${yyyy}`;
    };

    return {
      inicio: formatear(fechaInicio),
      fin: formatear(fechaFin),
      fechaYmd: fechaFinYmd || (
        window.LF_CONFIG && typeof window.LF_CONFIG.formatDateYmdInMadrid === 'function'
          ? window.LF_CONFIG.formatDateYmdInMadrid(fechaFin)
          : ''
      )
    };
  }

  async function cargarTarifas() {
    if (tarifasCache) return tarifasCache;
    const sharedTarifas = Array.isArray(window.LF?.cachedTarifas) ? window.LF.cachedTarifas : null;
    if (sharedTarifas && sharedTarifas.length > 0) {
      tarifasCache = sharedTarifas;
      return tarifasCache;
    }

    try {
      const baseUrl = (window.LF && window.LF.JSON_URL) ? window.LF.JSON_URL : 'tarifas.json';
      const sep = baseUrl.includes('?') ? '&' : '?';
      const url = `${baseUrl}${sep}v=${Date.now()}`;
      // Fallback de red: solo se llega aqui cuando window.LF.cachedTarifas aun no esta
      // listo. Un fetch pendiente para siempre impediria incluso llegar al toast de
      // error, asi que se usa el mismo deadline que el comparador (15 s).
      const fetchJson = window.LF?.csvUtils?.fetchJsonWithTimeout;
      if (typeof fetchJson !== 'function') {
        lfDbg('csvUtils.fetchJsonWithTimeout no disponible; ¿lf-csv-utils.js cargó antes que desglose-integration.js?');
        return [];
      }
      const { response, data } = await fetchJson(url, { cache: 'no-store' });
      if (!response || !response.ok) throw new Error('Error de red al cargar tarifas');
      const tarifas = Array.isArray(data?.tarifas) ? data.tarifas : [];
      if (tarifas.length === 0) return [];
      // Todo o nada, igual que lf-cache.js: este fallback solo se usa cuando
      // window.LF.cachedTarifas aun no esta listo, pero debe aplicar el mismo criterio.
      // Fail-closed: sin el validador no se asume que los datos son utilizables.
      const esTarifaUtilizable = window.LF?.esTarifaUtilizable;
      if (typeof esTarifaUtilizable !== 'function') {
        lfDbg('esTarifaUtilizable no disponible; ¿lf-utils.js cargó antes que desglose-integration.js?');
        return [];
      }
      if (!tarifas.every(esTarifaUtilizable)) return [];
      tarifasCache = tarifas;
      return tarifasCache;
    } catch (error) {
      lfDbg('[ERROR] Error cargando tarifas:', error);
      return [];
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

    function init() {
    lfDbg('Integración desglose inicializada');

    const tbody = document.querySelector('#tbody');
    if (!tbody) return;

    // ✅ Event delegation (sin MutationObserver): evita trabajo extra en cada re-render de tabla (mejora INP)
    tbody.addEventListener('click', (ev) => {
      const t = ev.target;
      if (!t || !t.closest) return;

      // Ignorar clics en enlaces/controles dentro de la celda
      if (t.closest('a, button, input, select, textarea, .tooltip, .tooltip-icon')) return;

      const td = t.closest('td');
      if (!td) return;
      if (!td.classList.contains('total-cell') && !td.classList.contains('tarifa-cell')) return;
      if (td.getAttribute('aria-disabled') === 'true') return;

      const tr = td.closest('tr');
      const nombreTarifa = tr?.dataset?.tarifaNombre || '';
      if (!nombreTarifa) return;

      ev.stopPropagation();

      // Feedback visual
      td.classList.add('desglose-tap');
      window.setTimeout(() => td.classList.remove('desglose-tap'), 180);

      // Vibración (móvil) si está disponible
      if (navigator.vibrate) navigator.vibrate(td.classList.contains('total-cell') ? 35 : 20);

      mostrarDesglose(nombreTarifa);
    });

    // Accesibilidad teclado (Enter/Espacio)
    tbody.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      const t = ev.target;
      if (!t || !t.closest) return;

      // No interferir con tooltips/links/controles (accesibilidad)
      if (t.closest('a, button, input, select, textarea, .tooltip, .tooltip-icon')) return;

      const td = t.closest('td');
      if (!td) return;
      if (!td.classList.contains('total-cell') && !td.classList.contains('tarifa-cell')) return;
      if (td.getAttribute('aria-disabled') === 'true') return;

      ev.preventDefault();
      td.click();
    });
  }

  window.mostrarDesglose = async function(nombreTarifa) {
    lfDbg('=== DESGLOSE ===');
    lfDbg('Tarifa:', nombreTarifa);

    // Las filas del ranking siguen siendo clicables aunque haya cambios sin calcular
    // (state.pending, ver markPending() en lf-ui.js): sin este guard, el desglose lee los
    // inputs del DOM ACTUALES en vez de un snapshot de los que generaron esa fila, pudiendo
    // calcular con datos distintos de los que el usuario ve en el ranking.
    if (window.LF?.state?.pending) {
      toast('Hay cambios pendientes. Pulsa "Calcular" antes de abrir el desglose.', 'err');
      return;
    }

    // ✅ Usar parser robusto en lugar de parseFloat simple
    const inputs = {
      p1: parseNum(document.getElementById('p1')?.value),
      p2: parseNum(document.getElementById('p2')?.value),
      dias: parseNum(document.getElementById('dias')?.value) || 30,
      cPunta: parseNum(document.getElementById('cPunta')?.value),
      cLlano: parseNum(document.getElementById('cLlano')?.value),
      cValle: parseNum(document.getElementById('cValle')?.value),
      exTotal: parseNum(document.getElementById('exTotal')?.value),
      bvSaldo: parseNum(document.getElementById('bvSaldo')?.value),
      zonaFiscal: document.getElementById('zonaFiscal')?.value || 'Península',
      viviendaCanarias: document.getElementById('viviendaCanarias')?.checked || false,
      solarOn: document.getElementById('solarOn')?.checked || false
    };

    lfDbg('Inputs parseados:', inputs);

    let tarifa;
    const selectedRow = Array.from(document.querySelectorAll('#tbody tr')).find((fila) => (
      fila?.dataset?.tarifaNombre === nombreTarifa
    )) || null;
    const selectedRowDataset = selectedRow?.dataset || {};

    // ✅ CASO ESPECIAL: Mi Tarifa personalizada
    if (nombreTarifa === 'Mi tarifa ⭐') {
      lfDbg('✅ Detectada tarifa personalizada');

      // Leer valores RAW primero (antes de parsear)
      const mtPuntaVal = document.getElementById('mtPunta')?.value?.trim() || '';
      const mtLlanoVal = document.getElementById('mtLlano')?.value?.trim() || '';
      const mtValleVal = document.getElementById('mtValle')?.value?.trim() || '';
      const mtP1Val = document.getElementById('mtP1')?.value?.trim() || '';
      const mtP2Val = document.getElementById('mtP2')?.value?.trim() || '';
      const mtPrecioExcVal = document.getElementById('mtPrecioExc')?.value?.trim() || '';
      const mtPrecioBVVal = document.getElementById('mtPrecioBV')?.value?.trim() || '';

      // Validar que los campos NO estén vacíos
      if (!mtPuntaVal || !mtLlanoVal || !mtValleVal || !mtP1Val || !mtP2Val) {
        toast('Completa todos los campos de "Mi tarifa" para ver el desglose', 'err');
        return;
      }

      // Ahora sí parsear (ya sabemos que tienen valor)
      const mtPunta = parseNum(mtPuntaVal);
      const mtLlano = parseNum(mtLlanoVal);
      const mtValle = parseNum(mtValleVal);
      const mtP1 = parseNum(mtP1Val);
      const mtP2 = parseNum(mtP2Val);
      const mtPrecioExc = inputs.solarOn && mtPrecioExcVal ? parseNum(mtPrecioExcVal) : 0;
      const mtTieneBV = document.getElementById('mtBV')?.checked || false;
      // Cuota mensual de BV: solo se lee/aplica si hay BV activa (mismo criterio que
      // getCustomTarifa() en bv-ui.js y agregarMiTarifa() en lf-tarifa-custom.js).
      const mtPrecioBV = mtTieneBV && mtPrecioBVVal ? parseNum(mtPrecioBVVal) : 0;
      // Opciones avanzadas (14/08/2026): mismo criterio que getCustomTarifa()/agregarMiTarifa.
      const mtSinSSAA = document.getElementById('mtSinSSAA')?.checked || false;
      const mtCompensacionIndexada = inputs.solarOn && (document.getElementById('mtCompensacionIndexada')?.checked || false);
      const mtTopeParcial = inputs.solarOn && (document.getElementById('mtTopeParcial')?.checked || false);
      const mtPrecioExcFinal = mtCompensacionIndexada ? -1 : mtPrecioExc;
      const mtCompensa = mtPrecioExcFinal > 0 || mtPrecioExcFinal === -1;

      // Construir tarifa personalizada
      const es1P = (mtPunta === mtLlano && mtLlano === mtValle);
      tarifa = {
        nombre: 'Mi tarifa ⭐',
        tipo: es1P ? '1P' : '3P',
        cPunta: mtPunta,
        cLlano: mtLlano,
        cValle: mtValle,
        p1: mtP1,
        p2: mtP2,
        incluyeServiciosAjuste: !mtSinSSAA,
        fv: {
          exc: mtPrecioExcFinal,
          tipo: mtCompensa ? (mtTieneBV ? 'SIMPLE + BV' : 'SIMPLE') : 'NO COMPENSA',
          tope: mtTopeParcial ? 'ENERGIA_PARCIAL' : 'ENERGIA',
          // INVARIANTE: fv.bv significa "BV aplicable", no "el checkbox estaba marcado".
          // Ver la nota extensa en js/lf-tarifa-custom.js. Este es el tercer productor
          // independiente del mismo objeto: si diverge, el desglose reconstruiria un estado
          // que el ranking ya no puede producir. Mantener la condicion en los tres.
          bv: mtTieneBV && mtCompensa,
          reglaBV: (mtTieneBV && mtCompensa) ? 'BV MES ANTERIOR' : 'NO APLICA',
          precioBV: mtPrecioBV
        }
      };
    } else {
      // CASO ESPECIAL: PVPC. Su desglose ya dispone de metaPvpc calculada y no
      // necesita una segunda descarga de tarifas.json.
      if (nombreTarifa && nombreTarifa.toLowerCase().includes('pvpc')) {
        lfDbg('✅ Detectada tarifa PVPC');

        // Obtener metaPvpc de window (calculado por pvpc.js)
        if (!window.pvpcLastMeta) {
          toast('No hay datos de PVPC calculados. Pulsa "⚡ Calcular" primero.', 'err');
          return;
        }

        // Construir tarifa PVPC con los datos calculados
        tarifa = {
          nombre: 'PVPC (Regulada) ⚡',
          tipo: '3P',
          esPVPC: true,
          metaPvpc: {
            terminoFijo: 0,  // Se calcula en pvpc.js
            terminoVariable: 0,  // Se calcula en pvpc.js
            bonoSocial: 0,
            impuestoElectrico: 0,
            equipoMedida: 0,
            iva: 0,
            totalFactura: 0
          }
        };

        // Intentar obtener metaPvpc de la tarifa guardada en resultados
        const resultadosContainer = document.querySelector('#tbody');
        if (resultadosContainer) {
          const filas = resultadosContainer.querySelectorAll('tr');
          for (const fila of filas) {
            if (fila.dataset && fila.dataset.tarifaNombre && fila.dataset.tarifaNombre.toLowerCase().includes('pvpc')) {
              // Buscar datos almacenados en el elemento TR
              if (fila.dataset.metaPvpc) {
                try {
                  tarifa.metaPvpc = JSON.parse(fila.dataset.metaPvpc);
                  lfDbg('✅ metaPvpc obtenido del DOM:', tarifa.metaPvpc);
                } catch(e) {
                  lfDbg('⚠️ Error parseando metaPvpc del DOM');
                }
              }
              break;
            }
          }
        }
      } else {
        // Reutilizar primero la lista que ya cargó el comparador. Solo si no está
        // disponible se recurre a red, evitando que un segundo fallo de tarifas.json
        // bloquee un desglose de resultados ya calculados.
        const tarifas = await cargarTarifas();
        if (!tarifas || tarifas.length === 0) {
          toast('No se pudieron cargar las tarifas', 'err');
          return;
        }

        // PASO 1: Buscar coincidencia EXACTA
        tarifa = tarifas.find(t => (t.nombre || t.id) === nombreTarifa);

        // PASO 2: Si no encuentra, buscar parcial priorizando nombres MÁS LARGOS
        // (para que "Imagina Energía 3P" tenga prioridad sobre "Imagina Energía")
        if (!tarifa) {
          const candidatos = tarifas.filter(t => {
            const n = t.nombre || t.id;
            return n.includes(nombreTarifa) || nombreTarifa.includes(n);
          });

          // Ordenar por longitud de nombre (más largo primero)
          candidatos.sort((a, b) => {
            const nameA = a.nombre || a.id || '';
            const nameB = b.nombre || b.id || '';
            return nameB.length - nameA.length;
          });

          tarifa = candidatos[0];
        }
      }
    }

    if (!tarifa) {
      lfDbg('[ERROR] ❌ No se encontró tarifa:', nombreTarifa);
      toast('No se pudo cargar la información de la tarifa', 'err');
      return;
    }

    lfDbg('✅ Tarifa encontrada:', tarifa);

    // Determinar tipo de compensación y tope
    let tipoCompensacion = 'NO COMPENSA';
    let topeCompensacion = 'ENERGIA';
    let tieneBV = false;
    let reglaBV = 'NO APLICA';
    let precioCompensacion = 0;

    if (tarifa.fv) {
      tipoCompensacion = tarifa.fv.tipo || 'NO COMPENSA';
      topeCompensacion = tarifa.fv.tope || 'ENERGIA';
      tieneBV = tarifa.fv.bv || false;
      reglaBV = tarifa.fv.reglaBV || 'NO APLICA';

      // Precio compensación: preferimos el precio usado por el ranking si el render lo dejó en la fila.
      const rowPriceUsed = Number(selectedRowDataset.fvPriceUsed);
      if (tarifa.fv.exc === -1) {
        precioCompensacion = Number.isFinite(rowPriceUsed) ? rowPriceUsed : 0.02;
      } else if (typeof tarifa.fv.exc === 'number') {
        precioCompensacion = tarifa.fv.exc;
      } else {
        precioCompensacion = 0;
      }
    }

    const fechaFiscalYmd = tarifa.esPVPC
      ? (tarifa.metaPvpc?.fechaYmd || tarifa.metaPvpc?.rangoFechas?.fin || null)
      : (window.LF_CONFIG && typeof window.LF_CONFIG.getTodayYmd === 'function'
          ? window.LF_CONFIG.getTodayYmd()
          : null);

    // ✅ Calcular fechas reales basadas en la misma fecha fiscal del ranking
    const fechas = calcularFechasPeriodo(inputs.dias, fechaFiscalYmd);

    // Para PVPC, obtener precios medios de window.pvpcLastMeta
    let precioPunta = tarifa.cPunta || 0;
    let precioLlano = tarifa.cLlano || 0;
    let precioValle = tarifa.cValle || 0;
    let precioP1 = tarifa.p1 || 0;
    let precioP2 = tarifa.p2 || 0;

    if (tarifa.esPVPC) {
      // Precios de energía (€/kWh)
      if (window.pvpcLastMeta) {
        precioPunta = window.pvpcLastMeta.precioPunta || 0;
        precioLlano = window.pvpcLastMeta.precioLlano || 0;
        precioValle = window.pvpcLastMeta.precioValle || 0;
        lfDbg('✅ Precios energía PVPC:', { precioPunta, precioLlano, precioValle });
      }

      // Precios de potencia (€/kW·día) - valores regulados PVPC
      const _pvpcPot = window.LF_CONFIG?.peajesPotenciaPVPC ?? {};
      precioP1 = _pvpcPot.p1 ?? 0.075901;  // Peaje P1 punta
      precioP2 = _pvpcPot.p2 ?? 0.001987;  // Peaje P2 valle
      lfDbg('✅ Precios potencia PVPC:', { precioP1, precioP2 });
    }

    const datos = {
      nombreTarifa: tarifa.nombre || tarifa.id || 'Tarifa',
      fechaInicio: fechas.inicio,  // ✅ Fecha calculada
      fechaFin: fechas.fin,        // ✅ Fecha calculada
      fechaYmd: fechas.fechaYmd,
      dias: inputs.dias,
      // Solo para el aviso de periodo largo: dias de calendario de la curva importada si los hay.
      diasAviso: typeof window.LF?.getDiasAvisoCompensacion === 'function'
        ? window.LF.getDiasAvisoCompensacion(inputs.dias)
        : inputs.dias,

      potenciaP1: inputs.p1,
      potenciaP2: inputs.p2,
      precioP1: precioP1,
      precioP2: precioP2,

      consumoPunta: inputs.cPunta,
      consumoLlano: inputs.cLlano,
      consumoValle: inputs.cValle,
      precioPunta: precioPunta,
      precioLlano: precioLlano,
      precioValle: precioValle,

      excedentes: inputs.solarOn ? inputs.exTotal : 0,
      precioCompensacion: inputs.solarOn ? precioCompensacion : 0,
      tipoCompensacion: tipoCompensacion,
      topeCompensacion: topeCompensacion,

      bateriaVirtual: tieneBV ? inputs.bvSaldo : 0,
      tieneBV: tieneBV,
      reglaBV: reglaBV,
      precioBV: tieneBV ? Math.max(0, Number(tarifa.fv?.precioBV) || 0) : 0,
      incluyeServiciosAjuste: tarifa.incluyeServiciosAjuste !== false,
      ssaaNum: Number(selectedRowDataset.ssaaNum) || 0,
      ssaaRate: Number(selectedRowDataset.ssaaRate) || 0,
      ssaaMonth: selectedRowDataset.ssaaMonth || null,
      precioCompensacionIndexada: tarifa.fv?.exc === -1,
      precioCompensacionSource: selectedRowDataset.fvPriceSource || (tarifa.fv?.exc === -1 ? 'reference-0.02' : 'fixed'),

      zonaFiscal: inputs.zonaFiscal,
      esViviendaCanarias: inputs.viviendaCanarias,
      solarOn: inputs.solarOn,

      // PVPC: incluir datos ya calculados
      esPVPC: tarifa.esPVPC || false,
      metaPvpc: tarifa.metaPvpc || null,
      pvpcCoverage: tarifa.esPVPC ? (window.pvpcLastMeta?.pvpcCoverage || null) : null,
      // Ventana real de precios PVPC (no la cabecera nominal, que termina hoy): misma fuente que
      // los precios medios y la cobertura de arriba.
      pvpcRangoFechas: tarifa.esPVPC ? (window.pvpcLastMeta?.rangoFechas || null) : null,

      // PVPC: margen de comercialización (para cálculo en desglose)
      pvpcMargenUnitario: window.LF_CONFIG?.peajesPotenciaPVPC?.margen ?? 0.008529,  // €/kW·día (regulado)

      requisitos: tarifa.requisitos || null,
      promo: tarifa.promo || null
    };

    lfDbg('Datos para desglose:', datos);

    if (window.__LF_DesgloseFactura && typeof window.__LF_DesgloseFactura.abrir === 'function') {
      window.__LF_DesgloseFactura.abrir(datos);
    } else {
      lfDbg('[ERROR] Sistema de desglose no disponible');
      const message = 'El desglose no terminó de cargarse. Recarga la página para intentarlo de nuevo.';
      const toastFn = window.LF && typeof window.LF.toast === 'function'
        ? window.LF.toast
        : (typeof window.toast === 'function' ? window.toast : null);
      if (toastFn) toastFn(message, 'err');
      try {
        if (typeof window.__LF_trackDetail === 'function') {
          window.__LF_trackDetail('init-incompleto', ['home', 'desglose-modal'], {
            title: 'Desglose solicitado sin desglose-factura disponible'
          });
        }
      } catch (_) {}
    }
  };

})();
