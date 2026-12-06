import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveConfig } from '../dist/core/config.js';
import { frontisVersion } from '../dist/core/package-info.js';
import { createReport } from '../dist/core/report.js';
import { createResult } from '../dist/core/result.js';
import { withCurrentRun, writeResultArtifacts } from '../dist/core/run-artifacts.js';
import { LCOV_DATE_AUDIT } from '../dist/plugins/coverage-contract.js';
import { ESLINT_CHECKED_FILES, ESLINT_PARSE_ERRORS } from '../dist/plugins/eslint-evidence.js';
import { OUTDATED_EVIDENCE_AUDIT } from '../dist/plugins/js-packages-contract.js';
import { generateHtmlReport, writeReportFile } from '../dist/report/index.js';

const outputDir = fileURLToPath(new URL('../.cache/frontis-report-previews/', import.meta.url));
const runAt = '2026-11-25T08:30:00.000Z';
const commit = { hash: 'a1c9f04'.repeat(6).slice(0, 40), date: runAt, message: 'Демонстрационный коммит', author: 'Frontis' };
const mib = 1024 ** 2;
const durations = new Map([
  ['outdated', 3400], ['audit', 1800], ['lint', 960], ['prettier', 850], ['knip', 1100],
  ['coverage', 180], ['tests', 2100], ['node-version', 340], ['build-size', 120],
]);

const audit = (slug, value, extra = {}) => ({ slug, title: slug, value, score: 1, ...extra });
const issueAudit = (slug, issues) => audit(slug, issues.length, {
  score: issues.length === 0 ? 1 : 0,
  details: { issues },
});
const issue = (severity, message, file) => ({
  severity, message, ...(file === undefined ? {} : { source: { file, position: { startLine: 12 } } }),
});

const router = { name: 'demo-router', current: '1.8.0' };
const minorRouterUpdate = { ...router, latest: '1.9.0', level: 'minor', severity: 'info' };
const majorRouterUpdate = { ...router, latest: '2.0.0', level: 'major', severity: 'warning' };
const outdatedIssue = ({ severity, name, level, current, latest }) =>
  issue(severity, `Package \`${name}\` requires a **${level}** update from **${current}** to **${latest}**.`);

function samplePlugins({ planning = false, critical = false, partial = false } = {}) {
  const updates = critical ? [majorRouterUpdate] : planning || partial ? [minorRouterUpdate] : [];
  const outdatedIssues = updates.map(outdatedIssue);
  const auditChecks = partial ? [] : [
    issueAudit('npm-audit-prod', critical
      ? [issue('error', '`demo-parser` dependency has a **high** vulnerability in versions **<2.0.0**. Fix is available.')]
      : []),
    issueAudit('npm-audit-dev', []),
  ];
  const lintIssues = critical || partial
    ? [issue('error', 'Переменная объявлена, но нигде не используется.', 'src/cart.ts')]
    : [];
  const lineCoverage = critical ? 51.2 : planning ? 78.4 : 94.2;
  const buildBytes = critical ? 6 * mib : 3 * mib;
  const plugins = {
    'js-packages': [
      ...auditChecks,
      issueAudit('npm-outdated-prod', outdatedIssues),
      ...(partial ? [] : [issueAudit('npm-outdated-dev', [])]),
      audit(OUTDATED_EVIDENCE_AUDIT, 1, { details: { table: { rows: [
        { group: 'prod', comparable: 12, state: 'verified' },
        { group: 'dev', comparable: 8, state: partial ? 'unconfirmed' : 'verified' },
      ] } } }),
    ],
    eslint: [
      audit(ESLINT_CHECKED_FILES, 48),
      issueAudit('no-unused-vars', lintIssues),
      issueAudit('no-console', critical ? [issue('warning', 'Удалите отладочный вызов console.log.', 'src/api.ts')] : []),
    ],
    'frontis-prettier': [
      audit('checked-files', 52),
      audit('parse-errors', 0),
      issueAudit('unformatted-files', planning ? [issue('warning', 'Файл требует форматирования.', 'src/router.ts')] : []),
    ],
    'frontis-knip': [
      issueAudit('unused-files', critical ? [issue('error', 'Неиспользуемый файл.', 'src/legacy-cart.ts')] : []),
      ...['unused-dependencies', 'unused-exports', 'unused-types', 'other-findings'].map((slug) => audit(slug, 0)),
    ],
    coverage: [
      audit('line-coverage', lineCoverage, { score: lineCoverage / 100 }),
      audit('branch-coverage', lineCoverage - 7),
      audit('function-coverage', lineCoverage + 3),
    ],
    'frontis-tests': [
      audit('passed-tests', critical ? 40 : 42), audit('failed-tests', critical ? 2 : 0),
      audit('skipped-tests', critical ? 1 : 0), audit('failed-suites', 0), audit('test-run-complete', 1),
    ],
    'frontis-node-version': [
      audit('project-version', 1, { displayValue: '24.11.1' }),
      audit('latest-lts', 1, { displayValue: '24.11.1' }),
      audit('version-lag', 0),
    ],
    'frontis-build-size': [
      audit('size-bytes', buildBytes, { details: { table: { rows: [
        { file: 'assets/app.js', bytes: buildBytes * 0.75 },
        { file: 'assets/vendor.js', bytes: buildBytes * 0.25 },
      ] } } }),
      audit('file-count', 2),
      audit('limit-bytes', 5 * mib),
    ],
  };
  return Object.entries(plugins).map(([slug, audits]) => ({ slug, title: slug, icon: 'file', date: runAt, duration: 100, audits }));
}

function sampleImportMap(update) {
  const packages = [];
  if (update !== undefined) {
    const { name, current, latest } = update;
    packages.push({ name, current, latest, imports: [{ file: 'src/router.ts', line: 4, specifier: name }] });
  }
  return { status: 'ok', packages, scannedFiles: update === undefined ? 0 : 48 };
}

function largeSample() {
  const numbered = (count, entry) => Array.from({ length: count }, (_, index) => entry(index + 1));
  const issuesInFiles = (count, severity, message, dir, extension = 'ts') =>
    numbered(count, (number) => issue(severity, message, `${dir}/checkout-and-delivery-settings-${number}.${extension}`));
  const updateLevels = [majorRouterUpdate, minorRouterUpdate, { latest: '1.8.1', level: 'patch', severity: 'info' }];
  const updates = numbered(240, (number) => {
    const { latest, level, severity } = updateLevels[(number - 1) % updateLevels.length];
    return { name: `@demo-shop/checkout-integration-package-${number}`, current: router.current, latest, level, severity };
  });
  const outdatedIssues = updates.map(outdatedIssue);
  const vulnerabilityLevels = [
    ['critical', 'error', 2], ['high', 'error', 2], ['moderate', 'warning', 4], ['low', 'info', 160], ['info', 'info', 80],
  ];
  const vulnerabilities = vulnerabilityLevels.flatMap(([level, severity, count]) =>
    numbered(count, (number) => issue(severity,
      `\`@demo-shop/${level}-dependency-${number}\` dependency has a **${level}** vulnerability in versions **<2.0.0**. Fix is available.`,
    )),
  );
  const rules = [
    ['no-undef', 'Используется необъявленное имя.'],
    ['no-unused-vars', 'Объявление нигде не используется.'],
    ['no-unreachable', 'Инструкция недостижима.'],
    ['no-constant-condition', 'Условие всегда даёт один результат.'],
    ['eqeqeq', 'Используйте строгое сравнение.'],
    ['no-console', 'Удалите отладочный вывод.'],
    ['complexity', 'Упростите ветвление в функции.'],
    ['max-depth', 'Уменьшите глубину вложенности.'],
    ['no-warning-comments', 'Обработайте задачу из комментария.'],
    ['prefer-const', 'Переменная не переназначается, используйте const.'],
  ].map(([rule, message], index) => ({
    rule, issues: issuesInFiles(index < 5 ? 1 : 40, index < 5 ? 'error' : 'warning', message, `src/checks/${rule}`),
  }));
  const buildFiles = numbered(320, (number) => ({
    file: `assets/chunks/checkout-and-delivery-settings-${number}.js`,
    bytes: 900_000 - number * 2600,
  }));
  const auditsByPlugin = {
    'js-packages': [
      issueAudit('npm-outdated-prod', outdatedIssues.slice(0, 180)),
      issueAudit('npm-outdated-dev', outdatedIssues.slice(180)),
      issueAudit('npm-audit-prod', vulnerabilities.slice(0, 120)),
      issueAudit('npm-audit-dev', vulnerabilities.slice(120)),
      audit(OUTDATED_EVIDENCE_AUDIT, 1, { details: { table: { rows: [
        { group: 'prod', comparable: 320, state: 'verified' },
        { group: 'dev', comparable: 180, state: 'verified' },
      ] } } }),
    ],
    eslint: [
      audit(ESLINT_CHECKED_FILES, 1200, { details: { table: {
        rows: rules.map(({ rule, issues }) => ({ rule, count: issues.length })).sort((a, b) => b.count - a.count),
      } } }),
      audit(ESLINT_PARSE_ERRORS, 0),
      ...rules.map(({ rule, issues }) => issueAudit(rule, issues)),
    ],
    'frontis-prettier': [
      audit('checked-files', 2400),
      issueAudit('parse-errors', issuesInFiles(4, 'error', 'Prettier не смог разобрать файл.', 'src/drafts')),
      issueAudit('unformatted-files', issuesInFiles(280, 'warning', 'Файл требует форматирования.', 'src/store')),
    ],
    'frontis-knip': [
      issueAudit('unused-files', issuesInFiles(64, 'error', 'Неиспользуемый файл.', 'src/legacy')),
      issueAudit('unused-exports', issuesInFiles(72, 'warning', 'Неиспользуемый экспорт.', 'src/components')),
      issueAudit('unused-types', issuesInFiles(48, 'warning', 'Неиспользуемый тип.', 'src/models')),
      audit('unused-dependencies', 20),
      audit('other-findings', 0),
    ],
    coverage: [
      audit('line-coverage', 54.6, { score: 0.546, details: {
        issues: issuesInFiles(160, 'warning', 'В файле есть строки без покрытия.', 'src/checkout'),
      } }),
      audit('branch-coverage', 40.3),
      audit('function-coverage', 61.2),
      audit(LCOV_DATE_AUDIT, 1, { displayValue: runAt }),
    ],
    'frontis-tests': [
      audit('passed-tests', 2860),
      issueAudit('failed-tests', issuesInFiles(180, 'error', 'Ожидаемый статус заказа не совпал с полученным.', 'test/checkout', 'test.ts')),
      issueAudit('failed-suites', issuesInFiles(12, 'error', 'Файл тестов завершился ошибкой при запуске.', 'test/integration', 'test.ts')),
      audit('skipped-tests', 46),
      audit('test-run-complete', 1),
    ],
    'frontis-node-version': [
      audit('project-version', 1, { displayValue: '22.22.0' }),
      audit('latest-lts', 1, { displayValue: '24.11.1' }),
      audit('version-lag', 3),
    ],
    'frontis-build-size': [
      audit('size-bytes', buildFiles.reduce((total, { bytes }) => total + bytes, 0), {
        score: 0, details: { table: { rows: buildFiles.slice(0, 24) } },
      }),
      audit('file-count', buildFiles.length),
      audit('limit-bytes', 5 * mib),
    ],
  };
  return {
    file: join('Large data', '07 - Large data.html'),
    title: 'Большой объём данных',
    artifacts: true,
    plugins: samplePlugins().map((plugin) => ({ ...plugin, audits: auditsByPlugin[plugin.slug] })),
    importMap: {
      status: 'ok', scannedFiles: 1200,
      packages: updates.filter(({ level }) => level === 'major').slice(0, 20).map(({ name, current, latest }) => ({
        name, current, latest,
        imports: numbered(120, (number) => ({
          file: `src/features/checkout-and-delivery/pages/customer-order-${number}.tsx`,
          line: number + 2, specifier: `${name}/client`,
        })),
      })),
    },
  };
}

const auditUnavailable = {
  plugin: 'audit', code: 'registry-unavailable', reason: 'Реестр npm не предоставил данные об уязвимостях.',
  action: 'Проверьте подключение к реестру и поддержку npm audit.', logFile: 'logs/audit.log',
};
const timeouts = [
  ['outdated', 'npm outdated'], ['lint', 'ESLint'], ['prettier', 'Prettier'], ['knip', 'Knip'],
  ['coverage', 'LCOV'], ['node-version', 'Node.js'], ['build-size', 'Размер сборки'],
].map(([plugin, tool]) => ({
  plugin, code: 'timeout', reason: `Проверка «${tool}» не завершилась за отведённое время.`,
  action: 'Проверьте журнал и повторите запуск.', logFile: `logs/${plugin}.log`,
}));

const previews = [
  { file: '01 - Healthy.html', title: 'Все проверки пройдены', plugins: samplePlugins(), importMap: sampleImportMap() },
  {
    file: '02 - Plan.html', title: 'Плановые работы',
    plugins: samplePlugins({ planning: true }), importMap: sampleImportMap(minorRouterUpdate),
  },
  {
    file: '03 - Fix.html', title: 'Срочные исправления',
    plugins: samplePlugins({ critical: true }), importMap: sampleImportMap(majorRouterUpdate),
  },
  {
    file: '04 - Mixed.html', title: 'Смешанные статусы',
    plugins: samplePlugins({ partial: true }).filter(({ slug }) => slug !== 'frontis-prettier'),
    modules: { prettier: { enabled: false } }, noData: [auditUnavailable], importMap: sampleImportMap(minorRouterUpdate),
  },
  {
    file: '05 - Insufficient.html', title: 'Недостаточно данных для оценки',
    plugins: samplePlugins().filter(({ slug }) => ['eslint', 'coverage', 'frontis-tests'].includes(slug)),
    noData: [auditUnavailable],
    importMap: {
      status: 'no-data', code: 'outdated-unavailable', reason: 'Нет данных об отстающих зависимостях.',
      action: 'Проверьте результат npm outdated и повторите запуск.',
    },
  },
  { file: '06 - Diagnostic.html', title: 'Диагностика полного отказа', noData: [auditUnavailable, ...timeouts] },
  largeSample(),
];

for (const { file, title, plugins, modules, noData = [], importMap, artifacts = false } of previews) {
  const target = join(outputDir, file);
  const project = { name: `Демо shop-web · ${title}`, version: '4.12.0', branch: 'main' };
  const options = { project, runAt, durationMs: 12_400, noData };
  if (plugins !== undefined) {
    const report = createReport({ plugins, commit, runAt, durationMs: options.durationMs });
    assert.equal(report?.plugins.length, plugins.length, `Невалидные аудиты в ${file}`);
    const config = resolveConfig({ modules });
    options.result = createResult(report, { ...config, toolVersion: frontisVersion(), project, noData, importMap });
    options.durations = new Map(durations);
    for (const { plugin } of noData) {
      options.durations.delete(plugin);
    }
    if (artifacts) {
      const directory = dirname(target);
      await withCurrentRun(directory, () => writeResultArtifacts(directory, report, options.result));
    }
  }
  console.log(await writeReportFile(generateHtmlReport(options), target));
}
