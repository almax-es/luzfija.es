/**
 * @vitest-environment node
 */

import { describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { JSDOM } from 'jsdom';
import {
  getTodayMadridYmd,
  isSignificantlyDirty,
  parseSpanishLongDate,
  resolvePageDate
} from '../scripts/seo-date-logic.mjs';

const REPO_ROOT = path.resolve(__dirname, '..');
const PRIVACY_REL_PATH = 'privacidad.html';
const PRIVACY_ABS_PATH = path.join(REPO_ROOT, PRIVACY_REL_PATH);
const LEGAL_NOTICE_REL_PATH = 'aviso-legal.html';
const LEGAL_NOTICE_ABS_PATH = path.join(REPO_ROOT, LEGAL_NOTICE_REL_PATH);

function normalizeWhitespace(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function getExpectedDate(relPath) {
  try {
    const status = String(
      execFileSync('git', ['status', '--porcelain', '--', relPath], {
        cwd: REPO_ROOT,
        encoding: 'utf8'
      })
    ).trim();
    const normalizedRelPath = relPath.split(path.sep).join('/');
    const committed = status
      ? String(execFileSync('git', ['show', `HEAD:${normalizedRelPath}`], { cwd: REPO_ROOT, encoding: 'utf8' }))
      : '';
    const current = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
    return resolvePageDate({
      dirty: isSignificantlyDirty({ status, currentContent: current, committedContent: committed }),
      content: current,
      today: getTodayMadridYmd(),
      gitLastModifiedDate: ''
    });
  } catch {
    return getTodayMadridYmd();
  }
}

describe('Legal pages', () => {
  it('enlaza la política de privacidad y el aviso legal en el pie del observatorio', () => {
    const html = fs.readFileSync(path.join(REPO_ROOT, 'estadisticas/index.html'), 'utf8');
    const dom = new JSDOM(html);
    const footer = dom.window.document.querySelector('footer.obs-footer');
    expect(footer?.querySelector('a[href="/privacidad.html"]')?.textContent).toBe('Política de privacidad');
    expect(footer.querySelector('a[href="/aviso-legal.html"]')?.textContent).toBe('Aviso legal');
  });

  it('keeps privacy accordion sections flat and top-level', () => {
    const html = fs.readFileSync(PRIVACY_ABS_PATH, 'utf8');
    const dom = new JSDOM(html);
    const document = dom.window.document;

    expect(document.querySelectorAll('details details')).toHaveLength(0);

    const summaries = [...document.querySelectorAll('.accordion > .accordion-item > summary')]
      .map((el) => normalizeWhitespace(el.textContent));

    expect(summaries).toContain('Responsable del tratamiento');
  });

  it('keeps the visible privacy update date aligned with the file revision date', () => {
    const html = fs.readFileSync(PRIVACY_ABS_PATH, 'utf8');
    const match = html.match(/Última actualización:\s*([^<]+)/i);

    expect(match).toBeTruthy();
    expect(parseSpanishLongDate(match[1])).toBe(getExpectedDate(PRIVACY_REL_PATH));
  });

  // El aviso legal declara fuentes de datos y alcance del catalogo: una fecha visible
  // congelada mientras el texto cambia es justo el fallo que se corrigio el 27/08/2026.
  it('keeps the visible legal notice update date aligned with the file revision date', () => {
    const html = fs.readFileSync(LEGAL_NOTICE_ABS_PATH, 'utf8');
    const match = html.match(/Última actualización:\s*([^<]+)/i);

    expect(match).toBeTruthy();
    expect(parseSpanishLongDate(match[1])).toBe(getExpectedDate(LEGAL_NOTICE_REL_PATH));
  });

  it('muestra la fecha real de los datos ESIOS al consultar la fuente, también si difieren por zona', async () => {
    const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    const dom = new JSDOM(html, { runScripts: 'outside-only' });
    const { window } = dom;
    const requested = [];
    window.LF = { csvUtils: { fetchJsonWithTimeout: async (url) => {
      requested.push(url);
      const data = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, url.slice(1)), 'utf8'));
      data.generated_at_utc = data.geo_id === 8742 ? '2026-12-18T23:00:00+00:00' : '2026-12-19T23:00:00+00:00';
      return { response: { ok: data.geo_id !== 8745 }, data };
    } } };
    window.eval(fs.readFileSync(path.join(REPO_ROOT, 'js/lf-esios-updates.js'), 'utf8'));
    expect(requested).toEqual([]);
    const details = window.document.querySelector('[data-esios-updates]');
    details.open = true;
    await new Promise(resolve => window.setTimeout(resolve, 20));
    expect(requested).toHaveLength(11);
    expect(details.querySelector('[data-esios-source="pvpc"]').textContent).toContain('Canarias: 19/12/2026');
    expect(details.querySelector('[data-esios-source="surplus"]').textContent).toContain('Melilla: Fecha no disponible');
    expect(details.querySelector('[data-esios-source="ssaa"]').textContent).toBe('20/12/2026');
    window.close();
  });
});
