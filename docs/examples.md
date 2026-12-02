# Примеры

Оба примера выполняются в отдельных пустых папках. Опубликованная версия `0.0.3` этих возможностей не содержит, поэтому сначала соберите архив командой `npm run pack:release` в репозитории Frontis. В командах ниже замените `путь к frontis-0.0.3.tgz` на путь к нему.

## Обновление зависимости

Проект на TypeScript использует `@tanstack/react-query` 4.36.1 и React 17.0.2. Перед переходом на `@tanstack/react-query` 5.90.2 нужно узнать, придётся ли менять код и подойдёт ли установленный React.

### Подготовка

Создайте `package.json`:

```json
{ "name": "upgrade-example", "private": true, "type": "module" }
```

Установите зависимости:

```sh
npm install --save-exact @tanstack/react-query@4.36.1 react@17.0.2 react-dom@17.0.2
npm install -D --save-exact typescript@5.9.3 @types/react@17.0.83
npm install -D "путь к frontis-0.0.3.tgz"
```

Создайте `tsconfig.json`:

```json
{
  "compilerOptions": {
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "target": "ES2022",
    "jsx": "react-jsx",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true
  },
  "include": ["src"]
}
```

Создайте `src/app.tsx`:

```tsx
import {
  Hydrate,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';

const client = new QueryClient();

export function App({ state }: { state: unknown }) {
  return (
    <QueryClientProvider client={client}>
      <Hydrate state={state}>Каталог</Hydrate>
    </QueryClientProvider>
  );
}
```

Создайте `dist/index.js`. Он заменяет сборку, чтобы обычный аудит дал пригодный результат:

```js
export {};
```

Создайте `frontis.config.mjs`. Для примера включена только проверка размера сборки, анализ обновления от этого не зависит:

```js
import { defineConfig, MODULE_NAMES } from 'frontis';

export default defineConfig({
  modules: Object.fromEntries(MODULE_NAMES.map((name) => [name, { enabled: name === 'build-size' }])),
});
```

### Проверка

```sh
npx frontis run --upgrade "@tanstack/react-query@5.90.2"
```

Откройте `.frontis/report.html`. В разделе «Влияние обновления зависимости» два независимых ответа.

**Нужны ли правки кода.** Проверено импортов: 3, исчез один экспорт:

| Исчезнувший экспорт | Импорт из | Файл и строка |
| --- | --- | --- |
| `Hydrate` | `@tanstack/react-query` | `src/app.tsx:2` |

**Подходит ли окружение.** Несовместимых требований: 1.

| Требование | Нужно | Установлено | Состояние |
| --- | --- | --- | --- |
| `react` | `^18 \|\| ^19` | `17.0.2` | Несовместимо |

Те же данные лежат в `upgradeImpact.findings` и `upgradeImpact.requirements` файла `.frontis/result.json`. [Формат результатов](result-format.md#оценка)

Эти ответы не зависят друг от друга. Обновление React исправит окружение, но не импорт. Замена импорта не сделает React 17 совместимым.

### Что сделать с результатом

1. Обновите React до подходящей версии и повторите проверку:

   ```sh
   npm install --save-exact react@18.3.1 react-dom@18.3.1
   npm install -D --save-exact @types/react@18.3.31
   npx frontis run --upgrade "@tanstack/react-query@5.90.2"
   ```

   Для `react` отчёт покажет «Подходит», а `Hydrate` останется в списке: правка кода всё ещё нужна.

2. Найдите замену исчезнувшего экспорта в руководстве по миграции пакета. Для `Hydrate` это `HydrationBoundary`. [Миграция на TanStack Query 5](https://tanstack.com/query/v5/docs/framework/react/guides/migrating-to-v5)

3. Установите целевую версию и запустите проверку типов:

   ```sh
   npm install --save-exact @tanstack/react-query@5.90.2
   npx tsc
   ```

   Компилятор сообщит об ошибке в `src/app.tsx` на строке 2. Замените `Hydrate` на `HydrationBoundary` в импорте и в разметке, затем повторите `npx tsc`.

   Теперь компилятор сообщит, что тип `unknown` не подходит для `state`. Frontis этого не показал, потому что сигнатуры не сравнивает. Добавьте `type DehydratedState` в импорт, замените тип `unknown` на `DehydratedState` и снова запустите `npx tsc`. Ошибок больше нет.

4. Запустите тесты и приложение. Frontis сверяет только наличие именованных экспортов. Изменения сигнатур и поведения, импорты через `import *`, `require` и из файлов JavaScript он не оценивает. Число таких пропущенных импортов в файлах TypeScript показано рядом с числом проверенных.

Пустой список исчезнувших экспортов и строка «Несовместимых требований нет» не заменяют чтение списка изменений и тесты. При статусе «Нет данных» отчёт называет причину, например недоступный реестр.

## Ожидаемая область ESLint

В проекте две папки с кодом, но `src/checkout` исключена в настройках ESLint. ESLint завершается без ошибок, хотя часть кода не проверена.

### Подготовка

Создайте `package.json`:

```json
{ "name": "lint-example", "private": true, "type": "module" }
```

Установите зависимости:

```sh
npm install -D --save-exact eslint@9.39.5
npm install -D "путь к frontis-0.0.3.tgz"
```

Создайте `src/price.js`:

```js
export const price = (value) => `${value} ₽`;
```

Создайте `src/checkout/total.js`:

```js
export const total = (items, discount) => items.length;
```

Создайте `eslint.config.js`:

```js
export default [
  { ignores: ['src/checkout/**'] },
  { files: ['src/**/*.js'], rules: { 'no-unused-vars': 'error' } },
];
```

Создайте `frontis.config.mjs`. Для примера включён только ESLint, а `expectedFiles` перечисляет файлы, которые он должен проверить:

```js
import { defineConfig, MODULE_NAMES } from 'frontis';

export default defineConfig({
  modules: {
    ...Object.fromEntries(MODULE_NAMES.map((name) => [name, { enabled: false }])),
    lint: { expectedFiles: 'src/**/*.js' },
  },
});
```

### Проверка

```sh
npx frontis run
```

В `.frontis/report.html` найдите блок «Ожидаемая область ESLint»:

| Ожидаемых файлов | Проверено ESLint | Пропущено |
| --- | --- | --- |
| 2 | 1 | 1 |

Под числами раскройте список пропущенных файлов. В нём `src/checkout/total.js`, то есть ESLint пропустил всю папку `src/checkout`. Ошибок ESLint в отчёте нет: единственный файл с нарушением не проверялся.

### Правка и повторная проверка

Удалите из `eslint.config.js` строку с `ignores` и повторите `npx frontis run`:

| Ожидаемых файлов | Проверено ESLint | Пропущено |
| --- | --- | --- |
| 2 | 2 | 0 |

Папка теперь проверяется, и отчёт показывает ошибку `no-unused-vars` в `src/checkout/total.js`.

Если файлы исключены намеренно, например это сгенерированный код, сузьте `expectedFiles`, а настройки ESLint оставьте прежними. [Как Frontis считает область](code-quality.md#ожидаемая-область-проверки)
