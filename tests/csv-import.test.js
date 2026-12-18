import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';

/**
 * @vitest-environment jsdom
 */

// 1. Mock de dependencias globales
global.window = {
  LF: {
    toast: vi.fn(),
    formatMoney: vi.fn(),
    round2: (n) => Math.round(n * 100) / 100,
    // Aquí inyectaremos los mocks de csvUtils
    csvUtils: {}
  },
  // Mock para lazy load
  document: {
    createElement: vi.fn(() => ({})),
    head: { appendChild: vi.fn() },
    baseURI: 'http://localhost'
  }
};
vi.stubGlobal('document', global.window.document);
global.lfDbg = vi.fn();

// 2. Mock FileReader
class MockFileReader {
  readAsText(file) {
    setTimeout(() => {
      if (file.name.includes('error')) {
        this.onerror();
      } else {
        this.onload({ target: { result: file._content || '' } });
      }
    }, 5);
  }
  readAsArrayBuffer(file) {
    setTimeout(() => {
       if (file.name.includes('error')) {
        this.onerror();
      } else {
        this.onload({ target: { result: new ArrayBuffer(8) } });
      }
    }, 5);
  }
}
global.FileReader = MockFileReader;

// 3. Cargar lf-csv-utils.js (dependencia real)
const utilsCode = fs.readFileSync(path.resolve(__dirname, '../js/lf-csv-utils.js'), 'utf8');
const utilsFn = new Function('window', utilsCode);
utilsFn(global.window);

// 4. Cargar lf-csv-import.js
const importCode = fs.readFileSync(path.resolve(__dirname, '../js/lf-csv-import.js'), 'utf8');
const importFn = new Function('window', 'lfDbg', 'FileReader', importCode);
importFn(global.window, global.lfDbg, MockFileReader);


describe('Importación CSV/XLSX (lf-csv-import.js)', () => {
  const { procesarCSVConsumos, procesarXLSXConsumos } = window.LF;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('procesarCSVConsumos', () => {
    it('Debe procesar un CSV válido correctamente', async () => {
      const csvContent = `CUPS;Fecha;Hora;Consumo_kWh;Método
ES12345;01/01/2024;1;1,234;R
ES12345;01/01/2024;2;2,456;R`;
      
      const file = { name: 'test.csv', _content: csvContent };
      
      const result = await procesarCSVConsumos(file);
      
      expect(result.dias).toBe(1);
      expect(result.totalKwh).not.toBe('0,00');
      // total = 1.234 + 2.456 = 3.69
      expect(result.totalKwh.replace(',', '.')).toBe('3.69');
      expect(result.formato).toBe('CSV');
    });

    // Ronda 46: la suma en coma flotante de 0,128 + 0,835 + 0,545 + 0,255 + 0,962 da
    // 2.7249999999999996 y se redondeaba a 2,72; la suma decimal exacta es 2,725 -> 2,73.
    it('redondea la suma exacta de kWh, no el resto de la coma flotante', async () => {
      const csvContent = `CUPS;Fecha;Hora;Consumo_kWh;Método
ES12345;15/01/2025;11;0,128;R
ES12345;15/01/2025;12;0,835;R
ES12345;15/01/2025;13;0,545;R
ES12345;15/01/2025;20;0,255;R
ES12345;15/01/2025;21;0,962;R`;
      const result = await procesarCSVConsumos({ name: 'suma-exacta.csv', _content: csvContent });
      expect(result.punta).toBe('2,73');
      expect(result.totalKwh).toBe('2,73');
    });

    it('redondea bien una suma exacta que round2 no sabe (311,525 kWh)', async () => {
      const filasPunta = [13, 14, 15, 16, 17].flatMap(dia =>
        [11, 12, 13, 14].map(hora => `PRUEBA;${dia}/01/2025;${hora};15;R`));
      const csvContent = ['CUPS;Fecha;Hora;Consumo_kWh;Método', ...filasPunta, 'PRUEBA;20/01/2025;12;11,525;R'].join('\n');
      const result = await procesarCSVConsumos({ name: 'suma-311.csv', _content: csvContent });
      expect(result.punta).toBe('311,53');
    });

    it('No debe conservar ni exponer valores CUPS del CSV en el resultado importado', async () => {
      const cups = 'ES0021000000000000AB';
      const csvContent = `CUPS;Fecha;Hora;Consumo_kWh;Método
${cups};01/01/2024;1;1,234;R
${cups};01/01/2024;2;2,456;R`;

      const file = { name: 'cups-privacidad.csv', _content: csvContent };
      const result = await procesarCSVConsumos(file);

      expect(result.ok).not.toBe(false);
      expect(JSON.stringify(result)).not.toContain(cups);
      expect(Object.keys(result).join('|').toLowerCase()).not.toContain('cups');
    });

    it('Debe lanzar error con CSV vacío', async () => {
      const file = { name: 'empty.csv', _content: '' };
      const result = await procesarCSVConsumos(file);
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/cabecera del CSV/);
    });

    it('Debe manejar errores de lectura', async () => {
      const file = { name: 'error.csv' }; // Trigger mock error
      const result = await procesarCSVConsumos(file);
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/Error al leer/);
    });

    it('Debe rechazar CSV mayores de 10 MB antes de leerlos', async () => {
      const file = { name: 'error.csv', size: 10 * 1024 * 1024 + 1 };
      const result = await procesarCSVConsumos(file);

      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/demasiado grande/);
      expect(result.error).toContain('10 MB');
      expect(result.error).not.toMatch(/Error al leer/);
    });

    it('Debe devolver 0,0% por periodo cuando el CSV solo tiene excedentes netos', async () => {
      const csvContent = `Fecha;Hora;Consumo_kWh;Excedente_kWh
01/04/2026;1;0;1,0
01/04/2026;2;0;2,0`;

      const file = { name: 'solo-excedentes.csv', _content: csvContent };
      const result = await procesarCSVConsumos(file);

      expect(result.ok).not.toBe(false);
      expect(result.totalKwh).toBe('0,00');
      expect(result.totalExcedentes).toBe('3,00');
      expect(result.porcentajes).toEqual({
        punta: '0,0',
        llano: '0,0',
        valle: '0,0'
      });
    });
  });

  describe('procesarXLSXConsumos', () => {
    // Mockear XLSX globalmente para que ensureXLSX lo detecte y no intente cargar script
    beforeEach(() => {
      global.XLSX = {
        read: vi.fn(),
        utils: { sheet_to_json: vi.fn() }
      };
    });

    it('Debe procesar un Excel válido', async () => {
      // Configurar mock de XLSX para devolver datos
      // El parser estandar espera que la columna Fecha contenga "dd/mm/yyyy HH:mm"
      // Y que el consumo esté en kWh si la cabecera lo indica
      const mockData = [
        ['CUPS', 'Fecha', 'Hora', 'Consumo_kWh', 'Generacion_kWh', 'Metodo'], // Header
        ['ES...', '01/01/2024 00:00', 1, 1.234, 0, 'R'],
        ['ES...', '01/01/2024 01:00', 2, 2.456, 0, 'R']
      ];
      
      global.XLSX.read.mockReturnValue({
        SheetNames: ['Sheet1'],
        Sheets: { 'Sheet1': {} }
      });
      global.XLSX.utils.sheet_to_json.mockReturnValue(mockData);

      const file = { name: 'test.xlsx' };
      
      const result = await procesarXLSXConsumos(file);
      
      expect(result.ok).not.toBe(false);
      expect(result.dias).toBe(1);
      expect(result.totalKwh.replace(',', '.')).toBe('3.69');
      expect(result.formato).toBe('XLSX');
    });

    it('Debe detectar formato Matriz Horaria (H01..H24)', async () => {
      // Header fila 0: Fecha, H01...H24
      const header = ['Fecha', 'H01', 'H02', 'H03', 'H04'];
      for(let i=5; i<=24; i++) header.push(`H${String(i).padStart(2,'0')}`);
      
      const row = ['01/01/2024', 1, 1, 1, 1]; // Fecha + H01..H04
      for(let i=5; i<=24; i++) row.push(1); // H05..H24

      const mockData = [header, row];

      global.XLSX.read.mockReturnValue({
        SheetNames: ['Sheet1'],
        Sheets: { 'Sheet1': {} }
      });
      global.XLSX.utils.sheet_to_json.mockReturnValue(mockData);

      const file = { name: 'matriz.xlsx' };
      const result = await procesarXLSXConsumos(file);

      expect(result.dias).toBe(1);
      // 24 horas * 1 kWh = 24 kWh
      expect(result.totalKwh.replace(',', '.')).toBe('24.00');
    });

    it('Debe extraer hora 25 en matriz si existe y es válida, ignorándola si no', async () => {
      const header = ['Fecha', 'H01', 'H02', 'H03', 'H04'];
      for(let i=5; i<=25; i++) header.push(`H${String(i).padStart(2,'0')}`);
      
      const rowNormal = ['01/01/2024'];
      for(let i=1; i<=24; i++) rowNormal.push(1);
      rowNormal.push(null); // H25 vacía

      const row25 = ['27/10/2024'];
      for(let i=1; i<=25; i++) row25.push(1); // H25 con valor 1

      const mockData = [header, rowNormal, row25];

      global.XLSX.read.mockReturnValue({
        SheetNames: ['Sheet1'],
        Sheets: { 'Sheet1': {} }
      });
      global.XLSX.utils.sheet_to_json.mockReturnValue(mockData);

      const file = { name: 'matriz25.xlsx' };
      const result = await procesarXLSXConsumos(file);

      expect(result.dias).toBe(2);
      // Día normal (24 kWh) + Día 25h (25 kWh) = 49 kWh
      expect(result.totalKwh.replace(',', '.')).toBe('49.00');
    });

    it('Debe lanzar error si no encuentra columnas válidas', async () => {
      const mockData = [
        ['ColumnaRandom', 'OtraCosa'],
        ['Valor', 'Valor']
      ];
       global.XLSX.read.mockReturnValue({
        SheetNames: ['Sheet1'],
        Sheets: { 'Sheet1': {} }
      });
      global.XLSX.utils.sheet_to_json.mockReturnValue(mockData);

      const file = { name: 'invalid.xlsx' };
      const result = await procesarXLSXConsumos(file);
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/No se encontró la fila de cabecera/);
    });

    it('Debe rechazar Excel mayores de 10 MB antes de leerlos', async () => {
      const file = { name: 'error.xlsx', size: 10 * 1024 * 1024 + 1 };
      const result = await procesarXLSXConsumos(file);

      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/demasiado grande/);
      expect(result.error).toContain('10 MB');
      expect(result.error).not.toMatch(/Error al leer/);
    });
  });

});
