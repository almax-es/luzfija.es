import { describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, spawnSync } from 'child_process';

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

  // 10/12/2026: pvpc.yml hizo push y 3 s despues lanzo tests.yml con `ref: main`; GitHub asocio
  // el run al commit ANTERIOR, que probo y desplego en verde datos sin los precios de manana.
  // La API de dispatch no admite un SHA, asi que el receptor decide: trae la punta de la rama,
  // exige que incluya el commit publicado y build_pages construye exactamente ese commit.
  it('despliega el commit probado y no el que GitHub asocia al dispatch', () => {
    const workflow = readRepoFile('.github/workflows/tests.yml');
    const onBlock = workflow.slice(0, workflow.indexOf('\njobs:'));
    expect(onBlock).toMatch(/workflow_dispatch:\s+inputs:\s+expected_sha:[\s\S]*?required: false/);

    const testJob = workflow.slice(workflow.indexOf('\n  test:'), workflow.indexOf('\n  build_pages:'));
    expect(testJob).toContain('sha: ${{ steps.resolve.outputs.sha }}');
    expect(testJob).toContain("ref: ${{ github.event_name == 'workflow_dispatch' && github.ref || '' }}");
    expect(testJob).toContain("EXPECTED_SHA: ${{ github.event_name == 'workflow_dispatch' && inputs.expected_sha || '' }}");
    expect(testJob).toContain('run: bash scripts/resolve-deploy-sha.sh');
    // El commit se resuelve antes de instalar y probar nada.
    expect(testJob.indexOf('id: resolve')).toBeLessThan(testJob.indexOf('npm ci'));
    expect(testJob.indexOf('id: resolve')).toBeGreaterThan(testJob.indexOf('actions/checkout@'));

    const buildJob = workflow.slice(workflow.indexOf('\n  build_pages:'), workflow.indexOf('\n  deploy_pages:'));
    expect(buildJob).toContain('ref: ${{ needs.test.outputs.sha }}');
    expect(buildJob).toContain('TESTED_SHA: ${{ needs.test.outputs.sha }}');
    expect(buildJob).toContain('"$ACTUAL_SHA" != "$TESTED_SHA"');
    expect(buildJob.indexOf('TESTED_SHA')).toBeLessThan(buildJob.indexOf('Construir artefacto publico'));
  });

  it.each([
    ['.github/workflows/pvpc.yml', '- name: Commit and push if there are changes', '- name: Trigger tests workflow for published data update'],
    ['.github/workflows/cnmc-commercializers.yml', '- name: Commit and push mirrored census', '- name: Trigger tests and Pages deployment']
  ])('%s envia a tests.yml el commit que acaba de publicar', (file, publishMarker, dispatchMarker) => {
    const workflow = readRepoFile(file);
    const publishAt = workflow.indexOf(publishMarker);
    const dispatchAt = workflow.indexOf(dispatchMarker);
    const publish = workflow.slice(publishAt, dispatchAt);
    const dispatchEnd = workflow.indexOf('\n      - name:', dispatchAt + dispatchMarker.length);
    const dispatch = workflow.slice(dispatchAt, dispatchEnd === -1 ? workflow.length : dispatchEnd);

    expect(publishAt).toBeGreaterThanOrEqual(0);
    expect(dispatchAt).toBeGreaterThan(publishAt);
    expect(publish).toContain('id: publish');
    // Tras el push (y el rebase que lo precede), no antes.
    expect(publish.indexOf('echo "pushed_sha=$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"'))
      .toBeGreaterThan(publish.indexOf('git push'));
    expect(dispatch).toContain('PUSHED_SHA: ${{ steps.publish.outputs.pushed_sha }}');
    expect(dispatch).toContain('"inputs\\":{\\"expected_sha\\":\\"$PUSHED_SHA\\"}');
    expect(dispatch).not.toContain(`-d '{"ref":"main"}'`);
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

// Git Bash en Windows (no el bash.exe de System32, que es WSL); en Linux/macOS, el del sistema.
function findBash() {
  if (process.platform !== 'win32') return 'bash';
  try {
    const execPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
    const candidate = path.resolve(execPath, '..', '..', '..', 'bin', 'bash.exe');
    return fs.existsSync(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

const BASH = findBash();
const RESOLVE_SCRIPT = path.join(repoRoot, 'scripts', 'resolve-deploy-sha.sh').replace(/\\/g, '/');

// Cada prueba lanza varios `git` reales: en Windows y con la suite completa en paralelo tardan
// 6-8 s (el .bat del 10/12/2026 cayo en el limite por defecto de 5 s).
describe.skipIf(!BASH)('scripts/resolve-deploy-sha.sh con repositorios git reales', { timeout: 60_000 }, () => {
  const makeEnv = (tmp) => {
    const globalConfig = path.join(tmp, 'gitconfig');
    if (!fs.existsSync(globalConfig)) fs.writeFileSync(globalConfig, '');
    return {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: globalConfig,
      GIT_AUTHOR_NAME: 'ci', GIT_AUTHOR_EMAIL: 'ci@example.invalid',
      GIT_COMMITTER_NAME: 'ci', GIT_COMMITTER_EMAIL: 'ci@example.invalid'
    };
  };

  // origin (bare) <- dev, que publica commits; runner es el checkout del job.
  const setup = () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-resolve-sha-'));
    const env = makeEnv(tmp);
    const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
    const origin = path.join(tmp, 'origin.git');
    const dev = path.join(tmp, 'dev');
    git(tmp, 'init', '--quiet', '--bare', '-b', 'main', origin);
    git(tmp, 'clone', '--quiet', origin, dev);
    const commit = (name) => {
      fs.writeFileSync(path.join(dev, `${name}.txt`), name);
      git(dev, 'add', '.');
      git(dev, 'commit', '--quiet', '-m', name);
      git(dev, 'push', '--quiet', 'origin', 'HEAD:main');
      return git(dev, 'rev-parse', 'HEAD');
    };
    const checkoutRunner = () => {
      const runner = path.join(tmp, `runner-${fs.readdirSync(tmp).length}`);
      git(tmp, 'clone', '--quiet', origin, runner);
      return runner;
    };
    const run = (cwd, vars) => {
      const output = path.join(tmp, `out-${Date.now()}-${Math.random()}`);
      fs.writeFileSync(output, '');
      const result = spawnSync(BASH, [RESOLVE_SCRIPT], {
        cwd,
        env: {
          ...env,
          GITHUB_REF: 'refs/heads/main',
          GITHUB_OUTPUT: output.replace(/\\/g, '/'),
          LF_RESOLVE_FETCH_ATTEMPTS: '2',
          LF_RESOLVE_FETCH_DELAY: '0',
          ...vars
        },
        encoding: 'utf8'
      });
      return { ...result, out: fs.readFileSync(output, 'utf8') };
    };
    return { tmp, git, commit, checkoutRunner, run };
  };

  it('reproduce el 10/12/2026: GitHub asocia el run al commit anterior y se despliega el publicado', () => {
    const { tmp, commit, checkoutRunner, run } = setup();
    try {
      const viejo = commit('d92a949-datos-hasta-hoy');
      const nuevo = commit('c2b7dc1-precios-de-manana');
      const runner = checkoutRunner();
      const res = run(runner, { GITHUB_SHA: viejo, EXPECTED_SHA: nuevo });
      expect(res.status, res.stderr + res.stdout).toBe(0);
      expect(res.out).toBe(`sha=${nuevo}\n`);
      expect(res.stdout).toContain(`::notice::GitHub asocio este run a ${viejo}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('vuelve a traer la rama si el checkout aun no tenia el commit publicado', () => {
    const { tmp, git, commit, checkoutRunner, run } = setup();
    try {
      commit('base');
      const runner = checkoutRunner();
      const nuevo = commit('publicado-despues-del-checkout');
      const res = run(runner, { EXPECTED_SHA: nuevo });
      expect(res.status, res.stderr + res.stdout).toBe(0);
      expect(res.out).toBe(`sha=${nuevo}\n`);
      expect(git(runner, 'rev-parse', 'HEAD')).toBe(nuevo);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('despliega un descendiente del commit publicado (otro push llego antes del checkout)', () => {
    const { tmp, commit, checkoutRunner, run } = setup();
    try {
      const publicado = commit('datos');
      const posterior = commit('push-manual-posterior');
      const res = run(checkoutRunner(), { EXPECTED_SHA: publicado });
      expect(res.status, res.stderr + res.stdout).toBe(0);
      expect(res.out).toBe(`sha=${posterior}\n`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('falla en rojo y sin salida si la rama nunca incluye el commit esperado', () => {
    const { tmp, git, commit, checkoutRunner, run } = setup();
    try {
      commit('main');
      const runner = checkoutRunner();
      // Un commit que existe en el runner pero no esta en main (p. ej. historial aplastado).
      fs.writeFileSync(path.join(runner, 'ajeno.txt'), 'x');
      git(runner, 'add', '.');
      git(runner, 'commit', '--quiet', '-m', 'ajeno');
      const ajeno = git(runner, 'rev-parse', 'HEAD');
      git(runner, 'checkout', '--quiet', '--detach', 'origin/main');
      const res = run(runner, { EXPECTED_SHA: ajeno });
      expect(res.status).toBe(1);
      expect(res.stdout).toContain(`::error::La rama (`);
      expect(res.stdout).toContain(`no incluye el commit publicado ${ajeno}`);
      expect(res.out).toBe('');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rechaza un expected_sha que no es un SHA completo y no lo repite en el log', () => {
    const { tmp, commit, checkoutRunner, run } = setup();
    try {
      commit('main');
      const res = run(checkoutRunner(), { EXPECTED_SHA: 'main::warning::x' });
      expect(res.status).toBe(1);
      expect(res.stdout).toContain('::error::expected_sha debe ser un SHA completo');
      expect(res.stdout).not.toContain('::warning::x');
      expect(res.out).toBe('');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('sin expected_sha (push, pull_request o lanzamiento manual) usa el commit del checkout', () => {
    const { tmp, commit, checkoutRunner, run } = setup();
    try {
      const tip = commit('main');
      const res = run(checkoutRunner(), { GITHUB_SHA: tip, EXPECTED_SHA: '' });
      expect(res.status, res.stderr + res.stdout).toBe(0);
      expect(res.out).toBe(`sha=${tip}\n`);
      expect(res.stdout).not.toContain('::notice::');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
