/**
 * @vitest-environment node
 */

import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

const REPO_ROOT = path.resolve(__dirname, '..');

function normalizeWhitespace(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function stripHtml(value) {
  return normalizeWhitespace(String(value || '').replace(/<[^>]+>/g, ' '));
}

function readGuideText(relPath) {
  return stripHtml(fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8'));
}

describe('Guide regulatory guardrails', () => {
  // Tipos generales desde el 01/06/2026, tambien en 2027. RDL 25/2026 (arts. 18-21): su salvaguarda
  // de noviembre y diciembre no se activo (INE, tabla 76128: septiembre 11,4% y octubre 11,1%).
  it('documents the general rates at the start of 2027 and the unactivated safeguard', () => {
    const facturaGuide = readGuideText('guias/como-leer-tu-factura-de-la-luz-paso-a-paso.html');

    expect(facturaGuide).toContain('En 2027 se empieza con el tipo general del 21%');
    expect(facturaGuide).toContain('no llegó a activarse');
    expect(facturaGuide).toContain('subió un 11,4% en septiembre y un 11,1% en octubre');
    expect(facturaGuide).toContain('también al empezar 2027, es del 5,11269632%');
    expect(facturaGuide).toContain('Desde el 1 de junio de 2026, el tipo es del 21%.');
    expect(facturaGuide).not.toContain('De agosto a diciembre de 2026, el tipo es del 21%');
    expect(facturaGuide).not.toContain('así que en diciembre siguen');
    expect(facturaGuide).not.toContain('mientras no se publique una prórroga');
  });

  // DA 58 y DA 62 LIRPF: solo 2026, sin prorroga. Se mantienen explicadas para la renta de 2026.
  it('presents the 2026 IRPF deductions as closed for new installations and purchases', () => {
    const solar = readGuideText('guias/autoconsumo-y-placas-solares-lo-basico.html');
    const recarga = readGuideText('guias/instalar-punto-recarga-garaje-comunitario.html');
    const coche = readGuideText('guias/coche-electrico-que-tarifa-elegir-y-como-cargar-barato.html');
    expect(solar).toContain('una instalación que termine en 2027 no da derecho a ella');
    expect(solar).toContain('declaración de la renta de 2026, que se presenta en 2027');
    expect(solar).not.toContain('en 2026 puedes deducirte');
    expect(recarga).toContain('un cargador que instales en 2027 no da derecho a ella');
    expect(coche).toContain('terminó el 31/12/2026 y no está prorrogada');
    expect(coche).not.toContain('sigue vigente la deducción estatal');
  });

  // RD 897/2017 art. 6.3: el descuento se aplica a todos los terminos del PVPC.
  it('does not describe the bono social discount as energy-only', () => {
    const facturaGuide = readGuideText('guias/como-leer-tu-factura-de-la-luz-paso-a-paso.html');

    expect(facturaGuide).toContain('se aplica al término de potencia y al de energía');
    expect(facturaGuide).not.toContain('línea de descuento sobre la energía');
  });

  // RD 88/2026 art. 28.3: penalizacion solo "cuando esta cause danos al comercializador", tope del 5%.
  // El "directo" y la carga de la prueba son de la Directiva 2019/944 art. 12.3, que el RD incorpora
  // (DF 6.a): se citan con esa atribucion, no como texto del RD.
  it('attributes each termination penalty limit to its own source', () => {
    for (const rel of [
      'guias/como-cambiar-de-compania-sin-cortes-y-sin-que-te-li-en.html',
      'guias/la-letra-pequena-topes-de-kwh-cuotas-descuentos-y-permanencias.html',
    ]) {
      const guide = readGuideText(rel);
      expect(guide).toContain('causa daños a la comercializadora');
      expect(guide).toContain('pérdida económica directa');
      expect(guide).toContain('Directiva europea que incorpora esa regla');
      expect(guide).not.toContain('daño económico directo');
    }
  });

  // DA 58.3 LIRPF: sistemas de recarga instalados "en un inmueble de su propiedad".
  it('states the ownership requirement of the charging point IRPF deduction', () => {
    const recargaGuide = readGuideText('guias/instalar-punto-recarga-garaje-comunitario.html');

    expect(recargaGuide).toContain('instalados en un inmueble de tu propiedad');
  });

  it('keeps the PVPC eligibility requirements complete', () => {
    const pvpcGuide = readGuideText('guias/pvpc-vs-mercado-libre-cuando-te-conviene-cada-uno.html');

    expect(pvpcGuide).toContain('tensiones no superiores a 1 kV');
    expect(pvpcGuide).toContain('potencia contratada menor o igual a 10 kW en cada uno de los periodos horarios existentes');
    expect(pvpcGuide).toContain('volumen de negocio anual o balance general anual no supera los 2 millones');
    expect(pvpcGuide).not.toContain('menos de 10 trabajadores Y facturación anual menor de 2 millones');
    // La COR que fue de EDP (Baser) pertenece hoy a TotalEnergies, como lista la guia del bono social.
    expect(pvpcGuide).not.toMatch(/comercializadoras de referencia \([^)]*\bEDP\b/);
  });

  it('keeps the power guide aligned with the official P1/P2 structure in 2.0TD', () => {
    const potenciaGuide = readGuideText('guias/que-potencia-contratar-segun-tu-casa-y-tus-habitos.html');

    expect(potenciaGuide).toContain('P1 (punta+llano laborable)');
    expect(potenciaGuide).toContain('P2 (valle): Coincide con 0h-8h y también con sábados, domingos y festivos nacionales que computen como valle');
    expect(potenciaGuide).not.toContain('P1 (día):');
    expect(potenciaGuide).not.toContain('P2 (resto + noche):');
  });

  it('keeps the P1/P2 FAQ aligned with the official valley period definition', () => {
    const periodosGuide = readGuideText('guias/que-es-p1-p2-y-p3-en-tu-factura.html');

    expect(periodosGuide).toContain('P1 agrupa las horas laborables de punta y llano');
    expect(periodosGuide).toContain('P2 coincide con el valle (0h a 8h, más sábados, domingos y festivos nacionales que computen como valle)');
  });

  it('keeps complaint deadlines scoped by recipient, subject and contracted power', () => {
    const complaintGuide = readGuideText('guias/como-reclamar-a-comercializadora-distribuidora.html');

    expect(complaintGuide).toContain('artículo 55.3 del Reglamento aprobado por el RD 88/2026');
    expect(complaintGuide).toContain('artículo 103.2.D del RD 1955/2000');
    expect(complaintGuide).toContain('5 días hábiles si reclamas a la distribuidora por la medida del consumo, facturas emitidas o cortes indebidos y tienes menos de 15 kW contratados');
    expect(complaintGuide).toContain('15 días hábiles en los demás casos');
    expect(complaintGuide).toContain('Si no obtengo resolución satisfactoria dentro del plazo legal aplicable');
    expect(complaintGuide).not.toContain('Las compañías tienen un plazo máximo de 15 días hábiles para responder');
  });
  // DA 58.1.b LIRPF: el pago a cuenta vale "hasta el 31 de diciembre de 2026" (incluido);
  // la matriculacion directa conserva el literal "antes de" del apartado 2.d.
  it('distinguishes the two vehicle IRPF deadlines', () => {
    const guide = readGuideText('guias/coche-electrico-que-tarifa-elegir-y-como-cargar-barato.html');
    expect(guide).toContain('matriculado el coche antes del 31/12/2026');
    expect(guide).toContain('pagado a cuenta al vendedor al menos el 25% del valor de adquisición hasta el 31/12/2026, incluido');
    expect(guide).not.toContain('25% del precio antes de esa fecha');
  });

  // RD 609/2026 art. 5.4: agotar el credito abre lista de espera, sin derecho a la ayuda.
  it('explains the Auto+ waiting list without promising an award', () => {
    const guide = readGuideText('guias/coche-electrico-que-tarifa-elegir-y-como-cargar-barato.html');
    expect(guide).toContain('ya no admite solicitudes nuevas');
    expect(guide).toContain('lista de espera por orden de presentación');
    expect(guide).toContain('Entrar en esa lista no da derecho a cobrar la ayuda');
    // El credito de las dos convocatorias de 2026 es incorporable: la lista no caduca el 31/12.
    expect(guide).toContain('la lista no caduca al acabar 2026');
  });

  // RD 88/2026 art. 55.2 y 55.3: la reclamacion telefonica es valida y da derecho a justificante.
  it('does not dismiss phone complaints nor equate awards with administrative rulings', () => {
    const guide = readGuideText('guias/como-reclamar-a-comercializadora-distribuidora.html');
    expect(guide).toContain('Por teléfono también vale, pero pide el número de referencia y un justificante');
    expect(guide).not.toContain('Nunca reclames');
    expect(guide).not.toContain('resolución de Industria son de obligado cumplimiento');
  });

  // P.O. 10.11, 5.3.2 y 5.3.3 (BOE-A-2025-6693): CSV y Excel obligatorios y 24 meses de historico.
  it('states the right to download the hourly curve in CSV and Excel', () => {
    const guide = readGuideText('guias/como-ver-tu-consumo-horario-real-el-del-contador-no-el-estimado.html');
    expect(guide).toContain('debe dejarte descargar la curva horaria en CSV y Excel');
    expect(guide).not.toContain('La norma no fija el formato');
  });

  // RD 88/2026 art. 51.3: cambio sin consentimiento = reponer el contrato anterior, no una baja.
  it('explains the right to be restored after an unauthorised switch', () => {
    const guide = readGuideText('guias/estafas-y-llamadas-comerciales-como-detectarlas-y-que-hacer.html');
    expect(guide).toContain('devolverte a tu comercializadora anterior con el mismo contrato que tenías');
    expect(guide).not.toContain('Solicito baja inmediata');
  });

  // RD 897/2017 art. 9.1: el bono social se pide, no se activa por cumplir los requisitos.
  it('does not call a missing discount an error before the bono social is granted', () => {
    const guide = readGuideText('guias/errores-tipicos-en-la-factura-de-la-luz.html');
    expect(guide).toContain('El bono social no se activa solo por cumplir los requisitos');
  });

  // Art. 553-36.3 CCCat, ITC-BT-52 y DF 1a del RDL 49/2026.
  it('does not present a new supply as the only garage option nor hide the Catalan two-month limit', () => {
    const guide = readGuideText('guias/instalar-punto-recarga-garaje-comunitario.html');
    expect(guide).toContain('no se hace efectiva en dos meses');
    expect(guide).toContain('Opción C: Instalación común del garaje');
    expect(guide).toContain('se ha ampliado hasta el 31/01/2027');
  });

  // El art. 8.4 del RD 88/2026 trata de la base de puntos de suministro, no de la curva horaria.
  it('does not cite art. 8.4 of RD 88/2026 for hourly consumption data', () => {
    for (const file of ['guias/lectura-real-vs-estimada-como-evitar-sustos-y-facturones.html', 'guias/como-ver-tu-consumo-horario-real-el-del-contador-no-el-estimado.html']) {
      expect(readGuideText(file)).not.toContain('8.4 del');
      expect(readGuideText(file)).toContain('procedimiento de operación 10.11');
    }
  });

  // RD 88/2026 art. 38 (doce meses entre cambios de potencia), art. 28.3 (la excepcion es solo
  // para precio fijo) y art. 18.7 (la empresa acredita la solicitud del servicio).
  it('keeps the power-change interval, the indexed-contract exit right and the proof-of-request rule', () => {
    expect(readGuideText('guias/que-potencia-contratar-segun-tu-casa-y-tus-habitos.html')).toContain('hace menos de 12 meses');
    const indexadas = readGuideText('guias/tarifas-indexadas-pool-cuota-cuando-interesan-y-cuando-no.html');
    expect(indexadas).toContain('puedes dejar el suministro cuando quieras sin penalización');
    expect(indexadas).not.toContain('300+ kWh/mes');
    const servicios = readGuideText('guias/servicios-extra-y-mantenimiento-como-detectarlos-y-quitarlos.html');
    expect(servicios).toContain('si no puede acreditarlo, no puede cobrártelo');
    expect(servicios).not.toContain('un extra que te colaron');
  });

  // getHourlyProfile promedia todos los dias; no hay filtro de laborables en la pagina.
  it('describes the hourly profile and the bill estimate without overclaiming', () => {
    const observatorio = readGuideText('estadisticas/index.html');
    expect(observatorio).toContain('¿El perfil horario incluye fines de semana y festivos?');
    expect(observatorio).not.toContain('criterio calendario básico');
    const calculadora = readGuideText('calcular-factura-luz.html');
    expect(calculadora).not.toContain('estimaciones muy precisas');
    expect(calculadora).not.toContain('IVA/IGIC)');
  });

  // Circular 3/2020 CNMC art. 7.3: el viernes de 22 a 24 h es llano, no valle.
  it('does not present Friday night as valley before midnight', () => {
    const guide = readGuideText('guias/como-adaptar-tus-horarios-para-pagar-menos-luz.html');
    expect(guide).toContain('viernes por la noche, que no es valle hasta las 00:00');
  });

  // Circular 3/2020 CNMC art. 7.3: no todos los festivos nacionales son valle.
  it('qualifies national holidays as valley periods in summaries and home', () => {
    const periods = readGuideText('guias/que-es-p1-p2-y-p3-en-tu-factura.html');
    const home = readGuideText('index.html');
    const choosing = readGuideText('guias/como-elegir-tarifa-de-luz-con-tu-factura-o-consumo-real.html');
    expect(periods).toContain('Fines de semana, 6 de enero y festivos nacionales de fecha fija no sustituibles, todo valle');
    expect(periods).toContain('fines de semana, 6 de enero y festivos nacionales de fecha fija no sustituibles todo el día');
    // En los resumenes de la home basta la formula corta de sus tooltips.
    expect(home).toContain('fines de semana + festivos nacionales aplicables como valle');
    expect(home).toContain('0–8 h + fines de semana y festivos nacionales aplicables');
    expect(home).not.toMatch(/festivos nacionales(?! aplicables| de fecha fija)/);
    expect(choosing).toContain('el 6 de enero y los festivos nacionales de fecha fija no sustituibles como valle');
  });

  // RD 88/2026 arts. 31 y 39 y RD 897/2017 art. 3.1: cambio de titular gratis, alquiler no es
  // baja+alta, contratos de mas de 20 anos sin boletin nuevo y bono social intransferible.
  it('grounds the moving guide on the supply regulation', () => {
    const guide = readGuideText('guias/mudanza-y-alquiler-cambio-de-titular-alta-baja-y-cosas-que-nadie-te-dice.html');
    expect(guide).toContain('gratis por ley');
    expect(guide).toContain('nuevo contrato de acceso que sale del cambio de titular (art. 39.5 del');
    expect(guide).toContain('no puede pedirte un boletín nuevo ni verificar la instalación por el cambio de titular (art. 39.6)');
    expect(guide).toContain('prohíbe tratar como baja y alta nueva');
    expect(guide).toContain('en ningún caso se traspasa el derecho a percibirlo (art. 31.1 del RD 88/2026)');
    expect(guide).not.toContain('el 95% de los problemas');
  });

  // Ley 24/2013 art. 9.1, anadido por la DF 3a.Uno del RDL 41/2026: almacenamiento asociado.
  it('qualifies the storage-based renewable self-consumption provision', () => {
    const guide = readGuideText('guias/autoconsumo-y-placas-solares-lo-basico.html');
    expect(guide).toContain('Qué es el autoconsumo solar');
    expect(guide).toContain('instalaciones de almacenamiento próximas y asociadas a las de consumo, estén o no hibridadas');
    expect(guide).toContain('en los términos que establezca el desarrollo reglamentario');
    expect(guide).toContain('Esto no implica por sí solo que cualquier batería independiente tenga derecho a compensación de excedentes o a una deducción fiscal');
    expect(guide).toContain('RD 1063/2026');
    expect(guide).toContain('esta solo producirá efectos cuando entre en vigor la norma reglamentaria que concrete sus condiciones');
  });
  // RD 88/2026 art. 34.8: los tramos de 0,1 kW exigen no pasar de 15 kW y contador con
  // discriminacion horaria y telegestion (contador inteligente).
  it('qualifies the 0.1 kW power increments', () => {
    const cond = 'si no superas los 15 kW y tienes contador inteligente';
    for (const [rel, count] of [
      ['guias/que-potencia-contratar-segun-tu-casa-y-tus-habitos.html', 3],
      ['guias/coche-electrico-que-tarifa-elegir-y-como-cargar-barato.html', 3],
      ['guias/aerotermia-termo-electrico-y-bomba-de-calor-consumos-reales-y-tarifas.html', 1],
    ]) {
      expect(readGuideText(rel).split(cond).length - 1).toBe(count);
    }
    expect(readGuideText('guias/que-potencia-contratar-segun-tu-casa-y-tus-habitos.html')).not.toContain('La potencia se ajusta en tramos de 0,1 kW');
  });
  // RD 88/2026 arts. 39.3, 39.6, 38.7, 18.3 y 28.3; RD 1955/2000 art. 103.2.C.
  it('preserves the moving guide conditions and distinguishes optional charges', () => {
    const guide = readGuideText('guias/mudanza-y-alquiler-cambio-de-titular-alta-baja-y-cosas-que-nadie-te-dice.html');
    expect(guide).toContain('contrato de baja tensión tiene más de 20 años y no cambias las condiciones técnicas ni la modalidad de contratación del peaje de acceso');
    expect(guide).toContain('debe verificar la instalación y puede cobrar los derechos de verificación');
    expect(guide).toContain('estás al corriente de tus propios pagos, debes formalizar el cambio a tu nombre sin más trámites');
    expect(guide).toContain('no hay tasa por el cambio, sin perjuicio de una posible penalización');
    expect(guide).toContain('plazo máximo de 5 días hábiles desde la firma del contrato de suministro');
    expect(guide).toContain('La solicitud de un nuevo contrato por el ocupante con justo título resuelve automáticamente el contrato de suministro anterior');
    expect(guide).toContain('En el contrato de acceso, la resolución es automática si no existe deuda contraída');
    expect(guide).toContain('solo cabe penalización por rescisión anticipada en un contrato a precio fijo antes de su primera prórroga anual y si la rescisión causa daños');
    expect(guide).not.toContain('puede tener coste (pero no suele ser necesario)');
    expect(guide).not.toContain('al mudarte heredas la tarifa');
  });

  it('does not suggest a fee for repeated access to consumption data', () => {
    const guide = readGuideText('guias/lectura-real-vs-estimada-como-evitar-sustos-y-facturones.html');
    expect(guide).toContain('Puedes acceder gratuitamente a tus datos de consumo');
    expect(guide).not.toContain('puede tener coste si pides muchas');
  });

  it('does not assert an unpublished tax criterion for retrofit batteries', () => {
    const guide = readGuideText('guias/autoconsumo-avanzado-excedentes-compensacion-y-bateria-virtual.html');
    expect(guide).toContain('no regula expresamente la incorporación posterior de una batería a placas ya instaladas en años anteriores');
    expect(guide).not.toContain('Hacienda no ha publicado criterio');
  });
});
