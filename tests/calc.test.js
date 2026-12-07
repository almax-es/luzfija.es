import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';

// 1. Setup del entorno JSDOM simulado
document.body.innerHTML = `
  <input id="p1" value="0"> <input id="p2" value="0">
  <input id="dias" value="30">
  <input id="cPunta" value="0"> <input id="cLlano" value="0"> <input id="cValle" value="0">
  <select id="zonaFiscal"><option value="Península">Península</option></select>
  <input id="viviendaCanarias" type="checkbox">
  <input id="solarOn" type="checkbox">
  <input id="exTotal" value="0"> <input id="bvSaldo" value="0">
  <input id="bonoSocialOn" type="checkbox">
  <div id="statusPill"></div> <div id="statusText"></div>
  <div id="heroKpis"></div> <div id="kpiBest"></div> <div id="kpiPrice"></div>
  <div id="statsBar"></div> <div id="statMin"></div> <div id="statAvg"></div> <div id="statMax"></div>
  <div id="toolbar"></div> <div id="chartTop"></div> <div id="chartTopBody"></div>
  <table id="table"><thead></thead><tbody id="tbody"></tbody></table>
  <div id="emptyBox"></div> <div id="pvpcInfo"></div>
  <input id="bonoSocialVulnerable" type="radio" checked>
  <input id="bonoSocialLimite1587" type="radio" checked>
`;

// 2. Mockear dependencias globales antes de cargar los scripts
window.LF = window.LF || {};
window.LF_CONFIG = window.LF_CONFIG || {};

// Cargar scripts en orden (simulando index.html)
import '../js/lf-utils.js'; // Necesario para parseNum, round2
import '../js/lf-csv-utils.js'; // Necesario para csvUtils.fetchWithTimeout (usado por lf-ssaa.js)
import '../js/lf-ssaa.js';
import '../js/lf-state.js'; // Estado global
import '../js/lf-config.js'; // Config fiscal
import '../js/lf-inputs.js'; // Lectura de inputs
import '../js/lf-render.js'; // Renderizado (lo mockearemos parcialmente)
import '../js/lf-calc.js';   // EL MOTOR A TESTEAR

describe('Motor de Cálculo (lf-calc.js)', () => {

  beforeAll(() => {
    // Inicializar referencias DOM (crucial para que getInputValues funcione)
    window.LF.initElements();

    // Mockear funciones de UI para que no fallen al intentar pintar cosas complejas
    window.LF.renderAll = vi.fn((data) => {
      // Guardamos el resultado en el estado para poder inspeccionarlo en el test
      window.LF.state.rows = data.resultados;
    });
    
    // Mockear renderTable para evitar chunking asíncrono en tests
    window.LF.renderTable = vi.fn().mockResolvedValue(true);
    window.LF.renderPvpcInfo = vi.fn();
    window.LF.renderTopChart = vi.fn();
  });

  beforeEach(() => {
    // Resetear estado
    window.LF.cachedTarifas = [];
    window.LF.ssaa._setDatasetForTests({ latest_value: 0, values: {} });
    document.getElementById('solarOn').checked = false;
    document.getElementById('exTotal').value = "0";
    window.LF.state.useAnnualConsumptionEstimate = false;
    window.LF.state.annualConsumptionEstimateBasis = null;
  });

  it('Calcula un periodo 0/0/0 kWh conservando los costes fijos', async () => {
    window.LF.cachedTarifas = [{
      nombre: 'Tarifa sin consumo',
      p1: 0.10, p2: 0.05,
      cPunta: 0.20, cLlano: 0.15, cValle: 0.10,
      tipo: '3P', esPVPC: false
    }];

    await window.LF.calculateLocal({
      p1: 4, p2: 4, dias: 30,
      cPunta: 0, cLlano: 0, cValle: 0,
      zonaFiscal: 'Península', viviendaCanarias: false,
      solarOn: false, exTotal: 0, bvSaldo: 0,
      bonoSocialOn: false, bonoSocialTipo: 'vulnerable', bonoSocialLimite: 1587,
      fechaYmd: '2026-03-20'
    });

    const resultado = window.LF.state.rows[0];
    expect(resultado.consumoNum).toBe(0);
    expect(resultado.potenciaNum).toBeCloseTo(18, 2);
    expect(resultado.totalNum).toBeGreaterThan(resultado.potenciaNum);
    expect(Number.isFinite(resultado.totalNum)).toBe(true);
  });

  it('Debe calcular correctamente una factura básica (Potencia + Energía + Impuestos)', async () => {
    // --- ESCENARIO ---
    // Tarifa simple: 0.10 €/kWh energía, 0.10 €/kW·día potencia
    // Consumo: 100 kWh
    // Potencia: 4 kW (P1 y P2)
    // Días: 30
    // Zona: Península (régimen fiscal vigente configurado)
    
    const tarifaTest = {
      nombre: "Tarifa Test",
      p1: 0.10, p2: 0.10,
      cPunta: 0.10, cLlano: 0.10, cValle: 0.10,
      tipo: "1P",
      esPVPC: false
    };
    window.LF.cachedTarifas = [tarifaTest];

    // Ejecutar cálculo con el régimen fiscal actual
    const calcularBonoSocialSpy = vi.spyOn(window.LF_CONFIG, 'calcularBonoSocial');
    await window.LF.calculateLocal({
      p1: 4,
      p2: 4,
      dias: 30,
      cPunta: 100,
      cLlano: 0,
      cValle: 0,
      zonaFiscal: 'Península',
      viviendaCanarias: false,
      solarOn: false,
      exTotal: 0,
      bvSaldo: 0,
      bonoSocialOn: false,
      bonoSocialTipo: 'vulnerable',
      bonoSocialLimite: 1587,
      fechaYmd: '2026-03-20'
    });
    expect(calcularBonoSocialSpy).toHaveBeenCalledTimes(1);
    expect(calcularBonoSocialSpy).toHaveBeenCalledWith(30, undefined);
    calcularBonoSocialSpy.mockRestore();

    // Verificaciones
    const resultado = window.LF.state.rows[0];
    
    // 1. Coste Potencia: (4kW * 0.10 * 30) + (4kW * 0.10 * 30) = 12 + 12 = 24 €
    expect(resultado.potenciaNum).toBeCloseTo(24.00, 2);

    // 2. Coste Energía: 100 kWh * 0.10 = 10 €
    expect(resultado.consumoNum).toBeCloseTo(10.00, 2);

    const tarifaAcceso = window.LF_CONFIG.calcularBonoSocial(30);
    const sumaBase = 24 + 10 + tarifaAcceso;
    const iee = window.LF_CONFIG.calcularIEE(sumaBase, 100, '2026-03-20');
    const alquiler = window.LF_CONFIG.calcularAlquilerContador(30);
    const taxCalc = window.LF_CONFIG.calcularImpuestoIndirecto({
      zona: 'Península',
      usoFiscal: 'otros',
      baseEnergia: sumaBase,
      impuestoElectrico: iee,
      baseContador: alquiler,
      potenciaContratada: 4,
      fechaYmd: '2026-03-20'
    });
    const totalEsperado = window.LF.round2(sumaBase + iee + alquiler + taxCalc.impuestoEnergia + taxCalc.impuestoContador);

    expect(Math.abs(resultado.totalNum - totalEsperado)).toBeLessThanOrEqual(0.02);
  });

  it('Suma SSAA antes de IEE e IVA cuando la tarifa no los incluye', async () => {
    window.LF.ssaa._setDatasetForTests({
      latest_complete_month: '2026-04',
      latest_value: 0.02,
      values: { '2026-04': 0.02 }
    });

    window.LF.cachedTarifas = [{
      nombre: 'Sin SSAA',
      p1: 0.10, p2: 0.10,
      cPunta: 0.10, cLlano: 0.10, cValle: 0.10,
      tipo: '1P',
      incluyeServiciosAjuste: false,
      esPVPC: false
    }];

    await window.LF.calculateLocal({
      p1: 4,
      p2: 4,
      dias: 30,
      cPunta: 100,
      cLlano: 0,
      cValle: 0,
      zonaFiscal: 'Península',
      viviendaCanarias: false,
      solarOn: false,
      exTotal: 0,
      bvSaldo: 0,
      bonoSocialOn: false,
      bonoSocialTipo: 'vulnerable',
      bonoSocialLimite: 1587,
      fechaYmd: '2026-03-20'
    });

    const resultado = window.LF.state.rows[0];
    const tarifaAcceso = window.LF_CONFIG.calcularBonoSocial(30);
    const energiaConSsaa = 10 + 2;
    const sumaBase = 24 + energiaConSsaa + tarifaAcceso;
    const iee = window.LF_CONFIG.calcularIEE(sumaBase, 100, '2026-03-20');
    const alquiler = window.LF_CONFIG.calcularAlquilerContador(30);
    const taxCalc = window.LF_CONFIG.calcularImpuestoIndirecto({
      zona: 'Península',
      usoFiscal: 'otros',
      baseEnergia: sumaBase,
      impuestoElectrico: iee,
      baseContador: alquiler,
      potenciaContratada: 4,
      fechaYmd: '2026-03-20'
    });

    expect(resultado.consumoBaseNum).toBeCloseTo(10, 2);
    expect(resultado.ssaaNum).toBeCloseTo(2, 2);
    expect(resultado.consumoNum).toBeCloseTo(12, 2);
    expect(resultado.totalNum).toBeCloseTo(window.LF.round2(sumaBase + iee + alquiler + taxCalc.impuestoEnergia + taxCalc.impuestoContador), 2);
  });


  it('No infravalora una tarifa sin SSAA cuando el dataset regulado no esta disponible', async () => {
    window.LF.ssaa._setDatasetForTests(null);
    window.LF.cachedTarifas = [{
      nombre: 'Sin SSAA y sin dataset',
      p1: 0.10, p2: 0.10,
      cPunta: 0.10, cLlano: 0.10, cValle: 0.10,
      tipo: '1P',
      incluyeServiciosAjuste: false,
      esPVPC: false
    }];

    await window.LF.calculateLocal({
      p1: 4,
      p2: 4,
      dias: 30,
      cPunta: 100,
      cLlano: 0,
      cValle: 0,
      zonaFiscal: 'Península',
      viviendaCanarias: false,
      solarOn: false,
      exTotal: 0,
      bvSaldo: 0,
      bonoSocialOn: false,
      bonoSocialTipo: 'vulnerable',
      bonoSocialLimite: 1587,
      fechaYmd: '2026-03-20'
    });

    const resultado = window.LF.state.rows[0];
    expect(resultado.dataUnavailable).toBe(true);
    expect(resultado.ssaaUnavailableReason).toBe('dataset-unavailable');
    expect(resultado.totalNum).toBe(Number.POSITIVE_INFINITY);
    expect(resultado.total).toBe('—');
    expect(resultado.dataUnavailableReason).toMatch(/SSAA temporalmente no disponible/);
    const renderPayload = window.LF.renderAll.mock.calls.at(-1)?.[0];
    expect(renderPayload?.resumen).toEqual({ mejor: '—', precio: '—' });
    expect(renderPayload?.stats).toBeNull();
    expect(resultado.esMejor).toBe(false);
  });

  it.each([100, 0])('Sin lf-ssaa.js solo excluye tarifas si falta un cargo aplicable (%i kWh)', async (cPunta) => {
    const ssaaModulo = window.LF.ssaa;
    const tarifaSinSsaa = {
      nombre: 'Sin SSAA y sin modulo',
      p1: 0.10, p2: 0.10,
      cPunta: 0.10, cLlano: 0.10, cValle: 0.10,
      tipo: '1P',
      incluyeServiciosAjuste: false,
      esPVPC: false
    };
    const tarifaConSsaa = { ...tarifaSinSsaa, nombre: 'Con SSAA', incluyeServiciosAjuste: true };
    window.LF.cachedTarifas = [tarifaSinSsaa, tarifaConSsaa];
    delete window.LF.ssaa;

    try {
      await window.LF.calculateLocal({
        p1: 4,
        p2: 4,
        dias: 30,
        cPunta,
        cLlano: 0,
        cValle: 0,
        zonaFiscal: 'Península',
        viviendaCanarias: false,
        solarOn: false,
        exTotal: 0,
        bvSaldo: 0,
        bonoSocialOn: false,
        bonoSocialTipo: 'vulnerable',
        bonoSocialLimite: 1587,
        fechaYmd: '2026-03-20'
      });
    } finally {
      window.LF.ssaa = ssaaModulo;
    }

    const sin = window.LF.state.rows.find((r) => r.nombre === tarifaSinSsaa.nombre);
    const con = window.LF.state.rows.find((r) => r.nombre === tarifaConSsaa.nombre);
    if (cPunta > 0) {
      expect(sin.dataUnavailable).toBe(true);
      expect(sin.ssaaUnavailableReason).toBe('module-unavailable');
      expect(sin.totalNum).toBe(Number.POSITIVE_INFINITY);
    } else {
      expect(sin.dataUnavailable).toBeFalsy();
      expect(sin.totalNum).toBe(con.totalNum);
      expect(sin.ssaaNum).toBe(0);
    }
    expect(con.dataUnavailable).toBeFalsy();
    expect(Number.isFinite(con.totalNum)).toBe(true);
  });

  it('Mantiene el régimen general actual aunque cambie la fecha del periodo en Península <10kW', async () => {
    const tarifaTest = {
      nombre: "Tarifa BOE",
      p1: 0.10, p2: 0.10,
      cPunta: 0.10, cLlano: 0.10, cValle: 0.10,
      tipo: "1P",
      esPVPC: false
    };
    window.LF.cachedTarifas = [tarifaTest];

    await window.LF.calculateLocal({
      p1: 4,
      p2: 4,
      dias: 30,
      cPunta: 100,
      cLlano: 0,
      cValle: 0,
      zonaFiscal: 'Península',
      viviendaCanarias: false,
      solarOn: false,
      exTotal: 0,
      bvSaldo: 0,
      bonoSocialOn: false,
      bonoSocialTipo: 'vulnerable',
      bonoSocialLimite: 1587,
      fechaYmd: '2026-03-21'
    });

    const resultado = window.LF.state.rows[0];
    const tarifaAcceso = window.LF_CONFIG.calcularBonoSocial(30);
    const sumaBase = 24 + 10 + tarifaAcceso;
    const iee = window.LF_CONFIG.calcularIEE(sumaBase, 100, '2026-03-21');
    const alquiler = window.LF_CONFIG.calcularAlquilerContador(30);
    const taxCalc = window.LF_CONFIG.calcularImpuestoIndirecto({
      zona: 'Península',
      usoFiscal: 'otros',
      baseEnergia: sumaBase,
      impuestoElectrico: iee,
      baseContador: alquiler,
      potenciaContratada: 4,
      fechaYmd: '2026-03-21'
    });
    const totalEsperado = window.LF.round2(sumaBase + iee + alquiler + taxCalc.impuestoEnergia + taxCalc.impuestoContador);

    expect(taxCalc.energiaRate).toBe(0.21);
    expect(Math.abs(resultado.totalNum - totalEsperado)).toBeLessThanOrEqual(0.02);
  });

  it('Aplica IVA general en tarifas libres con 10 kW exactos tras desactivar la reducción', async () => {
    const tarifaLibre = {
      nombre: "Libre exacta 10kW",
      p1: 0.10, p2: 0.10,
      cPunta: 0.10, cLlano: 0.10, cValle: 0.10,
      tipo: "1P",
      esPVPC: false
    };
    window.LF.cachedTarifas = [tarifaLibre];

    await window.LF.calculateLocal({
      p1: 10,
      p2: 10,
      dias: 30,
      cPunta: 100,
      cLlano: 0,
      cValle: 0,
      zonaFiscal: 'Península',
      viviendaCanarias: false,
      solarOn: false,
      exTotal: 0,
      bvSaldo: 0,
      bonoSocialOn: false,
      bonoSocialTipo: 'vulnerable',
      bonoSocialLimite: 1587,
      fechaYmd: '2026-03-21'
    });

    const resultado = window.LF.state.rows[0];
    const tarifaAcceso = window.LF_CONFIG.calcularBonoSocial(30);
    const sumaBase = 60 + 10 + tarifaAcceso;
    const iee = window.LF_CONFIG.calcularIEE(sumaBase, 100, '2026-03-21');
    const alquiler = window.LF_CONFIG.calcularAlquilerContador(30);
    const taxCalc = window.LF_CONFIG.calcularImpuestoIndirecto({
      zona: 'Península',
      usoFiscal: 'otros',
      baseEnergia: sumaBase,
      impuestoElectrico: iee,
      baseContador: alquiler,
      potenciaContratada: 10,
      fechaYmd: '2026-03-21'
    });
    const totalEsperado = window.LF.round2(sumaBase + iee + alquiler + taxCalc.impuestoEnergia + taxCalc.impuestoContador);

    expect(taxCalc.energiaRate).toBe(0.21);
    expect(Math.abs(resultado.totalNum - totalEsperado)).toBeLessThanOrEqual(0.02);
  });

  it('Debe aplicar compensación de excedentes solares', async () => {
    // --- ESCENARIO SOLAR ---
    // Misma tarifa, añade excedentes a 0.05 €/kWh
    // Excedentes: 50 kWh -> 2.50 € de descuento
    
    const tarifaSolar = {
      nombre: "Tarifa Solar",
      p1: 0.10, p2: 0.10,
      cPunta: 0.10, cLlano: 0.10, cValle: 0.10,
      fv: { exc: 0.05, tipo: "SIMPLE", bv: false }, // Excedentes a 0.05
      esPVPC: false
    };
    window.LF.cachedTarifas = [tarifaSolar];

    // Inputs
    document.getElementById('p1').value = "4";
    document.getElementById('p2').value = "4";
    document.getElementById('dias').value = "30";
    document.getElementById('cPunta').value = "100"; 
    
    // Activar solar
    document.getElementById('solarOn').checked = true;
    document.getElementById('exTotal').value = "50"; // 50 kWh excedentes

    await window.LF.calculateLocal();

    const resultado = window.LF.state.rows[0];

    // Consumo original: 10 €
    // Descuento esperado: 50 * 0.05 = 2.50 €
    // Consumo final (consumoNum) debería ser 7.50 €
    expect(resultado.consumoNum).toBeCloseTo(7.50, 2);
    
    // Verificar que se marca como aplicada
    expect(resultado.fvApplied).toBe(true);
  });

  it.each([
    ['ausente', undefined],
    ['string', '0.05'],
    ['NaN', Number.NaN],
    ['negativo distinto de -1', -2]
  ])('Marca como no calculable un precio de excedentes inválido: %s', async (_caso, precioExc) => {
    window.LF.cachedTarifas = [{
      nombre: 'Tarifa FV inválida',
      p1: 0.10, p2: 0.10,
      cPunta: 0.10, cLlano: 0.10, cValle: 0.10,
      fv: { exc: precioExc, tipo: 'SIMPLE', bv: false },
      esPVPC: false
    }];

    await window.LF.calculateLocal({
      p1: 4,
      p2: 4,
      dias: 30,
      cPunta: 100,
      cLlano: 0,
      cValle: 0,
      zonaFiscal: 'Península',
      viviendaCanarias: false,
      solarOn: true,
      exTotal: 50,
      bvSaldo: 0,
      bonoSocialOn: false,
      bonoSocialTipo: 'vulnerable',
      bonoSocialLimite: 1587,
      fechaYmd: '2026-03-20'
    });

    const resultado = window.LF.state.rows[0];
    expect(resultado.solarNoCalculable).toBe(true);
    expect(resultado.fvApplied).toBe(false);
    expect(resultado.fvPriceUsed).toBeNull();
  });

  // El ranking aplica el tope de compensacion una vez sobre todo el periodo: con mas de 35 dias
  // y excedentes, el render recibe la marca para avisar (mismo umbral que el desglose).
  it('marca periodoLargoConExcedentes solo con solar, excedentes y mas de 35 dias', async () => {
    window.LF.cachedTarifas = [{
      nombre: 'Solar', tipo: '1P', p1: 0.10, p2: 0.10,
      cPunta: 0.10, cLlano: 0.10, cValle: 0.10,
      fv: { exc: 0.05, tipo: 'SIMPLE', bv: false }, esPVPC: false
    }];
    const marca = async (extra) => {
      await window.LF.calculateLocal({
        p1: 4, p2: 4, dias: 30, cPunta: 100, cLlano: 0, cValle: 0,
        zonaFiscal: 'Península', viviendaCanarias: false,
        solarOn: true, exTotal: 50, bvSaldo: 0,
        bonoSocialOn: false, bonoSocialTipo: 'vulnerable', bonoSocialLimite: 1587,
        fechaYmd: '2026-03-20', ...extra
      });
      return window.LF.renderAll.mock.calls.at(-1)?.[0].periodoLargoConExcedentes;
    };

    expect(await marca({ dias: 35 })).toBe(false);
    expect(await marca({ dias: 36 })).toBe(true);
    expect(await marca({ dias: 365 })).toBe(true);
    expect(await marca({ dias: 365, exTotal: 0 })).toBe(false);
    expect(await marca({ dias: 365, solarOn: false })).toBe(false);
    // Tarifa que compensa pero sin nada que compensar (0 kWh de consumo): credit1 = 0 y agregar
    // el tope no cambia nada, asi que no hay aviso.
    expect(await marca({ dias: 365, cPunta: 0 })).toBe(false);

    // Ninguna tarifa compensa: el ranking no puede avisar de una compensacion que no aplica
    // (en el desglose tampoco sale, porque `compensa` es false en todas).
    window.LF.cachedTarifas = [{
      nombre: 'Sin compensacion', tipo: '1P', p1: 0.10, p2: 0.10,
      cPunta: 0.10, cLlano: 0.10, cValle: 0.10,
      fv: { exc: 0, tipo: 'NO COMPENSA', bv: false }, esPVPC: false
    }];
    expect(await marca({ dias: 365 })).toBe(false);
  });

  it('getDiasAvisoCompensacion: spanDays solo con curva vigente y clearCsvImportState lo limpia', () => {
    try {
      window.LF.consumosHorarios = [{ fecha: '2025-04-01', hora: 1, kwh: 0.2 }];
      window.LF.csvSpanDays = 365;
      expect(window.LF.getDiasAvisoCompensacion(30)).toBe(365);
      expect(window.LF.getDiasAvisoCompensacion(370)).toBe(370);
      window.LF.consumosHorarios = [];
      expect(window.LF.getDiasAvisoCompensacion(30)).toBe(30);
      window.LF.consumosHorarios = [{ fecha: '2025-04-01', hora: 1, kwh: 0.2 }];
      window.LF.clearCsvImportState();
      expect(window.LF.csvSpanDays).toBe(0);
      expect(window.LF.getDiasAvisoCompensacion(30)).toBe(30);
    } finally {
      window.LF.clearCsvImportState();
    }
  });

  // Curva con huecos: 30 dias con lecturas repartidos en un año. Los cargos usan dias=30, pero
  // los excedentes se agregan igual sobre todo el tramo, asi que el aviso mira spanDays.
  it('el aviso de periodo largo usa los dias de calendario de una curva importada vigente', async () => {
    window.LF.cachedTarifas = [{
      nombre: 'Solar', tipo: '1P', p1: 0.10, p2: 0.10,
      cPunta: 0.10, cLlano: 0.10, cValle: 0.10,
      fv: { exc: 0.05, tipo: 'SIMPLE', bv: false }, esPVPC: false
    }];
    const marca = async (dias) => {
      await window.LF.calculateLocal({
        p1: 4, p2: 4, dias, cPunta: 100, cLlano: 0, cValle: 0,
        zonaFiscal: 'Península', viviendaCanarias: false,
        solarOn: true, exTotal: 50, bvSaldo: 0,
        bonoSocialOn: false, bonoSocialTipo: 'vulnerable', bonoSocialLimite: 1587,
        fechaYmd: '2026-03-20'
      });
      return window.LF.renderAll.mock.calls.at(-1)?.[0].periodoLargoConExcedentes;
    };
    try {
      window.LF.consumosHorarios = [{ fecha: '2025-04-01', hora: 1, kwh: 0.2 }];
      window.LF.csvSpanDays = 365;
      expect(await marca(30)).toBe(true);
      // Caso habitual: curva continua, nada cambia.
      window.LF.csvSpanDays = 30;
      expect(await marca(30)).toBe(false);
      // Curva ya invalidada (el usuario cambio el formulario): un spanDays rezagado no cuenta.
      window.LF.consumosHorarios = null;
      window.LF.csvSpanDays = 365;
      expect(await marca(30)).toBe(false);
    } finally {
      window.LF.clearCsvImportState();
    }
  });

  it('Debe ordenar correctamente (Barato primero)', async () => {
    const tarifaCara = { nombre: "Cara", p1:1, p2:1, cPunta:1, cLlano:1, cValle:1, tipo:"1P" }; // Muy cara
    const tarifaBarata = { nombre: "Barata", p1:0.01, p2:0.01, cPunta:0.01, cLlano:0.01, cValle:0.01, tipo:"1P" }; // Muy barata

    window.LF.cachedTarifas = [tarifaCara, tarifaBarata]; // Orden inverso

    // Inputs básicos
    document.getElementById('p1').value = "1";
    document.getElementById('dias').value = "1";
    document.getElementById('cPunta').value = "1";

    await window.LF.calculateLocal();

    const filas = window.LF.state.rows;
    
    // La primera debe ser la barata
    expect(filas[0].nombre).toBe("Barata");
    expect(filas[1].nombre).toBe("Cara");
    
    // La barata debe tener esMejor = true
    expect(filas[0].esMejor).toBe(true);
  });

  it('Mantiene en el ranking una tarifa cuyo límite se supera, y la señala para que el usuario decida', async () => {
    window.LF.cachedTarifas = [
      { nombre: 'Limitada 4000', p1: 0.01, p2: 0.01, cPunta: 0.01, cLlano: 0.01, cValle: 0.01, tipo: '1P', maxConsumoAnual: 4000 },
      { nombre: 'Tramo 8000', p1: 0.01, p2: 0.01, cPunta: 0.01, cLlano: 0.01, cValle: 0.01, tipo: '1P', minConsumoAnualExclusivo: 4000, maxConsumoAnual: 8000 },
      { nombre: 'Sin límite', p1: 0.02, p2: 0.02, cPunta: 0.02, cLlano: 0.02, cValle: 0.02, tipo: '1P' }
    ];

    await window.LF.calculateLocal({
      p1: 3.45, p2: 3.45, dias: 365,
      cPunta: 6512, cLlano: 0, cValle: 0,
      zonaFiscal: 'Península', viviendaCanarias: false,
      solarOn: false, exTotal: 0, bvSaldo: 0,
      bonoSocialOn: false, bonoSocialTipo: 'vulnerable', bonoSocialLimite: 1587,
      fechaYmd: '2026-08-10'
    });

    // Ya no se cae sola del ranking: el tope es una condicion de la comercializadora, puede
    // negociarse, y su requisito viaja visible en la propia fila. El motor la marca como
    // afectada y la UI ofrece excluirla.
    expect(window.LF.state.rows.map((r) => r.nombre)).toEqual(['Limitada 4000', 'Tramo 8000', 'Sin límite']);
  });

  it('Excluye esa misma tarifa en cuanto el usuario aplica los límites', async () => {
    window.LF.cachedTarifas = [
      { nombre: 'Limitada 4000', p1: 0.01, p2: 0.01, cPunta: 0.01, cLlano: 0.01, cValle: 0.01, tipo: '1P', maxConsumoAnual: 4000 },
      { nombre: 'Sin límite', p1: 0.02, p2: 0.02, cPunta: 0.02, cLlano: 0.02, cValle: 0.02, tipo: '1P' }
    ];
    window.LF.state.useAnnualConsumptionEstimate = true;

    await window.LF.calculateLocal({
      p1: 3.45, p2: 3.45, dias: 365,
      cPunta: 6512, cLlano: 0, cValle: 0,
      zonaFiscal: 'Península', viviendaCanarias: false,
      solarOn: false, exTotal: 0, bvSaldo: 0,
      bonoSocialOn: false, bonoSocialTipo: 'vulnerable', bonoSocialLimite: 1587,
      fechaYmd: '2026-08-10'
    });

    expect(window.LF.state.rows.map((r) => r.nombre)).toEqual(['Sin límite']);
    window.LF.state.useAnnualConsumptionEstimate = false;
  });

  it('Contrasta el tope por kW con la menor de las potencias introducidas', async () => {
    window.LF.cachedTarifas = [
      { nombre: 'Por kW 1200', p1: 0.01, p2: 0.01, cPunta: 0.01, cLlano: 0.01, cValle: 0.01, tipo: '1P', maxConsumoAnualPorKw: 1200 },
      { nombre: 'Sin límite', p1: 0.02, p2: 0.02, cPunta: 0.02, cLlano: 0.02, cValle: 0.02, tipo: '1P' }
    ];

    await window.LF.calculateLocal({
      p1: 5, p2: 2, dias: 365,
      cPunta: 3000, cLlano: 0, cValle: 0,
      zonaFiscal: 'Península', viviendaCanarias: false,
      solarOn: false, exTotal: 0, bvSaldo: 0,
      bonoSocialOn: false, bonoSocialTipo: 'vulnerable', bonoSocialLimite: 1587,
      fechaYmd: '2026-08-10'
    });

    // Con P1=5 el tope seria 6.000 kWh y no avisaria; con la menor (2 kW) es 2.400.
    expect(window.LF.state.rows.map((r) => r.nombre)).toEqual(['Por kW 1200', 'Sin límite']);
    expect(window.LF.renderAll.mock.calls.at(-1)?.[0].limitesConsumo.excluidasReales[0]).toMatchObject({
      tarifa: expect.objectContaining({ nombre: 'Por kW 1200' }),
      tipo: 'maximo_por_kw',
      limiteKwh: 2400,
      potenciasDistintas: true
    });

    window.LF.state.useAnnualConsumptionEstimate = true;
    await window.LF.calculateLocal({
      p1: 5, p2: 2, dias: 365,
      cPunta: 3000, cLlano: 0, cValle: 0,
      zonaFiscal: 'Península', viviendaCanarias: false,
      solarOn: false, exTotal: 0, bvSaldo: 0,
      bonoSocialOn: false, bonoSocialTipo: 'vulnerable', bonoSocialLimite: 1587,
      fechaYmd: '2026-08-10'
    });
    expect(window.LF.state.rows.map((r) => r.nombre)).toEqual(['Sin límite']);

    // Cambiar la potencia es otro escenario: la exclusion decidida con 2 kW no se arrastra, aunque
    // con 2,3 kW (tope 2.760) la tarifa siga superando su limite.
    await window.LF.calculateLocal({
      p1: 5, p2: 2.3, dias: 365,
      cPunta: 3000, cLlano: 0, cValle: 0,
      zonaFiscal: 'Península', viviendaCanarias: false,
      solarOn: false, exTotal: 0, bvSaldo: 0,
      bonoSocialOn: false, bonoSocialTipo: 'vulnerable', bonoSocialLimite: 1587,
      fechaYmd: '2026-08-10'
    });
    expect(window.LF.state.useAnnualConsumptionEstimate).toBe(false);
    expect(window.LF.state.rows.map((r) => r.nombre)).toEqual(['Por kW 1200', 'Sin límite']);
    window.LF.state.useAnnualConsumptionEstimate = false;
  });

  // Revision de ChatGPT, 19/11/2026: un calculo que ya no es vigente (el usuario cambio datos, o la
  // tarjeta se vacio) escribia la base de la estimacion con sus datos viejos y el calculo siguiente
  // apagaba el interruptor que el usuario acababa de encender.
  it('Un calculo que ya no es vigente no fija ni anula la estimacion anual', async () => {
    const valores = {
      p1: 5, p2: 2, dias: 365,
      cPunta: 3000, cLlano: 0, cValle: 0,
      zonaFiscal: 'Península', viviendaCanarias: false,
      solarOn: false, exTotal: 0, bvSaldo: 0,
      bonoSocialOn: false, bonoSocialTipo: 'vulnerable', bonoSocialLimite: 1587,
      fechaYmd: '2026-08-10'
    };
    const st = window.LF.state;
    const generacionPrevia = st.generation;
    const descartadoReal = window.LF.currentResultsCycleDiscarded;
    try {
      window.LF.cachedTarifas = [
        { nombre: 'Por kW 1200', p1: 0.01, p2: 0.01, cPunta: 0.01, cLlano: 0.01, cValle: 0.01, tipo: '1P', maxConsumoAnualPorKw: 1200 },
        { nombre: 'Sin límite', p1: 0.02, p2: 0.02, cPunta: 0.02, cLlano: 0.02, cValle: 0.02, tipo: '1P' }
      ];
      st.generation = 7;
      st.useAnnualConsumptionEstimate = true;
      st.annualConsumptionEstimateBasis = null;

      // Generacion cambiada durante el calculo: ni fija la base...
      await window.LF.calculateLocal(valores, { generation: 6 });
      expect(st.annualConsumptionEstimateBasis).toBeNull();
      expect(st.useAnnualConsumptionEstimate).toBe(true);
      // ...ni anula la estimacion por ver otra base.
      st.annualConsumptionEstimateBasis = 'otra';
      await window.LF.calculateLocal(valores, { generation: 6 });
      expect(st.useAnnualConsumptionEstimate).toBe(true);
      expect(st.annualConsumptionEstimateBasis).toBe('otra');

      // Ciclo descartado con la misma generacion: tampoco.
      st.annualConsumptionEstimateBasis = null;
      window.LF.currentResultsCycleDiscarded = () => true;
      await window.LF.calculateLocal(valores, { generation: 7 });
      expect(st.annualConsumptionEstimateBasis).toBeNull();
      window.LF.currentResultsCycleDiscarded = descartadoReal;

      // Sin nada que decidir (sin limites), un calculo obsoleto no apaga el interruptor...
      window.LF.cachedTarifas = [{ nombre: 'Sin límite', p1: 0.02, p2: 0.02, cPunta: 0.02, cLlano: 0.02, cValle: 0.02, tipo: '1P' }];
      await window.LF.calculateLocal(valores, { generation: 6 });
      expect(st.useAnnualConsumptionEstimate).toBe(true);
      // ...ni uno descartado con la generacion correcta (segunda revision de ChatGPT).
      window.LF.currentResultsCycleDiscarded = () => true;
      await window.LF.calculateLocal(valores, { generation: 7, tarifasVersion: 'v-prueba' });
      expect(st.useAnnualConsumptionEstimate).toBe(true);
      expect(st.annualConsumptionEstimateBasis).toBeNull();
      expect(window.LF.renderAll.mock.calls.at(-1)[0].tarifasVersion).toBe('v-prueba');
      window.LF.currentResultsCycleDiscarded = descartadoReal;

      // Catalogo cambiado en vuelo (auto-refresh, misma generacion): calculado con 'v1' y vigente 'v2'.
      // Con el catalogo viejo no hay nada que decidir, pero eso no puede apagar el interruptor...
      const metaPrevia = window.LF.__LF_tarifasMeta;
      window.LF.__LF_tarifasMeta = { updatedAt: 'v2' };
      await window.LF.calculateLocal(valores, { generation: 7, tarifasVersion: 'v1' });
      expect(st.useAnnualConsumptionEstimate).toBe(true);
      expect(st.annualConsumptionEstimateBasis).toBeNull();
      // ...ni anularlo por base distinta.
      st.annualConsumptionEstimateBasis = 'otra';
      await window.LF.calculateLocal(valores, { generation: 7, tarifasVersion: 'v1' });
      expect(st.useAnnualConsumptionEstimate).toBe(true);
      expect(st.annualConsumptionEstimateBasis).toBe('otra');
      // Con la version vigente si decide (aqui: nada que decidir, se apaga).
      await window.LF.calculateLocal(valores, { generation: 7, tarifasVersion: 'v2' });
      expect(st.useAnnualConsumptionEstimate).toBe(false);
      expect(st.annualConsumptionEstimateBasis).toBeNull();
      window.LF.__LF_tarifasMeta = metaPrevia;
      st.useAnnualConsumptionEstimate = true;
      // El motor le pasa al render la generacion con la que arranco (renderAll no da por actualizado
      // un resultado de datos ya cambiados).
      expect(window.LF.renderAll.mock.calls.at(-1)[0].generation).toBe(7);

      // Vigente: fija la base como siempre (y sin contexto, llamada suelta, tambien).
      window.LF.cachedTarifas = [
        { nombre: 'Por kW 1200', p1: 0.01, p2: 0.01, cPunta: 0.01, cLlano: 0.01, cValle: 0.01, tipo: '1P', maxConsumoAnualPorKw: 1200 },
        { nombre: 'Sin límite', p1: 0.02, p2: 0.02, cPunta: 0.02, cLlano: 0.02, cValle: 0.02, tipo: '1P' }
      ];
      await window.LF.calculateLocal(valores, { generation: 7 });
      expect(st.annualConsumptionEstimateBasis).toBe('365|3000|5|2');
      st.annualConsumptionEstimateBasis = null;
      await window.LF.calculateLocal(valores);
      expect(st.annualConsumptionEstimateBasis).toBe('365|3000|5|2');
    } finally {
      window.LF.currentResultsCycleDiscarded = descartadoReal;
      st.generation = generacionPrevia;
      st.useAnnualConsumptionEstimate = false;
      st.annualConsumptionEstimateBasis = null;
    }
  });

  it('Mantiene las tarifas con mínimo aunque el año completo no lo alcance', async () => {
    window.LF.cachedTarifas = [
      { nombre: 'Tramo 4000', p1: 0.01, p2: 0.01, cPunta: 0.01, cLlano: 0.01, cValle: 0.01, tipo: '1P', maxConsumoAnual: 4000 },
      { nombre: 'Tramo 8000', p1: 0.02, p2: 0.02, cPunta: 0.02, cLlano: 0.02, cValle: 0.02, tipo: '1P', minConsumoAnualExclusivo: 4000, maxConsumoAnual: 8000 }
    ];

    await window.LF.calculateLocal({
      p1: 3.45, p2: 3.45, dias: 365,
      cPunta: 3000, cLlano: 0, cValle: 0,
      zonaFiscal: 'Península', viviendaCanarias: false,
      solarOn: false, exTotal: 0, bvSaldo: 0,
      bonoSocialOn: false, bonoSocialTipo: 'vulnerable', bonoSocialLimite: 1587,
      fechaYmd: '2026-08-10'
    });

    expect(window.LF.state.rows.map((r) => r.nombre)).toEqual(['Tramo 4000', 'Tramo 8000']);
    expect(window.LF.renderAll.mock.calls.at(-1)?.[0].limitesConsumo.excluidas).toEqual([]);
  });

  it('No anualiza una factura corta para excluir una tarifa por consumo', async () => {
    window.LF.cachedTarifas = [
      { nombre: 'Máximo 4000', p1: 0.01, p2: 0.01, cPunta: 0.01, cLlano: 0.01, cValle: 0.01, tipo: '1P', maxConsumoAnual: 4000 }
    ];

    await window.LF.calculateLocal({
      p1: 3.45, p2: 3.45, dias: 30,
      cPunta: 500, cLlano: 0, cValle: 0,
      zonaFiscal: 'Península', viviendaCanarias: false,
      solarOn: false, exTotal: 0, bvSaldo: 0,
      bonoSocialOn: false, bonoSocialTipo: 'vulnerable', bonoSocialLimite: 1587,
      fechaYmd: '2026-08-10'
    });

    expect(window.LF.state.rows.map((r) => r.nombre)).toEqual(['Máximo 4000']);
    const renderPayload = window.LF.renderAll.mock.calls.at(-1)?.[0];
    expect(renderPayload.limitesConsumo).toMatchObject({
      estimatedAnnualKwh: expect.closeTo(6083.33, 2),
      estimateApplied: false
    });
    expect(renderPayload.limitesConsumo.excluidasEstimadas).toHaveLength(1);
  });

  it('Excluye por consumo anual estimado cuando el usuario lo activa', async () => {
    window.LF.cachedTarifas = [
      { nombre: 'Máximo 4000', p1: 0.01, p2: 0.01, cPunta: 0.01, cLlano: 0.01, cValle: 0.01, tipo: '1P', maxConsumoAnual: 4000 },
      { nombre: 'Sin límite', p1: 0.02, p2: 0.02, cPunta: 0.02, cLlano: 0.02, cValle: 0.02, tipo: '1P' }
    ];
    window.LF.state.useAnnualConsumptionEstimate = true;

    await window.LF.calculateLocal({
      p1: 3.45, p2: 3.45, dias: 30,
      cPunta: 500, cLlano: 0, cValle: 0,
      zonaFiscal: 'Península', viviendaCanarias: false,
      solarOn: false, exTotal: 0, bvSaldo: 0,
      bonoSocialOn: false, bonoSocialTipo: 'vulnerable', bonoSocialLimite: 1587,
      fechaYmd: '2026-08-10'
    });

    expect(window.LF.state.rows.map((r) => r.nombre)).toEqual(['Sin límite']);
    const renderPayload = window.LF.renderAll.mock.calls.at(-1)?.[0];
    expect(renderPayload.limitesConsumo).toMatchObject({
      estimateApplied: true,
      estimatedAnnualKwh: expect.closeTo(6083.33, 2)
    });
    expect(renderPayload.limitesConsumo.excluidas[0]).toMatchObject({
      tarifa: expect.objectContaining({ nombre: 'Máximo 4000' }),
      origen: 'estimacion'
    });

    await window.LF.calculateLocal({
      p1: 3.45, p2: 3.45, dias: 30,
      cPunta: 300, cLlano: 0, cValle: 0,
      zonaFiscal: 'Península', viviendaCanarias: false,
      solarOn: false, exTotal: 0, bvSaldo: 0,
      bonoSocialOn: false, bonoSocialTipo: 'vulnerable', bonoSocialLimite: 1587,
      fechaYmd: '2026-08-10'
    });
    expect(window.LF.state.useAnnualConsumptionEstimate).toBe(false);
    expect(window.LF.state.rows.map((r) => r.nombre)).toContain('Máximo 4000');
  });

  it('Debe dejar PVPC fuera del ranking comparable cuando el modo solar está activo', async () => {
    const tarifaSolar = {
      nombre: 'Solar Compensa',
      p1: 0.10, p2: 0.10,
      cPunta: 0.10, cLlano: 0.10, cValle: 0.10,
      tipo: '1P',
      esPVPC: false,
      fv: { exc: 0.05, tipo: 'SIMPLE', bv: false }
    };
    const tarifaPVPC = {
      nombre: 'PVPC',
      tipo: '1P',
      esPVPC: true,
      metaPvpc: {
        terminoFijo: 8,
        terminoVariable: 12,
        bonoSocial: 0.5,
        impuestoElectrico: 0.1,
        equipoMedida: 0.2,
        iva: 1.5,
        totalFactura: 22.3
      }
    };
    window.LF.cachedTarifas = [tarifaPVPC, tarifaSolar];

    await window.LF.calculateLocal({
      p1: 4,
      p2: 4,
      dias: 30,
      cPunta: 100,
      cLlano: 0,
      cValle: 0,
      zonaFiscal: 'Península',
      viviendaCanarias: false,
      solarOn: true,
      exTotal: 50,
      bvSaldo: 0,
      bonoSocialOn: false,
      bonoSocialTipo: 'vulnerable',
      bonoSocialLimite: 1587,
      fechaYmd: '2026-03-20'
    });

    const filas = window.LF.state.rows;
    const pvpc = filas.find((row) => row.nombre === 'PVPC');
    const mejor = filas[0];

    expect(mejor.nombre).toBe('Solar Compensa');
    expect(mejor.esMejor).toBe(true);

    expect(pvpc).toBeTruthy();
    expect(pvpc.solarNoCalculable).toBe(true);
    expect(pvpc.total).toBe('—');
    expect(pvpc.totalNum).toBe(Number.POSITIVE_INFINITY);
    expect(pvpc.esMejor).toBe(false);
  });

  it('Marca como no computable un PVPC sin metaPvpc en vez de aproximarlo como mercado libre', async () => {
    window.LF.cachedTarifas = [
      {
        nombre: 'PVPC incompleto',
        tipo: 'PVPC',
        esPVPC: true,
        p1: 0.01,
        p2: 0.01,
        cPunta: 0.01,
        cLlano: 0.01,
        cValle: 0.01
      },
      {
        nombre: 'Mercado libre válido',
        tipo: '1P',
        esPVPC: false,
        p1: 0.1,
        p2: 0.1,
        cPunta: 0.1,
        cLlano: 0.1,
        cValle: 0.1
      }
    ];

    await window.LF.calculateLocal({
      p1: 4,
      p2: 4,
      dias: 30,
      cPunta: 100,
      cLlano: 0,
      cValle: 0,
      zonaFiscal: 'Península',
      viviendaCanarias: false,
      solarOn: false,
      exTotal: 0,
      bvSaldo: 0,
      bonoSocialOn: true,
      bonoSocialTipo: 'severo',
      bonoSocialLimite: 9999,
      fechaYmd: '2026-03-21'
    });

    const pvpc = window.LF.state.rows.find((row) => row.nombre === 'PVPC incompleto');
    expect(pvpc.pvpcNotComputable).toBe(true);
    expect(pvpc.pvpcNotComputableReason).toContain('faltan los metadatos');
    expect(pvpc.total).toBe('—');
    expect(pvpc.totalNum).toBe(Number.POSITIVE_INFINITY);
    expect(pvpc.bonoSocialDescuentoEur).toBeUndefined();
    expect(pvpc.esMejor).toBe(false);
    expect(window.LF.state.rows[0].nombre).toBe('Mercado libre válido');
  });

  it('Incluye el margen del PVPC en la potencia y conserva el total de la simulación CNMC', async () => {
    window.LF.cachedTarifas = [{
      nombre: 'PVPC',
      tipo: 'PVPC',
      esPVPC: true,
      metaPvpc: {
        terminoFijo: 8.18,
        costeMargenPot: 0.90,
        terminoVariable: 48.58,
        bonoSocial: 0.74,
        impuestoElectrico: 2.99,
        equipoMedida: 0.80,
        impuestoEnergia: 13.06,
        totalFactura: 75.25
      }
    }];

    await window.LF.calculateLocal({
      p1: 3.5, p2: 3.5, dias: 30,
      cPunta: 62, cLlano: 52, cValle: 100,
      zonaFiscal: 'Península', solarOn: false, bonoSocialOn: false,
      fechaYmd: '2026-12-06'
    });

    const resultado = window.LF.state.rows[0];
    expect(resultado.potenciaNum).toBe(9.08);
    expect(resultado.potencia).toBe(window.LF.formatMoney(9.08));
    expect(resultado.consumoNum).toBe(48.58);
    expect(resultado.impuestosNum).toBe(17.59);
    expect(resultado.totalNum).toBe(75.25);
    expect(resultado.metaPvpc.terminoFijo).toBe(8.18);
    expect(resultado.metaPvpc.costeMargenPot).toBe(0.90);
  });

  it('Aplica bono social en PVPC desde calculateLocal()', async () => {
    window.LF.cachedTarifas = [{
      nombre: 'PVPC',
      tipo: 'PVPC',
      esPVPC: true,
      metaPvpc: {
        terminoFijo: 10,
        costeMargenPot: 1.02,
        terminoVariable: 20,
        bonoSocial: 1,
        equipoMedida: 0.8
      }
    }];

    await window.LF.calculateLocal({
      p1: 4,
      p2: 4,
      dias: 30,
      cPunta: 100,
      cLlano: 100,
      cValle: 100,
      zonaFiscal: 'Península',
      viviendaCanarias: false,
      solarOn: false,
      exTotal: 0,
      bvSaldo: 0,
      bonoSocialOn: true,
      bonoSocialTipo: 'severo',
      bonoSocialLimite: 9999,
      fechaYmd: '2026-03-21'
    });

    const resultado = window.LF.state.rows[0];
    const expectedRate = window.LF_CONFIG.getBonoSocialDiscountRate('severo');
    const expectedDiscount = window.LF.round2((10 + 1.02 + 1 + 20) * expectedRate);

    expect(resultado.bonoSocialDescuentoEur).toBe(expectedDiscount);
    expect(resultado.metaPvpc.bonoSocialDescuentoEur).toBe(expectedDiscount);
    expect(resultado.metaPvpc.bonoSocialCalc.on).toBe(true);
    expect(resultado.metaPvpc.bonoSocialCalc.tipo).toBe('severo');
    expect(resultado.metaPvpc.bonoSocialCalc.kwhBonificable).toBe(300);
    expect(resultado.potenciaNum).toBe(11.02);
    expect(resultado.impuestosNum).toBe(resultado.metaPvpc.otrosConceptos);
    expect(resultado.totalNum).toBeLessThan(11.02 + 20 + 1 + 0.8);
  });

  describe('Casos Extremos (Edge Cases)', () => {
    
    it('Debe manejar Consumo Cero correctamente', async () => {
      window.LF.cachedTarifas = [{ nombre: "Cero", p1:0.1, p2:0.1, cPunta:0.1, cLlano:0.1, cValle:0.1, tipo:"1P" }];
      document.getElementById('cPunta').value = "0";
      document.getElementById('cLlano').value = "0";
      document.getElementById('cValle').value = "0";
      document.getElementById('dias').value = "30";
      document.getElementById('p1').value = "3.45";

      await window.LF.calculateLocal();
      const res = window.LF.state.rows[0];
      
      expect(res.consumoNum).toBe(0);
      expect(res.totalNum).toBeGreaterThan(0); // Paga solo potencia
    });

    it('Debe manejar Excedentes > Consumo (Tope 0€ energía)', async () => {
      // Tarifa sin BV: la compensacion no puede superar el coste de la energia
      window.LF.cachedTarifas = [{ 
        nombre: "Solar Tope", 
        p1:0.1, p2:0.1, cPunta:0.1, cLlano:0.1, cValle:0.1, 
        fv: { exc: 0.1, tipo: "SIMPLE", bv: false } 
      }];
      document.getElementById('cPunta').value = "10"; // 10 kWh * 0.1 = 1€ energía
      document.getElementById('solarOn').checked = true;
      document.getElementById('exTotal').value = "100"; // 100 kWh * 0.1 = 10€ compensación

      await window.LF.calculateLocal();
      const res = window.LF.state.rows[0];
      
      // La energia debe quedarse en 0 (no -9€)
      expect(res.consumoNum).toBe(0);
      expect(res.totalNum).toBeGreaterThan(0); // Sigue pagando potencia
    });

    it('SIMPLE + BV acumula excedente sobrante normal cuando supera el consumo', async () => {
      window.LF.cachedTarifas = [{
        nombre: "Solar BV Sobrante",
        p1: 0.1,
        p2: 0.1,
        cPunta: 0.1,
        cLlano: 0.1,
        cValle: 0.1,
        tipo: "1P",
        fv: { exc: 0.1, tipo: "SIMPLE + BV", bv: true }
      }];

      await window.LF.calculateLocal({
        p1: 2,
        p2: 2,
        dias: 30,
        cPunta: 10,
        cLlano: 0,
        cValle: 0,
        zonaFiscal: 'Península',
        viviendaCanarias: false,
        solarOn: true,
        exTotal: 100,
        bvSaldo: 0,
        bonoSocialOn: false,
        bonoSocialTipo: 'vulnerable',
        bonoSocialLimite: 1587,
        fechaYmd: '2026-05-06'
      });

      const res = window.LF.state.rows[0];

      expect(res.fvCredit1).toBeCloseTo(1.00, 2);
      expect(res.fvExcedenteSobrante).toBeCloseTo(9.00, 2);
      expect(res.fvBvSaldoFin).toBeCloseTo(9.00, 2);
      expect(res.totalNum).toBeCloseTo(res.fvTotalFinal - 9.00, 2);
    });

    it('SIMPLE + BV suma precioBV prorrateado por días y permite cubrirlo con saldo', async () => {
      window.LF.cachedTarifas = [{
        nombre: "Solar BV Pago",
        p1: 0.1,
        p2: 0.1,
        cPunta: 0.1,
        cLlano: 0.1,
        cValle: 0.1,
        tipo: "1P",
        fv: { exc: 0.05, tipo: "SIMPLE + BV", bv: true, precioBV: 2 }
      }];

      await window.LF.calculateLocal({
        p1: 2,
        p2: 2,
        dias: 30,
        cPunta: 100,
        cLlano: 0,
        cValle: 0,
        zonaFiscal: 'Península',
        viviendaCanarias: false,
        solarOn: true,
        exTotal: 0,
        bvSaldo: 100,
        bonoSocialOn: false,
        bonoSocialTipo: 'vulnerable',
        bonoSocialLimite: 1587,
        fechaYmd: '2026-05-06'
      });

      const res = window.LF.state.rows[0];
      const cuotaProrrateada = 2 * 30 * 12 / 365;
      const ivaCuotaBV = window.LF.round2(cuotaProrrateada * 0.21);

      expect(res.fvPrecioBV).toBe(2);
      expect(res.fvCosteBV).toBeCloseTo(cuotaProrrateada, 2);
      expect(res.totalNum).toBeGreaterThan(res.fvTotalFinal);
      expect(res.totalNum).toBeGreaterThanOrEqual(window.LF.round2(res.fvCosteBV + ivaCuotaBV));
      expect(res.fvCredit2).toBeGreaterThan(res.fvCosteBV);
      expect(res.fvTotalFinal).toBe(0);
      expect(res.fvBvSaldoFin).toBeLessThan(100);
    });

    it('ENERGIA_PARCIAL con BV acumula el sobrante no usado en el comparador principal', async () => {
      window.LF.cachedTarifas = [{
        nombre: "Solar Parcial BV",
        p1: 0.080533,
        p2: 0.007407,
        cPunta: 0.187021,
        cLlano: 0.135066,
        cValle: 0.085298,
        tipo: "3P",
        fv: { exc: 0.08, tipo: "SIMPLE + BV", tope: "ENERGIA_PARCIAL", bv: true }
      }];

      await window.LF.calculateLocal({
        p1: 4.5,
        p2: 5,
        dias: 30,
        cPunta: 52.48,
        cLlano: 50.24,
        cValle: 193.29,
        zonaFiscal: 'Península',
        viviendaCanarias: false,
        solarOn: true,
        exTotal: 364.30,
        bvSaldo: 0,
        bonoSocialOn: false,
        bonoSocialTipo: 'vulnerable',
        bonoSocialLimite: 1587,
        fechaYmd: '2026-05-06'
      });

      const res = window.LF.state.rows[0];

      expect(res.fvCredit1).toBeCloseTo(25.86, 2);
      expect(res.fvExcedenteNoCompensable).toBeCloseTo(3.28, 2);
      expect(res.fvExcedenteSobrante).toBeCloseTo(3.28, 2);
      expect(res.fvBvSaldoFin).toBeCloseTo(3.28, 2);
      expect(res.totalNum).toBeCloseTo(res.fvTotalFinal - 3.28, 2);
    });

    it('ENERGIA_PARCIAL con BV acumula todo el sobrante no usado aunque supere peajes/cargos', async () => {
      window.LF.cachedTarifas = [{
        nombre: "Solar Parcial BV Mucho Excedente",
        p1: 0.080533,
        p2: 0.007407,
        cPunta: 0.187021,
        cLlano: 0.135066,
        cValle: 0.085298,
        tipo: "3P",
        fv: { exc: 0.08, tipo: "SIMPLE + BV", tope: "ENERGIA_PARCIAL", bv: true }
      }];

      await window.LF.calculateLocal({
        p1: 4.5,
        p2: 5,
        dias: 30,
        cPunta: 52.48,
        cLlano: 50.24,
        cValle: 193.29,
        zonaFiscal: 'Península',
        viviendaCanarias: false,
        solarOn: true,
        exTotal: 500,
        bvSaldo: 0,
        bonoSocialOn: false,
        bonoSocialTipo: 'vulnerable',
        bonoSocialLimite: 1587,
        fechaYmd: '2026-05-06'
      });

      const res = window.LF.state.rows[0];

      expect(res.fvCredit1).toBeCloseTo(25.86, 2);
      expect(res.fvExcedenteNoCompensable).toBeCloseTo(7.23, 2);
      expect(res.fvExcedenteSobrante).toBeCloseTo(14.14, 2);
      expect(res.fvBvSaldoFin).toBeCloseTo(14.14, 2);
      expect(res.totalNum).toBeCloseTo(res.fvTotalFinal - 14.14, 2);
    });

    it('Debe manejar Días = 0 usando valor por defecto (30 días)', async () => {
      window.LF.cachedTarifas = [{ nombre: "Zero Days", p1:0.1, p2:0.1, cPunta:0.1, cLlano:0.1, cValle:0.1, tipo:"1P" }];
      document.getElementById('dias').value = "0";
      document.getElementById('cPunta').value = "100";

      await window.LF.calculateLocal();
      const res = window.LF.state.rows[0];
      
      expect(Number.isFinite(res.totalNum)).toBe(true);
      // El sistema usa 30 dias por defecto si pones 0
      expect(res.potenciaNum).toBeGreaterThan(0);
    });

    it('Debe manejar Potencias = 0 kW', async () => {
      window.LF.cachedTarifas = [{ nombre: "Zero Power", p1:0.1, p2:0.1, cPunta:0.1, cLlano:0.1, cValle:0.1 }];
      document.getElementById('p1').value = "0";
      document.getElementById('p2').value = "0";
      document.getElementById('cPunta').value = "100";

      await window.LF.calculateLocal();
      const res = window.LF.state.rows[0];
      
      expect(res.potenciaNum).toBe(0);
      expect(res.totalNum).toBeGreaterThan(0); // Paga energia
    });

  });

  it('No aplica el descuento del Bono Social a tarifas de mercado libre (solo existe en PVPC)', async () => {
    // Invariante regulatorio (RD 897/2017): el Bono Social solo puede aplicarse al PVPC
    // (comercializadoras de referencia). En lf-calc.js el gate es
    // `fiscalBonoSocialOn = Boolean(t.esPVPC && bonoSocialOn)`; este test protege ese
    // invariante contra regresiones: si un refactor lo rompiera, una tarifa de mercado
    // libre saldría con descuento y el total bajaría.
    const tarifaLibre = {
      nombre: "Mercado Libre Test",
      p1: 0.10, p2: 0.10,
      cPunta: 0.10, cLlano: 0.10, cValle: 0.10,
      tipo: "1P",
      esPVPC: false
    };
    const baseInputs = {
      p1: 4,
      p2: 4,
      dias: 30,
      cPunta: 100,
      cLlano: 0,
      cValle: 0,
      zonaFiscal: 'Península',
      viviendaCanarias: false,
      solarOn: false,
      exTotal: 0,
      bvSaldo: 0,
      bonoSocialTipo: 'vulnerable',
      bonoSocialLimite: 1587,
      fechaYmd: '2026-03-20'
    };

    window.LF.cachedTarifas = [tarifaLibre];

    await window.LF.calculateLocal({ ...baseInputs, bonoSocialOn: false });
    const totalSinBono = window.LF.state.rows[0].totalNum;

    await window.LF.calculateLocal({ ...baseInputs, bonoSocialOn: true });
    const totalConBono = window.LF.state.rows[0].totalNum;

    // Con 100 kWh en 30 días el límite bonificable (1587/365*30 ≈ 130 kWh) cubre todo
    // el consumo: si el descuento se aplicara por error, la diferencia sería grande.
    expect(totalSinBono).toBeGreaterThan(0);
    expect(totalConBono).toBeCloseTo(totalSinBono, 2);
  });


  // Ronda 13: calculate() serializa una peticion encolada cuando termina calculateLocal().
  // Por eso calculateLocal no puede resolver al mero publicar renderAll(): debe adoptar la
  // promesa del render de tabla, cuyo final emite lf:results-ready. Si se pierde este cable,
  // una solicitud nueva puede abrir su lifecycle antes del ready de las filas anteriores.
  it('no resuelve calculateLocal hasta que termina la promesa devuelta por renderAll', async () => {
    window.LF.cachedTarifas = [{
      nombre: 'Tarifa lifecycle',
      p1: 0.10, p2: 0.10,
      cPunta: 0.10, cLlano: 0.10, cValle: 0.10,
      tipo: '1P', esPVPC: false
    }];

    let resolveRender;
    const renderGate = new Promise((resolve) => { resolveRender = resolve; });
    const renderCallsBefore = window.LF.renderAll.mock.calls.length;
    window.LF.renderAll.mockImplementationOnce((data) => {
      window.LF.state.rows = data.resultados;
      return renderGate;
    });

    let settled = false;
    const pending = window.LF.calculateLocal({
      p1: 4, p2: 4, dias: 30,
      cPunta: 100, cLlano: 0, cValle: 0,
      zonaFiscal: 'Península', viviendaCanarias: false,
      solarOn: false, exTotal: 0, bvSaldo: 0,
      bonoSocialOn: false, bonoSocialTipo: 'vulnerable', bonoSocialLimite: 1587,
      fechaYmd: '2026-03-20'
    }).then(() => { settled = true; });

    await vi.waitFor(() => expect(window.LF.renderAll.mock.calls.length).toBe(renderCallsBefore + 1));
    await Promise.resolve();
    expect(settled).toBe(false);

    resolveRender();
    await pending;
    expect(settled).toBe(true);
  });

  // ===== DESEMPATE DEL RANKING (ronda 27, 08/09/2026) =====
  // En el catalogo publicado hay tarifas identicas en los cinco precios
  // (Masmovil / Jazztel / Yoigo) y, en casi cualquier escenario, coincidencias al
  // centimo entre comercializadoras distintas. Sin un desempate propio, el comparador
  // devolvia 0 y el `sort` estable dejaba el puesto en manos del orden de tarifas.json:
  // quien estuviera antes en el fichero se llevaba el numero mas bajo, y en cabeza,
  // el cartel de tarifa mas barata.
  describe('Empate absoluto: el puesto no puede depender del orden del catalogo', () => {
    const gemela = (nombre) => ({
      nombre, p1: 0.1334, p2: 0.0595,
      cPunta: 0.139, cLlano: 0.139, cValle: 0.139,
      tipo: '1P', esPVPC: false
    });

    const escenario = {
      p1: 4, p2: 4, dias: 30,
      cPunta: 100, cLlano: 80, cValle: 120,
      zonaFiscal: 'Península', viviendaCanarias: false,
      solarOn: false, exTotal: 0, bvSaldo: 0,
      bonoSocialOn: false, bonoSocialTipo: 'vulnerable', bonoSocialLimite: 1587,
      fechaYmd: '2026-03-20'
    };

    async function ordenCon(tarifas) {
      window.LF.cachedTarifas = tarifas;
      await window.LF.calculateLocal({ ...escenario });
      return window.LF.state.rows.map((r) => r.nombre);
    }

    it('da el mismo orden con el catalogo en un sentido y en el contrario', async () => {
      const directo = await ordenCon([gemela('Jazztel'), gemela('Masmovil'), gemela('Yoigo')]);
      const inverso = await ordenCon([gemela('Yoigo'), gemela('Masmovil'), gemela('Jazztel')]);

      expect(directo).toEqual(inverso);
      expect(directo).toEqual(['Jazztel', 'Masmovil', 'Yoigo']);
    });

    it('los tres empatan realmente al centimo (si no, el test anterior no probaria nada)', async () => {
      await ordenCon([gemela('Jazztel'), gemela('Masmovil'), gemela('Yoigo')]);
      const totales = window.LF.state.rows.map((r) => r.totalNum);
      expect(new Set(totales).size).toBe(1);
    });

    it('no privilegia a "Mi tarifa" por insertarse la primera del catalogo', async () => {
      const orden = await ordenCon([
        { ...gemela('Mi tarifa ⭐'), esPersonalizada: true },
        gemela('Jazztel')
      ]);
      expect(orden).toEqual(['Jazztel', 'Mi tarifa ⭐']);
    });

  });

});
