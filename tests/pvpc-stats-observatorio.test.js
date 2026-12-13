import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const read = (file) => readFileSync(path.resolve(__dirname, '..', file), 'utf8');
const html = read('estadisticas/index.html');
const utilsCode = read('js/lf-csv-utils.js');
const engineCode = read('js/pvpc-stats-engine.js');
const statsCsvCode = read('js/pvpc-stats-csv.js');
const surplusPricesCode = read('js/lf-surplus-prices.js');
const uiCode = read('js/pvpc-stats-ui.js');
let dom;

async function openObservatorio({
  query = '', datasets, cachedYears = [], withCsvUtils = true, useRealCsv = false,
  computeCsvCompensation = vi.fn(), parseCsvOrXlsx = vi.fn()
} = {}) {
  dom = new JSDOM(html, {
    url: `https://luzfija.es/estadisticas/${query}`,
    runScripts: 'outside-only',
    pretendToBeVisual: true
  });
  const { window } = dom;
  await new Promise((resolve) => window.addEventListener('DOMContentLoaded', resolve, { once: true }));
  window.HTMLCanvasElement.prototype.getContext = () => ({ createLinearGradient: () => ({ addColorStop() {} }) });
  window.Date = class extends window.Date {
    constructor(...args) {
      super(...(args.length ? args : ['2026-01-03T11:00:00Z']));
    }
  };
  if (withCsvUtils) window.eval(utilsCode);
  window.eval(engineCode);
  const loadYearData = vi.fn(async (_geo, year) => (
    datasets ? datasets(year) : { days: {}, meta: { year } }
  ));
  if (cachedYears.length) {
    for (const data of cachedYears) window.PVPC_STATS.cache.set(`pvpc-8741-${data.meta.year}`, data);
  } else {
    window.PVPC_STATS.loadYearData = loadYearData;
  }
  window.Chart = class { destroy() {} };
  if (useRealCsv) {
    window.fetch = vi.fn(async () => ({ ok: false, status: 404 }));
    window.eval(surplusPricesCode);
    window.eval(statsCsvCode);
  } else {
    window.__LF_PvpcStatsCsv = { computeCsvCompensation, parseCsvOrXlsx };
  }
  window.eval(uiCode);
  return {
    element: (id) => window.document.getElementById(id),
    change(id, value) {
      const el = window.document.getElementById(id);
      el.value = value;
      el.dispatchEvent(new window.Event('change'));
    },
    upload(file = { name: 'curva.csv' }) {
      const input = window.document.getElementById('csvExcedentesInput');
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      input.dispatchEvent(new window.Event('change'));
    },
    loadYearData
  };
}

afterEach(() => {
  dom?.window.close();
});

function days(year, month, from, to, price) {
  return Object.fromEntries(Array.from({ length: to - from + 1 }, (_, index) => {
    const date = `${year}-${month}-${String(from + index).padStart(2, '0')}`;
    return [date, [[Date.parse(`${date}T12:00:00Z`) / 1000, price]]];
  }));
}

describe('Observatorio: medias de los últimos 7 y 30 días', () => {
  it('pinta ambas medias con datos ya cargados aunque no se ejecute lf-csv-utils.js', async () => {
    const { element } = await openObservatorio({
      query: '?compareYears=2026',
      withCsvUtils: false,
      cachedYears: [
        { days: days(2025, '12', 1, 31, 0.3), meta: { year: 2025 } },
        { days: days(2026, '01', 1, 3, 0.1), meta: { year: 2026 } }
      ]
    });

    await vi.waitFor(() => expect(element('kpiAvg7').textContent).toBe('0,214 €/kWh'));
    expect(element('kpiAvg7Sub').textContent).toBe('Últimos 7 días');
    expect(element('kpiAvg30').textContent).toBe('0,280 €/kWh');
    expect(element('kpiAvg30Sub').textContent).toBe('Últimos 30 días');
  });

  it('cruza el 31 de diciembre y avisa de los huecos sin rellenarlos con días de noviembre', async () => {
    const { element } = await openObservatorio({
      datasets: (year) => year === 2026
        ? { days: days(2026, '01', 1, 3, 0.1), meta: { year } }
        : {
            days: {
              ...days(2025, '11', 1, 30, 0.9),
              ...days(2025, '12', 27, 29, 0.3),
              ...days(2025, '12', 31, 31, 0.3)
            },
            meta: { year, partial: true, failedMonths: ['12'] }
          }
    });

    await vi.waitFor(() => expect(element('kpiAvg7').textContent).toBe('0,200 €/kWh'));
    expect(element('kpiAvg7Sub').textContent).toBe('6 de 7 días · ⚠ parcial');
    expect(element('kpiAvg30').textContent).toBe('0,214 €/kWh');
    expect(element('kpiAvg30Sub').textContent).toBe('7 de 30 días · ⚠ parcial');
  });

  it('avisa de cuántos días se usaron si no carga el año anterior', async () => {
    const { element } = await openObservatorio({
      datasets: (year) => {
        if (year === 2025) throw new Error('Diciembre no disponible');
        return { days: days(2026, '01', 1, 3, 0.1), meta: { year } };
      }
    });

    await vi.waitFor(() => expect(element('kpiAvg7').textContent).toBe('0,100 €/kWh'));
    expect(element('kpiAvg7Sub').textContent).toBe('3 de 7 días · ⚠ parcial');
    expect(element('kpiAvg30Sub').textContent).toBe('3 de 30 días · ⚠ parcial');
  });

  it('con diciembre completo, una falta en noviembre no invalida ninguna ventana', async () => {
    const { element } = await openObservatorio({
      datasets: (year) => year === 2026
        ? { days: days(2026, '01', 1, 3, 0.1), meta: { year } }
        : { days: days(2025, '12', 1, 31, 0.3), meta: { year, partial: true, failedMonths: ['11'] } }
    });

    await vi.waitFor(() => expect(element('kpiAvg7').textContent).toBe('0,214 €/kWh'));
    expect(element('kpiAvg7Sub').textContent).toBe('Últimos 7 días');
    expect(element('kpiAvg30').textContent).toBe('0,280 €/kWh');
    expect(element('kpiAvg30Sub').textContent).toBe('Últimos 30 días');
  });
});

describe('Observatorio: comparación interanual por fechas comunes', () => {
  it('compara 2022 con 2021 desde el inicio del histórico en junio', async () => {
    const { element } = await openObservatorio({
      query: '?year=2022&compareYears=2022,2021',
      datasets: (year) => year === 2022
        ? { days: { ...days(2022, '01', 1, 31, 0.9), ...days(2022, '06', 1, 30, 0.2) }, meta: { year } }
        : { days: days(2021, '06', 1, 30, 0.1), meta: { year } }
    });

    await vi.waitFor(() => expect(element('kpiYoY').textContent).toBe('+100%'));
    expect(element('kpiYoYSub').textContent).toBe('1 jun – 30 jun · 2022 vs 2021');
  });

  it('excluye de las dos medias un mes fallido en mitad de uno de los años', async () => {
    const { element } = await openObservatorio({
      query: '?year=2025&compareYears=2025,2024',
      datasets: (year) => year === 2025
        ? {
            days: { ...days(2025, '01', 1, 31, 0.2), ...days(2025, '02', 1, 28, 0.9), ...days(2025, '03', 1, 31, 0.6) },
            meta: { year }
          }
        : {
            days: { ...days(2024, '01', 1, 31, 0.1), ...days(2024, '03', 1, 31, 0.3) },
            meta: { year, partial: true, failedMonths: ['02'] }
          }
    });

    await vi.waitFor(() => expect(element('kpiYoY').textContent).toBe('+100%'));
    expect(element('kpiYoYSub').textContent).toBe('1 ene – 31 mar · 2025 vs 2024 · ⚠ parcial');
  });

  it('omite el 29 de febrero si el otro año no tiene ese día', async () => {
    const { element } = await openObservatorio({
      query: '?year=2024&compareYears=2024,2023',
      datasets: (year) => year === 2024
        ? { days: { ...days(2024, '02', 28, 28, 0.2), ...days(2024, '02', 29, 29, 0.9) }, meta: { year } }
        : { days: days(2023, '02', 28, 28, 0.1), meta: { year } }
    });

    await vi.waitFor(() => expect(element('kpiYoY').textContent).toBe('+100%'));
    expect(element('kpiYoYSub').textContent).toBe('28 feb · 2024 vs 2023');
  });
});

const csvResult = (totalEur) => ({ totalEur, totalKwh: 20, monthlyRows: [] });

describe('Observatorio: valoración del CSV al seleccionar otra zona', () => {
  it('muestra el periodo del archivo con las fechas válidas, incluidos los días sin vertido', async () => {
    const records = [
      { fecha: new Date(2026, 0, 3), excedente: 0 },
      { fecha: new Date(2025, 11, 30), excedente: 0 },
      { fecha: new Date(2026, 0, 1), excedente: 20 }
    ];
    const parseCsvOrXlsx = vi.fn()
      .mockResolvedValueOnce({ records })
      .mockResolvedValueOnce({ records: [records[2]] });
    const computeCsvCompensation = vi.fn().mockResolvedValue(csvResult(1.38));
    const { element, upload } = await openObservatorio({
      query: '?type=surplus', parseCsvOrXlsx, computeCsvCompensation
    });

    upload();
    await vi.waitFor(() => expect(element('csvFilePeriod').textContent).toBe('30/12/2025 – 03/01/2026'));
    expect(element('csvFilePeriod').closest('.csv-kpi').querySelector('.csv-kpi__label').textContent).toBe('Excedentes');
    expect(element('csvTotalEur').nextElementSibling.textContent).toBe('Estimación del archivo');
    expect(element('csvTotalEur').textContent).toBe('1,38 €');

    upload({ name: 'enero.xlsx' });
    await vi.waitFor(() => expect(element('csvFilePeriod').textContent).toBe('01/01/2026'));
  });

  it('reconoce la energía importada de mayo de 2021 aunque no exista ningún precio', async () => {
    const { element, upload } = await openObservatorio({ query: '?type=surplus', useRealCsv: true });
    const csv = [
      'CUPS;Fecha;Hora;AE_kWh;AS_KWh;AE_AUTOCONS_kWh;REAL/ESTIMADO',
      ...Array.from({ length: 24 }, (_, i) => `PRUEBA;04/05/2021;${i + 1};0;${i >= 17 && i <= 20 ? 5 : 0};;R`)
    ].join('\n');

    upload({ name: 'mayo-2021.csv', size: csv.length, text: async () => csv });
    await vi.waitFor(() => expect(element('csvExcedentesNote').textContent)
      .toBe('20,00\u00A0kWh importados. Sin precios históricos para esas fechas en esta zona.'));
    expect(element('csvExcedentesKpis').hidden).toBe(true);
    expect(element('csvExcedentesTableWrap').hidden).toBe(true);
  });

  it('recalcula sin esperar a los gráficos, reserva los resultados y descarta respuestas obsoletas', async () => {
    const firstCanarias = Promise.withResolvers();
    const peninsula = Promise.withResolvers();
    const latestCanarias = Promise.withResolvers();
    const records = [];
    const computeCsvCompensation = vi.fn()
      .mockResolvedValueOnce(csvResult(1.38))
      .mockReturnValueOnce(firstCanarias.promise)
      .mockReturnValueOnce(peninsula.promise)
      .mockReturnValueOnce(latestCanarias.promise);
    const { change, element, loadYearData, upload } = await openObservatorio({
      query: '?type=surplus',
      parseCsvOrXlsx: vi.fn().mockResolvedValue({ records }),
      computeCsvCompensation
    });
    upload();
    await vi.waitFor(() => expect(element('csvTotalEur').textContent).toBe('1,38 €'));
    await vi.waitFor(() => expect(loadYearData).toHaveBeenCalled());
    loadYearData.mockReturnValue(new Promise(() => {}));

    change('geoSelector', '8742');
    expect(computeCsvCompensation).toHaveBeenCalledTimes(1);
    expect(element('csvRecalculating').textContent).toBe('Recalculando…');
    expect(element('csv-excedentes').classList.contains('is-csv-pending')).toBe(true);
    for (const id of ['csvExcedentesKpis', 'csvExcedentesSummary', 'csvExcedentesTableWrap']) {
      expect(element(id).hidden).toBe(false);
    }
    await vi.waitFor(() => expect(computeCsvCompensation).toHaveBeenLastCalledWith(records, '8742'));
    change('geoSelector', '8741');
    await vi.waitFor(() => expect(computeCsvCompensation).toHaveBeenCalledTimes(3));
    change('geoSelector', '8742');
    await vi.waitFor(() => expect(computeCsvCompensation).toHaveBeenCalledTimes(4));

    // Un cambio de año ni reinicia el cálculo ni descarta el que está en curso.
    loadYearData.mockImplementation(async (_geo, year) => ({ days: {}, meta: { year } }));
    change('yearSelector', '2025');
    await vi.waitFor(() => {
      expect(loadYearData).toHaveBeenCalledWith(8742, 2025, 'surplus');
      expect(element('kpiLastSub').textContent).toBe('—');
    });
    latestCanarias.resolve(csvResult(2.06));
    await vi.waitFor(() => expect(element('csvTotalEur').textContent).toBe('2,06 €'));
    expect(element('csvRecalculating').textContent).toBe('');
    expect(element('csv-excedentes').classList.contains('is-csv-pending')).toBe(false);
    firstCanarias.resolve(csvResult(3));
    peninsula.resolve(csvResult(1.39));
    await Promise.all([firstCanarias.promise, peninsula.promise]);
    expect(element('csvTotalEur').textContent).toBe('2,06 €');
    expect(computeCsvCompensation).toHaveBeenCalledTimes(4);
  });

  it('una importación fallida impide que se publique la valoración pendiente del archivo anterior', async () => {
    const old = Promise.withResolvers();
    const replacement = Promise.withResolvers();
    const computeCsvCompensation = vi.fn().mockResolvedValueOnce(csvResult(1.38)).mockReturnValueOnce(old.promise);
    const parseCsvOrXlsx = vi.fn().mockResolvedValueOnce({ records: [] }).mockReturnValueOnce(replacement.promise);
    const { change, element, upload } = await openObservatorio({
      query: '?type=surplus',
      parseCsvOrXlsx,
      computeCsvCompensation
    });
    upload();
    await vi.waitFor(() => expect(element('csvTotalEur').textContent).toBe('1,38 €'));
    change('geoSelector', '8742');
    await vi.waitFor(() => expect(computeCsvCompensation).toHaveBeenCalledTimes(2));
    upload();
    old.resolve(csvResult(2.06));
    await old.promise;
    expect(element('csvTotalEur').textContent).toBe('1,38 €');
    expect(element('csvRecalculating').textContent).toBe('Procesando archivo…');

    replacement.reject(new Error('Archivo inválido'));
    await vi.waitFor(() => expect(element('csvExcedentesNote').textContent).toContain('Archivo inválido'));
    expect(element('csvExcedentesKpis').hidden).toBe(true);

    change('geoSelector', '8741');
    expect(computeCsvCompensation).toHaveBeenCalledTimes(2);
  });

  it('pide reimportar si la curva toca un cambio horario y recupera el cálculo al volver a su reloj', async () => {
    const computeCsvCompensation = vi.fn().mockResolvedValue(csvResult(1.38));
    const parseCsvOrXlsx = vi.fn();
    const { change, element, upload } = await openObservatorio({
      query: '?type=surplus',
      parseCsvOrXlsx,
      computeCsvCompensation
    });
    const { Date: BrowserDate } = element('geoSelector').ownerDocument.defaultView;
    parseCsvOrXlsx.mockResolvedValue({
      records: [{ fecha: new BrowserDate(2025, 9, 26, 12), hora: 25, excedente: 1 }]
    });
    upload();
    await vi.waitFor(() => expect(element('csvTotalEur').textContent).toBe('1,38 €'));

    change('geoSelector', '8742');
    expect(element('csvExcedentesNote').textContent).toContain('Reimporta el archivo');
    expect(element('csvExcedentesKpis').hidden).toBe(true);
    expect(computeCsvCompensation).toHaveBeenCalledTimes(1);

    change('geoSelector', '8741');
    await vi.waitFor(() => expect(element('csvExcedentesKpis').hidden).toBe(false));
    expect(computeCsvCompensation).toHaveBeenCalledTimes(2);
  });
});
