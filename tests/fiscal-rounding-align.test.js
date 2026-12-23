import { describe, it, expect, vi } from 'vitest';

// Precios de CHC VE 3P hasta el 30/09/2026, congelados a proposito: con estos
// consumos la base del IGIC cae en la frontera de medio centimo. Leerlos de
// tarifas.json rompia la regresion cada vez que CHC revisaba precios (01/10/2026).
const TARIFA_FRONTERA_IGIC = {
  nombre: 'CHC VE 3P',
  cPunta: 0.222874,
  cLlano: 0.21897,
  cValle: 0.05821,
  p1: 0.088956,
  p2: 0.088382,
  web: 'https://chcenergia.es/luz/plan-vehiculo-electrico',
  tipo: '3P',
  incluyeServiciosAjuste: true,
  fv: { exc: 0.04, tipo: 'SIMPLE', tope: 'ENERGIA', bv: false, reglaBV: 'NO APLICA', precioBV: 0.0 },
  requiereFV: false
};

document.body.innerHTML = '<div></div>';
window.lfDbg = () => {};
window.LF = window.LF || {};

await import('../js/lf-utils.js');
await import('../js/lf-ssaa.js');
await import('../js/lf-state.js');
await import('../js/lf-config.js');
await import('../js/lf-inputs.js');
await import('../js/lf-csv-utils.js');
await import('../js/lf-calc.js');
await import('../js/desglose-calculo.js');
await import('../js/bv/bv-sim-monthly.js');

describe('Redondeo exacto de bases fiscales monetarias', () => {
  it.each([
    [true, 0, 44.21],
    [false, 0.74, 45.16],
    [undefined, 0.74, 45.16]
  ])('aplica la financiación adicional antes de impuestos con el campo %s', async (incluida, financiacion, total) => {
    const tarifa = {
      nombre: 'Tarifa de prueba',
      tipo: '1P',
      p1: 0.1, p2: 0.1, cPunta: 0.1, cLlano: 0.1, cValle: 0.1
    };
    if (incluida !== undefined) tarifa.incluyeFinanciacionBonoSocial = incluida;
    window.LF.cachedTarifas = [tarifa];
    window.LF.state.useAnnualConsumptionEstimate = false;
    let payload;
    window.LF.renderAll = vi.fn((value) => { payload = value; });
    const zonaFiscal = 'Península';
    const fechaYmd = '2026-09-30';

    await window.LF.calculateLocal({
      p1: 4, p2: 4, dias: 30, cPunta: 100, cLlano: 0, cValle: 0,
      zonaFiscal, fechaYmd, solarOn: false
    });
    const bv = window.BVSim.calcMonthForTarifa({
      month: {
        key: '2026-09', daysWithData: 30, daysInMonth: 30,
        importByPeriod: { P1: 100, P2: 0, P3: 0 }, importTotalKWh: 100, exportTotalKWh: 0
      },
      tarifa, potenciaP1: 4, potenciaP2: 4, bvSaldoPrev: 0, zonaFiscal
    });
    const desglose = window.__LF_DesgloseFactura.calcularDesglose({
      potenciaP1: 4, potenciaP2: 4, dias: 30, precioP1: 0.1, precioP2: 0.1,
      consumoPunta: 100, consumoLlano: 0, consumoValle: 0,
      precioPunta: 0.1, precioLlano: 0.1, precioValle: 0.1,
      incluyeFinanciacionBonoSocial: incluida, zonaFiscal, fechaYmd
    });

    // Decimal: bases de 34,00 / 34,74 €. IEE de 1,74 / 1,78 €, contador de 0,80 €
    // e IVA de 7,67 / 7,84 €, respectivamente.
    expect(payload.resultados[0].totalNum).toBe(total);
    expect(bv).toMatchObject({ costeBonoSocial: financiacion, totalPagar: total });
    expect(desglose).toMatchObject({ tarifaAcceso: financiacion, totalRanking: total });
  });

  it('alinea home, simulador BV y desglose en la frontera IGIC de CHC VE 3P', async () => {
    const tarifa = structuredClone(TARIFA_FRONTERA_IGIC);
    let payload;
    window.LF.cachedTarifas = [tarifa];
    window.LF.ssaa._setDatasetForTests({
      latest_complete_month: '2026-07',
      latest_value: 0.01908,
      values: { '2026-07': 0.01908 }
    });
    window.LF.state.useAnnualConsumptionEstimate = false;
    window.LF.renderAll = vi.fn((value) => { payload = value; });
    window.LF.yieldControl = vi.fn().mockResolvedValue(undefined);

    const values = {
      p1: 0,
      p2: 6.37,
      dias: 30,
      cPunta: 208.37,
      cLlano: 122.73,
      cValle: 95.27,
      zonaFiscal: 'Canarias',
      viviendaCanarias: false,
      solarOn: true,
      exTotal: 4.99,
      bvSaldo: 0,
      bonoSocialOn: false,
      bonoSocialTipo: 'vulnerable',
      bonoSocialLimite: 1587,
      fechaYmd: '2026-09-30'
    };
    await window.LF.calculateLocal(values);
    const home = payload.resultados[0];

    const bv = window.BVSim.calcMonthForTarifa({
      month: {
        key: '2026-09',
        daysWithData: 30,
        daysInMonth: 30,
        importByPeriod: { P1: 208.37, P2: 122.73, P3: 95.27 },
        importTotalKWh: 426.37,
        exportTotalKWh: 4.99
      },
      tarifa,
      potenciaP1: 0,
      potenciaP2: 6.37,
      bvSaldoPrev: 0,
      zonaFiscal: 'Canarias',
      esVivienda: false
    });

    const desglose = window.__LF_DesgloseFactura.calcularDesglose({
      potenciaP1: 0,
      potenciaP2: 6.37,
      dias: 30,
      precioP1: tarifa.p1,
      precioP2: tarifa.p2,
      consumoPunta: 208.37,
      consumoLlano: 122.73,
      consumoValle: 95.27,
      precioPunta: tarifa.cPunta,
      precioLlano: tarifa.cLlano,
      precioValle: tarifa.cValle,
      excedentes: 4.99,
      precioCompensacion: tarifa.fv.exc,
      tipoCompensacion: tarifa.fv.tipo,
      topeCompensacion: tarifa.fv.tope,
      bateriaVirtual: 0,
      tieneBV: false,
      precioBV: 0,
      incluyeServiciosAjuste: true,
      zonaFiscal: 'Canarias',
      esViviendaCanarias: false,
      solarOn: true,
      fechaYmd: '2026-09-30'
    });

    expect(home.totalNum).toBe(105.11);
    expect(bv.totalPagar).toBe(105.11);
    expect(desglose.totalRanking).toBe(105.11);
    expect(desglose.igicBase).toBe(3.04);
  });

  it('redondea hacia arriba los medios céntimos exactos de IVA, IGIC e IPSI', () => {
    const peninsula = window.LF_CONFIG.calcularImpuestoIndirecto({
      zona: 'Península',
      baseEnergia: 21.5,
      potenciaContratada: 4
    });
    const canarias = window.LF_CONFIG.calcularImpuestoIndirecto({
      zona: 'Canarias',
      usoFiscal: 'otros',
      baseEnergia: 68.5,
      potenciaContratada: 4,
      viviendaCanarias: false
    });
    const ceutaMelilla = window.LF_CONFIG.calcularImpuestoIndirecto({
      zona: 'CeutaMelilla',
      baseEnergia: 401.5,
      potenciaContratada: 4
    });

    expect(peninsula.iva).toBe(4.52);
    expect(canarias.impuestoEnergia).toBe(2.06);
    expect(ceutaMelilla.impuestoEnergia).toBe(4.02);
  });
});
