import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';

// 1. Setup del entorno JSDOM simulado
document.body.innerHTML = '<div></div>';

// 2. Mockear dependencias globales
window.lfDbg = () => {}; // Mock debug function
window.LF = window.LF || {};
import '../js/lf-config.js';

// Cargar el script a testear
import '../js/desglose-calculo.js';
import '../js/desglose-render.js';
import '../js/desglose-factura.js';

describe('Desglose de Factura (desglose-factura.js)', () => {

  const Desglose = window.__LF_DesgloseFactura;

  // Función helper para formatear números como lo hace el código (round2)
  const round2 = (n) => Math.round(n * 100) / 100;

  function pvpcDatos(pvpcCoverage) {
    return {
      nombreTarifa: 'PVPC (Regulada) ⚡',
      potenciaP1: 3.45,
      potenciaP2: 3.45,
      precioP1: 0.075901,
      precioP2: 0.001987,
      dias: 30,
      consumoPunta: 10,
      consumoLlano: 10,
      consumoValle: 10,
      precioPunta: 0.20,
      precioLlano: 0.10,
      precioValle: 0.05,
      zonaFiscal: 'Península',
      fechaFin: '21/03/2026',
      esPVPC: true,
      pvpcCoverage,
      metaPvpc: {
        terminoFijo: 8,
        costeMargenPot: 1,
        terminoVariable: 9,
        bonoSocial: 0.74,
        impuestoElectrico: 0.96,
        equipoMedida: 0.80,
        iva: 4.31,
        ivaBase: 20.50,
        totalFactura: 24.81,
        baseEnergia: 18.74,
        impuestosTotal: 6.81,
        usoFiscal: 'otros',
        fechaYmd: '2026-03-21'
      }
    };
  }

  function renderPvpcCoverage(pvpcCoverage) {
    Desglose.init();
    const datos = pvpcDatos(pvpcCoverage);
    const desglose = Desglose.calcularDesglose(datos);
    Desglose.renderizar(desglose, datos);
    return Desglose.modal.querySelector('.desglose-body');
  }

  function importeParaConcepto(body, concepto) {
    const linea = [...body.querySelectorAll('.desglose-linea')].find((item) =>
      item.querySelector('.desglose-concepto')?.textContent.trim() === concepto
    );
    expect(linea).toBeTruthy();
    const texto = linea.querySelector('.desglose-importe').textContent;
    return Number(texto.replace(/\./g, '').replace(',', '.').replace(/[^\d.-]/g, ''));
  }

  it('Desglosa el margen fijo del PVPC una sola vez dentro de Potencia', () => {
    const datos = {
      ...pvpcDatos(),
      potenciaP1: 3.5,
      potenciaP2: 3.5,
      precioP1: window.LF_CONFIG.peajesPotenciaPVPC.p1,
      precioP2: window.LF_CONFIG.peajesPotenciaPVPC.p2,
      metaPvpc: {
        terminoFijo: 8.18,
        costeMargenPot: 0.90,
        terminoVariable: 48.58,
        bonoSocial: 0.74,
        impuestoElectrico: 2.99,
        equipoMedida: 0.80,
        iva: 13.06,
        totalFactura: 75.25
      }
    };
    Desglose.init();
    Desglose.renderizar(Desglose.calcularDesglose(datos), datos);

    const body = Desglose.modal.querySelector('.desglose-body');
    const secciones = [...body.querySelectorAll('.desglose-seccion')];
    const potencia = secciones.find((seccion) => seccion.querySelector('h3')?.textContent.includes('POTENCIA'));
    const otros = secciones.find((seccion) => seccion.querySelector('h3')?.textContent.includes('OTROS CONCEPTOS'));
    expect(potencia.querySelector('.desglose-importe-header').textContent).toContain('9,08');
    expect(importeParaConcepto(potencia, 'Peajes y cargos de potencia')).toBe(8.18);
    expect(importeParaConcepto(potencia, '→ P1 (Punta)')).toBe(7.97);
    expect(importeParaConcepto(potencia, '→ P2 (Valle)')).toBe(0.21);
    expect(importeParaConcepto(potencia, 'Margen de comercialización fijo')).toBe(0.90);
    expect(potencia.textContent).toContain('kW en punta × 3,113 €/kW·año');
    expect(otros.querySelector('.desglose-importe-header').textContent).toContain('4,53');
    expect(body.textContent.match(/Margen de comercialización fijo/g)).toHaveLength(1);
    expect(body.textContent).toContain('75,25');
  });

  it('Debe calcular correctamente un desglose BÁSICO (Península) con el régimen actual', () => {
    const datos = {
      potenciaP1: 4, potenciaP2: 4, dias: 30,
      precioP1: 0.1, precioP2: 0.1, // 4*30*0.1 = 12€ c/u -> 24€ Potencia
      consumoPunta: 100, consumoLlano: 0, consumoValle: 0,
      precioPunta: 0.1, precioLlano: 0.1, precioValle: 0.1, // 100*0.1 = 10€ Energía
      zonaFiscal: 'Península',
      fechaFin: '20/03/2026',
      solarOn: false
    };

    const res = Desglose.calcularDesglose(datos);

    // Potencia: 12 + 12 = 24
    expect(res.pot).toBe(24.00);
    
    // Consumo: 10
    expect(res.cons).toBe(10.00);
    
    const ieeEsperado = round2(window.LF_CONFIG.calcularIEE(res.pot + res.cons + res.tarifaAcceso, 100, '2026-03-20'));
    expect(res.impuestoElec).toBeCloseTo(ieeEsperado, 2);

    // Alquiler: 0.81 * 12 / 365 * 30 = 0.7989... -> 0.80
    expect(res.alquilerContador).toBeCloseTo(0.80, 2);

    const baseIVA = res.pot + res.cons + res.tarifaAcceso + res.impuestoElec + res.alquilerContador;
    const ivaRate = window.LF_CONFIG.getImpuestoInfo('Península', 'otros', {
      potenciaContratada: 4,
      fechaYmd: '2026-03-20'
    }).energiaRate;
    const ivaEsperado = round2(baseIVA * ivaRate);
    expect(res.iva).toBe(ivaEsperado);

    // Total final
    expect(res.totalFinal).toBe(round2(baseIVA + ivaEsperado));
  });

  it('Muestra SSAA como sublínea de consumo y lo incluye en bases fiscales', () => {
    Desglose.init();

    const datos = {
      nombreTarifa: 'Sin SSAA',
      potenciaP1: 4, potenciaP2: 4, dias: 30,
      precioP1: 0.1, precioP2: 0.1,
      consumoPunta: 100, consumoLlano: 0, consumoValle: 0,
      precioPunta: 0.1, precioLlano: 0.1, precioValle: 0.1,
      incluyeServiciosAjuste: false,
      ssaaNum: 2,
      ssaaRate: 0.02,
      ssaaMonth: '2026-04',
      zonaFiscal: 'Península',
      fechaFin: '20/03/2026',
      solarOn: false
    };

    const res = Desglose.calcularDesglose(datos);
    Desglose.renderizar(res, datos);

    expect(res.consBase).toBe(10);
    expect(res.ssaa).toBe(2);
    expect(res.cons).toBe(12);
    expect(res.sumaBase).toBeCloseTo(res.pot + res.cons + res.tarifaAcceso, 2);
    expect(Desglose.modal.querySelector('.desglose-body').textContent).toContain('Servicios de ajuste');
  });

  it('muestra 8,08 € para el P1 de Spock sin trasladar un céntimo a otro periodo', () => {
    Desglose.init();
    const datos = {
      nombreTarifa: 'Spock Tarifa Luz 24 Horas',
      potenciaP1: 4, potenciaP2: 4, dias: 30,
      precioP1: 0.09863, precioP2: 0.09863,
      consumoPunta: 85, consumoLlano: 0, consumoValle: 0,
      precioPunta: 0.095, precioLlano: 0.095, precioValle: 0.095,
      zonaFiscal: 'Península', fechaYmd: '2026-09-30', solarOn: false
    };
    const res = Desglose.calcularDesglose(datos);
    Desglose.renderizar(res, datos);

    expect(res.consBase).toBe(8.08);
    const text = Desglose.modal.querySelector('.desglose-body').textContent;
    expect(text).toContain('8,08');
    expect(res.cons).toBe(8.08);
  });

  it('muestra el precio de potencia de mercado libre con la misma precisión que la tarifa publicada', () => {
    // Caso real (Nufri Sin Horarios, 28/09/2026): con 4 decimales el desglose enseñaba
    // 0,0773 y un usuario lo tomó por un precio distinto al 0,077272 / 0,077330 de la web.
    Desglose.init();
    const datos = {
      nombreTarifa: 'Nufri Sin Horarios',
      potenciaP1: 2, potenciaP2: 2, dias: 30,
      precioP1: 0.077272, precioP2: 0.07733,
      consumoPunta: 100, consumoLlano: 100, consumoValle: 100,
      precioPunta: 0.107634, precioLlano: 0.107634, precioValle: 0.107634,
      zonaFiscal: 'Península', fechaYmd: '2026-09-30', solarOn: false
    };
    const res = Desglose.calcularDesglose(datos);
    Desglose.renderizar(res, datos);

    const detalles = [...Desglose.modal.querySelectorAll('.desglose-detalle')].map((el) => el.textContent);
    expect(detalles).toContain('2,00 kW × 30 días × 0,077272 €/kW·día');
    expect(detalles).toContain('2,00 kW × 30 días × 0,07733 €/kW·día');
    expect(detalles.join(' ')).not.toContain('0,0773 €/kW·día');
  });

  it('Debe mantener IVA 21% e IEE general aunque cambie la fecha del periodo en Península <10kW', () => {
    const datos = {
      potenciaP1: 4.6, potenciaP2: 4.6, dias: 30,
      precioP1: 0.1, precioP2: 0.1,
      consumoPunta: 100, consumoLlano: 0, consumoValle: 0,
      precioPunta: 0.1, precioLlano: 0.1, precioValle: 0.1,
      zonaFiscal: 'Península',
      fechaFin: '21/03/2026',
      solarOn: false
    };

    const res = Desglose.calcularDesglose(datos);
    const ieeEsperado = round2(window.LF_CONFIG.calcularIEE(res.pot + res.cons + res.tarifaAcceso, 100, '2026-03-21'));
    const ivaRate = window.LF_CONFIG.getImpuestoInfo('Península', 'otros', {
      potenciaContratada: 4.6,
      fechaYmd: '2026-03-21'
    }).energiaRate;
    const baseIVA = res.pot + res.cons + res.tarifaAcceso + res.impuestoElec + res.alquilerContador;

    expect(res.impuestoElec).toBeCloseTo(ieeEsperado, 2);
    expect(ivaRate).toBe(0.21);
    expect(res.iva).toBe(round2(baseIVA * ivaRate));
  });

  it('Debe manejar CANARIAS (IGIC)', () => {
    // Caso "Otros" (no vivienda con <10kW) para ver IGIC 3%
    const datos = {
      potenciaP1: 15, potenciaP2: 15, dias: 30, // >10kW -> Uso "otros"
      precioP1: 0.1, precioP2: 0.1,
      consumoPunta: 100, consumoLlano: 0, consumoValle: 0,
      precioPunta: 0.1,
      zonaFiscal: 'Canarias',
      esViviendaCanarias: false
    };

    const res = Desglose.calcularDesglose(datos);

    expect(res.isCanarias).toBe(true);
    expect(res.iva).toBeUndefined();
    
    // IGIC Base: 3% de (Energia + IEE)
    expect(res.igicBase).toBeGreaterThan(0);
    
    // IGIC Contador: 7%
    expect(res.igicContador).toBeGreaterThan(0);
  });

  it('Debe manejar compensación de EXCEDENTES (Simple)', () => {
    const datos = {
      potenciaP1: 4, potenciaP2: 4, dias: 30,
      precioP1: 0.1, precioP2: 0.1,
      consumoPunta: 100, consumoLlano: 0, consumoValle: 0,
      precioPunta: 0.2, // 20€ consumo
      excedentes: 50,
      precioCompensacion: 0.1, // 5€ compensación
      tipoCompensacion: 'SIMPLE',
      solarOn: true
    };

    const res = Desglose.calcularDesglose(datos);

    expect(res.cons).toBe(20.00);
    expect(res.credit1).toBe(5.00); // 50 * 0.1
    expect(res.consAdj).toBe(15.00); // 20 - 5
    expect(res.excedenteSobranteEur).toBe(0);
  });

  it('muestra el precio fijo de compensacion con los decimales publicados, no redondeado a 2', () => {
    // Caso real (28/09/2026): Octopus Solar 3P compensa a 0,035 y el desglose mostraba 0,04.
    Desglose.init();
    const datos = {
      nombreTarifa: 'Octopus Solar 3P',
      potenciaP1: 4, potenciaP2: 4, dias: 30,
      precioP1: 0.1, precioP2: 0.1,
      consumoPunta: 100, consumoLlano: 0, consumoValle: 0,
      precioPunta: 0.2, precioLlano: 0.2, precioValle: 0.2,
      excedentes: 50, precioCompensacion: 0.035, tipoCompensacion: 'SIMPLE',
      zonaFiscal: 'Península', fechaYmd: '2026-09-30', solarOn: true
    };
    const res = Desglose.calcularDesglose(datos);
    Desglose.renderizar(res, datos);

    const text = Desglose.modal.querySelector('.desglose-body').textContent;
    expect(text).toContain('0,035 €/kWh');
    expect(text).not.toContain('0,04 €/kWh');
  });

  it('BV activa suma la cuota mensual precioBV prorrateada al total', () => {
    // Home (tests/calc.test.js) y el motor mensual (tests/bv.test.js) ya cubren su propia
    // cuota BV; el motor del desglose no tenia equivalente. El test de integracion del modal
    // solo demuestra que precioBV viaja hasta abrir(), con abrir() mockeado: seguiria verde
    // aunque este motor dejase de cobrar la cuota. No se fija el diferencial fiscal exacto
    // para no acoplar este test a la ronda cerrada de redondeo.
    const base = {
      potenciaP1: 4, potenciaP2: 4, dias: 30,
      precioP1: 0.1, precioP2: 0.1,
      consumoPunta: 100,
      precioPunta: 0.2,
      excedentes: 0,
      precioCompensacion: 0.05,
      tipoCompensacion: 'SIMPLE + BV',
      bateriaVirtual: 0,
      tieneBV: true,
      solarOn: true,
      zonaFiscal: 'Península'
    };

    const sinCuota = Desglose.calcularDesglose({ ...base, precioBV: 0 });
    const conCuota = Desglose.calcularDesglose({ ...base, precioBV: 2 });

    expect(conCuota.precioBVMensual).toBe(2);
    // Prorrateo anual documentado en ARQUITECTURA-CALCULOS.md: precioBV * dias * 12 / 365.
    expect(conCuota.costeBV).toBeCloseTo(2 * 30 * 12 / 365, 2);
    expect(sinCuota.costeBV).toBe(0);
    expect(conCuota.totalBase).toBeGreaterThan(sinCuota.totalBase);
  });

  it('Debe aplicar BATERÍA VIRTUAL (BV)', () => {
    const datos = {
      potenciaP1: 4, potenciaP2: 4, dias: 30,
      precioP1: 0.1, precioP2: 0.1,
      consumoPunta: 100, // 20€
      precioPunta: 0.2,
      excedentes: 0,
      tipoCompensacion: 'SIMPLE + BV',
      bateriaVirtual: 50, // Tenemos 50€ guardados
      tieneBV: true,
      solarOn: true,
      zonaFiscal: 'Península'
    };

    const res = Desglose.calcularDesglose(datos);

    // Factura total base antes de BV (aprox 50-60€)
    expect(res.totalBase).toBeGreaterThan(50);

    // El crédito aplicado es el menor entre (totalBase) y (saldoBV)
    const expectedCredit = Math.min(res.totalBase, 50);
    
    // Ajustar por posibles redondeos (±0.01)
    expect(res.credit2).toBeCloseTo(expectedCredit, 2); 
    
    expect(res.totalFinal).toBeCloseTo(res.totalBase - expectedCredit, 2);
    
    // Saldo final: saldoPrev - usado
    // 50 - 50 = 0
    expect(res.bvSaldoFin).toBeCloseTo(0, 2);
  });

  it('Debe explicar compensación parcial con BV acumulando el sobrante no usado', () => {
    Desglose.init();

    const datos = {
      nombreTarifa: 'Esluz 3P',
      potenciaP1: 4.5,
      potenciaP2: 5,
      dias: 30,
      precioP1: 0.080533,
      precioP2: 0.007407,
      consumoPunta: 52.48,
      consumoLlano: 50.24,
      consumoValle: 193.29,
      precioPunta: 0.187021,
      precioLlano: 0.135066,
      precioValle: 0.085298,
      excedentes: 364.30,
      precioCompensacion: 0.08,
      tipoCompensacion: 'SIMPLE + BV',
      topeCompensacion: 'ENERGIA_PARCIAL',
      bateriaVirtual: 0,
      tieneBV: true,
      solarOn: true,
      zonaFiscal: 'Península',
      fechaFin: '06/05/2026'
    };

    const desglose = Desglose.calcularDesglose(datos);
    Desglose.renderizar(desglose, datos);

    const bodyText = Desglose.modal.querySelector('.desglose-body').textContent;
    expect(desglose.credit1).toBeCloseTo(25.86, 2);
    expect(desglose.excedenteNoCompensableEur).toBeCloseTo(3.28, 2);
    expect(desglose.excedenteSobranteEur).toBeCloseTo(3.28, 2);
    expect(desglose.bvSaldoFin).toBeCloseTo(3.28, 2);
    expect(desglose.totalRanking).toBeCloseTo(desglose.totalBase - 3.28, 2);
    expect(bodyText).toContain('pasan a tu Batería Virtual');
    expect(bodyText).toContain('A batería virtual');
  });

  it('Debe renderizar (smoke test)', () => {
    // Verificar que la función renderizar no explota
    Desglose.init(); // Crea el DOM
    
    const datos = {
      nombreTarifa: "Test Tarifa",
      potenciaP1: 4, potenciaP2: 4, dias: 30,
      precioP1: 0.1, precioP2: 0.1,
      consumoPunta: 100,
      precioPunta: 0.1,
      zonaFiscal: 'Península'
    };
    
    const desglose = Desglose.calcularDesglose(datos);
    Desglose.renderizar(desglose, datos);

    const tarifaDiv = Desglose.modal.querySelector('.desglose-tarifa');
    const body = Desglose.modal.querySelector('.desglose-body');
    
    expect(tarifaDiv.innerHTML).toContain('Test Tarifa');
    expect(body.innerHTML).toContain('TOTAL DEL PERIODO');
  });

  it('recomienda el Simulador Solar en el desglose solo con autoconsumo', () => {
    Desglose.init();
    const datosBase = {
      nombreTarifa: 'Tarifa de prueba',
      potenciaP1: 4, potenciaP2: 4, dias: 30,
      precioP1: 0.1, precioP2: 0.1,
      consumoPunta: 100, precioPunta: 0.1,
      zonaFiscal: 'Península'
    };

    const render = (solarOn) => {
      const datos = { ...datosBase, solarOn };
      Desglose.renderizar(Desglose.calcularDesglose(datos), datos);
      return Desglose.modal.querySelector('.desglose-solar-simulator');
    };

    const avisoSolar = render(true);
    expect(avisoSolar).not.toBeNull();
    expect(avisoSolar.querySelector('a')?.getAttribute('href')).toBe('/comparador-tarifas-solares.html');
    expect(avisoSolar.textContent).toContain('este ranking es orientativo');
    expect(avisoSolar.textContent).toContain('arrastra la batería virtual');

    expect(render(false)).toBeNull();
  });

  // La home aplica el tope de compensacion UNA vez sobre todo el periodo; la ley lo aplica en
  // cada factura (maximo un mes). Con mas de 35 dias y excedentes compensables se avisa de forma
  // especifica, con BV y sin ella. 35 y no 31: una factura real puede abarcar 32-34 dias.
  it('avisa de forma especifica del tope agregado con periodos de mas de 35 dias y excedentes', () => {
    Desglose.init();
    const base = {
      nombreTarifa: 'Tarifa solar', potenciaP1: 4, potenciaP2: 4,
      precioP1: 0.1, precioP2: 0.1, consumoPunta: 3000, precioPunta: 0.15,
      precioCompensacion: 0.06, tipoCompensacion: 'SIMPLE', topeCompensacion: 'ENERGIA',
      solarOn: true, zonaFiscal: 'Península'
    };
    const aviso = (extra) => {
      const datos = { ...base, ...extra };
      Desglose.renderizar(Desglose.calcularDesglose(datos), datos);
      return Desglose.modal.querySelector('.desglose-solar-periodo-largo');
    };

    expect(aviso({ dias: 30, excedentes: 2000 })).toBeNull();
    expect(aviso({ dias: 35, excedentes: 2000 })).toBeNull();
    const a36 = aviso({ dias: 36, excedentes: 2000 });
    expect(a36).not.toBeNull();
    expect(a36.textContent).toContain('una sola vez a los 36 días');
    expect(aviso({ dias: 365, excedentes: 2000 })).not.toBeNull();
    expect(aviso({ dias: 365, excedentes: 2000, tipoCompensacion: 'SIMPLE + BV', tieneBV: true })).not.toBeNull();

    // Curva con huecos: 30 dias de cargos, 365 de calendario -> avisa con los 365.
    const aHuecos = aviso({ dias: 30, diasAviso: 365, excedentes: 2000 });
    expect(aHuecos).not.toBeNull();
    expect(aHuecos.textContent).toContain('una sola vez a los 365 días');
    expect(aviso({ dias: 30, diasAviso: 30, excedentes: 2000 })).toBeNull();

    expect(aviso({ dias: 365, excedentes: 0 })).toBeNull();
    // Compensacion efectiva cero (0 kWh de consumo): no hay nada que el tope agregado altere.
    expect(aviso({ dias: 365, excedentes: 2000, consumoPunta: 0 })).toBeNull();
    expect(aviso({ dias: 365, excedentes: 2000, tipoCompensacion: 'NO COMPENSA' })).toBeNull();

    aviso({ dias: 365, excedentes: 2000 });
    expect(Desglose.modal.querySelector('.desglose-solar-simulator strong').textContent)
      .toContain('Periodo de más de un mes');
    aviso({ dias: 30, excedentes: 2000 });
    expect(Desglose.modal.querySelector('.desglose-solar-simulator strong').textContent)
      .toContain('este ranking es orientativo');
  });

  it('Muestra índice base en lugar de estimado para excedentes indexados con trazabilidad horaria', () => {
    Desglose.init();

    const datos = {
      nombreTarifa: 'Indexada Solar',
      potenciaP1: 4,
      potenciaP2: 4,
      dias: 30,
      precioP1: 0.1,
      precioP2: 0.1,
      consumoPunta: 100,
      precioPunta: 0.2,
      excedentes: 50,
      precioCompensacion: 0.078,
      precioCompensacionIndexada: true,
      precioCompensacionSource: 'hourly-index-base',
      tipoCompensacion: 'SIMPLE',
      topeCompensacion: 'ENERGIA',
      solarOn: true,
      zonaFiscal: 'Península',
      fechaFin: '20/03/2026'
    };

    const desglose = Desglose.calcularDesglose(datos);
    Desglose.renderizar(desglose, datos);

    const bodyText = Desglose.modal.querySelector('.desglose-body').textContent;
    expect(bodyText).toContain('índice base');
    expect(bodyText).toContain('Cálculo según índice base');
    expect(bodyText).not.toContain('(est.)');
  });

  it('el precio indexado sale igual en la etiqueta y en la nota que lo cita', () => {
    // Antes la etiqueta usaba 2 decimales (0,04) y la nota "el precio mostrado" 4 (0,0375).
    Desglose.init();
    const datos = {
      potenciaP1: 4, potenciaP2: 4, dias: 30,
      precioP1: 0.1, precioP2: 0.1,
      consumoPunta: 100, precioPunta: 0.2,
      excedentes: 50,
      precioCompensacion: 0.037494,
      precioCompensacionIndexada: true,
      precioCompensacionSource: 'hourly-index-base',
      tipoCompensacion: 'SIMPLE', topeCompensacion: 'ENERGIA',
      solarOn: true, zonaFiscal: 'Península', fechaFin: '20/03/2026'
    };
    Desglose.renderizar(Desglose.calcularDesglose(datos), datos);

    const bodyText = Desglose.modal.querySelector('.desglose-body').textContent;
    expect(bodyText).toContain('0,037494 €/kWh (índice base)');
    expect(bodyText).toContain('el precio mostrado (0,037494 €/kWh)');
    expect(bodyText).not.toMatch(/0,04 €\/kWh|0,0375 €\/kWh/);
  });

  it('nunca muestra más kWh compensados que los excedentes vertidos', () => {
    // 3,00 € redondeado / 0,037494 €/kWh = 80,013 kWh: antes salía "80,01 kWh" de 80 generados.
    Desglose.init();
    const datos = {
      potenciaP1: 4, potenciaP2: 4, dias: 30,
      precioP1: 0.1, precioP2: 0.1,
      consumoPunta: 100, consumoLlano: 100, consumoValle: 100,
      precioPunta: 0.2, precioLlano: 0.12, precioValle: 0.08,
      excedentes: 80, precioCompensacion: 0.037494,
      tipoCompensacion: 'SIMPLE', topeCompensacion: 'ENERGIA',
      solarOn: true, zonaFiscal: 'Península', fechaYmd: '2026-09-30'
    };
    Desglose.renderizar(Desglose.calcularDesglose(datos), datos);

    const text = Desglose.modal.querySelector('.desglose-body').textContent;
    expect(text).toContain('Compensados en el periodo: 80,00 kWh');
    expect(text).not.toContain('80,01 kWh');
  });

  it('en móvil la línea de compensación se apila como el resto del desglose', () => {
    // La regla propia de 3 columnas iba después de la general de <=768px y la pisaba:
    // en 390 px el detalle y el importe de la compensación quedaban cortados.
    const css = fs.readFileSync(path.resolve(__dirname, '../desglose-factura.css'), 'utf8');
    const bloques = [...css.matchAll(/@media\s*\(max-width:\s*(\d+)px\)\s*\{([\s\S]*?)\n\}/g)];
    const reglaMovil = bloques.find(([, ancho, cuerpo]) =>
      Number(ancho) === 768 && /\.desglose-linea--hl-green\s*\{\s*grid-template-columns:\s*1fr;/.test(cuerpo));
    expect(reglaMovil).toBeTruthy();
    // Ninguna regla posterior para anchos de móvil puede volver a darle varias columnas.
    const idx = css.indexOf(reglaMovil[0]) + reglaMovil[0].length;
    expect(css.slice(idx)).not.toMatch(/\.desglose-linea--hl-green\s*\{[^}]*grid-template-columns:\s*[^;]*fr\s+[^;]*fr/);
  });

  it('muestra la financiación del bono social diaria con su precio completo y unidad', () => {
    Desglose.init();
    const datos = {
      potenciaP1: 4, potenciaP2: 4, dias: 30,
      precioP1: 0.1, precioP2: 0.1,
      consumoPunta: 100, precioPunta: 0.2,
      zonaFiscal: 'Península', fechaYmd: '2026-09-30', solarOn: false
    };
    Desglose.renderizar(Desglose.calcularDesglose(datos), datos);

    const diario = (window.LF_CONFIG.bonoSocial.eurosAnuales / 365).toFixed(6).replace(/0+$/, '').replace('.', ',');
    const detalles = [...Desglose.modal.querySelectorAll('.desglose-detalle')].map((el) => el.textContent);
    expect(detalles).toContain(`${diario} €/día × 30 días`);
    expect(diario).toBe('0,024688');
  });

  it('Muestra cobertura PVPC híbrida y calcula el precio medio desde el término horario real', () => {
    const body = renderPvpcCoverage({
      mode: 'hybrid',
      hoursWithPrice: 9,
      hoursWithoutPrice: 1,
      missingKwhShare: 0.1,
      hasMissingPrices: true
    });

    expect(body.textContent).toContain('Cobertura PVPC parcial');
    expect(body.textContent).toContain('9 de 10 horas con consumo');
    expect(body.textContent).toContain('10,0% de la energía');
    expect(body.textContent).toContain('P1/P2/P3 son referencias agregadas');
    expect(body.querySelector('.desglose-linea-precio-medio .desglose-importe').textContent).toContain('0,3 €/kWh');
  });

  it('Muestra cobertura PVPC insuficiente, el motivo y escapa su HTML', () => {
    const body = renderPvpcCoverage({
      mode: 'average',
      hoursWithPrice: 8,
      hoursWithoutPrice: 2,
      missingKwhShare: 0.2,
      fallbackReason: '<img src=x onerror=alert(1)> Umbral superado.',
      hasMissingPrices: true
    });

    expect(body.textContent).toContain('Cobertura PVPC insuficiente');
    expect(body.textContent).toContain('2 de 10 horas con consumo');
    expect(body.textContent).toContain('<img src=x onerror=alert(1)> Umbral superado.');
    expect(body.querySelector('img')).toBeNull();
    expect(body.querySelector('.desglose-linea-precio-medio .desglose-importe').textContent).toContain('0,116667 €/kWh');
  });

  it('Muestra confirmación en PVPC exacto y usa el término horario para el precio medio', () => {
    const body = renderPvpcCoverage({
      mode: 'exact',
      hoursWithPrice: 30,
      hoursWithoutPrice: 0,
      missingKwhShare: 0,
      hasMissingPrices: false
    });

    expect(body.textContent).toContain('Cobertura PVPC completa');
    expect(body.textContent).toContain('30 horas con consumo');
    expect(body.querySelector('.desglose-linea-precio-medio .desglose-importe').textContent).toContain('0,3 €/kWh');
  });

  it('Cuadra el PVPC exacto con una línea de ajuste horario cuando el delta es grande', () => {
    const body = renderPvpcCoverage({
      mode: 'exact',
      hoursWithPrice: 30,
      hoursWithoutPrice: 0,
      missingKwhShare: 0,
      hasMissingPrices: false
    });

    const total = importeParaConcepto(body, 'Consumo total');
    const p1 = importeParaConcepto(body, '→ Punta (P1)');
    const p2 = importeParaConcepto(body, '→ Llano (P2)');
    const p3 = importeParaConcepto(body, '→ Valle (P3)');
    const ajuste = importeParaConcepto(body, '→ Ajuste cálculo horario');

    expect(round2(p1 + p2 + p3 + ajuste)).toBe(total);
    expect(body.textContent).toContain('la línea de ajuste recoge la diferencia');
  });

  it('No muestra el ajuste horario en PVPC por medias ni en mercado libre', () => {
    const averageBody = renderPvpcCoverage({
      mode: 'average',
      hoursWithPrice: 0,
      hoursWithoutPrice: 0,
      missingKwhShare: 0,
      hasMissingPrices: false
    });
    expect(averageBody.textContent).not.toContain('Ajuste cálculo horario');

    const datosMercado = {
      potenciaP1: 4, potenciaP2: 4, dias: 30,
      precioP1: 0.1, precioP2: 0.1,
      consumoPunta: 100, consumoLlano: 0, consumoValle: 0,
      precioPunta: 0.1, precioLlano: 0.1, precioValle: 0.1,
      zonaFiscal: 'Península',
      pvpcCoverage: { mode: 'exact', hoursWithPrice: 100, hoursWithoutPrice: 0 }
    };
    const desgloseMercado = Desglose.calcularDesglose(datosMercado);
    Desglose.renderizar(desgloseMercado, datosMercado);
    expect(Desglose.modal.querySelector('.desglose-body').textContent).not.toContain('Ajuste cálculo horario');
  });

  it('Muestra con signo negativo el ajuste horario cuando las referencias superan el total', () => {
    Desglose.init();
    const datos = pvpcDatos({
      mode: 'hybrid',
      hoursWithPrice: 29,
      hoursWithoutPrice: 1,
      missingKwhShare: 0.02,
      hasMissingPrices: true
    });
    datos.metaPvpc.terminoVariable = 2;
    const desglose = Desglose.calcularDesglose(datos);
    Desglose.renderizar(desglose, datos);
    const body = Desglose.modal.querySelector('.desglose-body');

    expect(importeParaConcepto(body, '→ Ajuste cálculo horario')).toBe(-1.5);
    expect(body.textContent).toContain('-1,50');
  });

  it('No muestra cobertura si PVPC no tiene metadatos de cobertura', () => {
    const body = renderPvpcCoverage(null);

    expect(body.textContent).not.toContain('Cobertura PVPC');
    expect(body.textContent).not.toContain('referencias agregadas');
    expect(body.querySelector('.desglose-linea-precio-medio .desglose-importe').textContent).toContain('0,116667 €/kWh');
  });

  it('Describe el cálculo por medias sin afirmar cobertura insuficiente si no faltan precios', () => {
    const body = renderPvpcCoverage({
      mode: 'average',
      hoursWithPrice: 0,
      hoursWithoutPrice: 0,
      missingKwhShare: 0,
      hasMissingPrices: false
    });

    expect(body.textContent).toContain('Cálculo PVPC por medias');
    expect(body.textContent).not.toContain('Cobertura PVPC insuficiente');
  });

  it('Ignora pvpcCoverage en tarifas de mercado y conserva su precio medio', () => {
    Desglose.init();
    const datos = {
      nombreTarifa: 'Mercado libre',
      potenciaP1: 4,
      potenciaP2: 4,
      dias: 30,
      precioP1: 0.1,
      precioP2: 0.1,
      consumoPunta: 100,
      consumoLlano: 0,
      consumoValle: 0,
      precioPunta: 0.1,
      precioLlano: 0.1,
      precioValle: 0.1,
      zonaFiscal: 'Península',
      pvpcCoverage: {
        mode: 'hybrid',
        hoursWithPrice: 9,
        hoursWithoutPrice: 1,
        missingKwhShare: 0.1
      }
    };
    const desglose = Desglose.calcularDesglose(datos);
    Desglose.renderizar(desglose, datos);
    const body = Desglose.modal.querySelector('.desglose-body');

    expect(body.textContent).not.toContain('Cobertura PVPC');
    expect(body.querySelector('.desglose-linea-precio-medio .desglose-importe').textContent).toContain('0,1 €/kWh');
  });

  // Modo estandar: los precios son la media de los ultimos N dias cerrados, no los de hoy, y su
  // rango no coincide con el periodo nominal de la cabecera (Nergiza, 01/12/2026).
  describe('Origen de los precios PVPC en modo estandar', () => {
    const conRango = (inicio, fin) => {
      Desglose.init();
      const datos = pvpcDatos(null);
      datos.pvpcRangoFechas = { inicio, fin };
      Desglose.renderizar(Desglose.calcularDesglose(datos), datos);
      return Desglose.modal.querySelector('.desglose-body').textContent;
    };

    it('dice que es la media de los ultimos N dias cerrados con sus fechas', () => {
      const txt = conRango('01/12/2025', '30/11/2026');
      expect(txt).toContain('Precios PVPC: media de los últimos 365 días cerrados (del 01/12/2025 al 30/11/2026)');
      expect(txt).toContain('No es el precio de hoy');
    });

    it('la cabecera del PVPC muestra las fechas de los precios, no el periodo nominal', () => {
      conRango('01/12/2025', '30/11/2026');
      expect(Desglose.modal.querySelector('.desglose-periodo').textContent).toBe('01/12/2025 - 30/11/2026 (30 días)');
    });

    it('la cabecera de otras tarifas conserva el periodo nominal y la fecha fiscal no se toca', () => {
      Desglose.init();
      const mercado = { ...pvpcDatos(null), nombreTarifa: 'Mercado libre', esPVPC: false, fechaInicio: '02/12/2025', fechaFin: '01/12/2026' };
      mercado.pvpcRangoFechas = { inicio: '01/12/2025', fin: '30/11/2026' };
      Desglose.renderizar(Desglose.calcularDesglose(mercado), mercado);
      expect(Desglose.modal.querySelector('.desglose-periodo').textContent).toBe('02/12/2025 - 01/12/2026 (30 días)');
      expect(mercado.fechaFin).toBe('01/12/2026');
    });

    it('usa el singular con un solo dia', () => {
      expect(conRango('30/11/2026', '30/11/2026')).toContain('media del último día cerrado (30/11/2026)');
    });

    it('no anade la nota sin rango, con cobertura CSV ni en tarifas de mercado', () => {
      Desglose.init();
      const sinRango = pvpcDatos(null);
      Desglose.renderizar(Desglose.calcularDesglose(sinRango), sinRango);
      expect(Desglose.modal.querySelector('.desglose-body').textContent).not.toContain('Precios PVPC:');

      const conCsv = pvpcDatos({ mode: 'exact', hoursWithPrice: 100, hoursWithoutPrice: 0 });
      conCsv.pvpcRangoFechas = { inicio: '01/01/2023', fin: '31/12/2023' };
      Desglose.renderizar(Desglose.calcularDesglose(conCsv), conCsv);
      expect(Desglose.modal.querySelector('.desglose-body').textContent).not.toContain('Precios PVPC:');

      const mercado = { ...pvpcDatos(null), nombreTarifa: 'Mercado libre', esPVPC: false };
      mercado.pvpcRangoFechas = { inicio: '01/12/2025', fin: '30/11/2026' };
      Desglose.renderizar(Desglose.calcularDesglose(mercado), mercado);
      expect(Desglose.modal.querySelector('.desglose-body').textContent).not.toContain('Precios PVPC:');
    });
  });

});
