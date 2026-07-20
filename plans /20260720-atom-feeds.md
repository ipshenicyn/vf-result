# ТЗ: поддержка Atom-фидов

**Дата:** 2026-07-20
**Статус:** реализовано
**Затрагивает:** `src/lib/rss.ts`, `src/lib/feeds.ts`, `public/`, тесты, конфиг vitest

## 1. Контекст и проблема

Парсер в `src/lib/rss.ts` понимает только RSS 2.0 (`<item>`). Atom-фиды
(`<feed><entry>`, namespace `http://www.w3.org/2005/Atom`) парсятся как пустой
список: `querySelectorAll("item")` не находит ничего, ошибок нет, источник
молча выпадает из ленты.

Цель: Atom-источники загружаются и рендерятся наравне с RSS, без изменения
типа `FeedItem` и UI.

## 2. Изменения в `src/lib/rss.ts`

### 2.1. Диспатч по формату

`fetchFeed` после `DOMParser.parseFromString(text, "text/xml")` определяет
формат по корневому элементу:

- `doc.documentElement.localName === "feed"` → `parseAtom(doc, source)`
- иначе (в т.ч. `"rss"`) → `parseRss(doc, source)` — текущее поведение
  по умолчанию, чтобы ничего не сломать.

Использовать `localName` (не `tagName`): у Atom корень может быть с префиксом.

### 2.2. `parseRss(doc: Document, source: FeedSource): FeedItem[]`

Текущий маппинг `<item>` → `FeedItem` выносится из `fetchFeed` без изменений
логики.

### 2.3. `parseAtom(doc: Document, source: FeedSource): FeedItem[]`

Итерация: `doc.getElementsByTagName("entry")` — НЕ `querySelectorAll`.
В XML-документе с default namespace CSS-селекторы по имени тега ненадёжны;
`getElementsByTagName` матчит независимо от namespace (паттерн уже используется
для `content:encoded` в parseRss).

Маппинг полей entry → `FeedItem`:

| Поле `FeedItem` | Источник в Atom | Правила |
|---|---|---|
| `link` | `<link>` | Брать атрибут `href` (не textContent!). Из всех `<link>` выбрать с `rel="alternate"`; если такого нет — первый `<link>` без `rel` или вообще первый. Fallback: `""` |
| `id` | `<id>` | textContent; fallback — значение `link` |
| `title` | `<title>` | textContent; fallback `"(no title)"` — как в RSS-ветке |
| `content` | `<content>`, иначе `<summary>` | textContent обоих; выбрать первый непустой; fallback `""` |
| `publishedAt` | `<published>`, иначе `<updated>` | ISO 8601 → `Date.parse(...) \|\| 0` — как в RSS-ветке |
| `sourceId` | `source.id` | |
| `sourceTitle` | `source.title` | |

Внутри entry дочерние элементы искать через `entry.getElementsByTagName(...)`,
брать `[0]` (для `link` — фильтровать список по `rel`, см. выше).

### 2.4. Известные упрощения (зафиксировать комментарием в коде)

- `<content type="xhtml">` содержит вложенный XHTML `<div>`; `textContent`
  теряет разметку. Первая итерация: берём `textContent`. Сериализация
  XHTML — вне скоупа.
- Относительные `href` (с `xml:base`) не резолвим.
- RDF/RSS 1.0 — вне скоупа, поведение как сейчас (пусто).

## 3. Фикстура: `public/mock-atom.xml`

Валидный Atom-фид, 3–5 entries, по аналогии с `mock-feed.xml`. Должен покрыть:

- entry с `<content type="html">` и entry только с `<summary>`;
- entry с несколькими `<link>` (`rel="self"` + `rel="alternate"`) — проверка
  выбора alternate;
- `<published>` у одних, только `<updated>` у других;
- даты разные, чтобы сортировка в ленте была видна глазами.

## 4. Источник в `src/lib/feeds.ts`

Источник `/vibe-feed/mock-feed-atom.xml` уже добавлен, тестовый для проверки.

## 5. Тесты: `src/lib/rss.test.ts`

### 5.1. Окружение (блокер)

Vitest сейчас без DOM-окружения (vite.config.ts не содержит секции `test`,
тесты идут в node) — `DOMParser` недоступен. Нужно:

- `npm i -D happy-dom` (легче jsdom, соответствует конвенции
  dependency-light);
- окружение включить только для DOM-тестов докблоком в начале
  `rss.test.ts`:

  ```ts
  // @vitest-environment happy-dom
  ```

  Глобальный конфиг не трогать — остальные тесты остаются в node.

### 5.2. Тестируемость

Экспортировать `parseRss` и `parseAtom` (или один `parseDocument(text,
source)`), чтобы тестировать на строках без fetch.

### 5.3. Кейсы

Atom:
1. Базовый entry (title, link alternate, id, content, published) → корректный
   `FeedItem`.
2. Нет `<content>`, есть `<summary>` → content = summary.
3. Несколько `<link>` → выбран `rel="alternate"`, взят `href`.
4. Нет `<published>`, есть `<updated>` → publishedAt из updated.
5. Невалидная/отсутствующая дата → `publishedAt === 0`.
6. Пустой `<feed>` без entries → `[]`.
7. Feed с namespace-префиксом (`<a:feed xmlns:a="...">`) → парсится.
8. Пустой `title` - пропускаем материал.

RSS (регрессия):
8. Существующий RSS 2.0 документ → тот же результат, что до рефакторинга.
9. Диспатч: RSS-документ не попадает в parseAtom и наоборот.

## 6. Правки документации

- Шапка `rss.ts`: убрать пункт про «Atom parse as empty», отразить текущие
  ограничения (xhtml-content, RSS 1.0).
- `README.md` и `CLAUDE.md`: строку про «RSS-2.0-only» обновить
  («RSS 2.0 + Atom»).

## 7. Критерии приёмки

- [ ] `npm run build` (tsc + vite) зелёный.
- [ ] `npm test` зелёный, новые тесты из §5.3 присутствуют.
- [ ] `npm run dev`: элементы из `mock-atom.xml` видны в ленте с заголовком,
      текстом и датой, вперемешку с RSS-элементами.
- [ ] Существующие RSS-источники рендерятся как раньше.
- [ ] Битый/недоступный Atom-источник не роняет ленту (лог в консоль —
      поведение `Promise.allSettled` из предыдущей задачи).

## 8. Оценка объёма

- `rss.ts`: ~40–50 строк (рефакторинг + parseAtom).
- `mock-atom.xml`: ~60 строк.
- `rss.test.ts`: ~120–150 строк.
- `feeds.ts`, README, CLAUDE.md: точечные правки.
- Новая dev-зависимость: `happy-dom`.
