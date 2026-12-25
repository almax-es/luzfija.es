import { describe, it, expect, beforeAll, vi } from 'vitest';

// Setup global window object for utils
window.LF = window.LF || {};
import '../js/lf-config.js';

// Import the utils
import '../js/lf-utils.js';

describe('Utilidades Base (lf-utils.js)', () => {

  describe('parseNum: Robustez en lectura de números', () => {
    const parse = window.LF.parseNum;

    it('Debe manejar números puros y básicos', () => {
      expect(parse(123.45)).toBe(123.45);
      expect(parse("123.45")).toBe(123.45);
      expect(parse("123,45")).toBe(123.45);
    });

    it('Debe manejar separadores de miles y decimales (formato ES)', () => {
      expect(parse("1.234,56")).toBe(1234.56);
      expect(parse("12.345,67 €")).toBe(12345.67);
    });

    it('Debe interpretar adecuadamente números decimales españoles con 3 dígitos (ej. potencia 3,450 kW)', () => {
      expect(parse("3,450")).toBe(3.45);
      expect(parse("4,600")).toBe(4.6);
      expect(parse("123,456")).toBe(123.456);
    });

    it('Debe manejar separadores de miles y decimales (formato EN)', () => {
      expect(parse("1,234.56")).toBe(1234.56);
    });

    it('Debe aplicar la heurística de decimal con cero inicial', () => {
      // Si empieza por "0," asumimos decimal aunque parezca patrón de miles raro
      expect(parse("0,1234")).toBe(0.1234);
      expect(parse("0.1234")).toBe(0.1234);
    });

    it('Debe limpiar basura y espacios', () => {
      expect(parse("  100,50 kWh  ")).toBe(100.5);
      expect(parse("Importe: -45,20€")).toBe(-45.2);
      expect(parse("1 000,50")).toBe(1000.5); // Espacio como separador miles
    });

    it('Debe devolver 0 para valores inválidos', () => {
      expect(parse(null)).toBe(0);
      expect(parse(undefined)).toBe(0);
      expect(parse("texto")).toBe(0);
      expect(parse("")).toBe(0);
    });
  });

  describe('escapeHtml: Seguridad XSS', () => {
    const escape = window.LF.escapeHtml;

    it('Debe neutralizar etiquetas script y carácteres peligrosos', () => {
      const input = '<script>alert("xss")</script> & "quote"';
      const output = '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &quot;quote&quot;';
      expect(escape(input)).toBe(output);
    });

    it('Debe manejar valores nulos o vacíos', () => {
      expect(escape(null)).toBe("");
      expect(escape(undefined)).toBe("");
      expect(escape(123)).toBe("123");
    });
  });

  describe('formatMoney: Formato monetario defensivo', () => {
    it('Formatea número con dos decimales y coma', () => {
      expect(window.LF.formatMoney(12.3)).toBe('12,30 €');
    });

    it('Formatea cero correctamente', () => {
      expect(window.LF.formatMoney(0)).toBe('0,00 €');
    });

    it('Formatea negativos', () => {
      expect(window.LF.formatMoney(-5.5)).toBe('-5,50 €');
    });

    it('Devuelve — para null', () => {
      expect(window.LF.formatMoney(null)).toBe('—');
    });

    it('Devuelve — para undefined', () => {
      expect(window.LF.formatMoney(undefined)).toBe('—');
    });

    it('Devuelve — para NaN', () => {
      expect(window.LF.formatMoney(NaN)).toBe('—');
    });
  });

  describe('formatValueForDisplay: no altera la semántica numérica', () => {
    const format = window.LF.formatValueForDisplay;
    const parse = window.LF.parseNum;

    it('preserva separadores de miles con punto', () => {
      expect(format('1.234')).toBe('1.234');
      expect(format('12.345')).toBe('12.345');
      expect(format('1.234.567')).toBe('1.234.567');
    });

    it('convierte solo puntos decimales inequívocos a coma', () => {
      expect(format('0.123')).toBe('0,123');
      expect(format('1234.56')).toBe('1234,56');
      expect(format('1 234.56')).toBe('1 234,56');
    });

    it('mantiene el valor numérico antes y después del formateo', () => {
      ['1.234', '12.345', '1.234.567', '0.123', '1234.56', '1 234.56'].forEach((raw) => {
        expect(parse(format(raw))).toBe(parse(raw));
      });
    });

    it('no maquilla formatos con varios puntos mal agrupados', () => {
      expect(format('12.34.567')).toBe('12.34.567');
      expect(format('1..234')).toBe('1..234');
    });
  });

  describe('esNumericoValido: estructura y precisión coherentes con parseNum', () => {
    const valid = window.LF.esNumericoValido;

    it('acepta enteros, decimales y miles europeos bien formados', () => {
      expect(valid('1234', 8)).toBe(true);
      expect(valid('1 234', 8)).toBe(true);
      expect(valid('1.234', 8)).toBe(true);
      expect(valid('1.234.567', 8)).toBe(true);
      expect(valid('1.234,56', 8)).toBe(true);
      expect(valid('1234.56', 8)).toBe(true);
      expect(valid('0.12345678', 8)).toBe(true);
    });

    it('rechaza múltiples puntos salvo agrupación estricta de miles', () => {
      expect(valid('1.2.3', 8)).toBe(false);
      expect(valid('12.34.567', 8)).toBe(false);
      expect(valid('1..234', 8)).toBe(false);
      expect(valid('1,2,3', 8)).toBe(false);
    });

    it('aplica maxDecimales tanto a coma como a punto decimal', () => {
      expect(valid('0,12345678', 8)).toBe(true);
      expect(valid('0.12345678', 8)).toBe(true);
      expect(valid('0,123456789', 8)).toBe(false);
      expect(valid('0.123456789', 8)).toBe(false);
      expect(valid('1234.567', 2)).toBe(false);
    });
  });

  describe('safeUrl: rutas relativas no pueden escapar de origen', () => {
    const safeUrl = window.LF.safeUrl;

    it('mantiene rutas relativas explícitas y http/https', () => {
      expect(safeUrl('/tarifas/oferta')).toBe('/tarifas/oferta');
      expect(safeUrl('../oferta')).toBe('../oferta');
      expect(safeUrl('https://example.com/oferta')).toBe('https://example.com/oferta');
    });

    it('bloquea esquemas peligrosos y URLs protocol-relative', () => {
      expect(safeUrl('javascript:alert(1)')).toBe('');
      expect(safeUrl('data:text/html,x')).toBe('');
      expect(safeUrl('//evil.example')).toBe('');
    });

    it('bloquea backslashes y controles que WHATWG convertiría en cross-origin', () => {
      expect(safeUrl('/\\evil.example')).toBe('');
      expect(safeUrl('/\t/evil.example')).toBe('');
      expect(safeUrl('/\r/evil.example')).toBe('');
      expect(safeUrl('/\n/evil.example')).toBe('');
    });
  });

  describe('Clamping y Redondeo', () => {
    it('round2: Debe redondear correctamente a 2 decimales', () => {
      expect(window.LF.round2(10.456)).toBe(10.46);
      expect(window.LF.round2(10.454)).toBe(10.45);
      expect(window.LF.round2(1.005)).toBe(1.01); // Caso típico de error float
    });

    it('clamp01to370Days: Debe validar el rango de días', () => {
      const clamp = window.LF.clamp01to365Days;
      expect(clamp(15)).toBe(15);
      expect(clamp(400)).toBe(370);
      expect(clamp(-5)).toBe(1);
      expect(clamp(0)).toBe(30); // Default según código
      expect(clamp("31.5")).toBe(31);
    });
  });

  describe('assessConsumoAnualLimits: requisitos de consumo y estimación opt-in', () => {
    const tarifas = [
      { nombre: 'Máximo 4000', maxConsumoAnual: 4000 },
      { nombre: 'Tramo 4000-8000', minConsumoAnualExclusivo: 4000, maxConsumoAnual: 8000 },
      { nombre: 'Sin límite' }
    ];

    it('señala el máximo superado por los kWh registrados, pero NO excluye sin permiso', () => {
      // La decision es del usuario tambien con datos firmes: el tope lo pone la comercializadora
      // y puede negociarse, y el requisito viaja visible en la fila de la tarifa.
      const parcial = window.LF.assessConsumoAnualLimits(tarifas, { consumoKwh: 500, annualScope: false });
      expect(parcial.compatibles.map((t) => t.nombre)).toEqual(['Máximo 4000', 'Tramo 4000-8000', 'Sin límite']);

      const supera = window.LF.assessConsumoAnualLimits(tarifas, { consumoKwh: 4100, annualScope: false });
      expect(supera.excluidasReales.map((item) => item.tarifa.nombre)).toEqual(['Máximo 4000']);
      expect(supera.excluidasReales[0]).toMatchObject({ tipo: 'maximo', limiteKwh: 4000, origen: 'registrado' });
      expect(supera.excluidas).toEqual([]);
      expect(supera.compatibles.map((t) => t.nombre)).toContain('Máximo 4000');
      // Y hay algo que ofrecer, aunque no exista estimacion posible.
      expect(supera.limitsChoiceAvailable).toBe(true);
      expect(supera.limitsApplied).toBe(false);
    });

    it('excluye el máximo registrado en cuanto el usuario lo pide', () => {
      const aplicado = window.LF.assessConsumoAnualLimits(tarifas, {
        consumoKwh: 4100, annualScope: true, coveredDays: 365, applyLimits: true
      });

      expect(aplicado.limitsApplied).toBe(true);
      expect(aplicado.excluidas.map((item) => item.tarifa.nombre)).toEqual(['Máximo 4000']);
      expect(aplicado.excluidas[0].origen).toBe('registrado');
      expect(aplicado.compatibles.map((t) => t.nombre)).not.toContain('Máximo 4000');
    });

    it('sin ninguna tarifa afectada no se ofrece nada que decidir', () => {
      const holgado = window.LF.assessConsumoAnualLimits(tarifas, {
        consumoKwh: 1000, annualScope: true, coveredDays: 365
      });

      expect(holgado.limitsChoiceAvailable).toBe(false);
      expect(holgado.excluidasReales).toEqual([]);
      expect(holgado.compatibles).toEqual(tarifas);
    });

    it('no excluye nunca por un mínimo de consumo, ni con año completo', () => {
      const parcial = window.LF.assessConsumoAnualLimits(tarifas, { consumoKwh: 3000, annualScope: false });
      expect(parcial.compatibles.map((t) => t.nombre)).toContain('Tramo 4000-8000');

      const anual = window.LF.assessConsumoAnualLimits(tarifas, { consumoKwh: 4000, annualScope: true });
      expect(anual.excluidas).toEqual([]);
      expect(anual.compatibles).toEqual(tarifas);
    });

    it('informa qué cambiaría la estimación sin aplicarla por defecto', () => {
      const parcial = window.LF.assessConsumoAnualLimits(tarifas, {
        consumoKwh: 500,
        annualScope: false,
        coveredDays: 30
      });

      expect(parcial.estimatedAnnualKwh).toBeCloseTo(6083.33, 2);
      expect(parcial.estimateAvailable).toBe(true);
      expect(parcial.estimateApplied).toBe(false);
      expect(parcial.compatibles).toEqual(tarifas);
      expect(parcial.excluidas).toEqual([]);
      expect(parcial.excluidasEstimadas.map((item) => item.tarifa.nombre)).toEqual(['Máximo 4000']);
    });

    it('aplica solo máximos proyectados tras el opt-in y no recupera una exclusión real', () => {
      const estimadaAlta = window.LF.assessConsumoAnualLimits(tarifas, {
        consumoKwh: 500,
        coveredDays: 30,
        useAnnualEstimate: true
      });
      expect(estimadaAlta.estimateApplied).toBe(true);
      expect(estimadaAlta.excluidas.map((item) => item.tarifa.nombre)).toEqual(['Máximo 4000']);
      expect(estimadaAlta.excluidas[0].origen).toBe('estimacion');

      const estimadaBaja = window.LF.assessConsumoAnualLimits(tarifas, {
        consumoKwh: 100,
        coveredDays: 30,
        useAnnualEstimate: true
      });
      expect(estimadaBaja.excluidas).toEqual([]);
      expect(estimadaBaja.compatibles).toEqual(tarifas);

      // Un maximo ya superado por los kWh registrados se señala, pero tampoco se aplica solo.
      const real = window.LF.assessConsumoAnualLimits(tarifas, {
        consumoKwh: 4100,
        coveredDays: 200,
        useAnnualEstimate: false
      });
      expect(real.excluidasReales.map((item) => item.tarifa.nombre)).toEqual(['Máximo 4000']);
      expect(real.excluidasReales[0].origen).toBe('registrado');
      expect(real.excluidas).toEqual([]);

      // Con el interruptor puesto se van las dos vias a la vez, la registrada y la proyectada.
      const conLimites = window.LF.assessConsumoAnualLimits(tarifas, {
        consumoKwh: 4100,
        coveredDays: 200,
        useAnnualEstimate: true
      });
      expect(conLimites.excluidas.map((item) => item.tarifa.nombre)).toEqual(['Máximo 4000']);
      expect(conLimites.excluidas[0].origen).toBe('registrado');
    });
  });

  describe('assessConsumoAnualLimits: máximo proporcional a la potencia (maxConsumoAnualPorKw)', () => {
    const porKw = { nombre: 'Por kW 1200', maxConsumoAnualPorKw: 1200 };

    it('multiplica el tope por la potencia contratada y lo redondea a kWh con céntimos', () => {
      // 3,45 x 1200 = 4140.000000000001 en coma flotante.
      const dentro = window.LF.assessConsumoAnualLimits([porKw], {
        consumoKwh: 4140, annualScope: true, coveredDays: 365, potenciaP1Kw: 3.45, potenciaP2Kw: 3.45
      });
      expect(dentro.excluidasReales).toEqual([]);

      const fuera = window.LF.assessConsumoAnualLimits([porKw], {
        consumoKwh: 4141, annualScope: true, coveredDays: 365, potenciaP1Kw: 3.45, potenciaP2Kw: 3.45
      });
      expect(fuera.excluidasReales[0]).toEqual({
        tarifa: porKw,
        tipo: 'maximo_por_kw',
        limiteKwh: 4140,
        porKwKwh: 1200,
        potenciaKw: 3.45,
        potenciasDistintas: false,
        origen: 'registrado'
      });
      // Igual que el tope fijo: se señala, pero no sale del ranking sin permiso.
      expect(fuera.compatibles).toEqual([porKw]);
      expect(fuera.limitsChoiceAvailable).toBe(true);
    });

    it('con P1 y P2 distintas toma la menor y lo marca', () => {
      // P1=5, P2=2: con la P1 el tope seria 6.000 kWh; con la menor, 2.400.
      const r = window.LF.assessConsumoAnualLimits([porKw], {
        consumoKwh: 3000, annualScope: true, coveredDays: 365, potenciaP1Kw: 5, potenciaP2Kw: 2
      });
      expect(r.excluidasReales[0]).toMatchObject({
        tipo: 'maximo_por_kw', limiteKwh: 2400, potenciaKw: 2, potenciasDistintas: true
      });

      const aplicado = window.LF.assessConsumoAnualLimits([porKw], {
        consumoKwh: 3000, annualScope: true, coveredDays: 365, potenciaP1Kw: 5, potenciaP2Kw: 2, applyLimits: true
      });
      expect(aplicado.compatibles).toEqual([]);
    });

    it('sin potencia utilizable no inventa un tope', () => {
      for (const potencias of [{}, { potenciaP1Kw: 0, potenciaP2Kw: 0 }, { potenciaP1Kw: 'x', potenciaP2Kw: null }]) {
        const r = window.LF.assessConsumoAnualLimits([porKw], {
          consumoKwh: 99999, annualScope: true, coveredDays: 365, ...potencias
        });
        expect(r.excluidasReales).toEqual([]);
        expect(r.limitsChoiceAvailable).toBe(false);
      }
    });

    it('con tope fijo y tope por kW manda el más restrictivo', () => {
      const ambos = { nombre: 'Ambos', maxConsumoAnual: 4000, maxConsumoAnualPorKw: 1200 };
      const potenciaBaja = window.LF.assessConsumoAnualLimits([ambos], {
        consumoKwh: 3000, annualScope: true, coveredDays: 365, potenciaP1Kw: 2.3, potenciaP2Kw: 2.3
      });
      expect(potenciaBaja.excluidasReales[0]).toMatchObject({ tipo: 'maximo_por_kw', limiteKwh: 2760 });

      const potenciaAlta = window.LF.assessConsumoAnualLimits([ambos], {
        consumoKwh: 4500, annualScope: true, coveredDays: 365, potenciaP1Kw: 5.75, potenciaP2Kw: 5.75
      });
      expect(potenciaAlta.excluidasReales[0]).toMatchObject({ tipo: 'maximo', limiteKwh: 4000 });
    });

    it('la estimación anual de un periodo parcial se contrasta también con el tope por kW', () => {
      const r = window.LF.assessConsumoAnualLimits([porKw], {
        consumoKwh: 500, coveredDays: 30, potenciaP1Kw: 4.6, potenciaP2Kw: 4.6
      });
      // 500 x 365 / 30 = 6.083 kWh > 4,6 x 1200 = 5.520
      expect(r.excluidasEstimadas[0]).toMatchObject({ tipo: 'maximo_por_kw', limiteKwh: 5520, origen: 'estimacion' });
      expect(r.excluidas).toEqual([]);
    });
  });

  describe('calcPvpcBonoSocial: Lógica Fiscal PVPC', () => {
    const calc = window.LF.calcPvpcBonoSocial;

    it('Debe calcular el descuento correcto para Vulnerable (42,5%)', () => {
      const meta = { terminoFijo: 10, terminoVariable: 20, bonoSocial: 1, equipoMedida: 0.8 };
      const inputs = {
        bonoSocialOn: true,
        bonoSocialTipo: 'vulnerable',
        bonoSocialLimite: 10000,
        dias: 30,
        cPunta: 100, cLlano: 100, cValle: 100 // Consumo total 300 kWh
      };

      const res = calc(meta, inputs, window.LF_CONFIG);

      // Base descuento: Fijo(10) + Margen(0 en test) + Bono(1) + Variable(20 ya que 300kWh > limite_periodo)
      // Nota: limitePeriodo = (10000/365)*30 = 821 kWh. Como 300 < 821, bonifica los 20€ enteros.
      // Total Base Descuento = 10 + 1 + 20 = 31€
      // Descuento = 31 * 0.425 = 13.18€ (vulnerable, RDL 7/2026 y 49/2026, hasta 31/01/2027)
      expect(res.descuentoEur).toBe(13.18);
    });

    it('redondea 19,00 € × 42,5% a 8,08 € con referencia decimal independiente', () => {
      const meta = {
        terminoFijo: 19,
        costeMargenPot: 0,
        terminoVariable: 0,
        bonoSocial: 0,
        equipoMedida: 0
      };
      const inputs = {
        bonoSocialOn: true,
        bonoSocialTipo: 'vulnerable',
        bonoSocialLimite: 10000,
        dias: 30,
        cPunta: 0, cLlano: 0, cValle: 0,
        zonaFiscal: 'Península',
        p1: 4, p2: 4,
        fechaYmd: '2026-09-30'
      };

      const res = calc(meta, inputs, window.LF_CONFIG);
      expect(res.descuentoEur).toBe(8.08);
    });

    it('Debe aplicar el límite de kWh bonificables', () => {
      const meta = { terminoFijo: 10, terminoVariable: 100 }; // 100€ de energía
      const inputs = {
        bonoSocialOn: true,
        bonoSocialTipo: 'vulnerable',
        bonoSocialLimite: 365, // 1 kWh al día de límite
        dias: 30,
        cPunta: 100, cLlano: 0, cValle: 0 // 100 kWh consumo total
      };

      const res = calc(meta, inputs, window.LF_CONFIG);

      // Límite periodo = (365 / 365) * 30 = 30 kWh
      expect(res.kwhBonificable).toBe(30);
      // Ratio = 30/100 = 0.3
      expect(res.ratioBonificable).toBe(0.3);
    });

    it('Debe aplicar fiscalidad de Canarias (IGIC 0% vivienda)', () => {
      const meta = { terminoFijo: 10, terminoVariable: 20, equipoMedida: 1 };
      const inputs = { zonaFiscal: 'Canarias', viviendaCanarias: true, p1: 3.45, p2: 3.45 };

      const res = calc(meta, inputs, window.LF_CONFIG);

      expect(res.meta.usoFiscal).toBe('vivienda');
      expect(res.meta.iva).toBe(0); // Vivienda en Canarias no paga IGIC energía
    });

    it('Falla de forma explícita si no está disponible la configuración regulada del descuento', () => {
      const meta = { terminoFijo: 10, terminoVariable: 20, bonoSocial: 1 };
      const inputs = {
        bonoSocialOn: true,
        bonoSocialTipo: 'vulnerable',
        bonoSocialLimite: 10000,
        dias: 30,
        cPunta: 100,
        cLlano: 0,
        cValle: 0
      };

      expect(() => calc(meta, inputs, {})).toThrow(/getBonoSocialDiscountRate/);
    });
  });

  describe('modalScrollLock: BODY es el scroller y los locks son reentrantes', () => {
    it('preserva scroll/estilos y solo restaura al liberar el último modal', () => {
      const lock = window.LF.modalScrollLock;
      document.body.scrollTop = 320;
      document.body.style.overflow = 'auto';
      document.documentElement.style.overflow = 'clip';

      const first = lock.lock('factura');
      expect(document.body.style.overflow).toBe('hidden');
      expect(document.documentElement.style.overflow).toBe('hidden');

      document.body.scrollTop = 410;
      const second = lock.lock('csv');
      expect(lock.unlock(first)).toBe(true);
      expect(document.body.style.overflow).toBe('hidden');
      expect(document.documentElement.style.overflow).toBe('hidden');

      expect(lock.unlock(second)).toBe(true);
      expect(document.body.style.overflow).toBe('auto');
      expect(document.documentElement.style.overflow).toBe('clip');
      expect(document.body.scrollTop).toBe(320);

      document.body.style.overflow = '';
      document.documentElement.style.overflow = '';
      document.body.scrollTop = 0;
    });
  });

  // 27/08/2026: animateCounter recibe DOS cosas distintas desde lf-render.js:891-892,
  // el importe (kpiPrice) y el NOMBRE de la tarifa mas barata (kpiBest). Estaba pensada
  // solo para lo primero.
  describe('animateCounter: solo anima contadores, no etiquetas', () => {
    const animate = () => window.LF.animateCounter;

    function nuevoElemento() {
      const el = document.createElement('span');
      document.body.appendChild(el);
      return el;
    }

    it('no toca un nombre de tarifa que contiene digitos', () => {
      // `/[\d,.]+/` capturaba el "24" y animaba desde cero: el usuario veia
      // "Visalia Fija 2,32h" durante 800 ms. 79 de las 122 tarifas del catalogo llevan
      // digitos en el nombre.
      for (const nombre of ['Visalia Fija 24h', 'Plenitude +5kW', 'Octopus 3P',
                            'Imagina Base Sin Horas 4000', 'Bassols Hogar 24 horas']) {
        const el = nuevoElemento();
        animate()(el, nombre);
        expect(el.textContent, `${nombre} no debe alterarse`).toBe(nombre);
        expect(el.__animateInterval, `${nombre} no debe programar animacion`).toBeUndefined();
      }
    });

    // DEFENSA, no un fallo observable: formatMoney() del propio sitio NO pone separador
    // de millares ("1080,24 €"), asi que hoy este texto no llega. Se fija el contrato por
    // si ese formato cambia, porque el sintoma seria mudo: la cuenta subiria hasta 1,23 y
    // saltaria al valor real.
    it('un importe con separador de millares no se degrada a la unidad', () => {
      // "1.234,56" pasaba por replace(',', '.') y quedaba en 1,234: la cuenta subia
      // hasta 1,23 y saltaba de golpe al valor real.
      vi.useFakeTimers();
      try {
        const el = nuevoElemento();
        // 12.345,67 y no 1.234,56: a mitad de animacion el primero ya pasa de 10.000, asi
        // que el paso intermedio NECESITA separador de millares. Con 1.234,56 el valor
        // intermedio rondaba 617 y la asercion de formato no discriminaba nada
        // (Codex, 27/08/2026).
        animate()(el, '12.345,67 €');
        expect(el.__animateInterval).toBeDefined();   // esto SI es un contador
        vi.advanceTimersByTime(400);                  // mitad de la animacion
        const intermedio = el.textContent;
        clearInterval(el.__animateInterval);
        // Si "12.345,67" se parseara como 12,345 el contador iria por unidades.
        const num = parseFloat((intermedio.match(/[\d.,]+/) || ['0'])[0].replace(/\./g, '').replace(',', '.'));
        expect(intermedio).toContain('€');
        expect(num).toBeGreaterThan(5000);
        // Y el paso intermedio conserva el formato es-ES: sin agrupacion, la cifra
        // cambiaria de formato a media animacion.
        expect(intermedio).toMatch(/\d{2}\.\d{3},\d{2}/);
      } finally {
        vi.useRealTimers();
      }
    });

    it('respeta prefers-reduced-motion', () => {
      const original = window.matchMedia;
      window.matchMedia = (q) => ({ matches: /reduced-motion/.test(q), media: q,
        addEventListener() {}, removeEventListener() {} });
      try {
        const el = nuevoElemento();
        animate()(el, '79,12 €');
        expect(el.textContent).toBe('79,12 €');
        expect(el.__animateInterval).toBeUndefined();
      } finally {
        window.matchMedia = original;
      }
    });

    it('sigue animando un importe normal (regresion)', () => {
      const el = nuevoElemento();
      animate()(el, '79,12 €');
      expect(el.__animateInterval).toBeDefined();
      clearInterval(el.__animateInterval);
      delete el.__animateInterval;
    });
  });

  describe('assessConsumoAnualLimits: tramo de potencia (potenciaMaxKw / potenciaMinExclusivaKw)', () => {
    const bajo = { nombre: 'Plus hasta 5', potenciaMaxKw: 5 };
    const alto = { nombre: 'Plus +5kW', potenciaMinExclusivaKw: 5 };
    const libre = { nombre: 'Sin limite de potencia' };
    const todas = [bajo, alto, libre];
    const evalua = (p1, p2) => window.LF.assessConsumoAnualLimits(todas, {
      consumoKwh: 1000, annualScope: true, coveredDays: 365, potenciaP1Kw: p1, potenciaP2Kw: p2
    });

    it('con 3,45 kW excluye solo el tramo alto, sin interruptor', () => {
      const r = evalua(3.45, 3.45);
      expect(r.compatibles).toEqual([bajo, libre]);
      expect(r.excluidasPotencia.map((x) => x.tarifa.nombre)).toEqual(['Plus +5kW']);
      expect(r.excluidasPotencia[0]).toMatchObject({ tipo: 'potencia_min', limiteKw: 5, potenciaKw: 3.45 });
      // Perder la version "+5kW" (la mas cara) NO se avisa: seria ruido para casi todo el mundo.
      expect(r.excluidasPotenciaAviso).toEqual([]);
      // Aunque el usuario active los limites de consumo, la potencia no depende de ellos.
      const aplicados = window.LF.assessConsumoAnualLimits(todas, {
        consumoKwh: 1000, annualScope: true, coveredDays: 365, applyLimits: true, potenciaP1Kw: 3.45, potenciaP2Kw: 3.45
      });
      expect(aplicados.excluidasPotencia).toHaveLength(1);
      expect(r.limitsChoiceAvailable).toBe(false);
    });

    it('con 5 kW exactos rige el tramo bajo (<= 5)', () => {
      const r = evalua(5, 5);
      expect(r.compatibles).toEqual([bajo, libre]);
      expect(r.excluidasPotencia.map((x) => x.tarifa.nombre)).toEqual(['Plus +5kW']);
    });

    it('con 6 kW excluye el tramo bajo', () => {
      const r = evalua(6, 6);
      expect(r.compatibles).toEqual([alto, libre]);
      expect(r.excluidasPotencia[0]).toMatchObject({ tipo: 'potencia_max', limiteKw: 5, potenciaKw: 6 });
      // Perder la version barata "hasta 5 kW" SI se avisa.
      expect(r.excluidasPotenciaAviso.map((x) => x.tarifa.nombre)).toEqual(['Plus hasta 5']);
    });

    it('con P1 y P2 distintas rige la MAYOR', () => {
      const r = evalua(3.45, 5.5);
      expect(r.compatibles).toEqual([alto, libre]);
      expect(r.potenciaContratadaKw).toBe(5.5);
    });

    it('sin potencia válida no excluye nada', () => {
      const r = evalua(0, NaN);
      expect(r.compatibles).toEqual(todas);
      expect(r.excluidasPotencia).toEqual([]);
    });

    it('las tarifas excluidas por potencia no entran en las listas de consumo', () => {
      const r = window.LF.assessConsumoAnualLimits([{ nombre: 'Alto 100', potenciaMinExclusivaKw: 5, maxConsumoAnual: 100 }], {
        consumoKwh: 1000, annualScope: true, coveredDays: 365, potenciaP1Kw: 3, potenciaP2Kw: 3
      });
      expect(r.excluidasPotencia).toHaveLength(1);
      expect(r.excluidasReales).toEqual([]);
      expect(r.compatibles).toEqual([]);
    });
  });

});
