import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

const repoRoot = path.resolve(__dirname, '..');
const readRepoFile = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');

describe('CI workflow hardening', () => {
  it('reintenta y hace fallar visiblemente el dispatch post-push de tests.yml', () => {
    const workflow = readRepoFile('.github/workflows/pvpc.yml');
    const marker = '- name: Trigger tests workflow for published data update';
    const start = workflow.indexOf(marker);
    const end = workflow.indexOf('\n      - name:', start + marker.length);
    const step = workflow.slice(start, end === -1 ? workflow.length : end);

    expect(start).toBeGreaterThanOrEqual(0);
    expect(step).toContain('curl --fail-with-body -L');
    expect(step).toContain('--retry 3');
    expect(step).toContain('--retry-delay 5');
    expect(step).toContain('--retry-connrefused');
    expect(step).toContain('if ! curl');
    expect(step).toContain('::error::');
    expect(step).toContain('exit 1');
    expect(step).toContain('/actions/workflows/tests.yml/dispatches');
  });
  it('cancela los tests antiguos de la misma rama sin cancelar nunca un despliegue en curso', () => {
    const workflow = readRepoFile('.github/workflows/tests.yml');
    const testJob = workflow.slice(workflow.indexOf('\n  test:'), workflow.indexOf('\n  build_pages:'));
    expect(testJob).toMatch(/concurrency:\s+group: tests-\$\{\{ github\.ref \}\}\s+cancel-in-progress: true/);

    const deployJob = workflow.slice(workflow.indexOf('\n  deploy_pages:'));
    expect(deployJob).toMatch(/group: github-pages-\$\{\{ github\.ref \}\}\s+cancel-in-progress: false/);
    // Un `concurrency` a nivel de workflow cancelaria tambien el despliegue.
    expect(workflow.slice(0, workflow.indexOf('\njobs:'))).not.toContain('concurrency:');
  });
  it('fija todas las actions de GitHub a SHAs completos con versión legible', () => {
    const workflows = [
      '.github/workflows/cnmc-commercializers.yml',
      '.github/workflows/pvpc.yml',
      '.github/workflows/tests.yml',
      '.github/workflows/factura-e2e.yml'
    ];
    const expectedPins = new Map([
      ['actions/checkout', ['3d3c42e5aac5ba805825da76410c181273ba90b1', 'v7.0.1']],
      ['actions/setup-node', ['8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce', 'v7.2.0']],
      ['actions/setup-python', ['6d4fd22b20465ccc0f7354476588e8df7c9ca0e0', 'v7.1.0']],
      ['actions/configure-pages', ['45bfe0192ca1faeb007ade9deae92b16b8254a0d', 'v6.0.0']],
      ['actions/upload-pages-artifact', ['fc324d3547104276b827a68afc52ff2a11cc49c9', 'v5.0.0']],
      ['actions/deploy-pages', ['368f82528645a54fb793d4d04e342629a3f51346', 'v5.0.1']],
      ['browser-actions/setup-chrome', ['48ad923757ca74d66703209fe939badbdf80f2f4', 'v2.2.0']]
    ]);

    for (const relativePath of workflows) {
      const workflow = readRepoFile(relativePath);
      const actionLines = workflow.split('\n').filter((line) => line.includes('uses: '));
      expect(actionLines.length).toBeGreaterThan(0);

      for (const line of actionLines) {
        const match = line.match(/uses:\s+([^@\s]+)@([0-9a-f]{40})\s+#\s+(v\d+\.\d+\.\d+)\s*$/);
        expect(match, `Referencia mutable o sin comentario de versión en ${relativePath}: ${line.trim()}`).not.toBeNull();
        const [, action, sha, version] = match;
        expect(expectedPins.get(action), `Action no inventariada en el guard: ${action}`).toEqual([sha, version]);
      }
    }
  });

  it('ejecuta el E2E real de factura en Chromium bajo demanda y en cambios de runtime', () => {
    const workflow = readRepoFile('.github/workflows/factura-e2e.yml');

    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).toContain('pull_request:');
    expect(workflow).toContain('LF_RUN_CHROMIUM_E2E: "1"');
    expect(workflow).toContain('CHROMIUM_BIN: ${{ steps.setup-chrome.outputs.chrome-path }}');
    expect(workflow).toContain('npx vitest run tests/factura-lifecycle-chromium.test.js');
    expect(workflow).toContain('vendor/pdfjs/**');
    expect(workflow).toContain('tests/fixtures/*.pdf');
    expect(workflow).toContain('js/factura*.js');
    expect(workflow).not.toContain('"js/**"');
    expect(workflow).toContain('timeout-minutes: 15');
  });

  it('replica el censo cada dia sin frenar por el contenido del listado', () => {
    const workflow = readRepoFile('.github/workflows/cnmc-commercializers.yml');
    const describeAt = workflow.indexOf('- name: Describe census changes');
    const validateAt = workflow.indexOf('- name: Validate mirrored census');
    const commitAt = workflow.indexOf('- name: Commit and push mirrored census');
    const deployAt = workflow.indexOf('- name: Trigger tests and Pages deployment');

    expect(workflow).toContain("cron: '23 7 * * *'");
    expect(workflow).toContain('scripts/classify-cnmc-commercializers-update.mjs');
    expect(workflow).toContain('git add data/cnmc-commercializers.json');
    expect(workflow).toContain('/actions/workflows/tests.yml/dispatches');

    // La politica es espejo: bajas, modificaciones y cambios de metadatos se
    // publican igual. Lo unico que puede detener la publicacion es un fallo
    // propio (parser o tests), nunca lo que traiga el listado.
    expect(workflow).not.toContain('complex_change');
    expect(workflow).not.toContain('simple_additive');
    expect(workflow).not.toContain('gh issue create');
    expect(workflow).not.toContain('gh issue comment');
    expect(workflow).not.toContain('issues: write');

    // La validacion no puede quedar condicionada a un tipo de cambio: si se
    // salta, un censo que rompe el contrato del extractor se publicaria solo.
    expect(validateAt).toBeGreaterThan(describeAt);
    expect(workflow.slice(validateAt, commitAt)).not.toContain('if:');
    expect(commitAt).toBeGreaterThan(validateAt);
    expect(deployAt).toBeGreaterThan(commitAt);

    // Sin cambios no se commitea. Con cron diario `syncedAt` cambia cada dia, asi que la
    // guarda por `status == unchanged` evita un commit y un despliegue diarios vacios.
    expect(workflow).toContain('git diff --quiet -- data/cnmc-commercializers.json');
    const publishAt = workflow.indexOf('- name: Commit and push mirrored census');
    const guardAt = workflow.indexOf('"$UPDATE_STATUS" = "unchanged"', publishAt);
    expect(guardAt).toBeGreaterThan(publishAt);
    expect(guardAt).toBeLessThan(workflow.indexOf('git add data/cnmc-commercializers.json'));
    expect(workflow).toContain('UPDATE_STATUS: ${{ steps.classify.outputs.status }}');
    expect(workflow).toContain("if: steps.publish.outputs.published == 'true'");

    expect(workflow).not.toMatch(/git add data\/(?:\s|$)/);
    expect(workflow).not.toContain('git add .');
  });

});
