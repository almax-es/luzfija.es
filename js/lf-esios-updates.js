/**
 * @license PolyForm-Shield-1.0.0
 * Required Notice: Copyright (c) 2026 Luis Oscar Soler Bernal / LuzFija.es
 * This software is licensed under the PolyForm Shield License 1.0.0.
 * See the LICENSE file in the repository root for full terms.
 */

(function () {
  'use strict';

  const zones = {
    8741: 'Península',
    8742: 'Canarias',
    8743: 'Baleares',
    8744: 'Ceuta',
    8745: 'Melilla'
  };
  const indicators = { pvpc: 1001, surplus: 1739, ssaa: 10328 };
  const formatter = new Intl.DateTimeFormat('es-ES', {
    timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit', year: 'numeric'
  });
  const unavailable = 'Fecha no disponible';

  async function getDate(source, geo) {
    const fetchJson = window.LF?.csvUtils?.fetchJsonWithTimeout;
    if (!fetchJson) return unavailable;
    try {
      const path = `/data/${source}/${geo ? `${geo}/` : ''}index.json`;
      const { response, data } = await fetchJson(path, { cache: 'no-store' });
      if (!response.ok || data?.indicator !== indicators[source] ||
          data.schema_version !== (geo ? 2 : 1) || (geo && data.geo_id !== Number(geo))) {
        return unavailable;
      }
      if (typeof data.generated_at_utc !== 'string') return unavailable;
      const date = new Date(data.generated_at_utc);
      return Number.isFinite(date.getTime()) ? formatter.format(date) : unavailable;
    } catch {
      return unavailable;
    }
  }

  async function showDates(element) {
    const source = element.dataset.esiosSource;
    if (source === 'ssaa') {
      element.textContent = await getDate(source);
      return;
    }
    const entries = Object.entries(zones);
    const dates = await Promise.all(entries.map(([geo]) => getDate(source, geo)));
    element.textContent = dates.every(date => date === dates[0]) ? dates[0] :
      entries.map(([, name], index) => `${name}: ${dates[index]}`).join(' · ');
  }

  const details = document.querySelector('[data-esios-updates]');
  if (!details) return;
  let loading = false;
  async function refresh() {
    if (!details.open || loading) return;
    loading = true;
    const elements = [...details.querySelectorAll('[data-esios-source]')];
    elements.forEach(element => { element.textContent = 'Consultando fecha…'; });
    try {
      await Promise.all(elements.map(showDates));
    } finally {
      loading = false;
    }
  }
  details.addEventListener('toggle', refresh);
  refresh();
})();
