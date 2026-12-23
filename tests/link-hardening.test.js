import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

function walkFiles(dir, exts) {
  const out = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name.startsWith('.codex-')) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(fullPath, exts));
    else if (entry.isFile() && exts.some((ext) => fullPath.endsWith(ext))) out.push(fullPath);
  }
  return out;
}

function getAttr(tag, name) {
  const re = new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, 'i');
  return (tag.match(re) || [])[1] || '';
}

function relTokens(tag) {
  return new Set(getAttr(tag, 'rel').toLowerCase().split(/\s+/).filter(Boolean));
}

function lineFor(content, index) {
  return content.slice(0, index).split(/\r?\n/).length;
}

function findBlankTargetIssues(content, relPath) {
  const issues = [];
  const re = /<a\b[^>]*target\s*=\s*["']_blank["'][^>]*>/gi;
  for (const match of content.matchAll(re)) {
    const tag = match[0];
    if (!relTokens(tag).has('noopener')) issues.push(`${relPath}:${lineFor(content, match.index)}`);
  }
  return issues;
}

function isTransactionalTariffLink(tag) {
  const classes = new Set(getAttr(tag, 'class').split(/\s+/).filter(Boolean));
  return ['web', 'bv-link-tarifa', 'bv-alt-btn-info'].some((className) => classes.has(className));
}

function findTransactionalTariffLinkIssues(content, relPath) {
  const issues = [];
  const re = /<a\b[^>]*target\s*=\s*["']_blank["'][^>]*>/gi;
  for (const match of content.matchAll(re)) {
    const tag = match[0];
    if (!isTransactionalTariffLink(tag)) continue;

    const tokens = relTokens(tag);
    const referrerPolicy = getAttr(tag, 'referrerpolicy').toLowerCase();
    const line = lineFor(content, match.index);

    if (!tokens.has('nofollow')) issues.push(`${relPath}:${line} missing rel=nofollow`);
    if (tokens.has('noreferrer')) issues.push(`${relPath}:${line} must not use rel=noreferrer`);
    if (tokens.has('sponsored')) issues.push(`${relPath}:${line} must not use rel=sponsored`);
    if (referrerPolicy !== 'origin') issues.push(`${relPath}:${line} missing referrerpolicy=origin`);
  }
  return issues;
}

describe('External link hardening', () => {
  it('all target=_blank links in HTML/JS include rel=noopener', () => {
    const root = path.resolve(__dirname, '..');
    const files = walkFiles(root, ['.html', '.js']);
    const issues = [];

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      const relPath = path.relative(root, file).replace(/\\/g, '/');
      issues.push(...findBlankTargetIssues(content, relPath));
    }

    expect(issues, issues.join('\n')).toEqual([]);
  });

  it('los enlaces a otras webs muestran el origen y no pasan PageRank; los propios si lo pasan', () => {
    // Decision del promotor (21/12/2026): comercializadoras, organismos y foro deben ver el origen.
    // Sin noreferrer el navegador manda solo https://luzfija.es/, nunca la ruta ni los parametros.
    // nofollow a toda web ajena, tambien fuentes oficiales; no entre las paginas del proyecto.
    const PROPIA = /^https:\/\/(?:(?:www\.|foro\.)?luzfija\.es(?:[/?#]|$)|github\.com\/almax-es(?:[/?#]|$)|www\.facebook\.com\/groups\/luzfija(?:[/?#]|$)|forocoches\.com\/foro\/showthread\.php\?t=10858650(?:$|&))/;
    const root = path.resolve(__dirname, '..');
    const files = walkFiles(root, ['.html', '.js']).filter((file) => {
      const relPath = path.relative(root, file).replace(/\\/g, '/');
      return relPath.endsWith('.html') || relPath.startsWith('js/');
    });
    const issues = [];
    let externos = 0;
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      const relPath = path.relative(root, file).replace(/\\/g, '/');
      if (/<meta\b[^>]*name=["']referrer["']/i.test(content)) issues.push(`${relPath} meta referrer`);
      for (const match of content.matchAll(/<a\b[^>]*>/gi)) {
        if (!/^(?:https?:\/\/|\$\{)/i.test(getAttr(match[0], 'href'))) continue;
        externos++;
        const tokens = relTokens(match[0]);
        const donde = `${relPath}:${lineFor(content, match.index)}`;
        if (tokens.has('noreferrer')) issues.push(`${donde} noreferrer`);
        const propia = PROPIA.test(getAttr(match[0], 'href'));
        if (tokens.has('nofollow') === propia) issues.push(`${donde} ${propia ? 'sobra' : 'falta'} nofollow`);
      }
    }
    // El enlace "Web oficial" de la factura se crea por DOM, no como etiqueta.
    const factura = fs.readFileSync(path.join(root, 'js/factura.js'), 'utf8');
    expect(factura).toContain("website.rel = 'noopener nofollow';");
    expect(externos).toBeGreaterThan(50);
    expect(issues, issues.join('\n')).toEqual([]);
  });

  it('transactional tariff links send origin referrer without passing SEO signals', () => {
    const root = path.resolve(__dirname, '..');
    const files = [
      path.join(root, 'js', 'lf-render.js'),
      ...fs.readdirSync(path.join(root, 'js', 'bv'))
        .filter((file) => /^bv-ui.*\.js$/.test(file))
        .sort()
        .map((file) => path.join(root, 'js', 'bv', file))
    ];
    const issues = [];

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      const relPath = path.relative(root, file).replace(/\\/g, '/');
      issues.push(...findTransactionalTariffLinkIssues(content, relPath));
    }

    expect(issues, issues.join('\n')).toEqual([]);
  });
});
