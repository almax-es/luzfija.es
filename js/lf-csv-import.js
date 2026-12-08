/**
 * @license PolyForm-Shield-1.0.0
 * Required Notice: Copyright (c) 2026 Luis Oscar Soler Bernal / LuzFija.es
 * This software is licensed under the PolyForm Shield License 1.0.0.
 * See the LICENSE file in the repository root for full terms.
 */

// ===== LuzFija: CSV/XLSX Import =====
// Importación de archivos de consumo de distribuidoras

(function() {
  'use strict';

  const lfDbg = typeof window.lfDbg === 'function' ? window.lfDbg : function () {};

  const { toast, round2 } = window.LF;

  function trackCsvEvent(eventName, detail, title) {
    try {
      if (typeof window.__LF_trackDetail === 'function') {
        window.__LF_trackDetail(eventName, detail, { title });
      }
    } catch (_) {}
  }

  // ===== IMPORTAR UTILIDADES CSV =====
  // Funciones robustas de parsing compartidas con bv-import.js
  const {
    parseNumberFlexibleCSV,
    parseNumberFlexible,
    getPeriodoHorarioCSV,
    buildImportError,
    assertXlsxSheetWithinLimits,
    assertRelevantXlsxFormulasResolved,
    csvErrorCodeForTracking,
    safeFileExtensionForTracking,
    shouldTrackFormatSignature,
    csvFormatSignatureFromFile,
    validateCsvSpanFromRecords
  } = window.LF.csvUtils || {};

  // Firma de formato de los ficheros no reconocidos: solo categorias cerradas, nunca contenido
  // (ver csvFormatSignatureForTracking en lf-csv-utils.js y ANALITICA-GOATCOUNTER.md 6.5.3).
  function trackCsvFormatSignature(file, errorCode) {
    if (typeof shouldTrackFormatSignature !== 'function' || !shouldTrackFormatSignature(errorCode)) return;
    if (typeof csvFormatSignatureFromFile !== 'function') return;
    csvFormatSignatureFromFile(file).then((signature) => {
      if (!signature) return;
      trackCsvEvent('csv-import-formato', ['home', trackSafeExt(file.name), ...signature], 'Formato de CSV/XLSX no reconocido en home');
    }).catch(() => {});
  }

  // Error de importacion: bloque persistente con la explicacion y la peticion del archivo
  // (js/lf-csv-report.js), bajo la barra de acciones. Se resuelve en el momento de usarlo:
  // si ese modulo no cargo, se conserva el toast de siempre y la importacion no se rompe.
  function showImportError(file, message, errorCode) {
    // En movil el atajo flotante del ultimo calculo puede tapar el aviso de descarga.
    if (errorCode === 'kwh-horarios-excesivos') window.LF.retirarVerResultados?.();
    try {
      const report = window.LF && window.LF.csvReport;
      if (report && typeof report.showImportError === 'function') {
        const panel = report.showImportError({
          context: 'home',
          file,
          message,
          errorCode,
          prependTo: document.getElementById('main'),
          anchor: document.querySelector('.actions')
        });
        if (panel) return;
      }
    } catch (_) {}
    toast(message || 'Error al procesar el archivo', 'err');
  }

  function dismissImportError() {
    try { window.LF?.csvReport?.dismiss?.('home'); } catch (_) {}
  }

  // En el comparador de la home los excedentes son opcionales: un fichero de solo consumo
  // es perfectamente valido. Una columna solar sin reconocer se avisa, nunca bloquea.
  const UNMAPPED_SOLAR_POLICY = 'warn';

  // Privacidad: a analítica nunca viaja la extensión cruda (un nombre sin punto
  // haría que split('.').pop() devolviera el nombre de archivo entero).
  function trackSafeExt(fileName) {
    return typeof safeFileExtensionForTracking === 'function'
      ? safeFileExtensionForTracking(fileName) : 'desconocido';
  }

  // ===== LAZY LOAD XLSX =====
  let xlsxLoading = null;

  // Misma cascada de identidad de build que js/tracking.js. Se resuelve en la
  // evaluacion sincrona del script a proposito: dentro de ensureXLSX() (lazy,
  // tras un gesto del usuario) document.currentScript ya vale null.
  const XLSX_BUILD_ID = (() => {
    try {
      if (typeof window.__LF_BUILD_ID === 'string' && window.__LF_BUILD_ID.trim()) {
        return window.__LF_BUILD_ID.trim();
      }
      const cs = document.currentScript && document.currentScript.src ? String(document.currentScript.src) : '';
      if (cs) return new URL(cs, location.href).searchParams.get('v') || '';
    } catch (_) {}
    return '';
  })();

  // El vendor debe arrastrar el ?v= del build como el resto de assets: sin el,
  // un cliente puede seguir ejecutando la copia anterior de SheetJS tras un
  // despliegue que la actualice.
  function xlsxVendorUrl() {
    const url = new URL('vendor/xlsx/xlsx.full.min.js', document.baseURI);
    if (XLSX_BUILD_ID) url.searchParams.set('v', XLSX_BUILD_ID);
    return url.toString();
  }

  async function ensureXLSX() {
    if (typeof XLSX !== 'undefined') return;
    if (xlsxLoading) return xlsxLoading;

    xlsxLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = xlsxVendorUrl();
      script.onload = () => {
        lfDbg('[XLSX] Librería cargada bajo demanda');
        resolve();
      };
      script.onerror = () => reject(new Error('Error al cargar librería XLSX'));
      document.head.appendChild(script);
    });
    xlsxLoading = xlsxLoading.catch(err => { xlsxLoading = null; throw err; });

    return xlsxLoading;
  }

  // ===== PARSEO CSV =====
  // Normalización robusta de celdas CSV (BOM, comillas y formatos numéricos ES/EN).
  // E-REDES (Portugal) suele exportar CSV con separador ';' y números entrecomillados con coma decimal.
  // NOTA: Las funciones stripBomAndTrim, stripOuterQuotes, parseNumberFlexibleCSV
  // ahora se importan desde lf-csv-utils.js para reutilización con bv-import.js

  function parseCSVConsumos(fileContent) {
    const { parseCSVToRows, parseEnergyTableRows } = window.LF.csvUtils || {};
    if (typeof parseCSVToRows !== 'function' || typeof parseEnergyTableRows !== 'function') {
      throw new Error('No se pudo cargar el parser de CSV');
    }

    const { rows, separator, headerRowIndex } = parseCSVToRows(fileContent);
    return parseEnergyTableRows(rows, {
      parseNumber: parseNumberFlexibleCSV,
      separator,
      headerRowIndex,
      unmappedSolarPolicy: UNMAPPED_SOLAR_POLICY
    });
  }

  // ===== PARSEO XLSX =====
  async function parseXLSXConsumos(fileBuffer) {
    await ensureXLSX();

    // sheets: 0 evita que XLSX.read() parsee (y materialice en memoria) hojas que este
    // codigo nunca va a leer: solo se consume la primera. Sin esto, una segunda hoja con
    // muchas celdas reales ya se ha parseado antes de que el guard de dimensiones pueda
    // rechazar nada.
    // cellNF: true conserva el formato de cada celda; sin el, xlsxRowsFromSheet no puede
    // distinguir una fecha de un numero (ronda 39, lf-csv-utils.js).
    const workbook = XLSX.read(fileBuffer, { type: 'array', sheets: 0, sheetStubs: true, cellNF: true });
    const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
    // Fail-closed: si el guard de dimensiones no esta disponible (p. ej. un futuro error de
    // orden de scripts), no se procesa el XLSX sin haberlo comprobado.
    if (typeof assertXlsxSheetWithinLimits !== 'function') {
      throw buildImportError('No se pudo validar el archivo Excel; inténtalo de nuevo.');
    }
    if (typeof assertRelevantXlsxFormulasResolved !== 'function') {
      throw buildImportError('No se pudo validar las fórmulas del archivo Excel; inténtalo de nuevo.');
    }
    assertXlsxSheetWithinLimits(firstSheet, XLSX);
    const rowsFromSheet = window.LF.csvUtils?.xlsxRowsFromSheet;
    const data = typeof rowsFromSheet === 'function'
      ? rowsFromSheet(firstSheet, XLSX, { date1904: Boolean(workbook.Workbook?.WBProps?.date1904) })
      : XLSX.utils.sheet_to_json(firstSheet, { header: 1, raw: false });

    if (data.length < 2) {
      throw buildImportError('Archivo Excel vacío o formato no reconocido.');
    }

    // --- Soporte adicional: Excel en formato matriz (Fecha + H01..H24) ---
    // Formato observado en E-REDES (distribuidora Portugal) y exportaciones similares: una fila por día
    // y 24 columnas H01..H24 con kWh por hora.
    // La implementación vive en lf-csv-utils.js y la comparten home y solar: antes estaba
    // duplicada en los dos ficheros con políticas distintas para los valores negativos.
    const {
      parseEnergyTableRows,
      guessEnergyHeaderRow,
      bestEnergyHeaderCandidate,
      findHourlyMatrixHeaderRow,
      parseHourlyMatrixRows
    } = window.LF.csvUtils || {};
    if (typeof parseEnergyTableRows !== 'function' || typeof guessEnergyHeaderRow !== 'function'
      || typeof findHourlyMatrixHeaderRow !== 'function' || typeof parseHourlyMatrixRows !== 'function') {
      throw new Error('No se pudo cargar el parser de Excel');
    }

    const matrixHeaderRow = findHourlyMatrixHeaderRow(data);
    if (matrixHeaderRow !== -1) {
      assertRelevantXlsxFormulasResolved(firstSheet, data, matrixHeaderRow, { format: 'matrix' });
      return parseHourlyMatrixRows(data, matrixHeaderRow, {
        parseNumber: parseNumberFlexible,
        zonaFiscal: window.LF?.getInputValues?.()?.zonaFiscal || 'Península'
      });
    }

    const headerRow = guessEnergyHeaderRow(data);
    if (headerRow === -1) {
      throw buildImportError('No se encontró la fila de cabecera en el Excel.', {
        headersNorm: bestEnergyHeaderCandidate(data)
      });
    }

    assertRelevantXlsxFormulasResolved(firstSheet, data, headerRow);

    return parseEnergyTableRows(data, {
      headerRowIndex: headerRow,
      parseNumber: parseNumberFlexible,
      unmappedSolarPolicy: UNMAPPED_SOLAR_POLICY
    });
  }

  // ===== FESTIVOS Y PERIODOS =====
  // NOTA: getFestivosNacionales y getPeriodoHorarioCSV ahora se importan desde
  // lf-csv-utils.js (con caché optimizado para festivos)

  function ymdLocal(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function ymLocal(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
  }

  /**
   * Vertido sin publicar en un fichero que si lo trae en otros dias (analizarVertidoPublicado en
   * lf-csv-utils.js). La home no recorta el periodo, que es del usuario: dice que dias o meses no
   * traen vertido y hasta que fecha esta publicado, en vez del recuento global de celdas vacias, que
   * no dejaba ver que falta un tramo entero. El simulador solar, en cambio, descarta el tramo final
   * (bv-import.js).
   */
  function avisarVertidoPublicado(parsed) {
    const warnings = Array.isArray(parsed?.warnings) ? parsed.warnings.slice() : [];
    const { analizarVertidoPublicado, rehacerAvisoVertidoVacio, listaMesesTexto, rangoFechasTexto } = window.LF.csvUtils || {};
    if (typeof analizarVertidoPublicado !== 'function') return warnings;
    const an = analizarVertidoPublicado(parsed.exportCoberturaDias);
    if (!an || (!an.finales && !an.otros.length)) return warnings;
    rehacerAvisoVertidoVacio(warnings, parsed.exportEmptyWarning, an.sueltas);
    if (an.finales) {
      const uno = an.finales.dias === 1;
      const diasParciales = an.finales.diasParciales || [];
      const detalleParciales = diasParciales.map(({ fecha, hora }) =>
        `${rangoFechasTexto(fecha, fecha, { mayuscula: true })} solo trae la energía vertida hasta las ${String(hora).padStart(2, '0')}:00.`
      ).join(' ');
      const detalle = detalleParciales ? ` ${detalleParciales}` : '';
      const faltaParte = diasParciales.length > 0;
      warnings.push(
        `${rangoFechasTexto(an.finales.desde, an.finales.hasta, { mayuscula: true })} tu fichero ${faltaParte ? 'no trae toda la energía vertida' : 'no trae energía vertida'}: la distribuidora aún no la ha publicado.${detalle} ` +
        `${faltaParte ? 'La energía vertida que falta se calcula' : (uno ? 'Ese día se calcula' : 'Esos días se calculan')} con 0 kWh vertidos, así que su compensación falta en el resultado y puede cambiar qué tarifa sale más barata. ` +
        `Para comparar con todos tus excedentes, importa un periodo que termine ${rangoFechasTexto(an.ultimoDia, an.ultimoDia)}.`
      );
    }
    if (an.otros.length) {
      const uno = an.otros.length === 1;
      warnings.push(
        `${listaMesesTexto(an.otros, { mayuscula: true })} no ${uno ? 'trae' : 'traen'} energía vertida en tu fichero: se ${uno ? 'calcula' : 'calculan'} con 0 kWh vertidos. ` +
        `Si ya tenías las placas funcionando, falta la compensación de ${uno ? 'ese mes' : 'esos meses'} y puede cambiar qué tarifa sale más barata.`
      );
    }
    return warnings;
  }

  function applySpanValidation(consumos, warnings, options = {}) {
    const nextWarnings = Array.isArray(warnings) ? warnings.slice() : [];
    if (typeof validateCsvSpanFromRecords !== 'function') {
      return { ok: true, consumos, warnings: nextWarnings, span: null };
    }

    // Comparador principal: NO requiere exactamente 12 meses, acepta hasta 370 días
    const spanCheck = validateCsvSpanFromRecords(consumos, {
      maxDays: 370,
      requireExactly12Months: false,  // ← Comparador principal: usar TODOS los datos
      staleWarningMonths: 18,
      isDatadisMonthly: options.isDatadisMonthly || false
    });

    if (!spanCheck.ok) {
      return { ok: false, error: spanCheck.error };
    }

    const span = {
      spanDays: Number(spanCheck.spanDays) || 0,
      startYmd: spanCheck.startYmd || '',
      endYmd: spanCheck.endYmd || ''
    };

    // Agregar mensaje informativo si existe
    if (spanCheck.info) {
      nextWarnings.push(spanCheck.info);
    }
    if (spanCheck.warning) {
      nextWarnings.push(spanCheck.warning);
    }

    if (Array.isArray(spanCheck.monthsToDrop) && spanCheck.monthsToDrop.length > 0) {
      const monthsToDrop = new Set(spanCheck.monthsToDrop);
      const filtered = consumos.filter((record) => {
        const fecha = record && record.fecha;
        if (!(fecha instanceof Date) || isNaN(fecha.getTime())) return false;
        return !monthsToDrop.has(ymLocal(fecha));
      });
      if (filtered.length === 0) {
        return {
          ok: false,
          error: 'Tras aplicar el recorte a 12 meses, no quedan registros válidos para procesar.'
        };
      }
      return { ok: true, consumos: filtered, warnings: nextWarnings, span };
    }
    return { ok: true, consumos, warnings: nextWarnings, span };
  }

  // ===== CLASIFICAR CONSUMOS =====
  function clasificarConsumosPorPeriodo(consumos, options = {}) {
    const totales = {
      P1: 0, P2: 0, P3: 0,
      excedentesP1: 0, excedentesP2: 0, excedentesP3: 0,
      autoconsumoP1: 0, autoconsumoP2: 0, autoconsumoP3: 0
    };
    const diasUnicos = new Set();
    let datosReales = 0;
    let datosEstimados = 0;

    // Obtener zona del usuario para clasificar periodos correctamente (CNMC)
    const zonaFiscal = options.zonaFiscal || window.LF?.getInputValues?.()?.zonaFiscal || 'Península';

    consumos.forEach(c => {
      const periodo = c.periodo || getPeriodoHorarioCSV(c.fecha, c.hora, zonaFiscal);
      totales[periodo] += c.kwh || 0;

      if (c.excedente) totales[`excedentes${periodo}`] += c.excedente;
      if (c.autoconsumo) totales[`autoconsumo${periodo}`] += c.autoconsumo;

      const fechaKey = ymdLocal(c.fecha);
      diasUnicos.add(fechaKey);

      // esReal null = el fichero no indica el metodo: no cuenta ni como real ni como estimada.
      if (c.esReal === true) datosReales++;
      else if (c.esReal === false) datosEstimados++;
    });

    const totalKwh = totales.P1 + totales.P2 + totales.P3;
    const totalExcedentes = totales.excedentesP1 + totales.excedentesP2 + totales.excedentesP3;
    const totalAutoconsumo = totales.autoconsumoP1 + totales.autoconsumoP2 + totales.autoconsumoP3;
    const tieneExcedentes = totalExcedentes > 0;
    // Sumar miles de horas en coma flotante deja restos (19.104999999999997 frente a 19,105
    // exacto) y round2 tampoco basta con la suma limpia (311.525 * 100 = 31152.499999999996), asi
    // que se redondeaba al centesimo de kWh inferior (ronda 46). Se pasa a millonesimas de kWh,
    // muy por debajo de la resolucion de cualquier contador, y se redondea la mitad hacia arriba
    // (alejandose de cero) en aritmetica entera.
    const kwh2 = (value) => {
      const micro = Math.round(Number(value) * 1e6);
      if (!Number.isFinite(micro)) return 0;
      const centesimas = Math.floor((Math.abs(micro) + 5000) / 10000);
      return (micro < 0 ? -centesimas : centesimas) / 100;
    };
    const formatPercent = (value) => {
      if (totalKwh <= 0) return '0,0';
      return round2(value / totalKwh * 100).toFixed(1).replace('.', ',');
    };

    return {
      ok: true,
      punta: kwh2(totales.P1).toFixed(2).replace('.', ','),
      llano: kwh2(totales.P2).toFixed(2).replace('.', ','),
      valle: kwh2(totales.P3).toFixed(2).replace('.', ','),
      excedentesPunta: kwh2(totales.excedentesP1).toFixed(2).replace('.', ','),
      excedentesLlano: kwh2(totales.excedentesP2).toFixed(2).replace('.', ','),
      excedentesValle: kwh2(totales.excedentesP3).toFixed(2).replace('.', ','),
      autoconsumoPunta: kwh2(totales.autoconsumoP1).toFixed(2).replace('.', ','),
      autoconsumoLlano: kwh2(totales.autoconsumoP2).toFixed(2).replace('.', ','),
      autoconsumoValle: kwh2(totales.autoconsumoP3).toFixed(2).replace('.', ','),
      dias: diasUnicos.size,
      totalKwh: kwh2(totalKwh).toFixed(2).replace('.', ','),
      totalExcedentes: kwh2(totalExcedentes).toFixed(2).replace('.', ','),
      totalAutoconsumo: kwh2(totalAutoconsumo).toFixed(2).replace('.', ','),
      tieneExcedentes,
      datosReales,
      datosEstimados,
      horasTotales: consumos.length,
      porcentajes: {
        punta: formatPercent(totales.P1),
        llano: formatPercent(totales.P2),
        valle: formatPercent(totales.P3)
      }
    };
  }

  function reclasificarConsumosHorarios(consumos, zonaFiscal) {
    if (!Array.isArray(consumos) || consumos.length === 0) {
      return { ok: false, error: 'No hay curva horaria que reclasificar.' };
    }
    const records = consumos.map((record) => ({
      ...record,
      periodo: getPeriodoHorarioCSV(record.fecha, record.hora, zonaFiscal)
    }));
    return {
      ...clasificarConsumosPorPeriodo(records, { zonaFiscal }),
      records
    };
  }

  function buildCoverageDiscontinuityMessage(resultado) {
    if (!resultado || resultado.isDatadisMonthly) return '';
    const spanDays = Number(resultado.spanDays);
    const daysWithData = Number(resultado.dias);
    if (!Number.isFinite(spanDays) || !Number.isFinite(daysWithData) || spanDays <= daysWithData) return '';

    const start = String(resultado.spanStartYmd || '').trim();
    const end = String(resultado.spanEndYmd || '').trim();
    const range = start && end ? ` (${start} → ${end})` : '';
    return `El archivo abarca ${spanDays} días de calendario${range}, pero contiene lecturas en ${daysWithData} días. ` +
      `LuzFija mantendrá ${daysWithData} días en el campo «Días», que es el valor usado para los cargos diarios. ` +
      'Revisa que el archivo no esté incompleto antes de aplicar los consumos.';
  }

  // ===== PROCESAR ARCHIVOS =====
  const MAX_IMPORT_FILE_SIZE_MB = 10;
  const MAX_IMPORT_FILE_SIZE_BYTES = MAX_IMPORT_FILE_SIZE_MB * 1024 * 1024;

  function formatSizeMb(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.ceil(n / 1024 / 1024);
  }

  function fileSizeLimitResult(file) {
    const size = Number(file?.size);
    if (!Number.isFinite(size) || size <= MAX_IMPORT_FILE_SIZE_BYTES) return null;
    const sizeMB = formatSizeMb(size);
    return {
      ok: false,
      error: `El archivo es demasiado grande (${sizeMB} MB). El tamaño máximo permitido es ${MAX_IMPORT_FILE_SIZE_MB} MB.`
    };
  }

  async function procesarCSVConsumos(file) {
    const sizeError = fileSizeLimitResult(file);
    if (sizeError) return sizeError;
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          const content = e.target.result;
          const parsed = parseCSVConsumos(content);
          let consumos = parsed.records || [];
          if (consumos.length === 0) {
            resolve({
              ok: false,
              error: (buildImportError ? buildImportError('No se encontraron datos válidos en el CSV.') : new Error('No se encontraron datos válidos en el CSV.')).message
            });
            return;
          }

          const spanResult = applySpanValidation(consumos, avisarVertidoPublicado(parsed), {
            isDatadisMonthly: parsed.isDatadisMonthly || false
          });
          if (!spanResult.ok) {
            resolve({ ok: false, error: spanResult.error });
            return;
          }
          consumos = spanResult.consumos;

          const resultado = clasificarConsumosPorPeriodo(consumos);
          if (!resultado.ok) {
            resolve(resultado);
            return;
          }

          resultado.formato = 'CSV';
          resultado.spanDays = spanResult.span?.spanDays || resultado.dias;
          resultado.spanStartYmd = spanResult.span?.startYmd || '';
          resultado.spanEndYmd = spanResult.span?.endYmd || '';

          if (parsed.isDatadisMonthly) {
            // Registros sintéticos: todos en día 1 de cada mes → diasUnicos.size = nº meses.
            // Recalcular con días reales de cada mes calendario.
            const monthKeys = new Set(consumos.map(r => ymLocal(r.fecha)));
            let totalDias = 0;
            monthKeys.forEach(key => {
              const [y, m] = key.split('-').map(Number);
              totalDias += new Date(y, m, 0).getDate();
            });
            resultado.dias = totalDias;
            resultado.consumosHorarios = null; // no hay traza horaria real
            resultado.isDatadisMonthly = true;
          } else {
            // Adjuntar consumos horarios para PVPC por periodo (se guardan globalmente solo al aplicar)
            resultado.consumosHorarios = consumos;
          }

          // Los avisos se pintan dentro de la vista previa (buildImportNoticesHTML).
          resultado.warnings = spanResult.warnings;
          resolve(resultado);
        } catch (error) {
          resolve({ ok: false, error: error?.message || 'Error al procesar el archivo.' });
        }
      };
      reader.onerror = () => resolve({ ok: false, error: 'Error al leer el archivo' });
      reader.readAsText(file);
    });
  }

  async function procesarXLSXConsumos(file) {
    const sizeError = fileSizeLimitResult(file);
    if (sizeError) return sizeError;
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = async (e) => {
        try {
          const buffer = e.target.result;
          const parsed = await parseXLSXConsumos(buffer);
          let consumos = parsed.records || [];
          if (consumos.length === 0) {
            resolve({
              ok: false,
              error: (buildImportError ? buildImportError('No se encontraron datos válidos en el Excel.') : new Error('No se encontraron datos válidos en el Excel.')).message
            });
            return;
          }

          const spanResult = applySpanValidation(consumos, avisarVertidoPublicado(parsed), {
            isDatadisMonthly: parsed.isDatadisMonthly || false
          });
          if (!spanResult.ok) {
            resolve({ ok: false, error: spanResult.error });
            return;
          }
          consumos = spanResult.consumos;

          const resultado = clasificarConsumosPorPeriodo(consumos);
          if (!resultado.ok) {
            resolve(resultado);
            return;
          }

          resultado.formato = 'XLSX';
          resultado.spanDays = spanResult.span?.spanDays || resultado.dias;
          resultado.spanStartYmd = spanResult.span?.startYmd || '';
          resultado.spanEndYmd = spanResult.span?.endYmd || '';

          if (parsed.isDatadisMonthly) {
            const monthKeys = new Set(consumos.map(r => ymLocal(r.fecha)));
            let totalDias = 0;
            monthKeys.forEach(key => {
              const [y, m] = key.split('-').map(Number);
              totalDias += new Date(y, m, 0).getDate();
            });
            resultado.dias = totalDias;
            resultado.consumosHorarios = null;
            resultado.isDatadisMonthly = true;
          } else {
            resultado.consumosHorarios = consumos;
          }

          // Los avisos se pintan dentro de la vista previa (buildImportNoticesHTML).
          resultado.warnings = spanResult.warnings;
          resolve(resultado);
        } catch (error) {
          resolve({ ok: false, error: error?.message || 'Error al procesar el archivo.' });
        }
      };
      reader.onerror = () => resolve({ ok: false, error: 'Error al leer el archivo Excel' });
      reader.readAsArrayBuffer(file);
    });
  }

  // ===== MODAL PREVIEW =====
  // Avisos del parser dentro de la vista previa. Antes se lanzaban como toast justo antes de
  // abrir el modal, y el toast queda debajo del overlay (z-index 10010): el usuario no llegaba
  // a ver ninguno, ni los de filas descartadas ni los de neteo, Wh o cambio de hora (ronda 43,
  // medido en Chrome). Pueden citar cabeceras del archivo: siempre escapados.
  function buildImportNoticesHTML(warnings) {
    const lista = (Array.isArray(warnings) ? warnings : [])
      .map((w) => String(w ?? '').trim())
      .filter(Boolean);
    if (!lista.length) return '';
    const escape = typeof window.LF?.escapeHtml === 'function'
      ? window.LF.escapeHtml
      : (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[c]);
    const items = lista
      .map((w) => `<li style="margin:0 0 4px 0; white-space:pre-line;">${escape(w)}</li>`)
      .join('');
    return `<div id="csvImportNotices" role="note" style="margin-bottom:16px; padding:12px 14px; border:1px solid var(--border); border-radius:10px; background:rgba(99,102,241,.08); color:var(--text); font-size:12px; line-height:1.5;"><strong>Avisos al leer el archivo</strong><ul style="margin:6px 0 0 0; padding-left:18px;">${items}</ul></div>`;
  }

  // Solo una vista previa a la vez: CSV y Datadis pueden terminar casi a la vez y dos modales
  // abiertos se pisan el foco, el bloqueo de scroll y el estado que cada uno aplica.
  let cancelarPreviewAbierta = null;

  function mostrarPreviewCSV(resultado) {
    window.LF = window.LF || {};
    if (cancelarPreviewAbierta) cancelarPreviewAbierta();

    // ⭐ PVPC PERIODO: con curva horaria real, por defecto usa precios del período importado.
    const __prevPvpcPeriodo = window.LF.pvpcPeriodoCSV === true;
    const __hasHourlyCurve = Array.isArray(resultado.consumosHorarios) && resultado.consumosHorarios.length > 0;
    const __pvpcPeriodoDefault = __hasHourlyCurve && !resultado.isDatadisMonthly;
    const __pvpcPeriodoCheckedAttr = __pvpcPeriodoDefault ? 'checked' : '';

    const modal = document.createElement('div');
    modal.className = 'modal-overlay show';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-hidden', 'false');
    modal.setAttribute('aria-labelledby', 'lfCsvPreviewTitle');
    modal.tabIndex = -1;

    // Accesibilidad: restaurar foco + focus trap
    const __csvPrevFocusEl = document.activeElement;
    let __csvFocusTrapCleanup = null;

    const __csvFocusableSelector = [
      'a[href]:not([tabindex="-1"])',
      'button:not([disabled]):not([tabindex="-1"])',
      'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
      'select:not([disabled]):not([tabindex="-1"])',
      'textarea:not([disabled]):not([tabindex="-1"])',
      '[tabindex]:not([tabindex="-1"])'
    ].join(',');

    function __csvIsVisible(node){
      if (!node) return false;
      if (node.hasAttribute('disabled')) return false;
      if (node.getAttribute('aria-hidden') === 'true') return false;
      return !!(node.offsetWidth || node.offsetHeight || node.getClientRects().length);
    }

    function __csvFocusables(){
      return Array.from(modal.querySelectorAll(__csvFocusableSelector)).filter(__csvIsVisible);
    }

    function __csvFocusTrapAttach(){
      if (__csvFocusTrapCleanup) return;
      const onKeyDown = (e) => {
        if (!document.body.contains(modal)) return;
        if (e.key !== 'Tab') return;
        const els = __csvFocusables();
        if (!els.length) return;
        const first = els[0];
        const last = els[els.length - 1];

        if (!modal.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
          return;
        }

        if (e.shiftKey && document.activeElement === first){
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last){
          e.preventDefault();
          first.focus();
        }
      };
      modal.addEventListener('keydown', onKeyDown);
      __csvFocusTrapCleanup = () => {
        modal.removeEventListener('keydown', onKeyDown);
        __csvFocusTrapCleanup = null;
      };
    }

    const isLightMode = document.documentElement.classList.contains('light-mode');

    let __csvLocked = false;
    let __csvLockToken = null;
    let __csvFallbackState = null;

    function __csvLock() {
      if (__csvLocked) return;
      const shared = window.LF?.modalScrollLock;
      if (shared && typeof shared.lock === 'function') {
        __csvLockToken = shared.lock('csv');
      } else {
        const body = document.body;
        const html = document.documentElement;
        __csvFallbackState = {
          scrollTop: Number(body?.scrollTop) || 0,
          bodyOverflow: body?.style?.overflow || '',
          htmlOverflow: html?.style?.overflow || ''
        };
        if (body?.style) body.style.overflow = 'hidden';
        if (html?.style) html.style.overflow = 'hidden';
      }
      __csvLocked = true;
    }

    function __csvUnlock() {
      if (!__csvLocked) return;
      const shared = window.LF?.modalScrollLock;
      if (__csvLockToken && shared && typeof shared.unlock === 'function') {
        shared.unlock(__csvLockToken);
      } else if (__csvFallbackState) {
        if (document.body?.style) document.body.style.overflow = __csvFallbackState.bodyOverflow;
        if (document.documentElement?.style) document.documentElement.style.overflow = __csvFallbackState.htmlOverflow;
        if (document.body) document.body.scrollTop = __csvFallbackState.scrollTop;
      }
      __csvLockToken = null;
      __csvFallbackState = null;
      __csvLocked = false;
    }

    const content = document.createElement('div');
    content.className = 'modal-content card';
    content.style.maxWidth = '520px';

    const discontinuityMessage = buildCoverageDiscontinuityMessage(resultado);
    const discontinuityHTML = discontinuityMessage
      ? `<div id="csvDiscontinuityNotice" role="note" style="margin-bottom:16px; padding:12px 14px; border:1px solid var(--warn); border-radius:10px; background:rgba(245,158,11,.10); color:var(--text); font-size:12px; line-height:1.5;"><strong>⚠️ Cobertura discontinua.</strong> ${window.LF.escapeHtml ? window.LF.escapeHtml(discontinuityMessage) : discontinuityMessage}</div>`
      : '';

    let excedenteHTML = '';
    if (resultado.tieneExcedentes) {
      const excBg = isLightMode ? 'rgba(245, 158, 11, 0.15)' : 'rgba(245, 158, 11, 0.12)';
      const excBorder = isLightMode ? 'rgba(217, 119, 6, 0.4)' : 'rgba(217, 119, 6, 0.3)';
      excedenteHTML = `
        <div style="background: ${excBg}; padding: 16px; border-radius: 12px; margin-top: 16px; border: 1px solid ${excBorder};">
          <div style="font-size: 13px; font-weight: 900; margin-bottom: 12px; color: var(--text); display: flex; align-items: center; gap: 6px;">
            ☀️ Excedentes solares detectados
          </div>
          <div style="display: grid; gap: 8px;">
            <div style="display: flex; justify-content: space-between; align-items: center;">
              <span style="font-size: 12px; color: var(--muted2);">Total excedentes</span>
              <span style="font-size: 14px; font-weight: 700; color: var(--warn-text);">${resultado.totalExcedentes} kWh</span>
            </div>
            <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; padding-top: 8px; border-top: 1px solid var(--border);">
              <div><div style="font-size: 10px; color: var(--muted2); margin-bottom: 2px;">Punta</div><div style="font-size: 12px; font-weight: 700; color: var(--text);">${resultado.excedentesPunta} kWh</div></div>
              <div><div style="font-size: 10px; color: var(--muted2); margin-bottom: 2px;">Llano</div><div style="font-size: 12px; font-weight: 700; color: var(--text);">${resultado.excedentesLlano} kWh</div></div>
              <div><div style="font-size: 10px; color: var(--muted2); margin-bottom: 2px;">Valle</div><div style="font-size: 12px; font-weight: 700; color: var(--text);">${resultado.excedentesValle} kWh</div></div>
            </div>
            ${resultado.totalAutoconsumo !== '0,00' ? `
            <div style="padding-top: 8px; border-top: 1px solid var(--border);">
              <div style="display: flex; justify-content: space-between; align-items: center;">
                <span style="font-size: 11px; color: var(--muted2);">Autoconsumo directo</span>
                <span style="font-size: 13px; font-weight: 600; color: var(--text);">${resultado.totalAutoconsumo} kWh</span>
              </div>
            </div>
            ` : ''}
          </div>
          <label style="display: flex; align-items: center; gap: 8px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border); cursor: pointer;">
            <input type="checkbox" id="csvAplicarExcedentes" checked style="cursor: pointer; width: 18px; height: 18px;">
            <span style="font-size: 13px; color: var(--text); font-weight: 600;">☀️ Incluir excedentes en el cálculo</span>
          </label>
          <div style="margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border); font-size: 12px; color: var(--muted); line-height: 1.5;">
            ${resultado.formato === 'Datadis'
              ? '💡 Para la simulación mes a mes, el <a href="/comparador-tarifas-solares.html" style="color: var(--warn-text); font-weight: 700;">Simulador Solar</a> también importa desde Datadis (tus 12 últimos meses completos). Es la herramienta recomendada para autoconsumo.'
              : '💡 Con este mismo archivo puedes hacer la simulación mes a mes en el <a href="/comparador-tarifas-solares.html" style="color: var(--warn-text); font-weight: 700;">Simulador Solar</a>, la herramienta recomendada para autoconsumo.'}
          </div>
        </div>
      `;
    }

    // El titulo reserva el hueco de la X (absoluta, 14 px + 40 px) y se alinea con ella: sin
    // eso la X pisaba el recuadro de avisos. La etiqueta "Hora a hora" puede bajar de linea:
    // a 360 px se cortaba por la derecha (medido el 12/11/2026).
    content.innerHTML = `
      <button class="modal-x" id="btnCerrarCSVX" type="button" aria-label="Cerrar">✕</button>
      <h3 id="lfCsvPreviewTitle" style="margin: 14px 0 16px 0; padding-right: 52px; min-height: 40px; display: flex; align-items: center; font-size: 18px; font-weight: 900; color: var(--text);">
        📊 Consumos detectados${resultado.tieneExcedentes ? ' ☀️' : ''}
      </h3>
      ${discontinuityHTML}
      ${buildImportNoticesHTML(resultado.warnings)}
      <div style="background: ${isLightMode ? 'rgba(15, 23, 42, 0.06)' : 'rgba(255, 255, 255, 0.06)'}; padding: 16px; border-radius: 12px; margin-bottom: 16px; border: 1px solid var(--border);">
        <div style="display: grid; gap: 12px;">
          <div>
            <div style="font-size: 12px; color: var(--muted); margin-bottom: 4px;">Periodo analizado</div>
            <div style="font-size: 16px; font-weight: 700; color: var(--text);">${resultado.dias} días (${resultado.formato})</div>
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; padding-top: 12px; border-top: 1px solid var(--border);">
            <div><div style="font-size: 11px; color: var(--muted); margin-bottom: 4px;">Punta</div><div style="font-size: 14px; font-weight: 700; color: var(--text);">${resultado.punta} kWh</div><div style="font-size: 10px; color: var(--muted);">${resultado.porcentajes.punta}%</div></div>
            <div><div style="font-size: 11px; color: var(--muted); margin-bottom: 4px;">Llano</div><div style="font-size: 14px; font-weight: 700; color: var(--text);">${resultado.llano} kWh</div><div style="font-size: 10px; color: var(--muted);">${resultado.porcentajes.llano}%</div></div>
            <div><div style="font-size: 11px; color: var(--muted); margin-bottom: 4px;">Valle</div><div style="font-size: 14px; font-weight: 700; color: var(--text);">${resultado.valle} kWh</div><div style="font-size: 10px; color: var(--muted);">${resultado.porcentajes.valle}%</div></div>
          </div>
          <div style="padding-top: 12px; border-top: 1px solid var(--border);">
            <div style="display: flex; justify-content: space-between; align-items: center;">
              <span style="font-size: 12px; color: var(--muted);">Total consumo</span>
              <span style="font-size: 15px; font-weight: 700; color: var(--text);">${resultado.totalKwh} kWh</span>
            </div>
          </div>
          ${(resultado.datosReales + resultado.datosEstimados) > 0 ? `<div style="font-size: 10px; color: var(--muted); padding-top: 8px; border-top: 1px solid var(--border);">
            ${resultado.datosReales} lecturas reales • ${resultado.datosEstimados} estimadas${(resultado.horasTotales - resultado.datosReales - resultado.datosEstimados) > 0 ? ` • ${resultado.horasTotales - resultado.datosReales - resultado.datosEstimados} sin indicar` : ''}
          </div>` : ''}
        </div>
      </div>
      ${excedenteHTML}

      <div style="margin-top: 16px; padding: 14px 16px; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 10px; ${resultado.isDatadisMonthly ? 'opacity: 0.5;' : ''}">
        <label style="display: flex; flex-wrap: wrap; align-items: center; gap: 10px; ${resultado.isDatadisMonthly ? 'cursor: not-allowed;' : 'cursor: pointer;'} user-select: none;">
          <input type="checkbox" id="csvPvpcPeriodo" ${__pvpcPeriodoCheckedAttr} ${resultado.isDatadisMonthly ? 'disabled' : ''} style="${resultado.isDatadisMonthly ? 'cursor: not-allowed;' : 'cursor: pointer;'} width: 18px; height: 18px; accent-color: #6366f1;">
          <span style="font-size: 14px; color: var(--text); font-weight: 600; flex: 1;">📅 PVPC con precios del período</span>
          <span style="font-size: 11px; color: var(--muted); background: rgba(99, 102, 241, 0.15); padding: 3px 8px; border-radius: 4px; font-weight: 600; white-space: nowrap;">Hora a hora</span>
        </label>
        <p style="margin: 8px 0 0 28px; font-size: 12px; color: var(--muted); line-height: 1.4;">
          ${resultado.isDatadisMonthly
            ? 'Solo disponible con datos horarios. Con datos mensuales, el PVPC se calcula con su precio medio de los últimos días cerrados hasta ayer, tantos como los «Días de facturación». Con un año, es la media del último año, no el precio de hoy.'
            : '<strong>Marcada:</strong> precios PVPC de las fechas de tu fichero, hora a hora. Sirve para ver cuánto te habría costado la energía en esas fechas; la parte fija y los impuestos, con los valores actuales. Si faltan precios, se estiman esas horas o se usan medias de esas fechas para todo el consumo; el resultado indica qué método se ha usado. Si no hay datos ni para esas medias, el PVPC no se calcula.<br><strong>Desmarcada:</strong> precio medio PVPC de los últimos días cerrados hasta ayer, tantos como días con lecturas tenga tu fichero. Con un año de datos, es la media del último año, no el precio de hoy. Útil si tu fichero es antiguo.'}
        </p>
      </div>

      <div style="margin-top: 20px;">
        <button id="btnAplicarCSV" class="btn primary" type="button" style="width: 100%;"><span id="btnAplicarTexto">✓ Aplicar consumos</span></button>
      </div>
    `;

    modal.appendChild(content);
    document.body.appendChild(modal);
    __csvLock();

    // Activar focus trap y llevar foco dentro del modal
    __csvFocusTrapAttach();

    const btnCerrarX = content.querySelector('#btnCerrarCSVX');
    let __csvCloseOnEsc = null;
    let __csvCloseOnBackdrop = null;

    const closeCSVModal = () => {
      if (cancelarPreviewAbierta === cancelCSVModal) cancelarPreviewAbierta = null;
      if (__csvCloseOnEsc) document.removeEventListener('keydown', __csvCloseOnEsc);
      if (__csvCloseOnBackdrop) modal.removeEventListener('click', __csvCloseOnBackdrop);
      if (typeof __csvFocusTrapCleanup === 'function') __csvFocusTrapCleanup();
      __csvUnlock();
      modal.remove();

      // Restaurar foco al elemento previo
      if (__csvPrevFocusEl && __csvPrevFocusEl.focus) {
        __csvPrevFocusEl.focus();
      }
    };

    // Cerrar sin aplicar (X/Escape/backdrop) => no cambia el estado PVPC del periodo
    const cancelCSVModal = () => {
      window.LF = window.LF || {};
      window.LF.pvpcPeriodoCSV = __prevPvpcPeriodo;
      closeCSVModal();
    };


    cancelarPreviewAbierta = cancelCSVModal;

    // Cerrar con X (sin aplicar)
    btnCerrarX?.addEventListener('click', cancelCSVModal);

    // Foco inicial (botón cerrar)
    setTimeout(() => {
      const target = btnCerrarX || content.querySelector('#btnAplicarCSV') || modal;
      target?.focus?.();
    }, 0);

    const btnAplicar = content.querySelector('#btnAplicarCSV');
    const btnAplicarTexto = content.querySelector('#btnAplicarTexto');

    if (resultado.tieneExcedentes) {
      const checkboxExcedentes = content.querySelector('#csvAplicarExcedentes');
      if (checkboxExcedentes && btnAplicarTexto) {
        btnAplicarTexto.textContent = checkboxExcedentes.checked ? '✓ Aplicar con excedentes' : '✓ Aplicar solo consumos';
        checkboxExcedentes.addEventListener('change', () => {
          btnAplicarTexto.textContent = checkboxExcedentes.checked ? '✓ Aplicar con excedentes' : '✓ Aplicar solo consumos';
        });
      }
    }

    if (btnAplicar) {
      btnAplicar.addEventListener('click', () => {
        const diasInput = document.getElementById('dias');
        const puntaInput = document.getElementById('cPunta');
        const llanoInput = document.getElementById('cLlano');
        const valleInput = document.getElementById('cValle');

        if (diasInput) diasInput.value = resultado.dias;
        if (puntaInput) { puntaInput.value = resultado.punta; puntaInput.dispatchEvent(new Event('input', { bubbles: true })); }
        if (llanoInput) { llanoInput.value = resultado.llano; llanoInput.dispatchEvent(new Event('input', { bubbles: true })); }
        if (valleInput) { valleInput.value = resultado.valle; valleInput.dispatchEvent(new Event('input', { bubbles: true })); }

        // Importacion directa desde Datadis: el contrato aporta la potencia contratada.
        const potencia = resultado.potenciaContratada;
        if (potencia && Number.isFinite(potencia.p1) && Number.isFinite(potencia.p2)) {
          [['p1', potencia.p1], ['p2', potencia.p2]].forEach(([id, kw]) => {
            const campo = document.getElementById(id);
            if (!campo) return;
            campo.value = String(kw).replace('.', ',');
            campo.dispatchEvent(new Event('input', { bubbles: true }));
          });
        }

        const solarCheckbox = document.getElementById('solarOn');
        let debeAplicarExcedentes = false;
        if (resultado.tieneExcedentes) {
          const checkboxExcedentes = content.querySelector('#csvAplicarExcedentes');
          debeAplicarExcedentes = checkboxExcedentes ? checkboxExcedentes.checked : false;
        }

        if (debeAplicarExcedentes) {
          if (solarCheckbox && !solarCheckbox.checked) {
            solarCheckbox.checked = true;
            solarCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
          }
          setTimeout(() => {
            const exTotalInput = document.getElementById('exTotal');
            if (exTotalInput) {
              exTotalInput.value = resultado.totalExcedentes;
              exTotalInput.dispatchEvent(new Event('input', { bubbles: true }));
              setTimeout(() => { if (typeof updateKwhHint === 'function') updateKwhHint(); }, 50);
            }
          }, 100);
        } else {
          if (solarCheckbox && solarCheckbox.checked) {
            solarCheckbox.checked = false;
            solarCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
          }
          setTimeout(() => {
            const exTotalInput = document.getElementById('exTotal');
            if (exTotalInput) { exTotalInput.value = ''; exTotalInput.dispatchEvent(new Event('input', { bubbles: true })); }
          }, 100);
        }

        // Guardar consumos horarios (solo al aplicar)
        window.LF = window.LF || {};
        const importedCurve = Array.isArray(resultado.consumosHorarios) ? resultado.consumosHorarios : null;
        window.LF.consumosHorarios = importedCurve;
        // Tramo de calendario del archivo, solo para el aviso de compensacion agregada
        // (getDiasAvisoCompensacion); los cargos diarios siguen con resultado.dias.
        window.LF.csvSpanDays = importedCurve ? (Number(resultado.spanDays) || 0) : 0;
        window.LF.csvConsumosRef = importedCurve
          ? window.LF.buildCsvConsumosRef({
              dias: resultado.dias,
              cPunta: resultado.punta,
              cLlano: resultado.llano,
              cValle: resultado.valle,
              zonaFiscal: window.LF?.getInputValues?.()?.zonaFiscal
            })
          : null;

        // Guardar si el usuario ha elegido los precios del período importado.
        const pvpcPeriodoCheckbox = content.querySelector('#csvPvpcPeriodo');
        window.LF.pvpcPeriodoCSV = importedCurve
          ? (pvpcPeriodoCheckbox ? pvpcPeriodoCheckbox.checked : true)
          : false;

        // Mismo evento y mismo momento; solo cambia la etiqueta si los datos vienen de Datadis, para
        // saber cuanto se usa esa importacion sin enviar nada nuevo (ANALITICA-GOATCOUNTER.md).
        if (resultado.formato === 'Datadis') {
          trackCsvEvent('datadis-import', [
            'home',
            'aplicado',
            debeAplicarExcedentes ? 'consumos-excedentes' : 'consumos',
            window.LF.pvpcPeriodoCSV ? 'pvpc-periodo' : 'pvpc-reciente'
          ], 'Importación de Datadis aplicada en home: ' + (debeAplicarExcedentes ? 'consumos+excedentes' : 'consumos'));
        } else {
          trackCsvEvent('csv-import-aplicado', [
            'home',
            debeAplicarExcedentes ? 'consumos-excedentes' : 'consumos',
            window.LF.pvpcPeriodoCSV ? 'pvpc-periodo' : 'pvpc-reciente'
          ], 'CSV aplicado en home: ' + (debeAplicarExcedentes ? 'consumos+excedentes' : 'consumos'));
        }

        closeCSVModal();

        if (typeof toast === 'function') {
          toast(debeAplicarExcedentes ? '✓ Consumos y excedentes aplicados' : '✓ Consumos aplicados desde ' + resultado.formato);
        }

        try {
          if (typeof updateKwhHint === 'function') updateKwhHint();
          if (typeof validateInputs === 'function') validateInputs();
          if (typeof saveInputs === 'function') saveInputs();
        } catch (e) {}

        try {
          const bvSaldoInput = document.getElementById('bvSaldo');
          if (bvSaldoInput) { bvSaldoInput.value = '0'; bvSaldoInput.dispatchEvent(new Event('input', { bubbles: true })); }
        } catch (e) {}

        setTimeout(async () => {
          const maxWait = 1000;
          const startTime = Date.now();
          let camposListos = false;

          while (Date.now() - startTime < maxWait && !camposListos) {
            const diasOk = document.getElementById('dias')?.value;
            const puntaOk = document.getElementById('cPunta')?.value;
            const llanoOk = document.getElementById('cLlano')?.value;
            const valleOk = document.getElementById('cValle')?.value;

            if (diasOk && puntaOk && llanoOk && valleOk) {
              if (debeAplicarExcedentes) {
                const exTotalOk = document.getElementById('exTotal')?.value;
                if (exTotalOk) camposListos = true;
              } else {
                camposListos = true;
              }
            }
            if (!camposListos) await new Promise(resolve => setTimeout(resolve, 50));
          }

          try {
            if (typeof hideResultsToInitialState === 'function') hideResultsToInitialState();
            if (typeof setStatus === 'function') setStatus('Calculando...', 'loading');
            if (typeof runCalculation === 'function') runCalculation();
          } catch (e) {}
        }, 150);
      });
    }

    __csvCloseOnEsc = (e) => { if (e.key === 'Escape') cancelCSVModal(); };
    document.addEventListener('keydown', __csvCloseOnEsc);

    __csvCloseOnBackdrop = (e) => { if (e.target === modal) cancelCSVModal(); };
    modal.addEventListener('click', __csvCloseOnBackdrop);
  }

  // ===== INIT CSV IMPORTER =====
  function initCSVImporter() {
    try {
      const actionsCenterContainer = document.querySelector('.actions-center');
      if (!actionsCenterContainer) return;

      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = '.csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel';
      fileInput.style.display = 'none';
      fileInput.id = 'csvConsumoInput';

      // El boton viene en el HTML (evita el salto de la barra al arrancar); se crea solo si falta.
      const existente = document.getElementById('btnSubirCSV');
      const btnCSV = existente || document.createElement('button');
      if (!existente) {
        btnCSV.type = 'button';
        btnCSV.className = 'btn';
        btnCSV.id = 'btnSubirCSV';
        btnCSV.innerHTML = '<span>📊</span><span class="btn-text">Importar CSV</span>';
        btnCSV.title = 'Subir consumo horario (CSV/Excel de tu distribuidora)';
      }

      btnCSV.addEventListener('click', () => fileInput.click());

      fileInput.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;

        btnCSV.disabled = true;
        btnCSV.innerHTML = '⏳ Procesando...';
        // Un aviso de un archivo anterior no debe quedarse junto al resultado del nuevo.
        dismissImportError();

        try {
          let resultado;
          const extension = file.name.split('.').pop().toLowerCase();

          if (extension === 'csv') {
            resultado = await procesarCSVConsumos(file);
          } else if (extension === 'xlsx' || extension === 'xls') {
            resultado = await procesarXLSXConsumos(file);
          } else {
            throw new Error('Formato no soportado. Solo CSV y Excel (.xlsx, .xls)');
          }

          if (!resultado.ok) {
            // Privacidad: a analítica solo viaja un código de error normalizado, nunca
            // el mensaje (puede interpolar contenido del archivo del usuario).
            const errorCode = typeof csvErrorCodeForTracking === 'function'
              ? csvErrorCodeForTracking(resultado.error) : 'otro';
            trackCsvEvent('csv-import-error', ['home', trackSafeExt(file.name), errorCode], 'Error al procesar CSV/XLSX en home');
            trackCsvFormatSignature(file, errorCode);
            showImportError(file, resultado.error || 'Error al procesar el archivo', errorCode);
            btnCSV.disabled = false;
            btnCSV.innerHTML = '<span>📊</span><span class="btn-text">Importar CSV</span>';
            fileInput.value = '';
            return;
          }

          trackCsvEvent('csv-import-preview', ['home', trackSafeExt(file.name)], 'Preview CSV/XLSX listo en home');
          mostrarPreviewCSV(resultado);
          btnCSV.disabled = false;
          btnCSV.innerHTML = '<span>📊</span><span class="btn-text">Importar CSV</span>';
          fileInput.value = '';
        } catch (error) {
          const errorCode = typeof csvErrorCodeForTracking === 'function'
            ? csvErrorCodeForTracking(error && error.message) : 'otro';
          trackCsvEvent('csv-import-error', ['home', trackSafeExt(file.name), errorCode], 'Error al procesar CSV/XLSX en home');
          trackCsvFormatSignature(file, errorCode);
          showImportError(file, error.message || 'Error al procesar el archivo', errorCode);
          btnCSV.disabled = false;
          btnCSV.innerHTML = '<span>📊</span><span class="btn-text">Importar CSV</span>';
          fileInput.value = '';
        }
      });

      document.body.appendChild(fileInput);

      if (!existente) {
        const btnSubirFactura = document.getElementById('btnSubirFactura');
        if (btnSubirFactura) {
          btnSubirFactura.after(btnCSV);
        } else {
          actionsCenterContainer.appendChild(btnCSV);
        }
      }
      btnCSV.dataset.lfListo = '1';

      lfDbg('[CSV] Botón de importar CSV añadido');
    } catch (error) {
      lfDbg('[CSV] ERROR CRÍTICO:', error);
    }
  }

  // ===== EXPORTAR =====
  window.LF = window.LF || {};
  Object.assign(window.LF, {
    ensureXLSX,
    initCSVImporter,
    procesarCSVConsumos,
    procesarXLSXConsumos,
    mostrarPreviewCSV,
    reclasificarConsumosHorarios
  });

  window.initCSVImporter = initCSVImporter;
  window.procesarCSVConsumos = procesarCSVConsumos;
  window.procesarXLSXConsumos = procesarXLSXConsumos;

  // Exportar helpers para testing
  // NOTA: Las funciones de utilidad ahora están en window.LF.csvUtils
  window.LF.csvHelpers = {
    getPeriodoHorarioCSV: window.LF.csvUtils?.getPeriodoHorarioCSV,
    getFestivosNacionales: window.LF.csvUtils?.getFestivosNacionales,
    parseCSVConsumos,
    buildCoverageDiscontinuityMessage,
    buildImportNoticesHTML
  };

})();
