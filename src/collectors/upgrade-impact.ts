import { copyFile, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { parse, satisfies, validRange } from 'semver';
import { ts } from '@ts-morph/bootstrap';
import { npmInProject } from '../plugins/npm-process.js';
import { projectSources } from './import-map.js';

export interface UpgradeTarget {
  name: string;
  version: string;
}

interface ImportSite {
  file: string;
  line: number;
  specifier: string;
  exportedName: string;
}

interface NamedImport extends ImportSite {
  path: string;
  mode: ts.ResolutionMode;
}

export interface UpgradeRequirement {
  kind: 'node' | 'peer';
  name: string;
  range: string;
  installedVersion?: string;
  status: 'satisfied' | 'incompatible' | 'missing' | 'optional-missing' | 'unknown-range';
}

export type UpgradeRequirements =
  | { status: 'ok'; items: UpgradeRequirement[] }
  | { status: 'no-data'; reason: string };

export type UpgradeImpact = { target: UpgradeTarget; currentVersion?: string; requirements?: UpgradeRequirements } & (
  | { status: 'no-data'; reason: string }
  | { status: 'ok'; checkedImports: number; skippedImports: number; findings: ImportSite[] }
);

const TS_SOURCE = /\.(?:[cm]?ts|tsx)$/i;
const DECLARATION = /\.d\.[cm]?ts$/i;
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

export function parseUpgradeTarget(value: string): UpgradeTarget | undefined {
  const separator = value.lastIndexOf('@');
  const name = value.slice(0, separator);
  const version = value.slice(separator + 1);
  const parsed = parse(version);
  if (separator < 1 || !NPM_NAME.test(name) || parsed === null) {
    return;
  }
  const build = parsed.build.length === 0 ? '' : `+${parsed.build.join('.')}`;
  if (version === parsed.version + build) {
    return { name, version };
  }
}

function readManifest(dir: string): Record<string, unknown> {
  const manifest = ts.readConfigFile(join(dir, 'package.json'), ts.sys.readFile);
  return manifest.error === undefined ? manifest.config ?? {} : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function matches(version: string, range: string, includePrerelease = false): UpgradeRequirement['status'] {
  if (validRange(range) === null) {
    return 'unknown-range';
  }
  return satisfies(version, range, { includePrerelease }) ? 'satisfied' : 'incompatible';
}

export function checkRequirements(
  manifest: Record<string, unknown>,
  nodeVersion: string,
  installedVersion: (name: string) => string | undefined,
): UpgradeRequirement[] {
  const items: UpgradeRequirement[] = [];
  const engines = manifest.engines;
  if (isRecord(engines) && typeof engines.node === 'string') {
    const range = engines.node;
    items.push({ kind: 'node', name: 'Node.js', range, installedVersion: nodeVersion, status: matches(nodeVersion, range, true) });
  }
  const peers = isRecord(manifest.peerDependencies) ? manifest.peerDependencies : {};
  const meta = isRecord(manifest.peerDependenciesMeta) ? manifest.peerDependenciesMeta : {};
  for (const [name, range] of Object.entries(peers).sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    if (typeof range !== 'string') {
      continue;
    }
    const version = installedVersion(name);
    const entry = meta[name];
    const optional = isRecord(entry) && entry.optional === true;
    const status = version !== undefined ? matches(version, range) : optional ? 'optional-missing' : 'missing';
    items.push({ kind: 'peer', name, range, ...(version === undefined ? {} : { installedVersion: version }), status });
  }
  return items;
}

function installedPackageVersion(projectDir: string, name: string): string | undefined {
  for (let dir = projectDir; ; dir = dirname(dir)) {
    const manifest = readManifest(join(dir, 'node_modules', name));
    if (manifest.name === name && typeof manifest.version === 'string') {
      return manifest.version;
    }
    if (dirname(dir) === dir) {
      return;
    }
  }
}

async function withNpmSandbox<T>(projectDir: string, task: (dir: string, npm: ReturnType<typeof npmInProject>) => Promise<T>) {
  const temp = await mkdtemp(join(tmpdir(), 'frontis-upgrade-'));
  try {
    await writeFile(join(temp, 'package.json'), '{"private":true}\n');
    await copyFile(join(projectDir, '.npmrc'), join(temp, '.npmrc')).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    });
    return await task(temp, npmInProject(temp, temp, AbortSignal.timeout(60_000)));
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function collectRequirements(projectDir: string, target: UpgradeTarget): Promise<UpgradeRequirements> {
  const unavailable: UpgradeRequirements = {
    status: 'no-data',
    reason: 'Не удалось получить метаданные целевой версии из npm-реестра. Проверьте версию, доступ к реестру и настройки npm.',
  };
  const view = await withNpmSandbox(projectDir, (_, npm) => npm(['view', `${target.name}@${target.version}`, '--json']))
    .catch(() => undefined);
  if (view?.code !== 0) {
    return unavailable;
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(view.stdout);
  } catch {
    return unavailable;
  }
  if (!isRecord(manifest) || manifest.name !== target.name || manifest.version !== target.version) {
    return unavailable;
  }
  const items = checkRequirements(manifest, process.versions.node, (name) => installedPackageVersion(projectDir, name));
  return { status: 'ok', items };
}

function isDirectDependency(manifest: Record<string, unknown>, name: string): boolean {
  return DEPENDENCY_FIELDS.some((field) => {
    const deps = manifest[field];
    return deps !== null && typeof deps === 'object' && Object.hasOwn(deps, name);
  });
}

function projectCompilerOptions(projectDir: string): ts.CompilerOptions | undefined {
  const defaults: ts.CompilerOptions = { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
  const configPath = join(projectDir, 'tsconfig.json');
  if (!ts.sys.fileExists(configPath)) {
    return defaults;
  }
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error !== undefined) {
    return;
  }
  const { options, errors } = ts.parseJsonConfigFileContent(config.config, ts.sys, projectDir, undefined, configPath);
  if (errors.some(({ code }) => code !== 18002 && code !== 18003)) {
    return;
  }
  const { module, moduleResolution } = options;
  return module === undefined && moduleResolution === undefined ? { ...defaults, ...options } : options;
}

function otherSpecifier(node: ts.Node): ts.Expression | undefined {
  if (ts.isExportDeclaration(node)) {
    return node.moduleSpecifier;
  }
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return node.moduleReference.expression;
  }
  if (ts.isCallExpression(node)) {
    const { expression } = node;
    if (expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(expression) && expression.text === 'require')) {
      return node.arguments[0];
    }
  }
}

async function scanImports(projectDir: string, name: string, options: ts.CompilerOptions) {
  const imports: NamedImport[] = [];
  let scannedFiles = 0;
  let skippedImports = 0;
  const isPackage = (specifier: string) => specifier === name || specifier.startsWith(`${name}/`);
  for await (const { file, path, source } of projectSources({ projectDir }, TS_SOURCE)) {
    scannedFiles += 1;
    const ast = ts.createSourceFile(path, source, {
      languageVersion: ts.ScriptTarget.Latest,
      impliedNodeFormat: ts.getImpliedNodeFormatForFile(path, undefined, ts.sys, options),
    }, true);
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && isPackage(node.moduleSpecifier.text)) {
        const { importClause, moduleSpecifier } = node;
        const bindings = importClause?.namedBindings;
        if (importClause?.name || bindings === undefined || !ts.isNamedImports(bindings)) {
          skippedImports += 1;
        }
        if (bindings !== undefined && ts.isNamedImports(bindings)) {
          for (const element of bindings.elements) {
            const exportedName = (element.propertyName ?? element.name).text;
            if (exportedName === 'default') {
              skippedImports += 1;
              continue;
            }
            imports.push({
              file,
              path,
              line: ast.getLineAndCharacterOfPosition(element.getStart(ast)).line + 1,
              specifier: moduleSpecifier.text,
              exportedName,
              mode: ts.getModeForUsageLocation(ast, moduleSpecifier, options),
            });
          }
        }
      } else {
        const specifier = otherSpecifier(node);
        if (specifier !== undefined && ts.isStringLiteralLike(specifier) && isPackage(specifier.text)) {
          skippedImports += 1;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
  return { imports, scannedFiles, skippedImports };
}

function declarationExports(file: string, options: ts.CompilerOptions): ReadonlySet<string> | undefined {
  const program = ts.createProgram([file], { ...options, types: [], noLib: true, noEmit: true, skipLibCheck: true });
  const checker = program.getTypeChecker();
  const seen = new Set<ts.SourceFile>();
  const readable = (source: ts.SourceFile): boolean => {
    if (seen.has(source)) {
      return true;
    }
    seen.add(source);
    return source.isDeclarationFile && program.getSyntacticDiagnostics(source).length === 0 &&
      source.statements.every((node) => {
        if (ts.isExportAssignment(node)) {
          return !node.isExportEquals;
        }
        if (!ts.isExportDeclaration(node) || node.moduleSpecifier === undefined) {
          return true;
        }
        const declarations = checker.getSymbolAtLocation(node.moduleSpecifier)?.declarations;
        return declarations?.some((entry) => ts.isSourceFile(entry) && readable(entry)) ?? false;
      });
  };
  const source = program.getSourceFile(file);
  if (source === undefined || !readable(source)) {
    return;
  }
  const symbol = checker.getSymbolAtLocation(source);
  if (symbol !== undefined) {
    return new Set(checker.getExportsOfModule(symbol).map((entry) => entry.getName()));
  }
}

function packageExports(root: string, projectDir: string, options: ts.CompilerOptions) {
  const resolutionCache = ts.createModuleResolutionCache(
    projectDir, ts.sys.useCaseSensitiveFileNames ? (path) => path : (path) => path.toLowerCase(), options,
  );
  const exportsByFile = new Map<string, ReadonlySet<string> | undefined>();
  return ({ path, specifier, mode }: NamedImport) => {
    const file = ts.resolveModuleName(specifier, path, options, ts.sys, resolutionCache, undefined, mode)
      .resolvedModule?.resolvedFileName;
    if (file === undefined || !DECLARATION.test(file)) {
      return;
    }
    const packagePath = relative(root, ts.sys.realpath?.(file) ?? file);
    if (isAbsolute(packagePath) || packagePath === '..' || packagePath.startsWith(`..${sep}`)) {
      return;
    }
    if (!exportsByFile.has(file)) {
      exportsByFile.set(file, declarationExports(file, options));
    }
    return exportsByFile.get(file);
  };
}

export async function collectUpgradeImpact(projectDir: string, target: UpgradeTarget): Promise<UpgradeImpact> {
  const noData = (reason: string, currentVersion?: string): UpgradeImpact => ({ target, currentVersion, status: 'no-data', reason });
  const packageSpec = `${target.name}@${target.version}`;
  const parsedTarget = parseUpgradeTarget(packageSpec);
  if (parsedTarget?.name !== target.name || parsedTarget.version !== target.version) {
    return noData('Для анализа укажите имя пакета и точную версию.');
  }
  if (!isDirectDependency(readManifest(projectDir), target.name)) {
    return noData('Пакет не указан среди прямых зависимостей в package.json.');
  }
  const installed = join(projectDir, 'node_modules', target.name);
  const current = readManifest(installed);
  const currentVersion = current.version;
  if (typeof currentVersion !== 'string') {
    return noData('Установленная версия пакета не найдена. Установите зависимости проекта.');
  }
  if (current.name !== target.name) {
    return noData('Установленный пакет имеет другое имя. npm-псевдонимы не поддерживаются.', currentVersion);
  }
  const requirements = await collectRequirements(projectDir, target);
  return { ...await collectImportImpact(projectDir, target, currentVersion), requirements };
}

async function collectImportImpact(projectDir: string, target: UpgradeTarget, currentVersion: string): Promise<UpgradeImpact> {
  const noData = (reason: string): UpgradeImpact => ({ target, currentVersion, status: 'no-data', reason });
  const packageSpec = `${target.name}@${target.version}`;
  const installed = join(projectDir, 'node_modules', target.name);
  const options = projectCompilerOptions(projectDir);
  if (options === undefined) {
    return noData('Не удалось прочитать настройки TypeScript из tsconfig.json.');
  }
  const scan = await scanImports(projectDir, target.name, options);
  if (scan.scannedFiles === 0) {
    return noData('В проекте нет доступных исходных файлов TypeScript.');
  }
  let { skippedImports } = scan;
  if (scan.imports.length === 0) {
    return { target, currentVersion, status: 'ok', checkedImports: 0, skippedImports, findings: [] };
  }

  return withNpmSandbox(projectDir, async (temp, npm) => {
    const installation = await npm([
      'install', '--ignore-scripts', '--no-bin-links', '--no-package-lock', '--no-audit', '--no-fund',
      '--no-global', '--no-workspaces', '--legacy-peer-deps', '--fetch-retries=0', '--fetch-timeout=15000',
      '--save-exact', packageSpec,
    ]).catch(() => undefined);
    const candidate = join(temp, 'node_modules', target.name);
    if (installation?.code !== 0 || readManifest(candidate).version !== target.version) {
      return noData('Не удалось получить целевую версию пакета. Проверьте версию, доступ к реестру и настройки npm.');
    }
    const currentExports = packageExports(await realpath(installed), projectDir, options);
    const targetExports = packageExports(await realpath(candidate), temp, { ...options, paths: undefined, baseUrl: undefined });
    const findings: ImportSite[] = [];
    let checkedImports = 0;
    for (const site of scan.imports) {
      const before = currentExports(site);
      const after = targetExports({ ...site, path: join(temp, 'probe.ts') });
      if (!before?.has(site.exportedName) || after === undefined) {
        skippedImports += 1;
        continue;
      }
      checkedImports += 1;
      if (!after.has(site.exportedName)) {
        const { file, line, specifier, exportedName } = site;
        findings.push({ file, line, specifier, exportedName });
      }
    }
    if (checkedImports === 0) {
      return noData('Не удалось подтвердить именованные импорты по декларациям типов обеих версий.');
    }
    return { target, currentVersion, status: 'ok', checkedImports, skippedImports, findings };
  });
}
