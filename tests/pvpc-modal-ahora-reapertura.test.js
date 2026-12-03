/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// El modal cachea la lista de hoy por dia. La hora actual no puede cachearse con ella: al reabrir
// el modal horas despues seguia rotulando como "Ahora" el precio de la primera apertura.
// Mismo aviso que en `tests/pvpc-modal-hoy-pendiente.test.js`: el modulo se importa una sola vez.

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

const TZ = 'Europe/Madrid';

function buildDayPairs(dateStr) {
  const baseTs = localMidnightEpoch(dateStr, TZ);
  const nextTs = localMidnightEpoch(addCalendarDay(dateStr), TZ);
  const hours = (nextTs - baseTs) / 3600;
  return Array.from({ length: hours }, (_, i) => [baseTs + (i * 3600), 0.1 + (i / 1000)]);
}

function mes(dias, geo = 8741) {
  return {
    schema_version: 2,
    geo_id: geo,
    timezone: TZ,
    indicator: 1001,
    unit: 'EUR/kWh',
    epoch_unit: 's',
    days: dias
  };
}

function mockFetch(respuesta) {
  global.fetch = vi.fn(async () => respuesta);
}

async function flush() {
  for (let i = 0; i < 12; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

const $ = (id) => document.getElementById(id);
const PENDIENTE = /precios de hoy todavía no están disponibles/i;

async function abrirModal() {
  $('btnPVPCInfo').click();
  await flush();
}

async function cerrarModal() {
  $('btnCerrarPVPCInfo').click();
  await flush();
}

let errorSpy;

beforeAll(async () => {
  document.body.innerHTML = `
    <select id="zonaFiscal"><option value="Península" selected>Península</option></select>
    <button id="btnPVPCInfo">Abrir</button>
    <div id="modalPVPCInfo" aria-hidden="true" style="display:none">
      <span id="modalPVPCTitleText"></span>
      <span id="modalPVPCTypeIcon"></span>
      <span id="modalPVPCHeadline"></span>
      <button id="tabHoy">Hoy</button>
      <button id="tabManana" style="display:none">Mañana</button>
      <span id="modalPVPCLabel"></span>
      <span id="modalPVPCNow"></span>
      <span id="modalPVPCNowHour"></span>
      <span id="modalPVPCMin"></span>
      <span id="modalPVPCMinHour"></span>
      <span id="modalPVPCMax"></span>
      <span id="modalPVPCMaxHour"></span>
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
  await cerrarModal();
  vi.useRealTimers();
  if (errorSpy) errorSpy.mockRestore();
});

function fijarAhora(iso) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
}


describe('Modal PVPC: el precio "Ahora" sigue a la hora actual al reabrirlo', () => {
  it('reabierto cinco horas despues muestra el precio y la hora de ese momento', async () => {
    fijarAhora('2026-04-14T08:05:00Z'); // 10:05 en la peninsula (CEST)
    mockFetch({ ok: true, status: 200, json: async () => mes({ '2026-04-14': buildDayPairs('2026-04-14') }) });

    await abrirModal();
    expect($('modalPVPCNowHour').textContent).toBe('10:00h');
    expect($('modalPVPCNow').textContent).toContain('0,110');

    await cerrarModal();
    vi.setSystemTime(new Date('2026-04-14T13:30:00Z')); // 15:30
    await abrirModal();

    expect($('modalPVPCNowHour').textContent).toBe('15:00h');
    expect($('modalPVPCNow').textContent).toContain('0,115');
  });
});
