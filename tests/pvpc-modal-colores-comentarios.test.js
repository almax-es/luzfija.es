/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// Modal de precios por hora (11/12/2026):
// - En Excedentes la escala de color va al reves que en consumo: la hora mas cara es la que
//   mejor paga lo vertido (verde) y la mas barata la peor (rojo), en barras y en Min/Max. Antes
//   heredaba la del consumo y pintaba en rojo la mejor hora para verter.
// - El titulo de la fila de controles depende del tipo ("Planifica tus consumos" no tiene
//   sentido para excedentes).
// - Los comentarios del consumo dependen de la franja y del tramo de precio, y dentro de un mismo
//   dia no se repiten.
//
// Mismo arnes que `pvpc-modal-dia-parcial.test.js`: el modulo se importa UNA vez y cada test
// usa un mes distinto para no cruzar la cache mensual.

function addCalendarDay(dateStr) {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

function localMidnightEpoch(dateStr, timeZone) {
  const utcGuess = Math.floor(Date.parse(`${dateStr}T00:00:00Z`) / 1000);
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hourCycle: 'h23'
  });
  for (let shiftHours = -14; shiftHours <= 14; shiftHours += 1) {
    const candidate = utcGuess + (shiftHours * 3600);
    const parts = Object.fromEntries(
      formatter.formatToParts(new Date(candidate * 1000))
        .filter((part) => part.type !== 'literal')
        .map((part) => [part.type, part.value])
    );
    if (`${parts.year}-${parts.month}-${parts.day}` === dateStr && parts.hour === '00') {
      return candidate;
    }
  }
  throw new Error(`No se pudo resolver medianoche local para ${dateStr} en ${timeZone}`);
}

const CANARY_TZ = 'Atlantic/Canary';
const MADRID_TZ = 'Europe/Madrid';

function buildDayPairs(dateStr, priceAt, timeZone = CANARY_TZ) {
  const baseTs = localMidnightEpoch(dateStr, timeZone);
  const nextTs = localMidnightEpoch(addCalendarDay(dateStr), timeZone);
  const hours = (nextTs - baseTs) / 3600;
  return Array.from({ length: hours }, (_, i) => [baseTs + (i * 3600), priceAt(i)]);
}

function respuestaMes(url, dias) {
  const geo = String(url).includes('/8741/') ? 8741 : 8742;
  return {
    ok: true,
    json: async () => ({
      schema_version: 2,
      geo_id: geo,
      timezone: geo === 8741 ? MADRID_TZ : CANARY_TZ,
      indicator: String(url).includes('/data/surplus/') ? 1739 : 1001,
      unit: 'EUR/kWh',
      epoch_unit: 's',
      days: dias
    })
  };
}

function mockMes(diasCanarias, diasPeninsula) {
  global.fetch = vi.fn(async (url) =>
    respuestaMes(url, String(url).includes('/8741/') ? diasPeninsula : diasCanarias));
}

async function flush() {
  for (let i = 0; i < 12; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

const $ = (id) => document.getElementById(id);

const filas = () => [...$('modalPVPCHoursList').querySelectorAll('[data-is-now]')];
const colorBarra = (fila) => fila.children[0].children[1].children[0].getAttribute('style');
const horaFila = (fila) => fila.children[0].children[0].textContent.trim();
// Sin comentario (excedentes, salvo la hora en curso) la fila no lleva la caja vacia: dejaba una
// doble linea entre horas en modo oscuro.
const comentario = (fila) => (fila.children[1]
  ? fila.children[1].textContent.replace(/←\s*AHORA\s*•?/, '').trim()
  : '');

async function cambiarTipo(tipo) {
  const selector = $('pvpcTypeSelector');
  selector.value = tipo;
  selector.dispatchEvent(new Event('change'));
  await flush();
}

function cambiarZona(zona) {
  const selector = $('zonaFiscal');
  selector.value = zona;
  selector.dispatchEvent(new Event('change'));
}

beforeAll(async () => {
  document.body.innerHTML = `
    <select id="zonaFiscal">
      <option value="Canarias" selected>Canarias</option>
      <option value="Península">Península</option>
    </select>
    <button id="btnPVPCInfo">Abrir</button>
    <div id="modalPVPCInfo" aria-hidden="true" style="display:none">
      <span id="modalPVPCTitleText"></span>
      <span id="modalPVPCTypeIcon"></span>
      <span id="modalPVPCHeadline"></span>
      <span id="modalPVPCLabel"></span>
      <span id="modalPVPCNow"></span>
      <span id="modalPVPCNowHour"></span>
      <span id="modalPVPCMinLabel" class="u-color-green">Mín</span>
      <span id="modalPVPCMin"></span>
      <span id="modalPVPCMinHour"></span>
      <span id="modalPVPCMaxLabel" class="u-color-red">Máx</span>
      <span id="modalPVPCMax"></span>
      <span id="modalPVPCMaxHour"></span>
      <h3 id="pvpcPlanTitle">💡 Planifica tus consumos</h3>
      <button id="tabHoy">Hoy</button>
      <button id="tabManana" hidden>Mañana</button>
      <select id="pvpcTypeSelector">
        <option value="pvpc" selected>PVPC</option>
        <option value="surplus">Excedentes</option>
      </select>
      <div id="modalPVPCHoursList"></div>
      <button id="btnCerrarPVPCX">X</button>
      <button id="btnCerrarPVPCInfo">Cerrar</button>
    </div>
  `;
  window.scrollTo = vi.fn();
  window.requestAnimationFrame = (cb) => { cb(0); return 1; };
  window.LF = { el: { inputs: {} } };
  localStorage.clear();

  await import('../js/lf-csv-utils.js');
  await import('../js/index-extra.js');
  document.dispatchEvent(new Event('DOMContentLoaded'));
});

afterEach(async () => {
  if ($('pvpcTypeSelector').value !== 'pvpc') await cambiarTipo('pvpc');
  $('btnCerrarPVPCInfo').click();
  if ($('zonaFiscal').value !== 'Canarias') cambiarZona('Canarias');
  await flush();
  vi.useRealTimers();
});

describe('Modal de precios por hora: colores y titulo por tipo', () => {
  it('consumo: barata en verde, cara en rojo; excedentes: al reves, tambien en Min/Max', async () => {
    const dia = '2026-02-10';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-02-10T12:30:00Z'));
    // Minimo a las 14:00 y maximo a las 19:00, como un dia de invierno tipico.
    const precios = { 14: 0.10, 15: 0.19, 17: 0.31, 19: 0.40 };
    mockMes({ [dia]: buildDayPairs(dia, (i) => precios[i] ?? 0.25) });

    $('btnPVPCInfo').click();
    await flush();

    expect($('pvpcPlanTitle').textContent).toBe('💡 Planifica tus consumos');
    expect($('modalPVPCMinLabel').classList.contains('u-color-green')).toBe(true);
    expect($('modalPVPCMaxLabel').classList.contains('u-color-red')).toBe(true);
    expect(colorBarra(filas()[14])).toContain('var(--pvpc-bar-min)');
    expect(colorBarra(filas()[15])).toContain('var(--pvpc-bar-low)');
    expect(colorBarra(filas()[16])).toContain('var(--pvpc-bar-mid)');
    expect(colorBarra(filas()[17])).toContain('var(--pvpc-bar-high)');
    expect(colorBarra(filas()[19])).toContain('var(--pvpc-bar-max)');
    expect(comentario(filas()[14])).toContain('HORA MÁS BARATA');
    expect(comentario(filas()[19])).toContain('HORA MÁS CARA');

    await cambiarTipo('surplus');

    expect($('pvpcPlanTitle').textContent).toBe('☀️ Lo que vale tu excedente');
    expect($('modalPVPCMinLabel').classList.contains('u-color-red')).toBe(true);
    expect($('modalPVPCMinLabel').classList.contains('u-color-green')).toBe(false);
    expect($('modalPVPCMaxLabel').classList.contains('u-color-green')).toBe(true);
    expect($('modalPVPCMaxLabel').classList.contains('u-color-red')).toBe(false);
    expect(colorBarra(filas()[14])).toContain('var(--pvpc-bar-max)');
    expect(colorBarra(filas()[15])).toContain('var(--pvpc-bar-high)');
    expect(colorBarra(filas()[16])).toContain('var(--pvpc-bar-mid)');
    expect(colorBarra(filas()[17])).toContain('var(--pvpc-bar-low)');
    expect(colorBarra(filas()[19])).toContain('var(--pvpc-bar-min)');
    // Excedentes sin comentarios de consumo y sin caja vacia (solo la hora en curso la lleva).
    expect(filas().every((fila) => comentario(fila) === '')).toBe(true);
    const cajas = filas().filter((fila) => fila.children.length > 1);
    expect(cajas).toHaveLength(1);
    expect(cajas[0].getAttribute('data-is-now')).toBe('true');
    expect(cajas[0].children[1].textContent).toContain('← AHORA');

    await cambiarTipo('pvpc');

    expect($('pvpcPlanTitle').textContent).toBe('💡 Planifica tus consumos');
    expect($('modalPVPCMinLabel').classList.contains('u-color-green')).toBe(true);
    expect($('modalPVPCMinLabel').classList.contains('u-color-red')).toBe(false);
    expect($('modalPVPCMaxLabel').classList.contains('u-color-red')).toBe(true);
    expect($('modalPVPCMaxLabel').classList.contains('u-color-green')).toBe(false);
    expect(colorBarra(filas()[14])).toContain('var(--pvpc-bar-min)');
  });

  it('la hora minima tiene barra visible', async () => {
    const dia = '2026-03-10';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-10T12:30:00Z'));
    mockMes({ [dia]: buildDayPairs(dia, (i) => 0.10 + (i / 100)) });

    $('btnPVPCInfo').click();
    await flush();

    expect(colorBarra(filas()[0])).toMatch(/width:\s*4%/);
    expect(colorBarra(filas()[0])).toMatch(/min-width:\s*4px/);
  });
});

describe('Comentarios del consumo', () => {
  // Minimo a las 00:00 y maximo a las 23:00; el resto de horas, todas en el mismo tramo. Es el
  // peor caso para repetir frases: toda la franja cae en la misma lista.
  const casos = [
    ['barato', '2026-04-14', 0.11],
    ['medio', '2026-05-14', 0.25],
    ['caro', '2026-06-16', 0.39]
  ];

  it.each(casos)('con todo el dia en tramo %s no se repite ninguna frase', async (_tramo, dia, precio) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${dia}T12:30:00Z`));
    mockMes({ [dia]: buildDayPairs(dia, (i) => (i === 0 ? 0.10 : i === 23 ? 0.40 : precio)) });

    $('btnPVPCInfo').click();
    await flush();

    const frases = filas().map(comentario);
    expect(frases).toHaveLength(24);
    expect(frases.every((frase) => frase.length > 0)).toBe(true);
    expect(new Set(frases).size).toBe(frases.length);
  });

  it('con todas las horas al mismo precio no marca ninguna como la mas barata ni la mas cara', async () => {
    const dia = '2026-07-15';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-15T12:30:00Z'));
    mockMes({ [dia]: buildDayPairs(dia, () => 0.2) });

    $('btnPVPCInfo').click();
    await flush();

    const texto = $('modalPVPCHoursList').textContent;
    expect(texto).not.toContain('HORA MÁS BARATA');
    expect(texto).not.toContain('HORA MÁS CARA');
    expect($('modalPVPCMinHour').textContent).toBe('');
    expect($('modalPVPCMaxHour').textContent).toBe('');
    expect(filas().every((fila) => colorBarra(fila).includes('var(--pvpc-bar-mid)'))).toBe(true);
  });

  it('con varios máximos y mínimos empatados no repite frases', async () => {
    const dia = '2026-08-15';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${dia}T12:30:00Z`));
    mockMes({ [dia]: buildDayPairs(dia, (i) => (i < 14 ? 0.1 : 0.4)) });

    $('btnPVPCInfo').click();
    await flush();

    const frases = filas().map(comentario);
    expect(frases).toHaveLength(24);
    expect(new Set(frases).size).toBe(24);
  });

  it.each([
    ['Canarias', CANARY_TZ, '01:00'],
    ['Península', MADRID_TZ, '02:00']
  ])('en %s comenta de forma distinta las dos ocurrencias de la hora de octubre', async (zona, tz, hora) => {
    const dia = '2026-10-25';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${dia}T12:30:00Z`));
    const dias = { [dia]: buildDayPairs(dia, () => 0.2, tz) };
    mockMes(dias, dias);
    cambiarZona(zona);

    $('btnPVPCInfo').click();
    await flush();

    const horas = filas().map(horaFila);
    expect(horas.filter((label) => label.startsWith(hora))).toEqual([`${hora} (1)`, `${hora} (2)`]);
    expect(horas).toHaveLength(25);
    expect(new Set(filas().map(comentario)).size).toBe(25);
  });

  it('usa la fecha civil en ambas zonas y conserva las frases de Mañana al reabrir', async () => {
    const dia = '2026-01-10';
    const manana = addCalendarDay(dia);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${dia}T12:30:00Z`));
    const precio = () => 0.2;
    mockMes({
      [dia]: buildDayPairs(dia, precio),
      [manana]: buildDayPairs(manana, precio).slice(0, 23)
    }, {
      [dia]: buildDayPairs(dia, precio, MADRID_TZ),
      [manana]: buildDayPairs(manana, precio, MADRID_TZ)
    });

    $('btnPVPCInfo').click();
    await flush();
    const frasesHoy = filas().map(comentario);
    $('tabManana').click();
    const frasesManana = filas().map(comentario);
    expect(frasesManana).toHaveLength(23);
    expect(frasesManana[0]).not.toBe(frasesHoy[0]);
    expect($('modalPVPCHoursList').textContent).toContain('faltan las últimas horas');
    expect($('modalPVPCHoursList').textContent).not.toContain('← AHORA');

    $('btnCerrarPVPCInfo').click();
    $('btnPVPCInfo').click();
    await flush();
    expect(filas().map(comentario)).toEqual(frasesManana);

    $('btnCerrarPVPCInfo').click();
    cambiarZona('Península');
    $('btnPVPCInfo').click();
    await flush();
    expect(filas().map(comentario)).toEqual(frasesHoy);
    $('tabManana').click();
    expect(filas()).toHaveLength(24);
    expect(filas().slice(0, 23).map(comentario)).toEqual(frasesManana);
  });

  it('si termina el Mañana de PVPC durante la carga de Excedentes, conserva Cargando', async () => {
    const hoy = '2026-11-30';
    const manana = '2026-12-01';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${hoy}T12:30:00Z`));
    const pvpc = (i) => 0.2 + i / 1000;
    const excedentes = (i) => 0.05 + i / 1000;
    const pendientes = new Map();
    global.fetch = vi.fn((url) => new Promise((resolve) => pendientes.set(url, resolve)));
    const responder = (ruta, dia, precio) => {
      const resolve = pendientes.get(ruta);
      expect(resolve).toBeTypeOf('function');
      resolve(respuestaMes(ruta, { [dia]: buildDayPairs(dia, precio) }));
    };

    $('btnPVPCInfo').click();
    await flush();
    responder('/data/pvpc/8742/2026-11.json', hoy, pvpc);
    await flush();
    expect($('modalPVPCMin').textContent).toBe('0,200');
    expect(filas()).toHaveLength(24);
    expect($('tabManana').hidden).toBe(true);

    await cambiarTipo('surplus');
    responder('/data/pvpc/8742/2026-12.json', manana, pvpc);
    await flush();
    const mensajeDuranteLaCarga = $('modalPVPCHoursList').textContent;
    const mananaDuranteLaCarga = $('tabManana').hidden;

    responder('/data/surplus/8742/2026-11.json', hoy, excedentes);
    await flush();
    expect($('modalPVPCMin').textContent).toBe('0,050');
    expect(filas()).toHaveLength(24);
    expect($('tabManana').hidden).toBe(true);
    responder('/data/surplus/8742/2026-12.json', manana, excedentes);
    await flush();
    expect(mensajeDuranteLaCarga).toContain('Cargando');
    expect(mananaDuranteLaCarga).toBe(true);
    expect($('modalPVPCMin').textContent).toBe('0,050');
    expect($('tabManana').hidden).toBe(false);
    $('tabManana').click();
    expect($('modalPVPCLabel').textContent).toBe('Mañana');
    expect(filas().length).toBe(24);
    expect(filas().every((fila) => fila.children.length === 1)).toBe(true);
  });

  it('conserva Mañana si se cierra el modal antes de que llegue la carga de Hoy', async () => {
    const hoy = '2026-09-12';
    const manana = addCalendarDay(hoy);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${hoy}T12:30:00Z`));
    const precio = () => 0.2;
    let resolverMes;
    const mes = new Promise((resolve) => { resolverMes = resolve; });
    global.fetch = vi.fn(() => mes);

    $('btnPVPCInfo').click();
    await flush();
    $('btnCerrarPVPCInfo').click();
    resolverMes(respuestaMes('/data/pvpc/8742/2026-09.json', {
      [hoy]: buildDayPairs(hoy, precio),
      [manana]: buildDayPairs(manana, precio)
    }));
    await flush();
    expect($('modalPVPCInfo').getAttribute('aria-hidden')).toBe('true');

    $('btnPVPCInfo').click();
    await flush();
    expect($('tabManana').hidden).toBe(false);
    $('tabManana').click();
    expect($('modalPVPCLabel').textContent).toBe('Mañana');
    expect(filas()).toHaveLength(24);
  });
});

describe('Catalogo de comentarios del PVPC de consumo', () => {
  it('las frases de precio medio no mandan a buscar horas mas baratas (dia plano: no las hay)', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const fuente = readFileSync(resolve(process.cwd(), 'js/index-extra.js'), 'utf8');
    const catalogo = fuente.slice(fuente.indexOf('const COMENTARIOS_PVPC'), fuente.indexOf('function getComentario'));
    const listasMid = [...catalogo.matchAll(/\bmid: \[([^\]]*)\]/g)].map((m) => m[1].match(/'[^']*'/g));
    expect(listasMid).toHaveLength(4);
    const frases = listasMid.flat();
    expect(frases.length).toBe(7 + 8 + 6 + 4);
    const remiteAOtraHora = /\bverdes?\b|\bbusca|más barat|\bafinar|\bresto de|otra hora|más tarde|\bluego\b/i;
    expect(frases.filter((frase) => remiteAOtraHora.test(frase))).toEqual([]);
  });
});
