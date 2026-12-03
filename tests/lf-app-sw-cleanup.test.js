/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';

// La limpieza de registros de SW problematicos del arranque de la home no debe cancelar la primera
// instalacion de un worker: durante ella la registration aun no tiene `active`, y desregistrarla
// reinicia la descarga de la precarga (en conexiones lentas puede no terminar nunca).

const code = fs.readFileSync(path.resolve(__dirname, '../js/lf-app.js'), 'utf8');

function registro(workers) {
  return { ...workers, unregister: vi.fn() };
}

async function arrancarCon(registrations) {
  document.body.innerHTML = '<span id="statusText"></span><button id="btnCalc"></button>';
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistrations: vi.fn(async () => registrations),
      register: vi.fn(async () => ({})),
      addEventListener: vi.fn()
    }
  });
  window.LF = { $: (id) => document.getElementById(id) };
  new Function('window', code)(window);
  await vi.waitFor(() => expect(navigator.serviceWorker.getRegistrations).toHaveBeenCalled());
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

afterEach(() => {
  delete navigator.serviceWorker;
  delete window.LF;
  document.body.innerHTML = '';
});

describe('limpieza de registros de SW en el arranque de la home', () => {
  it('conserva una primera instalacion en curso (installing) y una en espera (waiting)', async () => {
    const instalando = registro({ active: null, installing: { scriptURL: 'https://luzfija.es/sw.js' } });
    const enEspera = registro({ active: null, waiting: { scriptURL: 'https://luzfija.es/sw.js' } });
    await arrancarCon([instalando, enEspera]);
    expect(instalando.unregister).not.toHaveBeenCalled();
    expect(enEspera.unregister).not.toHaveBeenCalled();
  });

  it('desregistra un registro sin ningun worker o con un worker problematico', async () => {
    const vacio = registro({ active: null });
    const raro = registro({ active: { scriptURL: 'https://luzfija.es/Unknown.js' } });
    const sano = registro({ active: { scriptURL: 'https://luzfija.es/sw.js' } });
    await arrancarCon([vacio, raro, sano]);
    expect(vacio.unregister).toHaveBeenCalled();
    expect(raro.unregister).toHaveBeenCalled();
    expect(sano.unregister).not.toHaveBeenCalled();
  });
});
