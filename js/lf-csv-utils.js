/**
 * @license PolyForm-Shield-1.0.0
 * Required Notice: Copyright (c) 2026 Luis Oscar Soler Bernal / LuzFija.es
 * This software is licensed under the PolyForm Shield License 1.0.0.
 * See the LICENSE file in the repository root for full terms.
 */

// ===== LuzFija: CSV Utilities =====
// Biblioteca común para parsing robusto de archivos CSV de distribuidoras eléctricas
// Funciones puras sin dependencias externas, reutilizables por múltiples importadores

(function() {
  'use strict';

  const DEFAULT_FETCH_TIMEOUT_MS = 15000;
  const MAX_KWH_HORARIOS = 10000;
  // 2.0TD admite hasta 15 kW. El margen evita rechazar picos reales: no bajar de ~16,
  // ni subir a 100 (Excel puede convertir 0,099 kWh de una casa casi vacia en 99).
  const MAX_KWH_HORA_CONSUMO_DECLARADO = 20;
  // La generacion no esta limitada por la potencia contratada de consumo.
  const MAX_KWH_HORA_SOLAR_DECLARADO = 100;

  /**
   * Ejecuta fetch con un deadline finito sin cambiar la política de HTTP/reintentos
   * del consumidor. Si el caller aporta signal, su cancelación también se propaga.
   * @param {RequestInfo|URL} resource - Recurso solicitado
   * @param {RequestInit} options - Opciones nativas de fetch
   * @param {number} timeoutMs - Timeout en milisegundos
   * @returns {Promise<Response>} Respuesta nativa de fetch
   */
  function fetchWithTimeout(resource, options = {}, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS) {
    const init = options && typeof options === 'object' ? options : {};
    const parsedTimeout = Number(timeoutMs);
    const effectiveTimeout = Number.isFinite(parsedTimeout) && parsedTimeout > 0
      ? parsedTimeout
      : DEFAULT_FETCH_TIMEOUT_MS;
    const controller = new AbortController();
    const externalSignal = init.signal;
    let externalAbortHandler = null;

    if (externalSignal && typeof externalSignal.addEventListener === 'function') {
      externalAbortHandler = () => controller.abort();
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', externalAbortHandler, { once: true });
    }

    const timeoutId = setTimeout(() => controller.abort(), effectiveTimeout);
    return Promise.resolve()
      .then(() => fetch(resource, { ...init, signal: controller.signal }))
      .finally(() => {
        clearTimeout(timeoutId);
        if (externalAbortHandler && typeof externalSignal?.removeEventListener === 'function') {
          externalSignal.removeEventListener('abort', externalAbortHandler);
        }
      });
  }

  /**
   * Variante para JSON estático: el deadline cubre también la lectura/parsing del body.
   * `fetch()` puede resolver al recibir headers y dejar `response.json()` pendiente si la
   * respuesta queda cortada a medias; limpiar el timer en ese punto dejaría el loader colgado.
   * Para HTTP no-2xx no se consume el cuerpo: el caller conserva la Response para decidir
   * su política de fallback/reintento.
   * @returns {Promise<{response: Response, data: any}>}
   */
  async function fetchJsonWithTimeout(resource, options = {}, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS) {
    const init = options && typeof options === 'object' ? options : {};
    const parsedTimeout = Number(timeoutMs);
    const effectiveTimeout = Number.isFinite(parsedTimeout) && parsedTimeout > 0
      ? parsedTimeout
      : DEFAULT_FETCH_TIMEOUT_MS;
    const controller = new AbortController();
    const externalSignal = init.signal;
    let externalAbortHandler = null;

    if (externalSignal && typeof externalSignal.addEventListener === 'function') {
      externalAbortHandler = () => controller.abort();
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', externalAbortHandler, { once: true });
    }

    const timeoutId = setTimeout(() => controller.abort(), effectiveTimeout);
    try {
      const response = await fetch(resource, { ...init, signal: controller.signal });
      if (!response || !response.ok) return { response, data: null };
      const data = await response.json();
      return { response, data };
    } finally {
      clearTimeout(timeoutId);
      if (externalAbortHandler && typeof externalSignal?.removeEventListener === 'function') {
        externalSignal.removeEventListener('abort', externalAbortHandler);
      }
    }
  }

  // ===== NORMALIZACIÓN DE VALORES =====

  /**
   * Elimina BOM (Byte Order Mark) UTF-8 y espacios en blanco.
   * Muchas distribuidoras exportan CSV con BOM invisible que rompe el parseo.
   * @param {*} value - Valor a normalizar
   * @returns {string} Valor sin BOM y sin espacios en los extremos
   */
  function stripBomAndTrim(value) {
    return String(value ?? '').replace(/^\uFEFF/, '').trim();
  }

  /**
   * Elimina comillas exteriores (simples o dobles) de un valor.
   * Respeta comillas internas y solo elimina el par exterior.
   * @param {*} value - Valor potencialmente entrecomillado
   * @returns {string} Valor sin comillas exteriores
   */
  function stripOuterQuotes(value) {
    let str = stripBomAndTrim(value);
    if ((str.startsWith('"') && str.endsWith('"')) || (str.startsWith("'") && str.endsWith("'"))) {
      str = str.slice(1, -1).trim();
    }
    return str;
  }

  /**
   * Parsea un número de forma flexible, manejando formatos ES y US.
   * Soporta: "1.234,56" (ES), "1,234.56" (US), "1234.56", "1234,56"
   * E-REDES (Portugal) exporta números entrecomillados con coma decimal.
   * @param {*} value - Valor a parsear
   * @returns {number} Número parseado o NaN si inválido
   */
  function parseNumberFlexibleCSV(value) {
    const raw = stripOuterQuotes(value);
    if (!raw) return NaN;

    const hasComma = raw.includes(',');
    const hasDot = raw.includes('.');
    let norm = raw;

    // Maneja 1.234,56 (ES) y 1,234.56 (US)
    if (hasComma && hasDot) {
      if (raw.lastIndexOf(',') > raw.lastIndexOf('.')) {
        // Formato ES: 1.234,56 -> 1234.56
        norm = raw.replace(/\./g, '').replace(',', '.');
      } else {
        // Formato US: 1,234.56 -> 1234.56
        norm = raw.replace(/,/g, '');
      }
    } else if (hasComma && !hasDot) {
      // Solo coma: asumimos decimal ES
      norm = raw.replace(',', '.');
    }

    return Number(norm);
  }

  // ===== PARSING ROBUSTO DE CSV =====

  /**
   * Parsea una línea CSV respetando campos entrecomillados y comillas escapadas.
   * Implementa un autómata de estados finitos para manejo correcto de:
   * - Campos con comillas: "Nombre, Apellido"
   * - Comillas escapadas: "Valor con ""comillas"" internas"
   * - Separadores dentro de campos entrecomillados
   *
   * @param {string} line - Línea CSV a parsear
   * @param {string} separator - Separador a usar (';' o ',')
   * @returns {string[]} Array de valores parseados
   *
   * @example
   * splitCSVLine('12345;"01/01/2024";1;"1,234";R', ';')
   * // => ['12345', '01/01/2024', '1', '1,234', 'R']
   */
  function splitCSVLine(line, separator) {
    const out = [];
    let cur = '';
    let inQuotes = false;
    const s = String(line ?? '');

    for (let i = 0; i < s.length; i++) {
      const ch = s[i];

      if (ch === '"') {
        if (inQuotes && s[i + 1] === '"') {
          // Comilla escapada: "" dentro de un campo entrecomillado
          cur += '"';
          i++;
          continue;
        }
        // Toggle estado entrecomillado
        inQuotes = !inQuotes;
        continue;
      }

      if (!inQuotes && ch === separator) {
        // Separador fuera de comillas: fin de campo
        out.push(cur);
        cur = '';
        continue;
      }

      // Carácter normal
      cur += ch;
    }

    // Añadir último campo
    out.push(cur);
    return out;
  }

  /**
   * Detecta automáticamente el separador CSV (';' o ',') basándose en la cabecera.
   * Cuenta ocurrencias de cada separador y elige el más frecuente.
   * Evita falsos positivos con decimales usando la cabecera (que no tiene números).
   *
   * @param {string} headerLine - Primera línea del CSV (cabecera)
   * @returns {string} ';' o ',' según el separador detectado
   *
   * @example
   * detectCSVSeparator('CUPS;Fecha;Hora;Consumo') // => ';'
   * detectCSVSeparator('CUPS,Date,Hour,Consumption') // => ','
   */
  function detectCSVSeparator(headerLine) {
    const semi = (headerLine.match(/;/g) || []).length;
    const comma = (headerLine.match(/,/g) || []).length;

    // Si no hay ninguno, asumir punto y coma (formato español estándar)
    if (semi === 0 && comma === 0) return ';';

    return semi >= comma ? ';' : ',';
  }

  // ===== PARSING DE FECHAS =====

  function makeStrictDate(y, mo, d) {
    const dt = new Date(y, mo - 1, d);
    if (
      Number.isNaN(dt.getTime()) ||
      dt.getFullYear() !== y ||
      dt.getMonth() !== mo - 1 ||
      dt.getDate() !== d
    ) {
      return null;
    }
    return dt;
  }

  /**
   * Parsea una fecha de forma flexible aceptando múltiples formatos.
   * Formatos soportados:
   * - dd/mm/yyyy, dd-mm-yyyy (formato español)
   * - yyyy/mm/dd, yyyy-mm-dd (formato ISO)
   * - Objetos Date nativos (pass-through)
   * - Ignora componente hora si existe ("01/01/2024 00:00")
   *
   * @param {*} value - Valor a parsear como fecha
   * @returns {Date|null} Objeto Date o null si inválido
   *
   * @example
   * parseDateFlexible('01/01/2024') // => Date(2024, 0, 1)
   * parseDateFlexible('2024-01-01') // => Date(2024, 0, 1)
   * parseDateFlexible('01/01/2024 00:00') // => Date(2024, 0, 1) (ignora hora)
   */
  function parseDateFlexible(value) {
    // Si ya es un Date válido, retornarlo
    if (value instanceof Date && !isNaN(value.getTime())) return value;

    const str = String(value ?? '').trim();
    if (!str) return null;

    // Ignorar hora si existe (tomar solo la parte de fecha; separa por espacio o T de ISO 8601)
    const firstToken = str.split(/[T\s]/)[0];

    // Formato Datadis mensual: YYYY/MM (sin día; devuelve día 1 del mes)
    const matchYMOnly = firstToken.match(/^(\d{4})\/(\d{2})$/);
    if (matchYMOnly) {
      return makeStrictDate(Number(matchYMOnly[1]), Number(matchYMOnly[2]), 1);
    }

    // Formato: dd/mm/yyyy o dd-mm-yyyy
    let match = firstToken.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (match) {
      return makeStrictDate(Number(match[3]), Number(match[2]), Number(match[1]));
    }

    // Formato: yyyy/mm/dd o yyyy-mm-dd
    match = firstToken.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
    if (match) {
      return makeStrictDate(Number(match[1]), Number(match[2]), Number(match[3]));
    }

    // Último recurso: Date.parse (depende del navegador)
    const dt = new Date(firstToken);
    return isNaN(dt.getTime()) ? null : dt;
  }

  /**
   * Parsea un número de forma flexible (alias sin sufijo CSV, para Excel).
   * @param {*} value - Valor a parsear
   * @returns {number} Número parseado o NaN si inválido
   */
  function parseNumberFlexible(value) {
    if (typeof value === 'number') return value;

    const str = String(value ?? '').trim();
    if (!str) return NaN;

    const hasComma = str.includes(',');
    const hasDot = str.includes('.');
    let norm = str;

    if (hasComma && hasDot) {
      if (str.lastIndexOf(',') > str.lastIndexOf('.')) {
        norm = str.replace(/\./g, '').replace(',', '.');
      } else {
        norm = str.replace(/,/g, '');
      }
    } else if (hasComma && !hasDot) {
      norm = str.replace(',', '.');
    }

    return Number(norm);
  }

  // ===== NORMALIZACIÓN DE CABECERAS Y COLUMNAS =====

  // CATALOGO DE FORMATOS. Cada formato nuevo que llegue por el aviso de importacion fallida
  // (lf-csv-report.js) se registra aqui al anadir su alias o regla, junto al test que lo cubre:
  // origen (distribuidora o comercializadora), tipo (lectura real o curva de facturacion),
  // cabecera exacta y particularidades. Los alias anteriores a esta convencion no tienen
  // procedencia documentada: no la inventes, anotala cuando aparezca un fichero real.
  //
  //   UFD (distribuidora)        EHCR/EHEX en kWh.         Ver SIMULADOR-BV.md.
  //   Datadis mensual (CSV de consumos, muestra del aviso del 26/11/2026):
  //     CUPS;Fecha;Valle;Llano;Punta;Energia_vertida_kWh;Energia_generada_kWh;Energia_autoconsumida_kWh;Consumo_Anual
  //     Fecha YYYY/MM, coma decimal, meses con tramos vacíos y columnas solares enteras vacías.
  //     isDatadisMonthlyFormat(); tests/csv-parsing.test.js.
  //   Visalia (comercializadora) date;hour;kwh.             tests/csv-parsing.test.js.
  //   UFD (Naturgy) CUPS;Fecha;Hora;Consumo;Metodo_obtencion. tests/csv-parsing.test.js.
  //   Anell (distribuidora, e-anell.cat; 06/11/2026, el usuario marco "Otra distribuidora"):
  //     CUPS;Fecha;Hora;Minuto;ActivaEntrante;ActivaSaliente;R1;R2;R3;R4. Fecha dd/mm/aaaa,
  //     hora 1-24 con Minuto 0, decimal con coma, kWh sin unidad en la cabecera; R1-R4 son
  //     reactiva por cuadrantes y no se usan. tests/csv-parsing.test.js.
  //   e-distribucion (Endesa, cuenta real, 08/12/2026): solo CSV, kWh con coma y 1-3 decimales.
  //     CUPS;Fecha;Hora;AE_kWh;REAL/ESTIMADO, o CUPS;Fecha;Hora;AE_kWh;AS_KWh;AE_AUTOCONS_kWh;REAL/ESTIMADO.
  //   RECHAZADO a proposito: CSV con unidad kWh estropeado por Excel (coma leida como miles).
  //     Puede mezclar 372 con 0,47: dividir toda la columna corromperia parte de las lecturas.
  //     tests/csv-hardening.test.js (Curvas con kWh declarados).
  //   e-distribucion (Endesa) en CATALAN (18/11/2026, "..._dades horàries_CCH_CONS.csv"):
  //     CUPS;Data;Hora;AE_kWh;LECTURA REAL/ESTIMADA. Igual que el castellano salvo "Data" (fecha)
  //     y "LECTURA REAL/ESTIMADA" (R/E); fecha dd/mm/aaaa, hora 1-24, decimal con coma.
  //     tests/csv-parsing.test.js.
  //   Datadis horario con la hora etiquetada por su FINAL en reloj local (06/11/2026): el dia
  //     que se retrasa el reloj repite 02:00 (no 03:00) y el de marzo salta 02:00 (no 03:00).
  //     Convive con la convencion de 2025 (inicio + 1). detectCnmcEndMarkDates().
  //   RECHAZADO a proposito: UFD (Naturgy) "consumptions.xlsx" (27/10/2026), Fecha;Hora;Consumo
  //   kWh con solo 4 fechas repetidas en ~34.000 filas y 4 perfiles diarios: no es curva real.
  //   El error lo dice (contarReinicioHorasMismaFecha); no se importa ni se "arregla".
  //   RECHAZADO a proposito: Naturgy (comercializadora) listado de FACTURAS en XLSX (18/11/2026,
  //   simulador solar): hoja "sheet", una fila por factura, 76 columnas (Numero_factura;
  //   Fecha_emision;Fecha_cargo;Periodo_consumo;...;consumo_p1_kWh;...;valoracion_excedentes_kWh).
  //   Mezcla anulaciones y refacturas del mismo periodo y filas sin periodo: no es un fichero de
  //   consumo. Cae en cabecera-no-detectada; al usuario se le remite a la tabla manual o a Datadis.
  //   UFD (Naturgy) "consumptions.xlsx" MENSUAL (14/11/2026, implementado sin el fichero, desde
  //     la cabecera y la muestra del aviso): hoja consumptions, CUPS;Fecha (MM/AAAA);Consumo (kWh);
  //     P1 (kWh);P2 (kWh);P3 (kWh);Metodo de obtencion ("Estimado" en la muestra). Un mes por
  //     fila, sin excedentes. isMonthlyPeriodColumnsFormat(); tests/csv-ufd-mensual.test.js.
  //   i-DE "consumo_electricidad.csv" (02/12/2026, archivo confirmado):
  //     mes;potencia_punta_kW;potencia_valle_kW;consumo_punta_kWh;consumo_llano_kWh;consumo_valle_kWh
  //     Mes YYYY-MM, filas sin ordenar, potencia sin usar y sin excedentes. tests/csv-parsing.test.js.
  const HEADER_ALIASES = {
    fecha: [
      'fecha', 'date', 'dia', 'fecha_lectura', 'fecha_consumo', 'dia_lectura',
      // e-distribucion en catalan (18/11/2026): CUPS;Data;Hora;AE_kWh;LECTURA REAL/ESTIMADA.
      'data'
    ],
    // Solo alias INEQUIVOCOS de hora. Los nombres que pueden significar tanto la hora
    // del dia como el periodo tarifario viven en HORA_PERIODO_AMBIGUOUS y se clasifican
    // mirando sus valores, no su nombre (ver classifyHourPeriodColumns).
    hora: [
      'hora', 'hour', 'hora_intervalo'
    ],
    fechaHora: [
      'fecha_hora', 'fechahora', 'fecha_y_hora', 'fecha_hora_lectura', 'fecha_hora_consumo',
      'fecha_hora_inicio', 'fecha_hora_fin', 'fecha_horaria', 'timestamp', 'datetime'
    ],
    importacion: [
      'ae_kwh', 'consumo_kwh', 'energia_consumida_kwh', 'energia_consumo_kwh',
      'import_kwh', 'importacion_kwh', 'energia_importada_kwh', 'consumo_wh',
      'energia_consumida_wh', 'energia_consumo_wh', 'consumo_energia_kwh', 'consumo_energia_wh',
      // UFD (España): EHCR (kWh) = energía horaria consumida / importación
      'ehcr_kwh', 'ehcr',
      // Visalia (comercializadora, no distribuidora): "invoice-load-profile-*.csv" del apartado
      // facturas de su web. date;hour;kwh, hora 1-24, decimal con coma, sin CUPS. Es una curva
      // de FACTURACION: los totales por periodo salen redondos (24/10/2026: 72/56/103 kWh en
      // 30 dias), asi que no se espera que cuadre hora a hora con una lectura del contador.
      'kwh',
      // UFD (Naturgy, distribuidora): CUPS;Fecha;Hora;Consumo;Metodo_obtencion, fecha dd/mm/aaaa,
      // hora 1-24, decimal con coma, kWh sin unidad en la cabecera (31/10/2026, lectura real "R").
      'consumo',
      // Anell (distribuidora, 06/11/2026): ActivaEntrante = energia activa importada.
      'activa_entrante'
    ],
    exportacion: [
      'as_kwh', 'energia_vertida_kwh', 'vertido_kwh', 'export_kwh', 'exportacion_kwh',
      'inyeccion_kwh', 'energia_exportada_kwh', 'energia_excedente_kwh', 'excedente_kwh',
      'generacion_wh', 'generacion_kwh', 'energia_vertida_wh', 'as_wh',
      // UFD (España): EHEX (kWh) = energía horaria excedentaria / exportación
      'ehex_kwh', 'ehex',
      // Anell (distribuidora, 06/11/2026): ActivaSaliente = energia activa exportada.
      'activa_saliente'
    ],
    autoconsumo: [
      'ae_autocons_kwh', 'energia_autoconsumida_kwh', 'autoconsumo_kwh', 'autoconsumo_wh'
    ],
    realEstimado: [
      'real_estimado', 'metodo_obtencion', 'metodoobtencion', 'real_estimada',
      // e-distribucion en catalan (18/11/2026): "LECTURA REAL/ESTIMADA" con valores R/E.
      'lectura_real_estimada'
    ],
    // Solo alias INEQUIVOCOS de periodo tarifario.
    periodo: [
      'periodo_tarifario', 'periodo_tarifa'
    ],
    invVer: [
      'inv_ver', 'invver', 'invierno_verano'
    ],
    // Columna de minutos separada de la hora (06/11/2026: Hora;Minuto con Minuto 0). Solo sirve
    // para diagnosticar una curva cuartohoraria: la hora se sigue tomando de la columna Hora.
    minuto: [
      'minuto', 'minutos', 'minute'
    ]
  };

  // Nombres que en la practica designan tanto la hora del dia (1..24) como el periodo
  // tarifario (P1/P2/P3). Antes estaban todos en HEADER_ALIASES.hora, lo que provocaba
  // dos fallos: un fichero con "Hora" Y "Periodo" se rechazaba por ambiguedad, y un
  // fichero con solo "Periodo" con valores P1/P2/P3 se importaba fabricando las horas
  // 1, 2 y 3 (extractHourNumber extrae el digito de "P1").
  const HORA_PERIODO_AMBIGUOUS = [
    'periodo', 'period', 'periodo_horario', 'tramo', 'intervalo'
  ];

  // Terminos que delatan una columna de energia solar (excedentes, vertido, generacion).
  // Se usan para el centinela de columnas sin mapear, nunca para mapear automaticamente:
  // ninguno de ellos indica por si mismo direccion ni unidad.
  // Direccionales FUERTES: por si solos ya designan energia que sale de la instalacion.
  const SOLAR_STRONG_TOKENS = [
    'vertid', 'excedent', 'inyec', 'injec', 'volcad', 'feed_in'
  ];

  // Indicadores de GENERACION: aparecen tambien en columnas que no son energia
  // ('id_generador', 'numero_de_generadores', 'rendimiento_generador', 'producto'...),
  // asi que exigen ademas un marcador de energia en el mismo nombre. Generacion no
  // equivale a vertido: si ya hay una exportacion mapeada, estas columnas son auxiliares.
  // Se usa el lexema 'genera' y no 'generac' porque este ultimo no casa con
  // 'energia_generada_kwh', que es un nombre real de Datadis.
  const SOLAR_GENERATION_TOKENS = ['genera', 'produc'];

  // Formas de exportacion que, como TOKEN COMPLETO, si expresan direccion aunque la
  // cabecera no declare unidad. Esto conserva cabeceras reales como "Exportacion total"
  // sin volver a aceptar metadatos como "Export when".
  const SOLAR_EXPORT_DIRECTION_TOKENS = [
    'exportacion', 'exportaciones',
    'exportado', 'exportada', 'exportados', 'exportadas',
    'exported'
  ];

  // Contexto energetico. Se compara por TOKEN COMPLETO (el nombre normalizado se parte por
  // '_'), no por subcadena: con subcadena, 'wh' casaba dentro de 'wholesale' y de 'when',
  // y disparaba el centinela con 'producto_wholesale' o 'export_when'.
  // NO incluye 'kw': es potencia, no energia ('capacidad_generador_kw' no es una columna
  // de excedentes). Incluye 'energy' para cabeceras en ingles.
  const SOLAR_ENERGY_CONTEXT_TOKENS = ['kwh', 'wh', 'energia', 'energy'];

  function hasEnergyContext(header) {
    const parts = String(header || '').split('_');
    return parts.some(part => SOLAR_ENERGY_CONTEXT_TOKENS.includes(part));
  }

  function hasExplicitExportDirection(header) {
    const parts = String(header || '').split('_').filter(Boolean);
    if (parts.some(part => SOLAR_EXPORT_DIRECTION_TOKENS.includes(part))) return true;
    // En ingles, "Export total" es direccional; "Export when" no lo es.
    return parts.includes('export') && parts.includes('total');
  }

  // Compuestos del tipo "energia entregada a la red". No se pueden expresar como una sola
  // subcadena: normalizado queda 'energia_entregada_a_la_red', que NO contiene
  // 'entregad_a_red'. Se comprueban en dos componentes: raiz + 'red'.
  const SOLAR_RED_ROOT_TOKENS = ['entregad', 'cedid', 'devuelt'];

  // Terminos de metadato que tienen PRECEDENCIA sobre los direccionales: "Potencia de
  // generacion" o "Precio excedentes" casan con un token direccional pero no son energia.
  // Los textuales ('observacion', 'nota'...) evitan que una columna de texto con algun
  // codigo numerico suelto dispare el centinela.
  // OJO: 'id' NO puede estar en esta lista. Como la comparacion es por substring,
  // excluiria 'energia_vertida_kwh' y 'excedentes_vertidos_kwh' ("vertida"/"vertidos"
  // contienen "id") y dejaria el centinela inservible.
  const SOLAR_METADATA_TOKENS = [
    'precio', 'coste', 'tarifa', 'potencia', 'porcentaje', 'coeficiente',
    'tipo', 'codigo', 'estado', 'modalidad',
    'observacion', 'comentario', 'descripcion', 'incidencia', 'nota'
  ];

  // Metadato por TOKEN COMPLETO. Aqui caben terminos cortos o ingleses que serian
  // peligrosos como subcadena: por ejemplo, 'rate' aparece dentro de 'generated'.
  const SOLAR_METADATA_EXACT_TOKENS = [
    'id', 'numero', 'number', 'count', 'fecha', 'date', 'hora', 'time', 'when',
    'price', 'cost', 'rate', 'tariff', 'power', 'percentage', 'coefficient',
    'type', 'code', 'status', 'mode', 'comment', 'comments', 'description',
    'note', 'notes'
  ];

  function isSolarMetadataHeader(header) {
    if (!header) return false;
    const parts = String(header).split('_').filter(Boolean);
    return SOLAR_METADATA_TOKENS.some(token => header.includes(token))
      || parts.some(token => SOLAR_METADATA_EXACT_TOKENS.includes(token));
  }

  // True si la cabecera representa una medida alternativa de EXPORTACION. Esta distincion
  // evita bloquear formatos Datadis validos que incluyen a la vez energia vertida (mapeada)
  // y energia generada (magnitud auxiliar, no otra columna de excedentes).
  function looksLikeSolarExportHeader(header) {
    if (!header || isSolarMetadataHeader(header)) return false;
    if (SOLAR_STRONG_TOKENS.some(token => header.includes(token))) return true;
    if (header.includes('red') && SOLAR_RED_ROOT_TOKENS.some(token => header.includes(token))) return true;
    if (hasExplicitExportDirection(header)) return true;
    return header.includes('export') && hasEnergyContext(header);
  }

  function isSolarExportColumn(header) {
    return HEADER_ALIASES.exportacion.includes(header) || looksLikeSolarExportHeader(header);
  }

  // True si el nombre sugiere cualquier energia solar sin mapear. Cuando no existe una
  // exportacion reconocida, la presencia de generacion/produccion tambien es relevante:
  // indica que el fichero es solar y no debe simularse con excedentes cero en silencio.
  function looksLikeSolarEnergyHeader(header) {
    if (looksLikeSolarExportHeader(header)) return true;
    if (!header || isSolarMetadataHeader(header)) return false;
    return SOLAR_GENERATION_TOKENS.some(token => header.includes(token))
      && hasEnergyContext(header);
  }

  // Subconjunto de cabeceras solares que el parser alternativo del observatorio puede
  // interpretar con seguridad COMO EXCEDENTES. Generacion, inyeccion o energia entregada
  // siguen siendo sospechosas, pero no se convierten automaticamente en exportacion.
  function canFallbackMapSolarAsExport(header) {
    if (!looksLikeSolarEnergyHeader(header)) return false;
    if (header.startsWith('ehex')) return true;
    if (header.includes('excedent') || header.includes('vertid')) return true;
    if (hasExplicitExportDirection(header)) return true;
    return header.includes('export') && hasEnergyContext(header);
  }

  // Mensaje unico del centinela. Vive aqui porque la regla de taxonomia
  // ('columna-solar' en csvErrorCodeForTracking) casa contra su texto, asi que no puede
  // haber dos redacciones distintas repartidas por los consumidores.
  function buildUnmappedSolarError(columns, headersNorm, options = {}) {
    const lista = (columns || []).map(h => `"${h}"`).join(', ');
    const sujeto = (columns || []).length === 1
      ? 'una columna que parece representar'
      : 'columnas que parecen representar';
    return buildHeaderError(
      `El archivo contiene ${sujeto} energía solar (${lista}), pero no se reconoce con seguridad. No se importará como cero.`,
      headersNorm || [],
      options
    );
  }

  const SUPPORT_MESSAGE = [
    'Si tu archivo no se importa, escribe a hola@luzfija.es indicando:',
    '(1) tu distribuidora,',
    '(2) el archivo completo,',
    '(3) y al menos 5 líneas de ejemplo incluyendo cabecera.'
  ].join('\n');

  function normalizeHeaderName(value) {
    let str = stripBomAndTrim(value);
    if (!str) return '';

    // Convertir camelCase a snake_case
    str = str.replace(/([a-z0-9])([A-Z])/g, '$1_$2');

    str = str.toLowerCase();
    str = str.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    str = str.replace(/[^a-z0-9]+/g, '_');
    str = str.replace(/k_?w_?h/g, 'kwh');
    str = str.replace(/_+/g, '_').replace(/^_+|_+$/g, '');

    return str;
  }

  function normalizeHeaders(headers) {
    return (headers || []).map(normalizeHeaderName);
  }

  // ===== DATADIS MENSUAL =====

  // Mes en curso en la hora civil del SUMINISTRO, no en la del navegador: con el navegador en
  // otra zona (de viaje, mal configurado), al acabar el mes un resumen aun abierto en Espana se
  // daba por cerrado y se cobraba entero (30 dias con Europe/Madrid frente a 61 con Asia/Tokyo,
  // revision de Codex del 26/11/2026). Sin zona conocida se usa Canarias, la mas occidental:
  // nunca da por cerrado un mes que siga abierto en alguna zona espanola.
  function currentMonthKeyForSupply(today, zonaFiscal) {
    const zona = zonaFiscal ||
      (typeof window !== 'undefined' && window.LF?.getInputValues?.()?.zonaFiscal) || '';
    const timeZone = !zona || isCanariasFiscalZone(zona) ? 'Atlantic/Canary' : 'Europe/Madrid';
    return formatYmdInTimeZone(today.getTime() / 1000, timeZone).slice(0, 7);
  }

  function isDatadisMonthlyFormat(headersNorm) {
    const set = new Set(headersNorm);
    return set.has('fecha')
      && set.has('valle') && set.has('llano') && set.has('punta')
      && (set.has('energia_vertida_kwh') || set.has('energia_generada_kwh') || set.has('energia_autoconsumida_kwh'));
  }

  function avisoMesesSinFila(seenMonths, currentMonth) {
    // Solo meses cerrados entre los extremos declarados en el archivo.
    const months = [...seenMonths].sort();
    if (months.length < 2) return '';
    let [year, month] = months[0].split('-').map(Number);
    const last = months[months.length - 1];
    const missing = [];
    for (let guard = 0; guard < 1200; guard++) {
      month += 1;
      if (month > 12) { month = 1; year += 1; }
      const key = `${year}-${String(month).padStart(2, '0')}`;
      if (key >= last || key >= currentMonth) break;
      if (!seenMonths.has(key)) missing.push(key);
    }
    return missing.length
      ? `Faltan en el fichero: ${listaMesesTexto(missing)}. ` +
        'Sus días y consumos quedan fuera del cálculo, también la potencia y los demás cargos de esos días.'
      : '';
  }

  function parseDatadisMonthlyRows(rows, options = {}) {
    const headerRowIndex = Number.isFinite(options.headerRowIndex) ? options.headerRowIndex : 0;
    const separator = options.separator || null;
    const parseNumber = options.parseNumber || parseNumberFlexible;
    const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
    const today = options.today instanceof Date && !isNaN(options.today.getTime()) ? options.today : new Date();
    const currentMonthKey = currentMonthKeyForSupply(today, options.zonaFiscal);

    const headerRow = rows[headerRowIndex];
    const headersNorm = normalizeHeaders(headerRow);

    const columna = name => pickUniqueColumn(name, findHeaderMatches(headersNorm, [name]), headersNorm, false, { separator });
    const cupsIdx = columna('cups');
    const fechaIdx = columna('fecha');
    const valleIdx = columna('valle');
    const llanoIdx = columna('llano');
    const puntaIdx = columna('punta');
    const vertidaIdx = columna('energia_vertida_kwh');
    const generadaIdx = columna('energia_generada_kwh');
    const autoIdx = columna('energia_autoconsumida_kwh');

    if ([fechaIdx, valleIdx, llanoIdx, puntaIdx].includes(null)) {
      throw buildHeaderError(
        'Formato Datadis mensual: faltan columnas obligatorias (Fecha, Valle, Llano, Punta).',
        headersNorm, { separator }
      );
    }

    const missingSolar = [
      vertidaIdx === null && 'Energia_vertida_kWh',
      generadaIdx === null && 'Energia_generada_kWh',
      autoIdx === null && 'Energia_autoconsumida_kWh'
    ].filter(Boolean);
    if (missingSolar.length > 0) {
      throw buildHeaderError(
        `Formato Datadis mensual: para validar la generación solar se necesitan las tres columnas ` +
        `(${missingSolar.join(', ')}).`,
        headersNorm, { separator }
      );
    }

    const dataRows = rows.slice(headerRowIndex + 1);
    const camposConsumo = [['Valle', valleIdx], ['Llano', llanoIdx], ['Punta', puntaIdx]];
    const indicesSolar = [vertidaIdx, generadaIdx, autoIdx];
    const columnasSolaresAlternativas = detectUnmappedSolarColumns(headersNorm, { exportIdx: vertidaIdx }, dataRows, { parseNumber })
      .map(c => c.header);
    if (columnasSolaresAlternativas.length && options.unmappedSolarPolicy === 'error') {
      throw buildUnmappedSolarError(columnasSolaresAlternativas, headersNorm, { separator });
    }
    const records = [];
    const seenMonths = new Set();
    const mesesIncompletos = new Set();
    const mesesSinCerrar = [];
    let cupsSuministro = '';
    let primerMesSinSolar = '';
    let tieneDatosSolares = false;

    for (const row of dataRows) {
      if (!row || !Array.isArray(row)) continue;
      if (!row.some(cell => String(cell ?? '').trim() !== '')) continue;

      const fechaRaw = String(row[fechaIdx] ?? '').trim();
      if (!fechaRaw) {
        // La fila tiene contenido en otros campos pero falta la fecha → error
        throw buildHeaderError(
          `Formato Datadis mensual: se encontró una fila con datos pero sin fecha. ` +
          `El formato esperado es YYYY/MM (ej: 2025/01).`,
          headersNorm, { separator }
        );
      }
      const fecha = parseMonthCell(fechaRaw);
      if (!fecha) {
        throw buildHeaderError(
          `Formato Datadis mensual: fecha no reconocida en una fila de datos ("${fechaRaw}"). ` +
          `El formato esperado es YYYY/MM (ej: 2025/01).`,
          headersNorm, { separator }
        );
      }

      const monthKey = `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}`;
      // Antes de omitir filas incompletas: una fila omitida y otra completa del mismo mes
      // tambien es un duplicado, y no se puede elegir en silencio con cual quedarse.
      if (seenMonths.has(monthKey)) {
        throw buildImportError(
          `Hay un mes duplicado en el formato mensual de Datadis (${monthKey}). ` +
          'La importación se ha cancelado; no se ha incorporado ningún dato de este archivo. ' +
          'Revisa el archivo: probablemente se exportó o se pegó dos veces el mismo mes.',
          { headersNorm, separator }
        );
      }
      seenMonths.add(monthKey);

      const cups = cupsIdx === null ? '' : stripOuterQuotes(row[cupsIdx]).toUpperCase();
      if (cups && cupsSuministro && cups !== cupsSuministro) {
        throw buildHeaderError(
          'La columna CUPS contiene varios suministros. Importa un archivo por suministro.',
          headersNorm, { separator }
        );
      }
      if (cups) cupsSuministro = cups;

      // Un resumen mensual no indica cuántos días cubre un mes que todavía no ha terminado.
      if (monthKey >= currentMonthKey) {
        mesesSinCerrar.push(monthKey);
        continue;
      }
      const consumos = camposConsumo.map(([campo, idx]) => {
        const raw = row[idx];
        if (stripOuterQuotes(raw) === '') return null;
        const kwh = parseNumber(raw);
        if (!Number.isFinite(kwh) || kwh < 0) {
          throw buildHeaderError(
            `Error en ${formatMonthYear(monthKey)}: el campo "${campo}" no contiene un número válido ` +
            `(valor: "${raw}").`,
            headersNorm, { separator }
          );
        }
        return kwh;
      });

      // Un mes con algún tramo vacío no aporta sus días ni sus kWh al cálculo.
      if (consumos.includes(null)) {
        mesesIncompletos.add(monthKey);
        continue;
      }
      const [valle, llano, punta] = consumos;
      const solarVacio = indicesSolar.every(idx => stripOuterQuotes(row[idx]) === '');
      if (solarVacio) primerMesSinSolar ||= monthKey;
      else tieneDatosSolares = true;
      const [vert, gen, auto] = solarVacio ? [0, 0, 0] : indicesSolar.map(idx => parseNumber(row[idx]));

      if (!Number.isFinite(vert) || !Number.isFinite(gen) || !Number.isFinite(auto) ||
          vert < 0 || gen < 0 || auto < 0) {
        throw buildHeaderError(
          `Error en ${formatMonthYear(monthKey)}: los campos de generación solar contienen valores no numéricos o negativos ` +
          `(Vertida=${vert}, Generada=${gen}, Autoconsumida=${auto}).`,
          headersNorm, { separator }
        );
      }

      if (Math.abs(gen - (vert + auto)) > 0.05) {
        throw buildHeaderError(
          `Error en ${formatMonthYear(monthKey)}: Energia_generada (${r2(gen)} kWh) ≠ ` +
          `Energia_vertida (${r2(vert)} kWh) + Energia_autoconsumida (${r2(auto)} kWh).\n\n` +
          `Los datos de generación solar son inconsistentes. ` +
          `Descarga el archivo de nuevo o contacta con tu distribuidora.`,
          headersNorm, { separator }
        );
      }
      // esReal null: el mensual de Datadis no dice si el dato es real o estimado, y cada mes son
      // tres tramos sinteticos, no lecturas. Asi la vista previa no cuenta "12 lecturas reales".
      records.push({ fecha, hora: 1,  kwh: r2(valle), excedente: 0,       autoconsumo: 0,       periodo: 'P3', esReal: null });
      records.push({ fecha, hora: 11, kwh: r2(llano), excedente: 0,       autoconsumo: 0,       periodo: 'P2', esReal: null });
      records.push({ fecha, hora: 12, kwh: r2(punta), excedente: r2(vert), autoconsumo: r2(auto), periodo: 'P1', esReal: null });
    }

    if (tieneDatosSolares && primerMesSinSolar) {
      throw buildHeaderError(
        `Error en ${formatMonthYear(primerMesSinSolar)}: las tres celdas de generación solar están vacías ` +
        'y otros meses que se importarían sí traen esos datos.',
        headersNorm, { separator }
      );
    }
    if (records.length === 0) {
      const motivo = mesesSinCerrar.length > 0
        ? ' Descarga meses completos con valores en Valle, Llano y Punta.'
        : ' El archivo debe incluir algún mes con valores en Valle, Llano y Punta.';
      throw buildHeaderError(
        'Formato Datadis mensual: no se encontraron filas de datos válidas.' + motivo,
        headersNorm, { separator }
      );
    }

    const warnings = [];
    if (columnasSolaresAlternativas.length > 0) {
      warnings.push(avisoSolarSinMapear(columnasSolaresAlternativas));
    }
    const mesesOmitidos = [...mesesIncompletos].sort();
    if (mesesOmitidos.length > 0) {
      warnings.push(`Meses omitidos por falta de datos en Valle, Llano o Punta: ${listaMesesTexto(mesesOmitidos)}. ` +
        'Sus días, sus consumos y, si los había, sus excedentes quedan fuera del cálculo, también la potencia y los demás cargos de esos días. ' +
        'Con los tramos vacíos, el fichero no permite saber si faltan datos o si no hubo consumo (por ejemplo, con la vivienda vacía). ' +
        'Para comparar el periodo completo, descarga de Datadis el CSV horario.');
    }
    const avisoHuecos = avisoMesesSinFila(seenMonths, currentMonthKey);
    if (avisoHuecos) warnings.push(avisoHuecos);
    if (mesesSinCerrar.length > 0) {
      warnings.push(`Meses omitidos porque aún no han terminado: ${listaMesesTexto(mesesSinCerrar.sort())}. ` +
        'Sus datos y sus cargos diarios quedan fuera del cálculo.');
    }
    if (!tieneDatosSolares && !columnasSolaresAlternativas.length) {
      // Si la columna de vertido trae algo en meses omitidos, no está vacía: decirlo así.
      // Generación o autoconsumo no son vertido, y un 0 explícito no es energía vertida.
      const vertidoEnOmitidos = dataRows
        .filter(row => Array.isArray(row) && stripOuterQuotes(row[vertidaIdx]) !== '')
        .map(row => parseNumber(row[vertidaIdx]));
      warnings.push(vertidoEnOmitidos.some(kwh => Number.isFinite(kwh) && kwh > 0)
        ? 'Los meses que se importan no traen energía vertida; solo la traen meses que se han omitido. El resultado no incluye su compensación.'
        : vertidoEnOmitidos.length > 0
          ? 'Los meses que se importan no traen datos de energía vertida. El resultado no incluye su compensación.'
          : AVISO_VERTIDO_COLUMNA_VACIA);
    }

    return {
      records,
      warnings,
      hasExcedenteColumn: true,
      hasAutoconsumoColumn: true,
      isDatadisMonthly: true,
      mesesDeclarados: [...seenMonths],
      avisoHuecos
    };
  }

  // ===== RESUMEN MENSUAL CON P1/P2/P3 EN COLUMNAS (UFD, i-DE) =====
  // Comparte con Datadis mensual la representacion de un mes entero por fila, sin traza horaria.
  // Solo con columnas etiquetadas en kWh: un "P1" sin unidad podria ser un importe.
  const MONTHLY_PERIOD_LAYOUTS = [
    { date: 'fecha', periods: ['p1_kwh', 'p2_kwh', 'p3_kwh'] },
    { date: 'mes', periods: ['consumo_punta_kwh', 'consumo_llano_kwh', 'consumo_valle_kwh'] }
  ];

  function getMonthlyPeriodLayout(headersNorm) {
    const layout = MONTHLY_PERIOD_LAYOUTS.find(({ date, periods }) =>
      headersNorm.includes(date) && periods.every(name => headersNorm.includes(name))
    );
    // Con una columna de hora o de fecha-hora es una curva, no un resumen mensual.
    if (!layout || headersNorm.some(h => HEADER_ALIASES.hora.includes(h) || HEADER_ALIASES.fechaHora.includes(h))) return null;
    return layout;
  }

  function isMonthlyPeriodColumnsFormat(headersNorm) {
    return getMonthlyPeriodLayout(headersNorm) !== null;
  }

  // MM/AAAA (el de UFD), AAAA/MM o AAAA-MM; una fecha completa solo si es dia 1 (Excel puede
  // guardar el mes como fecha). Cualquier otro dia delata datos diarios y se rechaza.
  function parseMonthCell(value) {
    const str = String(value ?? '').trim().split(/[T\s]/)[0];
    let m = str.match(/^(\d{1,2})[/-](\d{4})$/);
    if (m) return makeStrictDate(Number(m[2]), Number(m[1]), 1);
    m = str.match(/^(\d{4})[/-](\d{1,2})$/);
    if (m) return makeStrictDate(Number(m[1]), Number(m[2]), 1);
    m = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (m && Number(m[1]) === 1) return makeStrictDate(Number(m[3]), Number(m[2]), 1);
    m = str.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
    if (m && Number(m[3]) === 1) return makeStrictDate(Number(m[1]), Number(m[2]), 1);
    return null;
  }

  function parseMonthlyPeriodColumnsRows(rows, headersNorm, layout, options) {
    const headerRowIndex = Number.isFinite(options.headerRowIndex) ? options.headerRowIndex : 0;
    const separator = options.separator || null;
    const parseNumber = options.parseNumber || parseNumberFlexible;
    const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
    const today = options.today instanceof Date && !isNaN(options.today.getTime()) ? options.today : new Date();
    const currentMonthKey = currentMonthKeyForSupply(today, options.zonaFiscal);

    const fail = (message) => { throw buildHeaderError(message, headersNorm, { separator }); };

    if (['p4_kwh', 'p5_kwh', 'p6_kwh'].some(c => headersNorm.includes(c))) {
      fail('El resumen mensual trae más de tres periodos (P4-P6, tarifa 3.0TD). El comparador calcula tarifas 2.0TD, con P1, P2 y P3.');
    }

    const columna = (label, name, required = true) =>
      pickUniqueColumn(label, findHeaderMatches(headersNorm, [name]), headersNorm, required, { separator });
    const fechaIdx = columna(layout.date, layout.date);
    const periodIndices = layout.periods.map((name, i) => columna(`P${i + 1}`, name));
    const totalIdx = columna('consumo total', 'consumo_kwh', false);
    const metodoIdx = headersNorm.findIndex(h => h === 'metodo_de_obtencion' || HEADER_ALIASES.realEstimado.includes(h));

    const dataRows = rows.slice(headerRowIndex + 1);
    const solarColumns = detectUnmappedSolarColumns(headersNorm, { exportIdx: null }, dataRows, { parseNumber })
      .map(c => c.header);
    if (solarColumns.length && options.unmappedSolarPolicy === 'error') {
      throw buildUnmappedSolarError(solarColumns, headersNorm, { separator });
    }

    const records = [];
    const seenMonths = new Set();
    const monthsInProgress = [];
    const estimatedMonths = [];
    let monthsTotal = 0;

    for (const row of dataRows) {
      if (!row || !Array.isArray(row)) continue;
      if (!row.some(cell => String(cell ?? '').trim() !== '')) continue;

      const fechaRaw = String(row[fechaIdx] ?? '').trim();
      const fecha = parseMonthCell(row[fechaIdx]);
      if (!fecha) {
        fail(`Resumen mensual: fecha no reconocida en una fila de datos ("${fechaRaw}"). ` +
          'Se espera un mes por fila, como 11/2025.');
      }
      const monthKey = `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}`;

      if (seenMonths.has(monthKey)) {
        throw buildImportError(
          `Hay un mes duplicado en el resumen mensual (${formatMonthYear(monthKey)}). ` +
          'La importación se ha cancelado; no se ha incorporado ningún dato de este archivo.',
          { headersNorm, separator }
        );
      }
      seenMonths.add(monthKey);

      const valores = periodIndices.map(idx => parseNumber(row[idx]));
      valores.forEach((v, i) => {
        if (!Number.isFinite(v) || v < 0) {
          const idx = periodIndices[i];
          fail(`Error en ${formatMonthYear(monthKey)}: el campo "P${i + 1}" no contiene un número válido (valor: "${row[idx]}").`);
        }
      });
      const [p1, p2, p3] = valores;

      if (totalIdx !== null) {
        const total = parseNumber(row[totalIdx]);
        if (!Number.isFinite(total) || Math.abs(total - (p1 + p2 + p3)) > 0.05) {
          fail(`Error en ${formatMonthYear(monthKey)}: el consumo total (${row[totalIdx]} kWh) no coincide con ` +
            `P1 + P2 + P3 (${r2(p1 + p2 + p3)} kWh). Descarga el archivo de nuevo.`);
        }
      }

      if (monthKey >= currentMonthKey) {
        monthsInProgress.push(monthKey);
        continue;
      }
      monthsTotal++;

      // El "Estimado" se avisa por meses. esReal queda en null: la vista previa cuenta lecturas
      // por registro y aqui hay tres registros sinteticos por mes ("36 estimadas" en 12 meses).
      if (metodoIdx !== -1 && !isNoDataCellValue(row[metodoIdx])) {
        const estado = String(row[metodoIdx] ?? '').trim().toLowerCase();
        if (estado.startsWith('estimad') || estado === 'e') estimatedMonths.push(monthKey);
      }
      const esReal = null;

      // Mismo reparto sintetico que el Datadis mensual: una fila por periodo, fechada el dia 1.
      records.push({ fecha, hora: 1, kwh: r2(p3), excedente: 0, autoconsumo: 0, periodo: 'P3', esReal });
      records.push({ fecha, hora: 11, kwh: r2(p2), excedente: 0, autoconsumo: 0, periodo: 'P2', esReal });
      records.push({ fecha, hora: 12, kwh: r2(p1), excedente: 0, autoconsumo: 0, periodo: 'P1', esReal });
    }

    if (records.length === 0) {
      fail(monthsInProgress.length
        ? `Resumen mensual: solo trae el mes en curso (${formatMonthYear(monthsInProgress[0])}), que aún no ha terminado. Descarga meses completos.`
        : 'Resumen mensual: no se encontraron filas de datos válidas.');
    }

    const warnings = [];
    if (solarColumns.length) warnings.push(avisoSolarSinMapear(solarColumns));
    const avisoHuecos = avisoMesesSinFila(seenMonths, currentMonthKey);
    if (avisoHuecos) warnings.push(avisoHuecos);
    if (monthsInProgress.length) {
      warnings.push(`Se ha descartado ${monthsInProgress.map(formatMonthYear).join(', ')}: el mes aún no ha terminado ` +
        'y con un resumen mensual no se sabe cuántos días incluye.');
    }
    if (estimatedMonths.length) {
      const todos = estimatedMonths.length === monthsTotal;
      warnings.push(`Tu distribuidora marca como «Estimado» ${todos ? 'todos los meses' : `${estimatedMonths.length} de ${monthsTotal} meses`}` +
        `${todos ? '' : ` (${estimatedMonths.map(formatMonthYear).join(', ')})`}: ese consumo no procede de una lectura real del contador.`);
    }
    warnings.push('Resumen mensual: se cuenta cada mes como completo. Si tu contrato empezó o terminó a mitad de un mes, corrige los días antes de calcular.');

    return {
      records,
      warnings,
      hasExcedenteColumn: false,
      hasAutoconsumoColumn: false,
      isDatadisMonthly: true,
      mesesDeclarados: [...seenMonths],
      avisoHuecos
    };
  }

  function buildHeaderError(message, headersNorm, options = {}) {
    const headersList = headersNorm.length ? headersNorm.join(', ') : '(sin cabeceras)';
    const separatorLabel = options.separator ? `"${options.separator}"` : 'N/A';
    return new Error(
      `${message}\nSeparador detectado: ${separatorLabel}\n` +
      `Cabeceras normalizadas detectadas: ${headersList}\n${SUPPORT_MESSAGE}`
    );
  }

  function buildImportError(message, options = {}) {
    const headersNorm = Array.isArray(options.headersNorm) ? options.headersNorm : [];
    return buildHeaderError(message, headersNorm, { separator: options.separator || null });
  }

  // Techo defensivo antes de sheet_to_json(): un XLSX puede declarar un rango de hoja
  // (!ref) muy superior a sus celdas realmente ocupadas — el navegador confia en ese rango
  // declarado y puede intentar materializar un array acorde a el, consumiendo CPU/memoria
  // desproporcionados con un fichero pequeño en disco. Ningun consumo real (varios años de
  // datos horarios) se acerca a estos limites, generosos a proposito para no rechazar
  // exportaciones legitimas de distribuidoras.
  const MAX_XLSX_ROWS = 150000;
  const MAX_XLSX_CELLS = 2000000;

  function assertXlsxSheetWithinLimits(sheet, XLSXLib) {
    const ref = sheet && sheet['!ref'];
    if (!ref || !XLSXLib || typeof XLSXLib.utils?.decode_range !== 'function') return;
    const range = XLSXLib.utils.decode_range(ref);
    const rows = range.e.r - range.s.r + 1;
    const cols = range.e.c - range.s.c + 1;
    if (rows > MAX_XLSX_ROWS || rows * cols > MAX_XLSX_CELLS) {
      throw buildImportError(
        `La hoja de cálculo declara unas dimensiones excesivas (${rows} filas × ${cols} columnas) para ser un consumo real. Revisa el archivo o exporta un rango más pequeño.`
      );
    }
  }


  // SheetJS no calcula fórmulas: solo puede devolver el valor cacheado que venga dentro del
  // XLSX. Si una fórmula de una columna económica/horaria no trae ese cache, sheet_to_json()
  // omite la celda y el parser compartido podría confundirla con "Sin dato" y convertirla a
  // 0 kWh. Se detecta ANTES del parser económico mirando la celda original de la hoja.
  //
  // El guard es deliberadamente selectivo: una fórmula sin cache en una columna de notas o
  // metadatos no invalida una curva que no usa esa columna. Las fórmulas con resultado cacheado
  // sí se conservan; no intentamos evaluarlas ni confiamos en el texto de la fórmula.
  function __LF_xlsxColumnIndexFromAddress(address) {
    const match = String(address || '').match(/^\$?([A-Z]+)\$?(\d+)$/i);
    if (!match) return null;
    let col = 0;
    const letters = match[1].toUpperCase();
    for (let i = 0; i < letters.length; i++) col = col * 26 + (letters.charCodeAt(i) - 64);
    return { col: col - 1, row: Number(match[2]) - 1 };
  }

  function __LF_relevantXlsxColumns(rows, headerRowIndex, options = {}) {
    const headerRow = Array.isArray(rows?.[headerRowIndex]) ? rows[headerRowIndex] : [];
    const headersNorm = normalizeHeaders(headerRow);
    const relevant = new Set();

    if (options.format === 'matrix' || isHourlyMatrixHeaderRow(headerRow)) {
      const last = matrixHasH25Column(headerRow) ? 25 : 24;
      for (let c = 0; c <= last; c++) relevant.add(c);
      return relevant;
    }

    if (isDatadisMonthlyFormat(headersNorm)) {
      const columnas = [
        'cups', 'fecha', 'valle', 'llano', 'punta',
        'energia_vertida_kwh', 'energia_generada_kwh', 'energia_autoconsumida_kwh'
      ];
      headersNorm.forEach((name, idx) => {
        if (columnas.includes(name) || isSolarExportColumn(name)) relevant.add(idx);
      });
      return relevant;
    }

    const monthlyLayout = getMonthlyPeriodLayout(headersNorm);
    if (monthlyLayout) {
      const columns = [monthlyLayout.date, ...monthlyLayout.periods, 'consumo_kwh'];
      headersNorm.forEach((name, idx) => {
        if (columns.includes(name) || isSolarExportColumn(name)) relevant.add(idx);
      });
      return relevant;
    }

    try {
      const mapping = detectColumnMapping(headersNorm, {
        dataRows: Array.isArray(rows) ? rows.slice(headerRowIndex + 1) : []
      });
      [
        mapping.fechaIdx, mapping.horaIdx, mapping.fechaHoraIdx, mapping.importIdx,
        mapping.exportIdx, mapping.autoconsumoIdx, mapping.realEstimadoIdx,
        mapping.periodoIdx, mapping.invVerIdx
      ].forEach((idx) => {
        if (idx !== null && idx !== undefined) relevant.add(idx);
      });

      // El Observatorio admite un alias solar adicional mediante el centinela compartido.
      // Aunque una fórmula sin cache no aporte una muestra numérica y por eso el centinela no
      // pueda clasificarla por contenido, la cabecera sigue delatando una magnitud solar.
      headersNorm.forEach((header, idx) => {
        if (header && looksLikeSolarEnergyHeader(header)) relevant.add(idx);
      });
    } catch (_) {
      // El parser canónico emitirá después el diagnóstico de cabecera. No sustituimos ese
      // error por uno de fórmulas cuando todavía ni siquiera se sabe qué columnas son datos.
    }

    return relevant;
  }

  function assertRelevantXlsxFormulasResolved(sheet, rows, headerRowIndex, options = {}) {
    if (!sheet || typeof sheet !== 'object' || !Array.isArray(rows)) return;
    const relevant = __LF_relevantXlsxColumns(rows, headerRowIndex, options);
    if (!relevant.size) return;
    const headerRow = Array.isArray(rows[headerRowIndex]) ? rows[headerRowIndex] : [];
    // `rows`, `headerRowIndex` y las columnas relevantes se cuentan desde el inicio del rango
    // (!ref), como las devuelve sheet_to_json; las direcciones de celda son absolutas. Sin restar
    // ese inicio, una hoja que empieza en B2 miraba la columna de al lado: dejaba pasar una formula
    // sin resultado en el consumo, que entraba como 0 kWh, y podia rechazar el fichero por una
    // formula en una columna que no importa (16/09/2026).
    const inicio = __LF_xlsxColumnIndexFromAddress(String(sheet['!ref'] || '').split(':')[0])
      || { col: 0, row: 0 };

    for (const [address, cell] of Object.entries(sheet)) {
      if (!cell || typeof cell !== 'object' || !cell.f) continue;
      const celda = __LF_xlsxColumnIndexFromAddress(address);
      if (!celda) continue;
      const pos = { col: celda.col - inicio.col, row: celda.row - inicio.row };
      if (pos.row <= headerRowIndex || !relevant.has(pos.col)) continue;
      const unresolved = cell.t === 'e' || cell.t === 'z'
        || cell.v === undefined || cell.v === null
        || (typeof cell.v === 'number' && !Number.isFinite(cell.v));
      if (!unresolved) continue;

      const label = stripBomAndTrim(headerRow[pos.col]) || `columna ${pos.col + 1}`;
      // La fila del mensaje es la de Excel, la que el usuario ve en su hoja.
      throw buildImportError(
        `La hoja contiene una fórmula sin resultado calculado en "${label}" (fila ${celda.row + 1}). ` +
        'LuzFija no evalúa fórmulas de Excel: abre el archivo en tu hoja de cálculo, recalcula y guárdalo antes de importarlo.'
      );
    }
  }

  // ===== XLSX: EL VALOR DE LA CELDA, NO SU FORMATO (ronda 39) =====
  // sheet_to_json con raw:false entrega el texto FORMATEADO de cada celda. En las celdas de texto
  // es lo correcto: "1,25" o "01/04/2025" escritos a mano llegan tal cual. En las numericas no,
  // porque el formato es presentacion y SheetJS lo aplica con convencion en-US. Verificado con la
  // libreria real en los tres importadores: una fecha con formato d/m/yy llegaba como "1/4/25" y
  // Date.parse la leia como 4 de enero; "1:00 PM" se importaba como la hora 1; y 1,2349 kWh con
  // formato "0.0" entraba como 1,2 (con "0", como 1). Todo sin aviso. Aqui se conserva la forma de
  // las filas de raw:false y solo se reescriben las celdas numericas desde su valor.
  function excelDateCellText(serial, format, date1904, SSF) {
    if (!Number.isFinite(serial) || serial < 0) return null;
    const dos = (n) => String(n).padStart(2, '0');
    const original = String(format);
    // Tokens fuera de corchetes ([$-es-ES], [h], [mm]) y de literales entre comillas o escapados.
    const tokens = original.replace(/\[[^\]]*\]|"[^"]*"|\\./g, '').toLowerCase();
    const tieneDia = tokens.includes('d');
    const tieneAnyo = tokens.includes('y');
    const tieneHora = tokens.includes('h') || /\[h+\]/i.test(original);
    if (!tieneDia && !tieneAnyo) {
      if (tieneHora) {
        // Solo hora (h:mm, hh:mm:ss, h:mm AM/PM, [h]:mm): fraccion de dia, en reloj de 24 horas.
        // Una celda fecha+hora con formato de solo hora muestra la hora del dia: sin [h] (horas
        // acumuladas) la parte entera del serial son dias, no horas ("1087009:00" se leia como hora 10).
        const acumulada = /\[h+\]/i.test(original);
        const minutosTotales = Math.round(serial * 1440);
        const minutos = acumulada || serial < 1 ? minutosTotales : minutosTotales % 1440;
        return `${dos(Math.floor(minutos / 60))}:${dos(minutos % 60)}`;
      }
      // Sin dia, anho ni hora: "mmm" o "mmmm" son un mes. "mm:ss", "[mm]:ss" o "[ss]" son minutos
      // y segundos, a veces acumulados, y se dejan con el texto de Excel ("60:00", que el parser
      // rechaza). Plegarlos a un reloj daba "01:00", una hora valida aceptada en silencio donde
      // antes habia un rechazo (revision de la ronda 39).
      if (!tokens.includes('m') || tokens.includes('s')) return null;
    }
    const code = SSF.parse_date_code(serial, { date1904: Boolean(date1904) });
    if (!code || !Number.isFinite(code.y)) return null;
    // Sin dia (mmm, mmmm, mmm-yy, yyyy/mm) es un mes: se entrega con la forma del Datadis mensual.
    if (!tieneDia) return `${code.y}/${dos(code.m)}`;
    const fecha = `${dos(code.d)}/${dos(code.m)}/${code.y}`;
    return tokens.includes('h') ? `${fecha} ${dos(code.H)}:${dos(code.M)}` : fecha;
  }

  /**
   * Filas de una hoja XLSX para los parsers de energia, con el valor real de cada celda numerica.
   * Necesita que el libro se haya leido con `cellNF: true` para conocer el formato de la celda.
   * Si la libreria no expone lo necesario (mocks de tests), devuelve lo mismo que raw:false.
   */
  function xlsxRowsFromSheet(sheet, XLSXLib, options = {}) {
    const rows = XLSXLib.utils.sheet_to_json(sheet, { header: 1, raw: false });
    const utils = XLSXLib.utils;
    const SSF = XLSXLib.SSF;
    const ref = sheet && sheet['!ref'];
    if (!Array.isArray(rows) || !ref
      || typeof utils.decode_range !== 'function' || typeof utils.decode_cell !== 'function'
      || typeof SSF?.is_date !== 'function' || typeof SSF?.parse_date_code !== 'function') {
      return rows;
    }
    // raw:false numera las filas desde la primera del rango (incluidas las vacias, como []) y las
    // columnas desde su primera columna: es la misma cuenta que se usa aqui.
    const range = utils.decode_range(ref);
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.charAt(0) === '!' || !cell || cell.t !== 'n') continue;
      if (typeof cell.v !== 'number' || !Number.isFinite(cell.v)) continue;
      const pos = utils.decode_cell(address);
      const row = rows[pos.r - range.s.r];
      const col = pos.c - range.s.c;
      if (!Array.isArray(row) || col < 0) continue;
      const format = typeof cell.z === 'string' ? cell.z : '';
      if (format && SSF.is_date(format)) {
        const texto = excelDateCellText(cell.v, format, options.date1904, SSF);
        if (texto !== null) row[col] = texto;
      } else {
        // Precision completa con punto decimal: parseNumberFlexible lo lee sin ambiguedad.
        row[col] = String(cell.v);
      }
    }
    return rows;
  }

  // Clasifica un mensaje de error de importación en un código estable para analítica.
  // Garantía de privacidad: solo devuelve slugs de esta lista fija, nunca texto del
  // archivo del usuario. Clasifica sobre la primera línea porque buildHeaderError
  // añade a todos los mensajes un sufijo con el separador y las cabeceras detectadas.
  function csvErrorCodeForTracking(message) {
    let firstLine = String(message ?? '').split('\n')[0].toLowerCase();
    try {
      firstLine = firstLine.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    } catch (_) {}

    const rules = [
      ['archivo-grande',       ['demasiado grande']],
      ['excel-dimensiones-excesivas', ['dimensiones excesivas']],
      ['formato-no-soportado', ['formato no soportado']],
      ['sin-archivo',          ['no se ha seleccionado']],
      ['error-lectura',        ['error al leer el archivo', 'no se pudo cargar el parser']],
      ['archivo-vacio',        ['vacio o formato no reconocido', 'vacio o invalido']],
      // Estas dos van ANTES de 'datos-inconsistentes' a proposito: el mensaje del centinela
      // nombra la columna sospechosa y, si esa columna se llama 'energia_generada_kwh',
      // casaria con el fragmento 'energia_generada' de datos-inconsistentes. El diagnostico
      // util es que hay energia solar sin reconocer, no que los datos sean incoherentes.
      ['columna-solar',        ['parece representar energia solar', 'parecen representar energia solar']],
      ['agregado-por-periodo', ['agregado por periodo tarifario']],
      ['datos-inconsistentes', ['energia_generada', 'excedentes simultaneos']],
      // 'dia' sin tilde a proposito: firstLine ya paso por normalize('NFD') + strip de
      // diacriticos (linea 608), pero estos fragmentos de 'rules' NO se normalizan, asi que
      // un fragmento con tilde nunca haria match contra el mensaje ya normalizado.
      // Antes que 'periodo-duplicado': hasta 04/10/2026 una curva cuartohoraria salia con el
      // mensaje y el slug de un periodo duplicado, y en GoatCounter no se podian separar.
      ['datos-subhorarios',    ['varias lecturas dentro de la misma hora']],
      ['kwh-horarios-excesivos', ['dice estar en kwh, pero tiene horas imposibles']],
      ['periodo-duplicado',    ['fecha y hora', 'dia duplicado en la matriz', 'mes duplicado en el formato mensual']],
      ['valor-invalido',       ['no contiene un numero valido', 'valores no numericos', 'fecha no reconocida', 'pero sin fecha']],
      ['columnas',             ['columna']],
      // Antes que el cajon 'cabecera': hasta 25/07/2026 estas dos causas caian en el mismo
      // slug (el mensaje de "la mayoria de filas" contiene "cabecera" Y "separador"), y en
      // GoatCounter no habia forma de distinguir un formato no reconocido de un separador mal
      // detectado. 'cabecera' se conserva como fallback legacy.
      ['filas-invalidas',      ['la mayoria de filas', 'matriz horaria tiene']],
      ['cabecera-no-detectada', ['no se pudo detectar la cabecera', 'no se encontro la fila de cabecera', 'no se encontro una cabecera valida']],
      ['cabecera',             ['cabecera', 'separador']],
      ['rango-fechas',         ['abarca', 'meses distintos', 'recorte a 12 meses', 'datos muy fragmentados', 'historico tiene un hueco']],
      ['sin-datos-validos',    ['datos validos', 'filas de datos validas', 'datos de consumo validos', 'registros validos', 'fechas validas']]
    ];

    for (const [code, fragments] of rules) {
      if (fragments.some(fragment => firstLine.includes(fragment))) return code;
    }
    return 'otro';
  }

  // Extensión segura para analítica: solo valores de una lista fija. Sin allowlist,
  // un nombre de archivo sin punto (split('.').pop() devuelve el nombre entero) o con
  // sufijo arbitrario viajaría como segmento del path del evento.
  function safeFileExtensionForTracking(fileName) {
    const parts = String(fileName ?? '').split('.');
    const ext = parts.length > 1 ? parts.pop().trim().toLowerCase() : '';
    return ['csv', 'xlsx', 'xls'].includes(ext) ? ext : 'desconocido';
  }

  // ===== FIRMA DE FORMATO PARA ANALITICA =====
  // Cuando un fichero no se reconoce, `csv-import-error/*/cabecera-no-detectada` dice QUE paso
  // pero no con QUE formato, y sin el fichero no hay forma de anadir soporte. La firma describe
  // la forma del fichero solo con categorias de listas cerradas: tipo de contenido, separador,
  // tramo de columnas, formato de fecha y que palabras clave de una lista fija aparecen en las
  // primeras filas. Nunca viaja texto, numeros, nombres de columna ni valores del fichero: una
  // cabecera desconocida solo se manifiesta como ausencia de tokens.
  const FORMAT_SIGNATURE_ERROR_CODES = new Set([
    'cabecera-no-detectada', 'cabecera', 'filas-invalidas', 'columnas',
    'formato-no-soportado', 'archivo-vacio'
  ]);
  const FORMAT_SIGNATURE_MAX_BYTES = 65536;
  const FORMAT_SIGNATURE_MAX_LINES = 30;
  // Orden fijo: el segmento de tokens se construye siempre en este orden.
  const FORMAT_SIGNATURE_TOKENS = [
    ['fe', (c) => /(^|_)(fecha|date)(_|$)/.test(c) || c === 'dia' || c === 'fechahora'],
    ['ho', (c) => /(^|_)(hora|hour|horas)(_|$)/.test(c) || c === 'fechahora'],
    ['co', (c) => c.includes('consum')],
    ['kw', (c) => c.includes('kwh')],
    ['wh', (c) => /(^|_)wh(_|$)/.test(c)],
    ['ae', (c) => /^(ae|ai)(_|$)/.test(c)],
    ['as', (c) => /^as(_|$)/.test(c)],
    ['cu', (c) => c.includes('cups')],
    ['pe', (c) => c.includes('periodo') || c === 'period'],
    ['en', (c) => c.includes('energia') || c.includes('energy')],
    ['ex', (c) => /excedent|vertid|vertido|export|inyecc|ehex/.test(c)],
    ['ge', (c) => /generac|generad|produc|solar/.test(c)],
    ['ra', (c) => c.includes('reactiva')],
    ['mt', (c) => /metodo|real_estimad|estimad/.test(c)],
    ['le', (c) => c.includes('lectura')],
    ['po', (c) => c.includes('potencia') || c.includes('maximetro')],
    ['me', (c) => c === 'mes' || c === 'month' || c.startsWith('mes_')],
    ['pn', (c) => /^p[1-6]$/.test(c)]
  ];
  const FORMAT_SIGNATURE_SEPARATORS = [[';', 'pyc'], [',', 'coma'], ['\t', 'tab'], ['|', 'barra']];

  function shouldTrackFormatSignature(errorCode) {
    return FORMAT_SIGNATURE_ERROR_CODES.has(String(errorCode || ''));
  }

  function formatSignatureContentKind(bytes, text) {
    if (!bytes.length) return 'vacio';
    const b = bytes;
    if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'pdf';
    if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return 'zip';
    if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) return 'ole';
    if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)) return 'utf16';
    let zeros = 0;
    for (let i = 0; i < b.length; i++) if (b[i] === 0) zeros++;
    if (zeros / b.length > 0.1) return 'utf16';
    const head = text.replace(/^\uFEFF/, '').trimStart();
    if (head.startsWith('<')) return /^<(!doctype\s+html|html|table|meta|head|body)/i.test(head) ? 'html' : 'xml';
    if (head.startsWith('{') || head.startsWith('[')) return 'json';
    let control = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code < 32 && code !== 9 && code !== 10 && code !== 13) control++;
    }
    if (text.length && control / text.length > 0.05) return 'binario';
    const replacements = (text.match(/\uFFFD/g) || []).length;
    return replacements > 0 ? 'texto-no-utf8' : 'texto';
  }

  function formatSignatureColumnsBucket(count) {
    if (count <= 6) return 'c' + Math.max(1, count);
    if (count <= 10) return 'c7-10';
    if (count <= 23) return 'c11-23';
    if (count <= 30) return 'c24-30';
    return 'c31-mas';
  }

  function formatSignatureDateKind(cells) {
    let iso = 0, dmy = 0, serial = 0;
    cells.forEach((raw) => {
      const v = stripOuterQuotes(raw).trim();
      if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.test(v)) iso++;
      else if (/^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}/.test(v)) dmy++;
      else if (/^\d{5}(\.\d+)?$/.test(v) && Number(v) > 30000 && Number(v) < 80000) serial++;
    });
    const best = Math.max(iso, dmy, serial);
    if (!best) return 'sin-fecha';
    if (best === iso) return 'iso';
    if (best === dmy) return 'dmy';
    return 'serial';
  }

  // Funcion pura: recibe los primeros bytes del fichero y devuelve segmentos de path, todos
  // de listas cerradas. Lo cubre tests/csv-format-signature.test.js.
  function csvFormatSignatureForTracking(input) {
    // Sin instanceof: un Uint8Array/ArrayBuffer de otro realm (iframe, worker, TextEncoder de
    // otro entorno) no pasa `instanceof` y se habria tratado como fichero vacio.
    let bytes;
    if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    else if (Object.prototype.toString.call(input) === '[object ArrayBuffer]') bytes = new Uint8Array(input);
    else bytes = new Uint8Array(0);
    bytes = bytes.subarray(0, FORMAT_SIGNATURE_MAX_BYTES);

    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } catch (_) {
      text = '';
    }
    const kind = formatSignatureContentKind(bytes, text);
    if (!['texto', 'texto-no-utf8'].includes(kind)) {
      return [kind, 'na', 'na', 'na', 'sin-tokens'];
    }

    // Una ultima linea cortada por el limite de bytes no se analiza.
    const rawLines = text.split(/\r?\n/);
    if (bytes.length >= FORMAT_SIGNATURE_MAX_BYTES) rawLines.pop();
    const lines = rawLines.filter((line) => stripBomAndTrim(line)).slice(0, FORMAT_SIGNATURE_MAX_LINES);
    if (!lines.length) return ['vacio', 'na', 'na', 'na', 'sin-tokens'];

    let sepChar = null;
    let sepSlug = 'ninguno';
    let bestLinesWithSep = 0;
    FORMAT_SIGNATURE_SEPARATORS.forEach(([char, slug]) => {
      const linesWithSep = lines.filter((line) => line.includes(char)).length;
      if (linesWithSep > bestLinesWithSep) {
        bestLinesWithSep = linesWithSep;
        sepChar = char;
        sepSlug = slug;
      }
    });

    const rows = lines.map((line) => (sepChar ? splitCSVLine(line, sepChar) : [line]));
    const widthCounts = new Map();
    rows.forEach((row) => widthCounts.set(row.length, (widthCounts.get(row.length) || 0) + 1));
    const modeWidth = [...widthCounts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];

    const cellsNorm = [];
    const allCells = [];
    rows.forEach((row) => row.forEach((cell) => {
      allCells.push(cell);
      const norm = normalizeHeaderName(cell);
      if (norm) cellsNorm.push(norm);
    }));

    const found = FORMAT_SIGNATURE_TOKENS
      .filter(([, test]) => cellsNorm.some((cell) => test(cell)))
      .map(([slug]) => slug);
    // Matriz horaria (H01..H24): se marca aparte en vez de como 24 tokens sueltos.
    const hourCols = new Set(cellsNorm.filter((c) => /^h_?0?([1-9]|1\d|2[0-5])$/.test(c)));
    if (hourCols.size >= 12) found.push('hm');

    return [
      kind,
      sepSlug,
      formatSignatureColumnsBucket(modeWidth),
      formatSignatureDateKind(allCells),
      found.length ? 't-' + found.join('-') : 'sin-tokens'
    ];
  }

  // Lee solo el principio del fichero (64 KiB) y devuelve la firma, o null si no se puede leer.
  async function csvFormatSignatureFromFile(file) {
    try {
      if (!file || typeof file.slice !== 'function') return null;
      const blob = file.slice(0, FORMAT_SIGNATURE_MAX_BYTES);
      let buffer;
      if (typeof blob.arrayBuffer === 'function') {
        buffer = await blob.arrayBuffer();
      } else if (typeof FileReader === 'function') {
        buffer = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsArrayBuffer(blob);
        });
      } else {
        return null;
      }
      return csvFormatSignatureForTracking(new Uint8Array(buffer));
    } catch (_) {
      return null;
    }
  }

  // Celda sin dato: vacia o con uno de los marcadores literales que usan algunas
  // distribuidoras (UFD escribe "Sin dato" en vez de dejarla vacia).
  function isNoDataCellValue(value) {
    const s = stripOuterQuotes(value).trim().toLowerCase();
    if (!s) return true;
    if (s === 'sin dato' || s === 'sin datos') return true;
    if (s === 'n/a' || s === 'na') return true;
    if (s === '-' || s === '—') return true;
    if (s === 's/d' || s === 'sd') return true;
    if (s === 'null' || s === 'undefined') return true;
    return false;
  }

  function findHeaderMatches(headersNorm, aliases) {
    const aliasSet = new Set(aliases);
    const matches = [];
    headersNorm.forEach((header, idx) => {
      if (aliasSet.has(header)) matches.push(idx);
    });
    return matches;
  }

  function pickUniqueColumn(name, matches, headersNorm, required = true, options = {}) {
    if (matches.length > 1) {
      const candidates = matches.map(idx => headersNorm[idx]).join(', ');
      throw buildHeaderError(
        `Columna "${name}" ambigua: se encontraron ${matches.length} coincidencias. Candidatas: ${candidates}.`,
        headersNorm,
        options
      );
    }
    if (matches.length === 0) {
      if (required) {
        throw buildHeaderError(
          `No se identificó la columna obligatoria de "${name}".`,
          headersNorm,
          options
        );
      }
      return null;
    }
    return matches[0];
  }

  // Clasifica una columna ambigua (Periodo, Tramo, Intervalo...) mirando SUS VALORES.
  // Devuelve 'hora' | 'periodo' | 'desconocido'.
  // No se usa extractHourNumber a proposito: convertiria "P1" en 1 y volveriamos al
  // fallo original de fabricar horas a partir de etiquetas de periodo.
  // Interpreta un valor como numero de hora. Acepta el entero puro ("7", "07"), el entero
  // escrito con decimal cero ("7.0", "7,0") y la hora en punto ("07:00").
  // Devuelve null si no encaja: NO se usa extractHourNumber, que extraeria el 1 de "P1".
  function parseHourLikeValue(raw) {
    let m = /^(\d{1,2})$/.exec(raw);
    if (!m) m = /^(\d{1,2})[.,]0+$/.exec(raw);
    if (!m) m = /^(\d{1,2}):00(?::00)?$/.exec(raw);
    if (!m) return null;
    const n = parseInt(m[1], 10);
    return (n >= 0 && n <= 25) ? n : null;
  }

  function classifyAmbiguousColumn(dataRows, columnIdx, options = {}) {
    const maxSamples = Number.isFinite(options.maxSamples) ? options.maxSamples : 200;
    let hourLike = 0;
    let periodLike = 0;
    let significant = 0;
    let hasHourDiscriminator = false;

    for (const row of dataRows || []) {
      if (!Array.isArray(row)) continue;
      const raw = stripOuterQuotes(row[columnIdx]).trim();
      if (!raw || isNoDataCellValue(raw)) continue;
      significant++;
      if (significant > maxSamples) break;

      const hour = parseHourLikeValue(raw);
      if (hour !== null) {
        hourLike++;
        // Un 0 o un valor 4..25 no puede ser una etiqueta P1/P2/P3 disfrazada.
        if (hour === 0 || hour > 3) hasHourDiscriminator = true;
        continue;
      }
      if (mapPeriodoLabel(raw)) { periodLike++; continue; }
      // Valor significativo que no es ni hora ni periodo: la columna no es homogenea.
      return 'desconocido';
    }

    if (significant === 0) return 'desconocido';
    // Se exige que TODAS las muestras significativas sean de la misma clase.
    if (hourLike > 0 && periodLike > 0) return 'desconocido';
    if (periodLike > 0) return 'periodo';
    if (hourLike === 0) return 'desconocido';
    // Solo valores 1/2/3 (o un subconjunto) sin ningun discriminador horario: es
    // indistinguible de P1/P2/P3 escrito sin la P. Antes se tomaba por hora y un agregado
    // por periodos entraba como las horas 1, 2 y 3.
    if (!hasHourDiscriminator) return 'desconocido';
    return 'hora';
  }

  // Resuelve que columna hace de hora y cual de periodo tarifario.
  // Invariante: una misma columna NUNCA puede ocupar horaIdx y periodoIdx a la vez.
  function classifyHourPeriodColumns(headersNorm, dataRows, options = {}) {
    const horaMatches = findHeaderMatches(headersNorm, HEADER_ALIASES.hora);
    const periodoMatches = findHeaderMatches(headersNorm, HEADER_ALIASES.periodo);
    const ambiguousMatches = findHeaderMatches(headersNorm, HORA_PERIODO_AMBIGUOUS);
    const warnings = [];

    if (horaMatches.length > 1) {
      throw buildHeaderError(
        `Columna "hora" ambigua: se encontraron ${horaMatches.length} coincidencias. Candidatas: ${horaMatches.map(i => headersNorm[i]).join(', ')}.`,
        headersNorm,
        options
      );
    }
    if (periodoMatches.length > 1) {
      throw buildHeaderError(
        `Columna "periodo tarifario" ambigua: se encontraron ${periodoMatches.length} coincidencias. Candidatas: ${periodoMatches.map(i => headersNorm[i]).join(', ')}.`,
        headersNorm,
        options
      );
    }

    let horaIdx = horaMatches.length ? horaMatches[0] : null;
    let periodoIdx = periodoMatches.length ? periodoMatches[0] : null;

    for (const idx of ambiguousMatches) {
      const kind = classifyAmbiguousColumn(dataRows, idx, options);

      if (kind === 'periodo') {
        if (periodoIdx === null) periodoIdx = idx;
        continue;
      }

      if (kind === 'hora') {
        if (horaIdx === null) { horaIdx = idx; continue; }
        // Si la hora ya venia de un alias INEQUIVOCO, ese gana y la ambigua se ignora sin
        // riesgo: el periodo no se pierde, se recalcula desde fecha y hora.
        if (horaMatches.length) {
          warnings.push(`Se ignoró la columna "${headersNorm[idx]}": ya hay una columna de hora explícita ("${headersNorm[horaMatches[0]]}").`);
          continue;
        }
        // Dos columnas AMBIGUAS que las dos parecen hora: no hay forma de saber cual es la
        // buena, y elegir la primera en silencio es adivinar.
        throw buildHeaderError(
          `Hay dos columnas que podrían ser la hora ("${headersNorm[horaIdx]}" y "${headersNorm[idx]}") y ninguna se llama explícitamente "hora". No se puede decidir cuál usar.`,
          headersNorm,
          options
        );
      }

      // Contenido mixto o irreconocible: solo importa si nos hace falta para la hora.
      if (horaIdx === null && options.needsHora !== false) {
        throw buildHeaderError(
          `La columna "${headersNorm[idx]}" no se pudo interpretar ni como hora (0-25) ni como periodo tarifario (P1/P2/P3), y no hay ninguna columna de hora reconocible.`,
          headersNorm,
          options
        );
      }
    }

    // Nunca la misma columna en ambos papeles.
    if (horaIdx !== null && horaIdx === periodoIdx) periodoIdx = null;

    return { horaIdx, periodoIdx, warnings };
  }

  // Centinela de columnas de energia solar sin mapear. NO mapea nada: solo detecta que
  // el archivo trae energia solar que no hemos sabido reconocer, para no importarla como
  // cero en silencio. La politica (error o aviso) la decide el llamante.
  function detectUnmappedSolarColumns(headersNorm, mapping, dataRows, options = {}) {
    const parseNumber = options.parseNumber || parseNumberFlexible;
    const used = new Set(
      [
        mapping.fechaIdx, mapping.horaIdx, mapping.fechaHoraIdx, mapping.importIdx,
        mapping.exportIdx, mapping.autoconsumoIdx, mapping.realEstimadoIdx,
        mapping.periodoIdx, mapping.invVerIdx
      ].filter(idx => idx !== null && idx !== undefined)
    );

    const found = [];
    headersNorm.forEach((header, idx) => {
      if (used.has(idx) || !header) return;
      // Si ya existe una columna de excedentes mapeada, solo interesan otras medidas de
      // exportacion. Generacion/produccion son magnitudes distintas y legitimas (Datadis
      // incluye energia vertida + generada + autoconsumida en el mismo fichero).
      const esVertido = isSolarExportColumn(header);
      if (!esVertido && (mapping.exportIdx !== null || !looksLikeSolarEnergyHeader(header))) return;

      // La columna tiene que traer numeros de verdad. Los marcadores conocidos de "sin
      // dato" se ignoran en el recuento: antes se exigia numeric === seen, y bastaba un
      // solo "Sin dato" en la columna para desactivar el centinela por completo.
      let numeric = 0;
      let significant = 0;
      for (const row of dataRows || []) {
        if (!Array.isArray(row)) continue;
        const raw = stripOuterQuotes(row[idx]).trim();
        if (!raw || isNoDataCellValue(raw)) continue;
        significant++;
        if (Number.isFinite(parseNumber(raw))) numeric++;
        if (significant >= 50) break;
      }
      if (significant === 0) return;
      // Umbral graduado. Si la cabecera ya trae unidad o contexto energetico ("Inyección a
      // red (kWh)"), es inequivocamente una columna de energia y basta UNA muestra
      // numerica: con el 80% fijo, una sola celda malformada entre cuatro bajaba al 75% y
      // desactivaba el centinela. Sin contexto energetico en el nombre se exige mayoria,
      // para que un codigo numerico suelto en una columna de texto no bloquee.
      const minRatio = hasEnergyContext(header) ? 0 : 0.8;
      // Se devuelve el INDICE ademas del nombre: un consumidor con parser alternativo
      // propio no puede unir por nombre, porque normaliza las cabeceras de otra forma.
      if (numeric > 0 && numeric / significant >= minRatio) {
        found.push({
          index: idx,
          header,
          fallbackExport: canFallbackMapSolarAsExport(header)
        });
      }
    });

    return found;
  }

  function avisoSolarSinMapear(columnas) {
    const lista = columnas.map(h => `"${h}"`).join(', ');
    const referencia = columnas.length === 1 ? 'esa columna' : 'esas columnas';
    return `El archivo contiene ${lista}, que parece energía solar pero no se reconoce con seguridad; ${referencia} NO se ha usado en el cálculo.`;
  }

  function detectColumnMapping(headersNorm, options = {}) {
    const fechaMatches = findHeaderMatches(headersNorm, HEADER_ALIASES.fecha);
    const fechaHoraMatches = findHeaderMatches(headersNorm, HEADER_ALIASES.fechaHora);

    if (fechaHoraMatches.length > 1) {
      throw buildHeaderError('Columna de fecha/hora ambigua: hay varias posibles.', headersNorm, options);
    }
    // La clasificacion hora/periodo mira los valores, asi que necesita las filas de datos.
    const dataRows = Array.isArray(options.dataRows) ? options.dataRows : [];
    const usaFechaHora = fechaHoraMatches.length === 1;
    const { horaIdx: horaResuelta, periodoIdx: periodoResuelto, warnings: horaWarnings } =
      classifyHourPeriodColumns(headersNorm, dataRows, { ...options, needsHora: !usaFechaHora });

    if (usaFechaHora && (fechaMatches.length || horaResuelta !== null)) {
      throw buildHeaderError(
        'No se puede decidir entre "fecha_hora" y columnas separadas de fecha/hora.',
        headersNorm,
        options
      );
    }

    const importMatches = findHeaderMatches(headersNorm, HEADER_ALIASES.importacion);
    const exportMatches = findHeaderMatches(headersNorm, HEADER_ALIASES.exportacion);
    const autoconsumoMatches = findHeaderMatches(headersNorm, HEADER_ALIASES.autoconsumo);
    const realMatches = findHeaderMatches(headersNorm, HEADER_ALIASES.realEstimado);
    const invVerMatches = findHeaderMatches(headersNorm, HEADER_ALIASES.invVer);
    const minutoMatches = findHeaderMatches(headersNorm, HEADER_ALIASES.minuto);

    const fechaIdx = usaFechaHora ? null : pickUniqueColumn('fecha', fechaMatches, headersNorm, true, options);
    const fechaHoraIdx = usaFechaHora ? fechaHoraMatches[0] : null;
    const horaIdx = usaFechaHora ? null : horaResuelta;
    if (!usaFechaHora && horaIdx === null) {
      // Caso tipico: fichero agregado por periodo tarifario (P1/P2/P3) sin hora. Antes se
      // importaba fabricando las horas 1, 2 y 3 a partir del digito de la etiqueta.
      if (periodoResuelto !== null) {
        throw buildHeaderError(
          `El archivo está agregado por periodo tarifario ("${headersNorm[periodoResuelto]}" contiene P1/P2/P3) y no trae ninguna columna de hora. Se necesita una curva horaria para calcular; no se puede repartir un agregado por periodos entre las 24 horas.`,
          headersNorm,
          options
        );
      }
      // Mismo caso con los periodos en COLUMNAS (una por periodo) en vez de en filas. Con las
      // columnas en kWh (p1_kwh...) ni se llega aqui: es el resumen mensual que se importa
      // (isMonthlyPeriodColumnsFormat). Sin unidad no se sabe si son kWh o importes.
      const columnasPeriodo = [
        ['p1', 'p2', 'p3'], ['punta', 'llano', 'valle']
      ].find(trio => trio.every(nombre => headersNorm.includes(nombre)));
      if (columnasPeriodo) {
        throw buildHeaderError(
          `El archivo está agregado por periodo tarifario (columnas ${columnasPeriodo.join(', ')}; suele ser un resumen con una fila por mes) y no trae ninguna columna de hora. Se necesita la curva horaria (una fila por hora); no se puede repartir un total por periodos entre las 24 horas.`,
          headersNorm,
          options
        );
      }
      throw buildHeaderError(
        'No se identificó la columna obligatoria de "hora".',
        headersNorm,
        options
      );
    }

    const importIdx = pickUniqueColumn('consumo/importación', importMatches, headersNorm, true, options);
    const exportIdx = pickUniqueColumn('excedente/exportación', exportMatches, headersNorm, false, options);
    const autoconsumoIdx = pickUniqueColumn('autoconsumo', autoconsumoMatches, headersNorm, false, options);
    const realEstimadoIdx = pickUniqueColumn('real/estimado', realMatches, headersNorm, false, options);
    const invVerIdx = pickUniqueColumn('INV/VER', invVerMatches, headersNorm, false, options);
    // Sin columna de hora propia (fecha_hora) los minutos ya vienen en esa celda.
    const minutoIdx = usaFechaHora || minutoMatches.length !== 1 ? null : minutoMatches[0];

    return {
      fechaIdx,
      horaIdx,
      fechaHoraIdx,
      importIdx,
      exportIdx,
      autoconsumoIdx,
      realEstimadoIdx,
      periodoIdx: periodoResuelto,
      invVerIdx,
      minutoIdx,
      warnings: horaWarnings
    };
  }

  const HEADER_SCORE_TOKENS = new Set([
    'fecha', 'hora', 'ae', 'as', 'consumo', 'import', 'export', 'excedente',
    'vertida', 'vertido', 'generacion', 'metodo', 'real', 'estimado',
    'real_estimado', 'metodo_obtencion', 'energia', 'autoconsumo'
  ]);

  function scoreHeaderRow(headersNorm) {
    const aliasSet = new Set([
      ...HEADER_ALIASES.fecha,
      ...HEADER_ALIASES.hora,
      // Los ambiguos siguen puntuando para detectar la fila de cabecera: solo su
      // interpretacion (hora o periodo) se decide por contenido, no su relevancia.
      ...HORA_PERIODO_AMBIGUOUS,
      ...HEADER_ALIASES.fechaHora,
      ...HEADER_ALIASES.importacion,
      ...HEADER_ALIASES.exportacion,
      ...HEADER_ALIASES.autoconsumo,
      ...HEADER_ALIASES.realEstimado
    ]);

    let score = 0;
    let hasFecha = false;
    let hasEnergy = false;
    headersNorm.forEach((header) => {
      if (aliasSet.has(header)) score += 2;
      HEADER_SCORE_TOKENS.forEach((token) => {
        if (header.includes(token)) score += 1;
      });
      if (HEADER_ALIASES.fecha.includes(header) || HEADER_ALIASES.fechaHora.includes(header)) {
        hasFecha = true;
      }
      if (HEADER_ALIASES.importacion.includes(header) || HEADER_ALIASES.exportacion.includes(header)) {
        hasEnergy = true;
      }
    });
    return { score, hasFecha, hasEnergy };
  }

  // Ancho minimo de una fila de cabecera. Se admiten 2 columnas cuando son exactamente
  // fecha_hora + consumo: es un dataset completo y valido, y antes se rechazaba solo por
  // ancho aunque los dos alias fueran perfectos.
  function meetsMinColumns(headersNorm) {
    if (headersNorm.length >= 3) return true;
    if (headersNorm.length !== 2) return false;
    const hasFechaHora = headersNorm.some(h => HEADER_ALIASES.fechaHora.includes(h));
    const hasImport = headersNorm.some(h => HEADER_ALIASES.importacion.includes(h));
    return hasFechaHora && hasImport;
  }

  function detectHeaderRow(lines, separator, maxRows = 30) {
    const candidates = lines || [];
    let scanned = 0;
    let best = { score: -1, headersNorm: [] };
    for (let i = 0; i < candidates.length && scanned < maxRows; i++) {
      const line = candidates[i];
      if (!stripBomAndTrim(line)) continue;
      scanned++;
      const cols = splitCSVLine(line, separator);
      const headersNorm = normalizeHeaders(cols);
      const { score, hasFecha, hasEnergy } = scoreHeaderRow(headersNorm);
      if (score > best.score) best = { score, headersNorm };
      if (!meetsMinColumns(headersNorm)) continue;
      if ((score >= 3 && hasFecha && hasEnergy) || isMonthlyPeriodColumnsFormat(headersNorm)) {
        return { index: i, headers: cols, headersNorm, bestCandidateNorm: headersNorm };
      }
    }
    return { index: -1, headers: [], headersNorm: [], bestCandidateNorm: best.headersNorm };
  }

  function detectCSVSeparatorFromLines(lines, maxRows = 30) {
    const separators = [';', ','];
    const scores = separators.map((separator) => {
      const result = detectHeaderRow(lines, separator, maxRows);
      return { separator, score: result.headersNorm.length ? scoreHeaderRow(result.headersNorm).score : 0 };
    });
    const best = scores.sort((a, b) => b.score - a.score)[0];
    if (best.score > 0) return best.separator;
    const firstNonEmpty = (lines || []).find(line => stripBomAndTrim(line));
    return detectCSVSeparator(stripBomAndTrim(firstNonEmpty || ''));
  }

  function extractHourNumber(raw) {
    if (raw == null) return null;
    if (typeof raw === 'number' && Number.isFinite(raw)) return Math.trunc(raw);
    const str = stripOuterQuotes(raw).trim();
    if (!str) return null;
    const match = str.match(/(\d{1,2})/);
    if (!match) return null;
    const num = parseInt(match[1], 10);
    return Number.isFinite(num) ? num : null;
  }

  // Minutos explicitos de la celda de hora o de fecha_hora ("00:15" -> "15"), o null si la
  // celda no los trae. Solo sirve para diagnosticar: la hora se sigue tomando de los primeros
  // digitos (ronda 43, 43-03). Dos filas que caen en la misma hora con minutos DISTINTOS no son
  // un periodo exportado dos veces, sino una curva cuartohoraria o semihoraria, y el usuario
  // necesita saberlo para descargar la horaria en vez de reintentar con el mismo fichero.
  function extractMinuteLabel(raw) {
    if (raw instanceof Date && !isNaN(raw.getTime())) {
      return String(raw.getMinutes()).padStart(2, '0');
    }
    if (raw == null || typeof raw === 'number') return null;
    const match = stripOuterQuotes(raw).match(/\d{1,2}:(\d{2})/);
    return match ? match[1] : null;
  }

  // Columna Minuto separada ("0", "15", "30"...): mismo formato de dos digitos que la celda de
  // hora, para comparar dos filas de la misma hora. Vacia o no numerica: null (sin diagnostico).
  function extractMinuteColumnLabel(raw) {
    const v = stripOuterQuotes(raw == null ? '' : String(raw)).trim();
    if (!/^\d{1,2}$/.test(v)) return null;
    return v.padStart(2, '0');
  }

  function mapPeriodoLabel(raw) {
    const p = String(raw ?? '').trim().toUpperCase();
    if (!p) return null;
    if (p.includes('PUNTA') || p === 'P1') return 'P1';
    if (p.includes('LLANO') || p === 'P2') return 'P2';
    if (p.includes('VALLE') || p === 'P3') return 'P3';
    return null;
  }

  function splitDateTime(value) {
    if (value instanceof Date && !isNaN(value.getTime())) {
      const date = new Date(value.getFullYear(), value.getMonth(), value.getDate());
      return { date, hour: value.getHours() };
    }
    const raw = stripOuterQuotes(value);
    if (!raw) return { date: null, hour: null };
    const match = raw.match(/(\d{1,2}):(\d{2})/);
    const timePart = match ? match[1] : null;
    const datePart = raw.split(/[ T]/)[0];
    const date = parseDateFlexible(datePart);
    const hour = timePart !== null ? parseInt(timePart, 10) : null;
    return { date, hour: Number.isFinite(hour) ? hour : null };
  }

  function getRowDateHour(row, mapping) {
    if (!row || !Array.isArray(row)) return { fecha: null, hourNum: null };
    if (mapping.fechaHoraIdx !== null && mapping.fechaHoraIdx !== undefined) {
      const dt = splitDateTime(row[mapping.fechaHoraIdx]);
      return { fecha: dt.date, hourNum: dt.hour };
    }
    return {
      fecha: parseDateFlexible(row[mapping.fechaIdx]),
      hourNum: extractHourNumber(row[mapping.horaIdx])
    };
  }

  function getRowMinuteLabel(row, mapping) {
    if (mapping.minutoIdx != null) return extractMinuteColumnLabel(row[mapping.minutoIdx]);
    return extractMinuteLabel(row[mapping.fechaHoraIdx ?? mapping.horaIdx]);
  }

  function inferHourBaseFromPeriods(dataRows, mapping, zonaFiscal) {
    if (mapping.periodoIdx === null || mapping.periodoIdx === undefined) return null;

    let zeroMatches = 0;
    let cnmcMatches = 0;

    for (const row of dataRows || []) {
      const expected = mapPeriodoLabel(row && row[mapping.periodoIdx]);
      if (!expected) continue;

      const { fecha, hourNum } = getRowDateHour(row, mapping);
      if (!(fecha instanceof Date) || isNaN(fecha.getTime()) || !Number.isFinite(hourNum)) continue;

      if (hourNum >= 1 && hourNum <= 25) {
        if (getPeriodoHorarioCSV(fecha, hourNum, zonaFiscal) === expected) cnmcMatches++;
      }

      const zeroHour = hourNum + 1;
      if (zeroHour >= 1 && zeroHour <= 25) {
        if (getPeriodoHorarioCSV(fecha, zeroHour, zonaFiscal) === expected) zeroMatches++;
      }
    }

    if (zeroMatches === 0 && cnmcMatches === 0) return null;
    if (zeroMatches > cnmcMatches) return { base: 'zero', reason: 'periodMatch' };
    if (cnmcMatches > zeroMatches) return { base: 'cnmc', reason: 'periodMatch' };
    return null;
  }

  // Algunas distribuidoras exportan una columna fecha-hora con marcas de HORA FINAL: la primera
  // lectura del dia lleva 01:00 y la ultima, 00:00 del dia siguiente (aqui el PERIODO TARIFARIO
  // del propio fichero lo demuestra: punta empieza en la marca 11:00, no en la 10:00). Leerlas como
  // hora inicial desplaza cada lectura una hora: el registro de las 00:00 cae en el dia (y a fin de
  // mes, en el mes) siguiente y el cruce con precios horarios usa el precio de la hora vecina.
  // Solo se decide con evidencia fuerte y en todas las filas con periodo del fichero; ante la duda
  // se conserva la lectura historica (falso negativo antes que falso positivo).
  function inferHourEndFromPeriods(dataRows, mapping, zonaFiscal) {
    if (mapping.fechaHoraIdx === null || mapping.fechaHoraIdx === undefined) return null;
    if (mapping.periodoIdx === null || mapping.periodoIdx === undefined) return null;

    let total = 0;
    let startMatches = 0;
    let endMatches = 0;

    for (const row of dataRows || []) {
      const expected = mapPeriodoLabel(row && row[mapping.periodoIdx]);
      if (!expected) continue;
      const { fecha, hourNum } = getRowDateHour(row, mapping);
      if (!(fecha instanceof Date) || isNaN(fecha.getTime()) || !Number.isInteger(hourNum)) continue;
      if (hourNum < 0 || hourNum > 23) continue;
      // Los dias de cambio de hora repiten o saltan marcas y son domingo (todo valle): no
      // distinguen una lectura de otra.
      if (esDiaCambioHorarioOctubre(fecha) || esDiaCambioHorarioMarzo(fecha)) continue;

      total++;
      if (getPeriodoHorarioCSV(fecha, hourNum + 1, zonaFiscal) === expected) startMatches++;
      const endDate = hourNum === 0
        ? new Date(fecha.getFullYear(), fecha.getMonth(), fecha.getDate() - 1)
        : fecha;
      const endHour = hourNum === 0 ? 24 : hourNum;
      if (getPeriodoHorarioCSV(endDate, endHour, zonaFiscal) === expected) endMatches++;
    }

    if (total < 24) return null;
    if (endMatches < total * 0.98) return null;
    if (endMatches - startMatches < 4) return null;
    return { base: 'end', reason: 'periodEnd' };
  }

  // Ceuta y Melilla: su horario de periodos es el peninsular desplazado una hora, asi que la
  // columna PERIODO no distingue "hora final con horario de Ceuta" de "hora inicial con horario
  // peninsular". Ahi se decide por la FORMA del fichero, que no depende de los periodos: con marcas
  // de hora final la lectura mas antigua es la 01:00 de su dia y la mas reciente, una 00:00 (ultima
  // hora del dia anterior). Con hora inicial serian 00:00 y 23:00. Un fichero que empiece o termine
  // a mitad de dia no da esa senal y conserva la lectura historica.
  function inferHourEndFromShape(dataRows, mapping) {
    if (mapping.fechaHoraIdx === null || mapping.fechaHoraIdx === undefined) return null;
    let first = null;
    let last = null;
    let total = 0;
    const fechas = new Set();
    for (const row of dataRows || []) {
      const { fecha, hourNum } = getRowDateHour(row, mapping);
      if (!(fecha instanceof Date) || isNaN(fecha.getTime()) || !Number.isInteger(hourNum)) continue;
      if (hourNum < 0 || hourNum > 23) continue;
      // Orden de calendario (dia y hora de reloj), no milisegundos: un dia de 23 horas haria
      // coincidir su 23:00 con la 00:00 del dia siguiente.
      const orden = ((fecha.getFullYear() * 100 + fecha.getMonth() + 1) * 100 + fecha.getDate()) * 100 + hourNum;
      if (!first || orden < first.orden) first = { orden, hourNum };
      if (!last || orden > last.orden) last = { orden, hourNum };
      fechas.add(ymdLocal(fecha));
      total++;
    }
    if (total < 24 || fechas.size < 2 || !first || !last) return null;
    if (first.hourNum !== 1 || last.hourNum !== 0) return null;
    return { base: 'end', reason: 'shapeEnd' };
  }

  function detectHourBase(timedRows, dataRows, mapping, options = {}) {
    let foundZero = false;
    let found24 = false;
    let parsedHours = 0;
    for (const { hourNum } of timedRows) {
      if (hourNum === null) continue;
      parsedHours++;
      if (hourNum === 0) foundZero = true;
      if (hourNum === 24 || hourNum === 25) found24 = true;
    }
    if (foundZero) {
      const esCeutaMelillaZona = getCsvZoneProfiles(options.zonaFiscal).perfilPeriodos === 'ceuta-melilla';
      const hourEnd = esCeutaMelillaZona
        ? inferHourEndFromShape(dataRows, mapping)
        : inferHourEndFromPeriods(dataRows, mapping, options.zonaFiscal);
      if (hourEnd) return hourEnd;
      return { base: 'zero', reason: 'explicitZero' };
    }
    if (found24) return { base: 'cnmc', reason: 'explicitCnmc' };

    if (mapping.fechaHoraIdx !== null && mapping.fechaHoraIdx !== undefined) {
      // Una columna fecha_hora representa horas reales del reloj local.
      return { base: 'zero', reason: 'dateTimeColumn' };
    }

    const zonaFiscal = options.zonaFiscal ||
      (typeof window !== 'undefined' && window.LF?.getInputValues?.()?.zonaFiscal) ||
      'Península';
    // En Ceuta/Melilla no nos fiamos de la columna Periodo para inferir la base horaria: sus
    // limites de P1/P2/P3 estan desplazados respecto a Peninsula, asi que un CSV con periodos
    // calculados para otra zona puede casar por coincidencia con la interpretacion de hora
    // equivocada (0-23 vs 1-24) y desplazar todas las horas una posicion. Las senales fuertes
    // (hora 0 explicita, hora 24/25, columna fecha_hora) siguen aplicando igual arriba; solo se
    // omite esta inferencia debil basada en Periodo.
    const esCeutaMelilla = getCsvZoneProfiles(zonaFiscal).perfilPeriodos === 'ceuta-melilla';
    const inferredByPeriod = esCeutaMelilla ? null : inferHourBaseFromPeriods(dataRows, mapping, zonaFiscal);
    if (inferredByPeriod) return inferredByPeriod;

    if (parsedHours > 0) {
      return { base: 'cnmc', reason: 'ambiguousDefault' };
    }

    return { base: 'cnmc', reason: 'default' };
  }

  function isCanariasFiscalZone(zonaFiscal) {
    return String(zonaFiscal || '').trim() === '8742'
      || normalizeZonaFiscal(zonaFiscal).includes('canaria');
  }

  function getCsvZoneProfiles(zonaFiscal) {
    const geoId = String(zonaFiscal || '').trim();
    const zonaNorm = normalizeZonaFiscal(zonaFiscal);
    const isCeutaMelilla = geoId === '8744' || geoId === '8745'
      || (zonaNorm.includes('ceuta') && zonaNorm.includes('melilla'));
    return {
      zonaHoraria: isCanariasFiscalZone(zonaFiscal) ? 'canarias' : 'europa-madrid',
      perfilPeriodos: isCeutaMelilla ? 'ceuta-melilla' : 'general'
    };
  }

  function hasDstTransitionRecords(records) {
    return Array.isArray(records) && records.some((record) => {
      const fecha = record?.fecha;
      if (!(fecha instanceof Date) || isNaN(fecha.getTime()) || fecha.getDay() !== 0) return false;
      const month = fecha.getMonth();
      return (month === 2 || month === 9) && fecha.getDate() + 7 > 31;
    });
  }

  function detectCompressedSpringDates(timedRows, mapping, hourBase) {
    const compressedDates = new Set();
    if (hourBase !== 'cnmc' || mapping.fechaHoraIdx !== null) return compressedDates;

    const hoursByDate = new Map();
    for (const { fecha, hourNum } of timedRows) {
      if (!esDiaCambioHorarioMarzo(fecha) || !Number.isInteger(hourNum)) continue;
      const key = ymdLocal(fecha);
      if (!hoursByDate.has(key)) hoursByDate.set(key, new Set());
      hoursByDate.get(key).add(hourNum);
    }

    hoursByDate.forEach((hours, key) => {
      const isSequentialCchCons = hours.size === 23
        && Array.from({ length: 23 }, (_, index) => index + 1).every(hour => hours.has(hour));
      if (isSequentialCchCons) compressedDates.add(key);
    });

    return compressedDates;
  }

  // Marcas de hora final el dia que se adelanta el reloj: con hora local real, la marca de la
  // hora que se salta (02:00 en Peninsula, 01:00 en Canarias) no aparece y la siguiente cierra la
  // lectura anterior al salto. Si aparecen las dos, la numeracion es otra y no se toca.
  function detectSpringEndShiftDates(dataRows, mapping, zonaFiscal) {
    const rep = isCanariasFiscalZone(zonaFiscal) ? 1 : 2;
    const horasPorFecha = new Map();
    for (const row of dataRows || []) {
      const { fecha, hourNum } = getRowDateHour(row, mapping);
      if (!(fecha instanceof Date) || isNaN(fecha.getTime()) || !Number.isInteger(hourNum)) continue;
      if (!esDiaCambioHorarioMarzo(fecha)) continue;
      const key = ymdLocal(fecha);
      if (!horasPorFecha.has(key)) horasPorFecha.set(key, new Set());
      horasPorFecha.get(key).add(hourNum);
    }
    const out = new Set();
    horasPorFecha.forEach((horas, key) => {
      if (!horas.has(rep) && horas.has(rep + 1)) out.add(key);
    });
    return out;
  }

  // Marcas de hora final el dia que se retrasa el reloj: la marca del reloj de otono (02:00 en
  // Peninsula, 01:00 en Canarias) aparece dos veces y la siguiente cierra la hora repetida (25).
  // Se decide antes de recorrer las filas para no depender de su orden: un fichero en orden
  // descendente veria la marca siguiente antes que la repeticion.
  function detectAutumnEndRepeatDates(dataRows, mapping, zonaFiscal) {
    const rep = isCanariasFiscalZone(zonaFiscal) ? 1 : 2;
    const repeticiones = new Map();
    for (const row of dataRows || []) {
      const { fecha, hourNum } = getRowDateHour(row, mapping);
      if (!(fecha instanceof Date) || isNaN(fecha.getTime()) || hourNum !== rep) continue;
      if (!esDiaCambioHorarioOctubre(fecha)) continue;
      const key = ymdLocal(fecha);
      repeticiones.set(key, (repeticiones.get(key) || 0) + 1);
    }
    const out = new Set();
    repeticiones.forEach((count, key) => { if (count >= 2) out.add(key); });
    return out;
  }

  // Base 1-24 con la hora etiquetada por su FINAL en reloj local (01:00 ... 24:00). Datadis lo
  // entrego asi en un fichero real del 06/11/2026; el de 2025 usaba "inicio + 1". Solo se
  // distinguen los dias de cambio de hora, y cada forma tiene UNA lectura coherente con la zona
  // elegida (en "inicio + 1" la hora del reloj de otono no se repite y la de marzo no falta):
  //  - octubre: la hora del reloj de otono (02 en Peninsula, 01 en Canarias) aparece EXACTAMENTE
  //    dos veces y la siguiente una sola: 1, 2, 2, 3, ... -> 1, 2, 3, 25, ...
  //  - marzo: falta esa hora y esta la siguiente: 1, 3, 4, ... -> 1, 2, 4, ...
  // Una tercera repeticion, o las dos horas repetidas, siguen siendo duplicados reales. Con la
  // zona equivocada (fichero canario importado como Peninsula) la forma de octubre coincide: la
  // zona elegida manda, como en el resto del calculo.
  function detectCnmcEndMarkDates(dataRows, mapping, zonaFiscal) {
    const rep = isCanariasFiscalZone(zonaFiscal) ? 1 : 2;
    const otono = new Map();
    const marzo = new Map();
    for (const row of dataRows || []) {
      const { fecha, hourNum } = getRowDateHour(row, mapping);
      if (!(fecha instanceof Date) || isNaN(fecha.getTime()) || !Number.isInteger(hourNum)) continue;
      const destino = esDiaCambioHorarioOctubre(fecha) ? otono : (esDiaCambioHorarioMarzo(fecha) ? marzo : null);
      if (!destino) continue;
      const key = ymdLocal(fecha);
      if (!destino.has(key)) destino.set(key, new Map());
      const cuenta = destino.get(key);
      cuenta.set(hourNum, (cuenta.get(hourNum) || 0) + 1);
    }
    const autumn = new Set();
    const spring = new Set();
    otono.forEach((cuenta, key) => {
      if (cuenta.get(rep) === 2 && cuenta.get(rep + 1) === 1 && !cuenta.has(25)) autumn.add(key);
    });
    marzo.forEach((cuenta, key) => {
      if (!cuenta.has(rep) && cuenta.has(rep + 1)) spring.add(key);
    });
    return { autumn, spring };
  }

  function buildHourResolver(mapping, hourBase, options = {}) {
    const seen = new Map();
    const zonaFiscal = options.zonaFiscal || 'Península';
    const repeatedClockHour = isCanariasFiscalZone(zonaFiscal) ? 1 : 2;
    const compressedSpringDates = options.compressedSpringDates instanceof Set
      ? options.compressedSpringDates
      : new Set();
    const springEndShiftDates = options.springEndShiftDates instanceof Set
      ? options.springEndShiftDates
      : new Set();
    const autumnEndRepeatDates = options.autumnEndRepeatDates instanceof Set
      ? options.autumnEndRepeatDates
      : new Set();
    const cnmcEndMarks = options.cnmcEndMarkDates || { autumn: new Set(), spring: new Set() };

    return function resolveHour(fecha, hourNum, invVerRaw) {
      if (!Number.isFinite(hourNum)) return null;
      if (hourBase === 'end') {
        // Marcas de hora final ya normalizadas a 1-24 (la 00:00 viaja como hora 24 del dia
        // anterior). El dia que se retrasa el reloj la marca repetida es la del reloj de otono
        // (02:00 en Peninsula, 01:00 en Canarias): la primera es la hora `repetida`, la segunda la
        // siguiente, y la marca posterior a la repeticion es la hora 25 (…2, 3, 25, 4…).
        if (esDiaCambioHorarioOctubre(fecha) && (hourNum === repeatedClockHour || hourNum === repeatedClockHour + 1)) {
          const dayKey = ymdLocal(fecha);
          const repKey = `${dayKey}|end|${repeatedClockHour}`;
          if (hourNum === repeatedClockHour) {
            const count = (seen.get(repKey) || 0) + 1;
            seen.set(repKey, count);
            const inv = stripOuterQuotes(invVerRaw).trim();
            if (inv === '1') return repeatedClockHour;
            if (inv === '0') return repeatedClockHour + 1;
            return count >= 2 ? repeatedClockHour + 1 : repeatedClockHour;
          }
          if (autumnEndRepeatDates.has(dayKey)) return 25;
        }
        // Dia que se adelanta el reloj: la marca que cierra la lectura anterior al salto lleva ya la
        // hora saltada (03:00 en Peninsula, 02:00 en Canarias), porque la intermedia no existe.
        if (hourNum === repeatedClockHour + 1 && springEndShiftDates.has(ymdLocal(fecha))) return repeatedClockHour;
        return hourNum;
      }
      if (hourBase === 'zero') {
        if (hourNum === repeatedClockHour && esDiaCambioHorarioOctubre(fecha)) {
          const key = `${ymdLocal(fecha)}|${String(repeatedClockHour).padStart(2, '0')}`;
          const count = (seen.get(key) || 0) + 1;
          seen.set(key, count);
          const inv = stripOuterQuotes(invVerRaw).trim();
          if (inv === '1') return repeatedClockHour + 1;
          if (inv === '0') return 25;
          return count >= 2 ? 25 : repeatedClockHour + 1;
        }
        return hourNum + 1;
      }

      if (compressedSpringDates.has(ymdLocal(fecha))) {
        const firstCompressedHour = repeatedClockHour + 1;
        return hourNum >= firstCompressedHour ? hourNum + 1 : hourNum;
      }

      // Base 1-24 etiquetada por el final de la hora (ver detectCnmcEndMarkDates): misma
      // resolucion que la rama 'end' de arriba.
      const diaCambio = ymdLocal(fecha);
      if (cnmcEndMarks.autumn.has(diaCambio)) {
        if (hourNum === repeatedClockHour) {
          const key = `${diaCambio}|cnmc-end|${repeatedClockHour}`;
          const count = (seen.get(key) || 0) + 1;
          seen.set(key, count);
          const inv = stripOuterQuotes(invVerRaw).trim();
          if (inv === '1') return repeatedClockHour;
          if (inv === '0') return repeatedClockHour + 1;
          return count >= 2 ? repeatedClockHour + 1 : repeatedClockHour;
        }
        if (hourNum === repeatedClockHour + 1) return 25;
        return hourNum;
      }
      if (cnmcEndMarks.spring.has(diaCambio) && hourNum === repeatedClockHour + 1) return repeatedClockHour;

      // Octubre en base 1-24. Datadis exporta el dia que se retrasa el reloj con 25 filas
      // REPITIENDO el numero de hora (…02:00, 03:00, 03:00, 04:00…) en vez de usar una hora 25,
      // y sin ninguna columna que distinga las dos. Sin esto, las dos llegan como la misma hora
      // y el control de duplicados cancelaba la importacion entera: cualquier año descargado de
      // Datadis que incluya el ultimo domingo de octubre era irrecuperable. La segunda ocurrencia
      // es la hora ganada, que es exactamente lo que representa la 25 (misma semantica que la
      // rama 0-23 de arriba). La columna de inversion horaria, si el fichero la trae, sigue
      // mandando sobre el conteo.
      const horaRepetidaCnmc = repeatedClockHour + 1;
      if (hourNum === horaRepetidaCnmc && esDiaCambioHorarioOctubre(fecha)) {
        const key = `${ymdLocal(fecha)}|cnmc|${horaRepetidaCnmc}`;
        const count = (seen.get(key) || 0) + 1;
        seen.set(key, count);
        const inv = stripOuterQuotes(invVerRaw).trim();
        if (inv === '1') return horaRepetidaCnmc;
        if (inv === '0') return 25;
        return count >= 2 ? 25 : horaRepetidaCnmc;
      }
      return hourNum;
    };
  }

  // Cabeceras cuya unidad la fija el contrato de la distribuidora aunque el nombre no la
  // lleve escrita: UFD publica EHCR y EHEX en kWh (SIMULADOR-BV.md). Se validan igual que
  // una cabecera que dice kWh; una lectura excesiva se rechaza, nunca se convierte a Wh.
  //
  // Solo entran aqui CODIGOS propios de una fuente con unidad documentada. Un nombre generico
  // sin unidad (`consumo`, UFD 31/10/2026) se queda en el heuristico a proposito: cualquier
  // exportador puede llamar asi a una columna en Wh, y en 2.0TD el heuristico no se equivoca
  // con kWh (ninguna hora llega a 100 kWh). Todo alias de energia sin `wh` debe ir a esta lista
  // o registrarse como heuristico en tests/csv-hardening.test.js, que lo exige.
  const CONTRACT_KWH_HEADERS = new Set(['ehcr', 'ehex']);

  // `getRecordRows()` devuelve solo las filas con fecha y hora validas: un pie con totales
  // ("Total;;;3456") no es una hora y, al mirar la columna entera, bastaria para dividir por 1000
  // un fichero en kWh. Las cabeceras kWh se validan y las Wh no necesitan leer la columna.
  function detectUnitFactor(headerNorm, getRecordRows, columnIdx, parseNumber, mapping) {
    const declaredKwh = headerNorm.includes('kwh') || CONTRACT_KWH_HEADERS.has(headerNorm);
    if (!declaredKwh && headerNorm.includes('wh')) {
      return { factor: 0.001, converted: true };
    }

    const isConsumption = columnIdx === mapping.importIdx;
    const limit = isConsumption ? MAX_KWH_HORA_CONSUMO_DECLARADO : MAX_KWH_HORA_SOLAR_DECLARADO;
    // Se mira la columna ENTERA, no una muestra: las primeras horas pueden ser una madrugada o
    // unas vacaciones por debajo de 100 Wh y hacer pasar un fichero en Wh por kWh (x1000).
    let max = 0;
    for (const { row, fecha, hourNum } of getRecordRows()) {
      const value = parseNumber(row[columnIdx]);
      if (!Number.isFinite(value)) continue;
      if (declaredKwh && value > limit) {
        if (hourNum < 0 || hourNum > 25 || (hourNum === 25 && !esDiaCambioHorarioOctubre(fecha))) continue;
        const dateLabel = ymdLocal(fecha).split('-').reverse().join('/');
        const minute = getRowMinuteLabel(row, mapping) ?? '00';
        const energyLabel = isConsumption ? '' : columnIdx === mapping.exportIdx ? ' de excedentes' : ' de autoconsumo';
        const scopeMessage = isConsumption
          ? 'Si tienes más de 15 kW contratados, la lectura puede ser real, pero esta importación está pensada para curvas de suministros domésticos de hasta 15 kW.'
          : 'Si es una instalación de autoconsumo mayor que la de una vivienda, la lectura puede ser real, pero esta importación está pensada para curvas de suministros domésticos.';
        throw new Error(
          'Este archivo dice estar en kWh, pero tiene horas imposibles para una vivienda ' +
          `(${String(value).replace('.', ',')} kWh${energyLabel} el ${dateLabel} a ${hourNum === 1 ? 'la' : 'las'} ${hourNum}:${minute}). ` +
          'Suele pasar al abrirlo o guardarlo con Excel, que convierte "0,372" en 372: ' +
          'descarga de nuevo el archivo de tu distribuidora y súbelo tal cual, sin abrirlo antes con Excel. ' +
          'Si es un CSV y quieres ver su contenido, puedes abrirlo con el Bloc de notas. ' +
          scopeMessage
        );
      }
      if (value > max) max = value;
    }
    // En 2.0TD (tope 15 kW) ninguna hora llega a 100 kWh: un valor >= 100 solo puede ser Wh.
    if (!declaredKwh && max >= 100) {
      return { factor: 0.001, converted: true };
    }
    return { factor: 1, converted: false };
  }

  // Cuantas veces vuelve a empezar el ciclo de horas sin que cambie la fecha (la hora baja entre
  // dos filas consecutivas con la MISMA fecha). Un fichero real no lo hace nunca, y un periodo
  // exportado dos veces tampoco (repite fechas, pero no seguidas). Solo se llama al rechazar un
  // duplicado: es lo que distingue una fecha que no avanza (UFD, 27/10/2026: cuatro fechas
  // repetidas durante ~34.000 filas) de un cambio de hora, para no mandar al usuario a cambiar
  // de zona cuando la zona no es el problema.
  // Horas que trae el fichero ese dia, en su orden y sin energia: dice que convencion usa un
  // fichero que no sabemos leer (informe del 06/11/2026, que llego sin el fichero). Solo numeros.
  function etiquetasHoraDelDia(dataRows, mapping, fecha) {
    const objetivo = ymdLocal(fecha);
    const horas = [];
    for (const row of dataRows || []) {
      const { fecha: f, hourNum } = getRowDateHour(row, mapping);
      if (!(f instanceof Date) || isNaN(f.getTime()) || ymdLocal(f) !== objetivo) continue;
      horas.push(Number.isFinite(hourNum) ? String(hourNum) : '?');
      if (horas.length > 30) break;
    }
    if (!horas.length) return '';
    const lista = horas.length > 30 ? `${horas.slice(0, 30).join(', ')}…` : horas.join(', ');
    return ` Horas de ese día en el archivo (${horas.length > 30 ? 'más de 30' : horas.length} filas): ${lista}.`;
  }

  function contarReinicioHorasMismaFecha(dataRows, mapping, fecha) {
    const objetivo = ymdLocal(fecha);
    let previa = null;
    let reinicios = 0;
    for (const row of dataRows || []) {
      const { fecha: f, hourNum } = getRowDateHour(row, mapping);
      if (!(f instanceof Date) || isNaN(f.getTime()) || !Number.isFinite(hourNum)) continue;
      const clave = ymdLocal(f);
      if (previa && clave === objetivo && previa.clave === clave && hourNum < previa.hourNum) reinicios++;
      previa = { clave, hourNum };
    }
    return reinicios;
  }

  function parseEnergyTableRows(rows, options = {}) {
    const parseNumber = options.parseNumber || parseNumberFlexible;
    const headerRowIndex = Number.isFinite(options.headerRowIndex) ? options.headerRowIndex : 0;
    const separator = options.separator || null;

    if (!Array.isArray(rows) || rows.length <= headerRowIndex) {
      throw buildHeaderError('Archivo vacío o formato no reconocido.', [], { separator });
    }

    const headerRow = rows[headerRowIndex];
    if (!Array.isArray(headerRow) || headerRow.length === 0) {
      throw buildHeaderError('No se encontró una cabecera válida en el archivo.', [], { separator });
    }

    const headersNorm = normalizeHeaders(headerRow);

    // Desvío: formato mensual Datadis — debe evaluarse antes de detectColumnMapping
    // porque Datadis no tiene columna 'importacion' y la función fallaría
    if (isDatadisMonthlyFormat(headersNorm)) {
      return parseDatadisMonthlyRows(rows, options);
    }
    const monthlyLayout = getMonthlyPeriodLayout(headersNorm);
    if (monthlyLayout) {
      return parseMonthlyPeriodColumnsRows(rows, headersNorm, monthlyLayout, options);
    }

    const headersRaw = (headerRow || []).map(cell => stripBomAndTrim(cell));
    const dataRows = rows.slice(headerRowIndex + 1);
    const mapping = detectColumnMapping(headersNorm, { separator, dataRows });
    const warnings = [];
    const emptyCells = {
      import: 0,
      export: 0
    };
    const exportCoberturaDias = {};
    let exportEmptyWarning = null;

    if (Array.isArray(mapping.warnings)) warnings.push(...mapping.warnings);

    // Se revisan SIEMPRE las columnas no utilizadas, incluso cuando ya hay una exportacion
    // reconocida. De otro modo, AS_kWh podia ocultar una segunda "Inyeccion a red" y esta
    // quedaba fuera del calculo sin ningun diagnostico.
    let unmappedSolarFound = detectUnmappedSolarColumns(headersNorm, mapping, dataRows, { parseNumber });
    let mappedFallbackExportIdx = null;
    if (options.mapSafeFallbackSolarExport === true && mapping.exportIdx === null) {
      const fallbackCandidates = unmappedSolarFound.filter(c => c.fallbackExport);
      if (fallbackCandidates.length === 1) {
        mappedFallbackExportIdx = fallbackCandidates[0].index;
        mapping.exportIdx = mappedFallbackExportIdx;
        warnings.push('Importación XLSX: aplicado parser alternativo para excedentes.');
        // Recalcular el centinela con la columna ya consumida. Si queda otra exportación
        // sospechosa, el caller del Observatorio conserva su guard fail-closed.
        unmappedSolarFound = detectUnmappedSolarColumns(headersNorm, mapping, dataRows, { parseNumber });
      }
    }
    const unmappedSolarColumns = unmappedSolarFound.map(c => c.header);
    if (unmappedSolarColumns.length) {
      const policy = options.unmappedSolarPolicy === 'error' ? 'error' : 'warn';
      if (policy === 'error') {
        throw buildUnmappedSolarError(unmappedSolarColumns, headersNorm, { separator });
      }
      warnings.push(avisoSolarSinMapear(unmappedSolarColumns));
    }
    if (mapping.exportIdx === null) {
      warnings.push('No se detectaron excedentes; se importará con excedentes=0.');
    }

    const zonaFiscal = options.zonaFiscal ||
      (typeof window !== 'undefined' && window.LF?.getInputValues?.()?.zonaFiscal) ||
      'Península';
    const esCeutaMelilla = getCsvZoneProfiles(zonaFiscal).perfilPeriodos === 'ceuta-melilla';
    // Reutiliza fecha y hora en la deteccion de base, la inspeccion perezosa de unidades y
    // el bucle de importacion. Validar kWh declarados no requiere volver a interpretar fechas.
    const timedRows = dataRows.map((row) => {
      const { fecha, hourNum } = getRowDateHour(row, mapping);
      return { row, fecha, hourNum };
    });
    const hourBaseInfo = detectHourBase(timedRows, dataRows, mapping, { zonaFiscal });
    const hourBase = hourBaseInfo.base;
    const compressedSpringDates = detectCompressedSpringDates(timedRows, mapping, hourBase);
    if (hourBase === 'end') {
      warnings.push('Marcas horarias interpretadas como hora final (la lectura de las 00:00 pertenece al día anterior).');
    } else if (hourBase === 'zero' && hourBaseInfo.reason === 'explicitZero') {
      warnings.push('Ajustado formato de hora (0-23 → 1-24).');
    } else if (hourBase === 'zero' && hourBaseInfo.reason === 'periodMatch') {
      warnings.push('Formato horario inferido como 0-23 por coherencia con el periodo tarifario.');
    } else if (hourBase === 'cnmc' && hourBaseInfo.reason === 'ambiguousDefault' && compressedSpringDates.size === 0) {
      warnings.push('Formato horario ambiguo: no hay señal suficiente para distinguir 0-23 de 1-24. Se conserva 1-24 (CNMC).');
    }
    if (compressedSpringDates.size > 0) {
      warnings.push('Ajustado cambio horario de marzo (CCH-CONS 1-23 → horas reales).');
    }

    let recordRows = null;
    const getRecordRows = () => {
      if (!recordRows) {
        recordRows = timedRows.filter(({ fecha, hourNum }) => Boolean(fecha) && Number.isFinite(hourNum));
      }
      return recordRows;
    };
    const importRes = detectUnitFactor(headersNorm[mapping.importIdx], getRecordRows, mapping.importIdx, parseNumber, mapping);
    const exportRes = mapping.exportIdx !== null
      ? detectUnitFactor(headersNorm[mapping.exportIdx], getRecordRows, mapping.exportIdx, parseNumber, mapping)
      : { factor: 1, converted: false };
    const autoRes = mapping.autoconsumoIdx !== null
      ? detectUnitFactor(headersNorm[mapping.autoconsumoIdx], getRecordRows, mapping.autoconsumoIdx, parseNumber, mapping)
      : { factor: 1, converted: false };

    const importFactor = importRes.factor;
    const exportFactor = exportRes.factor;
    const autoconsumoFactor = autoRes.factor;

    if (importRes.converted || exportRes.converted || autoRes.converted) {
      const convertedFields = [];
      if (importRes.converted) convertedFields.push('consumo');
      if (exportRes.converted) convertedFields.push('excedentes');
      if (autoRes.converted) convertedFields.push('autoconsumo');
      warnings.push(`Valores en Wh detectados (${convertedFields.join(', ')}); convertidos a kWh.`);
    }

    const springEndShiftDates = hourBase === 'end'
      ? detectSpringEndShiftDates(dataRows, mapping, zonaFiscal)
      : new Set();
    const autumnEndRepeatDates = hourBase === 'end'
      ? detectAutumnEndRepeatDates(dataRows, mapping, zonaFiscal)
      : new Set();
    const cnmcEndMarkDates = hourBase === 'cnmc'
      ? detectCnmcEndMarkDates(dataRows, mapping, zonaFiscal)
      : { autumn: new Set(), spring: new Set() };
    const resolveHour = buildHourResolver(mapping, hourBase, { zonaFiscal, compressedSpringDates, springEndShiftDates, autumnEndRepeatDates, cnmcEndMarkDates });
    const records = [];
    // fecha|hora -> minutos explicitos de la primera fila (o null), para distinguir un
    // periodo duplicado de una curva con varias lecturas por hora.
    const seenDateHour = new Map();
    // fecha|hora -> contenido ORIGINAL de la fila aceptada (todas las celdas, recortadas). Una fila
    // repetida identica celda a celda no suma nada nuevo (Viesgo exporta dias enteros dos veces,
    // 07/11/2026): se ignora y se avisa. Se compara la fila cruda y no los valores interpretados para
    // que minuto, periodo, real/estimada, celda vacia frente a cero y CUPS cuenten como diferencia
    // (revision ChatGPT 07/11/2026). Cualquier diferencia sigue cancelando: no se elige cual vale.
    const seenFilaCruda = new Map();
    let duplicadasIdenticasCount = 0;
    // Clave fecha|hora de la ultima fila ACEPTADA o ABSORBIDA como copia. Una fila invalida en medio
    // no la cambia, para no romper la secuencia (revision ChatGPT 07/11/2026); las copias absorbidas
    // si, porque dentro de un bloque copiado cada fila sigue a la anterior del bloque. Una copia PEGADA a su original (misma hora en
    // filas consecutivas) no se absorbe: es la forma de una curva cuartohoraria sin minutos con
    // cuartos iguales, y quedarse con una perderia energia (revision ChatGPT 07/11/2026). Las copias
    // reales vistas (Viesgo) vienen en bloque aparte: el dia entero y despues el dia otra vez.
    // LIMITE ACEPTADO: cualquier repeticion con valores distintos cancela el fichero entero, asi que
    // solo se perderia energia si TODAS las repeticiones son identicas (curva subhoraria sin minutos
    // con los cuartos de CADA hora iguales entre si, aunque varien de una hora a otra; p. ej. un
    // perfil estimado repartido en cuartos iguales y ordenado por bloques). Ese fichero es indistinguible de una exportacion duplicada; no se persigue mas.
    let claveAnterior = null;
    let autoconsumoInvalidoCount = 0;
    let totalRows = 0;
    let parsedRows = 0;
    let exportValoresPresentes = 0;
    let simultaneousCount = 0;
    let outOfRangeCount = 0;
    let h25DiscardedCount = 0;
    // Filas descartadas por su contenido. La matriz horaria ya avisaba de sus descartes; esta
    // ruta los omitia en silencio y, por debajo del umbral del 50 %, un fichero podia perder
    // una parte de su consumo sin que nadie lo supiera (ronda 43).
    let fechaHoraInvalidaCount = 0;
    let noNumericoCount = 0;
    let negativoCount = 0;
    const threshold = 1e-6;

    const isEmptyCell = isNoDataCellValue;
    const columnLabel = (idx) => headersRaw[idx] || headersNorm[idx] || `columna ${idx + 1}`;

    for (const timedRow of timedRows) {
      const { row } = timedRow;
      if (!row || !Array.isArray(row)) continue;
      const hasData = row.some(cell => String(cell ?? '').trim() !== '');
      if (!hasData) continue;
      totalRows++;

      let { fecha, hourNum } = timedRow;
      if (hourBase === 'end' && fecha instanceof Date && hourNum === 0) {
        fecha = new Date(fecha.getFullYear(), fecha.getMonth(), fecha.getDate() - 1);
        hourNum = 24;
      }

      if (!fecha || !Number.isFinite(hourNum)) {
        // Una fila sin fecha ni hora (pie con totales, notas) no es un dato perdido.
        const tiempoVacio = mapping.fechaHoraIdx !== null && mapping.fechaHoraIdx !== undefined
          ? isEmptyCell(row[mapping.fechaHoraIdx])
          : isEmptyCell(row[mapping.fechaIdx]) && isEmptyCell(row[mapping.horaIdx]);
        if (!tiempoVacio) fechaHoraInvalidaCount++;
        continue;
      }
      const hora = resolveHour(fecha, hourNum, mapping.invVerIdx !== null ? row[mapping.invVerIdx] : null);
      if (!Number.isFinite(hora) || hora < 1 || hora > 25) {
        fechaHoraInvalidaCount++;
        continue;
      }
      // Igual que en la matriz H01..H25: la clave CNMC 25 solo existe el último
      // domingo de octubre. Aceptarla cualquier otro día crea una hora inexistente
      // que no puede cruzarse con PVPC y distorsiona la curva importada.
      if (hora === 25 && !esDiaCambioHorarioOctubre(fecha)) {
        h25DiscardedCount++;
        continue;
      }

      // Antes de cualquier contador (celdas vacias, neteo): una copia ignorada no debe inflar avisos.
      // Fuera del dia del cambio de hora de octubre: ahi una hora repetida puede ser real o una zona
      // mal elegida, y lo corrige el usuario con el aviso de siempre.
      const dateHourKey = `${ymdLocal(fecha)}|${hora}`;
      // JSON y no un join con separador: conserva los limites de cada celda.
      const filaCruda = JSON.stringify(row.map(cell => String(cell ?? '').trim()));
      const pegadaAlOriginal = claveAnterior === dateHourKey;
      if (seenFilaCruda.get(dateHourKey) === filaCruda && !pegadaAlOriginal && !esDiaCambioHorarioOctubre(fecha)) {
        duplicadasIdenticasCount++;
        claveAnterior = dateHourKey;
        continue;
      }

      let importRaw = 0;
      if (mappedFallbackExportIdx === null) {
        importRaw = parseNumber(row[mapping.importIdx]);
        if (!Number.isFinite(importRaw)) {
          if (isEmptyCell(row[mapping.importIdx])) {
            importRaw = 0;
            emptyCells.import += 1;
          } else {
            noNumericoCount++;
            continue;
          }
        }
        if (importRaw < 0) {
          negativoCount++;
          continue;
        }
      }

      let exportRaw = 0;
      let exportCeldaVacia = false;
      if (mapping.exportIdx !== null) {
        exportRaw = parseNumber(row[mapping.exportIdx]);
        if (!Number.isFinite(exportRaw)) {
          if (isEmptyCell(row[mapping.exportIdx])) {
            exportRaw = 0;
            exportCeldaVacia = true;
            emptyCells.export += 1;
          } else {
            noNumericoCount++;
            continue;
          }
        }
        if (exportRaw < 0) {
          negativoCount++;
          continue;
        }
      }

      let autoconsumoRaw = 0;
      if (mapping.autoconsumoIdx !== null) {
        const auto = parseNumber(row[mapping.autoconsumoIdx]);
        if (Number.isFinite(auto) && auto >= 0) autoconsumoRaw = auto;
        // Informativo (no entra en el calculo), pero no se pone a 0 en silencio.
        else if (!isEmptyCell(row[mapping.autoconsumoIdx])) autoconsumoInvalidoCount++;
      }

      const importKwh = importRaw * importFactor;
      const exportKwh = exportRaw * exportFactor;
      const autoconsumo = autoconsumoRaw * autoconsumoFactor;

      if (importKwh > MAX_KWH_HORARIOS || exportKwh > MAX_KWH_HORARIOS) {
        outOfRangeCount++;
        continue;
      }

      if (importKwh > threshold && exportKwh > threshold) {
        simultaneousCount++;
      }

      // El alias solar adicional del Observatorio representa exportación ya medida, no
      // una lectura bidireccional que deba netearse contra el consumo. Se conserva la
      // semántica histórica de su fallback (kWh=0, excedente=exportación), pero ahora fecha,
      // hora, DST, unidades, duplicados y límites pasan por este parser canónico.
      const kwh = mappedFallbackExportIdx !== null ? 0 : Math.max(importKwh - exportKwh, 0);
      const excedente = mappedFallbackExportIdx !== null ? exportKwh : Math.max(exportKwh - importKwh, 0);

      const esReal = mapping.realEstimadoIdx === null ? null : clasificarMetodoLectura(row[mapping.realEstimadoIdx]);

      // Si el CSV trae columna de periodo, usarla
      // Si no, calcular automáticamente para evitar divergencias aguas abajo
      // EXCEPTO en Ceuta/Melilla: sus limites P1/P2/P3 estan desplazados respecto a Peninsula,
      // asi que una columna Periodo del fichero (calculada por la distribuidora con OTRA zona)
      // no es fiable aqui — se recalcula siempre por fecha/hora, igual que ya hace
      // bv-sim-monthly.js para el simulador solar. Esto mantiene home y BV de acuerdo.
      let periodo;
      if (mappedFallbackExportIdx !== null) {
        // El Observatorio no consume periodos tarifarios en este fallback; mantener null como
        // hacía la ruta anterior evita introducir una semántica nueva al eliminar el parser local.
        periodo = null;
      } else if (esCeutaMelilla) {
        periodo = getPeriodoHorarioCSV(fecha, hora, zonaFiscal);
      } else if (mapping.periodoIdx !== null) {
        periodo = mapPeriodoLabel(row[mapping.periodoIdx]);
      } else {
        // Calcular periodo automáticamente usando la función canónica
        // Obtener zona: priorizar options.zonaFiscal (BV), fallback a comparador principal
        periodo = getPeriodoHorarioCSV(fecha, hora, zonaFiscal);
      }

      const minuteLabel = getRowMinuteLabel(row, mapping);
      if (seenDateHour.has(dateHourKey)) {
        const previousMinuteLabel = seenDateHour.get(dateHourKey);
        if (previousMinuteLabel !== null && minuteLabel !== null && previousMinuteLabel !== minuteLabel) {
          throw buildImportError(
            `Hay varias lecturas dentro de la misma hora (${ymdLocal(fecha)}, hora ${hora}: ` +
            `minutos ${previousMinuteLabel} y ${minuteLabel}). El archivo parece una curva ` +
            'cuartohoraria o semihoraria y aquí se necesita la curva horaria (una fila por hora). ' +
            'La importación se ha cancelado; no se ha incorporado ningún dato de este archivo. ' +
            'Vuelve a descargar el consumo eligiendo datos horarios.',
            { headersNorm, separator }
          );
        }
        // El dia del cambio de hora de octubre la hora repetida no es la misma en la Peninsula
        // (02:00) que en Canarias (01:00): un fichero de una zona importado con la otra choca aqui
        // aunque no tenga ninguna fila repetida de verdad.
        // Con la fecha sin avanzar (varias jornadas completas bajo el mismo dia) cambiar la zona
        // no arregla nada, aunque el primer choque caiga en el cambio de hora: se dice la causa.
        const reinicios = contarReinicioHorasMismaFecha(dataRows, mapping, fecha);
        const consejoDuplicado = reinicios >= 2
          ? `La fecha no avanza: ${ymdLocal(fecha)} se repite en al menos ${reinicios + 1} jornadas completas, con las ` +
            'horas empezando de nuevo sin que cambie el día. No parece una curva horaria real (una fila ' +
            'por hora y día) y cambiar la zona no lo arregla. Vuelve a descargar el consumo horario.'
          : esDiaCambioHorarioOctubre(fecha)
          ? 'Ese día es el cambio de hora de octubre, que repite una hora distinta en la Península y en ' +
            'Canarias: si el archivo es de una zona y has elegido la otra, cambia la zona y vuelve a ' +
            'importarlo. Si la zona es la correcta, revisa que no se exportara dos veces el mismo periodo.' +
            etiquetasHoraDelDia(dataRows, mapping, fecha)
          : 'Revisa el archivo: probablemente se exportó o se pegó dos veces el mismo periodo.';
        throw buildImportError(
          `Hay filas duplicadas para la misma fecha y hora (${ymdLocal(fecha)}, hora ${hora}). ` +
          'La importación se ha cancelado; no se ha incorporado ningún dato de este archivo. ' +
          consejoDuplicado,
          { headersNorm, separator }
        );
      }
      seenDateHour.set(dateHourKey, minuteLabel);
      seenFilaCruda.set(dateHourKey, filaCruda);
      claveAnterior = dateHourKey;

      records.push({
        fecha,
        hora,
        kwh,
        excedente,
        autoconsumo,
        periodo,
        esReal
      });
      parsedRows++;
      // Solo cuenta lo que de verdad entra: una fila descartada despues (fuera de rango, formato)
      // no puede opinar sobre si la columna de excedentes trae datos o no.
      if (mapping.exportIdx !== null && !exportCeldaVacia) exportValoresPresentes++;
      if (mapping.exportIdx !== null) {
        // Cobertura del vertido DIA A DIA, sobre registros aceptados. El total de celdas vacias
        // no distingue unas horas sueltas de un tramo final que la distribuidora aun no ha
        // publicado (visto en i-DE: consumo de octubre presente y vertido vacio en todo el mes).
        // Por dia y no por mes, para detectar tambien un mes final publicado solo en parte.
        const diaClave = ymdLocal(fecha);
        const cob = exportCoberturaDias[diaClave] || (exportCoberturaDias[diaClave] = {
          horas: 0,
          vacias: 0,
          ultimaHoraVacia: null,
          ultimaHoraCero: null,
          ultimaHoraConDato: null
        });
        cob.horas++;
        if (exportCeldaVacia) cob.vacias++;
        const ultimaHoraDia = esDiaCambioHorarioOctubre(fecha) ? 25 : 24;
        if (hora === ultimaHoraDia) {
          cob.ultimaHoraVacia = exportCeldaVacia;
          // Cero EXPLICITO: solo esto prueba que la distribuidora escribe los ceros. Un vertido
          // positivo nocturno (p. ej. con bateria) es dato publicado, pero no dice nada de como
          // escribe la distribuidora las horas sin vertido.
          cob.ultimaHoraCero = !exportCeldaVacia && exportRaw === 0;
        }
        if (!exportCeldaVacia && (cob.ultimaHoraConDato === null || hora > cob.ultimaHoraConDato)) {
          cob.ultimaHoraConDato = hora;
        }
      }
    }

    // Las copias identicas ignoradas son filas BIEN interpretadas: tres copias del mismo fichero no
    // pueden rechazarse por "la mayoria de filas no se pudo interpretar".
    const filasInterpretadas = parsedRows + duplicadasIdenticasCount;
    if (totalRows > 0 && filasInterpretadas / totalRows < 0.5) {
      // Si los contadores explican el rechazo, se dice la causa en vez de culpar al separador.
      // Redaccion elegida para que csvErrorCodeForTracking siga dando 'filas-invalidas': nada
      // de "valores no numericos" ni "columna", que casan antes con otros codigos.
      const causas = [
        [fechaHoraInvalidaCount, 'con fecha u hora no reconocidas'],
        [noNumericoCount, 'con un consumo o excedente que no es un número'],
        [negativoCount, 'con valores negativos'],
        [outOfRangeCount, 'con valores superiores a 10.000 kWh'],
        [h25DiscardedCount, 'con hora 25 fuera del cambio de hora de octubre']
      ].filter(([n]) => n > 0);
      const explicadas = causas.reduce((acc, [n]) => acc + n, 0);
      const mensaje = explicadas > 0 && explicadas * 2 >= totalRows - filasInterpretadas
        ? `La mayoría de filas no se pudo interpretar: ${causas.map(([n, texto]) => `${n} ${texto}`).join(', ')}.`
        : 'La mayoría de filas no se pudo interpretar; probable separador o cabecera incorrecta.';
      throw buildHeaderError(mensaje, headersNorm, { separator });
    }

    if (emptyCells.import > 0) {
      warnings.push(`Se encontraron ${emptyCells.import} celdas vacías o "Sin dato" en la columna ${columnLabel(mapping.importIdx)}; interpretadas como 0.`);
    }
    if (mapping.exportIdx !== null && emptyCells.export > 0) {
      // Una columna de excedentes vacia DE ARRIBA A ABAJO no es un hueco de datos: es que el
      // suministro no vierte, o que la distribuidora no informa esa magnitud. Avisar de "8757
      // celdas vacias" con signo de alarma asusta por algo normal en cualquier casa sin placas.
      // Se usa el mismo mensaje sereno que cuando la columna ni siquiera viene. Faltar ALGUNAS
      // celdas si merece el aviso: ahi el total queda por debajo del real y conviene saberlo.
      // Para el consumo no se hace esta excepcion: una columna de consumo vacia entera es un
      // problema, no una situacion corriente.
      //
      // La condicion mira PRESENCIAS, no ausencias. Comparar el contador de vacios contra el de
      // filas parseadas era engañoso en las dos direcciones, porque el primero se incrementa
      // antes de que la fila pueda descartarse: con `===` un fichero legitimo volvia al aviso
      // alarmista, y con `>=` un fichero CON excedentes reales podia anunciar que no habia
      // ninguno (fila valida con 1,0 kWh + fila descartada por rango + fila vacia = 2 vacios y 2
      // parseadas). Contar cuantos registros ACEPTADOS traen dato no admite esa ambiguedad.
      const columnaVaciaEntera = parsedRows > 0 && exportValoresPresentes === 0;
      if (columnaVaciaEntera) {
        // Columna presente y vacia de arriba a abajo: el fichero no informa del vertido. No es lo
        // mismo que "no hay excedentes" (eso solo lo dicen ceros explicitos): en una casa sin
        // placas es lo normal, pero con placas es que la distribuidora no lo ha publicado.
        warnings.push(AVISO_VERTIDO_COLUMNA_VACIA);
      } else {
        // Se devuelve la referencia para que un consumidor que descarte meses (simulador solar)
        // pueda sustituir este recuento por uno que ya no cuente las celdas de esos meses.
        exportEmptyWarning = `Se encontraron ${emptyCells.export} celdas vacías o "Sin dato" en la columna ${columnLabel(mapping.exportIdx)}; interpretadas como 0.`;
        warnings.push(exportEmptyWarning);
      }
    }
    if (simultaneousCount > 0) {
      warnings.push(`Neteo horario aplicado en ${simultaneousCount} filas con consumo y excedentes simultáneos.`);
    }
    if (autoconsumoInvalidoCount > 0) {
      warnings.push(`Se encontraron ${autoconsumoInvalidoCount} valores no válidos o negativos en la columna ${columnLabel(mapping.autoconsumoIdx)}; interpretados como 0 (el autoconsumo es informativo y no entra en el cálculo).`);
    }
    if (duplicadasIdenticasCount > 0) {
      warnings.push(`Se ignoraron ${duplicadasIdenticasCount} filas repetidas con la misma fecha, hora y valores (el archivo las traía duplicadas); cada hora se ha contado una sola vez. Si tu archivo es de lecturas cada 15 minutos, descarga la curva horaria.`);
    }
    if (fechaHoraInvalidaCount > 0) {
      warnings.push(`Se descartaron ${fechaHoraInvalidaCount} filas con fecha u hora no reconocidas.`);
    }
    if (noNumericoCount > 0) {
      warnings.push(`Se descartaron ${noNumericoCount} filas con valores no numéricos.`);
    }
    if (negativoCount > 0) {
      warnings.push(`Se descartaron ${negativoCount} filas con valores negativos.`);
    }
    if (outOfRangeCount > 0) {
      warnings.push(`Se descartaron ${outOfRangeCount} filas con valores horarios superiores a 10.000 kWh.`);
    }
    if (h25DiscardedCount > 0) {
      warnings.push(`Se descartaron ${h25DiscardedCount} filas con hora 25 en días que no son el cambio de hora de octubre.`);
    }

    return {
      records,
      warnings,
      hasExcedenteColumn: mapping.exportIdx !== null,
      hasAutoconsumoColumn: mapping.autoconsumoIdx !== null,
      // { 'AAAA-MM-DD': { horas, vacias, ultimaHoraVacia, ultimaHoraCero, ultimaHoraConDato } }; null sin columna.
      exportCoberturaDias: mapping.exportIdx !== null ? exportCoberturaDias : null,
      exportEmptyWarning,
      // Metadato estructurado para los consumidores que tienen su propio parser
      // alternativo: les permite distinguir "el fallback resolvio la columna" de
      // "nadie la resolvio y los excedentes van a quedar en cero".
      unmappedSolarColumns,
      // Indices en la MISMA fila de cabecera que ha recibido este parser. Es la unica clave
      // de union fiable para un consumidor que normaliza los nombres de otra manera.
      unmappedSolarIndices: unmappedSolarFound.map(c => c.index),
      // Subconjunto cuya semantica permite que el observatorio lo use como excedentes.
      // Evita que el consumidor mantenga una segunda heuristica de nombres divergente.
      unmappedSolarFallbackExportIndices: unmappedSolarFound
        .filter(c => c.fallbackExport)
        .map(c => c.index),
      headersNorm
    };
  }

  // ===== MATRIZ HORARIA (Fecha + H01..H24) =====
  // Implementacion unica para home y solar. Antes estaba duplicada en lf-csv-import.js y
  // bv/bv-import.js con politicas divergentes: la home convertia negativos a 0 y avisaba,
  // el solar los conservaba tal cual, y ninguna de las dos aplicaba el limite de 10.000 kWh
  // ni rechazaba una matriz entera de texto.
  function isHourlyMatrixHeaderRow(row) {
    if (!Array.isArray(row)) return false;
    for (let h = 1; h <= 24; h++) {
      const expected = `H${String(h).padStart(2, '0')}`;
      if (String(row[h] ?? '').trim().toUpperCase() !== expected) return false;
    }
    return true;
  }

  // El dia corto es el ULTIMO domingo de marzo. La hora local que desaparece depende
  // de la zona: 02:00 en Peninsula y 01:00 en Canarias.
  function esDiaCambioHorarioMarzo(fecha) {
    if (!(fecha instanceof Date) || isNaN(fecha.getTime())) return false;
    if (fecha.getMonth() !== 2) return false; // 2 = marzo
    if (fecha.getDay() !== 0) return false;   // 0 = domingo
    return fecha.getDate() + 7 > 31;
  }

  // La hora 25 solo existe el dia en que termina el horario de verano: el ULTIMO domingo
  // de octubre. La hora repetida es 02:00 en Peninsula y 01:00 en Canarias.
  function esDiaCambioHorarioOctubre(fecha) {
    if (!(fecha instanceof Date) || isNaN(fecha.getTime())) return false;
    if (fecha.getMonth() !== 9) return false; // 9 = octubre
    if (fecha.getDay() !== 0) return false;   // 0 = domingo
    // Ultimo domingo: no queda ningun otro domingo despues dentro de octubre.
    return fecha.getDate() + 7 > 31;
  }

  // Solo se acepta una columna de hora 25 si la cabecera la declara explicitamente como
  // H25. Sin esto, una columna final de "Total diario" entraba como consumo de la hora 25.
  function matrixHasH25Column(headerRow) {
    return Array.isArray(headerRow) && String(headerRow[25] ?? '').trim().toUpperCase() === 'H25';
  }

  // Ventana de 30 filas, igual que la deteccion tabular (antes eran 10, asi que un Excel
  // con mas de 10 lineas de preambulo fallaba aunque la matriz estuviera bien formada).
  function findHourlyMatrixHeaderRow(data, maxRows = 30) {
    const rows = data || [];
    const limit = Math.min(maxRows, rows.length);
    for (let i = 0; i < limit; i++) {
      if (isHourlyMatrixHeaderRow(rows[i])) return i;
    }
    return -1;
  }

  // options.computePeriodo:
  //   true  (por defecto) -> se calcula el periodo tarifario aqui. Es lo que necesita la home.
  //   false -> se deja `periodo: null`. Lo necesita el simulador solar, porque
  //            bucketizeByMonth RESPETA record.periodo si viene relleno (salvo Ceuta/Melilla),
  //            y a la hora de importar todavia no se conoce la zona definitiva.
  function parseHourlyMatrixRows(data, headerRowIndex, options = {}) {
    const parseNumber = options.parseNumber || parseNumberFlexible;
    const computePeriodo = options.computePeriodo !== false;
    const zonaFiscal = options.zonaFiscal
      || (typeof window !== 'undefined' && window.LF?.getInputValues?.()?.zonaFiscal)
      || 'Península';

    const records = [];
    const seenDates = new Set();
    const counters = { sinDato: 0, negativos: 0, fueraDeRango: 0, noNumericos: 0, h25Descartada: 0 };
    let nonEmptyCells = 0;
    let validCells = 0;

    // La hora 25 exige que la cabecera la declare. Antes se leia row[25] siempre que
    // trajera algo, asi que una columna final de "Total diario" se importaba como el
    // consumo de la hora 25, y ademas cualquier dia del año.
    const hasH25 = matrixHasH25Column(data[headerRowIndex]);
    const lastHour = hasH25 ? 25 : 24;

    for (let i = headerRowIndex + 1; i < data.length; i++) {
      const row = data[i];
      if (!row || row.length < 2) continue;

      const fecha = parseDateFlexible(row[0]);
      if (!fecha) continue;

      const recordsBeforeRow = records.length;

      for (let h = 1; h <= lastHour; h++) {
        const raw = row[h];
        if (h === 25) {
          if (raw === undefined || raw === null || String(raw).trim() === '') continue;
          // Declarada en cabecera, pero la hora 25 solo existe el ultimo domingo de octubre.
          if (!esDiaCambioHorarioOctubre(fecha)) { counters.h25Descartada++; continue; }
        }

        const isEmpty = isNoDataCellValue(raw);
        if (!isEmpty) nonEmptyCells++;

        const kwh = parseNumber(raw);

        // Vacio o marcador conocido -> 0 con aviso. Conserva la hora en la curva.
        if (isEmpty) {
          if (h === 25) continue;
          counters.sinDato++;
          records.push(buildMatrixRecord(fecha, h, 0, zonaFiscal, computePeriodo));
          continue;
        }
        // Texto arbitrario -> se descarta la hora. No hay 0 defendible.
        if (!Number.isFinite(kwh)) {
          counters.noNumericos++;
          continue;
        }
        // Negativo -> se descarta la hora. El motor PVPC ya ignora las horas a 0
        // (js/pvpc.js hace Math.max(0, kwh) y salta si es 0), asi que convertirlo a 0 no
        // conservaria cobertura y en cambio ampliaria el rango de descarga de precios.
        if (kwh < 0) {
          counters.negativos++;
          continue;
        }
        if (kwh > MAX_KWH_HORARIOS) {
          counters.fueraDeRango++;
          continue;
        }

        validCells++;
        records.push(buildMatrixRecord(fecha, h, kwh, zonaFiscal, computePeriodo));
      }

      // Una fecha solo cuenta como "vista" si la fila realmente aporto algun registro
      // importable: una fila con fecha valida pero todas sus horas descartadas (texto,
      // negativo, fuera de rango, H25 fuera de fecha) no debe bloquear como duplicada una
      // fila posterior valida del mismo dia.
      if (records.length > recordsBeforeRow) {
        const dateKey = ymdLocal(fecha);
        if (seenDates.has(dateKey)) {
          throw buildImportError(
            `Hay un día duplicado en la matriz horaria (${dateKey}). ` +
            'La importación se ha cancelado; no se ha incorporado ningún dato de este archivo. ' +
            'Revisa el archivo: probablemente se exportó o se pegó dos veces la misma fila.',
            { headersNorm: normalizeHeaders(data[headerRowIndex] || []) }
          );
        }
        seenDates.add(dateKey);
      }
    }

    const invalidCells = counters.negativos + counters.fueraDeRango + counters.noNumericos;

    if (validCells === 0) {
      // "filas invalidas" y no "cabecera no detectada": la cabecera H01..H24 SI se
      // reconocio, el problema esta en los datos.
      throw buildImportError(
        'La mayoría de filas no se pudo interpretar: la matriz horaria no contiene ningún valor numérico válido.',
        { headersNorm: normalizeHeaders(data[headerRowIndex] || []) }
      );
    }
    if (nonEmptyCells > 0 && invalidCells / nonEmptyCells >= 0.5) {
      throw buildImportError(
        `La matriz horaria tiene ${invalidCells} de ${nonEmptyCells} celdas con valores no interpretables; probable formato incorrecto.`,
        { headersNorm: normalizeHeaders(data[headerRowIndex] || []) }
      );
    }

    const warnings = ['No se detectaron excedentes; se importará con excedentes=0.'];
    if (counters.sinDato > 0) {
      warnings.push(`Se encontraron ${counters.sinDato} horas sin dato en la matriz; interpretadas como 0 kWh.`);
    }
    if (counters.noNumericos > 0) {
      warnings.push(`Se descartaron ${counters.noNumericos} horas con valores no numéricos.`);
    }
    if (counters.negativos > 0) {
      warnings.push(`Se descartaron ${counters.negativos} horas con consumo negativo.`);
    }
    if (counters.fueraDeRango > 0) {
      warnings.push(`Se descartaron ${counters.fueraDeRango} horas con valores superiores a 10.000 kWh.`);
    }
    if (counters.h25Descartada > 0) {
      warnings.push(`Se descartaron ${counters.h25Descartada} valores de la columna H25 en días que no son el cambio de hora de octubre.`);
    }

    return {
      records,
      warnings,
      hasExcedenteColumn: false,
      hasAutoconsumoColumn: false,
      matrixCounters: counters
    };
  }

  // Descartar una hora no desplaza las demas: cada registro lleva su `hora` explicita.
  function buildMatrixRecord(fecha, hora, kwh, zonaFiscal, computePeriodo) {
    return {
      fecha,
      hora, // H01 => 1 (00:00-01:00) ... H24 => 24 (23:00-24:00)
      kwh,
      excedente: 0,
      autoconsumo: 0,
      periodo: computePeriodo ? getPeriodoHorarioCSV(fecha, hora, zonaFiscal) : null,
      esReal: true
    };
  }

  function parseCSVToRows(fileContent) {
    const lines = String(fileContent || '').split(/\r?\n/);
    if (!lines.length) {
      throw buildHeaderError('CSV vacío o inválido.', [], { separator: null });
    }

    const separator = detectCSVSeparatorFromLines(lines, 30);
    const headerInfo = detectHeaderRow(lines, separator, 30);
    if (headerInfo.index === -1) {
      const fallbackLine = lines.find(line => stripBomAndTrim(line));
      const fallbackHeaders = fallbackLine ? normalizeHeaders(splitCSVLine(fallbackLine, separator)) : [];
      throw buildHeaderError(
        'No se pudo detectar la cabecera del CSV.',
        fallbackHeaders,
        { separator }
      );
    }

    const rows = [];
    const headerRow = splitCSVLine(lines[headerInfo.index], separator);
    const headerNorm = normalizeHeaders(headerRow);
    rows.push(headerRow);
    for (let i = headerInfo.index + 1; i < lines.length; i++) {
      const line = lines[i];
      if (!stripBomAndTrim(line)) continue;
      const row = splitCSVLine(line, separator);
      if (row.length === headerNorm.length && row.every((cell, j) => normalizeHeaderName(cell) === headerNorm[j])) continue;
      rows.push(row);
    }

    return { rows, separator, headerRowIndex: 0 };
  }

  function findEnergyHeaderRow(dataRows, maxRows = 30) {
    const candidates = dataRows || [];
    let scanned = 0;
    let best = { score: -1, headersNorm: [] };
    for (let i = 0; i < candidates.length && scanned < maxRows; i++) {
      const row = candidates[i];
      if (!row || !Array.isArray(row)) continue;
      const hasContent = row.some(cell => stripBomAndTrim(cell));
      if (!hasContent) continue;
      scanned++;
      const headersNorm = normalizeHeaders(row);
      const { score, hasFecha, hasEnergy } = scoreHeaderRow(headersNorm);
      if (score > best.score) best = { score, headersNorm };
      if (!meetsMinColumns(headersNorm)) continue;
      if ((score >= 3 && hasFecha && hasEnergy) || isMonthlyPeriodColumnsFormat(headersNorm)) {
        return { index: i, headersNorm, bestCandidateNorm: headersNorm };
      }
    }
    return { index: -1, headersNorm: [], bestCandidateNorm: best.headersNorm };
  }

  function guessEnergyHeaderRow(dataRows, maxRows = 30) {
    return findEnergyHeaderRow(dataRows, maxRows).index;
  }

  // Mejor fila candidata a cabecera cuando la deteccion falla. Sirve para que el mensaje
  // de error local diga que columnas se vieron en vez de "(sin cabeceras)".
  // Nunca viaja a analitica: solo al mensaje que ve el usuario.
  function bestEnergyHeaderCandidate(dataRows, maxRows = 30) {
    return findEnergyHeaderRow(dataRows, maxRows).bestCandidateNorm;
  }

  // ===== FESTIVOS Y PERIODOS TARIFARIOS =====

  /**
   * Fuente única de los festivos nacionales españoles de fecha FIJA (MM-DD)
   * según CNMC Circular 3/2020 (BOE-A-2020-1066). EXCLUYE festivos móviles
   * (Viernes Santo, Corpus Christi). También se consume desde pvpc.js para
   * evitar divergencia entre el motor PVPC y la clasificación CSV.
   * @type {ReadonlySet<string>}
   */
  const FESTIVOS_NACIONALES_MMDD = Object.freeze(new Set([
    '01-01', // Año Nuevo
    '01-06', // Reyes
    '05-01', // Día del Trabajo
    '08-15', // Asunción
    '10-12', // Fiesta Nacional
    '11-01', // Todos los Santos
    '12-06', // Constitución
    '12-08', // Inmaculada
    '12-25'  // Navidad
  ]));

  /**
   * Comprueba si una cadena 'MM-DD' corresponde a un festivo nacional fijo.
   * Acepta solo strings de formato exacto 'MM-DD'; cualquier otra entrada
   * devuelve false (defensivo). Es la API pública compartida con pvpc.js.
   *
   * @param {string} mmdd - Cadena en formato 'MM-DD'
   * @returns {boolean}
   */
  function esFestivoNacionalMmdd(mmdd) {
    if (typeof mmdd !== 'string' || mmdd.length !== 5 || mmdd[2] !== '-') return false;
    return FESTIVOS_NACIONALES_MMDD.has(mmdd);
  }

  /**
   * Caché de festivos por año para optimizar cálculos repetidos.
   * Reduce complejidad de O(n) a O(1) para cada año único.
   * @type {Map<number, Set<string>>}
   */
  const _festivosCache = new Map();

  /**
   * Retorna los festivos nacionales españoles para un año (CNMC Circular 3/2020).
   * Solo incluye festivos de fecha FIJA (excluyendo móviles como Viernes Santo).
   * Incluye: Año Nuevo, Reyes, 1 Mayo, 15 Agosto, 12 Octubre,
   * 1 Noviembre, 6/8/25 Diciembre.
   * Usa caché interno para mejorar performance.
   *
   * Nota: Viernes Santo (móvil) está EXCLUIDO según CNMC BOE-A-2020-1066
   * "días festivos de ámbito nacional con exclusión de los que no tienen fecha fija"
   *
   * @param {number} year - Año
   * @returns {Set<string>} Set de fechas en formato 'yyyy-mm-dd'
   */
  function getFestivosNacionales(year) {
    const y = Number(year);
    if (!Number.isFinite(y) || y < 1) return new Set();

    // Retornar desde caché si existe
    if (_festivosCache.has(y)) return _festivosCache.get(y);

    const festivos = [];
    for (const mmdd of FESTIVOS_NACIONALES_MMDD) {
      festivos.push(`${y}-${mmdd}`);
    }

    const set = new Set(festivos);
    _festivosCache.set(y, set);
    return set;
  }

  /**
   * Determina el periodo tarifario (P1/P2/P3) para una fecha y hora dadas.
   * Reglas CNMC Circular 3/2020 para tarifa 2.0TD:
   * - P3 (Valle): 0-8h, fines de semana, festivos nacionales
   * - P1 (Punta): según zona (ver abajo)
   * - P2 (Llano): resto de horas (laborables)
   *
   * Zonas soportadas (CNMC):
   * - Península/Baleares/Canarias: P1 = 10-14h y 18-22h
   * - Ceuta/Melilla: P1 = 11-15h y 19-23h
   *
   * @param {Date} fecha - Fecha a evaluar
   * @param {number} hora - Hora CNMC (1-24, donde 1 = 00:00-01:00)
   * @param {string} zona - Zona geográfica ('peninsula'|'ceutaMelilla'). Default: 'peninsula'
   * @returns {string} 'P1', 'P2' o 'P3'
   */
  function getPeriodoHorarioCSV(fecha, hora, zona = 'peninsula') {
    const diaSemana = fecha.getDay(); // 0=domingo, 6=sábado
    const esFinde = diaSemana === 0 || diaSemana === 6;

    // Formatear fecha como yyyy-mm-dd
    const year = fecha.getFullYear();
    const month = String(fecha.getMonth() + 1).padStart(2, '0');
    const day = String(fecha.getDate()).padStart(2, '0');
    const fechaStr = `${year}-${month}-${day}`;

    // Verificar si es festivo nacional
    const festivosNacionales = getFestivosNacionales(year);
    const esFestivo = festivosNacionales instanceof Set
      ? festivosNacionales.has(fechaStr)
      : Array.isArray(festivosNacionales) && festivosNacionales.includes(fechaStr);

    // Fines de semana y festivos: siempre P3
    if (esFinde || esFestivo) return 'P3';

    const zonaNorm = normalizeZonaFiscal(zona);

    // Hora inicio: hora CNMC - 1 (hora 1 = 0-1h -> horaInicio=0). La hora 25
    // representa la repetida local: 02:00 en Peninsula y 01:00 en Canarias.
    const horaInicio = hora === 25
      ? (isCanariasFiscalZone(zona) ? 1 : 2)
      : (hora - 1);

    // Valle: 0-8h (igual para todas las zonas)
    if (horaInicio >= 0 && horaInicio < 8) return 'P3';

    // Punta: según zona CNMC
    // Detección robusta: cualquier variante que contenga "ceuta" Y "melilla"
    const esCeutaMelilla = zonaNorm.includes('ceuta') && zonaNorm.includes('melilla');
    if (esCeutaMelilla) {
      // Ceuta/Melilla: P1 = 11-15h y 19-23h
      if ((horaInicio >= 11 && horaInicio < 15) || (horaInicio >= 19 && horaInicio < 23)) {
        return 'P1';
      }
    } else {
      // Península/Baleares/Canarias: P1 = 10-14h y 18-22h
      if ((horaInicio >= 10 && horaInicio < 14) || (horaInicio >= 18 && horaInicio < 22)) {
        return 'P1';
      }
    }

    // Llano: resto
    return 'P2';
  }

  function normalizeZonaFiscal(zona) {
    return (zona || '')
      .toString()
      .toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // Quitar tildes
      .replace(/[^a-z]/g, ''); // Quitar espacios, guiones, etc.
  }

  /**
   * Formatea una fecha como yyyy-mm-dd (zona horaria local).
   * @param {Date} date - Fecha a formatear
   * @returns {string} Fecha en formato 'yyyy-mm-dd'
   */
  function ymdLocal(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  const MS_PER_DAY = 86400000;

  function spanDaysInclusiveFromTimestamps(minTs, maxTs) {
    if (!Number.isFinite(minTs) || !Number.isFinite(maxTs)) return 0;
    const min = new Date(minTs);
    const max = new Date(maxTs);
    const minUTC = Date.UTC(min.getFullYear(), min.getMonth(), min.getDate());
    const maxUTC = Date.UTC(max.getFullYear(), max.getMonth(), max.getDate());
    return Math.floor((maxUTC - minUTC) / MS_PER_DAY) + 1;
  }

  /**
   * Calcula la cobertura de datos por mes (días con datos / días totales del mes)
   * @param {Array} records - Array de registros con fecha
   * @returns {Map} Map con monthKey → { daysWithData, daysInMonth, coverage }
   */
  function calculateMonthCoverage(records) {
    const monthData = new Map();

    (records || []).forEach((record) => {
      const fecha = record && record.fecha;
      if (!(fecha instanceof Date) || isNaN(fecha.getTime())) return;

      const year = fecha.getFullYear();
      const month = fecha.getMonth();
      const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
      const dayKey = `${monthKey}-${String(fecha.getDate()).padStart(2, '0')}`;

      if (!monthData.has(monthKey)) {
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        monthData.set(monthKey, {
          daysWithData: new Set(),
          daysInMonth,
          coverage: 0
        });
      }

      monthData.get(monthKey).daysWithData.add(dayKey);
    });

    // Calcular cobertura
    monthData.forEach((data) => {
      data.coverage = (data.daysWithData.size / data.daysInMonth) * 100;
      data.daysWithData = data.daysWithData.size; // Convertir Set a número
    });

    return monthData;
  }

  /**
   * Dias del mes (1..31) presentes en una clave YYYY-MM concreta.
   */
  function collectMonthDayNumbers(records, monthKey) {
    const days = new Set();
    (records || []).forEach((record) => {
      const fecha = record && record.fecha;
      if (!(fecha instanceof Date) || isNaN(fecha.getTime())) return;
      const key = `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}`;
      if (key === monthKey) days.add(fecha.getDate());
    });
    return days;
  }

  /**
   * Plan para coser los dos extremos de un CSV de 13 meses en un solo mes natural.
   *
   * Con 13 meses consecutivos el primero y el ultimo son SIEMPRE el mismo mes del año, es
   * decir dos tramos del mismo mes partidos por el corte del archivo (un año que empieza a
   * mitad de mes). Coserlos conserva todos los dias; descartar un extremo tiraba entre 9 y 20
   * dias de datos reales y dejaba el periodo por debajo del año.
   *
   * El tramo reciente manda: si un dia del mes aparece en los dos años (archivos de 366 dias)
   * o no cabe en el mes destino (febrero con un bisiesto por medio), se recorta del tramo
   * antiguo. Asi el mes cosido nunca duplica un dia ni excede su mes natural, y el recorte se
   * aplica sobre los registros horarios, que son la misma fuente que alimenta la traza usada
   * para los excedentes indexados.
   *
   * @returns {Object|null} Plan de cosido, o null si los extremos no son el mismo mes del año
   */
  function buildEdgeStitchPlan(records, firstMonth, lastMonth) {
    const firstKey = String(firstMonth || '');
    const lastKey = String(lastMonth || '');
    if (!/^\d{4}-\d{2}$/.test(firstKey) || !/^\d{4}-\d{2}$/.test(lastKey)) return null;
    if (firstKey === lastKey || firstKey.slice(5) !== lastKey.slice(5)) return null;

    // El mes destino NO es siempre el reciente: es el de los dos que puede albergar mas dias.
    // Solo difieren cuando el corte cae en febrero y hay un bisiesto por medio, y ahi elegir el
    // corto obligaba a tirar el 29 de febrero, un dia legitimo, convirtiendo un historico de 365
    // dias en 364. Con empate (todos los demas meses) gana el reciente, que era el criterio
    // anterior. La regla de recencia en los solapes NO cambia: el dia repetido se quita siempre
    // del tramo antiguo, lleve la fila la etiqueta que lleve.
    const diasDe = (key) => {
      const [year, month] = key.split('-').map(Number);
      return new Date(year, month, 0).getDate();
    };
    const daysInMonth = Math.max(diasDe(firstKey), diasDe(lastKey));
    const targetKey = diasDe(firstKey) > diasDe(lastKey) ? firstKey : lastKey;

    const recentDays = collectMonthDayNumbers(records, lastKey);
    const olderDays = collectMonthDayNumbers(records, firstKey);
    if (recentDays.size === 0 || olderDays.size === 0) return null;

    const olderDaysKept = [];
    const olderDaysOverlap = [];   // el tramo reciente ya aporta ese dia del mes
    const olderDaysOverflow = [];  // ese dia no existe en el mes destino (29/02 sin bisiesto)
    [...olderDays].sort((a, b) => a - b).forEach((day) => {
      if (day > daysInMonth) olderDaysOverflow.push(day);
      else if (recentDays.has(day)) olderDaysOverlap.push(day);
      else olderDaysKept.push(day);
    });
    const olderDaysDropped = [...olderDaysOverlap, ...olderDaysOverflow].sort((a, b) => a - b);

    const recentDaysSorted = [...recentDays].sort((a, b) => a - b);

    return {
      targetKey,
      olderKey: firstKey,
      sourceKeys: [firstKey, lastKey],
      daysInMonth,
      olderDaysKept,
      olderDaysDropped,
      olderDaysOverlap,
      olderDaysOverflow,
      olderRange: olderDaysKept.length > 0
        ? { from: olderDaysKept[0], to: olderDaysKept[olderDaysKept.length - 1] }
        : null,
      recentRange: { from: recentDaysSorted[0], to: recentDaysSorted[recentDaysSorted.length - 1] },
      stitchedDays: olderDaysKept.length + recentDaysSorted.length
    };
  }

  /**
   * Quita del tramo antiguo los dias que el plan de cosido no conserva (solape o desborde del
   * mes natural). El resto de registros pasa intacto, con sus fechas reales: el cosido agrupa
   * en una fila mensual, no reescribe el calendario de cada hora.
   */
  function applyEdgeStitchPlan(records, plan) {
    if (!Array.isArray(records) || !plan) return records;
    const dropped = new Set(plan.olderDaysDropped || []);
    if (dropped.size === 0) return records;
    return records.filter((record) => {
      const fecha = record && record.fecha;
      if (!(fecha instanceof Date) || isNaN(fecha.getTime())) return true;
      const key = `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}`;
      if (key !== plan.olderKey) return true;
      return !dropped.has(fecha.getDate());
    });
  }

  /**
   * Formatea un mes-año legible (2025-01 → "enero 2025")
   */
  function formatMonthYear(monthKey) {
    const [year, month] = monthKey.split('-');
    const monthNames = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
                        'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    return `${monthNames[parseInt(month, 10) - 1]} ${year}`;
  }

  // Columna de vertido presente pero vacia entera. Distinto del aviso sin columna ("No se
  // detectaron excedentes") y de los ceros explicitos (que no avisan: son un dato).
  // Lo muestran la home, el simulador solar y el Observatorio: nada especifico de una herramienta
  // (el simulador solar le anade la tabla mensual en bv-import.js).
  const AVISO_VERTIDO_COLUMNA_VACIA = 'Tu fichero trae vacía la columna de energía vertida: no permite saber si no hubo excedentes o si la distribuidora aún no los ha publicado. El resultado no incluye su compensación.';

  /** ['2026-10', '2026-11'] -> 'octubre y noviembre de 2026'; con varios años, cada uno con el suyo. */
  function listaMesesTexto(claves, opciones) {
    const nombres = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
      'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    const porAno = new Map();
    (claves || []).forEach((k) => {
      const [y, m] = String(k).split('-');
      if (!porAno.has(y)) porAno.set(y, []);
      porAno.get(y).push(nombres[Number(m) - 1]);
    });
    const unir = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}` : (xs[0] || ''));
    const texto = unir([...porAno].map(([y, ms]) => `${unir(ms)} de ${y}`));
    return opciones && opciones.mayuscula ? texto.charAt(0).toUpperCase() + texto.slice(1) : texto;
  }

  /** '2026-10-01' -> '1 de octubre de 2026' (sin año si `conAno` es false). */
  function fechaLargaTexto(ymd, conAno = true) {
    const [y, m, d] = String(ymd).split('-').map(Number);
    const nombres = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
      'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    return `${d} de ${nombres[m - 1]}${conAno ? ` de ${y}` : ''}`;
  }

  /**
   * Tramo de dias en texto: 'el 1 de noviembre de 2026', 'del 1 de octubre al 1 de noviembre de
   * 2026' o, con años distintos, 'del 30 de diciembre de 2025 al 2 de enero de 2026'.
   */
  function rangoFechasTexto(desde, hasta, opciones) {
    const mismoAno = String(desde).slice(0, 4) === String(hasta).slice(0, 4);
    const mismoMes = String(desde).slice(0, 7) === String(hasta).slice(0, 7);
    const texto = desde === hasta
      ? `el ${fechaLargaTexto(desde)}`
      : mismoMes
        ? `del ${Number(String(desde).slice(8, 10))} al ${fechaLargaTexto(hasta)}`
        : `del ${fechaLargaTexto(desde, !mismoAno)} al ${fechaLargaTexto(hasta)}`;
    return opciones && opciones.mayuscula ? texto.charAt(0).toUpperCase() + texto.slice(1) : texto;
  }

  /**
   * Que parte del vertido trae publicada el fichero, a partir de `exportCoberturaDias`.
   * La ultima hora civil del dia (24, o 25 en el cambio de octubre) siempre es nocturna.
   * Un tramo final de hasta 3 dias con esa hora vacia solo se recorta si al menos 7 de los 14 dias
   * publicados anteriores tienen dato en la ultima hora y alcanzan el 90 % de la ventana. Asi la
   * evidencia reciente prevalece sobre formatos antiguos; con evidencia debil se conserva el dia.
   * Devuelve null si no hay columna, si esta vacia entera o si no hay ningun dia con dato.
   * - `finales`: { desde, hasta, dias, diasParciales } tramo final que se recorta, contando
   *   dias naturales inclusivos. diasParciales indica hasta que hora llegaba el vertido.
   * - `ultimoDia`: ultimo dia que se conserva.
   * - `otros`: meses ENTEROS sin vertido al principio o en medio.
   * - `sueltas`: celdas vacias del resto. Un 0 explicito es un dato.
   */
  function analizarVertidoPublicado(coberturaDias, coberturaReferencia = coberturaDias) {
    if (!coberturaDias || typeof coberturaDias !== 'object') return null;
    const dias = Object.keys(coberturaDias).sort();
    if (!dias.length) return null;

    const conDato = (k) => coberturaDias[k].vacias < coberturaDias[k].horas;
    const publicados = dias.filter(conDato);
    if (!publicados.length) return null;

    // Tramo final de dias publicados cuya ultima hora (nocturna) viene vacia: candidatos a parciales.
    // Se cuentan DIAS NATURALES consecutivos: un dia entero en blanco intercalado corta el tramo,
    // para que el limite de dias se aplique al intervalo que de verdad se descarta.
    const siguienteDia = (k) => addDaysYmd(k, 1);
    let inicioCola = publicados.length;
    while (inicioCola > 0 && coberturaDias[publicados[inicioCola - 1]].ultimaHoraVacia === true &&
      (inicioCola === publicados.length || publicados[inicioCola] === siguienteDia(publicados[inicioCola - 1]))) inicioCola--;
    const tramoCola = publicados.length - inicioCola;

    // Evidencia de que la distribuidora ESCRIBE los ceros nocturnos: los dias publicados justo
    // anteriores a ese tramo (ventana reciente, para que un formato antiguo no condicione todo el
    // fichero) traen un CERO explicito en la ultima hora, casi siempre y en numero suficiente. Con evidencia
    // debil, o con un tramo largo (mas parecido a un cambio de formato que a un corte de
    // publicacion), se conserva el dia y solo avisan las celdas vacias sueltas.
    const VENTANA_REFERENCIA = 14;
    const MIN_REFERENCIA = 7;
    const MAX_DIAS_PARCIALES = 3;
    // Los dias de la ventana sin fila para la ultima hora cuentan como NO probados (no se excluyen
    // del denominador): con huecos en el fichero no se puede inferir nada.
    // Ventana: los VENTANA_REFERENCIA dias NATURALES anteriores al tramo (menos si el fichero
    // empieza despues). Un dia entero en blanco o ausente cuenta como no probado.
    const inicioTramo = tramoCola > 0 ? publicados[inicioCola] : null;
    let diasVentana = 0;
    let cerosFinal = 0;
    if (inicioTramo) {
      const limite = addDaysYmd(inicioTramo, -VENTANA_REFERENCIA);
      // Al filtrar meses, los días anteriores pueden probar cómo escribe los ceros la
      // distribuidora. Esa evidencia no añade consumos ni vertidos al periodo elegido.
      const primerDiaReferencia = coberturaReferencia === coberturaDias ? dias[0] : Object.keys(coberturaReferencia).sort()[0];
      const desdeVentana = limite > primerDiaReferencia ? limite : primerDiaReferencia;
      diasVentana = Math.round((Date.parse(`${inicioTramo}T00:00:00Z`) - Date.parse(`${desdeVentana}T00:00:00Z`)) / 86400000);
      for (let k = desdeVentana; k < inicioTramo; k = siguienteDia(k)) {
        if (coberturaReferencia[k]?.ultimaHoraCero === true) cerosFinal++;
      }
    }
    const escribeCerosNocturnos = tramoCola > 0 && tramoCola <= MAX_DIAS_PARCIALES &&
      cerosFinal >= MIN_REFERENCIA && cerosFinal >= diasVentana * 0.9;

    // Con evidencia, una ultima hora vacia al final es señal de publicacion parcial.
    const diasParciales = [];
    let ultimoIndice = publicados.length - 1;
    if (escribeCerosNocturnos) {
      while (ultimoIndice >= inicioCola) {
        const clave = publicados[ultimoIndice];
        diasParciales.push({ fecha: clave, hora: coberturaDias[clave].ultimaHoraConDato });
        ultimoIndice--;
      }
    }

    const ultimoDiaInicial = publicados[publicados.length - 1];
    const ultimoDia = publicados[ultimoIndice] || null;
    const hasta = dias[dias.length - 1];
    const hayDiasPosteriores = hasta > ultimoDiaInicial;
    const primerDiaParcial = diasParciales.length
      ? diasParciales[diasParciales.length - 1].fecha
      : null;
    const desde = primerDiaParcial || (hayDiasPosteriores ? addDaysYmd(ultimoDiaInicial, 1) : null);
    const finales = desde
      ? {
        desde,
        hasta,
        dias: Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86400000) + 1,
        diasParciales: diasParciales.reverse()
      }
      : null;

    // Los meses y las celdas sueltas se calculan solo sobre los dias que permanecen en la simulacion.
    const diasConservados = ultimoDia ? dias.filter((k) => k <= ultimoDia) : [];
    const meses = new Map();
    diasConservados.forEach((k) => {
      const mes = k.slice(0, 7);
      const acc = meses.get(mes) || { horas: 0, vacias: 0 };
      acc.horas += coberturaDias[k].horas;
      acc.vacias += coberturaDias[k].vacias;
      meses.set(mes, acc);
    });
    const otros = [...meses].filter(([, c]) => c.horas > 0 && c.vacias === c.horas).map(([mes]) => mes);
    const sueltas = [...meses].filter(([mes]) => !otros.includes(mes)).reduce((acc, [, c]) => acc + c.vacias, 0);
    return {
      primerDia: dias[0],
      ultimoDia,
      finales,
      otros,
      sueltas
    };
  }

  /**
   * Sustituye el recuento global de celdas vacias del parser (`exportEmptyWarning`) por el de las
   * sueltas: las del tramo final y las de meses enteros sin vertido ya tienen su propio aviso.
   */
  function rehacerAvisoVertidoVacio(warnings, exportEmptyWarning, sueltas) {
    const idx = exportEmptyWarning ? warnings.indexOf(exportEmptyWarning) : -1;
    if (idx === -1) return;
    if (sueltas > 0) warnings[idx] = exportEmptyWarning.replace(/^Se encontraron \d+/, `Se encontraron ${sueltas}`);
    else warnings.splice(idx, 1);
  }

  // Trabaja sobre las fechas civiles ya normalizadas por el parser, incluida la hora final
  // de las 00:00 y la hora repetida de octubre. Cada selección parte del fichero original.
  function crearSeleccionMeses(parsed, evaluar) {
    if (!parsed.records?.length) return null;
    const mesDe = (r) => ymdLocal(r.fecha).slice(0, 7);
    const meses = [...new Set(parsed.records.map(mesDe))].sort();
    if (meses.length < 2) return null;

    const primero = meses[0];
    const ultimo = meses[meses.length - 1];
    const cobertura = Object.entries(parsed.exportCoberturaDias || {});
    const hayVertidoPublicado = cobertura.some(([, dia]) => dia.horas > dia.vacias);
    const inicial = evaluar(parsed);

    return {
      meses, inicial,
      evaluar(desde, hasta) {
        if (desde > hasta) return { ok: false, error: 'El mes inicial debe ser anterior o igual al mes final.' };
        if (desde === primero && hasta === ultimo) return inicial;
        const dentro = (mes) => mes >= desde && mes <= hasta;
        const records = parsed.records.filter((row) => dentro(mesDe(row)));
        const dias = cobertura.filter(([fecha]) => dentro(fecha.slice(0, 7)));
        const warnings = [...(parsed.warnings || [])];
        // Los meses con una fila incompleta siguen declarados: el aviso de filas que faltan
        // debe distinguirlos y limitarse a las fechas elegidas.
        const idxHuecos = warnings.indexOf(parsed.avisoHuecos);
        if (idxHuecos >= 0 && parsed.mesesDeclarados) {
          const aviso = avisoMesesSinFila(new Set(parsed.mesesDeclarados.filter(dentro)), hasta);
          if (aviso) warnings[idxHuecos] = aviso;
          else warnings.splice(idxHuecos, 1);
        }
        const vacias = dias.reduce((total, [, dia]) => total + dia.vacias, 0);
        const sinVertidoPublicado = hayVertidoPublicado && !dias.some(([, dia]) => dia.horas > dia.vacias);
        const idxAvisoVertido = warnings.indexOf(parsed.exportEmptyWarning);
        const celdasSinDato = sinVertidoPublicado ? 0 : vacias;
        rehacerAvisoVertidoVacio(warnings, parsed.exportEmptyWarning, celdasSinDato);
        const exportEmptyWarning = idxAvisoVertido >= 0 && celdasSinDato ? warnings[idxAvisoVertido] : null;
        return evaluar({
          ...parsed, records, warnings, sinVertidoPublicado, exportEmptyWarning,
          exportCoberturaDias: parsed.exportCoberturaDias ? Object.fromEntries(dias) : null,
          exportCoberturaReferencia: parsed.exportCoberturaDias || undefined
        });
      }
    };
  }

  // Los dos importadores montan estos controles solo al abrir su vista previa.
  function montarSeleccionMeses(host, seleccion, actualizar) {
    host.innerHTML = `
      <fieldset class="lf-csv-range">
        <legend>Meses del archivo</legend>
        <div class="lf-csv-range-fields">
          <label>Desde<select data-csv-desde></select></label>
          <label>Hasta<select data-csv-hasta></select></label>
        </div>
        <p class="lf-csv-range-status" role="status" aria-atomic="true"></p>
      </fieldset>`;
    const desde = host.querySelector('[data-csv-desde]');
    const hasta = host.querySelector('[data-csv-hasta]');
    const estado = host.querySelector('[role="status"]');
    for (const mes of seleccion.meses) {
      const texto = formatMonthYear(mes);
      const etiqueta = texto.charAt(0).toUpperCase() + texto.slice(1);
      desde.add(new Option(etiqueta, mes));
      hasta.add(new Option(etiqueta, mes));
    }
    hasta.selectedIndex = seleccion.meses.length - 1;

    const mostrar = (resultado) => {
      const invertido = desde.value > hasta.value;
      for (const campo of [desde, hasta]) campo.setAttribute('aria-invalid', String(invertido));
      estado.classList.toggle('is-error', !resultado.ok);
      const resumen = actualizar(resultado);
      estado.textContent = resultado.ok ? resumen : resultado.error;
    };
    host.addEventListener('change', () => mostrar(seleccion.evaluar(desde.value, hasta.value)));
    mostrar(seleccion.inicial);
  }

  function monthsAgoCutoff(today, months) {
    const base = today instanceof Date && !isNaN(today.getTime()) ? today : new Date();
    const targetMonth = base.getMonth() - months;
    const firstOfMonth = new Date(base.getFullYear(), targetMonth, 1);
    const lastDay = new Date(firstOfMonth.getFullYear(), firstOfMonth.getMonth() + 1, 0).getDate();
    const cutoff = new Date(
      firstOfMonth.getFullYear(),
      firstOfMonth.getMonth(),
      Math.min(base.getDate(), lastDay)
    );
    cutoff.setHours(0, 0, 0, 0);
    return cutoff;
  }

  // Comprueba que una lista ordenada de claves "YYYY-MM" no tenga huecos internos (cada mes es
  // el siguiente natural del anterior, con acarreo de año en diciembre->enero).
  function monthsAreConsecutive(sortedMonthKeys) {
    for (let i = 1; i < sortedMonthKeys.length; i++) {
      const [py, pm] = sortedMonthKeys[i - 1].split('-').map(Number);
      const [cy, cm] = sortedMonthKeys[i].split('-').map(Number);
      const expectedY = pm === 12 ? py + 1 : py;
      const expectedM = pm === 12 ? 1 : pm + 1;
      if (cy !== expectedY || cm !== expectedM) {
        return { ok: false, gapAfter: sortedMonthKeys[i - 1], gapBefore: sortedMonthKeys[i] };
      }
    }
    return { ok: true };
  }

  function validateCsvSpanFromRecords(records, options = {}) {
    const maxDays = Number.isFinite(options.maxDays) ? options.maxDays : 370;
    const requireExactly12Months = options.requireExactly12Months || false;
    const coverageThreshold = options.coverageThreshold || 80; // % mínimo de cobertura
    const staleWarningMonths = Number.isFinite(options.staleWarningMonths) && options.staleWarningMonths > 0
      ? options.staleWarningMonths
      : null;
    const todayRaw = options.today instanceof Date ? options.today : (options.today ? new Date(options.today) : new Date());
    const today = todayRaw instanceof Date && !isNaN(todayRaw.getTime()) ? todayRaw : new Date();

    let minTs = null;
    let maxTs = null;
    const months = new Set();

    (records || []).forEach((record) => {
      const fecha = record && record.fecha;
      if (!(fecha instanceof Date) || isNaN(fecha.getTime())) return;
      const ts = fecha.getTime();
      if (minTs === null || ts < minTs) minTs = ts;
      if (maxTs === null || ts > maxTs) maxTs = ts;
      const monthKey = `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}`;
      months.add(monthKey);
    });

    // Para Datadis mensual los records tienen fecha = día 1 de cada mes.
    // Ajustar maxTs al último día del mes más reciente para que spanDays y endYmd sean correctos.
    if (options.isDatadisMonthly && maxTs !== null) {
      const d = new Date(maxTs);
      maxTs = new Date(d.getFullYear(), d.getMonth() + 1, 0).getTime();
    }

    const monthsSorted = Array.from(months).sort();
    const monthsDistinct = monthsSorted.length;
    let monthsUsed = [];
    let monthsToDrop = [];

    if (minTs === null || maxTs === null) {
      return {
        ok: false,
        error: 'No se encontraron fechas válidas en el CSV.'
      };
    }

    const spanDays = spanDaysInclusiveFromTimestamps(minTs, maxTs);
    const startYmd = ymdLocal(new Date(minTs));
    const endYmd = ymdLocal(new Date(maxTs));
    const staleWarning = (() => {
      if (!staleWarningMonths) return '';
      const endDate = new Date(maxTs);
      if (endDate >= monthsAgoCutoff(today, staleWarningMonths)) return '';
      return `⚠️ CSV antiguo: los datos terminan el ${endYmd}, hace más de ${staleWarningMonths} meses.\n\n` +
             `Las tarifas actuales pueden no representar bien ese período; revisa que estás importando el archivo correcto.`;
    })();

    if (spanDays > maxDays) {
      return {
        ok: false,
        spanDays,
        startYmd,
        endYmd,
        monthsDistinct,
        monthsUsed,
        monthsToDrop,
        error: `El CSV abarca ${spanDays} días (${startYmd} → ${endYmd}).\n\n` +
               `El máximo permitido es ${maxDays} días (~1 año).\n\n` +
               `💡 Exporta un período más corto desde tu distribuidora o plataforma de datos.`
      };
    }

    // ===== MODO 1: Sin restricción de 12 meses (Comparador Principal) =====
    if (!requireExactly12Months) {
      monthsUsed = monthsSorted;

      const mesesTexto = `${monthsDistinct} ${monthsDistinct === 1 ? 'mes' : 'meses'}`;
      const resumen = options.isDatadisMonthly
        ? `✓ Resumen mensual: datos de ${mesesTexto} entre ${startYmd} y ${endYmd}.`
        : `✓ CSV procesado: ${spanDays} ${spanDays === 1 ? 'día' : 'días'} en ${mesesTexto} (${startYmd} → ${endYmd}).`;
      const message = monthsDistinct === 13
        ? `${resumen}\n\n` +
          `Se utilizan TODOS los datos sin descartar ningún mes.`
        : resumen;

      return {
        ok: true,
        spanDays,
        startYmd,
        endYmd,
        monthsDistinct,
        monthsUsed,
        monthsToDrop: [],
        info: message,
        warning: staleWarning || undefined
      };
    }

    // ===== MODO 2: Requiere exactamente 12 meses (Comparador Solar) =====

    if (monthsDistinct > 13) {
      return {
        ok: false,
        spanDays,
        startYmd,
        endYmd,
        monthsDistinct,
        monthsUsed,
        monthsToDrop,
        error: `El CSV contiene ${monthsDistinct} meses distintos.\n\n` +
               `El comparador solar requiere máximo 13 meses consecutivos (se ajusta automáticamente a 12).\n\n` +
               `💡 Exporta un período de ~1 año desde tu distribuidora.`
      };
    }

    // No exige meses completos (eso lo gestiona el descarte inteligente de abajo para el caso
    // de 13 meses), solo prohibe que falte un mes ENTERO en medio del rango: encadenar
    // junio->agosto sin julio dejaria que la BV heredase saldo de un mes que nunca se simulo.
    const consecutividad = monthsAreConsecutive(monthsSorted);
    if (!consecutividad.ok) {
      return {
        ok: false,
        spanDays,
        startYmd,
        endYmd,
        monthsDistinct,
        monthsUsed,
        monthsToDrop,
        error: `El histórico tiene un hueco: falta al menos un mes completo entre ` +
               `${formatMonthYear(consecutividad.gapAfter)} y ${formatMonthYear(consecutividad.gapBefore)}.\n\n` +
               `El simulador solar necesita meses consecutivos, sin huecos internos, para calcular ` +
               `bien la batería virtual mes a mes.\n\n` +
               `💡 Exporta un período continuo desde tu distribuidora.`
      };
    }

    if (monthsDistinct <= 12) {
      monthsUsed = monthsSorted;
      return {
        ok: true,
        spanDays,
        startYmd,
        endYmd,
        monthsDistinct,
        monthsUsed,
        monthsToDrop: []
      };
    }

    // ===== Caso especial: 13 meses → coser los dos extremos en un mes natural =====

    const monthCoverage = calculateMonthCoverage(records);
    const firstMonth = monthsSorted[0];
    const lastMonth = monthsSorted[monthsSorted.length - 1];

    // En el formato mensual de Datadis cada registro es un mes entero fechado el dia 1, no un
    // dia con datos: no hay dos tramos que componer, sino dos meses completos del mismo mes del
    // año entre los que hay que elegir. Ahi se mantiene el descarte, que conserva el reciente.
    const stitchPlan = options.isDatadisMonthly ? null : buildEdgeStitchPlan(records, firstMonth, lastMonth);
    if (stitchPlan) {
      // Los 12 meses conservados son los que incluyen al destino: el extremo que NO es destino
      // queda absorbido por la fila cosida.
      monthsUsed = stitchPlan.targetKey === lastMonth
        ? monthsSorted.slice(1)
        : monthsSorted.slice(0, -1);
      const totalDays = monthsUsed.reduce((acc, key) => acc + (key === stitchPlan.targetKey
        ? stitchPlan.stitchedDays
        : (monthCoverage.get(key)?.daysWithData || 0)), 0);
      const dd = (day) => String(day).padStart(2, '0');
      const olderLabel = stitchPlan.olderRange
        ? `${dd(stitchPlan.olderRange.from)}-${dd(stitchPlan.olderRange.to)} de ${formatMonthYear(stitchPlan.olderKey)}`
        : '';
      const recentLabel = `${dd(stitchPlan.recentRange.from)}-${dd(stitchPlan.recentRange.to)} de ${formatMonthYear(stitchPlan.targetKey)}`;
      const overlapCount = stitchPlan.olderDaysOverlap.length;
      const overflowCount = stitchPlan.olderDaysOverflow.length;
      const overlapLine = overlapCount > 0
        ? `   • ${overlapCount === 1 ? 'Se descarta el día' : 'Se descartan los días'} ` +
          `${stitchPlan.olderDaysOverlap.map(dd).join(', ')} del tramo antiguo, que el tramo reciente ya aporta.\n`
        : '';
      const overflowLine = overflowCount > 0
        ? `   • ${overflowCount === 1 ? 'Se descarta el día' : 'Se descartan los días'} ` +
          `${stitchPlan.olderDaysOverflow.map(dd).join(', ')} del tramo antiguo, que no ${overflowCount === 1 ? 'existe' : 'existen'} ` +
          `en ${formatMonthYear(stitchPlan.targetKey)}.\n`
        : '';
      const droppedLine = overlapLine + overflowLine;
      return {
        ok: true,
        spanDays,
        startYmd,
        endYmd,
        monthsDistinct,
        monthsUsed,
        monthsToDrop: [],
        stitch: stitchPlan,
        warning: `📊 CSV con 13 meses detectado (${startYmd} → ${endYmd}).\n\n` +
                 `🧵 Tu año empieza a mitad de mes, así que ${formatMonthYear(stitchPlan.targetKey).split(' ')[0]} ` +
                 `llega partido en dos tramos. Se componen en un solo mes para no perder días:\n` +
                 (olderLabel ? `   • ${olderLabel} + ${recentLabel} = ${stitchPlan.stitchedDays} de ${stitchPlan.daysInMonth} días\n` : '') +
                 droppedLine +
                 `\n✓ Periodo simulado: ${formatMonthYear(monthsUsed[0])} → ${formatMonthYear(monthsUsed[monthsUsed.length - 1])}\n` +
                 `   • Total: ${totalDays} días de datos`
      };
    }

    // Fallback defensivo: si los extremos no son el mismo mes del año no hay nada que coser
    // (no deberia ocurrir con 13 meses ya validados como consecutivos), asi que se mantiene
    // el descarte por cobertura.
    const firstCoverage = monthCoverage.get(firstMonth);
    const lastCoverage = monthCoverage.get(lastMonth);

    const firstIsIncomplete = firstCoverage.coverage < coverageThreshold;
    const lastIsIncomplete = lastCoverage.coverage < coverageThreshold;

    // Decidir qué descartar
    if (firstIsIncomplete && !lastIsIncomplete) {
      // Descartar el primero (incompleto)
      monthsToDrop = [firstMonth];
      monthsUsed = monthsSorted.slice(1);

      return {
        ok: true,
        spanDays,
        startYmd,
        endYmd,
        monthsDistinct,
        monthsUsed,
        monthsToDrop,
        warning: `📊 CSV con 13 meses detectado (${startYmd} → ${endYmd}).\n\n` +
                 `✂️ Se descarta ${formatMonthYear(firstMonth)} porque tiene datos incompletos:\n` +
                 `   • Solo ${firstCoverage.daysWithData} de ${firstCoverage.daysInMonth} días (${Math.round(firstCoverage.coverage)}% cobertura)\n\n` +
                 `✓ Se usan los últimos 12 meses completos:\n` +
                 `   • ${formatMonthYear(monthsUsed[0])} → ${formatMonthYear(monthsUsed[monthsUsed.length - 1])}\n` +
                 `   • Total: ~${spanDays - Math.round(spanDays / 13)} días utilizados`
      };
    }

    if (!firstIsIncomplete && lastIsIncomplete) {
      // Descartar el último (incompleto)
      monthsToDrop = [lastMonth];
      monthsUsed = monthsSorted.slice(0, -1);

      return {
        ok: true,
        spanDays,
        startYmd,
        endYmd,
        monthsDistinct,
        monthsUsed,
        monthsToDrop,
        warning: `📊 CSV con 13 meses detectado (${startYmd} → ${endYmd}).\n\n` +
                 `✂️ Se descarta ${formatMonthYear(lastMonth)} porque tiene datos incompletos:\n` +
                 `   • Solo ${lastCoverage.daysWithData} de ${lastCoverage.daysInMonth} días (${Math.round(lastCoverage.coverage)}% cobertura)\n\n` +
                 `✓ Se usan los primeros 12 meses completos:\n` +
                 `   • ${formatMonthYear(monthsUsed[0])} → ${formatMonthYear(monthsUsed[monthsUsed.length - 1])}\n` +
                 `   • Total: ~${spanDays - Math.round(spanDays / 13)} días utilizados`
      };
    }

    if (firstIsIncomplete && lastIsIncomplete) {
      // Ambos incompletos: intentar descartar solo el primero primero
      // Si eso da exactamente 12 meses, lo usamos. Si no, descartar ambos.

      const tryDropFirst = monthsSorted.slice(1);  // 12 meses si empezamos con 13

      if (tryDropFirst.length === 12) {
        // Descartar solo el primero es suficiente
        monthsToDrop = [firstMonth];
        monthsUsed = tryDropFirst;

        return {
          ok: true,
          spanDays,
          startYmd,
          endYmd,
          monthsDistinct,
          monthsUsed,
          monthsToDrop,
          warning: `📊 CSV con 13 meses detectado (${startYmd} → ${endYmd}).\n\n` +
                   `✂️ Se descarta ${formatMonthYear(firstMonth)} porque tiene datos incompletos:\n` +
                   `   • Solo ${firstCoverage.daysWithData} de ${firstCoverage.daysInMonth} días (${Math.round(firstCoverage.coverage)}% cobertura)\n\n` +
                   `✓ Se usan los últimos 12 meses:\n` +
                   `   • ${formatMonthYear(monthsUsed[0])} → ${formatMonthYear(monthsUsed[monthsUsed.length - 1])}\n` +
                   `   • Total: ~${spanDays - Math.round(spanDays / 13)} días utilizados`
        };
      }

      // Si no es suficiente, descartar ambos
      monthsToDrop = [firstMonth, lastMonth];
      monthsUsed = monthsSorted.slice(1, -1);

      if (monthsUsed.length < 11) {
        return {
          ok: false,
          spanDays,
          startYmd,
          endYmd,
          monthsDistinct,
          monthsUsed,
          monthsToDrop,
          error: `El CSV tiene datos muy fragmentados:\n\n` +
                 `• ${formatMonthYear(firstMonth)}: ${firstCoverage.daysWithData}/${firstCoverage.daysInMonth} días (${Math.round(firstCoverage.coverage)}%)\n` +
                 `• ${formatMonthYear(lastMonth)}: ${lastCoverage.daysWithData}/${lastCoverage.daysInMonth} días (${Math.round(lastCoverage.coverage)}%)\n\n` +
                 `Tras descartar los meses incompletos quedan solo ${monthsUsed.length} meses.\n\n` +
                 `💡 Exporta un período de 12 meses más completo.`
        };
      }

      return {
        ok: true,
        spanDays,
        startYmd,
        endYmd,
        monthsDistinct,
        monthsUsed,
        monthsToDrop,
        warning: `📊 CSV con 13 meses detectado (${startYmd} → ${endYmd}).\n\n` +
                 `✂️ Se descartan 2 meses con datos incompletos:\n` +
                 `   • ${formatMonthYear(firstMonth)}: ${firstCoverage.daysWithData}/${firstCoverage.daysInMonth} días (${Math.round(firstCoverage.coverage)}%)\n` +
                 `   • ${formatMonthYear(lastMonth)}: ${lastCoverage.daysWithData}/${lastCoverage.daysInMonth} días (${Math.round(lastCoverage.coverage)}%)\n\n` +
                 `✓ Se usan los ${monthsUsed.length} meses centrales más completos:\n` +
                 `   • ${formatMonthYear(monthsUsed[0])} → ${formatMonthYear(monthsUsed[monthsUsed.length - 1])}`
      };
    }

    // Ambos completos → descartar el primero (criterio: usar los más recientes)
    monthsToDrop = [firstMonth];
    monthsUsed = monthsSorted.slice(1);

    return {
      ok: true,
      spanDays,
      startYmd,
      endYmd,
      monthsDistinct,
      monthsUsed,
      monthsToDrop,
      warning: `📊 CSV con 13 meses detectado (${startYmd} → ${endYmd}).\n\n` +
               `Todos los meses tienen datos completos.\n\n` +
               `✂️ Se descarta ${formatMonthYear(firstMonth)} (el más antiguo) para usar los 12 meses más recientes:\n` +
               `   • ${formatMonthYear(monthsUsed[0])} → ${formatMonthYear(monthsUsed[monthsUsed.length - 1])}\n` +
               `   • Total: ~${spanDays - Math.round(spanDays / 13)} días utilizados`
    };
  }

  // ===== VALIDACION DE DIA CIVIL PVPC (compartida por home, Observatorio y excedentes) =====
  //
  // Fuente unica del contrato "que cuenta como un dia PVPC/excedentes utilizable". Antes de
  // esto, home (js/pvpc.js), el Observatorio (js/pvpc-stats-engine.js, js/pvpc-stats-csv.js) y
  // excedentes (js/lf-surplus-prices.js) tenian TRES implementaciones divergentes que solo
  // comprobaban "cada fila es un par numerico", sin exigir cardinalidad horaria (23/24/25 segun
  // DST), continuidad ni que las horas pertenecieran realmente al dia civil declarado. Un mes
  // historico con un dia de un solo punto horario pasaba como "sano" y se cacheaba como completo.
  //
  // NO reutiliza `ymdLocal` (unas lineas mas arriba): esa funcion usa la zona horaria del
  // NAVEGADOR (getFullYear/getMonth/getDate), mientras que un dataset PVPC/excedentes tiene su
  // propia zona horaria explicita (Europe/Madrid o Atlantic/Canary) que no puede depender de
  // donde este el usuario. `formatYmdInTimeZone` usa Intl.DateTimeFormat con esa zona.

  const pvpcDateFormatterCache = new Map();
  function formatYmdInTimeZone(tsSeconds, timeZone) {
    const zone = timeZone || 'Europe/Madrid';
    let formatter = pvpcDateFormatterCache.get(zone);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat('en-CA', {
        year: 'numeric', month: '2-digit', day: '2-digit', timeZone: zone
      });
      pvpcDateFormatterCache.set(zone, formatter);
    }
    const parts = formatter.formatToParts(new Date(Number(tsSeconds) * 1000));
    const values = {};
    parts.forEach((part) => {
      if (part.type !== 'literal') values[part.type] = part.value;
    });
    return `${values.year}-${values.month}-${values.day}`;
  }

  // Validacion general de un dia. `allowPartial` relaja SOLO la cardinalidad minima y la
  // exigencia de que el dia llegue hasta la ultima hora: un dia que aun se esta publicando
  // (normalmente "hoy") puede tener menos horas de las esperadas, pero todo lo publicado tiene
  // que ser correcto, pertenecer al dia civil declarado y ser contiguo desde la medianoche. Sin
  // `allowPartial`, el dia debe estar completo (23/24/25 puntos exactos segun DST).
  function validatePvpcDayCoverage(dateStr, dayPrices, timeZone, { allowPartial = false } = {}) {
    if (!Array.isArray(dayPrices) || dayPrices.length < 1) {
      return { ok: false, reason: 'point-count' };
    }
    if (!allowPartial && (dayPrices.length < 23 || dayPrices.length > 25)) {
      return { ok: false, reason: 'point-count' };
    }
    if (allowPartial && dayPrices.length > 25) {
      return { ok: false, reason: 'point-count' };
    }
    if (dayPrices.some((entry) => (
      !Array.isArray(entry)
      || typeof entry[0] !== 'number' || !Number.isFinite(entry[0])
      || typeof entry[1] !== 'number' || !Number.isFinite(entry[1])
    ))) {
      return { ok: false, reason: 'invalid-entry' };
    }
    const entries = dayPrices.map((entry) => ({ ts: entry[0], price: entry[1] }));
    entries.sort((a, b) => a.ts - b.ts);
    if (entries.some((entry) => formatYmdInTimeZone(entry.ts, timeZone) !== dateStr)) {
      return { ok: false, reason: 'wrong-local-day' };
    }
    for (let i = 1; i < entries.length; i++) {
      if (entries[i].ts - entries[i - 1].ts !== 3600) {
        return { ok: false, reason: 'non-contiguous' };
      }
    }
    if (formatYmdInTimeZone(entries[0].ts - 3600, timeZone) === dateStr) {
      return { ok: false, reason: 'missing-first-hour' };
    }
    if (!allowPartial && formatYmdInTimeZone(entries[entries.length - 1].ts + 3600, timeZone) === dateStr) {
      return { ok: false, reason: 'missing-last-hour' };
    }
    return { ok: true, points: entries.length };
  }

  // Dia CERRADO: nunca puede estar parcial. Usada por el calculo PVPC estandar de la home, cuyo
  // periodo solicitado siempre termina ayer (nunca pide el dia de hoy).
  function validateClosedPvpcDay(dateStr, dayPrices, timeZone) {
    return validatePvpcDayCoverage(dateStr, dayPrices, timeZone, { allowPartial: false });
  }

  function addDaysYmd(dateStr, amount) {
    const [year, month, day] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day + amount)).toISOString().slice(0, 10);
  }

  function lastDayOfMonth(ym) {
    const [year, month] = ym.split('-').map(Number);
    return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  }

  // Identidad minima de los datasets horarios estaticos. La cobertura temporal no basta:
  // un fichero completo pero servido bajo la ruta equivocada (otra zona/indicador/unidad)
  // produciria una cifra economicamente falsa. Esta comprobacion vive en la frontera de
  // lectura para que ningun consumidor tenga que reinterpretar los metadatos por su cuenta.
  function validateStaticPriceDatasetIdentity(data, {
    expectedGeoId = null,
    expectedIndicator = null,
    expectedTimeZone = null,
    allowMissingFields = false
  } = {}) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, reason: 'invalid-dataset' };
    }
    if (data.schema_version !== 2) return { ok: false, reason: 'unsupported-schema' };

    const missing = (value) => value === undefined || value === null;

    if (missing(data.geo_id)) {
      if (!allowMissingFields) return { ok: false, reason: 'missing-geo-id' };
    } else if (typeof data.geo_id !== 'number' || !Number.isInteger(data.geo_id)) {
      return { ok: false, reason: 'invalid-geo-id' };
    } else if (expectedGeoId !== null && data.geo_id !== Number(expectedGeoId)) {
      return { ok: false, reason: 'geo-id-mismatch' };
    }

    if (missing(data.indicator)) {
      if (!allowMissingFields) return { ok: false, reason: 'missing-indicator' };
    } else if (typeof data.indicator !== 'number' || !Number.isInteger(data.indicator)) {
      return { ok: false, reason: 'invalid-indicator' };
    } else if (expectedIndicator !== null && data.indicator !== Number(expectedIndicator)) {
      return { ok: false, reason: 'indicator-mismatch' };
    }

    if (missing(data.unit)) {
      if (!allowMissingFields) return { ok: false, reason: 'missing-unit' };
    } else if (data.unit !== 'EUR/kWh') {
      return { ok: false, reason: 'unit-mismatch' };
    }

    if (missing(data.epoch_unit)) {
      if (!allowMissingFields) return { ok: false, reason: 'missing-epoch-unit' };
    } else if (data.epoch_unit !== 's') {
      return { ok: false, reason: 'epoch-unit-mismatch' };
    }

    if (missing(data.timezone)) {
      if (!allowMissingFields) return { ok: false, reason: 'missing-timezone' };
    } else if (typeof data.timezone !== 'string' || !data.timezone) {
      return { ok: false, reason: 'invalid-timezone' };
    } else if (expectedTimeZone !== null && data.timezone !== expectedTimeZone) {
      return { ok: false, reason: 'timezone-mismatch' };
    }

    return { ok: true };
  }

  // Un JSON mensual no es sano solo porque sus dias presentes lo sean: debe declarar un
  // intervalo real (`from`/`to`) y contener TODAS sus fechas consecutivas. Los meses ya
  // cerrados deben cubrir del dia 1 al ultimo natural; el mes vigente puede terminar en
  // el ultimo dia publicado, pero nunca tener agujeros internos.
  function validatePvpcMonthCoverage(data, expectedMonth, timeZone, { todayLocal = null, freshnessDays = null } = {}) {
    if (!data || typeof data !== 'object' || !/^\d{4}-\d{2}$/.test(expectedMonth)
      || !data.days || typeof data.days !== 'object' || Array.isArray(data.days)) {
      return { ok: false, reason: 'invalid-month' };
    }
    const dates = Object.keys(data.days).sort();
    // Los datasets runtime generados por el repositorio usan schema v2. Aceptar un
    // payload legacy aquí permitiría que un HTTP 200 truncado omitiera `from`/`to` y
    // esquivara toda la garantía mensual.
    if (data.schema_version !== 2) return { ok: false, reason: 'unsupported-schema' };
    if (!dates.length || !/^\d{4}-\d{2}-\d{2}$/.test(data.from) || !/^\d{4}-\d{2}-\d{2}$/.test(data.to)) {
      return { ok: false, reason: 'missing-range' };
    }
    const monthStart = `${expectedMonth}-01`;
    const monthEnd = lastDayOfMonth(expectedMonth);
    if (data.from !== dates[0] || data.to !== dates[dates.length - 1]
      || data.from < monthStart || data.to > monthEnd) {
      return { ok: false, reason: 'range-mismatch' };
    }
    // Todo mes anterior al mes local vigente es cerrado. El vigente/futuro puede acabar
    // en el ultimo dia que REE haya publicado, pero siempre empieza el dia 1.
    const currentMonth = todayLocal?.slice(0, 7) || null;
    if (data.from !== monthStart || (currentMonth && expectedMonth < currentMonth && data.to !== monthEnd)) {
      return { ok: false, reason: 'incomplete-month' };
    }
    // Integridad no implica frescura: durante el mes vigente una copia 2xx antigua puede
    // ser internamente perfecta pero quedarse congelada. Cada consumidor aporta la misma
    // tolerancia que usa su guard operativo (PVPC: 1 dia; excedentes: 2 dias).
    if (currentMonth === expectedMonth && Number.isInteger(freshnessDays) && freshnessDays >= 0
      && data.to < addDaysYmd(todayLocal, -freshnessDays)) {
      return { ok: false, reason: 'stale-month' };
    }
    const provisionalDays = [];
    for (let i = 0; i < dates.length; i += 1) {
      const date = dates[i];
      if (!date.startsWith(`${expectedMonth}-`) || (i > 0 && date !== addDaysYmd(dates[i - 1], 1))) {
        return { ok: false, reason: 'non-contiguous-days' };
      }
      const allowPartial = todayLocal !== null && date >= todayLocal;
      const coverage = validatePvpcDayCoverage(date, data.days[date], timeZone, { allowPartial });
      if (!coverage.ok) return { ok: false, reason: coverage.reason, date };
      if (allowPartial && !validateClosedPvpcDay(date, data.days[date], timeZone).ok) provisionalDays.push(date);
    }
    return { ok: true, provisionalDays };
  }

  // Solo las etiquetas que identifican el método cuentan como real o estimada.
  function clasificarMetodoLectura(valor) {
    const metodo = String(valor ?? '').trim().toLowerCase();
    if (metodo === 'r' || /^real(?:es)?(?:$|\s)/.test(metodo)) return true;
    if (metodo === 'e' || /^(?:estimad[oa]s?|estimats?|estimated)(?:$|\s)/.test(metodo)) return false;
    return null;
  }

  // ===== EXPORTAR API PÚBLICA =====

  window.LF = window.LF || {};
  window.LF.csvUtils = {
    // Red
    fetchWithTimeout,
    fetchJsonWithTimeout,

    // Normalización
    stripBomAndTrim,
    stripOuterQuotes,
    parseNumberFlexibleCSV,
    parseNumberFlexible,
    normalizeHeaderName,
    normalizeHeaders,
    normalizeZonaFiscal,
    getCsvZoneProfiles,
    hasDstTransitionRecords,
    buildImportError,
    assertXlsxSheetWithinLimits,
    assertRelevantXlsxFormulasResolved,
    xlsxRowsFromSheet,
    csvErrorCodeForTracking,
    safeFileExtensionForTracking,
    shouldTrackFormatSignature,
    csvFormatSignatureForTracking,
    csvFormatSignatureFromFile,
    detectHeaderRow,

    // Parsing CSV
    MAX_KWH_HORARIOS,
    splitCSVLine,
    detectCSVSeparator,
    detectCSVSeparatorFromLines,
    parseCSVToRows,
    parseEnergyTableRows,
    clasificarMetodoLectura,
    guessEnergyHeaderRow,
    bestEnergyHeaderCandidate,
    isDatadisMonthlyFormat,
    isMonthlyPeriodColumnsFormat,
    parseDatadisMonthlyRows,

    // Mapeo de columnas y centinelas
    detectColumnMapping,
    classifyAmbiguousColumn,
    detectUnmappedSolarColumns,
    buildUnmappedSolarError,

    // Matriz horaria (Fecha + H01..H24), compartida por home y solar
    isHourlyMatrixHeaderRow,
    findHourlyMatrixHeaderRow,
    parseHourlyMatrixRows,

    // Fechas
    parseDateFlexible,
    ymdLocal,
    spanDaysInclusiveFromTimestamps,
    validateCsvSpanFromRecords,
    crearSeleccionMeses,
    montarSeleccionMeses,
    monthsAreConsecutive,
    calculateMonthCoverage,
    buildEdgeStitchPlan,
    applyEdgeStitchPlan,
    formatMonthYear,
    listaMesesTexto,
    rangoFechasTexto,
    analizarVertidoPublicado,
    rehacerAvisoVertidoVacio,
    AVISO_VERTIDO_COLUMNA_VACIA,
    addDaysYmd,

    // Festivos y periodos
    getFestivosNacionales,
    esFestivoNacionalMmdd,
    getPeriodoHorarioCSV,

    // Validacion de dia civil PVPC/excedentes (home, Observatorio, excedentes)
    formatYmdInTimeZone,
    validatePvpcDayCoverage,
    validateClosedPvpcDay,
    validateStaticPriceDatasetIdentity,
    validatePvpcMonthCoverage
  };

  // Debug log
  if (typeof lfDbg === 'function') {
    lfDbg('[CSV-Utils] Biblioteca cargada correctamente');
  }

})();
