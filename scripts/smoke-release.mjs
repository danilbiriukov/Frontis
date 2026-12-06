import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { accessSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const archive = process.argv[2];
const npmCli = process.env.npm_execpath;
assert(archive && npmCli, 'Запустите npm run smoke:release -- <архив>');
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const dependency = { name: 'immer', current: '9.0.21', target: '10.1.1', removed: 'enableES5' };
const project = mkdtempSync(join(tmpdir(), 'frontis-smoke-'));

function npm(args, stdio = 'inherit') {
  return execFileSync(process.execPath, [npmCli, ...args], { cwd: project, encoding: 'utf8', stdio });
}

try {
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'frontis-smoke', private: true }));
  npm(['install', '--no-audit', '--no-fund', '--save-exact', resolve(archive), `${dependency.name}@${dependency.current}`]);
  const bin = process.platform === 'win32' ? 'frontis.cmd' : 'frontis';
  accessSync(join(project, 'node_modules', '.bin', bin));
  const cli = ['exec', '--offline', '--yes=false', '--', 'frontis'];
  const installedVersion = npm([...cli, '--version'], ['ignore', 'pipe', 'inherit']).trim();
  assert.equal(installedVersion, version, 'Версия установленного Frontis');

  writeFileSync(join(project, 'frontis.config.mjs'), `import { defineConfig, MODULE_NAMES } from 'frontis';

export default defineConfig({
  modules: Object.fromEntries(MODULE_NAMES.map((name) => [name, { enabled: name === 'build-size' }])),
});
`);
  const bundle = 'export {};';
  mkdirSync(join(project, 'dist'));
  writeFileSync(join(project, 'dist', 'index.js'), bundle);
  npm([...cli, 'run']);

  const output = join(project, '.frontis');
  const report = JSON.parse(readFileSync(join(output, 'report.json'), 'utf8'));
  const result = JSON.parse(readFileSync(join(output, 'result.json'), 'utf8'));
  const html = readFileSync(join(output, 'report.html'), 'utf8');
  const build = report.plugins.find(({ slug }) => slug === 'frontis-build-size');
  const size = build?.audits.find(({ slug }) => slug === 'size-bytes');
  assert.equal(size?.value, Buffer.byteLength(bundle), 'Размер файла сборки в report.json');
  assert.equal(result.indicators.find(({ id }) => id === 'buildSize')?.status, 'ok', 'Статус сборки в result.json');
  const htmlVersion = html.match(/<strong>Frontis<\/strong><span>Версия ([^\s<]+)/)?.[1];
  assert.equal(htmlVersion, installedVersion, 'Версия Frontis в HTML-отчёте');

  const source = [
    'import {',
    `  produce, ${dependency.removed},`,
    `} from '${dependency.name}';`,
    '',
    `${dependency.removed}();`,
    'export const next = produce({ value: 1 }, (draft) => { draft.value = 2; });',
  ].join('\n');
  mkdirSync(join(project, 'src'));
  writeFileSync(join(project, 'src', 'main.ts'), source);
  const kept = ['package.json', 'package-lock.json', `node_modules/${dependency.name}/package.json`];
  const read = () => kept.map((file) => readFileSync(join(project, file), 'utf8'));
  const before = read();
  assert.equal(JSON.parse(before[2]).version, dependency.current, 'Исходная версия зависимости');
  // --offline передался бы Frontis и запретил загрузку целевой версии.
  npm(['exec', '--yes=false', '--', 'frontis', 'run', '--upgrade', `${dependency.name}@${dependency.target}`]);

  const { upgradeImpact } = JSON.parse(readFileSync(join(output, 'result.json'), 'utf8'));
  assert.equal(upgradeImpact?.status, 'ok', upgradeImpact?.reason ?? 'Анализ обновления в result.json');
  assert.deepEqual(upgradeImpact.target, { name: dependency.name, version: dependency.target });
  assert.equal(upgradeImpact.currentVersion, dependency.current);
  assert.equal(upgradeImpact.checkedImports, 2, 'Число проверенных импортов');
  assert.deepEqual(upgradeImpact.findings, [
    { file: 'src/main.ts', line: 2, specifier: dependency.name, exportedName: dependency.removed },
  ]);
  const upgradeHtml = readFileSync(join(output, 'report.html'), 'utf8');
  assert(upgradeHtml.includes(`<td><code>${dependency.removed}</code></td>`), 'Исчезнувший экспорт в HTML-отчёте');
  assert(upgradeHtml.includes('<td><code>src/main.ts:2</code></td>'), 'Файл и строка в HTML-отчёте');
  assert.deepEqual(read(), before, 'package.json, lock-файл и установленная зависимость не изменились');
} finally {
  rmSync(project, { recursive: true, force: true });
}
