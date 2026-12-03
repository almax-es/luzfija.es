/**
 * @license PolyForm-Shield-1.0.0
 * Required Notice: Copyright (c) 2026 Luis Oscar Soler Bernal / LuzFija.es
 * This software is licensed under the PolyForm Shield License 1.0.0.
 * See the LICENSE file in the repository root for full terms.
 */

// ===== LuzFija: App Coordinator =====
// Este archivo coordina la inicialización de todos los módulos
// Los módulos deben cargarse ANTES de este archivo en el siguiente orden:
// 1. js/lf-utils.js
// 2. js/lf-state.js
// 3. js/lf-ui.js
// 4. js/lf-tooltips.js
// 5. js/lf-cache.js
// 6. js/lf-inputs.js
// 7. js/lf-calc.js
// 8. js/lf-render.js
// 9. js/lf-csv-import.js
// 10. js/lf-tarifa-custom.js
// 11. pvpc.js (existente)
// 12. app.js (este archivo)

(function() {
  'use strict';

  function showIncompleteApp() {
    const button = document.getElementById('btnCalc');
    const status = document.getElementById('statusText');
    if (button) {
      button.disabled = true;
      button.setAttribute('aria-disabled', 'true');
      button.title = 'La calculadora no terminó de cargarse; recarga la página.';
    }
    if (status) status.textContent = 'La calculadora no terminó de cargarse. Recarga la página.';

    // La telemetria va ANTES del aviso visual: es el escenario en que la UI esta
    // rota, asi que el diagnostico no puede depender de que la UI tenga exito.
    try {
      if (typeof window.__LF_trackDetail === 'function') {
        window.__LF_trackDetail('init-incompleto', ['home', 'app-core'], {
          title: 'Comparador principal con dependencias incompletas'
        });
      }
    } catch (_) {}

    try {
      if (window.LF && typeof window.LF.toast === 'function') {
        window.LF.toast('La calculadora no terminó de cargarse. Recarga la página para intentarlo de nuevo.', 'err');
      }
    } catch (_) {}
  }

  // Verificar que LF está disponible
  if (!window.LF) {
    console.error('[LuzFija] Error: módulos no cargados. Verifica el orden de scripts.');
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', showIncompleteApp);
    } else {
      showIncompleteApp();
    }
    return;
  }

  // lf-utils.js publica el logger global. Mantener un no-op local evita que un
  // fallo de carga parcial convierta un simple mensaje de diagnóstico en un
  // ReferenceError adicional que oculte la causa original.
  const lfDbg = typeof window.lfDbg === 'function' ? window.lfDbg : function () {};

  const {
    // State
    $, el, state, initElements,
    // Utils
    formatValueForDisplay,
    copyText,
    // UI
    toast, setStatus, markPending,
    applyThemeClass, updateThemeIcon, toggleTheme,
    // Tooltips
    initTooltips,
    // Cache
    fetchTarifas,
    // Inputs
    getInputValues, signatureFromValues, validateInputs, 
    loadInputs, saveInputs,
    updateKwhHint, updateZonaFiscalUI, updateSolarUI,
    // Calc
    calculateLocal,
    // Render
    renderTable, updateSortIcons,
    // CSV
    initCSVImporter,
    // Tarifa custom
    updateMiTarifaForm, agregarMiTarifa,
    validateMiTarifa
  } = window.LF;

  const requiredAppFunctions = {
    $, initElements, formatValueForDisplay, copyText,
    toast, setStatus, markPending, applyThemeClass, updateThemeIcon, toggleTheme,
    initTooltips, fetchTarifas, getInputValues, signatureFromValues, validateInputs,
    loadInputs, saveInputs, updateKwhHint, updateZonaFiscalUI, updateSolarUI,
    calculateLocal, renderTable, updateSortIcons, initCSVImporter,
    updateMiTarifaForm, agregarMiTarifa, validateMiTarifa
  };
  const appDependenciesReady = state && typeof state === 'object' && el && typeof el === 'object' &&
    Object.values(requiredAppFunctions).every((fn) => typeof fn === 'function');

  // ===== DEBOUNCE CALCULATION =====
  function scheduleCalculateDebounced() {
    // Invalidar INMEDIATAMENTE (sincronico, en el momento de la edicion): generation debe
    // reflejar el instante real del cambio, no cuando venza este debounce (200ms despues).
    // Si no fuera asi, un calculate() que arranca DENTRO de esos 200ms capturaria
    // startGeneration ANTES del bump y, cuando el debounce vence mientras el calculo sigue
    // en curso (con el propio cambio ya incluido en lo que se esta calculando), marcaria
    // "pendiente" un resultado que en realidad SI refleja ese cambio. El texto visual
    // ("Cambios pendientes"/"Corrige los datos") se sigue difiriendo 200ms para no parpadear
    // en cada tecla, pero el estado interno no puede esperar a eso.
    state.pending = true;
    state.generation = (state.generation || 0) + 1;
    // El ranking pintado ya no es el de estos datos: "Ver resultados" (movil) no debe llevar a el.
    window.LF.retirarVerResultados?.();

    clearTimeout(state.debounce);
    state.debounce = setTimeout(() => {
      const valid = validateInputs();
      if (!valid) {
        setStatus('Corrige los datos para calcular', 'err');
        if (window.LF.cancelRender) window.LF.cancelRender();
        return;
      }
      // Si "Comparar mi tarifa" está marcado y sus campos son inválidos,
      // el cálculo tampoco puede completarse con éxito.
      // marcarVacios: false → la sobre-la-marcha y el debounce NO pintan campos
      // vacíos (solo errores de formato/valor). El guard de calculate() (al
      // pulsar Calcular) es el único que usa marcarVacios: true (default) para
      // marcar también los vacíos.
      if (typeof validateMiTarifa === 'function' && !validateMiTarifa({ silent: true, marcarVacios: false })) {
        setStatus('Corrige los datos para calcular', 'err');
        if (window.LF.cancelRender) window.LF.cancelRender();
        return;
      }
      // El estado (pending + generation) ya se marco arriba, sincronico: aqui solo falta
      // el texto visual. No usar markPending() para no incrementar generation otra vez.
      setStatus('Cambios pendientes. Pulsa Calcular para actualizar.', 'idle');
    }, 200);
  }

  // ===== RUN CALCULATION =====
  let __lf_queuedCalculation = null;

  function runCalculation(forceRefresh = false, announceRequest = false) {
    if (window.__LF_CALC_INFLIGHT) {
      // No solapar calculos, pero tampoco perder una peticion que llega mientras el
      // actual sigue en vuelo (p. ej. el usuario edita y pulsa Calcular cuando el
      // debounce ya ha vuelto a habilitar el boton). Guardar la generation del
      // instante de la peticion evita aplicar automaticamente ediciones POSTERIORES
      // que el usuario aun no ha pedido calcular. `announceRequest` se conserva, pero
      // NO se emite todavia: el results-ready del calculo viejo debe cerrar su propio
      // lifecycle antes de abrir el de la peticion encolada.
      // Se encola SIEMPRE, sin mirar state.pending: renderAll() lo pone a false en
      // lf-render.js:886 ANTES de renderTable() y rehabilita el boton, asi que durante el
      // render por chunks hay una ventana con calculo en vuelo y pending ya limpio en la
      // que el click se perdia (residual detectado por Codex el 26/08/2026). Quien impide
      // aplicar ediciones POSTERIORES a esta peticion es la igualdad de generation al
      // drenar, no este guard.
      // El debounce de las ediciones que motivaron esta peticion (p. ej. los inputs que rellena un
      // CSV) ya esta incluido en ella, igual que calculate() lo cancela al empezar: si siguiera vivo
      // pisaria "Calculando..." con "Cambios pendientes...", y al arrancar el encolado la barra de la
      // cabecera volvia a cambiar de fila fuera de los 500 ms. Caso historico: CSV aplicado
      // con un calculo en vuelo, CLS 0,094 a 1280x1440 con dos columnas (19/11/2026).
      // El encolado valida al arrancar.
      clearTimeout(state.debounce);
      state.debounce = null;
      __lf_queuedCalculation = {
        generation: state.generation || 0,
        forceRefresh: Boolean(forceRefresh) || Boolean(__lf_queuedCalculation?.forceRefresh),
        announceRequest: Boolean(announceRequest) || Boolean(__lf_queuedCalculation?.announceRequest)
      };
      return false;
    }
    if (announceRequest) dispatchResultsRequested();
    calculate(true, forceRefresh);
    return true;
  }

  function dispatchResultsRequested() {
    try {
      document.dispatchEvent(new CustomEvent('lf:results-requested', {
        detail: { origin: 'home' }
      }));
    } catch (_) {}
  }

  // ===== AUTO-REFRESH TARIFAS (agresivo) =====
  const AUTO_REFRESH_MS = 15 * 60 * 1000; // 15 min
  const AUTO_REFRESH_THROTTLE_MS = 15 * 1000; // evitar doble disparo (focus+visible)
  let __lf_lastTarifasCheck = 0;

  async function refreshTarifasAndMaybeRecalc(_reason) {
    // Un refresco silencioso no debe consumir red ni generar diagnóstico si la
    // pestaña está en segundo plano. Se retomará al volver a visible.
    if (document.visibilityState !== 'visible') return;
    const now = Date.now();
    if (now - __lf_lastTarifasCheck < AUTO_REFRESH_THROTTLE_MS) return;
    __lf_lastTarifasCheck = now;

    // La referencia es la version cargada justo antes de ESTA descarga, venga de donde venga
    // (arranque, Calcular u otro refresco). Antes se guardaba aparte y solo la fijaban el arranque y
    // el propio refresco: si la descarga inicial fallaba y luego Calcular traia v1, el primer
    // refresco que traia v2 la tomaba como "primera carga" y no avisaba ni recalculaba; y si
    // Calcular traia v2 por su cuenta, el refresco siguiente avisaba y recalculaba con lo mismo
    // (revision de ChatGPT, 20/11/2026). Sin version previa no hubo catalogo con el que calcular.
    const prev = window.LF.__LF_tarifasMeta?.updatedAt || null;
    const ok = await fetchTarifas(true, { silent: true, diagnosticReason: _reason });
    if (!ok) return;

    const curr = window.LF.__LF_tarifasMeta?.updatedAt || null;

    if (curr && prev && curr !== prev) {
      // Con cambios sin confirmar (state.pending), auto-recalcular aplicaria en silencio
      // una edicion que el usuario todavia no ha pedido calcular, rompiendo el contrato de
      // "Cambios pendientes. Pulsa Calcular". Las tarifas ya se han refrescado (fetchTarifas
      // de arriba), asi que cuando el usuario pulse Calcular usara igualmente el dataset
      // nuevo, sin perder el aviso.
      if (state.pending) {
        toast('Tarifas actualizadas. Pulsa "Calcular" para aplicarlas.', 'ok');
        return;
      }
      toast('Tarifas actualizadas. Recalculando…', 'ok');
      if ((state.rows && state.rows.length > 0) || state.lastSignature) {
        // Diferir recálculo a idle para no bloquear INP
        const _ricCalc = window.requestIdleCallback
          ? (cb) => requestIdleCallback(cb, { timeout: 3000 })
          : (cb) => setTimeout(cb, 200);
        let _recalcRetries = 0;
        const tryRecalc = () => {
          // Revalidar en CADA intento, no solo antes de programar el idle: el usuario
          // puede editar el formulario mientras este recalculo diferido sigue esperando su
          // turno (idle callback, o reintentos por __LF_CALC_INFLIGHT), y no volver a
          // comprobar aqui aplicaria esa edicion sin que el usuario pulsara Calcular.
          if (state.pending) {
            toast('Tarifas actualizadas. Pulsa "Calcular" para aplicarlas.', 'ok');
            return;
          }
          if (window.__LF_CALC_INFLIGHT) {
            if (++_recalcRetries < 10) {
              setTimeout(tryRecalc, 500);
            } else {
              toast('No se pudo recalcular automáticamente. Pulsa "Calcular" para actualizar.', 'err');
            }
            return;
          }
          runCalculation(true);
        };
        _ricCalc(tryRecalc);
      }
    }
  }

  function clearCsvCurveState() {
    if (typeof window.LF?.clearCsvImportState === 'function') {
      window.LF.clearCsvImportState();
    } else if (window.LF) {
      window.LF.consumosHorarios = null;
      window.LF.csvConsumosRef = null;
      window.LF.pvpcPeriodoCSV = false;
    }
  }

  function reconcileCsvCurveZone(values) {
    const records = window.LF?.consumosHorarios;
    if (!Array.isArray(records) || records.length === 0) return values;

    const assessment = window.LF?.assessCsvConsumosRef?.(values, window.LF.csvConsumosRef);
    if (!assessment) {
      clearCsvCurveState();
      return values;
    }
    if (assessment.matches) return values;

    // La edicion manual de dias o consumos conserva el contrato historico: invalida
    // silenciosamente la curva, porque el usuario ya sabe que ha cambiado los agregados.
    if (!assessment.aggregateMatches) {
      clearCsvCurveState();
      return values;
    }

    let nextValues = values;
    let periodsReclassified = false;
    if (!assessment.periodProfileMatches) {
      const reclassified = window.LF?.reclasificarConsumosHorarios?.(records, values.zonaFiscal);
      if (!reclassified?.ok) {
        clearCsvCurveState();
        toast('No se pudo adaptar el reparto P1/P2/P3 del CSV a la nueva zona. Reimporta el archivo.', 'err');
        return values;
      }
      window.LF.consumosHorarios = reclassified.records;
      if (el.inputs.cPunta) el.inputs.cPunta.value = reclassified.punta;
      if (el.inputs.cLlano) el.inputs.cLlano.value = reclassified.llano;
      if (el.inputs.cValle) el.inputs.cValle.value = reclassified.valle;
      updateKwhHint();
      nextValues = getInputValues();
      periodsReclassified = true;
    }

    const crossesClockProfile = !assessment.clockProfileMatches;
    const hasDstTransition = window.LF?.csvUtils?.hasDstTransitionRecords;
    const dstUnsafe = crossesClockProfile
      && (typeof hasDstTransition !== 'function' || hasDstTransition(records));
    if (dstUnsafe) {
      clearCsvCurveState();
      toast('El CSV contiene un cambio de hora que se numera de forma distinta en Canarias. Se mantienen los consumos por periodo, pero debes reimportarlo para volver a usar los precios horarios exactos.', 'err');
      return nextValues;
    }

    // La curva sigue siendo exacta: misma escala horaria, o cambio de reloj sin un dia DST.
    // Actualizar la referencia evita descartarla y mantiene activo el cruce horario de pvpc.js.
    window.LF.csvConsumosRef = window.LF.buildCsvConsumosRef(nextValues);
    if (periodsReclassified) {
      toast('Reparto P1/P2/P3 del CSV recalculado para la nueva zona.', 'ok');
    }
    return nextValues;
  }

  // Resuelve justo despues del siguiente pintado (rAF + tarea), para que el navegador muestre
  // antes la respuesta al clic. Si no llega el frame (rAF ausente o suspendido), hay un
  // respaldo programado a 100 ms. Es un minimo, no una garantia: con el hilo principal ocupado
  // o la pestana oculta el navegador puede retrasarlo. Entre el clic y la reserva no se ejecuta
  // nada pesado (la descarga empieza despues), y con la pestana oculta tampoco se pintaba antes.
  const NEXT_PAINT_FALLBACK_MS = 100;
  function afterNextPaint() {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => setTimeout(finish, 0));
      }
      setTimeout(finish, NEXT_PAINT_FALLBACK_MS);
    });
  }

  async function calculate(isUserAction, forceRefresh = false) {
    if (!validateInputs()) {
      setStatus('Corrige los datos para calcular', 'err');
      // Si un calculo descartado dejo su "Calculando…" para este (encolado), no queda colgado.
      window.LF.settleOrphanReservation?.();
      return;
    }
    if (typeof validateMiTarifa === 'function' && !validateMiTarifa({ silent: true })) {
      setStatus('Corrige los datos para calcular', 'err');
      window.LF.settleOrphanReservation?.();
      return;
    }
    
    // Cancelar cualquier debounce pendiente: los cambios que lo programaron ya estan
    // incluidos en el snapshot que se captura a continuacion, asi que no debe quedar vivo
    // para pisar el status ("Calculando...") con "Cambios pendientes" mientras este mismo
    // calculo sigue en curso.
    clearTimeout(state.debounce);
    state.debounce = null;

    let values = getInputValues();
    const hasCsvCurve = Array.isArray(window.LF?.consumosHorarios) && window.LF.consumosHorarios.length > 0;
    if (hasCsvCurve) values = reconcileCsvCurveZone(values);
    const signature = signatureFromValues(values);
    // signatureFromValues() solo cubre los inputs "normales" (p1/p2/dias/consumos/zona/...):
    // no incluye "Mi tarifa" ni la identidad de la curva CSV, asi que compararla sola no
    // detecta una edicion de esos campos durante la espera. state.generation si los cubre,
    // porque se incrementa en markPending() y TODOS los caminos que invalidan el calculo
    // (inputs normales, "Mi tarifa" via scheduleCalculateDebounced en lf-tarifa-custom.js,
    // los inputs que acompañan a una nueva curva CSV) pasan por ahi.
    const startGeneration = state.generation || 0;

    if (window.__LF_CALC_INFLIGHT) return;
    window.__LF_CALC_INFLIGHT = true;
    // Antes de cualquier await: si la tarjeta se vacia mientras dura este calculo (factura, CSV,
    // Datadis), su resultado se descarta entero (ver beginResultsCycle en lf-render.js).
    const cicloResultados = window.LF.beginResultsCycle?.();
    const cicloDescartado = () => Boolean(window.LF.resultsCycleDiscarded?.(cicloResultados));
    let resultadosAbiertos = false;
    // Solo se libera la reserva si ESTE calculo llego a gestionarla. Si algo lanza antes
    // (saveInputs, setStatus), liberar con `false` borraria la altura y el aviso `.is-error`
    // que dejo un intento anterior fallido (revision de ChatGPT, 12/11/2026).
    let reservaIntentada = false;

    try {
      saveInputs();
      setStatus('Calculando...', 'loading');
      // INP + CLS: primero se pinta la respuesta al clic (el boton "Calculando..."), y justo
      // despues se abre y se reserva el bloque de resultados. Abrirlo en el mismo tick metia
      // en el clic el cambio de layout de toda la pagina y la medicion de la altura:
      // INP de Calcular 112-120 ms -> 40-48 ms con CPU 4x, movil y escritorio (12/11/2026).
      // Sigue siendo antes de la primera descarga y, en condiciones normales, un frame despues
      // del clic, dentro de los 500 ms que Chrome no cuenta como CLS: medido con clic real,
      // tarifas a 1,5 s y distintas posiciones de scroll. Ver las mediciones del layout actual
      // en AGENTS.md.
      // Acceso opcional y en tiempo de llamada: no cambia el contrato de carga. Detalle en
      // reserveResultsSpace() y en afterNextPaint().
      await afterNextPaint();
      reservaIntentada = true;
      resultadosAbiertos = Boolean(window.LF.reserveResultsSpace?.());

      const loaded = await fetchTarifas(forceRefresh, {
        silent: true,
        diagnosticReason: 'calculate'
      });
      if (!loaded) {
        const hasSessionTarifas = Array.isArray(window.LF.baseTarifasCache) &&
          window.LF.baseTarifasCache.length > 0;
        // La llamada es `silent`, asi que fetchTarifas no ha pintado nada: el texto se decide
        // aqui. Se reutiliza su clasificacion en vez de asumir "sin conexion", porque un 404 o
        // un catalogo corrupto no son un fallo de red y culpar a la conexion manda al usuario
        // a revisar su wifi por un problema del servidor.
        const fallo = window.LF.__LF_ultimoFalloTarifas || {
          status: 'Error conexión',
          toast: 'Error cargando tarifas desde el servidor.',
          toastConCache: 'Sin conexión con el servidor. Calculando con la última descarga de esta sesión.'
        };
        // Descartado (la tarjeta se vacio durante la descarga): el fallo es de un calculo de datos
        // viejos y no pisa la instruccion del flujo que vacio; el encolado, si lo hay, informa del suyo.
        if (!hasSessionTarifas) {
          if (!cicloDescartado()) {
            setStatus(fallo.status, 'err');
            toast(fallo.toast, 'err');
          }
          return;
        }
        if (!cicloDescartado()) toast(fallo.toastConCache, 'err');
      }

      // PVPC (viene de pvpc.js)
      const pvpc = typeof crearTarifaPVPC === 'function' ? await crearTarifaPVPC(values) : null;
      const base = Array.isArray(window.LF.baseTarifasCache) ? window.LF.baseTarifasCache.slice() : [];
      // `updatedAt` identifica una generacion inmutable del catalogo (lf-cache.js
      // rechaza que el contenido cambie manteniendo la misma version). Capturarlo
      // junto a `base` permite comprobar al COMMIT del resultado que el auto-refresh
      // no sustituyo las tarifas mientras este calculo seguia en vuelo.
      const tarifasVersionAtSnapshot = window.LF.__LF_tarifasMeta?.updatedAt || null;

      // Añadir tarifa personalizada si está marcada
      const miTarifa = agregarMiTarifa();
      if (miTarifa) {
        base.unshift(miTarifa);
      }

      window.LF.cachedTarifas = pvpc ? [...base, pvpc] : base;
      if (!pvpc) window.pvpcLastMeta = null;

      // Yield al navegador antes de calcular
      await new Promise(resolve => requestAnimationFrame(resolve));
      await new Promise(resolve => setTimeout(resolve, 0));
      
      // La generacion de arranque deja a lf-calc.js saber si su resultado sigue vigente antes de
      // tocar estado compartido (estimacion anual).
      await calculateLocal(values, { generation: startGeneration, tarifasVersion: tarifasVersionAtSnapshot });
      // Vaciada durante el calculo: renderAll() descarto el resultado. La firma sigue a null, como
      // la dejo el vaciado, y el estado de arriba es el del flujo que vacio (revision de ChatGPT).
      const descartado = cicloDescartado();
      if (!descartado) state.lastSignature = signature;
      // Entre capturar `values`/catalogo y llegar aqui ha habido varios `await` (red,
      // PVPC, SSAA, render por chunks). El resultado solo puede declararse vigente si
      // siguen iguales AMBOS productores del snapshot: los datos editables y la version
      // de tarifas que se copio arriba. `generation` no cubre el auto-refresh porque
      // este muta la cache, no el formulario.
      const generationUnchanged = (state.generation || 0) === startGeneration;
      const tarifasVersionNow = window.LF.__LF_tarifasMeta?.updatedAt || null;
      const tarifasUnchanged = tarifasVersionNow === tarifasVersionAtSnapshot;
      if (generationUnchanged && tarifasUnchanged) {
        state.pending = false;
      } else {
        // renderAll() no limpia `pending` ni pone "Resultados actualizados" si el resultado no es
        // vigente (resultadoVigente(): generacion o version de tarifas), pero el estado se fija aqui
        // igualmente para no depender de ello.
        // Sin markPending(): aqui no ha ocurrido un cambio NUEVO,
        // solo estamos reafirmando uno ya contado. Mantener generation estable permite
        // ademas decidir si una peticion de calculo encolada sigue correspondiendo al
        // estado que el usuario tenia cuando la hizo.
        state.pending = true;
        // Descartado por un vaciado: el estado lo puso ese flujo (instruccion de la factura en
        // revision, o "Calculando..." del CSV cuyo calculo va en la cola) y no se pisa.
        if (!descartado) {
          setStatus(
            tarifasUnchanged
              ? 'Cambios pendientes. Pulsa Calcular para actualizar.'
              : 'Tarifas actualizadas. Pulsa Calcular para aplicar la nueva versión.',
            'idle'
          );
        }
      }
      
    } catch (err) {
      lfDbg('[ERROR]', err);
      // Corto a proposito: puede llegar pasados los 500 ms del clic y el estado solo reserva el
      // ancho de "Resultados actualizados" (styles.css, #statusPill); uno mas largo cambiaba de fila
      // la barra de la cabecera. El detalle va en el toast (revision de ChatGPT, 19/11/2026).
      // Igual que arriba: el error de un ciclo descartado no pisa el estado del flujo que vacio.
      if (!cicloDescartado()) {
        setStatus('No se pudo calcular', 'err');
        toast('No se ha podido calcular. Inténtalo de nuevo.', 'err');
      }
    } finally {
      window.__LF_CALC_INFLIGHT = false;
      const queued = __lf_queuedCalculation;
      __lf_queuedCalculation = null;
      const sigue = Boolean(queued && (state.generation || 0) === queued.generation);
      // Descartado: la tarjeta la gestiona el calculo encolado (sigue) o queda con el aviso de
      // "pulsa Calcular"; en ningun caso es un fallo ni se suelta la altura antes de tiempo.
      const descartadoFinal = cicloDescartado();
      if (reservaIntentada || descartadoFinal) {
        window.LF.releaseResultsSpace?.(resultadosAbiertos, { descartado: descartadoFinal, sigue });
      } else if (!sigue) {
        // Fallo ANTES de reservar en un calculo que heredo el "Calculando…" de uno descartado
        // (markResultsCleared o releaseResultsSpace con `sigue`): sin esto quedaba colgado.
        // Solo toca .is-reserving sin calculo en vuelo; un .is-error anterior se conserva.
        window.LF.settleOrphanReservation?.();
      }
      window.LF.endResultsCycle?.();
      if (sigue) {
        runCalculation(queued.forceRefresh, queued.announceRequest);
      }
    }
  }

  // ===== MENU =====
  function getMenuItems() {
    if (!el.menuPanel) return [];
    return Array.from(el.menuPanel.querySelectorAll('[role="menuitem"]'));
  }

  function focusMenuItem(which) {
    const items = getMenuItems();
    if (!items.length) return;
    const idx = (which === 'last') ? (items.length - 1) : 0;
    try { items[idx].focus({ preventScroll: true }); } catch (e) { items[idx].focus(); }
  }

  function moveMenuFocus(dir) {
    const items = getMenuItems();
    if (!items.length) return;
    const active = document.activeElement;
    let i = items.indexOf(active);
    if (i < 0) i = 0;
    i = (i + dir + items.length) % items.length;
    try { items[i].focus({ preventScroll: true }); } catch (e) { items[i].focus(); }
  }

  function toggleMenu(force, opts) {
    const options = opts || {};
    const willOpen = (typeof force === 'boolean') ? force : !el.menuPanel.classList.contains('show');
    el.menuPanel.classList.toggle('show', willOpen);
    el.btnMenu.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    el.menuPanel.setAttribute('aria-hidden', willOpen ? 'false' : 'true');

    if (willOpen) {
      if (options.focus === 'first') focusMenuItem('first');
      if (options.focus === 'last') focusMenuItem('last');
    } else {
      if (options.returnFocus) {
        try { el.btnMenu.focus({ preventScroll: true }); } catch (e) { el.btnMenu.focus(); }
      }
    }
    return willOpen;
  }

  // ===== DOM READY =====
  document.addEventListener('DOMContentLoaded', async () => {
    if (!appDependenciesReady) {
      showIncompleteApp();
      return;
    }
    // Inicializar referencias DOM
    initElements();
    
    // Ahora que el DOM está listo, obtener referencias actualizadas
    const currentEl = window.LF.el;
    
    initTooltips();
    if (typeof window.LF.initMiTarifaChip === 'function') window.LF.initMiTarifaChip();
    applyThemeClass(document.documentElement.classList.contains('light-mode') ? 'light' : 'dark');
    updateThemeIcon();
    loadInputs();
    updateSolarUI();

    validateInputs();
    markPending('Introduce los datos de tu factura');

    // Event listeners para inputs
    Object.values(currentEl.inputs).forEach(i => {
      if (!i) return;
      i.addEventListener('input', () => {
        updateKwhHint();
        scheduleCalculateDebounced();
      });

      // Normalizar formato decimal al salir del campo
      if (['p1', 'p2', 'cPunta', 'cLlano', 'cValle', 'exTotal', 'bvSaldo'].includes(i.id)) {
        i.addEventListener('blur', () => {
          if (i.value) {
            i.value = formatValueForDisplay(i.value);
          }
        });
      }
    });

    if (currentEl.inputs.zonaFiscal) {
      currentEl.inputs.zonaFiscal.addEventListener('change', () => {
        updateZonaFiscalUI();
        scheduleCalculateDebounced();
      });
    }
    
    if (currentEl.inputs.viviendaCanarias) {
      currentEl.inputs.viviendaCanarias.addEventListener('change', () => {
        scheduleCalculateDebounced();
      });
    }
    
    if (currentEl.inputs.solarOn) {
      currentEl.inputs.solarOn.addEventListener('change', () => {
        updateSolarUI();
        scheduleCalculateDebounced();
      });
    }

    document.querySelectorAll('input[name="bonoSocialTipo"], input[name="bonoSocialLimite"]').forEach(input => {
      input.addEventListener('change', () => {
        saveInputs();
        scheduleCalculateDebounced();
      });
    });

    // Theme button
    if (currentEl.btnTheme) {
      currentEl.btnTheme.addEventListener('click', () => {
        toggleTheme();
      });
    }

    // Filter buttons
    document.querySelectorAll('.fbtn').forEach(b => {
      // Estado inicial accesible
      b.setAttribute('aria-pressed', b.classList.contains('active') ? 'true' : 'false');

      b.addEventListener('click', () => {
        document.querySelectorAll('.fbtn').forEach(x => {
          x.classList.remove('active');
          x.setAttribute('aria-pressed', 'false');
        });
        b.classList.add('active');
        b.setAttribute('aria-pressed', 'true');
        state.filter = b.getAttribute('data-filter');
        // Defer render to next task — lets browser paint button state first (INP)
        setTimeout(() => renderTable(), 0);
      });
    });

    // Sort buttons
    document.querySelectorAll('thead .sort-button').forEach(btn => {
      btn.addEventListener('click', () => {
        const th = btn.closest('th');
        const k = th?.getAttribute('data-sort');
        if (!k) return;
        if (state.sort.key === k) state.sort.dir = (state.sort.dir === 'asc') ? 'desc' : 'asc';
        else { state.sort.key = k; state.sort.dir = 'asc'; }
        updateSortIcons(); // Show sort direction immediately (lightweight)
        // Defer heavy table re-render to next task (INP)
        setTimeout(() => renderTable(), 0);
      });
    });

    // Calculate button
    currentEl.btnCalc.addEventListener('click', () => {
      // Si el cálculo viene de un CSV ya aplicado, hay que preservar la curva horaria.
      runCalculation(false, true);
    });

    document.addEventListener('lf:annual-consumption-estimate-change', (event) => {
      state.useAnnualConsumptionEstimate = Boolean(event?.detail?.enabled);
      state.annualConsumptionEstimateBasis = null;
      state.focusAnnualConsumptionEstimateToggle = true;
      // 15/08/2026, residual detectado por ChatGPT (novena ronda, 4a revision): este toggle
      // muta state directamente (no un input con su propio listener), asi que sin este bump
      // explicito state.generation no se enteraba del cambio. Historicamente, si ya habia un
      // calculo en vuelo, runCalculation() se descartaba y el calculo viejo no detectaba el
      // cambio. El bump sigue siendo necesario: invalida el resultado viejo y permite que la
      // serializacion de runCalculation() ate la peticion al estado exacto que el usuario pidio.
      markPending();
      runCalculation(false, true);
    });

    // Enter en cualquier input → Calcular
    Object.values(currentEl.inputs).forEach(input => {
      if (!input) return;
      input.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          runCalculation(true, true);
        }
      });
    });

    // Menu
    currentEl.btnMenu.addEventListener('click', (e) => {
      e.stopPropagation();
      const opened = toggleMenu();
      if (opened && e.detail === 0) {
        focusMenuItem('first');
      }
    });

    currentEl.btnMenu.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const wantLast = (e.key === 'ArrowUp');
        toggleMenu(true, { focus: wantLast ? 'last' : 'first' });
      } else if (e.key === 'Escape') {
        if (currentEl.menuPanel.classList.contains('show')) {
          e.preventDefault();
          toggleMenu(false, { returnFocus: true });
        }
      }
    });

    currentEl.menuPanel.addEventListener('keydown', (e) => {
      if (!currentEl.menuPanel.classList.contains('show')) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); moveMenuFocus(+1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); moveMenuFocus(-1); }
      else if (e.key === 'Home') { e.preventDefault(); focusMenuItem('first'); }
      else if (e.key === 'End') { e.preventDefault(); focusMenuItem('last'); }
      else if (e.key === 'Escape') { e.preventDefault(); toggleMenu(false, { returnFocus: true }); }
      else if (e.key === 'Tab') { toggleMenu(false); }
    });

    // Cerrar menú si foco sale del contenedor
    if (currentEl.menuRoot) {
      currentEl.menuRoot.addEventListener('focusout', () => {
        if (!currentEl.menuPanel.classList.contains('show')) return;
        setTimeout(() => {
          if (!currentEl.menuRoot.contains(document.activeElement)) {
            toggleMenu(false);
          }
        }, 0);
      });
    }

    currentEl.menuPanel.addEventListener('click', (e) => e.stopPropagation());
    currentEl.menuPanel.addEventListener('click', (e) => {
      const item = e.target && e.target.closest ? e.target.closest('[role="menuitem"]') : null;
      if (item) toggleMenu(false);
    });
    
    document.addEventListener('click', () => toggleMenu(false));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && currentEl.menuPanel.classList.contains('show')) {
        const shouldReturnFocus = currentEl.menuRoot && currentEl.menuRoot.contains(document.activeElement);
        toggleMenu(false, { returnFocus: shouldReturnFocus });
      }
    });

    const shareDialog = $('shareConfigDialog');
    const shareConsumptionInput = $('shareIncludeConsumption');
    const sharePrivateInput = $('shareIncludePrivate');
    const shareScope = $('shareConfigScope');
    const shareCancel = $('shareConfigCancel');
    const shareConfirm = $('shareConfigConfirm');
    const shareResultsButton = $('shareResults');
    const shareResultsWrap = $('shareResultsWrap');
    let shareLastFocusedEl = null;

    function shareScopeSegment(options) {
      if (options.includeConsumption && options.includePrivate) return 'completo';
      if (options.includeConsumption) return 'consumo';
      if (options.includePrivate) return 'privado';
      return 'minimo';
    }

    function trackShareEvent(eventName, options) {
      try {
        if (typeof window.__LF_trackDetail !== 'function') return;
        const detail = ['home'];
        if (options) detail.push(shareScopeSegment(options));
        window.__LF_trackDetail(eventName, detail, {
          title: eventName === 'url-compartida'
            ? 'Enlace compartido: home'
            : 'Diálogo de compartir abierto: home'
        });
      } catch (_) {}
    }

    function getShareOptions() {
      return {
        includeConsumption: Boolean(shareConsumptionInput?.checked),
        includePrivate: Boolean(sharePrivateInput?.checked)
      };
    }

    function getShareDisclosure(options) {
      const included = ['ajustes generales del comparador'];
      if (options.includeConsumption) included.push('consumo, excedentes y días');
      if (options.includePrivate) included.push('saldo BV y bono social');
      return `Incluye ${included.join(', ')}.`;
    }

    function updateShareScope() {
      if (shareScope) shareScope.textContent = getShareDisclosure(getShareOptions());
    }

    function closeShareDialog({ returnFocus = true } = {}) {
      if (!shareDialog || shareDialog.hidden) return;
      shareDialog.hidden = true;
      shareDialog.classList.remove('show');
      shareDialog.setAttribute('aria-hidden', 'true');
      document.body.classList.remove('lf-share-open');
      if (returnFocus && shareLastFocusedEl && typeof shareLastFocusedEl.focus === 'function') {
        try { shareLastFocusedEl.focus(); } catch {}
      }
      shareLastFocusedEl = null;
    }

    async function shareConfiguration(options) {
      const all = saveInputs();
      const data = {
        p1: all.p1,
        p2: all.p2,
        zonaFiscal: all.zonaFiscal,
        viviendaCanarias: all.viviendaCanarias,
        solarOn: all.solarOn
      };
      if (options.includeConsumption) {
        Object.assign(data, {
          dias: all.dias,
          cPunta: all.cPunta,
          cLlano: all.cLlano,
          cValle: all.cValle,
          exTotal: all.exTotal
        });
      }
      if (options.includePrivate) {
        Object.assign(data, {
          bvSaldo: all.bvSaldo,
          bonoSocialOn: all.bonoSocialOn,
          bonoSocialTipo: all.bonoSocialTipo,
          bonoSocialLimite: all.bonoSocialLimite
        });
      }
      const url = `${window.location.origin}${window.location.pathname}?${new URLSearchParams(data)}`;
      const disclosure = getShareDisclosure(options);

      if (navigator.share) {
        try {
          await navigator.share({
            title: 'Mi configuración - LuzFija.es',
            text: disclosure,
            url
          });
          trackShareEvent('url-compartida', options);
          toast('Configuración compartida');
          return true;
        } catch (err) {
          if (err?.name === 'AbortError') return false;
          lfDbg('[WARN] Error al compartir:', err);
        }
      }

      const copied = await copyText(url);
      if (!copied) {
        toast('No se pudo copiar el enlace. Inténtalo de nuevo.', 'err');
        return false;
      }
      trackShareEvent('url-compartida', options);
      toast(`Enlace copiado. ${disclosure}`);
      return true;
    }

    function openShareDialog(returnFocusEl = document.activeElement) {
      trackShareEvent('compartir-abierto');
      if (!shareDialog) {
        shareConfiguration({ includeConsumption: false, includePrivate: false });
        return;
      }
      shareLastFocusedEl = returnFocusEl;
      if (shareConsumptionInput) shareConsumptionInput.checked = false;
      if (sharePrivateInput) sharePrivateInput.checked = false;
      updateShareScope();
      shareDialog.hidden = false;
      shareDialog.classList.add('show');
      shareDialog.setAttribute('aria-hidden', 'false');
      document.body.classList.add('lf-share-open');
      setTimeout(() => shareCancel?.focus(), 0);
    }

    currentEl.btnShare.addEventListener('click', () => {
      toggleMenu(false);
      openShareDialog(currentEl.btnMenu);
    });
    shareResultsButton?.addEventListener('click', () => {
      openShareDialog(shareResultsButton);
    });
    document.addEventListener('lf:results-ready', (e) => {
      // `vigente: false`: ranking de datos que el usuario ya cambio; no se ofrece compartirlo.
      if (e?.detail?.origin === 'home' && e.detail.vigente !== false && shareResultsWrap) shareResultsWrap.hidden = false;
    });
    shareConsumptionInput?.addEventListener('change', updateShareScope);
    sharePrivateInput?.addEventListener('change', updateShareScope);
    shareCancel?.addEventListener('click', () => closeShareDialog());
    shareConfirm?.addEventListener('click', async () => {
      const options = getShareOptions();
      closeShareDialog({ returnFocus: false });
      await shareConfiguration(options);
    });
    shareDialog?.addEventListener('click', (e) => {
      if (e.target === shareDialog) closeShareDialog();
    });
    document.addEventListener('keydown', (e) => {
      if (!shareDialog || shareDialog.hidden) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeShareDialog();
        return;
      }
      if (e.key !== 'Tab') return;
      const focusable = Array.from(shareDialog.querySelectorAll('input:not([disabled]), button:not([disabled])'));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!shareDialog.contains(document.activeElement) || (e.shiftKey && document.activeElement === first)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    });

    // Clear cache
    currentEl.btnClearCache?.addEventListener('click', async () => {
      toggleMenu(false);

      if (!confirm('¿Limpiar toda la caché? Esto forzará la recarga de todos los recursos.')) {
        return;
      }

      try {
        toast('Limpiando caché...', 'info');

        try {
          // "Limpiar cache" NO es un reset total: solo debe borrar cache tecnica
          // (pvpc_cache_v3:*), nunca configuracion ni datos guardados por el usuario
          // (Mi tarifa, escenario solar, tema, inputs de la home). Para eso ya existen
          // botones separados ("Limpiar datos guardados", "Borrar") que si avisan de
          // perdida de datos.
          const keysToRemove = [];
          for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith('pvpc_cache_v3:')) keysToRemove.push(key);
          }
          keysToRemove.forEach((key) => localStorage.removeItem(key));
          lfDbg('[CACHE] localStorage: cache PVPC limpiada (' + keysToRemove.length + ' claves)');
        } catch (e) {}
        try { sessionStorage.clear(); lfDbg('[CACHE] sessionStorage limpiado'); } catch (e) {}

        if ('serviceWorker' in navigator) {
          try {
            const registrations = await navigator.serviceWorker.getRegistrations();
            for (const registration of registrations) {
              await registration.unregister();
              lfDbg('[CACHE] Service Worker desregistrado');
            }

            if ('caches' in window) {
              const cacheNames = await caches.keys();
              await Promise.all(cacheNames.map(name => caches.delete(name)));
              lfDbg('[CACHE] Cachés del SW limpiadas:', cacheNames.length);
            }
          } catch (e) {
            lfDbg('[WARN] Error limpiando Service Worker:', e);
          }
        }

        toast('✅ Caché limpiada. Recargando...', 'info');
        setTimeout(() => { window.location.reload(true); }, 1000);
      } catch (error) {
        toast('Error al limpiar caché', 'err');
        lfDbg('[ERROR] Error limpiando caché:', error);
      }
    });

    // Factura parser (si existe)
    if (typeof window.__LF_bindFacturaParser === 'function') {
      window.__LF_bindFacturaParser();
    }

    // CSV Importer
    try {
      initCSVImporter();
    } catch (e) {
      lfDbg('[ERROR] Error inicializando CSV importer:', e);
    }
    // Los botones de importar vienen en el HTML (sin salto al arrancar): si su modulo no ha
    // llegado a conectarlos, se ocultan en vez de quedar como botones que no hacen nada.
    const ocultarSiInerte = (id) => {
      const b = document.getElementById(id);
      if (b && !b.dataset.lfListo) b.hidden = true;
    };
    ocultarSiInerte('btnSubirCSV');

    // Importacion directa desde Datadis (opcional; uso perezoso, ver ARRANQUE-CARGA.md 3.1).
    // Va despues del CSV: el boton se coloca junto a "Importar CSV".
    try {
      if (typeof window.LF.initDatadisImport === 'function') window.LF.initDatadisImport();
    } catch (e) {
      lfDbg('[ERROR] Error inicializando importacion Datadis:', e);
    }
    ocultarSiInerte('btnImportarDatadis');

    // Scroll to results
    $('scrollToResults')?.addEventListener('click', () => {
      $('heroKpis')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    // Tarifa personalizada
    $('compararMiTarifa')?.addEventListener('change', (e) => {
      const form = $('miTarifaForm');
      if (!form) return;
      form.style.display = e.target.checked ? 'block' : 'none';
      if (e.target.checked) updateMiTarifaForm();
      // Al marcar/desmarcar, limpiar/validar errores de "Mi tarifa" y recalcular
      // el estado del botón. marcarVacios: false evita el flash rojo de campos
      // vacíos al abrir el formulario; el guard de calculate() sí los marcará.
      if (typeof validateMiTarifa === 'function') validateMiTarifa({ silent: true, marcarVacios: false });
      scheduleCalculateDebounced();
    });

    $('solarOn')?.addEventListener('change', () => {
      if ($('compararMiTarifa')?.checked) updateMiTarifaForm();
    });

    // Al entrar, descargar siempre tarifas desde red (sin caché)
    fetchTarifas(true, { silent: true, diagnosticReason: 'startup' }).catch(() => {});

    // Auto-refresh: al volver al foco/visibilidad y cada 15 minutos
    // Diferido con requestIdleCallback para no bloquear INP
    const _ric = window.requestIdleCallback
      ? (cb) => requestIdleCallback(cb, { timeout: 2000 })
      : (cb) => setTimeout(cb, 150);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        _ric(() => refreshTarifasAndMaybeRecalc('visible'));
      }
    });
    window.addEventListener('focus', () => _ric(() => refreshTarifasAndMaybeRecalc('focus')));
    window.addEventListener('online', () => refreshTarifasAndMaybeRecalc('online'));

    setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if ((!state.rows || state.rows.length === 0) && !state.lastSignature) return;
      _ric(() => refreshTarifasAndMaybeRecalc('interval'));
    }, AUTO_REFRESH_MS);
  });

  // ===== LIMPIEZA DE SW PROBLEMÁTICOS =====
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations().then(registrations => {
      registrations.forEach(registration => {
        // Una primera instalación en curso aún no tiene worker activo: cancelarla reiniciaría la descarga.
        const worker = registration.active || registration.waiting || registration.installing;
        if (!worker || worker.scriptURL.includes('Unknown')) {
          registration.unregister();
        }
      });
    }).catch(() => {});
  }

  // ===== PWA SERVICE WORKER =====
  // Registro + auto-update + guard de recarga: lógica compartida con
  // shell-lite.js, extraída a js/lf-sw-update.js (cargado antes en index.html).
  if (window.LF && typeof window.LF.initSwUpdate === 'function') {
    window.LF.initSwUpdate({ swUrl: 'sw.js', dbg: lfDbg });
  }

  // ===== PWA INSTALL =====
  let __lf_deferredInstallPrompt = null;
  let __lf_installButton = null;

  document.addEventListener('DOMContentLoaded', function() {
    __lf_installButton = document.querySelector('[data-install-pwa]');
    if (!__lf_installButton) return;

    __lf_installButton.style.display = 'none';

    __lf_installButton.addEventListener('click', function() {
      if (__lf_deferredInstallPrompt) {
        try {
          __lf_deferredInstallPrompt.prompt();
          __lf_deferredInstallPrompt.userChoice.then(function(_choiceResult) {
            __lf_deferredInstallPrompt = null;
            __lf_installButton.style.display = 'none';
          }).catch(function(err) {
            lfDbg('[WARN] Error en userChoice:', err);
          });
        } catch (e) {
          lfDbg('[WARN] No se ha podido lanzar el prompt de instalación nativo:', e);
        }
        return;
      }

      var ua = navigator.userAgent || '';
      var installHint;
      if (/Android/i.test(ua)) {
        installHint = 'Para instalar LuzFija, abre el menú del navegador (⋮) y pulsa "Instalar app".';
      } else if (/iPhone|iPad|iPod/i.test(ua)) {
        installHint = 'Para instalar LuzFija, pulsa el botón de compartir y luego "Añadir a pantalla de inicio".';
      } else {
        installHint = 'Puedes instalar esta web como app usando la opción "Instalar" de tu navegador.';
      }
      if (typeof toast === 'function') toast(installHint, 'ok');
      else alert(installHint);
    });

    if (__lf_deferredInstallPrompt) {
      __lf_installButton.style.display = 'inline-flex';
    }
  });

  window.addEventListener('beforeinstallprompt', function(event) {
    __lf_deferredInstallPrompt = event;
    if (__lf_installButton) {
      __lf_installButton.style.display = 'inline-flex';
    }
  });

  // ===== EXPORT GLOBAL FUNCTIONS =====
  // Para compatibilidad con otros scripts (factura.js, desglose, etc.)
  window.runCalculation = runCalculation;
  window.calculate = calculate;
  window.scheduleCalculateDebounced = scheduleCalculateDebounced;
  window.toggleMenu = toggleMenu;

})();
