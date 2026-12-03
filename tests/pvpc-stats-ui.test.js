import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

/**
 * @vitest-environment jsdom
 */

const utilsCode = fs.readFileSync(path.resolve(__dirname, '../js/lf-csv-utils.js'), 'utf8');
const csvCode = fs.readFileSync(path.resolve(__dirname, '../js/pvpc-stats-csv.js'), 'utf8');
const uiCode = fs.readFileSync(path.resolve(__dirname, '../js/pvpc-stats-ui.js'), 'utf8');
const engineCode = fs.readFileSync(path.resolve(__dirname, '../js/pvpc-stats-engine.js'), 'utf8');
const loadCsvUtils = new Function('window', utilsCode);
const loadPvpcStatsCsv = new Function('window', csvCode);
const loadPvpcStatsUi = new Function('window', uiCode);
const loadPvpcStatsEngine = new Function('window', engineCode);

function buildV2Month(ym, overrides = {}) {
  const [year, month] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' });
  const localDate = (ts) => formatter.format(new Date(ts * 1000));
  const days = {};
  for (let day = 1; day <= last; day += 1) {
    const date = `${ym}-${String(day).padStart(2, '0')}`;
    const guess = Date.UTC(year, month - 1, day) / 1000;
    let start = null;
    for (let shift = -14 * 3600; shift <= 14 * 3600; shift += 3600) {
      const candidate = guess + shift;
      if (localDate(candidate) === date && localDate(candidate - 3600) !== date) { start = candidate; break; }
    }
    days[date] = [];
    for (let ts = start; localDate(ts) === date; ts += 3600) days[date].push([ts, 0.04]);
  }
  Object.assign(days, overrides);
  return { schema_version: 2, timezone: 'Europe/Madrid', from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, '0')}`, days };
}

describe('PVPC stats UI CSV fallback helpers', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    window.LF = {};
    window.__LF_pvpcStatsCsvLoaded = false;

    Object.defineProperty(document, 'readyState', {
      configurable: true,
      get: () => 'loading'
    });

    loadCsvUtils(window);
    loadPvpcStatsCsv(window);
    loadPvpcStatsUi(window);
  });

  it('preserves the hour from fecha_hora values in the XLSX fallback path', () => {
    const { parseDateFlexible } = window.LF.csvUtils;
    const { parseDateHourValue, getHourIndex } = window.LF.pvpcStatsCsvHelpers;

    const parsed = parseDateHourValue('2026-04-01 13:45', parseDateFlexible);

    expect(parsed.fecha).toBeInstanceOf(Date);
    expect(parsed.fecha.getFullYear()).toBe(2026);
    expect(parsed.fecha.getMonth()).toBe(3);
    expect(parsed.fecha.getDate()).toBe(1);
    expect(parsed.hora).toBe(14);
    expect(getHourIndex(parsed.hora, parsed.fecha)).toBe(13);
  });

  it('falls back to date-only parsing when there is no hour in the cell', () => {
    const { parseDateFlexible } = window.LF.csvUtils;
    const { parseDateHourValue } = window.LF.pvpcStatsCsvHelpers;

    const parsed = parseDateHourValue('2026-04-01', parseDateFlexible);

    expect(parsed.fecha).toBeInstanceOf(Date);
    expect(parsed.hora).toBeNull();
  });

  it('rejects personal CSV/XLSX files above 10 MB before reading them', async () => {
    const { parseCsvOrXlsx } = window.LF.pvpcStatsCsvHelpers;
    const hugeFile = {
      name: 'huge.csv',
      size: 10 * 1024 * 1024 + 1,
      text: () => {
        throw new Error('should not read file contents');
      }
    };

    await expect(parseCsvOrXlsx(hugeFile)).rejects.toThrow(/10 MB/);
  });


  it('reintenta el mes de excedentes del fallback tras un 503 en la misma sesion', async () => {
    delete window.LF.surplusPrices;
    // Dia civil COMPLETO en Europe/Madrid (24h desde 1774994400 = 2026-04-01 00:00
    // local): un unico punto horario ya no pasa el validador compartido de cobertura
    // (bloqueante 2, 12/08/2026).
    const fullDay = Array.from({ length: 24 }, (_, h) => [1774994400 + h * 3600, 0.04]);
    let attempts = 0;
    global.fetch = async () => {
      attempts += 1;
      if (attempts === 1) return { ok: false, status: 503 };
      return {
        ok: true,
        json: async () => buildV2Month('2026-04', { '2026-04-01': fullDay })
      };
    };

    try {
      const first = await window.__LF_PvpcStatsCsv.loadSurplusMonth('8741', '2026-04');
      const second = await window.__LF_PvpcStatsCsv.loadSurplusMonth('8741', '2026-04');

      expect(first).toBeNull();
      expect(second?.days?.['2026-04-01']).toHaveLength(24);
      expect(attempts).toBe(2);
    } finally {
      delete global.fetch;
    }
  });

  it('reintenta un payload de excedentes malformado aunque responda HTTP 200', async () => {
    delete window.LF.surplusPrices;
    // Dia civil COMPLETO en Europe/Madrid para el segundo intento (el primero sigue
    // siendo invalido por si solo: la fecha declarada no pertenece al mes pedido).
    const fullDay = Array.from({ length: 24 }, (_, h) => [1774994400 + h * 3600, 0.04]);
    let attempts = 0;
    global.fetch = async () => {
      attempts += 1;
      if (attempts === 1) return { ok: true, json: async () => ({ days: { '2026-05-01': [[1777586400, 0.04]] } }) };
      return {
        ok: true,
        json: async () => buildV2Month('2026-04', { '2026-04-01': fullDay })
      };
    };

    try {
      const first = await window.__LF_PvpcStatsCsv.loadSurplusMonth('8741', '2026-04');
      const second = await window.__LF_PvpcStatsCsv.loadSurplusMonth('8741', '2026-04');

      expect(first).toBeNull();
      expect(second?.days?.['2026-04-01']).toHaveLength(24);
      expect(attempts).toBe(2);
    } finally {
      delete global.fetch;
    }
  });

  it('maps DST fallback days with exact CNMC hours, including hora 25 and later hours', () => {
    const { getHourIndex, buildCnmcHourIndexMap, getVisualHourBucket } = window.LF.pvpcStatsCsvHelpers;
    const baseTs = Date.parse('2024-10-26T22:00:00Z') / 1000; // 00:00 local del 27/10/2024
    const dayHours = Array.from({ length: 25 }, (_, i) => [baseTs + i * 3600, i / 100]);

    const byCnmcHour = buildCnmcHourIndexMap(dayHours, 'Europe/Madrid');

    expect(byCnmcHour.get(3)).toBe(2);   // Primera 02:00 local
    expect(byCnmcHour.get(25)).toBe(3);  // Segunda 02:00 local
    expect(byCnmcHour.get(4)).toBe(4);   // 03:00 local, ya desplazada

    expect(getHourIndex(3, new Date('2024-10-27T00:00:00'), dayHours, 'Europe/Madrid')).toBe(2);
    expect(getHourIndex(25, new Date('2024-10-27T00:00:00'), dayHours, 'Europe/Madrid')).toBe(3);
    expect(getHourIndex(4, new Date('2024-10-27T00:00:00'), dayHours, 'Europe/Madrid')).toBe(4);

    expect(getVisualHourBucket(24, new Date('2024-10-27T00:00:00'))).toBe(23);
    expect(getVisualHourBucket(25, new Date('2024-10-27T00:00:00'))).toBe(2);
    expect(getVisualHourBucket(4, new Date('2024-10-27T00:00:00'))).toBe(3);

    const hourly = new Array(24).fill(0);
    hourly[getVisualHourBucket(24)] += 1;
    hourly[getVisualHourBucket(25)] += 1;

    expect(hourly).toHaveLength(24);
    expect(hourly[23]).toBe(1);
    expect(hourly[2]).toBe(1);
  });

  // Reproduccion exacta del hallazgo de Codex (bloqueante 2, 12/08/2026): un mes de
  // excedentes HTTP 200 con un dia HISTORICO (no "hoy") muy incompleto no puede tratarse
  // como sano en el importador CSV del Observatorio.
  it('rechaza loadSurplusMonth si un día histórico llega con muchas horas ausentes', async () => {
    delete window.LF.surplusPrices;
    const fullDay = Array.from({ length: 24 }, (_, h) => [1774994400 + h * 3600, 0.04]);
    global.fetch = async () => ({
      ok: true,
      json: async () => buildV2Month('2026-04', { '2026-04-01': fullDay.slice(0, 10) })
    });

    try {
      const result = await window.__LF_PvpcStatsCsv.loadSurplusMonth('8741', '2026-04');
      expect(result).toBeNull();
    } finally {
      delete global.fetch;
    }
  });
});

// Anadido 25/07/2026: el observatorio era el unico de los tres importadores que NO enviaba
// el motivo del error a analitica, asi que en GoatCounter se veia
// 'csv-import-error/estadisticas/csv' sin poder saber por que habia fallado.
describe('Observatorio: el evento de error CSV lleva el motivo', () => {
  it('emite csv-import-error con extension Y codigo de error como tercer segmento', () => {
    expect(uiCode).toMatch(
      /trackStatsEvent\(\s*'csv-import-error'\s*,\s*\[\s*'estadisticas'\s*,\s*extension\s*,\s*errorCode\s*\]/
    );
  });

  it('el codigo sale de csvErrorCodeForTracking, nunca del mensaje literal', () => {
    expect(uiCode).toMatch(/const errorCode = window\.LF\?\.csvUtils\?\.csvErrorCodeForTracking\?\.\(/);
    // Nunca debe enviarse err.message como segmento del path.
    expect(uiCode).not.toMatch(/trackStatsEvent\([^)]*err\?\.message/);
  });
});


describe('Observatorio: cobertura parcial del CSV de excedentes', () => {
  it('muestra la energía aportada completa y no inventa importe para un mes sin precio', () => {
    expect(uiCode).toContain('Number.isFinite(stats.inputKwh) ? stats.inputKwh : stats.totalKwh');
    expect(uiCode).toContain("row.pricedHours > 0 ? fmtEur(row.eur) : '—'");
    expect(uiCode).toContain('La compensación y el precio medio solo incluyen la energía con precio disponible.');
  });
});


describe('Observatorio: kWh del CSV con la precision que usa el calculo', () => {
  it('no redondea a una decima la energia aportada (10,04 kWh no puede verse como 10,0)', () => {
    const { fmtKwh } = window.__LF_PvpcStatsUiHelpers;
    expect(fmtKwh(10.04)).toBe('10,04\u00a0kWh');
    expect(fmtKwh(10.04)).not.toContain('10,0\u00a0');
    // Ninguna ruta del CSV de excedentes vuelve a forzar un decimal.
    expect(uiCode).not.toMatch(/fmtKwh\([^)]*,\s*1\)/);
  });
});


describe('Observatorio: recomendaciones horarias con cobertura parcial', () => {
  it('no crea un bloque de 3 horas si alguna de sus horas todavía no tiene datos', () => {
    const { computeWindowOptions } = window.__LF_PvpcStatsUiHelpers;

    expect(computeWindowOptions([0.10, 0.20, null, null], 3)).toEqual([]);

    // Solo la ventana 0-3 esta completa; la que empieza en 1 incluye un null y se descarta.
    // La media se compara con tolerancia: (0,10+0,20+0,30)/3 da 0.20000000000000004 en
    // coma flotante, asi que una igualdad exacta contra 0.20 falla sin que haya bug.
    const ventanas = computeWindowOptions([0.10, 0.20, 0.30, null], 3);
    expect(ventanas).toHaveLength(1);
    expect(ventanas[0].start).toBe(0);
    expect(ventanas[0].end).toBe(3);
    expect(ventanas[0].avg).toBeCloseTo(0.20, 10);
  });
});


describe('Observatorio: una carga obsoleta no puede pintar un error sobre la selección actual', () => {
  it('comprueba el token antes de mostrar el error del primer loadYearData', () => {
    expect(uiCode).toMatch(
      /catch \(e\) \{\s*\/\/[\s\S]*?if \(myToken !== _rerenderToken\) return;\s*showError\('Error cargando dataset local\.'\)/
    );
  });
});

describe('Observatorio: el año anterior se pide a la vez que el actual', () => {
  // En serie, los graficos llegaban 0,5 s mas tarde en movil con red lenta (12/11/2026).
  it('arranca la carga del año anterior, con su catch, antes de esperar la del año actual', () => {
    const prev = uiCode.search(
      /const prevYearPromise = [\s\S]*?: PVPC_STATS\s*\.loadYearData\(Number\(state\.geo\), Number\(state\.year\) - 1, state\.type\)\s*\.catch\(\(\) => null\);/
    );
    const current = uiCode.indexOf('yearData = await PVPC_STATS.loadYearData(Number(state.geo), Number(state.year), state.type);');
    expect(prev, 'falta la carga anticipada del año anterior').toBeGreaterThan(-1);
    expect(current).toBeGreaterThan(-1);
    expect(prev).toBeLessThan(current);
    expect(uiCode).toContain('const prevYearData = await prevYearPromise;');
  });

  it('no pide un año anterior al primero del dataset (2021 no pide 2020)', () => {
    expect(uiCode).toMatch(
      /const prevYearPromise = Number\(state\.year\) - 1 < DATASET_MIN_YEAR\s*\?\s*Promise\.resolve\(null\)/
    );
  });
});


describe('Observatorio: degradacion explicita por meses remotos fallidos', () => {
  it('muestra que los indicadores son parciales e identifica los meses fallidos', () => {
    expect(uiCode).toContain('datos parciales');
    expect(uiCode).toMatch(/status\.failedMonths\.join\(', '\)/);
  });

  it('marca rolling 12m y YoY si el año previo es parcial aunque el visible esté completo', () => {
    const { getKpiCoverageSuffixes } = window.__LF_PvpcStatsUiHelpers;
    const P = ' · ⚠ parcial';

    expect(getKpiCoverageSuffixes({ partial: false }, { partial: true }, { partial: true }))
      .toEqual({ current: '', rolling12m: P, yoy: P });
    expect(getKpiCoverageSuffixes({ partial: false }, { partial: true }, { partial: false }))
      .toEqual({ current: '', rolling12m: P, yoy: '' });
    expect(getKpiCoverageSuffixes({ partial: true }, { partial: false }, { partial: false }))
      .toEqual({ current: P, rolling12m: P, yoy: P });
    expect(getKpiCoverageSuffixes({ partial: false }, { partial: false }, { partial: false }))
      .toEqual({ current: '', rolling12m: '', yoy: '' });
  });

  // Ronda 67: en Canarias el dia en curso llega cada dia con 23 horas (provisional) y los años
  // estan completos. Los KPI 1-3 decian "provisional" y la media de 12 meses y la interanual
  // "parcial" por la misma causa, como si faltaran datos.
  // Ronda 67: el Observatorio solo mostraba los avisos "Se descartaron...". El neteo horario
  // cambia los kWh vertidos respecto al fichero (1.csv: diciembre 88,50 -> 81,08 kWh) y su aviso
  // se perdia, con un "Archivo procesado correctamente" como unica explicacion.
  it('muestra todos los avisos del importador, tambien el neteo y el cambio de hora', () => {
    const { buildCsvImportNotice } = window.__LF_PvpcStatsUiHelpers;
    const neteo = 'Neteo horario aplicado en 82 filas con consumo y excedentes simultáneos.';
    const dst = 'Ajustado cambio horario de marzo (CCH-CONS 1-23 → horas reales).';
    const descarte = 'Se descartaron 3 filas sin fecha válida.';
    expect(buildCsvImportNotice([dst, neteo, descarte])).toBe(`${dst} ${neteo} ${descarte}`);
    expect(buildCsvImportNotice(undefined)).toBe('');
    expect(buildCsvImportNotice(['  ', ''])).toBe('');
    expect(uiCode).toContain('csvState.importNotice = buildCsvImportNotice(parsed.warnings);');
  });

  it('rotula igual un dia en curso provisional en todos los KPI, sin llamarlo parcial', () => {
    const { getKpiCoverageSuffixes } = window.__LF_PvpcStatsUiHelpers;
    const V = ' · ⚠ provisional';
    expect(getKpiCoverageSuffixes({ partial: false, provisional: true }, { partial: false }, { partial: false }))
      .toEqual({ current: V, rolling12m: V, yoy: V });
    // Si ademas falta un mes del año anterior, la ventana SI es parcial y manda sobre provisional.
    expect(getKpiCoverageSuffixes({ partial: false, provisional: true }, { partial: true }, { partial: true }))
      .toEqual({ current: V, rolling12m: ' · ⚠ parcial', yoy: ' · ⚠ parcial' });
  });
});

// Auditoría temática de importaciones 24/08/2026: si la selección B falla, el estado de A
// no puede sobrevivir oculto y reaparecer cuando un rerender posterior llama refreshCsvStats().
describe('Observatorio: una importación fallida invalida el CSV anterior', () => {
  it('limpia records y reloj de zona antes de borrar la UI en el catch de importación', () => {
    expect(uiCode).toMatch(
      /trackStatsEvent\(\s*'csv-import-error'[\s\S]*?csvState\.records\s*=\s*null;\s*csvState\.canaryClock\s*=\s*null;\s*renderCsvStats\(null, \{ announceEmpty: false \}\)/
    );
  });


  it('un refresco posterior de año/zona no puede reusar A porque refreshCsvStats corta sin records', () => {
    expect(uiCode).toMatch(
      /const refreshCsvStats\s*=\s*async\s*\([^)]*\)\s*=>\s*\{\s*if\s*\(!csvState\.records\)\s*return;/
    );
    expect(uiCode).toMatch(/await refreshCsvStats\(\(\) => myToken === _rerenderToken\)/);
  });
});

// Ronda 12: la UI no puede presentar un mes natural abierto como equivalente a un
// mes cerrado. El motor acepta correctamente el mes vigente hasta el ultimo dia
// publicado; la frontera que decide como etiquetarlo/compararlo es esta UI.
describe('Observatorio: cobertura de medias mensuales', () => {
  it('conserva la media hasta la fecha para tendencia, pero marca el mes abierto', () => {
    const { buildMonthlyFromDaily } = window.__LF_PvpcStatsUiHelpers;
    const labels = Array.from({ length: 25 }, (_, i) => `2026-08-${String(i + 1).padStart(2, '0')}`);
    const monthly = buildMonthlyFromDaily(labels, labels.map(() => 0.20));

    expect(monthly.values[7]).toBeCloseTo(0.20, 10);
    expect(monthly.complete[7]).toBe(false);
    expect(monthly.coverageTo[7]).toBe('2026-08-25');
    expect(uiCode).toContain('media hasta ${ds.coverageTo[ctx.dataIndex]}');
  });

  it('no usa el mes abierto para mejor/peor mes cerrado aunque sea el extremo numerico', () => {
    const { buildMonthlyFromDaily, getMonthlyExtremes } = window.__LF_PvpcStatsUiHelpers;
    const labels = [];
    const values = [];
    for (let d = 1; d <= 31; d += 1) {
      labels.push(`2026-07-${String(d).padStart(2, '0')}`);
      values.push(0.10);
    }
    for (let d = 1; d <= 25; d += 1) {
      labels.push(`2026-08-${String(d).padStart(2, '0')}`);
      values.push(0.50);
    }

    const monthly = buildMonthlyFromDaily(labels, values);
    const pvpc = getMonthlyExtremes(monthly, false);
    const surplus = getMonthlyExtremes(monthly, true);

    // El mes es la asercion que discrimina (julio cerrado, no agosto abierto). El valor
    // se compara con tolerancia: la media acumula error IEEE-754 al sumar 31 sumandos,
    // igual que en el caso de cobertura parcial de mas arriba.
    for (const extremo of [pvpc.best, pvpc.worst, surplus.best, surplus.worst]) {
      expect(extremo.m).toBe(6);
      expect(extremo.v).toBeCloseTo(0.10, 10);
    }
    expect(uiCode).toContain('Mejor mes cerrado (media)');
  });

  it('no da por cerrado el ultimo dia natural si el motor lo marca provisional', () => {
    const { buildMonthlyFromDaily, computeMonthlyFromYearData } = window.__LF_PvpcStatsUiHelpers;
    const labels = Array.from({ length: 31 }, (_, i) => `2026-08-${String(i + 1).padStart(2, '0')}`);
    const monthly = buildMonthlyFromDaily(labels, labels.map(() => 0.20), ['2026-08-31']);
    const days = Object.fromEntries(labels.map((d) => [d, [[1, 0.20]]]));
    const comparison = computeMonthlyFromYearData({ meta: { year: 2026, provisionalDays: ['2026-08-31'] }, days });

    expect(monthly.complete[7]).toBe(false);
    expect(comparison.values[7]).toBeNull();
  });

  it('deja un hueco en la comparativa interanual para un mes natural aun abierto', () => {
    const { computeMonthlyFromYearData } = window.__LF_PvpcStatsUiHelpers;
    const days = {};
    for (let d = 1; d <= 31; d += 1) days[`2026-07-${String(d).padStart(2, '0')}`] = [[d, 0.10]];
    for (let d = 1; d <= 25; d += 1) days[`2026-08-${String(d).padStart(2, '0')}`] = [[100 + d, 0.50]];

    const monthly = computeMonthlyFromYearData({ meta: { year: 2026 }, days });

    expect(monthly.values[6]).toBeCloseTo(0.10, 10);
    expect(monthly.values[7]).toBeNull();
  });
});

// Ronda 12: un perfil agregado puede tener las 24 cubetas finitas aunque falte un
// mes entero o el ultimo dia solo tenga algunas horas. La UI debe conservar esa
// procedencia en el copy y no presentar el consejo como definitivo.
describe('Observatorio: procedencia de la recomendacion horaria', () => {
  it('distingue dias completos, dias provisionales y meses fallidos en vista anual', () => {
    const { getHourlyCoverageState } = window.__LF_PvpcStatsUiHelpers;
    const source = {
      days: {
        '2026-08-23': [],
        '2026-08-24': [],
        '2026-08-25': []
      }
    };
    const coverage = getHourlyCoverageState({
      failedMonths: ['02'],
      provisionalDays: ['2026-08-25']
    }, source, 'all');

    expect(coverage).toEqual({
      days: 3,
      completeDays: 2,
      provisionalDays: ['2026-08-25'],
      failedMonths: ['02'],
      partial: true,
      provisional: true
    });
    expect(uiCode).toContain('Consejo${adviceState}:');
    expect(uiCode).toContain('cobertura parcial');
  });

  it('mantiene el aviso si el mes seleccionado es precisamente el que fallo', () => {
    const { getHourlyCoverageState } = window.__LF_PvpcStatsUiHelpers;
    const coverage = getHourlyCoverageState({
      failedMonths: ['02'],
      provisionalDays: []
    }, { days: {} }, '02');

    expect(coverage.partial).toBe(true);
    expect(coverage.failedMonths).toEqual(['02']);
  });

  it('no hereda el fallo de otro mes al mirar un mes concreto que si esta completo', () => {
    const { getHourlyCoverageState } = window.__LF_PvpcStatsUiHelpers;
    const coverage = getHourlyCoverageState({
      failedMonths: ['02'],
      provisionalDays: ['2026-08-25']
    }, { days: { '2026-07-01': [], '2026-07-02': [] } }, '07');

    expect(coverage.partial).toBe(false);
    expect(coverage.provisional).toBe(false);
    expect(coverage.completeDays).toBe(2);
  });
});

// Ronda 12: los parametros son entrada hostil. Un enlace manipulado no puede dejar
// selects sin opcion representable ni duplicar series de comparacion.
describe('Observatorio: normalizacion del estado de URL', () => {
  it('conserva los valores validos compartidos por enlace', () => {
    const { parseParams } = window.__LF_PvpcStatsUiHelpers;
    history.replaceState(null, '', '/estadisticas/?type=surplus&geo=8742&year=2025&month=03&trendMode=monthly');

    expect(parseParams()).toMatchObject({
      type: 'surplus',
      geo: '8742',
      year: '2025',
      month: '03',
      trendMode: 'monthly'
    });
  });

  it('normaliza valores no representables antes de construir el estado', () => {
    const { parseParams } = window.__LF_PvpcStatsUiHelpers;
    const currentYear = String(new Date().getFullYear());
    history.replaceState(null, '', '/estadisticas/?type=otro&geo=9999&year=9999&month=13&trendMode=otro');

    const parsed = parseParams();

    expect(parsed).toMatchObject({
      type: 'pvpc',
      geo: '8741',
      year: currentYear,
      month: 'all',
      trendMode: 'daily'
    });
  });

  it('deduplica, filtra y limita compareYears sin aceptar decimales ni anos futuros', () => {
    const { normalizeSelectedYears } = window.__LF_PvpcStatsUiHelpers;
    const currentYear = new Date().getFullYear();
    const raw = `${currentYear},${currentYear},${currentYear - 1},2025.5,9999,2020,${currentYear - 2},${currentYear - 3},${currentYear - 4}`;

    const selected = normalizeSelectedYears(String(currentYear), raw);

    expect(selected.length).toBeLessThanOrEqual(4);
    expect(new Set(selected).size).toBe(selected.length);
    expect(selected.every((y) => Number.isInteger(y) && y >= 2021 && y <= currentYear)).toBe(true);
    expect(selected[0]).toBe(currentYear);
  });

  it('usa un ano base valido si el fallback recibe tambien un year hostil', () => {
    const { normalizeSelectedYears } = window.__LF_PvpcStatsUiHelpers;
    const currentYear = new Date().getFullYear();

    const selected = normalizeSelectedYears('9999', '');

    expect(selected[0]).toBe(currentYear);
    expect(selected.every((y) => y >= 2021 && y <= currentYear)).toBe(true);
  });
});

describe('Observatorio: rolling 12m se ancla en el ano seleccionado', () => {
  it('no muestra la media del ano anterior si el ano visible no cargo ninguna observacion', () => {
    const { computeRolling12m } = window.__LF_PvpcStatsUiHelpers;
    const previous = {
      days: {
        '2025-12-30': [[1, 0.10], [2, 0.20]],
        '2025-12-31': [[3, 0.30], [4, 0.40]]
      }
    };

    expect(computeRolling12m({ days: {} }, previous)).toBeNull();
  });

  it('sigue usando el ano anterior para completar la ventana cuando si existe ancla actual', () => {
    const { computeRolling12m } = window.__LF_PvpcStatsUiHelpers;
    const current = { days: { '2026-01-01': [[3, 0.30], [4, 0.30]] } };
    const previous = { days: { '2025-12-31': [[1, 0.10], [2, 0.10]] } };

    expect(computeRolling12m(current, previous)).toBeCloseTo(0.20, 10);
  });
});

describe('Observatorio: el selector de anyo no se rompe al cruzar el anyo', () => {
  it('el HTML no cablea anyos: la unica fuente del rango es el JS', () => {
    const html = fs.readFileSync(path.resolve(__dirname, '../estadisticas/index.html'), 'utf8');
    const select = html.match(/<select id="yearSelector"[^>]*>([\s\S]*?)<\/select>/);

    expect(select).not.toBeNull();
    expect(select[1]).not.toMatch(/<option/i);
  });

  it('genera las opciones desde DATASET_MIN_YEAR hasta el anyo en curso', () => {
    const { getAvailableYearsDesc, DATASET_MIN_YEAR } = window.__LF_PvpcStatsUiHelpers;
    const years = getAvailableYearsDesc(new Date('2026-08-25T10:00:00Z'));

    expect(years[0]).toBe(2026);
    expect(years[years.length - 1]).toBe(DATASET_MIN_YEAR);
    expect(years).toEqual([...years].sort((a, b) => b - a));
  });

  it('un anyo futuro sigue siendo seleccionable cuando el reloj llega a el (rollover)', () => {
    const { populateYearSelector } = window.__LF_PvpcStatsUiHelpers;
    const select = document.createElement('select');

    // 31/12/2026 a mediodia: 2027 no existe todavia y no debe ofrecerse.
    // OJO con la hora elegida: el rango sale de getFullYear(), que es hora LOCAL, asi
    // que a las 23:00Z del 31/12 en Europe/Madrid ya es 2027 y el test se volveria
    // contradictorio consigo mismo.
    populateYearSelector(select, new Date('2026-12-31T12:00:00Z'));
    expect(Array.from(select.options).map((o) => o.value)).not.toContain('2027');

    // 01/01/2027: el mismo control tiene que admitir el anyo nuevo. Sin esto, el
    // <select> descarta el value y queda vacio mientras el estado ya usa 2027.
    populateYearSelector(select, new Date('2027-01-01T12:00:00Z'));
    select.value = '2027';
    expect(select.value).toBe('2027');
    expect(select.selectedIndex).toBe(0);
  });

  it('repoblar con el mismo rango no pierde la seleccion del usuario', () => {
    const { populateYearSelector } = window.__LF_PvpcStatsUiHelpers;
    const select = document.createElement('select');
    const hoy = new Date('2026-08-25T10:00:00Z');

    populateYearSelector(select, hoy);
    select.value = '2023';
    populateYearSelector(select, hoy);

    expect(select.value).toBe('2023');
  });


  it('applyStateToControls puebla el selector ANTES de asignarle el valor', () => {
    // Guardrail de cableado: el helper puede ser correcto y no servir de nada si nadie
    // lo llama, o si se llama despues de asignar el value (el <select> ya lo habria
    // descartado). Se comprueba sobre el cuerpo real de la funcion.
    const cuerpo = uiCode.match(/function applyStateToControls\([\s\S]*?\n  \}/);
    expect(cuerpo).not.toBeNull();

    const posPoblar = cuerpo[0].indexOf('populateYearSelector(els.year, new Date(), state)');
    const posAsignar = cuerpo[0].indexOf('els.year.value = state.year');

    expect(posPoblar).toBeGreaterThan(-1);
    expect(posAsignar).toBeGreaterThan(-1);
    expect(posPoblar).toBeLessThan(posAsignar);
  });
});

describe('Observatorio: los canvas siguen el tema activo', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    window.LF = {};
    delete window.__LF_PvpcStatsUiHelpers;
    Object.defineProperty(document, 'readyState', {
      configurable: true,
      get: () => 'loading'
    });
    loadPvpcStatsUi(window);
  });

  it('aplica a ejes, rejilla y leyenda la paleta recibida sin animar', () => {
    const update = vi.fn();
    const chart = {
      options: {
        scales: {
          x: { ticks: { color: 'old' }, grid: { display: false } },
          y: { ticks: { color: 'old' }, grid: { color: 'old-grid' } }
        },
        plugins: { legend: { labels: { color: 'old' } } }
      },
      update
    };

    const applied = window.__LF_PvpcStatsUiHelpers.applyChartTheme(
      chart,
      'rgba(0,0,0,.08)',
      'rgba(0,0,0,.72)'
    );

    expect(applied).toBe(true);
    expect(chart.options.scales.x.ticks.color).toBe('rgba(0,0,0,.72)');
    expect(chart.options.scales.y.ticks.color).toBe('rgba(0,0,0,.72)');
    expect(chart.options.scales.y.grid.color).toBe('rgba(0,0,0,.08)');
    expect(chart.options.plugins.legend.labels.color).toBe('rgba(0,0,0,.72)');
    expect(update).toHaveBeenCalledWith('none');
  });

  it('deriva la paleta del tema web y cablea el boton real del shell', () => {
    const { getChartThemeColors } = window.__LF_PvpcStatsUiHelpers;
    document.documentElement.classList.remove('light-mode');
    expect(getChartThemeColors()).toEqual({
      gridColor: 'rgba(255,255,255,.08)',
      textColor: 'rgba(255,255,255,.78)'
    });

    document.documentElement.classList.add('light-mode');
    expect(getChartThemeColors()).toEqual({
      gridColor: 'rgba(0,0,0,.08)',
      textColor: 'rgba(0,0,0,.72)'
    });

    const attachBody = uiCode.match(/function attachThemeToggle\(\)[\s\S]*?\n  \}/)?.[0] || '';
    expect(attachBody).toContain("getElementById('btnTheme')");
    expect(attachBody).toContain('setTimeout(syncChartTheme, 0)');
  });

  it('usa colores de sistema para los canvas cuando el navegador fuerza su paleta', () => {
    const { getChartThemeColors } = window.__LF_PvpcStatsUiHelpers;
    const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    try {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn(() => ({ matches: true, addEventListener: vi.fn() }))
      });

      expect(getChartThemeColors()).toEqual({ gridColor: 'GrayText', textColor: 'CanvasText' });
    } finally {
      if (originalMatchMedia) Object.defineProperty(window, 'matchMedia', originalMatchMedia);
      else delete window.matchMedia;
    }

    expect(uiCode).toContain("window.matchMedia('(forced-colors: active)')");
    expect(uiCode).toContain("forcedColors?.addEventListener?.('change', syncChartTheme)");
  });

  it('limita las fechas del grafico de tendencia cuando el canvas es estrecho', () => {
    const { getTrendMaxTicksLimit } = window.__LF_PvpcStatsUiHelpers;

    expect(getTrendMaxTicksLimit('daily', 390)).toBe(3);
    expect(getTrendMaxTicksLimit('monthly', 390)).toBe(6);
    expect(getTrendMaxTicksLimit('daily', 900)).toBe(8);
    expect(getTrendMaxTicksLimit('monthly', 900)).toBe(12);
    expect(uiCode).toContain('ticks.maxTicksLimit = getTrendMaxTicksLimit(mode, size?.width)');
  });
});

// Ronda 28: las cifras del Observatorio. Dos productores distintos publicaban la media de
// un mismo mes con unidades distintas (media de medias diarias frente a media horaria), y
// el subtitulo del perfil horario seguia hablando del año cuando el grafico ya solo pintaba
// un mes.
describe('Observatorio: unidad de las medias y universo declarado', () => {
  function buildOctober(hoursByDay) {
    const days = {};
    for (let d = 1; d <= 31; d += 1) {
      const dateStr = `2021-10-${String(d).padStart(2, '0')}`;
      const horas = hoursByDay(d);
      days[dateStr] = Array.from({ length: horas.count }, (_, i) => [d * 100 + i, horas.price]);
    }
    return { meta: { year: 2021 }, days };
  }

  it('mide el mes en la comparativa con la misma unidad que la tendencia', () => {
    const { buildMonthlyFromDaily, computeMonthlyFromYearData } = window.__LF_PvpcStatsUiHelpers;
    // Octubre real: el dia del cambio de hora trae 25 horas. Ponderar por horas le da mas
    // peso que a los demas dias y separa las dos medias del mismo mes.
    const yearData = buildOctober((d) => (d === 31 ? { count: 25, price: 0.20 } : { count: 24, price: 0.10 }));
    const labels = Object.keys(yearData.days);
    const dailyValues = labels.map((dateStr) => {
      const horas = yearData.days[dateStr];
      return horas.reduce((acc, h) => acc + h[1], 0) / horas.length;
    });

    const tendencia = buildMonthlyFromDaily(labels, dailyValues);
    const comparativa = computeMonthlyFromYearData(yearData);

    expect(comparativa.values[9]).toBeCloseTo(tendencia.values[9], 12);
    // Referencia explicita: 30 dias a 0,10 y uno a 0,20, promediados por dia.
    expect(comparativa.values[9]).toBeCloseTo((30 * 0.10 + 0.20) / 31, 12);
    // La media ponderada por horas de este mismo mes es OTRA cifra: si el test pasara con
    // ella, no estaria discriminando nada.
    expect(comparativa.values[9]).not.toBeCloseTo((30 * 24 * 0.10 + 25 * 0.20) / 745, 12);
  });

  it('no cambia la comparativa cuando todos los dias del mes tienen las mismas horas', () => {
    const { computeMonthlyFromYearData } = window.__LF_PvpcStatsUiHelpers;
    const yearData = buildOctober(() => ({ count: 24, price: 0.10 }));

    expect(computeMonthlyFromYearData(yearData).values[9]).toBeCloseTo(0.10, 12);
  });

  it('describe el año solo cuando el perfil horario es del año', () => {
    const { buildHourlySubtitle } = window.__LF_PvpcStatsUiHelpers;

    expect(buildHourlySubtitle(false, { month: 'all', year: '2026' })).toContain('del año');
    expect(buildHourlySubtitle(false, { month: '', year: '2026' })).toContain('del año');
    expect(buildHourlySubtitle(false, {})).toContain('del año');
  });

  it('nombra el mes elegido en el subtitulo del perfil horario', () => {
    const { buildHourlySubtitle } = window.__LF_PvpcStatsUiHelpers;
    const pvpc = buildHourlySubtitle(false, { month: '08', year: '2026' });
    const surplus = buildHourlySubtitle(true, { month: '10', year: '2025' });

    expect(pvpc).toContain('de agosto de 2026');
    expect(pvpc).not.toContain('del año');
    expect(pvpc).toContain('termo, lavadora, recarga, cocina');
    expect(surplus).toContain('de octubre de 2025');
    expect(surplus).not.toContain('del año');
    expect(surplus).toContain('se pagan mejor los excedentes');
  });

  it('mantiene el subtitulo enganchado al mes que filtra el grafico', () => {
    // El universo del grafico y el texto que lo describe salen del mismo `state`: si alguien
    // vuelve a fijar el texto, este contrato se rompe.
    expect(uiCode).toContain('els.hourlySubtitle.textContent = buildHourlySubtitle(isSurplus, state);');
    expect(uiCode).toContain('updateCopyForType(isSurplus, state);');
  });
});

describe('Observatorio: el anyo vigente es el del dataset, no el del navegador (ronda 41)', () => {
  let originalTz;

  beforeEach(() => {
    originalTz = process.env.TZ;
    window.LF = {};
    window.__LF_pvpcStatsCsvLoaded = false;
    Object.defineProperty(document, 'readyState', { configurable: true, get: () => 'loading' });
    loadCsvUtils(window);
    loadPvpcStatsCsv(window);
    loadPvpcStatsUi(window);
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env.TZ = originalTz;
  });

  const inBrowser = (tz, now) => {
    process.env.TZ = tz;
    vi.setSystemTime(new Date(now));
  };

  it('Tokio el 31/12 por la tarde en Espanha no ofrece 2027 ni lo acepta por URL', () => {
    const { getAvailableYearsDesc, normalizeSelectedYears, parseParams } = window.__LF_PvpcStatsUiHelpers;
    inBrowser('Asia/Tokyo', '2026-12-31T16:00:00Z');

    expect(getAvailableYearsDesc(new Date())[0]).toBe(2026);
    expect(normalizeSelectedYears('2027', '2027')).toEqual([2026, 2025, 2024]);
    history.replaceState(null, '', '/estadisticas/');
    expect(parseParams().year).toBe('2026');
    history.replaceState(null, '', '/estadisticas/?year=2027');
    expect(parseParams().year).toBe('2026');
  });

  it('Bogota con el 01/01 ya empezado en Espanha ofrece y acepta 2027', () => {
    const { getAvailableYearsDesc, normalizeSelectedYears, parseParams } = window.__LF_PvpcStatsUiHelpers;
    inBrowser('America/Bogota', '2027-01-01T00:30:00Z');

    expect(getAvailableYearsDesc(new Date())[0]).toBe(2027);
    expect(normalizeSelectedYears('9999', '')).toEqual([2027, 2026, 2025]);
    history.replaceState(null, '', '/estadisticas/?year=2027');
    expect(parseParams().year).toBe('2027');
  });

  it('el dataset canario cambia de anyo con su propia hora', () => {
    const { getAvailableYearsDesc, parseParams } = window.__LF_PvpcStatsUiHelpers;
    inBrowser('Europe/Madrid', '2026-12-31T23:30:00Z');

    expect(getAvailableYearsDesc(new Date(), { geo: '8741', type: 'pvpc' })[0]).toBe(2027);
    expect(getAvailableYearsDesc(new Date(), { geo: '8742', type: 'pvpc' })[0]).toBe(2026);
    // Los excedentes de Canarias van en hora canaria, como su PVPC (ronda 46).
    expect(getAvailableYearsDesc(new Date(), { geo: '8742', type: 'surplus' })[0]).toBe(2026);
    expect(getAvailableYearsDesc(new Date(), { geo: '8741', type: 'surplus' })[0]).toBe(2027);
    history.replaceState(null, '', '/estadisticas/?geo=8742&year=2027');
    expect(parseParams().year).toBe('2026');
  });

  it('ningun consumidor vuelve a leer el anyo del reloj del navegador', () => {
    // Arranque, etiqueta de "anyo en curso" y comparativa no tienen test de comportamiento
    // propio: la unica lectura permitida es el fallback de getDatasetCurrentYear.
    expect(uiCode.match(/getFullYear\(\)/g)).toHaveLength(1);
    expect(uiCode).toContain('return year ? Number(year) : now.getFullYear();');
    expect(uiCode).not.toMatch(/getMonth\(\)/);
  });
});

describe('Observatorio: el anyo sigue al dataset cuando cambian zona o tipo (ronda 41, C41-02)', () => {
  let originalTz;

  beforeEach(() => {
    originalTz = process.env.TZ;
    window.LF = {};
    window.__LF_pvpcStatsCsvLoaded = false;
    Object.defineProperty(document, 'readyState', { configurable: true, get: () => 'loading' });
    loadCsvUtils(window);
    // Motor REAL: la UI delega la zona en PVPC_STATS.getDatasetTimeZone y los tests anteriores
    // solo cubrian la zona de reserva.
    loadPvpcStatsEngine(window);
    loadPvpcStatsCsv(window);
    loadPvpcStatsUi(window);
    // 00:30 del 01/01/2027 en Madrid; en Canarias aun son las 23:30 del 31/12/2026.
    process.env.TZ = 'Europe/Madrid';
    vi.setSystemTime(new Date('2026-12-31T23:30:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env.TZ = originalTz;
    delete window.PVPC_STATS;
  });

  it('usa la zona que declara el motor para cada tipo y zona', () => {
    const { getDatasetCurrentYear } = window.__LF_PvpcStatsUiHelpers;
    expect(getDatasetCurrentYear({ geo: '8742', type: 'pvpc' })).toBe(2026);
    expect(getDatasetCurrentYear({ geo: '8742', type: 'surplus' })).toBe(2026);
    expect(getDatasetCurrentYear({ geo: '8741', type: 'surplus' })).toBe(2027);
    expect(getDatasetCurrentYear({ geo: '8741', type: 'pvpc' })).toBe(2027);

    // Delegacion efectiva: si el motor declara otra zona, manda la del motor.
    const spy = vi.spyOn(window.PVPC_STATS, 'getDatasetTimeZone').mockReturnValue('Pacific/Honolulu');
    expect(getDatasetCurrentYear({ geo: '8741', type: 'pvpc' })).toBe(2026);
    expect(spy).toHaveBeenCalledWith({ geoId: '8741', type: 'pvpc' });
  });

  it('parseParams distingue excedentes y PVPC de Canarias en la frontera de anyo', () => {
    const { parseParams } = window.__LF_PvpcStatsUiHelpers;
    history.replaceState(null, '', '/estadisticas/?type=surplus&geo=8742&year=2027');
    expect(parseParams().year).toBe('2026');
    history.replaceState(null, '', '/estadisticas/?type=surplus&geo=8741&year=2027');
    expect(parseParams().year).toBe('2027');
    history.replaceState(null, '', '/estadisticas/?type=pvpc&geo=8742&year=2027');
    expect(parseParams().year).toBe('2026');
  });

  it('al pasar a un dataset que aun no ha empezado el anyo, baja el anyo y los comparados', () => {
    const { alignStateToDataset } = window.__LF_PvpcStatsUiHelpers;
    const canarias = alignStateToDataset({ type: 'pvpc', geo: '8742', year: '2027', compareYears: [2027, 2026, 2025] });
    expect(canarias.year).toBe('2026');
    expect(canarias.compareYears).toEqual([2026, 2025]);

    const soloFuturo = alignStateToDataset({ type: 'pvpc', geo: '8742', year: '2027', compareYears: [2027] });
    expect(soloFuturo.compareYears).toEqual([2026, 2025, 2024]);

    // Excedentes de Canarias van en hora canaria (ronda 46): 2027 aun no ha empezado.
    const excedentes = alignStateToDataset({ type: 'surplus', geo: '8742', year: '2027', compareYears: [2027, 2026] });
    expect(excedentes.year).toBe('2026');
    expect(excedentes.compareYears).toEqual([2026]);
    // En hora peninsular, 2027 si es valido.
    const excedentesPen = alignStateToDataset({ type: 'surplus', geo: '8741', year: '2027', compareYears: [2027, 2026] });
    expect(excedentesPen.year).toBe('2027');
    expect(excedentesPen.compareYears).toEqual([2027, 2026]);

    // Un anyo pasado no se toca.
    const pasado = alignStateToDataset({ type: 'pvpc', geo: '8742', year: '2024', compareYears: [2024, 2023] });
    expect(pasado.year).toBe('2024');
    expect(pasado.compareYears).toEqual([2024, 2023]);
  });

  it('los cambios de zona y de tipo ajustan el anyo y rehacen el selector antes de recargar', () => {
    const cuerpo = uiCode.match(/function attachControlHandlers\([\s\S]*?\n  \}/);
    expect(cuerpo).not.toBeNull();
    const handler = cuerpo[0].match(/const onDatasetChange = \(\) => \{[\s\S]*?\n    \};/);
    expect(handler).not.toBeNull();
    const pasos = ['alignStateToDataset(state)', 'populateYearSelector(els.year, new Date(), state)', 'els.year.value = state.year', 'onChange()']
      .map((paso) => handler[0].indexOf(paso));
    expect(pasos.every((pos) => pos > -1)).toBe(true);
    expect(pasos).toEqual([...pasos].sort((a, b) => a - b));
    expect(cuerpo[0]).toContain("state.type = els.type.value; onDatasetChange();");
    expect(cuerpo[0]).toContain("state.geo = els.geo.value; onDatasetChange();");
  });

  it('un chip de comparacion obsoleto no reintroduce un anyo que el dataset aun no ha empezado', () => {
    // Reproducido en Chrome: tras pasar a Canarias, pulsar el chip "2027" del render anterior
    // durante la recarga dejaba compareYears=2027 en la URL y una serie 2027 vacia.
    const inicio = uiCode.indexOf('// Comparativa años (mensual)');
    const chips = uiCode.indexOf('buildCompareYearChips(allYears, state.compareYears, toggleYear);', inicio);
    expect(inicio).toBeGreaterThan(-1);
    const tramo = uiCode.slice(inicio, chips);
    const alinear = tramo.indexOf('alignStateToDataset(state);');
    const reescribir = tramo.indexOf("if (state.compareYears.join(',') !== comparedBefore) writeParams(state, { replace: true });");
    expect(alinear).toBeGreaterThan(-1);
    expect(reescribir).toBeGreaterThan(alinear);
    const toggle = tramo.indexOf('const toggleYear = async (y) => {');
    const guarda = tramo.indexOf('if (y > getDatasetCurrentYear(state)) return;');
    const copia = tramo.indexOf('const selected = [...state.compareYears];');
    expect(toggle).toBeGreaterThan(-1);
    expect(guarda).toBeGreaterThan(toggle);
    expect(copia).toBeGreaterThan(guarda);
  });
});
