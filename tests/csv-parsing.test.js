import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import '../js/lf-utils.js';
import '../js/lf-csv-utils.js'; // Nueva biblioteca
import '../js/lf-csv-import.js';
import '../js/bv/bv-import.js';

describe('Resumen mensual de i-DE', () => {
  const cabecera = 'mes;potencia_punta_kW;potencia_valle_kW;consumo_punta_kWh;consumo_llano_kWh;consumo_valle_kWh';

  it('importa los consumos y días naturales en la home aunque diciembre esté al final', async () => {
    const texto = [
      cabecera,
      '2025-01;5,75;5,75;96;38,5;52',
      '2025-02;5,75;5,75;31,25;18;74',
      '2024-12;5,75;5,75;20;17;104'
    ].join('\r\n');
    const archivo = new File([texto], 'consumo_electricidad.csv');
    expect(await window.LF.procesarCSVConsumos(archivo)).toMatchObject({
      ok: true, punta: '147,25', llano: '73,50', valle: '230,00', totalKwh: '450,75',
      dias: 90, spanStartYmd: '2024-12-01', spanEndYmd: '2025-02-28',
      tieneExcedentes: false, consumosHorarios: null, isDatadisMonthly: true
    });
  });

  it('avisa de que falta un mes y excluye sus días del cálculo', async () => {
    const texto = `${cabecera}\n2025-01;5,75;5,75;12;13;14\n2025-03;5,75;5,75;20;21;22`;
    expect(await window.LF.procesarCSVConsumos(new File([texto], 'consumo_electricidad.csv')))
      .toMatchObject({
        ok: true, dias: 62, spanDays: 90,
        warnings: expect.arrayContaining([expect.stringMatching(/^Faltan en el fichero: febrero de 2025\./)])
      });
  });

  it('aplica un CSV de un solo mes sin abrir el selector ni crear curva horaria', async () => {
    const texto = `${cabecera}\n2024-02;5,75;5,75;12;13;14`;
    const archivo = new File([texto], 'consumo_electricidad.csv');
    const home = await window.LF.procesarCSVConsumos(archivo, true);
    const solar = await window.BVSim.importFile(archivo, 'Península', true);
    expect(home).toMatchObject({ ok: true, dias: 29, spanEndYmd: '2024-02-29', totalKwh: '39,00', consumosHorarios: null });
    expect(solar).toMatchObject({ ok: true, meta: { months: 1, rows: 3, isDatadisMonthly: true } });
    expect(home.seleccion).toBeUndefined();
    expect(solar.seleccion).toBeUndefined();
  });

  it('rechaza una cabecera con dos columnas de consumo punta', async () => {
    const texto = `${cabecera};consumo_punta_kWh\n2025-01;5,75;5,75;12;13;14;999`;
    expect(await window.LF.procesarCSVConsumos(new File([texto], 'consumo_electricidad.csv')))
      .toMatchObject({ ok: false, error: expect.stringMatching(/^Columna "P1" ambigua/) });
  });
});

/**
 * Tests para la refactorización de parsing CSV robusto
 * Verifican que ambos importadores (lf-csv-import.js y bv-import.js)
 * usen correctamente las funciones comunes de lf-csv-utils.js
 */
describe('CSV Utils - Parsing Robusto', () => {
  let csvUtils;

  beforeAll(() => {
    csvUtils = window.LF.csvUtils;
  });

  describe('stripBomAndTrim', () => {
    it('Debe eliminar BOM UTF-8', () => {
      const withBom = '\uFEFFCUPS';
      expect(csvUtils.stripBomAndTrim(withBom)).toBe('CUPS');
    });

    it('Debe eliminar espacios en blanco', () => {
      expect(csvUtils.stripBomAndTrim('  CUPS  ')).toBe('CUPS');
    });

    it('Debe manejar valores null/undefined', () => {
      expect(csvUtils.stripBomAndTrim(null)).toBe('');
      expect(csvUtils.stripBomAndTrim(undefined)).toBe('');
    });
  });

  describe('stripOuterQuotes', () => {
    it('Debe eliminar comillas dobles exteriores', () => {
      expect(csvUtils.stripOuterQuotes('"valor"')).toBe('valor');
    });

    it('Debe eliminar comillas simples exteriores', () => {
      expect(csvUtils.stripOuterQuotes("'valor'")).toBe('valor');
    });

    it('Debe respetar comillas internas', () => {
      expect(csvUtils.stripOuterQuotes('"valor con "comillas" internas"')).toBe('valor con "comillas" internas');
    });

    it('NO debe eliminar comillas desbalanceadas', () => {
      expect(csvUtils.stripOuterQuotes('"valor')).toBe('"valor');
    });
  });

  describe('parseNumberFlexibleCSV', () => {
    it('Debe parsear formato ES con coma decimal: 1.234,56', () => {
      expect(csvUtils.parseNumberFlexibleCSV('1.234,56')).toBe(1234.56);
    });

    it('Debe parsear formato US con punto decimal: 1,234.56', () => {
      expect(csvUtils.parseNumberFlexibleCSV('1,234.56')).toBe(1234.56);
    });

    it('Debe parsear formato simple con coma: 1234,56', () => {
      expect(csvUtils.parseNumberFlexibleCSV('1234,56')).toBe(1234.56);
    });

    it('Debe parsear formato simple con punto: 1234.56', () => {
      expect(csvUtils.parseNumberFlexibleCSV('1234.56')).toBe(1234.56);
    });

    it('Debe manejar números entrecomillados (E-REDES)', () => {
      expect(csvUtils.parseNumberFlexibleCSV('"1,234"')).toBe(1.234);
    });

    it('Debe retornar NaN para valores vacíos', () => {
      expect(csvUtils.parseNumberFlexibleCSV('')).toBeNaN();
      expect(csvUtils.parseNumberFlexibleCSV(null)).toBeNaN();
    });
  });

  describe('splitCSVLine', () => {
    it('Debe splitear CSV básico con punto y coma', () => {
      const result = csvUtils.splitCSVLine('A;B;C', ';');
      expect(result).toEqual(['A', 'B', 'C']);
    });

    it('Debe splitear CSV básico con coma', () => {
      const result = csvUtils.splitCSVLine('A,B,C', ',');
      expect(result).toEqual(['A', 'B', 'C']);
    });

    it('Debe respetar campos entrecomillados con separador interno', () => {
      const result = csvUtils.splitCSVLine('12345;"01/01/2024";1;"1,234";R', ';');
      expect(result).toEqual(['12345', '01/01/2024', '1', '1,234', 'R']);
    });

    it('Debe manejar comillas escapadas ""', () => {
      const result = csvUtils.splitCSVLine('A;"Valor con ""comillas"" escapadas";C', ';');
      expect(result).toEqual(['A', 'Valor con "comillas" escapadas', 'C']);
    });

    it('Debe manejar campos vacíos', () => {
      const result = csvUtils.splitCSVLine('A;;C', ';');
      expect(result).toEqual(['A', '', 'C']);
    });

    it('Debe manejar último campo vacío', () => {
      const result = csvUtils.splitCSVLine('A;B;', ';');
      expect(result).toEqual(['A', 'B', '']);
    });
  });

  describe('detectCSVSeparator', () => {
    it('Debe detectar punto y coma como separador', () => {
      const header = 'CUPS;Fecha;Hora;Consumo_kWh';
      expect(csvUtils.detectCSVSeparator(header)).toBe(';');
    });

    it('Debe detectar coma como separador', () => {
      const header = 'CUPS,Date,Hour,Consumption';
      expect(csvUtils.detectCSVSeparator(header)).toBe(',');
    });

    it('Debe elegir punto y coma si hay igual cantidad', () => {
      const header = 'A;B,C';
      expect(csvUtils.detectCSVSeparator(header)).toBe(';');
    });

    it('Debe asumir punto y coma si no hay separadores', () => {
      const header = 'CUPS';
      expect(csvUtils.detectCSVSeparator(header)).toBe(';');
    });
  });

  // 26/08/2026: los CSV reales de distribuidora traen metadatos (CUPS, fecha de
  // generacion, lineas vacias) ANTES de la cabecera. detectHeaderRow escanea hasta 30
  // filas para saltarselos, pero ningun test lo cubria: reducir maxRows a 1 dejaba la
  // suite entera en verde. Sin esta capacidad, un CSV con preambulo se rechaza sin que
  // el usuario entienda por que.
  describe('detectHeaderRow con preambulo', () => {
    const conPreambulo = [
      'Informe de consumos horarios',
      'CUPS: ES0000000000000000AB',
      'Generado: 26/08/2026',
      '',
      'Fecha;Hora;Consumo_kWh;Metodo_obtencion',
      '01/01/2026;1;0,345;R',
      '01/01/2026;2;0,289;R'
    ];

    it('encuentra la cabecera aunque no sea la primera linea', () => {
      const r = csvUtils.detectHeaderRow(conPreambulo, ';');
      expect(r.index).toBe(4);
      expect(r.headersNorm).toEqual(['fecha', 'hora', 'consumo_kwh', 'metodo_obtencion']);
    });

    it('deduce el separador con preambulo delante', () => {
      expect(csvUtils.detectCSVSeparatorFromLines(conPreambulo)).toBe(';');
    });

    it('no encuentra cabecera si no se le deja mirar mas alla de la primera fila', () => {
      // Fija el contrato del parametro: es lo que distingue "salta el preambulo" de
      // "solo mira la primera linea".
      expect(csvUtils.detectHeaderRow(conPreambulo, ';', 1).index).toBe(-1);
    });
  });

  // 26/08/2026, residual senyalado por Codex: el bloque de arriba cubre detectHeaderRow()
  // llamandola directamente, pero parseCSVToRows() le pasa `30` de forma EXPLICITA
  // (lf-csv-utils.js:1918-1919). Cambiar ese 30 por 1 dejaba aquellos tests en verde
  // mientras el importador real se rompia. Este caso entra por el recorrido productivo y
  // cubre de una vez separador, cabecera y volcado de filas, ademas con coma como
  // separador para no repetir el punto y coma del bloque anterior.
  describe('parseCSVToRows con preambulo (recorrido del importador)', () => {
    const csvConPreambulo = [
      'Informe de consumos',
      'CUPS: ES0000000000000000AB',
      '',
      'Fecha,Hora,Consumo_kWh,Metodo_obtencion',
      '01/01/2026,1,0.345,R',
      '01/01/2026,2,0.289,R'
    ].join('\n');

    it('salta el preambulo y deduce coma como separador', () => {
      const r = csvUtils.parseCSVToRows(csvConPreambulo);
      expect(r.separator).toBe(',');
      // headerRowIndex es el indice DENTRO de rows (la cabecera ya volcada), no el de
      // la linea original: lo que importa es que rows[0] sea la cabecera y no metadatos.
      expect(r.headerRowIndex).toBe(0);
      expect(r.rows[0][0]).toBe('Fecha');
    });

    it('devuelve la cabecera y las filas de datos, sin las lineas de metadatos', () => {
      const r = csvUtils.parseCSVToRows(csvConPreambulo);
      expect(r.rows[0]).toEqual(['Fecha', 'Hora', 'Consumo_kWh', 'Metodo_obtencion']);
      expect(r.rows).toHaveLength(3);
      expect(r.rows[1]).toEqual(['01/01/2026', '1', '0.345', 'R']);
      // Ninguna linea del preambulo se cuela como dato.
      const aplanado = JSON.stringify(r.rows);
      expect(aplanado).not.toContain('CUPS');
      expect(aplanado).not.toContain('Informe');
    });

    it('falla con un error de cabecera si el preambulo es mas largo que el escaneo', () => {
      // Fija el contrato: el importador NO adivina, avisa. 40 lineas de ruido superan
      // el maximo de 30 filas que se escanean.
      const ruido = Array.from({ length: 40 }, (_, i) => `linea de relleno ${i}`);
      const csv = [...ruido, 'Fecha,Hora,Consumo_kWh', '01/01/2026,1,0.345'].join('\n');
      expect(() => csvUtils.parseCSVToRows(csv)).toThrow(/no se pudo detectar la cabecera/i);
    });
  });

  describe('parseEnergyTableRows privacy contract', () => {
    it('No incluye CUPS ni strings libres del CSV en los registros parseados', () => {
      const cups = 'ES0021000000000000AB';
      const rows = [
        ['CUPS', 'Fecha', 'Hora', 'Consumo_kWh', 'Método'],
        [cups, '01/01/2024', '1', '1,234', 'Real']
      ];

      const result = csvUtils.parseEnergyTableRows(rows, { headerRowIndex: 0 });

      expect(result.records).toHaveLength(1);
      expect(result.records[0]).toMatchObject({
        hora: 1,
        kwh: 1.234,
        excedente: 0,
        autoconsumo: 0,
        // "Método" no es un alias de metodo de obtencion: el fichero no lo indica (null). Antes
        // valia true por defecto y la home lo presentaba como "lectura real" sin que nadie lo dijera.
        esReal: null
      });
      expect(JSON.stringify(result)).not.toContain(cups);
      expect(Object.keys(result.records[0]).join('|').toLowerCase()).not.toContain('cups');
      expect(Object.keys(result.records[0])).toEqual([
        'fecha',
        'hora',
        'kwh',
        'excedente',
        'autoconsumo',
        'periodo',
        'esReal'
      ]);
    });
  });

  describe('Visalia: curva de facturas date;hour;kwh', () => {
    it('Importa un CSV con la columna de energia llamada solo "kwh"', () => {
      const lineas = ['date;hour;kwh'];
      for (let h = 1; h <= 24; h++) lineas.push(`2026-08-11;${h};0,${String(h).padStart(2, '0')}5227144134425264`);
      const { rows, separator, headerRowIndex } = csvUtils.parseCSVToRows(lineas.join('\r\n'));
      expect(separator).toBe(';');

      const result = csvUtils.parseEnergyTableRows(rows, { headerRowIndex, separator });
      expect(result.records).toHaveLength(24);
      expect(result.records[0]).toMatchObject({ hora: 1, kwh: 0.015227144134425264, excedente: 0 });
      expect(result.records[23]).toMatchObject({ hora: 24 });
    });
  });

  describe('UFD (Naturgy): CUPS;Fecha;Hora;Consumo;Metodo_obtencion', () => {
    it('Importa la columna "Consumo" sin unidad y no guarda el CUPS', () => {
      const lineas = ['CUPS;Fecha;Hora;Consumo;Metodo_obtencion'];
      for (let h = 1; h <= 24; h++) lineas.push(`ES0000000000000000XX;01/09/2026;${h};0,07;R`);
      const { rows, separator, headerRowIndex } = csvUtils.parseCSVToRows(lineas.join('\r\n'));
      expect(separator).toBe(';');
      expect(headerRowIndex).toBe(0);

      const result = csvUtils.parseEnergyTableRows(rows, { headerRowIndex, separator });
      expect(result.records).toHaveLength(24);
      expect(result.records[0]).toMatchObject({ hora: 1, kwh: 0.07, excedente: 0, esReal: true });
      expect(JSON.stringify(result)).not.toContain('ES0000000000000000XX');
    });
  });

  describe('e-distribucion en catalan: CUPS;Data;Hora;AE_kWh;LECTURA REAL/ESTIMADA', () => {
    it('Reconoce "Data" como fecha y "LECTURA REAL/ESTIMADA" como real/estimado', () => {
      const lineas = ['CUPS;Data;Hora;AE_kWh;LECTURA REAL/ESTIMADA'];
      for (let h = 1; h <= 24; h++) lineas.push(`ES0000000000000000XX;02/03/2026;${h};0,138;${h === 5 ? 'E' : 'R'}`);
      const { rows, separator, headerRowIndex } = csvUtils.parseCSVToRows(lineas.join('\r\n'));
      expect(separator).toBe(';');
      expect(headerRowIndex).toBe(0);

      const result = csvUtils.parseEnergyTableRows(rows, { headerRowIndex, separator });
      expect(result.records).toHaveLength(24);
      expect(result.records[0]).toMatchObject({ hora: 1, kwh: 0.138, excedente: 0, esReal: true });
      expect(result.records[0].fecha.getMonth()).toBe(2);
      expect(result.records[4].esReal).toBe(false);
      expect(JSON.stringify(result)).not.toContain('ES0000000000000000XX');
    });
  });

  describe('Fecha que no avanza (UFD, 27/10/2026)', () => {
    const cabecera = ['Fecha', 'Hora', 'Consumo kWh'];
    const jornada = (fecha, repetirHora2) => {
      const filas = [];
      for (let h = 1; h <= 24; h++) {
        filas.push([fecha, String(h), '0,25']);
        if (repetirHora2 && h === 2) filas.push([fecha, '2', '0,38']);
      }
      return filas;
    };

    it('Explica que la fecha no avanza en vez de mandar a cambiar la zona', () => {
      // Misma fecha en tres jornadas completas, la primera con 25 filas como el fichero real
      const rows = [cabecera, ...jornada('27/10/2024', true), ...jornada('27/10/2024', true), ...jornada('27/10/2024', true)];
      let error;
      try { csvUtils.parseEnergyTableRows(rows, { headerRowIndex: 0, zonaFiscal: 'Canarias' }); } catch (e) { error = e; }
      expect(error).toBeDefined();
      expect(error.message).toContain('Hay filas duplicadas para la misma fecha y hora');
      expect(error.message).toContain('La fecha no avanza');
      expect(error.message).not.toContain('cambia la zona y vuelve a importarlo');
      // El slug de analitica no cambia: sigue siendo periodo-duplicado
      expect(csvUtils.csvErrorCodeForTracking(error)).toBe('periodo-duplicado');
    });

    it('Un cambio de hora legitimo conserva su consejo de zona', () => {
      // Fichero peninsular "inicio + 1" (repite la 3, como Datadis 2025) importado como Canarias.
      // Hasta el 06/11/2026 este test usaba la 2 repetida en Peninsula, que desde entonces es una
      // forma valida en Peninsula (hora etiquetada por su final, ver detectCnmcEndMarkDates).
      const dia = (fecha, repetida) => {
        const filas = [];
        for (let h = 1; h <= 24; h++) {
          filas.push([fecha, String(h), '0,25']);
          if (h === repetida) filas.push([fecha, String(h), '0,38']);
        }
        return filas;
      };
      const rows = [cabecera, ...dia('27/10/2024', 3), ...dia('28/10/2024', null)];
      let error;
      try { csvUtils.parseEnergyTableRows(rows, { headerRowIndex: 0, zonaFiscal: 'Canarias' }); } catch (e) { error = e; }
      expect(error).toBeDefined();
      expect(error.message).toContain('cambia la zona y vuelve a importarlo');
      expect(error.message).not.toContain('La fecha no avanza');
      // Diagnostico sin energia: las horas de ese dia, en el orden del fichero
      expect(error.message).toContain('Horas de ese día en el archivo (25 filas): 1, 2, 3, 3, 4,');
      expect(error.message).not.toContain('0,38');
    });
  });

  describe('Anell (distribuidora): CUPS;Fecha;Hora;Minuto;ActivaEntrante;ActivaSaliente;R1-R4 (06/11/2026)', () => {
    const CAB = 'CUPS;Fecha;Hora;Minuto;ActivaEntrante;ActivaSaliente;R1;R2;R3;R4';
    const parse = (lineas) => {
      const { rows, separator, headerRowIndex } = csvUtils.parseCSVToRows(lineas.join('\r\n'));
      return csvUtils.parseEnergyTableRows(rows, { headerRowIndex, separator, parseNumber: csvUtils.parseNumberFlexibleCSV });
    };

    it('Importa consumo y excedentes, ignora la reactiva y no guarda el CUPS', () => {
      // Primeras filas reales del informe (CUPS sustituido)
      const lineas = [CAB];
      const consumos = ['0,092', '0,083', '1,714', '1,734', '0,549', '0,082'];
      for (let h = 1; h <= 24; h++) {
        const consumo = h === 13 ? '0,000' : (consumos[h - 1] || '0,100');
        lineas.push(`ES0000000000000000XX0F;01/11/2025;${h};0;${consumo};${h === 13 ? '0,800' : '0,000'};0,000;0,000;0,000;0,350`);
      }
      const res = parse(lineas);
      expect(res.records).toHaveLength(24);
      expect(res.records[0]).toMatchObject({ hora: 1, kwh: 0.092, excedente: 0 });
      expect(res.records[2].kwh).toBe(1.714);
      expect(res.records[12].excedente).toBe(0.8);
      expect(res.hasExcedenteColumn).toBe(true);
      // R4 = 0,350 en todas las filas: si se tomase como energia, el consumo no cuadraria
      // 0,092 + 0,083 + 1,714 + 1,734 + 0,549 + 0,082 = 4,254, mas 17 horas a 0,100 (la 13 es 0)
      expect(res.records.reduce((s, r) => s + r.kwh, 0)).toBeCloseTo(5.954, 6);
      expect(JSON.stringify(res)).not.toContain('ES0000000000000000XX0F');
    });

    it('Con la columna Minuto, una curva cuartohoraria se explica como tal', () => {
      const lineas = [CAB];
      for (const m of [0, 15, 30, 45]) lineas.push(`ES1;01/11/2025;1;${m};0,100;0,000;0;0;0;0`);
      let error;
      try { parse(lineas); } catch (e) { error = e; }
      expect(error).toBeDefined();
      expect(error.message).toContain('Hay varias lecturas dentro de la misma hora');
      expect(error.message).toContain('minutos 00 y 15');
    });
  });

  describe('parseDateFlexible', () => {
    it('Debe parsear formato dd/mm/yyyy', () => {
      const date = csvUtils.parseDateFlexible('25/12/2024');
      expect(date).toBeInstanceOf(Date);
      expect(date.getFullYear()).toBe(2024);
      expect(date.getMonth()).toBe(11); // Diciembre
      expect(date.getDate()).toBe(25);
    });

    it('Debe parsear formato dd-mm-yyyy', () => {
      const date = csvUtils.parseDateFlexible('25-12-2024');
      expect(date).toBeInstanceOf(Date);
      expect(date.getFullYear()).toBe(2024);
      expect(date.getMonth()).toBe(11);
      expect(date.getDate()).toBe(25);
    });

    it('Debe parsear formato yyyy-mm-dd (ISO)', () => {
      const date = csvUtils.parseDateFlexible('2024-12-25');
      expect(date).toBeInstanceOf(Date);
      expect(date.getFullYear()).toBe(2024);
      expect(date.getMonth()).toBe(11);
      expect(date.getDate()).toBe(25);
    });

    it('Debe ignorar componente hora', () => {
      const date = csvUtils.parseDateFlexible('25/12/2024 14:30:00');
      expect(date.getFullYear()).toBe(2024);
      expect(date.getMonth()).toBe(11);
      expect(date.getDate()).toBe(25);
    });

    it('Debe retornar null para fechas inválidas', () => {
      expect(csvUtils.parseDateFlexible('invalid')).toBeNull();
      expect(csvUtils.parseDateFlexible('')).toBeNull();
      expect(csvUtils.parseDateFlexible(null)).toBeNull();
    });

    it('Debe rechazar fechas imposibles (rollover JavaScript)', () => {
      expect(csvUtils.parseDateFlexible('31/02/2025')).toBeNull();
      expect(csvUtils.parseDateFlexible('2025-02-31')).toBeNull();
      expect(csvUtils.parseDateFlexible('29/02/2025')).toBeNull();  // 2025 no es bisiesto
      expect(csvUtils.parseDateFlexible('2025-13-01')).toBeNull();  // mes 13 formato ISO
      expect(csvUtils.parseDateFlexible('31/13/2025')).toBeNull();  // mes 13 formato ES
      expect(csvUtils.parseDateFlexible('00/06/2025')).toBeNull();  // día 0
      expect(csvUtils.parseDateFlexible('2025-02-31T00:00')).toBeNull();    // ISO con T, rollover
      expect(csvUtils.parseDateFlexible('2025-02-31T00:00:00Z')).toBeNull(); // ISO con T y Z
    });

    it('Debe aceptar fecha ISO con T válida', () => {
      const date = csvUtils.parseDateFlexible('2024-02-29T00:00');
      expect(date).not.toBeNull();
      expect(date.getFullYear()).toBe(2024);
      expect(date.getMonth()).toBe(1);
      expect(date.getDate()).toBe(29);
    });

    it('Debe aceptar 29/02 en año bisiesto', () => {
      const date = csvUtils.parseDateFlexible('29/02/2024');
      expect(date).not.toBeNull();
      expect(date.getFullYear()).toBe(2024);
      expect(date.getMonth()).toBe(1);
      expect(date.getDate()).toBe(29);
    });

    it('Debe aceptar objetos Date como pass-through', () => {
      const originalDate = new Date(2024, 11, 25);
      const result = csvUtils.parseDateFlexible(originalDate);
      expect(result).toBe(originalDate);
    });
  });

  describe('getFestivosNacionales', () => {
    it('Debe retornar un Set de fechas para 2025', () => {
      const festivos = csvUtils.getFestivosNacionales(2025);
      expect(festivos).toBeInstanceOf(Set);
      expect(festivos.size).toBeGreaterThan(0);
    });

    it('Debe incluir festivos fijos (Navidad)', () => {
      const festivos = csvUtils.getFestivosNacionales(2025);
      expect(festivos.has('2025-12-25')).toBe(true);
    });

    it('NO debe incluir festivos móviles (CNMC BOE-A-2020-1066)', () => {
      // Viernes Santo 2025 = 18 de Abril (móvil)
      // La normativa CNMC excluye los festivos sin fecha fija
      const festivos = csvUtils.getFestivosNacionales(2025);
      expect(festivos.has('2025-04-18')).toBe(false);
    });

    it('Debe cachear resultados (mismo objeto para mismo año)', () => {
      const festivos1 = csvUtils.getFestivosNacionales(2025);
      const festivos2 = csvUtils.getFestivosNacionales(2025);
      expect(festivos1).toBe(festivos2);
    });

    it('Debe retornar Set vacío para años inválidos', () => {
      const festivos = csvUtils.getFestivosNacionales(NaN);
      expect(festivos).toBeInstanceOf(Set);
      expect(festivos.size).toBe(0);
    });
  });

  describe('getPeriodoHorarioCSV', () => {
    it('Debe clasificar festivo como P3 (Valle)', () => {
      const navidad = new Date(2025, 11, 25);
      expect(csvUtils.getPeriodoHorarioCSV(navidad, 12)).toBe('P3');
    });

    it('Debe clasificar fin de semana como P3 (Valle)', () => {
      const sabado = new Date(2025, 0, 4);
      expect(csvUtils.getPeriodoHorarioCSV(sabado, 12)).toBe('P3');
    });

    it('Debe clasificar hora punta laborable como P1', () => {
      const lunes = new Date(2025, 0, 8); // 8 Enero 2025 (Miercoles laborable)
      expect(csvUtils.getPeriodoHorarioCSV(lunes, 11)).toBe('P1'); // 10-11h
      expect(csvUtils.getPeriodoHorarioCSV(lunes, 20)).toBe('P1'); // 19-20h
    });

    it('Debe clasificar hora llano laborable como P2', () => {
      const lunes = new Date(2025, 0, 8); // 8 Enero 2025
      expect(csvUtils.getPeriodoHorarioCSV(lunes, 9)).toBe('P2'); // 08-09h
      expect(csvUtils.getPeriodoHorarioCSV(lunes, 16)).toBe('P2'); // 15-16h
    });

    it('Debe clasificar hora valle laborable (0-8h) como P3', () => {
      const lunes = new Date(2025, 0, 8);
      expect(csvUtils.getPeriodoHorarioCSV(lunes, 5)).toBe('P3'); // 04-05h
    });
  });
});

/**
 * Tests de integración: Verificar que ambos importadores usen correctamente
 * las funciones de csvUtils
 */
describe('Integración - lf-csv-import.js', () => {
  it('Debe parsear CSV con comillas y comas decimales', async () => {
    const csvContent = `CUPS;Fecha;Hora;Consumo_kWh;Método
ES12345;01/01/2024;1;"1,234";Real
ES12345;01/01/2024;2;"2,456";Real`;

    const blob = new Blob([csvContent], { type: 'text/csv' });
    const file = new File([blob], 'test.csv', { type: 'text/csv' });

    const resultado = await window.LF.procesarCSVConsumos(file);
    expect(resultado.totalKwh).not.toBe('NaN,00');
    expect(resultado.dias).toBe(1);
  });

  it('Debe parsear CSV con separador coma en vez de punto y coma', async () => {
    const csvContent = `CUPS,Fecha,Hora,Consumo_kWh,Método
ES12345,01/01/2024,1,1.234,Real
ES12345,01/01/2024,2,2.456,Real`;

    const blob = new Blob([csvContent], { type: 'text/csv' });
    const file = new File([blob], 'test.csv', { type: 'text/csv' });

    const resultado = await window.LF.procesarCSVConsumos(file);
    expect(resultado.totalKwh).not.toBe('NaN,00');
    expect(resultado.dias).toBe(1);
  });

  it('Debe ajustar hora 0..23 y rechazar horas fuera de rango', async () => {
    const csvContent = `CUPS;Fecha;Hora;Consumo_kWh;Método
ES12345;01/01/2024;0;"1,234";Real
ES12345;01/01/2024;26;"2,456";Real
ES12345;01/01/2024;1;"3,456";Real`;

    const blob = new Blob([csvContent], { type: 'text/csv' });
    const file = new File([blob], 'test.csv', { type: 'text/csv' });

    const resultado = await window.LF.procesarCSVConsumos(file);
    // Debe ajustar hora=0 y descartar hora=26
    expect(resultado.dias).toBe(1);
    // Total debe ser 1.234 + 3.456 = 4.69 kWh
    const totalKwhNum = parseFloat(resultado.totalKwh.replace(',', '.'));
    expect(totalKwhNum).toBeCloseTo(4.69, 2);
  });

  it('descarta una hora si los Wh declarados superan 10000 kWh tras convertirlos', async () => {
    const csvContent = `CUPS;Fecha;Hora;Consumo_Wh;Método
ES12345;01/01/2024;1;"999999999";Real
ES12345;01/01/2024;2;"1234";Real`;

    const blob = new Blob([csvContent], { type: 'text/csv' });
    const file = new File([blob], 'test.csv', { type: 'text/csv' });

    const resultado = await window.LF.procesarCSVConsumos(file);
    // Solo debe contar el registro con kwh=1.234
    const totalKwhNum = parseFloat(resultado.totalKwh.replace(',', '.'));
    expect(totalKwhNum).toBeCloseTo(1.234, 2);
    expect(resultado.warnings.some(w => w.includes('superiores a 10.000 kWh'))).toBe(true);
  });
});

// ===== DATADIS MENSUAL =====

const DATADIS_HEADER = 'CUPS;Fecha;Valle;Llano;Punta;Energia_vertida_kWh;Energia_generada_kWh;Energia_autoconsumida_kWh;Consumo_Anual';

function datadisRow(mes, valle, llano, punta, vert, gen, auto) {
  return `ES001;${mes};${valle};${llano};${punta};${vert};${gen};${auto};`;
}

function makeDatadisCSV12Months() {
  const lines = [DATADIS_HEADER];
  for (let m = 1; m <= 12; m++) {
    const mes = `2025/${String(m).padStart(2, '0')}`;
    lines.push(datadisRow(mes, 100, 50, 30, 20, 80, 60));
  }
  return lines.join('\n');
}

describe('Importación de Datadis mensual con huecos', () => {
  it('importa la parte visible de la muestra y cobra días solo de los meses con los tres tramos', async () => {
    const csvContent = [
      DATADIS_HEADER,
      'ES001;2026/01;;;;;;;;',
      'ES001;2026/02;;;;;;;;',
      'ES001;2026/03;5,7299999999999995;0,725;0,685;;;;;',
      'ES001;2026/04;;;;;;;;',
      'ES001;2026/05;13,032;0,618;0,852;;;;;',
      'ES001;2026/06;1,6440000000000001;;;;;;;',
      'ES001;2026/07;56,195;21,514;10,471;;;;;',
      'ES001;2026/08;50,379;16,212;10,674;;;;;'
    ].join('\n');
    const file = new File([csvContent], 'datadis.csv', { type: 'text/csv' });
    const resultado = await window.LF.procesarCSVConsumos(file);

    expect(resultado).toMatchObject({
      ok: true,
      dias: 124,
      spanStartYmd: '2026-03-01',
      spanEndYmd: '2026-08-31',
      isDatadisMonthly: true,
      consumosHorarios: null,
      tieneExcedentes: false
    });
    expect(resultado.valle).toBe('125,34');
    expect(resultado.llano).toBe('39,07');
    expect(resultado.punta).toBe('22,68');
    expect(resultado.warnings).toEqual(expect.arrayContaining([
      expect.stringMatching(/enero, febrero, abril y junio de 2026/),
      window.LF.csvUtils.AVISO_VERTIDO_COLUMNA_VACIA
    ]));

    window.LF.mostrarPreviewCSV(resultado);
    try {
      const modal = document.querySelector('[aria-labelledby="lfCsvPreviewTitle"]');
      expect(modal.textContent).toContain('124 días (CSV)');
      expect(modal.textContent).not.toContain('lecturas reales');
      expect(modal.querySelector('#csvImportNotices').textContent).toContain('enero, febrero, abril y junio de 2026');
      expect(modal.querySelector('#csvPvpcPeriodo').disabled).toBe(true);
    } finally {
      document.getElementById('btnCerrarCSVX')?.click();
    }
  });

  it.each(['Vertido_kWh', 'AS_kWh'])('avisa en la home y rechaza en solar si %s contiene vertido alternativo', async (columna) => {
    const csv = `${DATADIS_HEADER};${columna}\n${datadisRow('2025/03', 1, 2, 3, '', '', '')};120`;
    const file = new File([csv], 'datadis.csv', { type: 'text/csv' });
    const home = await window.LF.procesarCSVConsumos(file);
    expect(home).toMatchObject({ ok: true, totalExcedentes: '0,00' });
    expect(home.warnings.join(' ')).toMatch(new RegExp(columna, 'i'));
    expect(home.warnings.join(' ')).toContain('NO se ha usado en el cálculo');
    expect(home.warnings).not.toContain(window.LF.csvUtils.AVISO_VERTIDO_COLUMNA_VACIA);
    const solar = await window.BVSim.importFile(file);
    expect(solar).toMatchObject({ ok: false, error: expect.stringMatching(/parece representar energía solar/i) });
  });
});

describe('parseDateFlexible - formato YYYY/MM (Datadis)', () => {
  let csvUtils;
  beforeAll(() => { csvUtils = window.LF.csvUtils; });

  it('Debe parsear YYYY/MM como día 1 del mes', () => {
    const date = csvUtils.parseDateFlexible('2025/01');
    expect(date).toBeInstanceOf(Date);
    expect(date.getFullYear()).toBe(2025);
    expect(date.getMonth()).toBe(0);
    expect(date.getDate()).toBe(1);
  });

  it('Debe parsear YYYY/MM de agosto correctamente', () => {
    const date = csvUtils.parseDateFlexible('2025/08');
    expect(date.getMonth()).toBe(7);
    expect(date.getDate()).toBe(1);
  });

  it('No debe confundir YYYY/MM con YYYY/MM/DD', () => {
    const date = csvUtils.parseDateFlexible('2025/01/15');
    expect(date.getDate()).toBe(15);
  });
});

describe('isDatadisMonthlyFormat', () => {
  let csvUtils;
  beforeAll(() => { csvUtils = window.LF.csvUtils; });

  it('Detecta formato Datadis con las tres columnas solares', () => {
    const headers = ['CUPS', 'Fecha', 'Valle', 'Llano', 'Punta', 'Energia_vertida_kWh', 'Energia_generada_kWh', 'Energia_autoconsumida_kWh', 'Consumo_Anual'];
    const headersNorm = headers.map(h => csvUtils.normalizeHeaderName(h));
    expect(csvUtils.isDatadisMonthlyFormat(headersNorm)).toBe(true);
  });

  it('Detecta formato Datadis con al menos una columna solar', () => {
    const headers = ['Fecha', 'Valle', 'Llano', 'Punta', 'Energia_vertida_kWh'];
    const headersNorm = headers.map(h => csvUtils.normalizeHeaderName(h));
    expect(csvUtils.isDatadisMonthlyFormat(headersNorm)).toBe(true);
  });

  it('Rechaza CSV horario normal (sin valle/llano/punta)', () => {
    const headers = ['CUPS', 'Fecha', 'Hora', 'Consumo_kWh'];
    const headersNorm = headers.map(h => csvUtils.normalizeHeaderName(h));
    expect(csvUtils.isDatadisMonthlyFormat(headersNorm)).toBe(false);
  });

  it('Rechaza si solo tiene valle/llano/punta pero sin columna solar', () => {
    const headers = ['Fecha', 'Valle', 'Llano', 'Punta'];
    const headersNorm = headers.map(h => csvUtils.normalizeHeaderName(h));
    expect(csvUtils.isDatadisMonthlyFormat(headersNorm)).toBe(false);
  });
});

describe('parseEnergyTableRows - Datadis mensual', () => {
  let csvUtils;
  beforeAll(() => { csvUtils = window.LF.csvUtils; });

  function makeRows(dataLines) {
    return [
      ['CUPS', 'Fecha', 'Valle', 'Llano', 'Punta', 'Energia_vertida_kWh', 'Energia_generada_kWh', 'Energia_autoconsumida_kWh', 'Consumo_Anual'],
      ...dataLines
    ];
  }

  it('Produce 3 registros sintéticos por mes para 12 meses', () => {
    const rows = makeRows(
      Array.from({ length: 12 }, (_, i) => {
        const m = String(i + 1).padStart(2, '0');
        return ['ES001', `2025/${m}`, '100', '50', '30', '20', '80', '60', ''];
      })
    );
    const result = csvUtils.parseEnergyTableRows(rows);
    expect(result.isDatadisMonthly).toBe(true);
    expect(result.records).toHaveLength(36);
    expect(result.hasExcedenteColumn).toBe(true);
    expect(result.hasAutoconsumoColumn).toBe(true);
  });

  it('Asigna periodos P3/P2/P1 a los registros por mes', () => {
    const rows = makeRows([['ES001', '2025/06', '100', '50', '30', '20', '80', '60', '']]);
    const result = csvUtils.parseEnergyTableRows(rows);
    const periodos = result.records.map(r => r.periodo).sort();
    expect(periodos).toEqual(['P1', 'P2', 'P3']);
    const p3 = result.records.find(r => r.periodo === 'P3');
    expect(p3.kwh).toBe(100);
    const p2 = result.records.find(r => r.periodo === 'P2');
    expect(p2.kwh).toBe(50);
    const p1 = result.records.find(r => r.periodo === 'P1');
    expect(p1.kwh).toBe(30);
    expect(p1.excedente).toBe(20);
    expect(p1.autoconsumo).toBe(60);
  });

  it('Datadis mensual no se ve afectado por el fix de Ceuta/Melilla (regresion 14/08/2026)', () => {
    // Datadis sintetiza hora:1/11/12 -> P3/P2/P1 de forma incondicional, sin depender de
    // zonaFiscal; el fix de Ceuta/Melilla vive en parseEnergyTableRows/detectHourBase, un
    // camino de codigo distinto al que usa este formato.
    const rows = makeRows([['ES001', '2025/06', '100', '50', '30', '20', '80', '60', '']]);
    const result = csvUtils.parseEnergyTableRows(rows, { zonaFiscal: 'CeutaMelilla' });
    const periodos = result.records.map(r => r.periodo).sort();
    expect(periodos).toEqual(['P1', 'P2', 'P3']);
  });

  it('Fecha de los registros es día 1 del mes', () => {
    const rows = makeRows([['ES001', '2025/03', '100', '50', '30', '20', '80', '60', '']]);
    const result = csvUtils.parseEnergyTableRows(rows);
    result.records.forEach(r => {
      expect(r.fecha.getFullYear()).toBe(2025);
      expect(r.fecha.getMonth()).toBe(2);
      expect(r.fecha.getDate()).toBe(1);
    });
  });

  it('Lanza error si Generada ≠ Vertida + Autoconsumida (bug Codex: Generada=0, Vertida=1, Autoconsumida=1)', () => {
    const rows = makeRows([['ES001', '2025/01', '100', '50', '30', '1', '0', '1', '']]);
    expect(() => csvUtils.parseEnergyTableRows(rows)).toThrow(/inconsistentes/i);
  });

  it.each([
    ['Valle', ['ES001', '2025/01', '-100', '50', '30', '20', '40', '60', '']],
    ['Llano', ['ES001', '2025/01', '100', '-50', '30', '20', '40', '60', '']],
    ['Punta', ['ES001', '2025/01', '100', '50', '-30', '20', '40', '60', '']],
    ['Vertida', ['ES001', '2025/01', '100', '50', '30', '-20', '40', '60', '']],
    ['Generada', ['ES001', '2025/01', '100', '50', '30', '20', '-40', '60', '']],
    ['Autoconsumida', ['ES001', '2025/01', '100', '50', '30', '20', '40', '-60', '']]
  ])('rechaza %s negativo (14/08/2026)', (_campo, fila) => {
    const rows = makeRows([fila]);
    expect(() => csvUtils.parseEnergyTableRows(rows)).toThrow();
  });

  it('Lanza error si la diferencia supera 0.05 kWh', () => {
    const rows = makeRows([['ES001', '2025/01', '100', '50', '30', '20', '81', '60', '']]);
    expect(() => csvUtils.parseEnergyTableRows(rows)).toThrow(/inconsistentes/i);
  });

  it('Acepta diferencia de flotante pequeña (≤0.05 kWh)', () => {
    // gen=80.03, vert=20, auto=60 → diff=0.03 → ok
    const rows = makeRows([['ES001', '2025/01', '100', '50', '30', '20', '80,03', '60', '']]);
    expect(() => csvUtils.parseEnergyTableRows(rows)).not.toThrow();
  });

  it('Lanza error si columnas solares no son numéricas', () => {
    const rows = makeRows([['ES001', '2025/01', '100', '50', '30', 'N/A', '80', '60', '']]);
    expect(() => csvUtils.parseEnergyTableRows(rows)).toThrow(/no num/i);
  });

  it('Lanza error si una fila tiene datos pero fecha vacía', () => {
    const rows = makeRows([
      ['ES001', '2025/01', '100', '50', '30', '20', '80', '60', ''],
      ['ES001', '',        '4',   '5',  '6',  '1',  '2',  '1',  '']
    ]);
    expect(() => csvUtils.parseEnergyTableRows(rows)).toThrow(/sin fecha/i);
  });

  it('Lanza error si una fila no vacía tiene fecha inválida', () => {
    const rows = makeRows([
      ['ES001', '2025/01', '100', '50', '30', '20', '80', '60', ''],
      ['ES001', 'bad-date', '100', '50', '30', '20', '80', '60', '']
    ]);
    expect(() => csvUtils.parseEnergyTableRows(rows)).toThrow(/fecha no reconocida/i);
  });

  it('Lanza error si Valle/Llano/Punta no son numéricos', () => {
    const rows = makeRows([['ES001', '2025/01', 'N/A', '50', '30', '20', '80', '60', '']]);
    expect(() => csvUtils.parseEnergyTableRows(rows)).toThrow(/valle/i);
  });

  it('valida un valor presente aunque falte otro tramo de consumo', () => {
    const rows = makeRows([['ES001', '2025/01', '', '-1', '20', '', '', '', '']]);
    expect(() => csvUtils.parseEnergyTableRows(rows)).toThrow(/campo "Llano"/);
  });

  it('distingue los tres ceros explícitos de un mes sin datos de consumo', () => {
    const rows = makeRows([
      ['ES001', '2025/01', '', '', '', '', '', '', '100'],
      ['ES001', '2025/02', '0', '0', '0', '0', '0', '0', '100']
    ]);
    const result = csvUtils.parseEnergyTableRows(rows);
    expect(result.records).toHaveLength(3);
    expect(result.records.every(r => r.fecha.getMonth() === 1 && r.kwh === 0)).toBe(true);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('enero de 2025');
  });

  it('rechaza un mes duplicado aunque una de sus filas venga incompleta', () => {
    // Fila incompleta con 99 kWh en Valle y 90 de vertido + fila completa del mismo mes:
    // quedarse en silencio con la segunda cambiaria consumo y excedentes.
    const rows = makeRows([
      ['ES001', '2025/03', '99', '', '', '90', '90', '0', ''],
      ['ES001', '2025/03', '3', '2', '1', '0', '0', '0', '']
    ]);
    expect(() => csvUtils.parseEnergyTableRows(rows)).toThrow(/mes duplicado.*2025-03/i);
    const alReves = makeRows([
      ['ES001', '2025/03', '3', '2', '1', '0', '0', '0', ''],
      ['ES001', '2025/03', '99', '', '', '90', '90', '0', '']
    ]);
    expect(() => csvUtils.parseEnergyTableRows(alReves)).toThrow(/mes duplicado.*2025-03/i);
  });

  it('el aviso de un mes omitido menciona también sus excedentes', () => {
    const rows = makeRows([
      ['ES001', '2025/03', '99', '', '', '90', '90', '0', ''],
      ['ES001', '2025/04', '3', '2', '1', '0', '0', '0', '']
    ]);
    const result = csvUtils.parseEnergyTableRows(rows);
    expect(result.warnings[0]).toMatch(/marzo de 2025/);
    expect(result.warnings[0]).toMatch(/si los había, sus excedentes/);
    expect(result.warnings[0]).toMatch(/Con los tramos vacíos/);
  });

  it('nombra los meses sin fila entre el primero y el último', () => {
    const rows = makeRows([
      ['ES001', '2025/11', '3', '2', '1', '', '', '', ''],
      ['ES001', '2026/02', '3', '2', '1', '', '', '', '']
    ]);
    const result = csvUtils.parseEnergyTableRows(rows);
    const aviso = result.warnings.find(w => w.startsWith('Faltan en el fichero'));
    expect(aviso).toContain('diciembre de 2025');
    expect(aviso).toContain('enero de 2026');
    expect(result.warnings.some(w => /noviembre de 2025|febrero de 2026/.test(w) && w.startsWith('Faltan'))).toBe(false);
  });

  it('no dice que la columna de vertido está vacía si el vertido venía en un mes omitido', () => {
    const rows = makeRows([
      ['ES001', '2025/03', '99', '', '', '90', '90', '0', ''],
      ['ES001', '2025/04', '3', '2', '1', '', '', '', '']
    ]);
    const result = csvUtils.parseEnergyTableRows(rows);
    expect(result.warnings).not.toContain(csvUtils.AVISO_VERTIDO_COLUMNA_VACIA);
    expect(result.warnings).toContainEqual(expect.stringMatching(/solo la traen meses que se han omitido/));
  });

  it('generación y autoconsumo en un mes omitido no cuentan como vertido', () => {
    const rows = makeRows([
      ['ES001', '2025/03', '99', '', '', '', '40', '40', ''],
      ['ES001', '2025/04', '3', '2', '1', '', '', '', '']
    ]);
    const result = csvUtils.parseEnergyTableRows(rows);
    expect(result.warnings.some(w => /solo la traen meses que se han omitido/.test(w))).toBe(false);
    expect(result.warnings).toContain(csvUtils.AVISO_VERTIDO_COLUMNA_VACIA);
  });

  it('un 0 explícito de vertido en un mes omitido no se presenta como columna vacía', () => {
    const rows = makeRows([
      ['ES001', '2025/03', '99', '', '', '0', '0', '0', ''],
      ['ES001', '2025/04', '3', '2', '1', '', '', '', '']
    ]);
    const result = csvUtils.parseEnergyTableRows(rows);
    expect(result.warnings).not.toContain(csvUtils.AVISO_VERTIDO_COLUMNA_VACIA);
    expect(result.warnings.some(w => /solo la traen meses que se han omitido/.test(w))).toBe(false);
    expect(result.warnings).toContain('Los meses que se importan no traen datos de energía vertida. El resultado no incluye su compensación.');
  });

  it('un vertido no finito (1e999) en un mes omitido no cuenta como energía vertida', () => {
    const rows = makeRows([
      ['ES001', '2025/03', '99', '', '', '1e999', '', '', ''],
      ['ES001', '2025/04', '3', '2', '1', '', '', '', '']
    ]);
    const result = csvUtils.parseEnergyTableRows(rows);
    expect(result.warnings.some(w => /solo la traen meses que se han omitido/.test(w))).toBe(false);
    expect(result.warnings).toContain('Los meses que se importan no traen datos de energía vertida. El resultado no incluye su compensación.');
  });

  // Revision de Codex 26/11/2026: el cierre del mes dependia de la zona horaria del navegador.
  describe('cierre del mes en la hora civil del suministro, no la del navegador', () => {
    const filas = makeRows([
      ['ES001', '2026/09', '3', '2', '1', '', '', '', ''],
      ['ES001', '2026/10', '3', '2', '1', '', '', '', '']
    ]);
    const meses = r => [...new Set(r.records.map(x => x.fecha.getMonth() + 1))];

    it('a las 21:00 del 31/10 en Madrid (ya 1/11 en Tokio) octubre sigue abierto', () => {
      const r = csvUtils.parseEnergyTableRows(filas, { today: new Date('2026-10-31T20:00:00Z'), zonaFiscal: 'Península' });
      expect(meses(r)).toEqual([9]);
      expect(r.warnings).toContainEqual(expect.stringMatching(/aún no han terminado: octubre de 2026/));
    });

    it('a las 00:30 del 1/11 en Madrid octubre ya está cerrado en Península', () => {
      const r = csvUtils.parseEnergyTableRows(filas, { today: new Date('2026-10-31T23:30:00Z'), zonaFiscal: 'Península' });
      expect(meses(r)).toEqual([9, 10]);
    });

    it('en Canarias, y sin zona conocida, a esa hora octubre sigue abierto', () => {
      const today = new Date('2026-10-31T23:30:00Z');
      expect(meses(csvUtils.parseEnergyTableRows(filas, { today, zonaFiscal: '8742' }))).toEqual([9]);
      expect(meses(csvUtils.parseEnergyTableRows(filas, { today }))).toEqual([9]);
    });
  });

  it('no marca los tramos mensuales como lecturas reales', () => {
    const rows = makeRows([['ES001', '2025/01', '3', '2', '1', '', '', '', '']]);
    const result = csvUtils.parseEnergyTableRows(rows);
    expect(result.records.every(r => r.esReal === null)).toBe(true);
  });

  it('rechaza cabeceras económicas duplicadas, aunque la primera columna de vertido esté vacía', () => {
    const rows = makeRows([['ES001', '2025/03', '1', '2', '3', '', '', '', '', '120']]);
    rows[0].push('Energia_vertida_kWh');
    expect(() => csvUtils.parseEnergyTableRows(rows)).toThrow(/energia_vertida_kwh.*ambigua/i);
  });

  it('rechaza dos CUPS distintos en meses consecutivos sin reproducir sus valores en el error', () => {
    const rows = makeRows([
      ['ES001', '2025/03', '1', '2', '3', '', '', '', ''],
      ['ES002', '2025/04', '4', '5', '6', '', '', '', '']
    ]);
    expect(() => csvUtils.parseEnergyTableRows(rows)).toThrow(/varios suministros/i);
    try {
      csvUtils.parseEnergyTableRows(rows);
    } catch (error) {
      expect(error.message).not.toMatch(/ES001|ES002/);
    }
  });

  it('usa solo meses cerrados y avisa si el fichero aporta el mes en curso u otro posterior', () => {
    const rows = makeRows([
      ['ES001', '2025/10', '1', '2', '3', '', '', '', ''],
      ['es001', '2025/11', '4', '5', '6', '10', '10', '0', ''],
      ['ES001', '2026/01', '0', '0', '0', '', '', '', '']
    ]);
    const today = new Date(2025, 10, 26);
    const result = csvUtils.parseEnergyTableRows(rows, { today });
    expect(result.records).toHaveLength(3);
    expect(result.records.every(r => r.fecha.getMonth() === 9)).toBe(true);
    expect(result.warnings).toContainEqual(expect.stringMatching(/aún no han terminado: noviembre de 2025 y enero de 2026/));
    expect(result.warnings.some(warning => warning.startsWith('Faltan en el fichero'))).toBe(false);
    expect(() => csvUtils.parseEnergyTableRows([rows[0], rows[2]], { today })).toThrow(/descarga meses completos/i);
  });

  it('rechaza una fecha con día distinto del primero en un resumen mensual', () => {
    const rows = makeRows([['ES001', '2025/03/25', '1', '2', '3', '', '', '', '']]);
    expect(() => csvUtils.parseEnergyTableRows(rows)).toThrow(/fecha no reconocida/i);
  });

  it('falla si ningún mes trae los tres tramos de consumo', () => {
    const rows = makeRows([['ES001', '2025/01', '10', '', '', '', '', '', '']]);
    expect(() => csvUtils.parseEnergyTableRows(rows)).toThrow(/no se encontraron filas de datos válidas/i);
  });

  it('no da por hecho un vertido cero en un mes si el fichero sí trae datos solares en otro', () => {
    const rows = makeRows([
      ['ES001', '2025/01', '100', '50', '30', '', '', '', ''],
      ['ES001', '2025/02', '100', '50', '30', '20', '80', '60', '']
    ]);
    expect(() => csvUtils.parseEnergyTableRows(rows)).toThrow(/enero 2025.*generación solar/i);
  });

  it('Lanza error si falta alguna de las tres columnas de generación solar', () => {
    // Tiene Vertida pero le faltan Generada y Autoconsumida
    // → isDatadisMonthlyFormat devuelve true, pero parseDatadisMonthlyRows detecta que faltan
    const rowsNoSolar = [
      ['Fecha', 'Valle', 'Llano', 'Punta', 'Energia_vertida_kWh'],
      ['2025/01', '100', '50', '30', '20']
    ];
    expect(() => csvUtils.parseEnergyTableRows(rowsNoSolar)).toThrow(/tres columnas/i);
  });
});

describe('validateCsvSpanFromRecords - Datadis mensual', () => {
  let csvUtils;
  beforeAll(() => { csvUtils = window.LF.csvUtils; });

  function makeDatadisRecords12Months() {
    return Array.from({ length: 12 }, (_, i) => ({
      fecha: new Date(2025, i, 1)
    }));
  }

  it('Sin flag: span enero-diciembre = 335 días (día 1 a día 1)', () => {
    const records = makeDatadisRecords12Months();
    const result = csvUtils.validateCsvSpanFromRecords(records, { maxDays: 370 });
    expect(result.ok).toBe(true);
    expect(result.spanDays).toBeLessThan(366);
  });

  it('Con isDatadisMonthly: span usa último día de diciembre (≈365)', () => {
    const records = makeDatadisRecords12Months();
    const result = csvUtils.validateCsvSpanFromRecords(records, { maxDays: 370, isDatadisMonthly: true });
    expect(result.ok).toBe(true);
    expect(result.spanDays).toBeGreaterThanOrEqual(365);
    expect(result.endYmd).toBe('2025-12-31');
  });

  it('Con isDatadisMonthly: detecta 12 meses correctamente', () => {
    const records = makeDatadisRecords12Months();
    const result = csvUtils.validateCsvSpanFromRecords(records, { maxDays: 370, isDatadisMonthly: true });
    expect(result.monthsDistinct).toBe(12);
  });
});

describe('Regresión: CSV horario estándar no afectado por cambios Datadis', () => {
  it('CSV horario Endesa sigue parseando igual', async () => {
    const csvContent = `CUPS;Fecha;Hora;Consumo_kWh;Método
ES12345;01/06/2025;1;1,234;Real
ES12345;01/06/2025;2;2,100;Real`;
    const blob = new Blob([csvContent], { type: 'text/csv' });
    const file = new File([blob], 'endesa.csv', { type: 'text/csv' });
    const resultado = await window.LF.procesarCSVConsumos(file);
    expect(resultado.ok).toBe(true);
    expect(resultado.isDatadisMonthly).toBeFalsy();
    expect(resultado.dias).toBe(1);
    const total = parseFloat(resultado.totalKwh.replace(',', '.'));
    expect(total).toBeCloseTo(3.334, 2);
  });
});

// ===== BV-IMPORT.JS: MATRIZ HORARIA CON HORA 25 (DST) =====

function buildMatrixHeaderRow({ withH25 = false } = {}) {
  const base = ['FECHA', ...Array.from({ length: 24 }, (_, i) => `H${String(i + 1).padStart(2, '0')}`)];
  return withH25 ? [...base, 'H25'] : base;
}

function mockXLSXWithData(data) {
  global.XLSX = {
    read: vi.fn(() => ({ SheetNames: ['Sheet1'], Sheets: { Sheet1: {} } })),
    utils: { sheet_to_json: vi.fn(() => data) }
  };
}

describe('bv-import.js - matriz horaria E-REDES con hora 25 (DST)', () => {
  afterEach(() => {
    delete global.XLSX;
  });

  // OJO: la cabecera tiene que DECLARAR H25. Hasta el 25/07/2026 este test construia una
  // cabecera que solo llegaba a H24 y añadia un 25 valor suelto, con lo que congelaba el
  // bug de que cualquier columna final (p.ej. un total diario) entrase como hora 25.
  it('incluye la hora 25 cuando la cabecera declara H25 y la fecha es el cambio horario', async () => {
    const header = buildMatrixHeaderRow({ withH25: true });
    const dataRow = ['27/10/2024', ...Array.from({ length: 24 }, () => '1'), '5'];
    mockXLSXWithData([header, dataRow]);

    const file = new File(['dummy'], 'matriz.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    const result = await window.BVSim.importFile(file, 'Península');

    expect(result.ok).toBe(true);
    expect(result.records).toHaveLength(25);
    const hora25 = result.records.find((r) => r.hora === 25);
    expect(hora25).toBeDefined();
    expect(hora25.kwh).toBe(5);
  });

  it('ignora H25 vacía/null sin romper los 24 registros normales', async () => {
    const header = buildMatrixHeaderRow();
    // Sin columna 25: la fila termina en H24 (índice 24), igual que exportan
    // muchas distribuidoras fuera del cambio de hora de octubre.
    const dataRowSinH25 = ['27/10/2024', ...Array.from({ length: 24 }, () => '1')];
    mockXLSXWithData([header, dataRowSinH25]);

    const file = new File(['dummy'], 'matriz-sin-h25.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    const result = await window.BVSim.importFile(file, 'Península');

    expect(result.ok).toBe(true);
    expect(result.records).toHaveLength(24);
    expect(result.records.some((r) => r.hora === 25)).toBe(false);
  });
});

// ===== INV/VER ENTRECOMILLADO (resolución DST en formato hora 0-23) =====

describe('parseEnergyTableRows - cambio de octubre en formato 0-23', () => {
  let csvUtils;
  beforeAll(() => { csvUtils = window.LF.csvUtils; });

  it('usa INV/VER para separar las dos ocurrencias de la hora 2 peninsular', () => {
    const rows = [
      ['FECHA', 'HORA', 'CONSUMO_KWH', 'INV_VER'],
      ['27/10/2024', '0', '9', '0'],   // fuerza hourBase=zero (hora cruda 0 => hora 1)
      ['27/10/2024', '2', '11', '1'],   // 1ª aparición: horario de verano
      ['27/10/2024', '2', '12', '"0"'] // 2ª aparición: horario de invierno, entrecomillado
    ];

    const result = csvUtils.parseEnergyTableRows(rows, { headerRowIndex: 0 });

    const primera = result.records.find((r) => r.kwh === 11);
    const segunda = result.records.find((r) => r.kwh === 12);

    expect(primera).toBeDefined();
    expect(segunda).toBeDefined();
    expect(primera.hora).toBe(3);
    expect(segunda.hora).toBe(25);
  });

  it('usa la hora 1 como repetida en Canarias', () => {
    const rows = [
      ['FECHA', 'HORA', 'CONSUMO_KWH', 'INV_VER'],
      ['27/10/2024', '0', '9', '1'],
      ['27/10/2024', '1', '11', '1'],
      ['27/10/2024', '1', '12', '0']
    ];

    const result = csvUtils.parseEnergyTableRows(rows, {
      headerRowIndex: 0,
      zonaFiscal: 'Canarias'
    });

    expect(result.records.find((r) => r.kwh === 11).hora).toBe(2);
    expect(result.records.find((r) => r.kwh === 12).hora).toBe(25);
  });

  it('desambigua por orden una fecha-hora repetida aunque no exista INV/VER', () => {
    const rows = [
      ['FECHA_HORA', 'CONSUMO_KWH'],
      ['27/10/2024 00:00', '9'],
      ['27/10/2024 02:00', '11'],
      ['27/10/2024 02:00', '12']
    ];

    const result = csvUtils.parseEnergyTableRows(rows, { headerRowIndex: 0 });

    expect(result.records.find((r) => r.kwh === 11).hora).toBe(3);
    expect(result.records.find((r) => r.kwh === 12).hora).toBe(25);
  });
});

describe('parseEnergyTableRows - validez temporal de hora 25', () => {
  it('descarta H25 fuera del último domingo de octubre y conserva las horas normales', () => {
    const rows = [
      ['FECHA', 'HORA', 'CONSUMO_KWH'],
      ...Array.from({ length: 24 }, (_, i) => ['02/06/2025', String(i + 1), '1']),
      ['02/06/2025', '25', '5']
    ];

    const result = window.LF.csvUtils.parseEnergyTableRows(rows, { headerRowIndex: 0 });

    expect(result.records).toHaveLength(24);
    expect(result.records.some((r) => r.hora === 25)).toBe(false);
    expect(result.warnings.some((warning) => /hora 25.*cambio de hora de octubre/i.test(warning))).toBe(true);
  });
});

describe('Deteccion de periodos duplicados (14/08/2026)', () => {
  let csvUtils;
  beforeAll(() => { csvUtils = window.LF.csvUtils; });

  it('rechaza fecha+hora duplicada con valores distintos fuera de cualquier cambio de hora', () => {
    const rows = [
      ['FECHA', 'HORA', 'CONSUMO_KWH'],
      ['01/06/2026', '5', '1'],
      ['01/06/2026', '5', '2']
    ];
    expect(() => csvUtils.parseEnergyTableRows(rows, { headerRowIndex: 0 })).toThrow(/duplicad/i);
  });

  it('ignora filas repetidas identicas (Viesgo exporta dias enteros dos veces) y avisa', () => {
    const rows = [
      ['FECHA', 'HORA', 'CONSUMO_KWH'],
      ['01/06/2026', '5', '1'],
      ['01/06/2026', '6', '2'],
      ['01/06/2026', '5', '1']
    ];
    const r = csvUtils.parseEnergyTableRows(rows, { headerRowIndex: 0 });
    expect(r.records).toHaveLength(2);
    expect(r.records.reduce((a, x) => a + x.kwh, 0)).toBe(3);
    expect(r.warnings.some((w) => /Se ignoraron 1 filas repetidas/.test(w))).toBe(true);
  });

  // Revision ChatGPT 07/11/2026: la identidad es la fila cruda, no los valores interpretados.
  describe('solo absorbe copias identicas celda a celda', () => {
    const parse = (rows) => csvUtils.parseEnergyTableRows(rows, { headerRowIndex: 0, zonaFiscal: 'Península' });

    it('minuto vacio frente a minuto conocido con el mismo consumo: cancela, no pierde energia', () => {
      const rows = [
        ['FECHA', 'HORA', 'MINUTO', 'CONSUMO_KWH'],
        ['01/06/2026', '10', '', '0,25'],
        ['01/06/2026', '10', '15', '0,25'],
        ['01/06/2026', '10', '30', '0,25'],
        ['01/06/2026', '10', '45', '0,25']
      ];
      expect(() => parse(rows)).toThrow(/duplicad|varias lecturas/i);
    });

    it('mismo consumo con distinto periodo tarifario: cancela', () => {
      const rows = [
        ['FECHA', 'HORA', 'CONSUMO_KWH', 'PERIODO_TARIFARIO'],
        ['01/06/2026', '12', '1', 'P1'],
        ['01/06/2026', '12', '1', 'P3']
      ];
      expect(() => parse(rows)).toThrow(/duplicad/i);
    });

    it('mismo consumo con distinta marca real/estimada: cancela', () => {
      const rows = [
        ['FECHA', 'HORA', 'CONSUMO_KWH', 'METODO_OBTENCION'],
        ['01/06/2026', '12', '1', 'R'],
        ['01/06/2026', '12', '1', 'E']
      ];
      expect(() => parse(rows)).toThrow(/duplicad/i);
    });

    it('excedente vacio frente a cero explicito: cancela', () => {
      const rows = [
        ['FECHA', 'HORA', 'CONSUMO_KWH', 'EXCEDENTE_KWH'],
        ['01/06/2026', '12', '1', ''],
        ['01/06/2026', '12', '1', '0']
      ];
      expect(() => parse(rows)).toThrow(/duplicad/i);
    });

    it('la copia ignorada no infla los avisos de celdas vacias ni de neteo', () => {
      const rows = [
        ['FECHA', 'HORA', 'CONSUMO_KWH', 'EXCEDENTE_KWH'],
        ['01/06/2026', '11', '', '0'],
        ['01/06/2026', '12', '1', '0,5'],
        ['01/06/2026', '11', '', '0'],
        ['01/06/2026', '12', '1', '0,5']
      ];
      const r = parse(rows);
      expect(r.records).toHaveLength(2);
      expect(r.warnings.some((w) => /Se encontraron 1 celdas vacías/.test(w))).toBe(true);
      expect(r.warnings.some((w) => /Neteo horario aplicado en 1 filas/.test(w))).toBe(true);
      expect(r.warnings.some((w) => /Se ignoraron 2 filas repetidas/.test(w))).toBe(true);
    });

    it('tres copias del mismo fichero no caen en el umbral de "la mayoria de filas no se pudo interpretar"', () => {
      const dia = Array.from({ length: 24 }, (_, i) => ['01/06/2026', String(i + 1), '0,3']);
      const r = parse([['FECHA', 'HORA', 'CONSUMO_KWH'], ...dia, ...dia, ...dia]);
      expect(r.records).toHaveLength(24);
      expect(r.warnings.some((w) => /Se ignoraron 48 filas repetidas/.test(w))).toBe(true);
    });

    it('copias pegadas a su original (cuartohoraria sin minutos con cuartos iguales): cancela', () => {
      const rows = [
        ['FECHA', 'HORA', 'CONSUMO_KWH'],
        ['01/06/2026', '9', '0,2'],
        ['01/06/2026', '10', '0,125'],
        ['01/06/2026', '10', '0,125'],
        ['01/06/2026', '10', '0,125'],
        ['01/06/2026', '10', '0,125']
      ];
      expect(() => parse(rows)).toThrow(/duplicad/i);
    });

    it('una fila invalida entre el original y su copia no rompe la proteccion de copias pegadas', () => {
      const rows = [
        ['FECHA', 'HORA', 'CONSUMO_KWH'],
        ['01/06/2026', '10', '0,125'],
        ['01/06/2026', '11', 'texto'],
        ['01/06/2026', '10', '0,125']
      ];
      expect(() => parse(rows)).toThrow(/duplicad/i);
    });

    it('la firma conserva los limites de celda (sin colisiones por separador)', () => {
      const rows = [
        ['FECHA', 'HORA', 'CONSUMO_KWH', 'NOTA', 'OTRA'],
        ['01/06/2026', '10', '1', 'A\u0001B', 'C'],
        ['01/06/2026', '11', '1', 'x', 'x'],
        ['01/06/2026', '10', '1', 'A', 'B\u0001C']
      ];
      expect(() => parse(rows)).toThrow(/duplicad/i);
    });

    it('un autoconsumo no numerico o negativo se avisa en vez de ponerse a 0 en silencio', () => {
      const rows = [
        ['FECHA', 'HORA', 'CONSUMO_KWH', 'AUTOCONSUMO_KWH'],
        ['01/06/2026', '10', '1', 'texto'],
        ['01/06/2026', '11', '1', '-2'],
        ['01/06/2026', '12', '1', ''],
        ['01/06/2026', '13', '1', '0,5']
      ];
      const r = parse(rows);
      expect(r.records).toHaveLength(4);
      expect(r.warnings.some((w) => /Se encontraron 2 valores no válidos o negativos/.test(w))).toBe(true);
    });

    it('el dia del cambio de hora de octubre una fila identica repetida sigue cancelando', () => {
      const rows = [
        ['FECHA', 'HORA', 'CONSUMO_KWH'],
        ['25/10/2026', '5', '1'],
        ['25/10/2026', '5', '1']
      ];
      expect(() => parse(rows)).toThrow(/duplicad/i);
    });
  });

  it('una fila invalida no bloquea una fila valida posterior con la misma fecha/hora', () => {
    const rows = [
      ['FECHA', 'HORA', 'CONSUMO_KWH'],
      ['01/06/2026', '5', 'texto-no-numerico'],
      ['01/06/2026', '5', '3']
    ];
    const result = csvUtils.parseEnergyTableRows(rows, { headerRowIndex: 0 });
    expect(result.records).toHaveLength(1);
    expect(result.records[0].kwh).toBe(3);
  });

  it('rechaza una H25 duplicada de verdad (dos filas marcadas invierno para la misma fecha)', () => {
    const rows = [
      ['FECHA', 'HORA', 'CONSUMO_KWH', 'INV_VER'],
      ['27/10/2024', '0', '9', '0'],
      ['27/10/2024', '2', '11', '0'],
      ['27/10/2024', '2', '12', '0']
    ];
    expect(() => csvUtils.parseEnergyTableRows(rows, { headerRowIndex: 0 })).toThrow(/duplicad/i);
  });

  it('rechaza un dia duplicado en formato matriz', () => {
    const HDR = ['Fecha', ...Array.from({ length: 24 }, (_, i) => 'H' + String(i + 1).padStart(2, '0'))];
    const fila = ['01/06/2026', ...Array(24).fill('1')];
    expect(() => csvUtils.parseHourlyMatrixRows([HDR, fila, fila.slice()], 0)).toThrow(/duplicad/i);
  });

  it('fila matriz sin registros validos no bloquea una fila valida posterior del mismo dia', () => {
    const HDR = ['Fecha', ...Array.from({ length: 24 }, (_, i) => 'H' + String(i + 1).padStart(2, '0'))];
    const filaInvalida = ['01/06/2026', ...Array(24).fill('99999')]; // fuera de rango, 0 registros
    const filaValidaMismoDia = ['01/06/2026', ...Array(24).fill('1')];
    const filaValidaOtroDia = ['02/06/2026', ...Array(24).fill('1')]; // dilucion, evita el umbral 50% invalido/no-vacio
    const result = csvUtils.parseHourlyMatrixRows(
      [HDR, filaInvalida, filaValidaMismoDia, filaValidaOtroDia],
      0
    );
    expect(result.records.filter((r) => r.fecha.getDate() === 1)).toHaveLength(24);
  });

  it('rechaza un mes duplicado en formato Datadis mensual', () => {
    const header = ['CUPS', 'Fecha', 'Valle', 'Llano', 'Punta', 'Energia_vertida_kWh', 'Energia_generada_kWh', 'Energia_autoconsumida_kWh', 'Consumo_Anual'];
    const rows = [
      header,
      ['ES001', '2025/01', '100', '50', '30', '20', '80', '60', ''],
      ['ES001', '2025/01', '100', '50', '30', '20', '80', '60', '']
    ];
    expect(() => csvUtils.parseEnergyTableRows(rows)).toThrow(/duplicad/i);
  });

  it('un mes Datadis invalido no se registra como visto: el error sigue siendo el original', () => {
    const header = ['CUPS', 'Fecha', 'Valle', 'Llano', 'Punta', 'Energia_vertida_kWh', 'Energia_generada_kWh', 'Energia_autoconsumida_kWh', 'Consumo_Anual'];
    const rows = [
      header,
      // Generada (0) != Vertida (1) + Autoconsumida (1) -> lanza 'inconsistentes' antes
      // de llegar a la comprobacion de mes duplicado.
      ['ES001', '2025/01', '100', '50', '30', '1', '0', '1', ''],
      ['ES001', '2025/01', '100', '50', '30', '20', '80', '60', '']
    ];
    expect(() => csvUtils.parseEnergyTableRows(rows)).toThrow(/inconsistentes/i);
  });
});

// ===== COSIDO DE LOS DOS EXTREMOS (13 MESES) =====
// Un año que empieza a mitad de mes toca 13 meses naturales: el primero y el ultimo son el
// mismo mes del año, partido en dos tramos. Antes se descartaba un extremo, lo que tiraba entre
// 9 y 20 dias reales y dejaba el periodo por debajo del año.
describe('validateCsvSpanFromRecords - mes partido en dos tramos', () => {
  let csvUtils;
  beforeAll(() => { csvUtils = window.LF.csvUtils; });

  function buildHourlyRange(start, end) {
    const records = [];
    let cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate());
    const last = new Date(end.getFullYear(), end.getMonth(), end.getDate());
    while (cursor <= last) {
      for (let hora = 1; hora <= 24; hora += 1) {
        records.push({ fecha: new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate()), hora, kwh: 0.5 });
      }
      cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + 1);
    }
    return records;
  }

  const solarOptions = { maxDays: 370, requireExactly12Months: true, coverageThreshold: 80 };
  const diasCiviles = (records) => new Set(records.map((r) => r.fecha.toDateString())).size;

  it('no descarta ningun mes en un año exacto que empieza a mitad de mes', () => {
    const records = buildHourlyRange(new Date(2025, 8, 11), new Date(2026, 8, 10));
    const result = csvUtils.validateCsvSpanFromRecords(records, solarOptions);

    expect(result.ok).toBe(true);
    expect(result.monthsDistinct).toBe(13);
    expect(result.monthsToDrop).toEqual([]);
    expect(result.stitch).toMatchObject({
      targetKey: '2026-09',
      olderKey: '2025-09',
      sourceKeys: ['2025-09', '2026-09'],
      stitchedDays: 30,
      daysInMonth: 30
    });
    expect(result.stitch.olderDaysDropped).toEqual([]);
    expect(result.warning).toContain('365 días de datos');
  });

  it('los dos tramos componen el mes natural completo sin solapar dias', () => {
    const records = buildHourlyRange(new Date(2025, 8, 11), new Date(2026, 8, 10));
    const result = csvUtils.validateCsvSpanFromRecords(records, solarOptions);
    const kept = csvUtils.applyEdgeStitchPlan(records, result.stitch);

    const diasDelMesCosido = kept
      .filter((r) => result.stitch.sourceKeys.includes(`${r.fecha.getFullYear()}-${String(r.fecha.getMonth() + 1).padStart(2, '0')}`))
      .map((r) => r.fecha.getDate());

    expect(new Set(diasDelMesCosido).size).toBe(30);
    expect(diasCiviles(kept)).toBe(365);
  });

  it('descarta del tramo antiguo el dia que el tramo reciente repite (archivo de 366 dias)', () => {
    const records = buildHourlyRange(new Date(2025, 8, 11), new Date(2026, 8, 11));
    const result = csvUtils.validateCsvSpanFromRecords(records, solarOptions);

    expect(result.spanDays).toBe(366);
    expect(result.stitch.olderDaysOverlap).toEqual([11]);
    expect(result.stitch.olderDaysOverflow).toEqual([]);
    expect(result.stitch.stitchedDays).toBe(30);

    const kept = csvUtils.applyEdgeStitchPlan(records, result.stitch);
    expect(diasCiviles(kept)).toBe(365);
    // El dia repetido se quita del tramo ANTIGUO: el reciente manda.
    expect(kept.some((r) => r.fecha.getFullYear() === 2025 && r.fecha.getMonth() === 8 && r.fecha.getDate() === 11)).toBe(false);
    expect(kept.some((r) => r.fecha.getFullYear() === 2026 && r.fecha.getMonth() === 8 && r.fecha.getDate() === 11)).toBe(true);
  });

  it('conserva el 29 de febrero eligiendo como destino el mes que puede albergarlo', () => {
    // Regresion: tomar siempre el extremo reciente como destino hacia que el 29 de febrero no
    // "cupiera" en un febrero de 28 dias y se tirase un dia legitimo.
    const records = buildHourlyRange(new Date(2024, 1, 13), new Date(2025, 1, 12));
    const result = csvUtils.validateCsvSpanFromRecords(records, solarOptions);

    expect(result.stitch).toMatchObject({ targetKey: '2024-02', daysInMonth: 29, stitchedDays: 29 });
    expect(result.stitch.olderDaysOverflow).toEqual([]);
    expect(result.stitch.olderDaysOverlap).toEqual([]);
    expect(result.monthsUsed).toHaveLength(12);
    expect(result.monthsUsed[0]).toBe('2024-02');
    expect(result.monthsUsed[11]).toBe('2025-01');

    const kept = csvUtils.applyEdgeStitchPlan(records, result.stitch);
    expect(kept.some((r) => r.fecha.getMonth() === 1 && r.fecha.getDate() === 29)).toBe(true);
    expect(diasCiviles(kept)).toBe(366);
  });

  it('un historico de 365 dias exactos que cruza un bisiesto sigue simulando 365 dias', () => {
    // El caso que destapo el fallo: 13/02/2024 -> 11/02/2025 son 365 dias y quedaban en 364.
    const records = buildHourlyRange(new Date(2024, 1, 13), new Date(2025, 1, 11));
    expect(diasCiviles(records)).toBe(365);

    const result = csvUtils.validateCsvSpanFromRecords(records, solarOptions);
    const kept = csvUtils.applyEdgeStitchPlan(records, result.stitch);

    expect(diasCiviles(kept)).toBe(365);
    expect(result.stitch.targetKey).toBe('2024-02');
  });

  it('con meses de igual duracion el destino sigue siendo el tramo reciente', () => {
    // El empate cubre todos los meses salvo febrero con bisiesto por medio: no debe cambiar el
    // criterio anterior, que conserva la etiqueta del año mas reciente.
    const records = buildHourlyRange(new Date(2025, 8, 11), new Date(2026, 8, 10));
    const result = csvUtils.validateCsvSpanFromRecords(records, solarOptions);

    expect(result.stitch.targetKey).toBe('2026-09');
    expect(result.monthsUsed[0]).toBe('2025-10');
    expect(result.monthsUsed[11]).toBe('2026-09');
  });

  it('12 meses o menos no generan plan de cosido', () => {
    const records = buildHourlyRange(new Date(2025, 9, 1), new Date(2026, 8, 30));
    const result = csvUtils.validateCsvSpanFromRecords(records, solarOptions);

    expect(result.ok).toBe(true);
    expect(result.monthsDistinct).toBe(12);
    expect(result.stitch).toBeUndefined();
    expect(result.monthsToDrop).toEqual([]);
  });

  it('buildEdgeStitchPlan devuelve null si los extremos no son el mismo mes del año', () => {
    const records = buildHourlyRange(new Date(2025, 8, 11), new Date(2026, 7, 31));
    expect(csvUtils.buildEdgeStitchPlan(records, '2025-09', '2026-08')).toBeNull();
    expect(csvUtils.buildEdgeStitchPlan(records, '2025-09', '2025-09')).toBeNull();
  });

  it('applyEdgeStitchPlan deja los registros intactos sin dias que recortar', () => {
    const records = buildHourlyRange(new Date(2025, 8, 11), new Date(2026, 8, 10));
    const result = csvUtils.validateCsvSpanFromRecords(records, solarOptions);
    expect(csvUtils.applyEdgeStitchPlan(records, result.stitch)).toBe(records);
  });

  it('el comparador principal sigue usando los 13 meses sin coser ni descartar', () => {
    const records = buildHourlyRange(new Date(2025, 8, 11), new Date(2026, 8, 10));
    const result = csvUtils.validateCsvSpanFromRecords(records, { maxDays: 370, requireExactly12Months: false });

    expect(result.ok).toBe(true);
    expect(result.monthsDistinct).toBe(13);
    expect(result.monthsToDrop).toEqual([]);
    expect(result.stitch).toBeUndefined();
    expect(result.info).toContain('TODOS los datos');
  });
});
