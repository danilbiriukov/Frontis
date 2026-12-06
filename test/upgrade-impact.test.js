import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { checkRequirements, collectUpgradeImpact, parseUpgradeTarget } from '../dist/collectors/upgrade-impact.js';
import { npmInProject } from '../dist/plugins/npm-process.js';

const cli = join(import.meta.dirname, '..', 'dist', 'cli.js');
const exec = promisify(execFile);
const name = '@frontis-fixture/example';

const requirements = {
  '2.0.0': {
    engines: { node: '>=99' },
    peerDependencies: { react: '^19.0.0', 'react-dom': '^19.0.0', 'optional-peer': '^1.0.0' },
    peerDependenciesMeta: { 'optional-peer': { optional: true } },
  },
  '2.0.1': { engines: { node: '>=18' }, peerDependencies: { react: '^18.0.0' } },
};

function manifest(version) {
  return {
    name, version, type: 'module', ...requirements[version],
    exports: { '.': { types: './index.d.ts' }, './sub': { types: './sub.d.ts' } },
    scripts: { preinstall: 'node -e "process.exit(83)"' },
  };
}

async function writeFiles(root, files) {
  for (const [file, content] of Object.entries(files)) {
    const path = join(root, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
}

async function archive(root, version, api, sub) {
  await writeFiles(root, {
    'package.json': JSON.stringify(manifest(version)),
    'index.d.ts': "export * from './api.js';\n",
    'api.d.ts': api,
    'sub.d.ts': sub,
  });
  const pack = await npmInProject(root, root)(['pack', '--ignore-scripts', '--json']);
  assert.equal(pack.code, 0);
  const [{ filename }] = JSON.parse(pack.stdout);
  return readFile(join(root, filename));
}

async function registry(t, releases) {
  const server = createServer((request, response) => {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const path = decodeURIComponent(new URL(request.url, origin).pathname.slice(1));
    if (path === name) {
      const versions = Object.fromEntries(Object.keys(releases).map((version) => [
        version, { ...manifest(version), dist: { tarball: `${origin}/tarballs/${version}` } },
      ]));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ name, versions, 'dist-tags': { latest: '2.0.1' } }));
    } else {
      const body = path.startsWith('tarballs/') ? releases[path.slice('tarballs/'.length)] : undefined;
      response.writeHead(body === undefined ? 404 : 200);
      response.end(body);
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  return `http://127.0.0.1:${server.address().port}/`;
}

test('--upgrade принимает точную версию обычного и scoped-пакета', () => {
  assert.deepEqual(parseUpgradeTarget('example@2.0.0'), { name: 'example', version: '2.0.0' });
  assert.deepEqual(parseUpgradeTarget(`${name}@2.0.0-rc.1`), { name, version: '2.0.0-rc.1' });
  for (const value of ['example', 'example@latest', 'example@^2.0.0', 'example&run@2.0.0', './../example@2.0.0']) {
    assert.equal(parseUpgradeTarget(value), undefined, value);
  }
});

test('карта отличает исчезнувшие используемые экспорты от неиспользуемых', async (t) => {
  const fixture = await mkdtemp(join(tmpdir(), 'frontis-upgrade-test-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const baseApi = 'export declare const kept: number, removed: number, unused: number;\n';
  const baseSub = 'export type RemovedType = string;\n';
  const releases = {
    '2.0.0': await archive(join(fixture, 'breaking'), '2.0.0', 'export declare const kept: number;\n', 'export {};\n'),
    '2.0.1': await archive(
      join(fixture, 'compatible'), '2.0.1', 'export declare const kept: number, removed: number;\n', baseSub,
    ),
  };
  const url = await registry(t, releases);
  const project = join(fixture, 'project');
  const installed = `node_modules/${name}`;
  const unchanged = {
    'package.json': JSON.stringify({ name: 'example-app', type: 'module', packageManager: 'npm@11', dependencies: { [name]: '1.0.0' } }),
    'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: {} }),
    [`${installed}/package.json`]: JSON.stringify(manifest('1.0.0')),
    [`${installed}/api.d.ts`]: baseApi,
    'node_modules/react/package.json': JSON.stringify({ name: 'react', version: '18.3.1' }),
  };
  const modules = Object.fromEntries(
    ['audit', 'outdated', 'knip', 'lint', 'prettier', 'coverage', 'node-version'].map((key) => [key, { enabled: false }]),
  );
  await writeFiles(project, {
    ...unchanged,
    [`${installed}/index.d.ts`]: "export * from './api.js';\n",
    [`${installed}/sub.d.ts`]: baseSub,
    'frontis.config.mjs': `export default ${JSON.stringify({ modules: { ...modules, 'build-size': { enabled: true } } })};\n`,
    'tsconfig.json': JSON.stringify({ compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext' } }),
    'dist/main.js': 'export {};\n',
    '.npmrc': `registry=${url}\n`,
    'src/main.ts': [
      `// import { unused } from '${name}';`,
      'import {',
      '  removed as renamed, kept,',
      `} from '${name}';`,
      `import type { RemovedType as T } from '${name}/sub';`,
      `import * as namespace from '${name}';`,
    ].join('\n'),
  });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !['npm_config_registry', 'npm_config_userconfig', 'npm_config_offline'].includes(key.toLowerCase())));
  env.npm_config_userconfig = join(fixture, 'empty-npmrc');
  const run = async (version) => {
    await exec(process.execPath, [cli, 'run', '--upgrade', `${name}@${version}`], { cwd: project, env, timeout: 90_000 });
    const result = JSON.parse(await readFile(join(project, '.frontis/result.json'), 'utf8'));
    const html = await readFile(join(project, '.frontis/report.html'), 'utf8');
    return { result, html };
  };
  const { result, html } = await run('2.0.0');
  assert.deepEqual(result.upgradeImpact, {
    target: { name, version: '2.0.0' },
    currentVersion: '1.0.0',
    status: 'ok',
    checkedImports: 3,
    skippedImports: 1,
    findings: [
      { file: 'src/main.ts', line: 3, specifier: name, exportedName: 'removed' },
      { file: 'src/main.ts', line: 5, specifier: `${name}/sub`, exportedName: 'RemovedType' },
    ],
    requirements: {
      status: 'ok',
      items: [
        { kind: 'node', name: 'Node.js', range: '>=99', installedVersion: process.versions.node, status: 'incompatible' },
        { kind: 'peer', name: 'optional-peer', range: '^1.0.0', status: 'optional-missing' },
        { kind: 'peer', name: 'react', range: '^19.0.0', installedVersion: '18.3.1', status: 'incompatible' },
        { kind: 'peer', name: 'react-dom', range: '^19.0.0', status: 'missing' },
      ],
    },
  });
  assert.match(html, /Влияние обновления зависимости/);
  assert.match(html, /<code>src\/main\.ts:3<\/code>/);
  assert.match(html, /<code>RemovedType<\/code>/);
  assert.match(html, /Требования целевой версии/);
  assert.match(html, /Несовместимых требований: 2\. Не установлено обязательных peer-зависимостей: 1\./);

  const compatible = await run('2.0.1');
  assert.equal(compatible.result.upgradeImpact.checkedImports, 3);
  assert.deepEqual(compatible.result.upgradeImpact.findings, []);
  assert.deepEqual(compatible.result.upgradeImpact.requirements.items.map(({ name, status }) => [name, status]), [
    ['Node.js', 'satisfied'], ['react', 'satisfied'],
  ]);
  assert.match(compatible.html, /Несовместимых требований нет/);
  assert.deepEqual(compatible.result.score, result.score);
  assert.match(compatible.html, /Среди проверенных импортов исчезнувших экспортов нет/);

  const unavailable = await run('3.0.0');
  assert.equal(unavailable.result.upgradeImpact.status, 'no-data');
  assert.match(unavailable.html, /Не удалось получить целевую версию/);
  assert.equal(unavailable.result.upgradeImpact.requirements.status, 'no-data');
  assert.match(unavailable.html, /Не удалось получить метаданные целевой версии/);
  assert.deepEqual(unavailable.result.score, result.score);
  for (const [file, content] of Object.entries(unchanged)) {
    assert.equal(await readFile(join(project, file), 'utf8'), content);
  }

  const plain = join(fixture, 'plain');
  await writeFiles(plain, {
    'package.json': JSON.stringify({ name: 'plain-app', dependencies: { [name]: '1.0.0' } }),
    [`${installed}/package.json`]: JSON.stringify(manifest('1.0.0')),
    '.npmrc': `registry=${url}\n`,
    'src/main.js': `import { kept } from '${name}';\n`,
  });
  const previous = process.env.npm_config_userconfig;
  process.env.npm_config_userconfig = env.npm_config_userconfig;
  t.after(() => {
    if (previous === undefined) delete process.env.npm_config_userconfig;
    else process.env.npm_config_userconfig = previous;
  });
  const withoutTypes = await collectUpgradeImpact(plain, { name, version: '2.0.1' });
  assert.equal(withoutTypes.status, 'no-data');
  assert.deepEqual(withoutTypes.requirements.items.map(({ name, status }) => [name, status]), [
    ['Node.js', 'satisfied'], ['react', 'missing'],
  ]);
});

test('требования целевой версии сверяются с Node.js и установленными peer-зависимостями', () => {
  const installed = { react: '18.3.1', 'react-dom': '19.1.0', typescript: '5.9.3' };
  const items = checkRequirements({
    engines: { node: '^20.19.0 || >=22.12.0' },
    peerDependencies: {
      react: '^19.0.0',
      'react-dom': '^19.0.0',
      typescript: '>=5',
      vue: '^3.0.0',
      'optional-peer': '^1.0.0',
    },
    peerDependenciesMeta: { 'optional-peer': { optional: true }, typescript: { optional: true } },
  }, '22.11.0', (peer) => installed[peer]);
  assert.deepEqual(items.map(({ name, installedVersion, status }) => [name, installedVersion, status]), [
    ['Node.js', '22.11.0', 'incompatible'],
    ['optional-peer', undefined, 'optional-missing'],
    ['react', '18.3.1', 'incompatible'],
    ['react-dom', '19.1.0', 'satisfied'],
    ['typescript', '5.9.3', 'satisfied'],
    ['vue', undefined, 'missing'],
  ]);
  assert.equal(checkRequirements({ engines: { node: '>=22' } }, '26.0.0', () => undefined)[0].status, 'satisfied');
  assert.deepEqual(checkRequirements({ peerDependencies: { local: 'workspace:*' } }, '22.0.0', () => '1.0.0')
    .map(({ status }) => status), ['unknown-range']);
  assert.deepEqual(checkRequirements({}, '22.0.0', () => undefined), []);
});

test('предварительный выпуск peer-зависимости учитывается только в явном диапазоне', () => {
  const items = checkRequirements({
    peerDependencies: { stable: '^18.0.0', preview: '^18.1.0-rc.1' },
  }, process.versions.node, () => '18.1.0-rc.1');
  assert.deepEqual(items.map(({ name, status }) => [name, status]), [
    ['preview', 'satisfied'],
    ['stable', 'incompatible'],
  ]);
});
