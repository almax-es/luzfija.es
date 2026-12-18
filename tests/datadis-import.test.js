import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { JSDOM } from 'jsdom';

/**
 * Importacion directa desde Datadis (js/lf-datadis.js).
 *
 * Los fixtures reproducen lo MEDIDO contra la API real (29-30/10/2026): errores de login como
 * HTTP 500 con { message }, dia de 23 h que SALTA la etiqueta 03 y dia de 25 h que la REPITE.
 * Ninguna prueba toca la red.
 */

// Varios escenarios dependen del mes en curso (meses de invierno o de sol sin excedentes, ultimo
// mes publicado): sin fijar la fecha fallaban en enero, mayo y agosto de 2027. Se fija al cargar el
// fichero (hay `new Date()` evaluados al declarar los describe) y de nuevo antes de cada test, porque
// algunos escenarios restauran los timers reales al terminar. Los que necesitan otra fecha la fijan ellos.
const FECHA_FIJA = new Date(2026, 11, 3, 12);
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(FECHA_FIJA);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(FECHA_FIJA);
});

// ---- Entorno minimo (mismo patron que csv-import.test.js) ----
class MockFileReader {
  readAsText(file) {
    setTimeout(() => { this.onload({ target: { result: file._content || '' } }); }, 0);
  }
  readAsArrayBuffer() { setTimeout(() => { this.onload({ target: { result: new ArrayBuffer(8) } }); }, 0); }
}

global.window = {
  LF: {
    toast: vi.fn(),
    round2: (n) => Math.round(n * 100) / 100,
    csvUtils: {}
  }
};
global.lfDbg = vi.fn();
global.FileReader = MockFileReader;

new Function('window', fs.readFileSync(path.resolve(__dirname, '../js/lf-csv-utils.js'), 'utf8'))(global.window);
new Function('window', 'lfDbg', 'FileReader',
  fs.readFileSync(path.resolve(__dirname, '../js/lf-csv-import.js'), 'utf8'))(global.window, global.lfDbg, MockFileReader);

const realProcesar = global.window.LF.procesarCSVConsumos;

const storage = new Map();
const almacen = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k)
};
vi.stubGlobal('localStorage', almacen);
const fallosGuardados = () => (storage.has('lf_datadis_fallos') ? JSON.parse(storage.get('lf_datadis_fallos')).n : 0);

const sourceDatadis = fs.readFileSync(path.resolve(__dirname, '../js/lf-datadis.js'), 'utf8');
function cargarModulo() {
  new Function('window', 'document', sourceDatadis)(global.window, { getElementById: () => null });
  return global.window.LF.datadis;
}
let D = cargarModulo();

// ---- Fixtures ----
const pad = (n) => String(n).padStart(2, '0');
/** Meses entre dos 'YYYY/MM', ambos incluidos. */
const mesesEntreTop = (a, b) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7)) + 1;
/** '2026/01' -> '2025/12' */
const mesAnterior = (mes) => { const d = new Date(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)) - 2, 1); return `${d.getFullYear()}/${pad(d.getMonth() + 1)}`; };
const ymd = (d) => `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;

/** Ultimo domingo de marzo/octubre de ese ano (cambios de hora, Orden PCM/186/2022 y siguientes). */
function ultimoDomingo(y, mes) {
  const d = new Date(y, mes, 0);
  return d.getDate() - d.getDay();
}
/** 'primavera' (23 h) | 'otono' (25 h) | 'normal', con la fecha REAL del cambio de cada ano. */
function tipoDia(f) {
  const [y, m, d] = f.split('/').map(Number);
  if (m === 3 && d === ultimoDomingo(y, 3)) return 'primavera';
  if (m === 10 && d === ultimoDomingo(y, 10)) return 'otono';
  return 'normal';
}

/** timeCurve de un dia con las etiquetas reales de Datadis. */
function diaDatadis(fecha, { kwh = 0.5, tipo = 'normal', surplus = null } = {}) {
  let etiquetas = Array.from({ length: 24 }, (_, i) => i + 1);
  if (tipo === 'primavera') etiquetas = etiquetas.filter((h) => h !== 3);
  if (tipo === 'otono') etiquetas = [1, 2, 3, 3, ...Array.from({ length: 21 }, (_, i) => i + 4)];
  return etiquetas.map((h) => ({
    cups: 'ES0000000000000000AB',
    date: fecha,
    time: `${pad(h)}:00`,
    consumptionKWh: kwh,
    obtainMethod: 'Real',
    surplusEnergyKWh: surplus,
    generationEnergyKWh: null,
    selfConsumptionEnergyKWh: null
  }));
}

function añoCompleto(rango, opciones = {}) {
  const [y0, m0, d0] = rango.iniYmd.split('/').map(Number);
  const [y1, m1, d1] = rango.finYmd.split('/').map(Number);
  const filas = [];
  for (let d = new Date(y0, m0 - 1, d0); d <= new Date(y1, m1 - 1, d1); d.setDate(d.getDate() + 1)) {
    const f = ymd(d);
    const tipo = tipoDia(f);
    filas.push(...diaDatadis(f, { tipo, ...opciones }));
  }
  return filas;
}

// ---- Tests de las utilidades puras ----
describe('rangoUltimosDias', () => {
  it('termina AYER y abarca exactamente 365 dias', () => {
    const r = D.rangoUltimosDias(new Date(2026, 9, 30));
    expect(r.finYmd).toBe('2026/10/29');
    expect(r.iniYmd).toBe('2025/10/30');
    expect(r.iniMes).toBe('2025/10');
    expect(r.finMes).toBe('2026/10');
    const [a, b] = [r.iniYmd, r.finYmd].map((s) => { const [y, m, d] = s.split('/').map(Number); return new Date(y, m - 1, d); });
    expect(Math.round((b - a) / 86400000) + 1).toBe(365);
  });

  it('cruza correctamente el cambio de mes y de año', () => {
    const r = D.rangoUltimosDias(new Date(2027, 0, 1));
    expect(r.finYmd).toBe('2026/12/31');
    expect(r.finMes).toBe('2026/12');
  });
});

describe('construirCsv', () => {
  it('dia normal: horas 1..24, decimal con coma, sin CUPS reales', () => {
    const { csv, filasUsadas } = D.construirCsv(diaDatadis('2026/05/10', { kwh: 0.622 }));
    const lineas = csv.trim().split('\r\n');
    expect(lineas[0]).toBe('CUPS;Fecha;Hora;Consumo_kWh;Metodo_obtencion');
    expect(lineas[1]).toBe('CUPS;10/05/2026;1;0,622;Real');
    expect(lineas[24]).toBe('CUPS;10/05/2026;24;0,622;Real');
    expect(filasUsadas).toBe(24);
    expect(csv).not.toContain('ES0000000000000000AB');
  });

  it('dia de 23 h: conserva el salto de la etiqueta 03 (no desplaza el resto)', () => {
    const { csv, filasUsadas } = D.construirCsv(diaDatadis('2026/03/29', { tipo: 'primavera' }));
    const horas = csv.trim().split('\r\n').slice(1).map((l) => Number(l.split(';')[2]));
    expect(filasUsadas).toBe(23);
    expect(horas.slice(0, 4)).toEqual([1, 2, 4, 5]);
    expect(horas.at(-1)).toBe(24);
    expect(horas).not.toContain(3);
  });

  it('dia de 25 h: numera 1..25 cronologicamente (la etiqueta 03 llega repetida)', () => {
    const { csv, filasUsadas } = D.construirCsv(diaDatadis('2026/10/25', { tipo: 'otono' }));
    const horas = csv.trim().split('\r\n').slice(1).map((l) => Number(l.split(';')[2]));
    expect(filasUsadas).toBe(25);
    expect(horas).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
  });

  it('omite las lecturas sin consumo en vez de inventar un 0', () => {
    const filas = diaDatadis('2026/05/10');
    filas[4].consumptionKWh = null;
    filas[5].consumptionKWh = undefined;
    const { filasUsadas } = D.construirCsv(filas);
    expect(filasUsadas).toBe(22);
  });

  it('solo anade la columna de excedentes si hay excedentes reales', () => {
    expect(D.construirCsv(diaDatadis('2026/05/10')).csv.split('\r\n')[0]).not.toContain('Energia_vertida_kWh');
    expect(D.construirCsv(diaDatadis('2026/05/10')).hayExcedentes).toBe(false);

    const conSol = diaDatadis('2026/05/10');
    conSol[12].surplusEnergyKWh = 0.8;
    const r = D.construirCsv(conSol);
    expect(r.hayExcedentes).toBe(true);
    const lineas = r.csv.trim().split('\r\n');
    expect(lineas[0]).toBe('CUPS;Fecha;Hora;Consumo_kWh;Metodo_obtencion;Energia_vertida_kWh');
    expect(lineas[13].split(';')[5]).toBe('0,8');
    expect(lineas[1].split(';')[5]).toBe('0');
  });

  it('filtra al rango pedido y descarta filas malformadas', () => {
    const rango = { iniYmd: '2026/05/10', finYmd: '2026/05/10' };
    const filas = [...diaDatadis('2026/05/09'), ...diaDatadis('2026/05/10'), ...diaDatadis('2026/05/11'), { date: 'x' }, null];
    const r = D.construirCsv(filas, rango);
    expect(r.filasUsadas).toBe(24);
    expect(r.diasConDatos).toBe(1);
  });

  it('conserva el método declarado y deja en blanco el desconocido (nada libre llega al CSV)', () => {
    const filas = diaDatadis('2026/05/10');
    filas[0].obtainMethod = 'Real;DROP';
    filas[1].obtainMethod = ' Estimada ';
    filas[2].obtainMethod = null;
    const csv = D.construirCsv(filas).csv;
    expect(csv).not.toContain('DROP');
    expect(csv.split('\r\n').slice(1, 5).map((fila) => fila.split(';').at(-1))).toEqual(['', 'Estimada', '', 'Real']);
  });
});

describe('rarezas de distribuidoras', () => {
  it('fila 00:00 de mas en un dia que ya trae sus 24 horas: se descarta SIN renumerar el dia', () => {
    const filas = [{ ...diaDatadis('2026/05/10')[0], time: '00:00', consumptionKWh: '' }, ...diaDatadis('2026/05/10', { kwh: 0.7 })];
    const { csv, filasUsadas } = D.construirCsv(filas);
    const horas = csv.trim().split('\r\n').slice(1).map((l) => Number(l.split(';')[2]));
    expect(filasUsadas).toBe(24);
    expect(horas).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
  });

  it('fila 00:00 de mas el dia del cambio de hora de octubre: sigue siendo un dia de 25 h', () => {
    const filas = [{ ...diaDatadis('2026/10/25')[0], time: '00:00' }, ...diaDatadis('2026/10/25', { tipo: 'otono' })];
    const horas = D.construirCsv(filas).csv.trim().split('\r\n').slice(1).map((l) => Number(l.split(';')[2]));
    expect(horas).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
  });

  it('consumo vacio ("") es "sin dato", no 0 kWh; un numero en texto con coma si vale', () => {
    const filas = diaDatadis('2026/05/10');
    filas[0].consumptionKWh = '';
    filas[1].consumptionKWh = '0,125';
    const { csv, filasUsadas } = D.construirCsv(filas);
    expect(filasUsadas).toBe(23);
    expect(csv).toContain('CUPS;10/05/2026;2;0,125;Real');
    const rango = { iniYmd: '2026/05/10', finYmd: '2026/05/10', iniMes: '2026/05', finMes: '2026/05' };
    expect(D.evaluarCobertura(filas, rango).meses[0].horas).toBe(23);
  });

  it('Datadis rechaza consultas que empiezan hace mas de 2 anos POR MES', () => {
    const hoy = new Date(2026, 9, 30);
    expect(D.inicioMasAntiguo(hoy)).toEqual(new Date(2024, 10, 1));
    expect(D.inicioMasAntiguo(new Date(2026, 9, 1))).toEqual(new Date(2024, 9, 1));
    expect(D.rangoPersonalizado('2024-10-31', '2025-10-30', hoy).error).toBe('antiguo');
    expect(D.rangoPersonalizado('2024-11-01', '2025-10-31', hoy).rango).toBeTruthy();
  });

  it('con varios contratos usa el vigente (sin fecha de fin o el mas reciente)', () => {
    const resp = { contract: [
      { startDate: '2026/07/16', endDate: '', contractedPowerkW: [4.6, 4.6], selfConsumptionTypeDesc: 'Con excedentes y compensación Individual - Consumo' },
      { startDate: '2020/01/01', endDate: '2026/07/15', contractedPowerkW: [3.3, 3.3], selfConsumptionTypeCode: '00' }
    ] };
    expect(D.leerPotencias(resp)).toEqual({ p1: 4.6, p2: 4.6 });
    expect(D.leerAutoconsumo(resp)).toBe('con');
    const cerrados = { contract: [
      { startDate: '2021/01/01', endDate: '2022/01/01', contractedPowerkW: [3.3] },
      { startDate: '2023/05/01', endDate: '2024/01/01', contractedPowerkW: [5.75] }
    ] };
    expect(D.leerPotencias(cerrados)).toEqual({ p1: 5.75, p2: 5.75 });
  });
});

describe('integracion con el parser canonico', () => {
  it('365 dias con los dos cambios de hora: el importador los acepta y cuenta 8760 lecturas', async () => {
    const rango = D.rangoUltimosDias(new Date(2026, 9, 30));
    const { csv, filasUsadas } = D.construirCsv(añoCompleto(rango), rango);
    expect(filasUsadas).toBe(365 * 24); // 363*24 + 23 + 25
    const r = await realProcesar({ name: 'datadis.csv', _content: csv });
    expect(r.ok).toBe(true);
    expect(r.dias).toBe(365);
    expect(r.datosReales).toBe(8760);
    expect(r.datosEstimados).toBe(0);
    expect(Number(String(r.totalKwh).replace(/\./g, '').replace(',', '.'))).toBeCloseTo(4380, 1);
  });

  it('el dia de primavera no pierde ni desplaza ninguna hora en la curva horaria', async () => {
    const rango = { iniYmd: '2026/03/28', finYmd: '2026/03/30', iniMes: '2026/03', finMes: '2026/03' };
    const filas = [...diaDatadis('2026/03/28'), ...diaDatadis('2026/03/29', { tipo: 'primavera' }), ...diaDatadis('2026/03/30')];
    const r = await realProcesar({ name: 'datadis.csv', _content: D.construirCsv(filas, rango).csv });
    expect(r.ok).toBe(true);
    const dia29 = (r.consumosHorarios || []).filter((c) => `${c.fecha.getFullYear()}-${pad(c.fecha.getMonth() + 1)}-${pad(c.fecha.getDate())}` === '2026-03-29');
    expect(dia29.length).toBe(23);
    expect(dia29.map((c) => c.hora)).not.toContain(3);
  });
});

describe('documento (NIF/NIE/CIF)', () => {
  it('normaliza mayusculas, espacios, puntos y guiones', () => {
    expect(D.normalizarDocumento(' 12.345.678-z ')).toBe('12345678Z');
    expect(D.normalizarDocumento('x-1234567-l')).toBe('X1234567L');
  });
  // 14/11/2026: invisibles que no son `\s` (pegar o autorrellenar en el movil) llegaban a Datadis
  // y, al no casar con el patron de DNI, se saltaban la comprobacion de la letra.
  it('quita los invisibles de ancho cero y la letra se sigue comprobando', () => {
    for (const c of ['\u200B', '\u200C', '\u200D', '\u200E', '\u2060', '\uFEFF', '\u00A0']) {
      expect(D.normalizarDocumento(`12345678${c}Z`)).toBe('12345678Z');
    }
    expect(D.errorDocumento(D.normalizarDocumento('12345678\u200BA'))).toBe('letra');
  });
  it('acepta DNI y NIE con letra correcta y deja pasar CIF y formatos raros', () => {
    expect(D.errorDocumento('12345678Z')).toBe('');
    expect(D.errorDocumento('X1234567L')).toBe('');
    expect(D.errorDocumento('Y0000000Z')).toBe('');
    expect(D.errorDocumento('B12345678')).toBe('');
    expect(D.errorDocumento('K1234567S')).toBe('');
  });
  it('detecta letra de control erronea, DNI sin letra y vacio', () => {
    expect(D.errorDocumento('12345678A')).toBe('letra');
    expect(D.errorDocumento('X1234567A')).toBe('letra');
    expect(D.errorDocumento('12345678')).toBe('sinletra');
    expect(D.errorDocumento('')).toBe('vacio');
  });
});

describe('leerPotencias', () => {
  it('lee P1 y P2 del contrato', () => {
    expect(D.leerPotencias({ contract: [{ contractedPowerkW: [3.45, 4.6] }] })).toEqual({ p1: 3.45, p2: 4.6 });
  });
  it('si solo hay P1 usa la misma para P2', () => {
    expect(D.leerPotencias({ contract: [{ contractedPowerkW: [5.75] }] })).toEqual({ p1: 5.75, p2: 5.75 });
  });
  it('rechaza valores no creibles o respuestas sin contrato', () => {
    expect(D.leerPotencias({ contract: [{ contractedPowerkW: [0, 3] }] })).toBeNull();
    expect(D.leerPotencias({ contract: [{ contractedPowerkW: [500, 3] }] })).toBeNull();
    expect(D.leerPotencias({ contract: [] })).toBeNull();
    expect(D.leerPotencias(null)).toBeNull();
    expect(D.leerPotencias({ contract: [{ contractedPowerkW: ['3,45'] }] })).toBeNull();
  });
});

describe('suministros', () => {
  it('acepta array directo (v1) o { supplies } (v2) y descarta entradas incompletas', () => {
    const a = { cups: 'ES1', distributorCode: '2', pointType: 5 };
    expect(D.normalizarSuministros([a, { cups: '' }, null, { cups: 'ES2' }])).toEqual([a]);
    expect(D.normalizarSuministros({ supplies: [a] })).toEqual([a]);
    expect(D.normalizarSuministros({})).toEqual([]);
  });
  it('enmascara el CUPS en pantalla', () => {
    expect(D.cupsEnmascarado('ES0031300050554001AB')).toBe('ES0031…01AB');
  });
});

// ---- Flujo completo con fetch simulado ----
// ---- Periodo (home) y 12 meses (solar) ----
describe('rangos', () => {
  it('solar: los 12 ultimos meses naturales completos', () => {
    expect(D.rangoMesesCompletos(new Date(2026, 9, 30))).toEqual({ iniYmd: '2025/10/01', finYmd: '2026/09/30', iniMes: '2025/10', finMes: '2026/09' });
    expect(D.rangoMesesCompletos(new Date(2026, 0, 1))).toEqual({ iniYmd: '2025/01/01', finYmd: '2025/12/31', iniMes: '2025/01', finMes: '2025/12' });
  });

  it('home, otro periodo: acepta un rango valido y pide los meses que lo cubren', () => {
    const r = D.rangoPersonalizado('2026-09-15', '2026-10-14', new Date(2026, 9, 30));
    expect(r.rango).toEqual({ iniYmd: '2026/09/15', finYmd: '2026/10/14', iniMes: '2026/09', finMes: '2026/10' });
    expect(D.rangoPersonalizado('2025-10-30', '2026-10-29', new Date(2026, 9, 30)).rango).toBeTruthy(); // 365 dias justos
  });

  it('home, otro periodo: rechaza sin llamar a Datadis lo que no puede funcionar', () => {
    const hoy = new Date(2026, 9, 30);
    expect(D.rangoPersonalizado('', '2026-10-01', hoy).error).toBe('formato');
    expect(D.rangoPersonalizado('2026-02-30', '2026-03-01', hoy).error).toBe('formato');
    expect(D.rangoPersonalizado('2026-10-10', '2026-10-01', hoy).error).toBe('orden');
    expect(D.rangoPersonalizado('2026-10-01', '2026-10-30', hoy).error).toBe('futuro');
    expect(D.rangoPersonalizado('2025-10-29', '2026-10-29', hoy).error).toBe('largo');
    expect(D.rangoPersonalizado('2024-10-29', '2024-11-29', hoy).error).toBe('antiguo');
    expect(D.textoError({ code: 'periodo', detalle: 'largo' })).toContain('365 días');
    expect(D.textoError({ code: 'periodo', detalle: 'largo' })).toContain('No hemos llamado a Datadis');
  });

  it('nombres de mes en castellano', () => {
    expect(D.etiquetaMes('2025/10')).toBe('octubre de 2025');
  });
});

// ---- Excedentes: dato, cero y ausencia NO son lo mismo ----
function mesesSolar(rango, surplusPorMes) {
  const filas = [];
  const [y0, m0] = rango.iniMes.split('/').map(Number);
  for (let i = 0; i < 12; i++) {
    const inicio = new Date(y0, m0 - 1 + i, 1);
    const mes = `${inicio.getFullYear()}/${pad(inicio.getMonth() + 1)}`;
    const surplus = typeof surplusPorMes === 'function' ? surplusPorMes(mes, i) : surplusPorMes;
    for (let d = new Date(inicio); d.getMonth() === inicio.getMonth(); d.setDate(d.getDate() + 1)) {
      const f = ymd(d);
      const tipo = tipoDia(f);
      filas.push(...diaDatadis(f, { tipo, surplus }));
    }
  }
  return filas;
}

/** 13 meses desde iniMes con generacion y autoconsumo informados; el ultimo, sin publicar (gen null, exc 0). */
function mesesConGeneracion(iniMes, n, ultimoSinPublicar) {
  const filas = [];
  const [y0, m0] = iniMes.split('/').map(Number);
  for (let i = 0; i < n; i++) {
    const inicio = new Date(y0, m0 - 1 + i, 1);
    const sinPublicar = ultimoSinPublicar && i === n - 1;
    for (let d = new Date(inicio); d.getMonth() === inicio.getMonth(); d.setDate(d.getDate() + 1)) {
      const f = ymd(d);
      for (const x of diaDatadis(f, { tipo: tipoDia(f) })) {
        const h = Number(x.time.slice(0, 2));
        const sol = h >= 11 && h <= 16;
        filas.push(sinPublicar
          ? { ...x, surplusEnergyKWh: 0, generationEnergyKWh: null, selfConsumptionEnergyKWh: null }
          : { ...x, surplusEnergyKWh: sol ? 0.6 : 0, generationEnergyKWh: sol ? 0.9 : 0, selfConsumptionEnergyKWh: sol ? 0.3 : 0 });
      }
    }
  }
  return filas;
}

describe('excedentes aun no publicados (forma real: generacion y autoconsumo en null, excedente en 0)', () => {
  it('se marcan como sin dato solo si el suministro informa de generacion en otras horas', () => {
    const filas = mesesConGeneracion('2026/08', 3, true);
    const m = D.marcarExcedentesSinPublicar(filas);
    const oct = m.filter((f) => f.date.startsWith('2026/10'));
    expect(oct.every((f) => f.surplusEnergyKWh === null)).toBe(true);
    expect(m.filter((f) => f.date.startsWith('2026/09')).some((f) => f.surplusEnergyKWh === 0)).toBe(true); // ceros reales intactos
    // sin generacion informada en ninguna hora: no se toca nada
    const sinGen = diaDatadis('2026/05/10', { surplus: 0 });
    expect(D.marcarExcedentesSinPublicar(sinGen)).toEqual(sinGen);
    // un excedente positivo con generacion vacia no se toca
    const raro = [{ ...filas[300], surplusEnergyKWh: 0.4, generationEnergyKWh: null, selfConsumptionEnergyKWh: null }, filas[301]];
    expect(D.marcarExcedentesSinPublicar(raro)[0].surplusEnergyKWh).toBe(0.4);
  });
});

describe('evaluarExcedentes', () => {
  const rango = D.rangoMesesCompletos(new Date(2026, 9, 30));

  it('12 meses con dato: completo', () => {
    const ev = D.evaluarExcedentes(mesesSolar(rango, 0.4), rango);
    expect(ev.estado).toBe('completo');
    expect(ev.hayPositivos).toBe(true);
    expect(ev.meses.length).toBe(12);
    expect(ev.mesesSinDato).toEqual([]);
  });

  it('null en todo el año: ausente (no es un cero)', () => {
    const ev = D.evaluarExcedentes(mesesSolar(rango, null), rango);
    expect(ev.estado).toBe('ausente');
    expect(ev.hayPositivos).toBe(false);
  });

  it('ceros reales en todo el año: completo y sin positivos', () => {
    const ev = D.evaluarExcedentes(mesesSolar(rango, 0), rango);
    expect(ev.estado).toBe('completo');
    expect(ev.hayPositivos).toBe(false);
  });

  it('meses sin dato entre meses con dato: parcial, y dice cuales', () => {
    const ev = D.evaluarExcedentes(mesesSolar(rango, (mes) => (mes === '2026/07' || mes === '2026/08' ? null : 0.3)), rango);
    expect(ev.estado).toBe('parcial');
    expect(ev.mesesSinDato).toEqual(['2026/07', '2026/08']);
  });

  it('distribuidoras que no envian el cero: noches en null y dias con valor siguen siendo meses con dato', () => {
    const filas = mesesSolar(rango, 0.3).map((f) => (Number(f.time.slice(0, 2)) >= 11 && Number(f.time.slice(0, 2)) <= 16 ? f : { ...f, surplusEnergyKWh: null }));
    const ev = D.evaluarExcedentes(filas, rango);
    expect(ev.estado).toBe('completo');
    expect(ev.mesesSinDato).toEqual([]);
    expect(ev.horasSinDato).toBeGreaterThan(5000);
  });

  it('unas pocas horas sueltas sin dato no rompen el mes, pero se cuentan', () => {
    const filas = mesesSolar(rango, 0.3);
    filas[100].surplusEnergyKWh = null;
    filas[101].surplusEnergyKWh = null;
    const ev = D.evaluarExcedentes(filas, rango);
    expect(ev.estado).toBe('completo');
    expect(ev.horasSinDato).toBe(2);
  });

  it('un mes a cero mientras el resto vierte se señala', () => {
    const ev = D.evaluarExcedentes(mesesSolar(rango, (mes) => (mes === '2026/01' ? 0 : 0.3)), rango);
    expect(ev.estado).toBe('completo');
    expect(ev.mesesACero).toEqual(['2026/01']);
  });
});

describe('leerAutoconsumo', () => {
  const c = (campos) => ({ contract: [{ contractedPowerkW: [3.45], ...campos }] });
  it('por la descripcion', () => {
    expect(D.leerAutoconsumo(c({ selfConsumptionTypeDesc: 'Con excedentes y compensación Individual - Consumo' }))).toBe('con');
    expect(D.leerAutoconsumo(c({ selfConsumptionTypeDesc: 'Sin Excedentes Individual – Consumo' }))).toBe('sin');
    expect(D.leerAutoconsumo(c({ selfConsumptionTypeCode: '00', selfConsumptionTypeDesc: 'Sin Autoconsumo' }))).toBe('no');
  });
  it('sin descripcion: indicios de autoconsumo de tipo desconocido', () => {
    expect(D.leerAutoconsumo(c({ selfConsumptionTypeCode: '99' }))).toBe('si');
    expect(D.leerAutoconsumo(c({ installedCapacityKW: 4.1 }))).toBe('si');
    expect(D.leerAutoconsumo(c({ cau: 'ES0031300000000000AA1A000' }))).toBe('si');
  });
  it('por el codigo de la tabla 113 (codificacion antigua y nueva) cuando no hay descripcion', () => {
    for (const code of ['11', '31', '32', '33']) expect(D.leerAutoconsumo(c({ selfConsumptionTypeCode: code }))).toBe('sin');
    for (const code of ['12', '41', '43', '51', '58', '64', '74']) expect(D.leerAutoconsumo(c({ selfConsumptionTypeCode: code }))).toBe('con');
    for (const code of ['0C', '01', '2A', '2G']) expect(D.leerAutoconsumo(c({ selfConsumptionTypeCode: code }))).toBe('si');
  });

  it('"no hay autoconsumo" exige prueba positiva (codigo 0); si el contrato no dice nada, no se sabe', () => {
    expect(D.leerAutoconsumo(c({ selfConsumptionTypeCode: '00' }))).toBe('no');
    expect(D.leerAutoconsumo(c({ selfConsumptionTypeCode: null }))).toBeNull();
    expect(D.leerAutoconsumo(c({}))).toBeNull();
    expect(D.leerAutoconsumo(null)).toBeNull();
  });
});

describe('decidirSolar: nunca un ranking como si no hubiera excedentes cuando puede haberlos', () => {
  const ev = (estado, hayPositivos, extra = {}) => ({ estado, hayPositivos, meses: [], mesesSinDato: [], mesesACero: [], horasSinDato: 0, ...extra });
  it.each([
    // [autoconsumo, estado, positivos, accion, excedentes]
    ['con', 'completo', true, 'importar', 'con'],
    [null, 'completo', true, 'importar', 'con'],
    ['con', 'ausente', false, 'bloquear', undefined],
    ['con', 'parcial', false, 'bloquear', undefined],
    ['sin', 'ausente', false, 'importar', 'sin'],
    ['no', 'ausente', false, 'importar', 'sin'],
    ['no', 'parcial', false, 'importar', 'sin'],
    ['si', 'ausente', false, 'confirmar', 'sin'],
    [null, 'ausente', false, 'confirmar', 'sin'],
    ['con', 'completo', false, 'confirmar', 'con']
  ])('contrato %s, excedentes %s (positivos %s) -> %s', (auto, estado, pos, accion, excedentes) => {
    const d = D.decidirSolar(auto, ev(estado, pos));
    expect(d.accion).toBe(accion);
    if (excedentes) expect(d.excedentes).toBe(excedentes);
  });

  it('un mes de sol entero sin dato mientras otros vierten: BLOQUEA', () => {
    expect(D.decidirSolar('con', ev('parcial', true, { mesesSinDato: ['2026/07'] }))).toMatchObject({ accion: 'bloquear', motivo: 'parcial' });
    expect(D.decidirSolar(null, ev('parcial', true, { mesesSinDato: ['2025/12', '2026/04'] }))).toMatchObject({ accion: 'bloquear' });
  });

  it('solo meses de invierno sin dato: pregunta (puede ser un cero que la distribuidora no envia)', () => {
    expect(D.decidirSolar('con', ev('parcial', true, { mesesSinDato: ['2025/12', '2026/01'] }))).toMatchObject({ accion: 'confirmar', excedentes: 'con', motivo: 'meses-sin-dato' });
  });

  it('un mes entero a 0 mientras otros vierten: pregunta (puede ser un hueco publicado como 0)', () => {
    expect(D.decidirSolar('con', ev('completo', true, { mesesACero: ['2026/07'] }))).toMatchObject({ accion: 'confirmar', excedentes: 'con', motivo: 'meses-cero' });
  });
});

describe('cobertura del consumo contra lo que deberia llegar', () => {
  const rango = { iniYmd: '2025/10/01', finYmd: '2026/09/30', iniMes: '2025/10', finMes: '2026/09' };

  it('horas esperadas con cambios de hora y rangos parciales', () => {
    expect(D.horasEsperadasMes('2026/03', rango)).toBe(31 * 24 - 1);
    expect(D.horasEsperadasMes('2025/10', rango)).toBe(31 * 24 + 1);
    expect(D.horasEsperadasMes('2026/02', rango)).toBe(28 * 24);
    expect(D.horasEsperadasMes('2026/09', { ...rango, finYmd: '2026/09/10' })).toBe(10 * 24);
  });

  it('año completo: 12 meses usados, sin fallos ni huecos', () => {
    const c = D.evaluarCobertura(mesesSolar(rango, 0.3), rango);
    expect(c.usados.length).toBe(12);
    expect(c.fallos).toEqual([]);
    expect(c.huecos).toEqual([]);
  });

  it('falta el ultimo mes entero: es un fallo (no basta con que los otros 11 esten completos)', () => {
    const c = D.evaluarCobertura(mesesSolar(rango, 0.3).filter((f) => !f.date.startsWith('2026/09')), rango);
    expect(c.fallos.map((m) => m.mes)).toEqual(['2026/09']);
  });

  it('faltan dias enteros en medio: cuentan contra las horas que deberian existir', () => {
    const c = D.evaluarCobertura(mesesSolar(rango, 0.3).filter((f) => !/^2026\/05\/(0[1-3])$/.test(f.date)), rango);
    expect(c.fallos.map((m) => m.mes)).toEqual(['2026/05']);
    expect(c.fallos[0].cobertura).toBeCloseTo(28 / 31, 3);
  });

  it('meses vacios al principio (suministro reciente) y un primer mes a medias: se omiten', () => {
    const filas = mesesSolar(rango, 0.3).filter((f) => f.date >= '2025/12/15');
    const c = D.evaluarCobertura(filas, rango);
    expect(c.omitidos).toEqual(['2025/10', '2025/11', '2025/12']);
    expect(c.usados[0]).toBe('2026/01');
    expect(c.fallos).toEqual([]);
  });

  it('una hora suelta de menos: se acepta como hueco y se avisa', () => {
    const filas = mesesSolar(rango, 0.3);
    filas.splice(500, 1);
    const c = D.evaluarCobertura(filas, rango);
    expect(c.fallos).toEqual([]);
    expect(c.huecos.length).toBe(1);
  });
});

describe('construirCsv con modo de excedentes', () => {
  it("'con': siempre la columna; una hora sin dato va a 0", () => {
    const filas = diaDatadis('2026/05/10', { surplus: 0.2 });
    filas[3].surplusEnergyKWh = null;
    const lineas = D.construirCsv(filas, null, 'con').csv.trim().split('\r\n');
    expect(lineas[0]).toContain('Energia_vertida_kWh');
    expect(lineas[4].split(';')[5]).toBe('0');
    expect(lineas[5].split(';')[5]).toBe('0,2');
  });
  it("'sin': nunca la columna, aunque haya excedentes", () => {
    const csv = D.construirCsv(diaDatadis('2026/05/10', { surplus: 0.2 }), null, 'sin').csv;
    expect(csv).not.toContain('Energia_vertida_kWh');
  });
});

describe('importar (fetch simulado)', () => {
  const CLAVE = 'q!HPmJ&jcM=100%';
  const SUM = { cups: 'ES0000000000000000AB', distributorCode: '2', pointType: 5, address: 'CALLE 1', province: 'Zaragoza', validDateTo: '' };
  let llamadas;
  let respuestas;
  let textoCsv;

  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

  beforeEach(() => {
    D = cargarModulo(); // cache en memoria limpia: cada test parte de una pagina recien cargada
    storage.clear();
    llamadas = [];
    textoCsv = null;
    respuestas = {
      login: () => json(200, 'aaaa.bbbb.cccc'),
      supplies: () => json(200, [SUM]),
      contract: () => json(200, { contract: [{ contractedPowerkW: [3.45, 3.45] }] }),
      consumo: () => json(200, { timeCurve: añoCompleto(D.rangoUltimosDias(new Date())) })
    };
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      llamadas.push({ url: String(url), init });
      const u = String(url);
      if (u.includes('/nikola-auth/tokens/login')) return respuestas.login();
      if (u.includes('get-supplies')) return respuestas.supplies();
      if (u.includes('get-contract-detail')) return respuestas.contract();
      if (u.includes('get-consumption-data')) return respuestas.consumo(u);
      throw new Error('URL inesperada ' + u);
    }));
    global.window.LF.procesarCSVConsumos = async (file) => {
      textoCsv = await file.text();
      return realProcesar({ name: 'datadis.csv', _content: textoCsv });
    };
  });

  afterEach(() => { vi.unstubAllGlobals(); vi.stubGlobal('localStorage', almacen); });

  const ejecutar = (extra = {}) => D.importar({
    nif: '12345678Z', clave: CLAVE, conPotencia: true,
    senal: new AbortController().signal, onProgreso: () => {}, elegirSuministro: async (l) => l[0], ...extra
  });

  it.each(['home', 'solar'])('reutiliza los meses recuperados al acortar el periodo en %s', async (destino) => {
    const rango = { iniYmd: '2026/08/01', finYmd: '2026/10/31', iniMes: '2026/08', finMes: '2026/10' };
    const corto = { ...rango, iniYmd: '2026/09/02', iniMes: '2026/09' };
    const filas = añoCompleto(rango, { surplus: 0.3 });
    const mesesObtenidos = new Set();
    respuestas.consumo = (url) => {
      const q = new URL(url).searchParams;
      const mes = q.get('startDate');
      if (mes !== q.get('endDate')) return json(500, { message: 'Internal Server Error' });
      if (mes === '2026/08') return json(200, { timeCurve: [], distributorError: [{ distributorCode: '2', errorCode: '10' }] });
      if (mesesObtenidos.has(mes)) return json(429, 'Consulta ya realizada en las últimas 24 horas');
      mesesObtenidos.add(mes);
      return json(200, { timeCurve: filas.filter((f) => f.date.startsWith(mes)) });
    };
    const primero = await ejecutar({ rango, destino }).catch((e) => e);
    if (destino === 'solar') expect(primero.code).toBe('solar');
    else expect(primero).toMatchObject({ ok: true, dias: 61 });
    const diagnostico = {};
    const segundo = await ejecutar({ rango: corto, destino, diagnostico });
    expect(diagnostico.mesesReutilizados).toEqual(['2026/09', '2026/10']);
    if (destino === 'solar') {
      expect(segundo.fichero.name).toBe('datadis-2-meses.csv');
      expect((await segundo.fichero.text()).split('\r\n')[1]).toContain('02/09/2026');
    } else {
      expect(segundo).toMatchObject({ ok: true, dias: 60 });
    }
    expect(llamadas.filter((l) => l.url.includes('get-consumption-data'))).toHaveLength(4);
    // Una cuenta distinta puede tener otro periodo autorizado para el mismo punto.
    respuestas.consumo = () => json(200, { timeCurve: filas.filter((f) => f.date >= corto.iniYmd) });
    const otraCuenta = {};
    await ejecutar({ rango: corto, destino, nif: '00000000T', diagnostico: otraCuenta });
    expect(otraCuenta.mesesReutilizados).toBeUndefined();
    expect(llamadas.filter((l) => l.url.includes('get-consumption-data'))).toHaveLength(5);
  });

  it.each([false, true])('503 detiene las consultas de consumo (durante el rescate: %s)', async (mensual) => {
    const rango = { iniYmd: '2026/08/01', finYmd: '2026/10/31', iniMes: '2026/08', finMes: '2026/10' };
    respuestas.consumo = (url) => {
      const q = new URL(url).searchParams;
      if (mensual && q.get('startDate') !== q.get('endDate')) return json(500, 'Internal Server Error');
      return json(503, 'Service Unavailable');
    };
    const e = await ejecutar({ rango }).catch((err) => err);
    expect(e).toMatchObject({ code: 'http', status: 503, paso: mensual ? 'consumos-mes' : 'consumos' });
    expect(D.textoError(e)).toContain('no está disponible');
    expect(D.textoError(e)).not.toContain('24 horas');
    expect(llamadas.filter((l) => l.url.includes('get-consumption-data'))).toHaveLength(mensual ? 2 : 1);
  });

  it.each([
    [true, 0.3, true],
    [false, 0.3, true],
    [true, undefined, false]
  ])('solo ofrece usar los meses descargados si son aptos para solar (%s, excedentes %s)', async (aceptar, surplus, ofrece) => {
    const rango = { iniYmd: '2026/08/01', finYmd: '2026/10/31', iniMes: '2026/08', finMes: '2026/10' };
    const filas = añoCompleto(rango, { surplus });
    respuestas.contract = () => json(200, { contract: [{ selfConsumptionTypeCode: '41' }] });
    respuestas.consumo = (url) => {
      const q = new URL(url).searchParams;
      if (q.get('startDate') !== q.get('endDate')) return json(500, 'Internal Server Error');
      if (q.get('startDate') === '2026/08') return json(503, 'Service Unavailable');
      return json(200, { timeCurve: filas.filter((f) => f.date.startsWith(q.get('startDate'))) });
    };
    const confirmarRecuperacion = vi.fn(async () => aceptar);
    const r = await ejecutar({ rango, destino: 'solar', confirmarRecuperacion }).catch((e) => e);
    if (ofrece) expect(confirmarRecuperacion).toHaveBeenCalledWith(expect.stringContaining('del 01/09/2026 al 31/10/2026'));
    else expect(confirmarRecuperacion).not.toHaveBeenCalled();
    if (ofrece && aceptar) {
      expect(r.fichero.name).toBe('datadis-2-meses.csv');
      expect(r.avisos.join(' ')).toContain('Se simula solo el periodo recuperado');
    } else {
      expect(r).toMatchObject({ code: 'solar' });
    }
    expect(llamadas.filter((l) => l.url.includes('get-consumption-data'))).toHaveLength(4);
  });

  it('cancelar durante la descarga y reintentar antes de que acabe: espera a la misma descarga, sin repetir la consulta', async () => {
    // Datadis rechaza 24 h una consulta identica. La descarga de consumos sigue aunque se cancele
    // (ya contaba para Datadis); un segundo intento mientras sigue en marcha debe engancharse a ella.
    let soltar;
    const pendiente = new Promise((r) => { soltar = r; });
    const lenta = respuestas.consumo;
    respuestas.consumo = async (u) => { await pendiente; return lenta(u); };
    const cancelar = new AbortController();
    let enConsumos;
    const llegaAConsumos = new Promise((r) => { enConsumos = r; });
    const primero = ejecutar({ senal: cancelar.signal, conPotencia: false, onProgreso: (paso) => { if (paso === 'consumos') enConsumos(); } });
    await llegaAConsumos;
    await new Promise((r) => setTimeout(r, 0));
    cancelar.abort(); // el usuario cierra la ventana: la descarga sigue
    const segundo = ejecutar({ conPotencia: false });
    await new Promise((r) => setTimeout(r, 0));
    soltar();
    await expect(primero).rejects.toMatchObject({ code: 'cancelado' });
    const r = await segundo;
    expect(r.ok).toBe(true);
    expect(llamadas.filter((l) => l.url.includes('get-consumption-data'))).toHaveLength(1);
    // y un tercer intento en la misma pagina usa lo ya descargado
    await ejecutar({ conPotencia: false });
    expect(llamadas.filter((l) => l.url.includes('get-consumption-data'))).toHaveLength(1);
  });

  it.each([false, true])('reabre el rescate mensual desde el mes en curso y conserva el diagnóstico (fallo=%s)', async (fallo) => {
    const rango = { iniYmd: '2026/09/01', finYmd: '2026/10/31', iniMes: '2026/09', finMes: '2026/10' };
    const filas = añoCompleto(rango);
    let soltar;
    const pendiente = new Promise((resolve) => { soltar = resolve; });
    respuestas.consumo = async (url) => {
      const q = new URL(url).searchParams;
      const mes = q.get('startDate');
      if (mes !== q.get('endDate')) return json(500, { message: 'Error interno' });
      if (mes === '2026/10') await pendiente;
      if (fallo) return json(200, { timeCurve: [], distributorError: [{
        distributorCode: '2', distributorName: 'e-distribución', errorCode: '10', errorDescription: 'Error interno distribuidora'
      }] });
      return json(200, { timeCurve: filas.filter((fila) => fila.date.startsWith(mes)) });
    };

    const controlar = new AbortController();
    const progresoOriginal = vi.fn();
    const progresoReabierto = vi.fn();
    const diagnostico = {};
    const resultado = (opciones) => ejecutar({ rango, conPotencia: false, ...opciones }).catch((e) => e);
    const primero = resultado({ senal: controlar.signal, onProgreso: progresoOriginal });
    let segundo;
    try {
      await vi.waitFor(() => expect(progresoOriginal).toHaveBeenLastCalledWith(
        'consumos-mes', { mes: '2026/10', numero: 1, total: 2 }, false
      ));
      controlar.abort();
      segundo = resultado({ diagnostico, onProgreso: progresoReabierto });
      await vi.waitFor(() => expect(progresoReabierto).toHaveBeenLastCalledWith(
        'consumos-mes', { mes: '2026/10', numero: 1, total: 2 }, true
      ));
    } finally { soltar(); }

    expect(await primero).toMatchObject({ code: 'cancelado' });
    const r = await segundo;
    expect(r).toMatchObject(fallo ? { code: 'distribuidora' } : { ok: true, dias: 61 });
    expect(progresoReabierto).toHaveBeenLastCalledWith('consumos-mes', { mes: '2026/09', numero: 2, total: 2 }, true);
    expect(progresoOriginal).toHaveBeenLastCalledWith('consumos-mes', { mes: '2026/10', numero: 1, total: 2 }, false);
    expect(llamadas.filter((l) => l.url.includes('get-consumption-data'))).toHaveLength(3);
    expect(diagnostico.periodoError).toContain('HTTP 500');
    expect(diagnostico.mesAMes).toHaveLength(2);
    if (fallo) expect(diagnostico.erroresDistribuidora[0]).toContain('10 · Error interno distribuidora');
  });

  it('consumos vacios con error de SU distribuidora (distributorError): lo explica y no reintenta mes a mes', async () => {
    respuestas.consumo = () => json(200, { timeCurve: [], distributorError: [{ distributorCode: '2', distributorName: 'EDISTRIBUCIÓN', errorCode: '10', errorDescription: 'Error interno distribuidora' }] });
    const e = await ejecutar({ conPotencia: false }).catch((x) => x);
    expect(e.code).toBe('distribuidora');
    expect(llamadas.filter((l) => l.url.includes('get-consumption-data'))).toHaveLength(1);
    const texto = D.textoError(e);
    expect(texto).toContain('distribuidora (EDISTRIBUCIÓN): «Error interno distribuidora»');
    expect(texto).toContain('El acceso a tu cuenta se completó correctamente.');
    expect(fallosGuardados()).toBe(0); // no cuenta como fallo de login
  });

  it('un distributorError de OTRA distribuidora no estropea una respuesta con datos', async () => {
    const buena = respuestas.consumo;
    respuestas.consumo = (u) => {
      const r = buena(u);
      return { ...r, text: async () => JSON.stringify({ ...JSON.parse(await r.text()), distributorError: [{ distributorCode: '1', distributorName: 'VIESGO', errorCode: '10', errorDescription: 'Error interno distribuidora' }] }) };
    };
    const r = await ejecutar({ conPotencia: false });
    expect(r.ok).toBe(true);
    expect(D.errorDeDistribuidora({ distributorError: [{ distributorCode: '1' }] }, '2')).toBe(null);
  });

  it('informe de fallo: recoge el diagnostico sin NIF, contrasena, CUPS, direccion ni kWh', async () => {
    respuestas.supplies = () => json(200, [{ ...SUM, distributor: 'EDISTRIBUCIÓN', address: 'CALLE MAYOR 1', municipality: 'ZARAGOZA' }]);
    respuestas.contract = () => json(200, { contract: [{ contractedPowerkW: [5.75, 5.75], selfConsumptionTypeCode: '43', selfConsumptionTypeDesc: 'Con excedentes y compensación Colectivo a través de red - Consumo', codeFare: '2T' }] });
    respuestas.consumo = () => json(200, { timeCurve: [], distributorError: [{ distributorCode: '2', distributorName: 'EDISTRIBUCIÓN', errorCode: '10', errorDescription: 'Error interno distribuidora' }] });
    const diagnostico = {};
    const e = await ejecutar({ conPotencia: true, diagnostico }).catch((x) => x);
    expect(D.codigoInforme(e)).toBe('distribuidora');
    const texto = D.construirInforme(diagnostico, e, D.textoError(e));
    expect(texto).toContain('Error: distribuidora · paso: consumos');
    expect(texto).toContain('Distribuidora: EDISTRIBUCIÓN (código 2) · tipo de punto 5 · suministros en la cuenta: 1');
    expect(texto).toContain('autoconsumo 43 «Con excedentes y compensación Colectivo');
    expect(texto).toContain('Errores de distribuidora: 2 · EDISTRIBUCIÓN · 10 · Error interno distribuidora');
    const rango = D.rangoUltimosDias(new Date());
    expect(texto).toContain(`Periodo elegido: ${rango.iniYmd} a ${rango.finYmd} (últimos 12 meses)`);
    expect(texto).toContain(`Meses solicitados a Datadis: ${mesAnterior(mesAnterior(rango.iniMes))} a ${rango.finMes}`);
    expect(texto).toContain('Mensaje: Datadis no devolvió lecturas para la distribuidora consultada.');
    for (const prohibido of ['12345678Z', CLAVE, SUM.cups, 'CALLE MAYOR', 'ZARAGOZA', 'aaaa.bbbb']) expect(texto).not.toContain(prohibido);
  });

  it('informe de fallo con respuesta: resumen por mes con horas y excedentes, sin energia', async () => {
    const rango = D.rangoUltimosDias(new Date());
    respuestas.consumo = () => json(200, { timeCurve: añoCompleto(rango) });
    const diagnostico = {};
    await ejecutar({ conPotencia: false, diagnostico });
    const texto = D.construirInforme(diagnostico, new D.DatadisError('solar'), 'x');
    expect(texto).toMatch(/Respuesta: \d+ filas · \d{4}\/\d{2} a \d{4}\/\d{2} · horas 00:00: 0/);
    expect(texto).toMatch(/\n\d{4}\/\d{2} \d+\/\d+h · exc \d+\/\d+\/\d+ · gen (sí|no)/);
    expect(texto).not.toMatch(/kWh/);
    // Resumen global de excedentes en la MISMA linea que "Respuesta": el mailto recorta por lineas
    // y el desglose por mes es lo primero que se pierde (informe real del 05/11/2026).
    const lineaRespuesta = texto.split('\n').find((l) => l.startsWith('Respuesta: '));
    expect(lineaRespuesta).toMatch(/ · excedentes \(horas\): \d+ positivas, \d+ a 0, \d+ sin dato$/);
    expect(texto).toContain('Contrato: no pedido');
  });

  it('informe de fallo: las horas sin dato (null) salen en el resumen global Y en el desglose por mes', async () => {
    const rango = D.rangoUltimosDias(new Date());
    // Todo el ano con excedente null: ni positivas ni ceros, solo "sin dato".
    respuestas.consumo = () => json(200, { timeCurve: añoCompleto(rango).map((f) => ({ ...f, surplusEnergyKWh: null })) });
    const diagnostico = {};
    await ejecutar({ conPotencia: false, diagnostico }).catch(() => null);
    const texto = D.construirInforme(diagnostico, new D.DatadisError('solar'), 'x');
    const global = /excedentes \(horas\): 0 positivas, 0 a 0, (\d+) sin dato$/m.exec(texto);
    expect(global).not.toBeNull();
    const total = Number(global[1]);
    expect(total).toBeGreaterThan(0);
    // Desglose por mes: "exc <numericos>/<nulos>/<positivos>"; la suma de nulos debe igualar el global.
    const nulos = [...texto.matchAll(/ · exc \d+\/(\d+)\/\d+ · gen/g)].reduce((a, m) => a + Number(m[1]), 0);
    expect(nulos).toBe(total);
  });

  it('informe de un HTTP 500 persistente: texto de Datadis limpio, consulta del periodo y resultado mes a mes', async () => {
    respuestas.consumo = () => json(500, { status: 500, error: 'Internal Server Error', message: 'Fallo con ES0021000000000001AB del titular 12345678Z (soporte@datadis.es)' });
    const diagnostico = {};
    const e = await ejecutar({ conPotencia: false, diagnostico }).catch((x) => x);
    expect(e.code).toBe('http');
    const texto = D.construirInforme(diagnostico, e, D.textoError(e));
    expect(texto).toContain('Respuesta de Datadis: get-consumption-data-v2: Fallo con [CUPS] del titular [documento] ([email])');
    expect(texto).toMatch(/Consulta del periodo: HTTP 500/);
    expect(texto).toMatch(/Mes a mes: \d{4}\/\d{2} http 500 · /);
    expect(texto).toMatch(/Tiempos: login [\d,]+ s · suministros [\d,]+ s/);
    expect(texto).toContain('Navegador: ');
    for (const prohibido of ['ES0021000000000001AB', '12345678Z', 'soporte@datadis.es', CLAVE]) expect(texto).not.toContain(prohibido);
  });

  it('informe de una excepcion inesperada: nombre, mensaje y lugar en nuestros scripts', async () => {
    global.window.LF.procesarCSVConsumos = async () => { throw new TypeError("Cannot read properties of undefined (reading 'consumos')"); };
    const diagnostico = {};
    const e = await ejecutar({ conPotencia: false, diagnostico }).catch((x) => x);
    expect(D.codigoInforme(e)).toBe('otro');
    const texto = D.construirInforme(diagnostico, e, D.textoError(e));
    expect(texto).toContain("Excepción: TypeError: Cannot read properties of undefined (reading 'consumos')");
    expect(texto).toMatch(/Respuesta: \d+ filas/);
    expect(texto).toMatch(/Forma: campos cups,date,time,consumptionKWh/);
  });

  it('textoTecnicoLimpio y navegadorBasico no dejan pasar datos personales ni el user-agent entero', () => {
    expect(D.textoTecnicoLimpio('CUPS ES0031405912345678KH0F, DNI 17155078E, NIE X1234567L, CIF B12345674, tel 600 123 456, a@b.es'))
      .toBe('CUPS [CUPS], DNI [documento], NIE [documento], CIF [documento], tel [número], [email]');
    expect(D.textoTecnicoLimpio('aaaaaaaaaaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbb.cccc')).toBe('[token]');
    expect(D.navegadorBasico('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.48 Mobile Safari/537.36')).toBe('Chrome 156 · móvil');
    expect(D.navegadorBasico('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1')).toBe('Safari 18 · móvil');
    expect(D.navegadorBasico('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36 Edg/156.0.0.0')).toBe('Edge 156');
    expect(D.navegadorBasico('Mozilla/5.0 (X11; Linux x86_64; rv:153.0) Gecko/20100101 Firefox/153.0')).toBe('Firefox 153');
    expect(D.formaRespuesta({ supplies: [{ cups: 'x', address: 'y' }], distributorError: [] }, 'supplies')).toBe('objeto {supplies,distributorError} · supplies: lista de 1 · campos cups,address');
  });

  it('informe: los textos que vienen de Datadis tambien se limpian (errorDescription, autoconsumo, distribuidora, metodo)', async () => {
    const sucio = 'ES0021000000000001AB 12345678Z 600 123 456 pepe@correo.es';
    respuestas.supplies = () => json(200, [{ ...SUM, distributor: `EDIST ${sucio}` }]);
    respuestas.contract = () => json(200, { contract: [{ contractedPowerkW: [4.6, 4.6], selfConsumptionTypeCode: '41', selfConsumptionTypeDesc: `Con excedentes ${sucio}`, codeFare: '2T' }] });
    respuestas.consumo = () => json(200, { timeCurve: [], distributorError: [{ distributorCode: '2', distributorName: `EDIST ${sucio}`, errorCode: '10', errorDescription: `Fallo ${sucio}` }] });
    const diagnostico = {};
    const e = await ejecutar({ conPotencia: true, diagnostico }).catch((x) => x);
    const texto = D.construirInforme(diagnostico, e, D.textoError(e));
    for (const dato of ['ES0021000000000001AB', '12345678Z', '600 123 456', 'pepe@correo.es']) expect(texto).not.toContain(dato);
    expect(texto).toContain('[CUPS]');
    // y el metodo de obtencion de las filas
    const r = D.resumenFilas([{ date: '2026/05/01', time: '01:00', consumptionKWh: 0.1, obtainMethod: 'a@b.es' }]);
    expect(r.metodos.join(' ')).not.toContain('a@b.es');
  });

  it('horas: solo HH:00 entre 1 y 24 (25 solo el dia del cambio de hora de octubre); repetidas fuera salvo una ese dia', () => {
    const f = (date, time) => ({ date, time, consumptionKWh: 0.1 });
    expect(D.filaUtil(f('2026/05/01', '01:00'))).toBe(true);
    expect(D.filaUtil(f('2026/05/01', '24:00'))).toBe(true);
    expect(D.filaUtil(f('2026/05/01', '01:00:00'))).toBe(true);
    for (const malo of ['99:00', 'abc', '01:30', '00:00', '25:00', '']) expect(D.filaUtil(f('2026/05/01', malo))).toBe(false);
    expect(D.filaUtil(f('2026/10/25', '25:00'))).toBe(true); // ultimo domingo de octubre de 2026
    // repetidas: en un dia normal se queda la primera; el dia del cambio, UNA repetida se admite
    const normal = D.quitarHorasRepetidas([f('2026/05/01', '03:00'), f('2026/05/01', '03:00'), f('2026/05/01', '04:00')]);
    expect(normal.filas).toHaveLength(2);
    expect(normal.descartadas).toBe(1);
    const otono = D.quitarHorasRepetidas([f('2026/10/25', '03:00'), f('2026/10/25', '03:00'), f('2026/10/25', '03:00')]);
    expect(otono.filas).toHaveLength(2);
    expect(otono.descartadas).toBe(1);
  });

  it('un dia normal con una hora repetida no se cuenta como completo ni se desplaza', async () => {
    const rango = D.rangoPersonalizado('2026-05-01', '2026-05-01', new Date(2026, 9, 30)).rango;
    const dia = Array.from({ length: 24 }, (_, i) => ({ cups: 'x', date: '2026/05/01', time: `${pad(i + 1)}:00`, consumptionKWh: i + 1, obtainMethod: 'Real' }));
    dia[5] = { ...dia[4] }; // la hora 05 llega dos veces y falta la 06
    respuestas.consumo = () => json(200, { timeCurve: dia });
    await ejecutar({ rango, conPotencia: false }).catch(() => {});
    const horas = textoCsv.split(/\r?\n/).slice(1).filter(Boolean).map((l) => Number(l.split(';')[2]));
    expect(horas).toHaveLength(23);
    expect(horas).not.toContain(6);
    expect(new Set(horas).size).toBe(23);
  });

  it('home: avisa de las horas que faltan en días parciales sin cambiar los días cobrados', async () => {
    const rango = { iniYmd: '2026/10/01', finYmd: '2026/10/03', iniMes: '2026/10', finMes: '2026/10' };
    const timeCurve = [...diaDatadis(rango.iniYmd), ...diaDatadis('2026/10/02'), ...diaDatadis(rango.finYmd).slice(0, 8)];
    respuestas.consumo = () => json(200, { timeCurve });
    const r = await ejecutar({ rango });
    expect(r).toMatchObject({ ok: true, dias: 3, horasTotales: 56 });
    expect(r.warnings).toEqual(expect.arrayContaining([expect.stringContaining('Faltan 16 lecturas horarias en 1 día con datos')]));
  });

  describe.each(['home', 'solar'])('curva con fecha repetida en %s', (destino) => {
    const octubre = { iniYmd: '2026/10/01', finYmd: '2026/10/31', iniMes: '2026/10', finMes: '2026/10' };

    it('bloquea las 744 filas de UFD y ofrece el informe sin volver a pedir el periodo', async () => {
      const dia = diaDatadis('2026/10/01', { kwh: 19.274 });
      const timeCurve = Array.from({ length: 31 }, () => dia).flat();
      respuestas.consumo = () => json(200, { timeCurve, distributorError: [] });
      const diagnostico = {};
      const e = await ejecutar({ destino, rango: octubre, diagnostico }).catch((err) => err);
      expect(e).toMatchObject({ code: 'curva-invalida', detalle: ['2026/10'] });
      expect(D.codigoInforme(e)).toBe('curva-invalida');
      const aviso = D.textoError(e);
      expect(aviso).toMatch(/misma fecha en octubre de 2026/);
      const informe = D.construirInforme(diagnostico, e, aviso);
      expect(informe).toContain('744 filas recibidas, 24 procesadas');
      expect(informe).toContain('repetidas descartadas: 720');
      expect(informe).not.toMatch(/ES0000000000000000AB|19[.,]274/);
      expect(textoCsv).toBeNull();
      expect(llamadas.filter((l) => l.url.includes('get-consumption-data'))).toHaveLength(1);
    });

    it.each(['01', '02'])('bloquea con 48 filas aunque el periodo solo pida el dia %s', async (dia) => {
      const timeCurve = [...diaDatadis('2026-10-01'), ...diaDatadis('2026/10/01', { kwh: 0.7 })];
      respuestas.consumo = () => json(200, { timeCurve });
      const fecha = `2026/10/${dia}`;
      const rango = { ...octubre, iniYmd: fecha, finYmd: fecha };
      await expect(ejecutar({ destino, rango, confirmar: async () => true })).rejects.toMatchObject({ code: 'curva-invalida' });
    });

    it('bloquea un primer mes corrupto aunque el siguiente tenga buena cobertura', async () => {
      const noviembre = { iniYmd: '2026/11/01', finYmd: '2026/11/30', iniMes: '2026/11', finMes: '2026/11' };
      const dia = diaDatadis(octubre.iniYmd);
      respuestas.consumo = () => json(200, { timeCurve: [...dia, ...dia, ...añoCompleto(noviembre)] });
      const rango = { ...octubre, finYmd: noviembre.finYmd, finMes: noviembre.finMes };
      await expect(ejecutar({ destino, rango, confirmar: async () => true })).rejects.toMatchObject({ code: 'curva-invalida' });
    });

    it('deja las 72 filas de bloques desordenados para la validacion existente', async () => {
      const bloque = diaDatadis(octubre.iniYmd).reverse();
      respuestas.consumo = () => json(200, { timeCurve: [...bloque, ...bloque, ...bloque] });
      const rango = { ...octubre, finYmd: octubre.iniYmd };
      const r = await ejecutar({ destino, rango, confirmar: async () => true });
      if (destino === 'home') expect(r.horasTotales).toBe(24);
      else expect((await r.fichero.text()).trim().split('\r\n')).toHaveLength(25);
    });

    it('acepta dos dias con valores iguales y una copia aislada', async () => {
      const dia = diaDatadis(octubre.iniYmd);
      const final = '2026/10/02';
      respuestas.consumo = () => json(200, { timeCurve: [...dia, dia.at(-1), ...diaDatadis(final)] });
      const r = await ejecutar({ destino, rango: { ...octubre, finYmd: final }, confirmar: async () => true });
      if (destino === 'home') expect(r.horasTotales).toBe(48);
      else expect((await r.fichero.text()).trim().split('\r\n')).toHaveLength(49);
    });

    it.each([
      ['2026/03/29', 'primavera', 23],
      ['2026/10/25', 'otono', 25]
    ])('acepta el cambio de hora del %s', async (fecha, tipo, horas) => {
      respuestas.consumo = () => json(200, { timeCurve: diaDatadis(fecha, { tipo }) });
      const mes = fecha.slice(0, 7);
      const rango = { iniYmd: fecha, finYmd: fecha, iniMes: mes, finMes: mes };
      const r = await ejecutar({ destino, rango, confirmar: async () => true });
      if (destino === 'home') {
        expect(r.horasTotales).toBe(horas);
        expect(r.warnings.join(' ')).not.toMatch(/Faltan? \d+ lecturas? horarias?/);
      } else expect((await r.fichero.text()).trim().split('\r\n')).toHaveLength(horas + 1);
    });

    it.each([
      ['mes de margen fuera del periodo final', false, false],
      ['mes de margen incluido al desplazar el periodo', true, false],
      ['mes reciente excluido al desplazar el periodo', true, true]
    ])('comprueba la curva tras resolver el desplazamiento: %s', async (_caso, desplazar, anomaliaReciente) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 10, 21, 12));
      try {
        const rango = destino === 'solar' ? D.rangoMesesCompletos(new Date()) : D.rangoUltimosDias(new Date());
        const margen = mesAnterior(rango.iniMes);
        const fecha = `${anomaliaReciente ? rango.finMes : margen}/01`;
        const filas = mesesConGeneracion(margen, mesesEntreTop(margen, rango.finMes), desplazar)
          .map((f) => desplazar && destino === 'home' && f.date >= '2026/10/21'
            ? { ...f, surplusEnergyKWh: 0, generationEnergyKWh: null, selfConsumptionEnergyKWh: null }
            : f);
        const inicioDia = filas.findIndex((f) => f.date === fecha);
        const dia = filas.slice(inicioDia, inicioDia + 24);
        respuestas.consumo = () => json(200, { timeCurve: [...filas.slice(0, inicioDia), ...dia, ...filas.slice(inicioDia)] });
        const promesa = ejecutar({ destino, confirmar: async () => true });
        if (desplazar && !anomaliaReciente) await expect(promesa).rejects.toMatchObject({ code: 'curva-invalida', detalle: [margen] });
        else if (destino === 'solar') await expect(promesa).resolves.toMatchObject({ fichero: { name: 'datadis-12-meses.csv' } });
        else await expect(promesa).resolves.toMatchObject({ ok: true, dias: 365 });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('el reintento mes a mes tiene un tope total: no pide mas meses al agotarse y sigue con lo recibido', async () => {
    let reloj = Date.now();
    const espia = vi.spyOn(Date, 'now').mockImplementation(() => reloj);
    try {
      const rango = D.rangoUltimosDias(new Date());
      const todas = añoCompleto(rango);
      respuestas.consumo = (u) => {
        const q = new URL(u).searchParams;
        if (q.get('startDate') !== q.get('endDate')) return json(500, { message: 'Internal Server Error' });
        reloj += 400000; // cada mes tarda mas que todo el tope
        return json(200, { timeCurve: todas.filter((x) => x.date.startsWith(q.get('startDate'))) });
      };
      const diagnostico = {};
      const r = await ejecutar({ conPotencia: false, diagnostico });
      expect(r.ok).toBe(true);
      expect(llamadas.filter((l) => l.url.includes('get-consumption-data'))).toHaveLength(2); // periodo + 1 mes
      expect(diagnostico.mesAMes.some((x) => x.includes('sin pedir (tiempo total agotado)'))).toBe(true);
    } finally {
      espia.mockRestore();
    }
  });

  it('tope de tiempo en la home: los meses sin pedir se avisan como tales (no como falta de consumo)', async () => {
    let reloj = Date.now();
    const espia = vi.spyOn(Date, 'now').mockImplementation(() => reloj);
    try {
      const rango = D.rangoUltimosDias(new Date());
      const todas = añoCompleto(rango);
      respuestas.consumo = (u) => {
        const q = new URL(u).searchParams;
        if (q.get('startDate') !== q.get('endDate')) return json(500, { message: 'Internal Server Error' });
        reloj += 400000;
        return json(200, { timeCurve: todas.filter((x) => x.date.startsWith(q.get('startDate'))) });
      };
      const r = await ejecutar({ conPotencia: false });
      expect(r.warnings.join('\n')).toMatch(/No hemos podido descargar .*: esos días faltan en el análisis, no es que no tengas consumo/);
    } finally {
      espia.mockRestore();
    }
  });

  it('home: si el ultimo mes falla con 500 en el reintento y los demas llegan, se avisa de que los datos acaban antes', async () => {
    // Fecha fijada a mitad de mes: con "hoy" el rango cambia segun el dia del mes (1-2 de mes dejaba
    // el aviso de excedentes en vez del de consumos y el test fallaba solo en esos dias).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-15T12:00:00Z'));
    const rango = D.rangoUltimosDias(new Date());
    const todas = añoCompleto(rango);
    respuestas.consumo = (u) => {
      const q = new URL(u).searchParams;
      if (q.get('startDate') !== q.get('endDate')) return json(500, { message: 'Internal Server Error' });
      if (q.get('startDate') === rango.finMes) return json(500, { message: 'Internal Server Error' });
      return json(200, { timeCurve: todas.filter((x) => x.date.startsWith(q.get('startDate'))) });
    };
    try {
      const r = await ejecutar({ conPotencia: false });
      expect(r.warnings.join('\n')).toMatch(/Datadis solo ha devuelto consumos del \d{2}\/\d{2}\/\d{4} al \d{2}\/\d{2}\/\d{4}, dentro de un periodo del \d{2}\/\d{2}\/\d{4} al/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('home: un retraso normal de un par de dias al final NO genera ese aviso', async () => {
    const rango = D.rangoUltimosDias(new Date());
    const todas = añoCompleto(rango);
    const corte = (() => { const [y, m, d] = rango.finYmd.split('/').map(Number); const x = new Date(y, m - 1, d - 2); return `${x.getFullYear()}/${pad(x.getMonth() + 1)}/${pad(x.getDate())}`; })();
    respuestas.consumo = () => json(200, { timeCurve: todas.filter((x) => x.date <= corte) });
    const r = await ejecutar({ conPotencia: false });
    expect(r.warnings.join('\n')).not.toContain('Datadis solo ha devuelto consumos');
  });

  it('informe: el resumen cuenta lo procesado (sin repetidas) y dice cuanto llego', async () => {
    const rango = D.rangoPersonalizado('2026-05-01', '2026-05-01', new Date(2026, 9, 30)).rango;
    const dia = Array.from({ length: 24 }, (_, i) => ({ cups: 'x', date: '2026/05/01', time: `${pad(i + 1)}:00:00`, consumptionKWh: 0.1, obtainMethod: 'Real' }));
    dia.push({ ...dia[3] });
    respuestas.consumo = () => json(200, { timeCurve: dia });
    const diagnostico = {};
    await ejecutar({ rango, conPotencia: false, diagnostico });
    const texto = D.construirInforme(diagnostico, new D.DatadisError('solar'), 'x');
    expect(texto).toContain('Respuesta: 25 filas recibidas, 24 procesadas');
    expect(texto).toContain('repetidas descartadas: 1');
    expect(texto).toMatch(/\n2026\/05 24\/744h/);
    expect(texto).not.toContain('horas con otro formato'); // 'HH:MM:SS' es valido, no "raro"
  });

  it('el dia del cambio de hora solo se admite repetida la hora que se vive dos veces (03 peninsula, 02 Canarias)', () => {
    const f = (time) => ({ date: '2026/10/25', time, consumptionKWh: 0.1 });
    expect(D.quitarHorasRepetidas([f('05:00'), f('05:00')]).descartadas).toBe(1);
    expect(D.quitarHorasRepetidas([f('03:00'), f('03:00')]).descartadas).toBe(0);
    expect(D.quitarHorasRepetidas([f('02:00'), f('02:00')]).descartadas).toBe(0);
  });

  it('el informe solo se ofrece en errores que pueden destapar una rareza (no en contrasena, red, bloqueo...)', () => {
    for (const c of ['http', 'parseo', 'sindatos', 'solar', 'distribuidora', 'timeout', 'sinsuministros']) expect(D.codigoInforme(new D.DatadisError(c))).toBe(c);
    for (const c of ['credenciales', 'bloqueado', 'agotado', 'red', 'sesion', 'repeticion', 'documento', 'periodo', 'baja', 'cancelado']) expect(D.codigoInforme(new D.DatadisError(c))).toBe(null);
    expect(D.codigoInforme(new TypeError('x'))).toBe('otro'); // fallo inesperado del codigo: si se ofrece
  });

  it('mailto del informe: a hola@luzfija.es y recortado si no cabe en el correo', () => {
    const corto = D.mailtoInforme('Error: http');
    expect(corto.href.startsWith('mailto:hola@luzfija.es?subject=')).toBe(true);
    expect(corto.recortado).toBe(false);
    const largo = D.mailtoInforme(Array.from({ length: 80 }, (_, i) => `2026/${i} linea larga con acentos áéíóú y más texto`).join('\n'));
    expect(largo.recortado).toBe(true);
    expect(largo.href.length).toBeLessThanOrEqual(1900);
    expect(decodeURIComponent(largo.href)).toContain('pulsa «Copiar texto»');
  });

  it('fechas con guiones (AAAA-MM-DD) y horas con segundos se aceptan igual que el formato documentado', async () => {
    const rango = D.rangoUltimosDias(new Date());
    respuestas.consumo = () => json(200, { timeCurve: añoCompleto(rango).map((f) => ({ ...f, date: f.date.replace(/\//g, '-'), time: f.time + ':00' })) });
    const r = await ejecutar({ conPotencia: false });
    expect(r.ok).toBe(true);
    expect(r.dias).toBe(365);
  });

  it('si la descarga en curso falla, se puede volver a intentar (no se queda una promesa rota en memoria)', async () => {
    let n = 0;
    const buena = respuestas.consumo;
    respuestas.consumo = (u) => (++n === 1 ? Promise.reject(new TypeError('Failed to fetch')) : buena(u));
    await expect(ejecutar({ conPotencia: false })).rejects.toMatchObject({ code: 'red' });
    const r = await ejecutar({ conPotencia: false });
    expect(r.ok).toBe(true);
  });

  it('flujo feliz: solo habla con datadis.es, no filtra la clave en ninguna URL y codifica bien &, % y !', async () => {
    const r = await ejecutar();
    expect(r.ok).toBe(true);
    expect(r.formato).toBe('Datadis');
    expect(r.dias).toBe(365);
    expect(r.potenciaContratada).toEqual({ p1: 3.45, p2: 3.45 });
    expect(r.warnings.join(' ')).toContain('Potencia contratada leída de tu contrato');

    for (const l of llamadas) {
      expect(l.url.startsWith('https://datadis.es/')).toBe(true);
      expect(l.url).not.toContain('q!HPm');
      expect(l.init.credentials).toBe('omit');
    }
    const login = llamadas[0];
    expect(login.init.method).toBe('POST');
    expect(login.init.body).toBe('username=12345678Z&password=q%21HPmJ%26jcM%3D100%25');
    for (const l of llamadas.slice(1)) expect(l.init.headers.Authorization).toBe('Bearer aaaa.bbbb.cccc');

    const consumo = llamadas.find((l) => l.url.includes('get-consumption-data-v2'));
    const q = new URL(consumo.url).searchParams;
    expect(q.get('measurementType')).toBe('0');
    expect(q.get('pointType')).toBe('5');
    expect(q.get('distributorCode')).toBe('2');
    const rango = D.rangoUltimosDias(new Date());
    // "Ultimos 12 meses" pide dos meses mas al principio, por si los ultimos dias no tienen
    // excedentes publicados todavia (misma consulta, sin coste extra).
    expect(q.get('startDate')).toBe(mesAnterior(mesAnterior(rango.iniMes)));
    expect(q.get('endDate')).toBe(rango.finMes);
  });

  it('un periodo elegido a mano se pide tal cual, sin mes extra', async () => {
    const rango = D.rangoUltimosDias(new Date(), 60);
    await ejecutar({ rango, conPotencia: false }).catch(() => {});
    const q = new URL(llamadas.find((l) => l.url.includes('get-consumption-data')).url).searchParams;
    expect(q.get('startDate')).toBe(rango.iniMes);
    expect(q.get('endDate')).toBe(rango.finMes);
  });

  it('los avisos de la vista previa hablan de Datadis, no de un CSV, y orientan a quien tiene placas', async () => {
    const r = await ejecutar({ conPotencia: false });
    const avisos = r.warnings.join('\n');
    expect(avisos).not.toMatch(/CSV procesado|excedentes=0/);
    expect(avisos).toContain('✓ Datos de Datadis procesados:');
    expect(avisos).toContain('Si tienes placas');
  });

  it('sin excedentes, el aviso depende de lo que diga el contrato', async () => {
    const conContrato = async (campos) => {
      respuestas.contract = () => json(200, { contract: [{ contractedPowerkW: [4.6, 4.6], ...campos }] });
      return (await ejecutar({ conPotencia: true })).warnings.join('\n');
    };
    // sin autoconsumo o sin excedentes (prueba positiva): nada que avisar
    let avisos = await conContrato({ selfConsumptionTypeCode: '00' });
    expect(avisos).not.toMatch(/excedentes, así que se importa solo el consumo|excedentes=0/);
    avisos = await conContrato({ selfConsumptionTypeCode: '31' });
    expect(avisos).not.toMatch(/excedentes, así que se importa solo el consumo|excedentes=0/);
    // con excedentes segun el contrato: se dice claro
    avisos = await conContrato({ selfConsumptionTypeCode: '41' });
    expect(avisos).toContain('Tu contrato tiene autoconsumo con excedentes, pero Datadis no ha enviado ningún excedente');
    // contrato que no dice nada: el aviso condicional de siempre
    avisos = await conContrato({});
    expect(avisos).toContain('Si tienes placas');
    // contrato que DECLARA sin autoconsumo (campos presentes y a null, forma real de i-DE y
    // e-distribucion; Datadis: "si no se tiene autoconsumo, estos campos vendran con valor null")
    avisos = await conContrato({ selfConsumptionTypeCode: null, selfConsumptionTypeDesc: null, section: null, subsection: null, partitionCoefficient: null, cau: null, installedCapacity: null });
    expect(avisos).not.toMatch(/excedentes, así que se importa solo el consumo|Si tienes placas|excedentes=0/);
  });

  it('contratoDeclaraSinAutoconsumo: solo con los campos presentes y vacios', () => {
    const nulos = { selfConsumptionTypeCode: null, selfConsumptionTypeDesc: null, cau: null, installedCapacity: null };
    expect(D.contratoDeclaraSinAutoconsumo({ contract: [nulos] })).toBe(true);
    expect(D.contratoDeclaraSinAutoconsumo({ contract: [{ ...nulos, selfConsumptionTypeCode: '', cau: '' }] })).toBe(true);
    expect(D.contratoDeclaraSinAutoconsumo({ contract: [{}] })).toBe(false); // sin los campos: no se deduce nada
    expect(D.contratoDeclaraSinAutoconsumo({ contract: [{ ...nulos, cau: 'ES0021...A000' }] })).toBe(false);
    expect(D.contratoDeclaraSinAutoconsumo({ contract: [{ ...nulos, installedCapacity: 3.6 }] })).toBe(false);
    expect(D.contratoDeclaraSinAutoconsumo(null)).toBe(false);
    // y el simulador solar NO lo toma como prueba: sigue siendo "no se sabe"
    expect(D.leerAutoconsumo({ contract: [nulos] })).toBe(null);
  });

  it('periodo elegido a mano dentro del mes sin publicar (forma real: excedente 0, produccion vacia): orienta a meses anteriores', async () => {
    // Prueba real del 30/10/2026: octubre elegido a mano, contrato con excedentes, todo el periodo
    // con excedente 0 y generacion/autoconsumo en null. No hay meses publicados con que comparar.
    const rango = D.rangoUltimosDias(new Date(), 20);
    const filas = mesesConGeneracion(rango.iniMes, mesesEntre(rango.iniMes, rango.finMes), false)
      .map((f) => ({ ...f, surplusEnergyKWh: 0, generationEnergyKWh: null, selfConsumptionEnergyKWh: null }));
    respuestas.contract = () => json(200, { contract: [{ contractedPowerkW: [4.6, 4.6], selfConsumptionTypeCode: '43' }] });
    respuestas.consumo = () => json(200, { timeCurve: filas });
    const avisos = (await ejecutar({ rango, conPotencia: true })).warnings.join('\n');
    expect(avisos).toContain('Tu contrato tiene autoconsumo con excedentes, pero Datadis no ha enviado ningún excedente');
    expect(avisos).toContain('usa «Últimos 12 meses», que termina en el último día publicado');
  });

  it('con un periodo antiguo, el aviso de antiguedad habla del periodo y no de un "CSV" o un "archivo"', async () => {
    const rango = { iniYmd: '2024/11/01', finYmd: '2024/11/30', iniMes: '2024/11', finMes: '2024/11' };
    respuestas.consumo = () => json(200, { timeCurve: añoCompleto(rango) });
    const r = await ejecutar({ rango, conPotencia: false });
    const avisos = r.warnings.join('\n');
    expect(avisos).toContain('⚠️ Datos antiguos:');
    expect(avisos).toContain('comprueba que el periodo elegido es el que querías');
    expect(avisos).not.toMatch(/CSV antiguo|archivo correcto/);
  });

  it('el CSV intermedio no lleva el CUPS ni la direccion', async () => {
    await ejecutar();
    expect(textoCsv).not.toContain(SUM.cups);
    expect(textoCsv).not.toContain('CALLE 1');
  });

  it('no repite la consulta de consumo (Datadis la rechaza 24 h): la segunda importacion usa la memoria', async () => {
    await ejecutar();
    await ejecutar();
    expect(llamadas.filter((l) => l.url.includes('get-consumption-data')).length).toBe(1);
  });

  it('la potencia es opcional: sin marcar no se pide el contrato', async () => {
    const r = await ejecutar({ conPotencia: false });
    expect(llamadas.some((l) => l.url.includes('get-contract-detail'))).toBe(false);
    expect(r.potenciaContratada).toBeUndefined();
  });

  it('si falla el contrato se importan igualmente los consumos', async () => {
    respuestas.contract = () => json(500, { message: 'Internal' });
    const r = await ejecutar();
    expect(r.ok).toBe(true);
    expect(r.potenciaContratada).toBeUndefined();
  });

  it('contrasena incorrecta: cuenta el fallo, no consulta nada mas y avisa; a los 2 fallos se detiene', async () => {
    respuestas.login = () => json(500, { status: 500, error: 'Internal Server Error', message: 'Bad credentials' });
    await expect(ejecutar()).rejects.toMatchObject({ code: 'credenciales' });
    expect(fallosGuardados()).toBe(1);
    expect(D.textoError({ code: 'credenciales' })).toContain('Te queda un intento');
    expect(llamadas.length).toBe(1);

    await expect(ejecutar()).rejects.toMatchObject({ code: 'credenciales' });
    expect(fallosGuardados()).toBe(2);
    expect(D.textoError({ code: 'credenciales' })).toContain('no seguimos intentándolo');
  });

  // 14/11/2026: un usuario real recibio 500 "Data not found exception" en el login, un mensaje que
  // Datadis no documenta. Como no se sabe si cuenta para su bloqueo de 3 intentos, se cuenta aqui.
  it('500 con un mensaje desconocido en el login: cuenta el intento y no culpa a la contrasena', async () => {
    respuestas.login = () => json(500, { status: 500, error: 'Internal Server Error', message: 'Data not found exception' });
    const e = await ejecutar().catch((x) => x);
    expect(e).toMatchObject({ code: 'http', status: 500, paso: 'login' });
    expect(fallosGuardados()).toBe(1);
    expect(llamadas.length).toBe(1);
    const texto = D.textoError(e);
    expect(texto).toContain('No significa necesariamente que tu NIF o tu contraseña estén mal');
    expect(texto).toContain('lo contamos como uno');
    expect(texto).not.toContain('no seguimos intentándolo');
    expect(D.codigoInforme(e)).toBe('http');

    const e2 = await ejecutar().catch((x) => x);
    expect(fallosGuardados()).toBe(2);
    expect(D.textoError(e2)).toContain('no seguimos intentándolo');
    await expect(ejecutar()).rejects.toMatchObject({ code: 'agotado' });
    expect(llamadas.length).toBe(2);
  });

  // 17/11/2026 (quinta revision): 502 y 504 son la pasarela de Datadis sin respuesta del servicio,
  // como un timeout (que ya cuenta): la contrasena pudo comprobarse.
  it.each([502, 504])('un %i en el login (pasarela sin respuesta del servicio) cuenta el intento y no culpa a la contrasena', async (status) => {
    respuestas.login = () => json(status, 'Error');
    const e = await ejecutar().catch((x) => x);
    expect(e).toMatchObject({ code: 'http', status, paso: 'login', cuentaIntento: true });
    expect(fallosGuardados()).toBe(1);
    expect(D.textoError(e)).toContain('No significa necesariamente que tu NIF o tu contraseña estén mal');
    expect(D.textoError(e)).toContain('lo contamos como uno');
  });

  it.each([503, 429])('un error de login que no es 500 (%i: servicio no disponible o limite de frecuencia) no cuenta el intento', async (status) => {
    respuestas.login = () => json(status, 'Error');
    const e = await ejecutar().catch((x) => x);
    expect(e).toMatchObject({ code: 'http', status, paso: 'login' });
    expect(storage.has('lf_datadis_fallos')).toBe(false);
    expect(D.textoError(e)).toContain('Inténtalo más tarde');
  });

  it('un login correcto reinicia el contador de fallos', async () => {
    storage.set('lf_datadis_fallos', JSON.stringify({ n: 1, t: Date.now() }));
    await ejecutar();
    expect(storage.has('lf_datadis_fallos')).toBe(false);
  });

  it('el token se acepta tambien entre comillas o dentro de { token }', async () => {
    respuestas.login = () => json(200, '"aaaa.bbbb.cccc"');
    expect((await ejecutar({ conPotencia: false })).ok).toBe(true);
    D = cargarModulo();
    respuestas.login = () => json(200, { token: 'aaaa.bbbb.cccc' });
    expect((await ejecutar({ conPotencia: false })).ok).toBe(true);
    for (const l of llamadas.filter((x) => !x.url.includes('login'))) expect(l.init.headers.Authorization).toBe('Bearer aaaa.bbbb.cccc');
  });

  it.each(['', 'null', { timeCurve: null }])('respuesta vacia (%j): se pide mes a mes', async (vacio) => {
    const rango = D.rangoUltimosDias(new Date());
    const todas = añoCompleto(rango);
    respuestas.consumo = (u) => {
      const q = new URL(u).searchParams;
      return q.get('startDate') === q.get('endDate') ? json(200, { timeCurve: todas.filter((f) => f.date.startsWith(q.get('startDate'))) }) : json(200, vacio);
    };
    expect((await ejecutar({ conPotencia: false })).dias).toBe(365);
  });

  it.each([
    [200, '<html><title>Mantenimiento</title></html>', 'parseo'],
    [200, { timeCurve: { unexpected: 'shape' } }, 'parseo'],
    [200, { message: 'Mantenimiento' }, 'parseo'],
    [400, { message: 'Fechas incorrectas' }, 'http']
  ])('no intenta rescatar mes a mes una respuesta inválida (%s, %j)', async (status, body, code) => {
    respuestas.consumo = () => json(status, body);
    const e = await ejecutar({ conPotencia: false }).catch((err) => err);
    expect(e.code).toBe(code);
    expect(D.textoError(e)).not.toMatch(/código 200|suministro nuevo|límite de Datadis/);
    expect(llamadas.filter((l) => l.url.includes('get-consumption-data'))).toHaveLength(1);
  });

  it('interrumpe el rescate si Datadis devuelve HTML en la primera petición mensual', async () => {
    respuestas.consumo = (u) => {
      const q = new URL(u).searchParams;
      return q.get('startDate') === q.get('endDate') ? json(200, '<html></html>') : json(500, 'Error interno');
    };
    await expect(ejecutar({ conPotencia: false })).rejects.toMatchObject({ code: 'parseo' });
    expect(llamadas.filter((l) => l.url.includes('get-consumption-data'))).toHaveLength(2);
  });

  it('el aviso de consulta repetida en texto plano tambien se reconoce', async () => {
    respuestas.consumo = () => json(500, 'Consulta repetida: espere 24h');
    await expect(ejecutar({ conPotencia: false })).rejects.toMatchObject({
      code: 'repeticion', paso: 'consumos', consultaRepetida: true
    });
  });

  it('credenciales rechazadas con 401 o 403 tambien cuentan como fallo de contraseña', async () => {
    respuestas.login = () => json(403, '');
    await expect(ejecutar()).rejects.toMatchObject({ code: 'credenciales' });
    expect(fallosGuardados()).toBe(1);
  });

  it('si la consulta del periodo falla con 500, pide mes a mes y se queda con lo que llegue', async () => {
    const rango = D.rangoUltimosDias(new Date());
    const todas = añoCompleto(rango);
    respuestas.consumo = (u) => {
      const q = new URL(u).searchParams;
      if (q.get('startDate') !== q.get('endDate')) return json(500, { message: 'Internal Server Error' });
      return json(200, { timeCurve: todas.filter((f) => f.date.startsWith(q.get('startDate'))) });
    };
    const progreso = [];
    const r = await ejecutar({
      conPotencia: false,
      onProgreso: (paso, consulta) => { if (paso === 'consumos-mes' && consulta) progreso.push(consulta); }
    });
    expect(r.ok).toBe(true);
    expect(r.dias).toBe(365);
    const consultas = llamadas.filter((l) => l.url.includes('get-consumption-data'));
    expect([1 + 14, 1 + 15]).toContain(consultas.length); // 12 o 13 meses del ano (segun dia de mes) + los 2 de margen
    // del mas reciente al mas antiguo
    expect(new URL(consultas[1].url).searchParams.get('startDate')).toBe(rango.finMes);
    expect(progreso).toEqual(consultas.slice(1).map((consulta, i) => ({
      mes: new URL(consulta.url).searchParams.get('startDate'), numero: i + 1, total: consultas.length - 1
    })));
  });

  it('si la consulta del periodo llega vacia tambien prueba mes a mes', async () => {
    const rango = D.rangoUltimosDias(new Date());
    const todas = añoCompleto(rango);
    respuestas.consumo = (u) => {
      const q = new URL(u).searchParams;
      return json(200, { timeCurve: q.get('startDate') === q.get('endDate') ? todas.filter((f) => f.date.startsWith(q.get('startDate'))) : [] });
    };
    const r = await ejecutar({ conPotencia: false });
    expect(r.dias).toBe(365);
  });

  // Caso real del 25/11/2026 (i-DE): 15 meses pedidos de una vez y solo llegaron 551 horas del
  // PRIMER mes de margen, con el suministro activo. La respuesta no estaba vacia, asi que no se
  // pedia mes a mes y la home decia "sin datos".
  describe('respuesta cortada por el final (solo llegan los primeros dias)', () => {
    const consultasConsumo = () => llamadas.filter((l) => l.url.includes('get-consumption-data'))
      .map((l) => { const q = new URL(l.url).searchParams; return `${q.get('startDate')}-${q.get('endDate')}`; });
    const hoy = new Date();
    const limite = ymd(new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - 8));
    /** El mes mas reciente que ya deberia estar publicado (acabo hace mas de 7 dias). */
    const sondaDe = (iniMes, finMes) => {
      let m = finMes;
      while (m >= iniMes) {
        const [y, mm] = m.split('/').map(Number);
        if (ymd(new Date(y, mm, 0)) <= limite) return m;
        m = mesAnterior(m);
      }
      return null;
    };
    /** Datadis de verdad: la consulta larga trae solo 551 horas del primer mes; cada mes suelto, completo. */
    const cortada = (todas, { mesSuelto } = {}) => (u) => {
      const q = new URL(u).searchParams;
      const ini = q.get('startDate');
      if (ini !== q.get('endDate')) return json(200, { timeCurve: todas.filter((f) => f.date.startsWith(ini)).slice(0, 551) });
      if (mesSuelto) { const r = mesSuelto(ini); if (r) return r; }
      return json(200, { timeCurve: todas.filter((f) => f.date.startsWith(ini)) });
    };

    it('home: comprueba el ultimo mes publicado, pide los demas uno a uno e importa el año', async () => {
      const rango = D.rangoUltimosDias(new Date());
      const desde = mesAnterior(mesAnterior(rango.iniMes));
      const todas = añoCompleto({ ...rango, iniYmd: `${desde}/01` });
      respuestas.consumo = cortada(todas);
      const pasos = [];
      const diagnostico = {};
      const r = await ejecutar({
        conPotencia: false, diagnostico,
        onProgreso: (paso, consulta) => { if (paso === 'consumos-final' && consulta) pasos.push(consulta); }
      });
      expect(r.ok).toBe(true);
      expect(r.dias).toBe(365);
      const c = consultasConsumo();
      const sonda = sondaDe(desde, rango.finMes);
      expect(c[0]).toBe(`${desde}-${rango.finMes}`);
      expect(c[1]).toBe(`${sonda}-${sonda}`); // primero solo el mes que ya deberia estar
      // todos los meses salvo el que si llego en la consulta larga, cada uno una sola vez
      expect(new Set(c.slice(1)).size).toBe(c.length - 1);
      expect(c.length - 1).toBe(mesesEntreTop(desde, rango.finMes) - 1);
      expect(c).not.toContain(`${desde}-${desde}`);
      expect(pasos.map((paso) => paso.mes)).toEqual(c.slice(1).map((consulta) => consulta.split('-')[0]));
      expect(pasos[0]).toEqual({ mes: sonda, numero: undefined, total: undefined });
      expect(pasos.at(-1)).toMatchObject({ numero: pasos.length, total: pasos.length });
      expect(diagnostico.mesesFinales.length).toBe(c.length - 1);
      expect(D.construirInforme(diagnostico, new D.DatadisError('otro'), 'x')).toContain('Últimos meses, uno a uno:');
    });

    it('home: si la sonda llega vacia, no se confirma el corte: una sola consulta mas y dice que datos llegaron', async () => {
      const rango = D.rangoUltimosDias(new Date());
      const desde = mesAnterior(mesAnterior(rango.iniMes));
      const todas = añoCompleto({ ...rango, iniYmd: `${desde}/01` });
      respuestas.consumo = cortada(todas, { mesSuelto: () => json(200, { timeCurve: [] }) });
      const e = await ejecutar({ conPotencia: false }).catch((x) => x);
      expect(e.code).toBe('sindatos');
      expect(consultasConsumo().length).toBe(2);
      const ultimo = todas.filter((f) => f.date.startsWith(desde)).slice(0, 551).at(-1).date;
      expect(e.detalle).toEqual({ hasta: ultimo });
      expect(D.textoError(e)).toContain(`hasta el ${ultimo.split('/').reverse().join('/')}`);
      expect(D.textoError(e)).toContain('No sabemos si faltan lecturas');
      expect(D.textoError(e)).toContain('impórtala como archivo CSV');
      // sin consumos previos, el mensaje de siempre
      expect(D.textoError(new D.DatadisError('sindatos'))).toContain('Puede ser un suministro nuevo');
    });

    it('home: un mes que Datadis no deja repetir en el rescate se avisa como no descargado', async () => {
      const rango = D.rangoUltimosDias(new Date());
      const desde = mesAnterior(mesAnterior(rango.iniMes));
      const todas = añoCompleto({ ...rango, iniYmd: `${desde}/01` });
      const sonda = sondaDe(desde, rango.finMes);
      const roto = mesAnterior(sonda);
      respuestas.consumo = cortada(todas, { mesSuelto: (m) => (m === roto ? json(429, '') : null) });
      const r = await ejecutar({ conPotencia: false });
      expect(r.ok).toBe(true);
      expect(r.warnings.join(' ')).toContain(`No hemos podido descargar ${D.etiquetaMes(roto)}`);
    });

    it('home: la sesion caduca a mitad del rescate: no pierde lo descargado y marca el resto como no descargado', async () => {
      const rango = D.rangoUltimosDias(new Date());
      const desde = mesAnterior(mesAnterior(rango.iniMes));
      const todas = añoCompleto({ ...rango, iniYmd: `${desde}/01` });
      const sonda = sondaDe(desde, rango.finMes);
      const roto = mesAnterior(mesAnterior(sonda));
      respuestas.consumo = cortada(todas, { mesSuelto: (m) => (m === roto ? json(401, '') : null) });
      const diagnostico = {};
      const r = await ejecutar({ conPotencia: false, diagnostico });
      expect(r.ok).toBe(true);
      const c = consultasConsumo();
      expect(c.at(-1)).toBe(`${roto}-${roto}`); // tras el fallo no se pide nada mas
      const aviso = r.warnings.find((w) => w.startsWith('No hemos podido descargar')) || '';
      expect(aviso).toContain(D.etiquetaMes(roto)); // el que fallo
      expect(aviso).toContain(D.etiquetaMes(mesAnterior(roto))); // y los que ya no se pidieron
      expect(aviso).not.toContain(D.etiquetaMes(sonda));
      expect(diagnostico.mesesFinales.some((x) => x.endsWith('sin pedir'))).toBe(true);
    });

    it('home: datos completos o solo los ultimos dias sin publicar NO disparan consultas de mas', async () => {
      await ejecutar({ conPotencia: false });
      expect(consultasConsumo().length).toBe(1);
      // faltan solo los ultimos 8 dias (retraso normal de la distribuidora): ningun mes entero por pedir
      D = cargarModulo();
      llamadas.length = 0;
      const rango = D.rangoUltimosDias(new Date());
      const reciente = añoCompleto(rango).filter((f) => f.date <= limite);
      respuestas.consumo = () => json(200, { timeCurve: reciente });
      await ejecutar({ conPotencia: false });
      expect(consultasConsumo().length).toBe(1);
    });

    it('solar: la misma respuesta cortada se rescata y simula los 12 meses', async () => {
      const r0 = D.rangoMesesCompletos(new Date());
      const desde = mesAnterior(mesAnterior(r0.iniMes));
      const finPrimerBloque = mesAnterior(mesAnterior(r0.finMes));
      const todas = mesesSolar({ iniMes: desde }, 0.3).concat(mesesSolar(r0, 0.3).filter((f) => f.date.slice(0, 7) > finPrimerBloque));
      respuestas.consumo = cortada(todas);
      const r = await ejecutar({ destino: 'solar', conPotencia: false, confirmar: vi.fn(async () => true) });
      expect(r.fichero.name).toBe('datadis-12-meses.csv');
      expect(consultasConsumo().length).toBe(1 + 13); // los 14 meses pedidos, salvo el que si llego
    });

    const conFecha = async (y, m, d, fn) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(y, m - 1, d, 12));
      try { await fn(); } finally { vi.useRealTimers(); }
    };

    it.each([401, 429])('home: sin filas en el periodo y sonda HTTP %s, conserva el fallo', async (status) => {
      await conFecha(2026, 11, 25, async () => {
        const rango = D.rangoUltimosDias(new Date());
        const desde = mesAnterior(mesAnterior(rango.iniMes));
        const todas = añoCompleto({ ...rango, iniYmd: `${desde}/01` });
        respuestas.consumo = cortada(todas, { mesSuelto: () => json(status, '') });
        const e = await ejecutar({ conPotencia: false }).catch((x) => x);
        expect(e).toMatchObject({ code: 'sindatos', detalle: { sinPedir: ['2026/10'] } });
        const msg = D.textoError(e);
        expect(msg).toContain('No hemos podido descargar octubre de 2026');
        expect(msg).not.toContain('solo tiene consumos');
        expect(msg).not.toContain('Puede ser un suministro nuevo');
        expect(consultasConsumo()).toHaveLength(2);
      });
    });

    it('home: sin filas en el periodo y error explicito de distribuidora en la sonda', async () => {
      await conFecha(2026, 11, 25, async () => {
        const rango = D.rangoUltimosDias(new Date());
        const desde = mesAnterior(mesAnterior(rango.iniMes));
        const todas = añoCompleto({ ...rango, iniYmd: `${desde}/01` });
        respuestas.consumo = cortada(todas, { mesSuelto: () => json(200, { timeCurve: [], distributorError: [{ distributorCode: SUM.distributorCode }] }) });
        const e = await ejecutar({ conPotencia: false }).catch((x) => x);
        expect(e).toMatchObject({ code: 'sindatos', detalle: { conErrorDistribuidora: ['2026/10'] } });
        expect(D.textoError(e)).toContain('fallo de tu distribuidora al descargar octubre de 2026');
        expect(consultasConsumo()).toHaveLength(2);
      });
    });

    const rangoSepOct = { iniYmd: '2026/09/30', finYmd: '2026/10/31', iniMes: '2026/09', finMes: '2026/10' };
    const rangoOct = { ...rangoSepOct, iniYmd: '2026/10/01', iniMes: '2026/10' };

    it.each(['home', 'solar'])('%s: el mes rescatado no puede duplicar un dia ya recibido de otro mes', async (destino) => {
      await conFecha(2026, 11, 25, async () => {
        const sep = diaDatadis('2026/09/30');
        const oct = añoCompleto(rangoOct);
        // 48 horas consecutivas del mismo dia si se concatena el trozo sin recortarlo.
        respuestas.consumo = (u) => json(200, { timeCurve: new URL(u).searchParams.get('startDate') === '2026/09' ? sep : [...sep, ...oct] });
        const r = await ejecutar({ destino, rango: rangoSepOct, conPotencia: false, confirmar: async () => true });
        expect(consultasConsumo()).toHaveLength(2);
        if (destino === 'home') expect(r.dias).toBe(32);
        else expect(r.fichero.name).toBe('datadis-2-meses.csv');
      });
    });

    it('home: una lectura negativa del ultimo mes no impide rescatarlo', async () => {
      await conFecha(2026, 11, 25, async () => {
        const sep = diaDatadis('2026/09/30');
        const oct = añoCompleto(rangoOct);
        respuestas.consumo = (u) => json(200, { timeCurve: new URL(u).searchParams.get('startDate') === '2026/09'
          ? [...sep, ...diaDatadis('2026/10/01', { kwh: -1 })] : oct });
        const r = await ejecutar({ rango: rangoSepOct, conPotencia: false });
        expect(r.dias).toBe(32);
        expect(consultasConsumo()).toHaveLength(2);
      });
    });

    it('cancelar en la sonda y reintentar: comparte descarga e informe de los meses rescatados', async () => {
      await conFecha(2026, 11, 25, async () => {
        const sep = diaDatadis('2026/09/30');
        const oct = añoCompleto(rangoOct);
        let soltar;
        const pendiente = new Promise((r) => { soltar = r; });
        let sonda;
        const enSonda = new Promise((r) => { sonda = r; });
        respuestas.consumo = async (u) => {
          if (new URL(u).searchParams.get('startDate') === '2026/09') return json(200, { timeCurve: sep });
          sonda();
          await pendiente;
          return json(200, { timeCurve: oct });
        };
        const ctrl = new AbortController();
        const primero = ejecutar({ rango: rangoSepOct, conPotencia: false, senal: ctrl.signal });
        await enSonda;
        ctrl.abort();
        const diagnostico = {};
        let segundoEnConsumos;
        const enConsumos = new Promise((r) => { segundoEnConsumos = r; });
        const segundo = ejecutar({ rango: rangoSepOct, conPotencia: false, diagnostico,
          onProgreso: (p) => { if (p === 'consumos') segundoEnConsumos(); } });
        await enConsumos;
        soltar();
        await expect(primero).rejects.toMatchObject({ code: 'cancelado' });
        expect((await segundo).dias).toBe(32);
        expect(consultasConsumo()).toHaveLength(2);
        expect(diagnostico.mesesFinales).toEqual(['2026/10 745 filas']);
      });
    });

    it.each([[2026, 11, 1, '2026/09'], [2026, 11, 8, '2026/10'], [2026, 11, 9, '2026/10'], [2026, 12, 31, '2026/11'], [2026, 1, 1, '2025/11']])(
      'fecha local %i/%i/%i: sonda %s y sin peticiones con ocho dias de retraso', async (y, m, d, sonda) => {
        await conFecha(y, m, d, async () => {
          const rango = D.rangoUltimosDias(new Date());
          const desde = mesAnterior(mesAnterior(rango.iniMes));
          const todas = añoCompleto({ ...rango, iniYmd: `${desde}/01` });
          respuestas.consumo = cortada(todas);
          expect((await ejecutar({ conPotencia: false })).dias).toBe(365);
          expect(consultasConsumo()[1]).toBe(`${sonda}-${sonda}`);
          expect(new Set(consultasConsumo()).size).toBe(consultasConsumo().length);
          D = cargarModulo();
          llamadas.length = 0;
          const hasta = ymd(new Date(y, m - 1, d - 8));
          respuestas.consumo = () => json(200, { timeCurve: todas.filter((f) => f.date <= hasta) });
          expect((await ejecutar({ conPotencia: false })).ok).toBe(true);
          expect(consultasConsumo()).toHaveLength(1);
        });
      });
  });

  it.each(['home', 'solar'])('%s: el error explícito de un mes no se trata como falta de historial', async (destino) => {
    const rango = { iniYmd: '2026/09/01', finYmd: '2026/10/31', iniMes: '2026/09', finMes: '2026/10' };
    const octubre = añoCompleto({ ...rango, iniYmd: '2026/10/01' });
    respuestas.consumo = (u) => {
      const q = new URL(u).searchParams;
      if (q.get('startDate') !== q.get('endDate')) return json(500, 'Error interno');
      if (q.get('startDate') === rango.finMes) return json(200, { timeCurve: octubre });
      return json(200, { timeCurve: [], distributorError: [{ distributorCode: '2', errorCode: '10' }] });
    };
    const resultado = await ejecutar({ rango, destino, confirmar: async () => true }).catch((e) => e);
    const mensaje = 'fallo de tu distribuidora al descargar septiembre de 2026';
    if (destino === 'home') {
      expect(resultado).toMatchObject({ ok: true, dias: 31 });
      expect(resultado.warnings.join(' ')).toContain(mensaje);
      expect(resultado.warnings.join(' ')).not.toContain('Puede ser un suministro reciente');
    } else {
      expect(resultado.code).toBe('solar');
      expect(D.textoError(resultado)).toContain(mensaje);
    }
  });

  it('si fallan el periodo y todos los meses, devuelve el error original', async () => {
    respuestas.consumo = () => json(500, { message: 'Internal Server Error' });
    await expect(ejecutar({ conPotencia: false })).rejects.toMatchObject({ code: 'http', paso: 'consumos' });
  });

  it('una consulta repetida (429) no dispara las consultas mes a mes', async () => {
    respuestas.consumo = () => json(429, '');
    await expect(ejecutar({ conPotencia: false })).rejects.toMatchObject({ code: 'repeticion' });
    expect(llamadas.filter((l) => l.url.includes('get-consumption-data')).length).toBe(1);
  });

  it('usuario bloqueado: lo distingue y explica como desbloquearlo', async () => {
    respuestas.login = () => json(500, { message: 'User blocked' });
    await expect(ejecutar()).rejects.toMatchObject({ code: 'bloqueado' });
    expect(D.textoError({ code: 'bloqueado' })).toContain('¿Has olvidado tu contraseña?');
    expect(storage.has('lf_datadis_fallos')).toBe(false);
  });

  it.each([
    ['consumos', 'Consulta ya realizada en las últimas 24 horas', true],
    ['consumos', 'Too many requests', false],
    ['consumos', 'You have already exceeded the request limit', false],
    ['suministros', 'Consulta ya realizada en las últimas 24 horas', false]
  ])('HTTP 429 en %s (%s): explica las 24 horas solo si confirma una consulta repetida de consumos', async (paso, aviso, repetida) => {
    respuestas[paso === 'consumos' ? 'consumo' : 'supplies'] = () => json(429, { message: aviso });
    const error = await ejecutar().catch((e) => e);
    expect(error.code).toBe('repeticion');
    expect(D.textoError(error).includes('24 horas')).toBe(repetida);
  });

  // 17/11/2026 (auditoria externa): un login que se corta con la peticion ya enviada (timeout de
  // 30 s o el usuario cancela) pudo llegar a Datadis y contar para su bloqueo de 3 intentos.
  const loginColgado = () => vi.fn(async (url, init = {}) => {
    llamadas.push({ url: String(url), init });
    return new Promise((_, rechazar) => {
      init.signal.addEventListener('abort', () => rechazar(new DOMException('aborted', 'AbortError')), { once: true });
    });
  });

  it('timeout del login: cuenta el intento, lo explica y a los 2 se detiene', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      vi.stubGlobal('fetch', loginColgado());
      const p = ejecutar().catch((x) => x);
      await vi.advanceTimersByTimeAsync(30000);
      const e = await p;
      expect(e).toMatchObject({ code: 'timeout', paso: 'login', cuentaIntento: true });
      expect(fallosGuardados()).toBe(1);
      expect(D.textoError(e)).toContain('lo contamos como un intento');
      expect(D.textoError(e)).not.toContain('no seguimos intentándolo');

      const p2 = ejecutar().catch((x) => x);
      await vi.advanceTimersByTimeAsync(30000);
      const e2 = await p2;
      expect(fallosGuardados()).toBe(2);
      expect(D.textoError(e2)).toContain('Ya he entrado bien en datadis.es');
      await expect(ejecutar()).rejects.toMatchObject({ code: 'agotado' });
      expect(llamadas).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancelar con el login ya enviado cuenta el intento', async () => {
    vi.stubGlobal('fetch', loginColgado());
    const ctrl = new AbortController();
    const p = ejecutar({ senal: ctrl.signal }).catch((x) => x);
    await new Promise((r) => setTimeout(r, 0));
    expect(llamadas).toHaveLength(1);
    ctrl.abort();
    expect(await p).toMatchObject({ code: 'cancelado' });
    expect(fallosGuardados()).toBe(1);
  });

  it('cancelar antes de que salga el login no cuenta el intento ni llama a Datadis', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(ejecutar({ senal: ctrl.signal })).rejects.toMatchObject({ code: 'cancelado' });
    expect(llamadas).toHaveLength(0);
    expect(storage.has('lf_datadis_fallos')).toBe(false);
  });

  // 17/11/2026 (segunda revision): si llegan las cabeceras y falla leer el cuerpo, el login llego
  // a Datadis; antes salia como 'red' y no contaba.
  it('conexion cortada leyendo la respuesta del login: cuenta el intento y no habla de "conectar"', async () => {
    respuestas.login = () => ({ ok: false, status: 500, text: async () => { throw new TypeError('network error'); } });
    const e = await ejecutar().catch((x) => x);
    expect(e).toMatchObject({ code: 'red', paso: 'login', cuentaIntento: true, respuestaRecibida: true });
    expect(fallosGuardados()).toBe(1);
    expect(D.textoError(e)).toContain('lo contamos como un intento');
    expect(D.textoError(e)).not.toContain('No hemos podido conectar');
  });

  it('al reabrir el modal con los intentos agotados no afirma que la contrasena estuviera mal', () => {
    // Pueden haberse agotado por timeouts o por un 500 desconocido, no solo por credenciales.
    expect(sourceDatadis).toContain("vistaFormulario(fallosIniciales >= MAX_FALLOS_LOGIN ? textoError({ code: 'agotado' }) : '')");
    expect(D.textoError({ code: 'agotado' })).not.toContain('incorrectos');
  });

  it('el timeout de una consulta posterior al login no cuenta como intento de login', () => {
    expect(D.textoError(new D.DatadisError('timeout'))).not.toContain('lo contamos como un intento');
  });

  // 17/11/2026 (tercera revision): fetch no distingue un corte antes de enviar de uno despues de
  // que Datadis compruebe la contrasena, asi que un error de red en el login cuenta. Solo no cuenta
  // si el navegador sabe que esta sin conexion.
  it('error de red en el login con conexion: cuenta el intento y lo explica', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    vi.stubGlobal('navigator', { onLine: true });
    const e = await ejecutar().catch((x) => x);
    expect(e).toMatchObject({ code: 'red', paso: 'login', cuentaIntento: true });
    expect(fallosGuardados()).toBe(1);
    expect(D.textoError(e)).toContain('Se ha cortado la conexión con Datadis al iniciar sesión');
    expect(D.textoError(e)).toContain('lo contamos como un intento');
  });

  it('sin conexion al enviar (navigator.onLine false): no llama a Datadis ni cuenta el intento', async () => {
    const f = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    vi.stubGlobal('fetch', f);
    vi.stubGlobal('navigator', { onLine: false });
    const e = await ejecutar().catch((x) => x);
    expect(e).toMatchObject({ code: 'red' });
    expect(e.cuentaIntento).toBeFalsy();
    expect(f).not.toHaveBeenCalled();
    expect(storage.has('lf_datadis_fallos')).toBe(false);
    expect(D.textoError(e)).toContain('No hemos podido conectar');
  });

  // 17/11/2026 (cuarta revision): onLine se mira al ENVIAR. Si la conexion cae despues de que
  // salga el login, Datadis pudo contarlo aunque al fallar el navegador ya este sin conexion.
  it('la conexion se cae con el login ya enviado: cuenta el intento aunque onLine ya sea false', async () => {
    const nav = { onLine: true };
    vi.stubGlobal('navigator', nav);
    vi.stubGlobal('fetch', vi.fn(async () => { nav.onLine = false; throw new TypeError('Failed to fetch'); }));
    const e = await ejecutar().catch((x) => x);
    expect(e).toMatchObject({ code: 'red', paso: 'login', cuentaIntento: true });
    expect(fallosGuardados()).toBe(1);
  });

  it('el aviso de intentos agotados no afirma que fallaran: pudieron ser cortes o timeouts', () => {
    const t = D.textoError({ code: 'agotado' });
    expect(t).toContain('dos intentos de inicio de sesión que no se han completado');
    expect(t).not.toContain('fallidos');
  });

  it('sin suministros y sin consumos devuelven errores propios', async () => {
    respuestas.supplies = () => json(200, []);
    await expect(ejecutar()).rejects.toMatchObject({ code: 'sinsuministros' });

    respuestas.supplies = () => json(200, [SUM]);
    respuestas.consumo = () => json(200, { timeCurve: [] });
    await expect(ejecutar({ conPotencia: false })).rejects.toMatchObject({ code: 'sindatos' });
  });

  it('varios suministros: pregunta cual y consulta el elegido', async () => {
    const otro = { ...SUM, cups: 'ES9999999999999999ZZ', distributorCode: '3' };
    respuestas.supplies = () => json(200, [SUM, otro]);
    const elegir = vi.fn(async (lista) => lista[1]);
    await ejecutar({ elegirSuministro: elegir });
    expect(elegir).toHaveBeenCalledTimes(1);
    const consumo = llamadas.find((l) => l.url.includes('get-consumption-data'));
    expect(new URL(consumo.url).searchParams.get('cups')).toBe(otro.cups);
    expect(new URL(consumo.url).searchParams.get('distributorCode')).toBe('3');
  });

  it('enlaza la política de privacidad en el informe de Datadis', async () => {
    respuestas.supplies = () => json(200, []);
    const dom = new JSDOM('<button id="btnImportarDatadis">Datadis</button>');
    const w = dom.window;
    w.LF = { procesarCSVConsumos: global.window.LF.procesarCSVConsumos, mostrarPreviewCSV: vi.fn() };
    try {
      new Function('window', 'document', sourceDatadis)(w, w.document);
      w.LF.initDatadisImport();
      w.document.getElementById('btnImportarDatadis').click();
      w.document.getElementById('lfDdNif').value = '12345678Z';
      w.document.getElementById('lfDdClave').value = CLAVE;
      w.document.getElementById('lfDdForm').dispatchEvent(new w.Event('submit', { cancelable: true }));
      await vi.waitFor(() => expect(w.document.getElementById('lfDdInformeEnviar')).not.toBeNull());
      const report = w.document.getElementById('lfDdInformeEnviar').closest('.lf-dd-informe');
      const link = report.querySelector('a[href="/privacidad.html"]');
      expect(link?.textContent).toBe('política de privacidad');
      expect(link.target).toBe('_blank');
      expect(w.document.getElementById('lfDdOtroPeriodo')).toBeNull();
      expect(report.querySelector('textarea').value).toContain('Meses solicitados a Datadis: (no se llegó a consultar el consumo)');
    } finally {
      w.close();
    }
  });

  it.each([
    ['home', 'distribuidora'], ['solar', 'distribuidora'],
    ['home', 'repeticion'], ['solar', 'repeticion'],
    ['home', 'baja'], ['solar', 'baja']
  ])('modal %s: recupera un fallo de tipo %s al enviar un periodo distinto', async (destino, motivo) => {
    const solar = destino === 'solar';
    const boton = solar ? 'bvImportarDatadis' : 'btnImportarDatadis';
    const idCsv = solar ? 'bv-file' : 'csvConsumoInput';
    const periodoAnual = solar ? '2025/12/01 a 2026/11/30' : '2025/12/02 a 2026/12/01';
    const mesesAnuales = solar ? '2025/10 a 2026/11' : '2025/10 a 2026/12';
    const baja = motivo === 'baja';
    const anio = baja ? '2025' : '2026';
    const extraSolar = destino === 'solar' ? '<button id="upload-csv-btn">CSV</button>' : '';
    const dom = new JSDOM(`<button id="${boton}">Datadis</button>${extraSolar}<input type="file" id="${idCsv}">`);
    const w = dom.window;
    const buscar = (selector) => w.document.querySelector(selector);
    w.LF = {
      csvUtils: global.window.LF.csvUtils,
      procesarCSVConsumos: global.window.LF.procesarCSVConsumos,
      mostrarPreviewCSV: vi.fn()
    };
    w.BVSim = { importarFichero: vi.fn(async () => true) };
    const respuestaError = { timeCurve: [], distributorError: [{
      distributorCode: '5', distributorName: 'UFD', errorCode: '10', errorDescription: 'Error interno distribuidora'
    }] };
    respuestas.supplies = () => json(200, [{
      ...SUM, distributorCode: '5', distributor: 'UFD', pointType: 4, validDateTo: baja ? '2025/11/30' : ''
    }]);
    respuestas.consumo = motivo === 'repeticion'
      ? () => json(429, { message: 'Consulta ya realizada en las últimas 24 horas' })
      : () => json(200, respuestaError);

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 2, 12));
    try {
      new Function('window', 'document', sourceDatadis)(w, w.document);
      w.LF.initDatadisImport();
      buscar(`#${boton}`).click();
      buscar('#lfDdNif').value = '12345678Z';
      buscar('#lfDdClave').value = CLAVE;
      buscar('#lfDdEnviar').click();
      const modal = buscar('.lf-dd-modal');
      expect(modal.classList.contains('lf-dd-consulta')).toBe(true);
      await vi.waitFor(() => expect(buscar('#lfDdOtroPeriodo')).not.toBeNull());
      expect(buscar('.lf-dd-modal')).toBe(modal);
      expect(modal.classList.contains('lf-dd-consulta')).toBe(true);
      const botonOtro = buscar('#lfDdOtroPeriodo');
      expect(buscar('.lf-dd-error a').href).toBe('https://areaprivada.ufd.es/login');
      expect(buscar('#lfDdCargarCsv').textContent).toBe('Cargar mi CSV');
      expect(w.document.activeElement.id).toBe('lfDdError');
      if (motivo === 'distribuidora') {
        const informe = buscar('#lfDdInforme').value;
        const cuerpoCorreo = new URL(buscar('#lfDdInformeEnviar').href).searchParams.get('body');
        expect(informe).toContain(`Periodo elegido: ${periodoAnual} (últimos 12 meses)`);
        expect(informe).toContain(`Meses solicitados a Datadis: ${mesesAnuales}`);
        expect(cuerpoCorreo).toContain('Errores de distribuidora: 5 · UFD · 10 · Error interno distribuidora');
      } else {
        expect(buscar('#lfDdInforme')).toBeNull();
      }

      const peticionesAntes = llamadas.length;
      botonOtro.click();
      const desde = buscar('#lfDdDesde');
      const hasta = buscar('#lfDdHasta');
      expect(buscar('#lfDdFechas').hidden).toBe(false);
      expect(w.document.activeElement).toBe(desde);
      expect(desde.value).toBe(`${anio}-08-01`);
      expect(hasta.value).toBe(`${anio}-10-31`);
      expect(buscar('#lfDdNif').value).toBe('12345678Z');
      expect(buscar('#lfDdClave').value).toBe('');
      desde.value = `${anio}-09-01`;
      botonOtro.click();
      expect(desde.value).toBe(`${anio}-09-01`);
      expect(llamadas).toHaveLength(peticionesAntes);

      const { rango } = D.rangoPersonalizado(desde.value, hasta.value);
      respuestas.consumo = () => json(200, { timeCurve: añoCompleto(rango, { surplus: 0.3 }) });
      buscar('#lfDdPotencia').checked = false;
      buscar('#lfDdClave').value = CLAVE;
      buscar('#lfDdEnviar').click();
      const aplicado = solar ? w.BVSim.importarFichero : w.LF.mostrarPreviewCSV;
      await vi.waitFor(() => expect(aplicado).toHaveBeenCalledOnce());
      const consultas = llamadas.filter((l) => l.url.includes('get-consumption-data'));
      expect(consultas.map((l) => {
        const q = new URL(l.url).searchParams;
        return `${q.get('startDate')} a ${q.get('endDate')}`;
      })).toEqual([...(baja ? [] : [mesesAnuales]), `${anio}/09 a ${anio}/10`]);
      if (solar) {
        expect((await aplicado.mock.calls[0][0].text()).split('\r\n')[0]).toContain('Energia_vertida_kWh');
      } else {
        expect(aplicado.mock.calls[0][0]).toMatchObject({ ok: true, dias: 61 });
      }
    } finally {
      vi.useRealTimers();
      w.close();
    }
  });

  it.each(['2', '5'])('el modal elige la segunda fila aunque el CUPS sea idéntico (distribuidora %s)', async (distributorCode) => {
    const otro = { ...SUM, distributorCode, pointType: 1, address: 'Segunda dirección' };
    respuestas.supplies = () => json(200, [SUM, otro]);
    const dom = new JSDOM('<button id="btnImportarDatadis">Datadis</button>');
    const w = dom.window;
    w.LF = { procesarCSVConsumos: global.window.LF.procesarCSVConsumos, mostrarPreviewCSV: vi.fn() };
    try {
      new Function('window', 'document', sourceDatadis)(w, w.document);
      w.LF.initDatadisImport();
      const buscar = (s) => w.document.querySelector(s);
      buscar('#btnImportarDatadis').click();
      buscar('#lfDdNif').value = '12345678Z';
      buscar('#lfDdClave').value = CLAVE;
      buscar('#lfDdForm').dispatchEvent(new w.Event('submit', { cancelable: true }));
      await vi.waitFor(() => expect(buscar('#lfDdSuministro')).not.toBeNull());
      const selector = buscar('#lfDdSuministro');
      selector.selectedIndex = 1;
      selector.dispatchEvent(new w.Event('change'));
      expect(buscar('#lfDdSuministroInfo').textContent).toContain(otro.address);
      expect(selector.outerHTML).not.toContain(SUM.cups);
      buscar('#lfDdElegir').click();
      await vi.waitFor(() => expect(w.LF.mostrarPreviewCSV).toHaveBeenCalledOnce());
      const consumo = llamadas.find((l) => l.url.includes('get-consumption-data'));
      const q = new URL(consumo.url).searchParams;
      expect(q.get('distributorCode')).toBe(distributorCode);
      expect(q.get('pointType')).toBe('1');
    } finally {
      dom.window.close();
    }
  });

  it.each([
    ['misma cuenta y lista reordenada', '12.345.678-z', true, 2],
    ['otra cuenta', '00000000T', true, 0],
    ['suministro retirado de la lista', '12345678Z', false, 0]
  ])('al cambiar las fechas, el selector elige bien la opción inicial (%s)', async (_caso, documento, disponible, indice) => {
    const elegido = { ...SUM, pointType: 1, address: 'Dirección elegida' };
    const tercero = { ...SUM, distributorCode: '5', address: 'Tercera dirección' };
    respuestas.supplies = () => json(200, [SUM, elegido, tercero]);
    respuestas.consumo = () => json(200, { timeCurve: [], distributorError: [{
      distributorCode: '2', distributorName: 'e-distribución', errorCode: '10', errorDescription: 'Error interno'
    }] });
    const dom = new JSDOM('<button id="btnImportarDatadis">Datadis</button>');
    const w = dom.window;
    w.LF = { procesarCSVConsumos: global.window.LF.procesarCSVConsumos, mostrarPreviewCSV: vi.fn() };
    const buscar = (selector) => w.document.querySelector(selector);
    const enviar = (nif) => {
      buscar('#lfDdNif').value = nif;
      buscar('#lfDdClave').value = CLAVE;
      buscar('#lfDdEnviar').click();
    };
    try {
      new Function('window', 'document', sourceDatadis)(w, w.document);
      w.LF.initDatadisImport();
      buscar('#btnImportarDatadis').click();
      enviar('12345678Z');
      await vi.waitFor(() => expect(buscar('#lfDdSuministro')).not.toBeNull());
      buscar('#lfDdSuministro').selectedIndex = 1;
      buscar('#lfDdElegir').click();
      await vi.waitFor(() => expect(buscar('#lfDdOtroPeriodo')).not.toBeNull());
      buscar('#lfDdOtroPeriodo').click();
      respuestas.supplies = () => json(200, [tercero, SUM, ...(disponible ? [elegido] : [])]);
      enviar(documento);
      await vi.waitFor(() => expect(buscar('#lfDdSuministro')).not.toBeNull());
      expect(buscar('#lfDdSuministro').selectedIndex).toBe(indice);
      expect(buscar('#lfDdSuministroInfo').textContent).toContain(indice === 2 ? elegido.address : tercero.address);
      expect(llamadas.filter((l) => l.url.includes('get-consumption-data'))).toHaveLength(1);
    } finally {
      buscar('.lf-dd-modal .modal-x')?.click();
      w.close();
    }
  });

  it('la caché separa dos tipos de punto del mismo CUPS y distribuidora', async () => {
    respuestas.supplies = () => json(200, [SUM, { ...SUM, pointType: '1' }]);
    for (const indice of [0, 1, 0]) {
      await ejecutar({ elegirSuministro: async (l) => l[indice], conPotencia: false });
    }
    const tipos = llamadas.filter((l) => l.url.includes('get-consumption-data'))
      .map((l) => new URL(l.url).searchParams.get('pointType'));
    expect(tipos).toEqual(['5', '1']);
  });

  it('NIF con la letra mal: no llama a Datadis ni gasta intento', async () => {
    await expect(ejecutar({ nif: '12345678A' })).rejects.toMatchObject({ code: 'documento', detalle: 'letra' });
    expect(llamadas.length).toBe(0);
    expect(fallosGuardados()).toBe(0);
    expect(D.textoError({ code: 'documento', detalle: 'letra' })).toContain('no has gastado ningún intento');
  });

  it('envia el documento normalizado aunque se escriba en minusculas y con guion', async () => {
    await ejecutar({ nif: '12345678-z' });
    expect(llamadas[0].init.body.startsWith('username=12345678Z&')).toBe(true);
  });

  it('con el almacenamiento bloqueado el contador sigue funcionando en memoria', async () => {
    const roto = () => { throw new Error('SecurityError'); };
    vi.stubGlobal('localStorage', { getItem: roto, setItem: roto, removeItem: roto });
    respuestas.login = () => json(500, { message: 'Bad credentials' });
    await expect(ejecutar()).rejects.toMatchObject({ code: 'credenciales' });
    expect(D.textoError({ code: 'credenciales' })).toContain('Te queda un intento');
    await expect(ejecutar()).rejects.toMatchObject({ code: 'credenciales' });
    expect(D.textoError({ code: 'credenciales' })).toContain('no seguimos intentándolo');
  });

  it('si solo falla la escritura (getItem funciona y devuelve null) tampoco vuelve a 0', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('QuotaExceeded'); }, removeItem: () => {} });
    respuestas.login = () => json(500, { message: 'Bad credentials' });
    await expect(ejecutar()).rejects.toMatchObject({ code: 'credenciales' });
    await expect(ejecutar()).rejects.toMatchObject({ code: 'credenciales' });
    expect(D.textoError({ code: 'credenciales' })).toContain('no seguimos intentándolo');
  });

  it('un contador viejo que no se pudo borrar no sobrevive a un login correcto', async () => {
    storage.set('lf_datadis_fallos', JSON.stringify({ n: 1, t: Date.now() - 1000 }));
    vi.stubGlobal('localStorage', {
      getItem: almacen.getItem,
      setItem: () => { throw new Error('QuotaExceeded'); },
      removeItem: () => { throw new Error('SecurityError'); }
    });
    await ejecutar(); // login correcto: reinicio que no se puede escribir
    respuestas.login = () => json(500, { message: 'Bad credentials' });
    await expect(ejecutar()).rejects.toMatchObject({ code: 'credenciales' });
    // Con el dato viejo contado serian 2 (agotado); debe ser 1
    expect(D.textoError({ code: 'credenciales' })).toContain('Te queda un intento');
  });

  it('vuelve a leer el contador justo antes del login: si otra pestana ya agoto los intentos, no envia nada', async () => {
    // Web Locks: este login espera turno mientras la otra pestana termina el suyo
    vi.stubGlobal('navigator', { locks: { request: async (_nombre, fn) => { await Promise.resolve(); return fn(); } } });
    const peticion = {
      nif: '12345678Z', clave: 'x', conPotencia: false,
      senal: new AbortController().signal, onProgreso: () => {}, elegirSuministro: async (l) => l[0]
    };
    const promesa = D.importar(peticion);
    // otra pestana registra el segundo fallo mientras esta espera turno
    storage.set('lf_datadis_fallos', JSON.stringify({ n: 2, t: Date.now() }));
    await expect(promesa).rejects.toMatchObject({ code: 'agotado' });
    expect(llamadas.length).toBe(0);
    expect(D.textoError({ code: 'agotado' })).toContain('otra pestaña');
  });

  it('serializa el login entre pestanas con Web Locks y nunca lo repite si ya empezo', async () => {
    const nombres = [];
    vi.stubGlobal('navigator', { locks: { request: async (nombre, fn) => { nombres.push(nombre); return fn(); } } });
    await ejecutar();
    expect(nombres).toEqual(['lf-datadis-login']);

    // El login empieza dentro del bloqueo y falla con un error inesperado: no se reintenta fuera
    llamadas = [];
    respuestas.login = () => { throw new TypeError('rotura inesperada'); };
    await expect(ejecutar()).rejects.toBeTruthy();
    expect(llamadas.filter((l) => l.url.includes('login')).length).toBe(1);

    // El API de bloqueos falla ANTES de empezar: se hace el login una sola vez, sin el
    llamadas = [];
    respuestas.login = () => json(200, 'aaaa.bbbb.cccc');
    vi.stubGlobal('navigator', { locks: { request: async () => { throw new Error('locks no disponible'); } } });
    await ejecutar();
    expect(llamadas.filter((l) => l.url.includes('login')).length).toBe(1);
  });

  it('suelta la contrasena nada mas usarla en el login', async () => {
    const peticion = {
      nif: '12345678Z', clave: 'secreta', conPotencia: false,
      senal: new AbortController().signal, onProgreso: () => {}, elegirSuministro: async (l) => l[0]
    };
    const promesa = D.importar(peticion);
    expect(peticion.clave).toBe('');
    await promesa;
    expect(llamadas[0].init.body).toContain('password=secreta');
  });

  it('el contador de fallos caduca a las 24 horas', () => {
    storage.set('lf_datadis_fallos', JSON.stringify({ n: 2, t: Date.now() - 25 * 60 * 60 * 1000 }));
    expect(D.textoError({ code: 'credenciales' })).toContain('Te queda un intento');
    expect(storage.has('lf_datadis_fallos')).toBe(false);
    storage.set('lf_datadis_fallos', JSON.stringify({ n: 2, t: Date.now() - 60 * 1000 }));
    expect(D.textoError({ code: 'credenciales' })).toContain('no seguimos intentándolo');
  });

  it('cancelar durante la descarga NO aborta la consulta de consumos: termina y queda en memoria', async () => {
    const ctrl = new AbortController();
    let senalConsumo = null;
    const original = global.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      if (String(url).includes('get-consumption-data')) {
        senalConsumo = init.signal;
        ctrl.abort(); // el usuario cancela mientras Datadis prepara la respuesta
      }
      return original(url, init);
    }));
    await expect(ejecutar({ senal: ctrl.signal, conPotencia: false })).rejects.toMatchObject({ code: 'cancelado' });
    expect(senalConsumo.aborted).toBe(false);

    // Segundo intento en la misma pagina: no vuelve a pedir los consumos (Datadis lo rechazaria 24 h)
    vi.stubGlobal('fetch', original);
    const r = await ejecutar({ conPotencia: false });
    expect(r.ok).toBe(true);
    expect(llamadas.filter((l) => l.url.includes('get-consumption-data')).length).toBe(1);
  });

  it('un 500 genérico al pedir consumos no presume que se haya repetido la consulta', async () => {
    respuestas.consumo = () => json(500, { message: 'Internal Server Error' });
    const e = await ejecutar({ conPotencia: false }).catch((x) => x);
    expect(e).toMatchObject({ code: 'http', paso: 'consumos' });
    expect(D.textoError(e)).toContain('código 500');
    expect(D.textoError(e)).not.toContain('24 horas');
  });

  it('cancelar la eleccion de suministro aborta sin descargar consumos', async () => {
    respuestas.supplies = () => json(200, [SUM, { ...SUM, cups: 'ES2' }]);
    await expect(ejecutar({ elegirSuministro: async () => null })).rejects.toMatchObject({ code: 'cancelado' });
    expect(llamadas.some((l) => l.url.includes('get-consumption-data'))).toBe(false);
  });

  // ---- Home: otro periodo ----
  it('home con otro periodo: pide los meses que lo cubren y solo usa sus dias', async () => {
    const hoy = new Date();
    const fin = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - 1);
    const ini = new Date(fin.getFullYear(), fin.getMonth(), fin.getDate() - 44);
    const isoF = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const { rango } = D.rangoPersonalizado(isoF(ini), isoF(fin));
    const r = await ejecutar({ rango, conPotencia: false });
    expect(r.ok).toBe(true);
    expect(r.dias).toBe(45);
    const q = new URL(llamadas.find((l) => l.url.includes('get-consumption-data')).url).searchParams;
    expect(q.get('startDate')).toBe(rango.iniMes);
    expect(q.get('endDate')).toBe(rango.finMes);
  });

  it('home: excedentes solo en dias FUERA del periodo elegido no crean la columna de excedentes', async () => {
    const rango = { iniYmd: '2026/09/15', finYmd: '2026/10/14', iniMes: '2026/09', finMes: '2026/10' };
    const filas = [];
    for (let d = new Date(2026, 8, 1); d <= new Date(2026, 9, 31); d.setDate(d.getDate() + 1)) {
      const f = ymd(d);
      filas.push(...diaDatadis(f, { tipo: tipoDia(f), surplus: f <= '2026/09/14' ? 0.4 : null }));
    }
    respuestas.consumo = () => json(200, { timeCurve: filas });
    const r = await ejecutar({ rango, conPotencia: false });
    expect(textoCsv.split('\r\n')[0]).not.toContain('Energia_vertida_kWh');
    expect(r.warnings.join(' ')).not.toContain('Datadis no envió el dato de excedentes');
  });

  /** Meses entre dos 'YYYY/MM', ambos incluidos. */
  const mesesEntre = (a, b) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7)) + 1;
  /** Ultimo dia del mes anterior a 'YYYY/MM', como 'YYYY/MM/DD'. */
  const finMesAnterior = (mes) => { const d = new Date(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)) - 1, 0); return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`; };

  it('home, ultimos 12 meses con el mes en curso sin excedentes publicados: analiza los 365 dias hasta el ultimo dia publicado', async () => {
    const rango = D.rangoUltimosDias(new Date());
    const desde = mesAnterior(rango.iniMes);
    respuestas.consumo = () => json(200, { timeCurve: mesesConGeneracion(desde, mesesEntre(desde, rango.finMes), true) });
    const r = await ejecutar({ conPotencia: false });
    const fin = finMesAnterior(rango.finMes);
    const avisos = r.warnings.join('\n');
    expect(avisos).toContain(`excedentes posteriores al ${fin.slice(8)}/${fin.slice(5, 7)}/${fin.slice(0, 4)}`);
    expect(avisos).not.toContain('todavía no ha publicado (o no ha enviado)');
    expect(r.dias).toBe(365);
    expect(textoCsv.split(/\r?\n/).filter(Boolean).at(-1).split(';')[1]).toBe(`${fin.slice(8)}/${fin.slice(5, 7)}/${fin.slice(0, 4)}`);
  });

  it('home, periodo elegido a mano con el ultimo mes sin publicar: NO se mueve y se avisa', async () => {
    const rango = D.rangoUltimosDias(new Date());
    respuestas.consumo = () => json(200, { timeCurve: mesesConGeneracion(rango.iniMes, mesesEntre(rango.iniMes, rango.finMes), true) });
    const r = await ejecutar({ rango, conPotencia: false });
    const avisos = r.warnings.join('\n');
    expect(avisos).toContain(`todavía no ha publicado (o no ha enviado) los excedentes de ${D.etiquetaMes(rango.finMes)}`);
    expect(avisos).not.toContain('excedentes posteriores al');
  });

  it('home, ultimos 12 meses sin historial suficiente para moverse: no se mueve y se avisa', async () => {
    const rango = D.rangoUltimosDias(new Date());
    const filas = mesesConGeneracion(rango.iniMes, mesesEntre(rango.iniMes, rango.finMes), true).filter((f) => f.date >= rango.iniYmd);
    respuestas.consumo = () => json(200, { timeCurve: filas });
    const r = await ejecutar({ conPotencia: false });
    const avisos = r.warnings.join('\n');
    expect(avisos).toContain(`todavía no ha publicado (o no ha enviado) los excedentes de ${D.etiquetaMes(rango.finMes)}`);
    expect(avisos).not.toContain('excedentes posteriores al');
  });

  it('home, ultimos 12 meses con todo publicado: el periodo no cambia', async () => {
    const rango = D.rangoUltimosDias(new Date());
    const desde = mesAnterior(rango.iniMes);
    respuestas.consumo = () => json(200, { timeCurve: mesesConGeneracion(desde, mesesEntre(desde, rango.finMes), false) });
    const r = await ejecutar({ conPotencia: false });
    expect(r.warnings.join('\n')).not.toContain('excedentes posteriores al');
    const fin = rango.finYmd;
    expect(textoCsv.split(/\r?\n/).filter(Boolean).at(-1).split(';')[1]).toBe(`${fin.slice(8)}/${fin.slice(5, 7)}/${fin.slice(0, 4)}`);
  });

  it('home: si faltan excedentes de algunos meses lo dice expresamente', async () => {
    const rango = D.rangoUltimosDias(new Date());
    respuestas.consumo = () => json(200, { timeCurve: añoCompleto(rango).map((f) => ({ ...f, surplusEnergyKWh: f.date.slice(5, 7) === '07' ? null : 0.2 })) });
    const r = await ejecutar({ conPotencia: false });
    expect(r.warnings.join('\n')).toMatch(/todavía no ha publicado \(o no ha enviado\) los excedentes de julio de \d{4}/);
  });

  it.each([[1, 'hora'], [2, 'horas']])('home: avisa de %s %s de excedentes sin dato dentro del periodo', async (nulos, unidad) => {
    const rango = { iniYmd: '2026/09/30', finYmd: '2026/10/02', iniMes: '2026/09', finMes: '2026/10' };
    const diaConVertido = diaDatadis('2026/10/01', { kwh: 0, surplus: 0.2 }).map((f, i) =>
      i < nulos ? { ...f, surplusEnergyKWh: null } : f);
    const timeCurve = [
      ...diaDatadis(rango.iniYmd), // Septiembre está entero sin dato dentro de la selección: tiene su propio aviso.
      ...diaConVertido,
      ...diaDatadis(rango.finYmd, { surplus: 0 }),
      ...diaDatadis('2026/10/03') // Este día queda fuera del periodo elegido.
    ];
    respuestas.consumo = () => json(200, { timeCurve });
    const r = await ejecutar({ rango, conPotencia: false });
    expect(r.tieneExcedentes).toBe(true);
    expect(r.warnings.join(' ')).toContain(`En ${nulos} ${unidad} Datadis no envió el dato de excedentes y se han tomado como 0 kWh`);
    expect(r.warnings.join(' ')).toContain('excedentes de septiembre de 2026');
  });

  // ---- Simulador solar ----
  describe('destino solar', () => {
    const rangoSolar = () => D.rangoMesesCompletos(new Date());
    const ejecutarSolar = (extra = {}) => ejecutar({ destino: 'solar', conPotencia: false, confirmar: vi.fn(async () => true), ...extra });
    const contrato = (campos) => () => json(200, { contract: [{ contractedPowerkW: [4.6, 4.6], ...campos }] });

    it('pide los 12 meses completos (mas dos antes, por si los ultimos no estan publicados) y SIEMPRE el contrato', async () => {
      respuestas.consumo = () => json(200, { timeCurve: mesesSolar(rangoSolar(), 0.3) });
      await ejecutarSolar();
      const q = new URL(llamadas.find((l) => l.url.includes('get-consumption-data')).url).searchParams;
      const [y, m] = rangoSolar().iniMes.split('/').map(Number);
      const antes = new Date(y, m - 3, 1);
      expect(q.get('startDate')).toBe(`${antes.getFullYear()}/${pad(antes.getMonth() + 1)}`);
      expect(q.get('endDate')).toBe(rangoSolar().finMes);
      expect(llamadas.some((l) => l.url.includes('get-contract-detail'))).toBe(true);
    });

    // Periodo elegido a mano: los 4 ultimos meses naturales cerrados, desde el dia 1 hasta el ultimo.
    const rangoCuatroMeses = () => {
      const [y, m] = rangoSolar().finMes.split('/').map(Number);
      const ini = new Date(y, m - 4, 1);
      const fin = new Date(y, m, 0);
      const isoF = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      return D.rangoPersonalizado(isoF(ini), isoF(fin)).rango;
    };

    it('otro periodo: pide exactamente ese periodo (sin meses de margen) y rellena solo esos meses', async () => {
      respuestas.contract = contrato({ selfConsumptionTypeDesc: 'Con excedentes y compensación Individual - Consumo' });
      const rango = rangoCuatroMeses();
      respuestas.consumo = () => json(200, { timeCurve: mesesSolar(rango, 0.3) });
      const r = await ejecutarSolar({ rango });
      const q = new URL(llamadas.find((l) => l.url.includes('get-consumption-data')).url).searchParams;
      expect(q.get('startDate')).toBe(rango.iniMes);
      expect(q.get('endDate')).toBe(rango.finMes);
      expect(r.destino).toBe('solar');
      expect(r.fichero.name).toBe('datadis-4-meses.csv');
      expect((await r.fichero.text()).split('\r\n')[0]).toContain('Energia_vertida_kWh');
      expect(r.avisos.join('\n')).not.toContain('se simulan los 12 meses anteriores');
    });

    it('otro periodo con el ultimo mes sin excedentes publicados: NO se desplaza el periodo y se pregunta', async () => {
      respuestas.contract = contrato({ selfConsumptionTypeDesc: 'Con excedentes y compensación Individual - Consumo' });
      const rango = rangoCuatroMeses();
      respuestas.consumo = () => json(200, { timeCurve: mesesSolar(rango, (mes) => (mes === rango.finMes ? null : 0.3)) });
      const confirmar = vi.fn(async () => true);
      const r = await ejecutarSolar({ rango, confirmar });
      const q = new URL(llamadas.find((l) => l.url.includes('get-consumption-data')).url).searchParams;
      expect(q.get('startDate')).toBe(rango.iniMes);
      expect(q.get('endDate')).toBe(rango.finMes);
      expect(confirmar).toHaveBeenCalledTimes(1);
      expect(r.fichero.name).toBe('datadis-4-meses.csv');
      expect(r.avisos.join('\n')).not.toContain('se simulan los 12 meses anteriores');
    });

    it('con excedentes completos: CSV con la columna de excedentes y sin confirmar nada', async () => {
      respuestas.contract = contrato({ selfConsumptionTypeDesc: 'Con excedentes y compensación Individual - Consumo' });
      respuestas.consumo = () => json(200, { timeCurve: mesesSolar(rangoSolar(), 0.3) });
      const confirmar = vi.fn(async () => true);
      const r = await ejecutarSolar({ confirmar });
      expect(r.destino).toBe('solar');
      const csv = await r.fichero.text();
      expect(csv.split('\r\n')[0]).toContain('Energia_vertida_kWh');
      expect(csv).not.toContain(SUM.cups);
      expect(confirmar).not.toHaveBeenCalled();
      expect(r.avisos[0]).toMatch(/^Datos de Datadis: \w+ de \d{4} a \w+ de \d{4}\.$/);

      const solar = { LF: { csvUtils: global.window.LF.csvUtils }, BVSim: {} };
      new Function('window', fs.readFileSync(path.resolve(__dirname, '../js/bv/bv-import.js'), 'utf8'))(solar);
      const importado = await solar.BVSim.importFile(Object.assign(r.fichero, { _content: csv }), 'Península');
      expect(importado.ok, importado.error).toBe(true);
      expect(importado.meta.hasExcedenteColumn).toBe(true);
    });

    it('contrato con excedentes y Datadis sin excedentes: BLOQUEA (nunca ranking a 0)', async () => {
      respuestas.contract = contrato({ selfConsumptionTypeDesc: 'Con excedentes y compensación Individual - Consumo' });
      respuestas.consumo = () => json(200, { timeCurve: mesesSolar(rangoSolar(), null) });
      const e = await ejecutarSolar().catch((x) => x);
      expect(e).toMatchObject({ code: 'solar' });
      expect(D.textoError(e)).toContain('ni un kWh vertido en todo el periodo');
    });

    it('un mes de sol entero sin excedentes: BLOQUEA y nombra el mes', async () => {
      respuestas.consumo = () => json(200, { timeCurve: mesesSolar(rangoSolar(), (mes) => (mes.endsWith('/07') ? null : 0.3)) });
      const e = await ejecutarSolar().catch((x) => x);
      expect(e).toMatchObject({ code: 'solar' });
      expect(D.textoError(e)).toMatch(/no ha publicado \(o no ha enviado\) los excedentes de julio de \d{4}/);
    });

    it('solo un mes de invierno sin excedentes: pregunta y, si se confirma, lo importa a 0 diciendolo', async () => {
      respuestas.consumo = () => json(200, { timeCurve: mesesSolar(rangoSolar(), (mes) => (mes.endsWith('/12') ? null : 0.3)) });
      const confirmar = vi.fn(async () => true);
      const r = await ejecutarSolar({ confirmar });
      expect(confirmar.mock.calls[0][0]).toMatch(/diciembre de \d{4}/);
      expect(confirmar.mock.calls[0][1]).toBe('Importar con esos meses a 0');
      expect(r.avisos.join(' ')).toMatch(/Importado con 0 kWh vertidos en diciembre de \d{4}, como has confirmado/);
    });

    it('distribuidora que no envia el cero (noches en null): importa sin preguntar y lo explica', async () => {
      const filas = mesesSolar(rangoSolar(), 0.3).map((f) => {
        const h = Number(f.time.slice(0, 2));
        return h >= 11 && h <= 16 ? f : { ...f, surplusEnergyKWh: null };
      });
      respuestas.consumo = () => json(200, { timeCurve: filas });
      const confirmar = vi.fn(async () => true);
      const r = await ejecutarSolar({ confirmar });
      expect(confirmar).not.toHaveBeenCalled();
      expect(r.avisos.join(' ')).toContain('no envió el dato de excedentes y se han tomado como 0 kWh');
    });

    it('falta el ultimo mes entero: BLOQUEA (no se aceptan 11 de 12)', async () => {
      const ultimo = rangoSolar().finMes;
      respuestas.consumo = () => json(200, { timeCurve: mesesSolar(rangoSolar(), 0.3).filter((f) => !f.date.startsWith(ultimo)) });
      const e = await ejecutarSolar().catch((x) => x);
      expect(e).toMatchObject({ code: 'solar' });
      expect(D.textoError(e)).toContain(`${D.etiquetaMes(ultimo)} (0 %)`);
    });

    it('faltan dias en medio del año: BLOQUEA con la cobertura del mes', async () => {
      const mes = rangoSolar().iniMes;
      const medio = new Date(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)) - 1 + 6, 1);
      const mesMedio = `${medio.getFullYear()}/${pad(medio.getMonth() + 1)}`;
      respuestas.consumo = () => json(200, { timeCurve: mesesSolar(rangoSolar(), 0.3).filter((f) => !(f.date.startsWith(mesMedio) && Number(f.date.slice(8)) <= 3)) });
      const e = await ejecutarSolar().catch((x) => x);
      expect(e).toMatchObject({ code: 'solar' });
      expect(D.textoError(e)).toContain(D.etiquetaMes(mesMedio));
      expect(D.textoError(e)).toContain('infravaloraría tu consumo');
    });

    it.each([-0.5, 10001])('no cuenta para el 98 %% los consumos que descarta el CSV (%s kWh)', async (kwh) => {
      const rango = { iniYmd: '2026/09/01', finYmd: '2026/10/31', iniMes: '2026/09', finMes: '2026/10' };
      const timeCurve = añoCompleto(rango, { surplus: 0.2 }).map((f) =>
        f.date >= '2026/10/11' && f.date <= '2026/10/13' ? { ...f, consumptionKWh: kwh } : f);
      respuestas.consumo = () => json(200, { timeCurve });
      const e = await ejecutarSolar({ rango }).catch((err) => err);
      expect(e.code).toBe('solar');
      expect(D.textoError(e)).toContain('octubre de 2026 (90 %)');
    });

    it('distribuidora que rechaza el primer mes del contrato: mes a mes, y ese mes queda fuera avisando', async () => {
      const r0 = rangoSolar();
      const todas = mesesSolar(r0, 0.3);
      respuestas.consumo = (u) => {
        const q = new URL(u).searchParams;
        if (q.get('startDate') !== q.get('endDate') || q.get('startDate') === r0.iniMes) return json(500, { message: 'Internal Server Error' });
        return json(200, { timeCurve: todas.filter((f) => f.date.startsWith(q.get('startDate'))) });
      };
      const r = await ejecutarSolar();
      expect(r.fichero.name).toBe('datadis-11-meses.csv');
      expect(r.avisos.join(' ')).toContain('se simulan 11 meses');
    });

    it('tope de tiempo en el mes a mes: NO simula un ano incompleto ni lo presenta como suministro reciente', async () => {
      let reloj = Date.now();
      const espia = vi.spyOn(Date, 'now').mockImplementation(() => reloj);
      try {
        const desde = mesAnterior(mesAnterior(rangoSolar().iniMes));
        const todas = mesesConGeneracion(desde, mesesEntreTop(desde, rangoSolar().finMes), false);
        respuestas.contract = contrato({ selfConsumptionTypeCode: '41' });
        respuestas.consumo = (u) => {
          const q = new URL(u).searchParams;
          if (q.get('startDate') !== q.get('endDate')) return json(500, { message: 'Internal Server Error' });
          reloj += 70000; // cada mes, 70 s: al sexto se agotan los 6 min
          return json(200, { timeCurve: todas.filter((x) => x.date.startsWith(q.get('startDate'))) });
        };
        const e = await ejecutarSolar().catch((x) => x);
        expect(e.code).toBe('solar');
        expect(D.textoError(e)).toContain('No hemos podido descargar');
        expect(D.textoError(e)).toContain('No simulamos un año incompleto por un retraso de Datadis');
      } finally {
        espia.mockRestore();
      }
    });

    it('mes a mes: un mes con tiempo agotado o consulta repetida cuenta como no descargado; un 500 no (primer mes de contrato)', async () => {
      const desde = mesAnterior(mesAnterior(rangoSolar().iniMes));
      const todas = mesesConGeneracion(desde, mesesEntreTop(desde, rangoSolar().finMes), false);
      const primero = rangoSolar().iniMes;
      respuestas.contract = contrato({ selfConsumptionTypeCode: '41' });
      // a) el primer mes del ano da 429 (repetida): no se simula y se dice por que
      respuestas.consumo = (u) => {
        const q = new URL(u).searchParams;
        if (q.get('startDate') !== q.get('endDate')) return json(500, { message: 'Internal Server Error' });
        if (q.get('startDate') === primero) return json(429, 'Too many requests');
        return json(200, { timeCurve: todas.filter((x) => x.date.startsWith(q.get('startDate'))) });
      };
      let e = await ejecutarSolar().catch((x) => x);
      expect(e.code).toBe('solar');
      expect(D.textoError(e)).toContain(`No hemos podido descargar ${D.etiquetaMes(primero)}`);
      // b) ese mes (y los anteriores) dan 500, como el primer mes de un contrato: se omiten como de antes del alta
      D = cargarModulo();
      respuestas.consumo = (u) => {
        const q = new URL(u).searchParams;
        if (q.get('startDate') !== q.get('endDate')) return json(500, { message: 'Internal Server Error' });
        if (q.get('startDate') <= primero) return json(500, { message: 'Internal Server Error' });
        return json(200, { timeCurve: todas.filter((x) => x.date.startsWith(q.get('startDate'))) });
      };
      e = await ejecutarSolar().catch((x) => x);
      expect(e.code).toBeUndefined();
      expect(e.fichero.name).toBe('datadis-11-meses.csv');
    });

    it('ultimo mes cerrado sin excedentes publicados: simula los 12 meses anteriores y lo dice', async () => {
      const pedido = (() => { const [y, m] = rangoSolar().iniMes.split('/').map(Number); const d = new Date(y, m - 2, 1); return `${d.getFullYear()}/${pad(d.getMonth() + 1)}`; })();
      respuestas.contract = contrato({ selfConsumptionTypeCode: '43' });
      respuestas.consumo = () => json(200, { timeCurve: mesesConGeneracion(pedido, 13, true) });
      const confirmar = vi.fn(async () => true);
      const r = await ejecutarSolar({ confirmar });
      expect(confirmar).not.toHaveBeenCalled();
      expect(r.fichero.name).toBe('datadis-12-meses.csv');
      expect(r.avisos.join(' ')).toContain(`aún no ha publicado los excedentes de ${D.etiquetaMes(rangoSolar().finMes)}`);
      const csv = await r.fichero.text();
      expect(csv.split('\r\n')[1]).toContain(`01/${pedido.slice(5)}/${pedido.slice(0, 4)}`);
      expect(csv).not.toContain(`/${rangoSolar().finMes.slice(5)}/${rangoSolar().finMes.slice(0, 4)};`);
    });

    it('los DOS ultimos meses cerrados sin excedentes publicados: simula los 12 que terminan en el ultimo publicado', async () => {
      const desde = mesAnterior(mesAnterior(rangoSolar().iniMes));
      const n = mesesEntreTop(desde, rangoSolar().finMes);
      const filas = mesesConGeneracion(desde, n, true);
      const penultimo = mesAnterior(rangoSolar().finMes);
      const sinPublicar = filas.map((f) => (f.date.startsWith(penultimo)
        ? { ...f, surplusEnergyKWh: 0, generationEnergyKWh: null, selfConsumptionEnergyKWh: null } : f));
      respuestas.contract = contrato({ selfConsumptionTypeCode: '43' });
      respuestas.consumo = () => json(200, { timeCurve: sinPublicar });
      const confirmar = vi.fn(async () => true);
      const r = await ejecutarSolar({ confirmar });
      expect(confirmar).not.toHaveBeenCalled();
      expect(r.fichero.name).toBe('datadis-12-meses.csv');
      expect(r.avisos.join(' ')).toContain(`aún no ha publicado los excedentes de ${D.etiquetaMes(penultimo)} y ${D.etiquetaMes(rangoSolar().finMes)}`);
      const csv = await r.fichero.text();
      expect(csv.split('\r\n')[1]).toContain(`01/${desde.slice(5)}/${desde.slice(0, 4)}`);
      expect(csv).not.toContain(`/${penultimo.slice(5)}/${penultimo.slice(0, 4)};`);
    });

    it('con todos los meses publicados usa los 12 ultimos (el mes extra no entra)', async () => {
      const pedido = (() => { const [y, m] = rangoSolar().iniMes.split('/').map(Number); const d = new Date(y, m - 2, 1); return `${d.getFullYear()}/${pad(d.getMonth() + 1)}`; })();
      respuestas.consumo = () => json(200, { timeCurve: mesesConGeneracion(pedido, 13, false) });
      const r = await ejecutarSolar();
      expect(r.avisos.join(' ')).not.toContain('aún no ha publicado');
      const csv = await r.fichero.text();
      const ini = rangoSolar().iniMes;
      expect(csv.split('\r\n')[1]).toContain(`01/${ini.slice(5)}/${ini.slice(0, 4)}`);
    });

    it('suministro dado de baja antes del periodo: no pide consumos y lo explica', async () => {
      respuestas.supplies = () => json(200, [{ ...SUM, validDateTo: '2025/07/02' }]);
      const e = await ejecutarSolar().catch((x) => x);
      expect(e.code).toBe('baja');
      expect(llamadas.some((l) => l.url.includes('get-consumption-data'))).toBe(false);
      expect(D.textoError(e)).toBe('El periodo elegido empieza después de la baja del suministro, el 02/07/2025.');
    });

    it('suministro reciente (sin los primeros meses): importa los que hay y lo dice', async () => {
      const r0 = rangoSolar();
      const inicio = new Date(Number(r0.iniMes.slice(0, 4)), Number(r0.iniMes.slice(5, 7)) - 1 + 3, 1);
      const desde = `${inicio.getFullYear()}/${pad(inicio.getMonth() + 1)}/01`;
      respuestas.consumo = () => json(200, { timeCurve: mesesSolar(r0, 0.3).filter((f) => f.date >= desde) });
      const r = await ejecutarSolar();
      expect(r.fichero.name).toBe('datadis-9-meses.csv');
      expect(r.avisos.join(' ')).toContain('se simulan 9 meses');
      const csv = await r.fichero.text();
      const [y, m] = desde.split('/');
      expect(csv.split('\r\n')[1]).toContain(`01/${m}/${y}`);
    });

    it('autoconsumo sin excedentes: importa el consumo con excedentes a 0 sin preguntar', async () => {
      respuestas.contract = contrato({ selfConsumptionTypeDesc: 'Sin Excedentes Individual – Consumo' });
      respuestas.consumo = () => json(200, { timeCurve: mesesSolar(rangoSolar(), null) });
      const confirmar = vi.fn(async () => true);
      const r = await ejecutarSolar({ confirmar });
      expect(await r.fichero.text()).not.toContain('Energia_vertida_kWh');
      expect(confirmar).not.toHaveBeenCalled();
      expect(r.avisos.join(' ')).toContain('autoconsumo sin excedentes');
    });

    it('sin autoconsumo: importa solo el consumo', async () => {
      respuestas.contract = contrato({ selfConsumptionTypeCode: '00' });
      respuestas.consumo = () => json(200, { timeCurve: mesesSolar(rangoSolar(), null) });
      const r = await ejecutarSolar();
      expect(await r.fichero.text()).not.toContain('Energia_vertida_kWh');
      expect(r.avisos.join(' ')).toContain('no tiene autoconsumo');
    });

    it('contrato no disponible y sin excedentes: PREGUNTA; si no confirma, no importa', async () => {
      respuestas.contract = () => json(500, { message: 'Error interno distribuidora' });
      respuestas.consumo = () => json(200, { timeCurve: mesesSolar(rangoSolar(), null) });
      const confirmar = vi.fn(async () => false);
      await expect(ejecutarSolar({ confirmar })).rejects.toMatchObject({ code: 'cancelado' });
      expect(confirmar).toHaveBeenCalledTimes(1);
      expect(confirmar.mock.calls[0][1]).toBe('No vierto excedentes: importar solo el consumo');
    });

    it('contrato con excedentes y 0 kWh todo el año: pregunta antes de importar ceros', async () => {
      respuestas.contract = contrato({ selfConsumptionTypeDesc: 'Con excedentes y compensación Individual - Consumo' });
      respuestas.consumo = () => json(200, { timeCurve: mesesSolar(rangoSolar(), 0) });
      const confirmar = vi.fn(async () => true);
      const r = await ejecutarSolar({ confirmar });
      expect(confirmar.mock.calls[0][1]).toBe('Importar con excedentes a 0');
      expect(await r.fichero.text()).toContain('Energia_vertida_kWh');
    });

    it('un mes a 0 kWh entre meses que vierten: pregunta nombrando el mes; si no confirma, no importa', async () => {
      respuestas.contract = contrato({ selfConsumptionTypeDesc: 'Con excedentes y compensación Individual - Consumo' });
      const filas = mesesSolar(rangoSolar(), (_mes, i) => (i === 9 ? 0 : 0.3));
      respuestas.consumo = () => json(200, { timeCurve: filas });
      const confirmar = vi.fn(async () => false);
      await expect(ejecutarSolar({ confirmar })).rejects.toMatchObject({ code: 'cancelado' });
      const mesCero = D.evaluarExcedentes(filas, rangoSolar()).mesesACero[0];
      expect(confirmar.mock.calls[0][0]).toContain(D.etiquetaMes(mesCero));
      expect(confirmar.mock.calls[0][1]).toBe('Importar con esos meses a 0');
    });

    it('la potencia del contrato solo se devuelve si se pide', async () => {
      respuestas.consumo = () => json(200, { timeCurve: mesesSolar(rangoSolar(), 0.3) });
      expect((await ejecutarSolar({ conPotencia: false })).potencias).toBeNull();
      D = cargarModulo();
      expect((await ejecutarSolar({ conPotencia: true })).potencias).toEqual({ p1: 3.45, p2: 3.45 });
    });
  });
});

// ---- Contratos estaticos (privacidad, carga, CSP) ----
describe('contratos estaticos de lf-datadis.js', () => {
  const root = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

  it('selector de suministros: descripcion completa bajo el select (en movil se corta) y opciones legibles en ambos temas', () => {
    expect(sourceDatadis).toContain('<p id="lfDdSuministroInfo" class="lf-dd-suministro-info">');
    expect(sourceDatadis).toContain('aria-describedby="lfDdSuministroInfo"');
    expect(sourceDatadis).toMatch(/selector\.addEventListener\('change'[\s\S]{0,200}lfDdSuministroInfo'\)\.textContent = describir\(s\)/);
    const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
    // Sin fondo propio, web en oscuro + sistema en claro = lista nativa blanco sobre blanco.
    expect(css).toMatch(/\.lf-dd-modal select option\{ color:var\(--text\); background-color:var\(--bg1\); \}/);
    expect(css).toMatch(/\.lf-dd-suministro-info\{[^}]*overflow-wrap:anywhere/);
  });

  it('los botones de importar vienen en el HTML (sin salto al arrancar; medido 30/10/2026: hasta 0,29 de CLS en 769-1180 px cuando los creaba el JS)', () => {
    const home = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const solarHtml = fs.readFileSync(path.join(root, 'comparador-tarifas-solares.html'), 'utf8');
    // Home: Factura -> CSV -> Datadis -> PVPC, dentro de .actions-center
    const centro = home.slice(home.indexOf('<div class="actions-center">'), home.indexOf('<div class="actions-right">'));
    const orden = ['id="btnSubirFactura"', 'id="btnSubirCSV"', 'id="btnImportarDatadis"', 'id="btnPVPCInfo"'].map((s) => centro.indexOf(s));
    expect(orden.every((i) => i > -1)).toBe(true);
    expect([...orden].sort((a, b) => a - b)).toEqual(orden);
    // Solar: justo despues de "Seleccionar archivo CSV"
    expect(solarHtml).toMatch(/id="upload-csv-btn">[\s\S]{0,400}<button type="button" class="btn lf-dd-solar-btn" id="bvImportarDatadis"/);
    // y si su modulo no los conecta, se ocultan (nunca un boton que no hace nada)
    const app = fs.readFileSync(path.join(root, 'js/lf-app.js'), 'utf8');
    expect(app).toContain("ocultarSiInerte('btnSubirCSV')");
    expect(app).toContain("ocultarSiInerte('btnImportarDatadis')");
    const bvUi = fs.readFileSync(path.join(root, 'js/bv/bv-ui.js'), 'utf8');
    expect(bvUi).toMatch(/typeof window\.LF\?\.initDatadisImport !== 'function'[\s\S]{0,200}botonDatadis\.hidden = true/);
  });

  it('initDatadisImport conecta el boton del HTML sin crear otro, y lo oculta si no puede funcionar', () => {
    const boton = (id) => ({ id, hidden: false, dataset: {}, clicks: 0, addEventListener(t) { if (t === 'click') this.clicks++; } });
    const montar = (els, extra) => {
      const doc = { readyState: 'complete', getElementById: (id) => els[id] || null, querySelector: (q) => (q === '.actions-center' ? { appendChild() { throw new Error('no debe crear'); } } : null), createElement() { throw new Error('no debe crear'); } };
      const win = { ...global.window, LF: { ...global.window.LF, ...extra.LF }, BVSim: extra.BVSim };
      new Function('window', 'document', sourceDatadis)(win, doc);
      win.LF.initDatadisImport();
      win.LF.initDatadisImport(); // una segunda llamada no duplica el listener
      return els;
    };
    // home conectada
    let els = montar({ btnImportarDatadis: boton('btnImportarDatadis') }, { LF: {} });
    expect(els.btnImportarDatadis).toMatchObject({ hidden: false, clicks: 1, dataset: { lfListo: '1' } });
    // home sin el importador de CSV: oculto
    els = montar({ btnImportarDatadis: boton('btnImportarDatadis') }, { LF: { procesarCSVConsumos: undefined } });
    expect(els.btnImportarDatadis.hidden).toBe(true);
    // solar conectada / sin BVSim
    els = montar({ 'upload-csv-btn': boton('upload-csv-btn'), bvImportarDatadis: boton('bvImportarDatadis') }, { LF: {}, BVSim: { importarFichero() {} } });
    expect(els.bvImportarDatadis).toMatchObject({ hidden: false, dataset: { lfListo: '1' } });
    expect(els.bvImportarDatadis.clicks).toBe(1);
    els = montar({ 'upload-csv-btn': boton('upload-csv-btn'), bvImportarDatadis: boton('bvImportarDatadis') }, { LF: {} });
    expect(els.bvImportarDatadis.hidden).toBe(true);
  });

  it('analitica: al terminar bien, el evento que ya se enviaba lleva la etiqueta datadis-import (no se suma ningun envio)', () => {
    const imp = fs.readFileSync(path.join(root, 'js/lf-csv-import.js'), 'utf8');
    expect(imp).toMatch(/if \(resultado\.formato === 'Datadis'\) \{\s*trackCsvEvent\('datadis-import', \[\s*'home',\s*'aplicado',/);
    expect(imp).toMatch(/\} else \{\s*trackCsvEvent\('csv-import-aplicado'/);
    const bvUi = fs.readFileSync(path.join(root, 'js/bv/bv-ui.js'), 'utf8');
    expect(bvUi).toMatch(/if \(opciones\.origen === 'datadis'\) \{\s*trackBvEvent\('datadis-import', \['solar', 'completado', conExcedentes\]/);
    expect(bvUi).toMatch(/\} else \{[\s\S]{0,200}trackBvEvent\('csv-import-completado'/);
    expect(sourceDatadis).toContain("importarFichero(r.fichero, { avisos, origen: 'datadis' })");
    // los segmentos son solo categorias cerradas: nada derivado de la cuenta o del suministro
    const llamadaHome = imp.slice(imp.indexOf("trackCsvEvent('datadis-import'"), imp.indexOf("trackCsvEvent('datadis-import'") + 400);
    // Todos los segmentos son literales de listas cerradas ('pvpc-periodo' es una categoria fija,
    // no el periodo del usuario): ni fechas, ni kWh, ni nada de la cuenta o del suministro.
    expect(llamadaHome).toMatch(/\[\s*'home',\s*'aplicado',\s*debeAplicarExcedentes \? 'consumos-excedentes' : 'consumos',\s*window\.LF\.pvpcPeriodoCSV \? 'pvpc-periodo' : 'pvpc-reciente'\s*\]/);
  });

  it('informe de fallo: enlace de envio legible (no hereda el color de enlace sobre fondo de boton) y sin analitica', () => {
    const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
    expect(sourceDatadis).toContain('<a id="lfDdInformeEnviar" class="btn lf-dd-informe-enviar"');
    expect(css).toMatch(/\.lf-dd-box a\.lf-dd-informe-enviar\{ color:var\(--text\);/);
    expect(sourceDatadis).not.toMatch(/__LF_trackDetail|__LF_track\b|goatcounter/i);
  });

  it('la vista previa de la home no habla de "este mismo archivo" cuando los datos vienen de Datadis', () => {
    const imp = fs.readFileSync(path.join(root, 'js/lf-csv-import.js'), 'utf8');
    expect(imp).toMatch(/resultado\.formato === 'Datadis'\s*\?\s*'💡 Para la simulación mes a mes, el <a href="\/comparador-tarifas-solares\.html"[^']*también importa desde Datadis/);
  });

  it('no persiste datos personales ni los manda a analitica o a la consola', () => {
    expect(sourceDatadis).not.toMatch(/sessionStorage\.|indexedDB|document\.cookie/);
    expect(sourceDatadis).not.toMatch(/\bconsole\./);
    expect(sourceDatadis).not.toMatch(/__LF_trackDetail|goatcounter|trackCsvEvent|sendBeacon/i);
    // localStorage solo para el contador de fallos de login ({ n, t }), nunca credenciales ni datos
    const usos = sourceDatadis.match(/localStorage\.\w+\(([^)]*)\)/g) || [];
    expect(usos.length).toBeGreaterThan(0);
    for (const u of usos) expect(u).toContain('FALLOS_KEY');
    expect(sourceDatadis).toContain('JSON.stringify({ n, t: ahora })');
    // La referencia local a la contrasena se suelta al terminar el login, pase lo que pase
    expect(sourceDatadis).toMatch(/finally \{\s*claveLogin = '';\s*\}/);
  });

  it('tracking.js no escucha clics ni cambios dentro del modal de Datadis', () => {
    const tracking = fs.readFileSync(path.join(root, 'js/tracking.js'), 'utf8');
    for (const evento of ['click', 'change']) {
      const i = tracking.indexOf(`document.addEventListener('${evento}', function(e) {`);
      expect(i, `listener global de ${evento}`).toBeGreaterThan(-1);
      expect(tracking.slice(i, i + 400)).toContain(".closest('#modalFactura, .lf-dd-modal')");
    }
    expect(sourceDatadis).toContain("'modal-content card lf-dd-modal'");
  });

  it('los portales externos son enlaces y las consultas se envían a Datadis', () => {
    const urls = sourceDatadis.match(/https?:\/\/[a-z0-9.-]+/gi) || [];
    for (const u of urls) expect(['https://datadis.es', 'http://www.w3.org', 'https://www.edistribucion.com',
      'https://areaprivada.ufd.es', 'https://www.i-de.es']).toContain(u);
    expect(sourceDatadis.match(/\bfetch\([^,]+/g)).toEqual(['fetch(url']);
    expect(sourceDatadis.match(/\bawait peticion\(([^\n]+)/g)).toEqual([
      "await peticion(BASE + '/nikola-auth/tokens/login', {",
      "await peticion(BASE + ruta + (qs ? '?' + qs : ''), {"
    ]);
  });

  it('index.html: se carga con defer despues de lf-csv-import.js y la CSP admite datadis.es', () => {
    const scripts = [...html.matchAll(/<script src="([^"]+)"[^>]*>/g)].map((m) => ({ src: m[1].split('?')[0], tag: m[0] }));
    const iCsv = scripts.findIndex((s) => s.src === 'js/lf-csv-import.js');
    const iDd = scripts.findIndex((s) => s.src === 'js/lf-datadis.js');
    expect(iDd).toBeGreaterThan(iCsv);
    expect(scripts[iDd].tag).toMatch(/\bdefer\b/);
    expect(scripts[iDd].tag).not.toMatch(/\basync\b/);
    const connect = html.match(/connect-src ([^;]*);/)[1].trim().split(/\s+/);
    expect(connect).toEqual(["'self'", 'https://luzfija.goatcounter.com', 'https://datadis.es']);
  });

  it('simulador solar: se carga tras bv-ui.js (sin async) y su CSP admite datadis.es', () => {
    const solar = fs.readFileSync(path.join(root, 'comparador-tarifas-solares.html'), 'utf8');
    const scripts = [...solar.matchAll(/<script src="([^"]+)"[^>]*>/g)].map((m) => ({ src: m[1].split('?')[0], tag: m[0] }));
    const iUi = scripts.findIndex((s) => s.src === '/js/bv/bv-ui.js');
    const iDd = scripts.findIndex((s) => s.src === '/js/lf-datadis.js');
    expect(iUi).toBeGreaterThan(-1);
    expect(iDd).toBe(iUi + 1);
    expect(scripts[iDd].tag).not.toMatch(/\basync\b/);
    const connect = solar.match(/connect-src ([^;]*);/)[1].trim().split(/\s+/);
    expect(connect).toContain('https://datadis.es');
  });

  it('bv-ui.js publica la entrada que usa la importacion solar y devuelve si se publico', () => {
    const ui = fs.readFileSync(path.join(root, 'js/bv/bv-ui.js'), 'utf8');
    expect(ui).toContain('window.BVSim.importarFichero = (file, opciones) => handleFile(file, opciones);');
    expect(ui).toMatch(/async function handleFile\(file, opciones = \{\}\)/);
    expect(sourceDatadis).toContain("window.BVSim.importarFichero(r.fichero, { avisos, origen: 'datadis' })");
  });

  it('el Service Worker lo precachea como opcional (fuera de CORE_ASSETS)', () => {
    const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    const core = sw.slice(sw.indexOf('const CORE_ASSETS'), sw.indexOf('const CORE_ASSET_SET'));
    expect(sw).toContain('"js/lf-datadis.js"');
    expect(core).not.toContain('lf-datadis.js');
  });

  it('el interruptor de apagado existe y esta activo', () => {
    expect(sourceDatadis).toMatch(/const DATADIS_IMPORT_ENABLED = true;/);
  });
});
