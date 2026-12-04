# 🍺 МастерВарка (MasterVarka) — Цифровая Лаборатория, Калькулятор и Пульт Пивовара

> **МастерВарка (MasterVarka)** — кроссплатформенная (Web / PWA + Android APK на Capacitor 8 и Kotlin) офлайн-экосистема для домашних и крафтовых пивоваров.
> Объединяет калькулятор варки с проверкой стилей **BJCP 2021**, встроенную базу **210 эталонных рецептов**, каталог Курского солода с матрицей импортозамещения, складской учет с расчетом себестоимости и свежести хмеля, список покупок, журнал варок с PDF-отчетами, календарь ферментации с нативными будильниками Android, BLE-сканер ареометров **Tilt / iSpindel**, ИИ-конструктор этикеток, E2E-синхронизацию и модуль управления Wi-Fi автоматикой пивоварен (**Uniholic 3.x** и аналоги).

[![Version](https://img.shields.io/badge/Version-1.0.34-amber.svg)](package.json)
[![License: Proprietary](https://img.shields.io/badge/License-Proprietary%20Closed--Source-red.svg)](LICENSE)
[![Tests: Vitest](https://img.shields.io/badge/Tests-22%20files%20%7C%20167%20passed-emerald.svg)](tests/)
[![Recipes: 210 BJCP](https://img.shields.io/badge/Recipes-210%20Loaded-purple.svg)](src/data/recipes/)
[![Android: Capacitor 8 + Kotlin](https://img.shields.io/badge/Android-Capacitor%208%20%2B%20Kotlin-green.svg)](android/)
[![TypeScript: Strict](https://img.shields.io/badge/TypeScript-Strict-blue.svg)](tsconfig.json)
[![Telegram: @mastervarka](https://img.shields.io/badge/Telegram-@mastervarka-0088cc.svg)](https://t.me/mastervarka)

---

## 🧭 Бриф для продолжения проекта в новом чате (AI / Dev Handoff)

> Этот раздел специально подготовлен так, чтобы любой разработчик или ИИ-ассистент в новом чате за 2 минуты восстановил всю суть проекта, архитектурные ограничения, последние изменения и ближайшие задачи без потери контекста.

### 1. Суть и философия продукта
* **Целевая аудитория:** российские домашние и крафтовые пивовары (приоритет — доступное сырье РФ, в т.ч. **Курский солод**, автоматика **Uniholic / HBPro / BrewManiacEx**, работа на смартфонах Android в гараже/пивоварне без интернета).
* **Принцип честности технологии:**
  * Никаких фиктивных подмен в расчетах (спецсолода/жженые солода нельзя заменять базовыми, лагерные дрожжи нельзя заменять элевыми).
  * Никакой фиктивной телеметрии в режиме реальной автоматики (если датчик автоматики не читается — честно показывать `—.—°C` и статус API, а не выдуманные `21.4°C`).
  * 100% работоспособность офлайн: вся база данных, рецепты, расчеты и PDF-отчеты работают локально в IndexedDB (`Dexie.js`).

### 2. Неприкосновенные архитектурные правила (Инварианты)
1. **НЕ менять `server.androidScheme: "https"` в `capacitor.config.json`!**
   * Пользователи уже хранят свои рецепты, журнал и склад в IndexedDB по origin `https://localhost`. Смена схемы на `http` мгновенно скроет/потеряет все сохраненные пользовательские данные после обновления APK.
   * Для доступа к локальным `http://192.168.x.x` контроллерам используется нативный Kotlin-метод `localHttpRequest` в `MasterVarkaNativePlugin.kt` + `cleartext: true` + `network_security_config.xml` + `MIXED_CONTENT_ALWAYS_ALLOW`.
2. **Строгий TypeScript (`"strict": true`):** никаких `any` в новом коде, проверка `npm run lint` (`tsc --noEmit`) и `npm test` (`vitest run`) обязательны перед завершением изменений.
3. **Секреты только на сервере / в CI Secrets:** `GEMINI_API_KEY`, `TELEGRAM_BOT_TOKEN`, пароли keystore (`KEYSTORE_PASSWORD`, `KEY_PASSWORD`) никогда не хардкодятся в клиентском коде или `build.gradle`.
4. **Защита данных в IndexedDB:** все рецепты и складские позиции валидируются через Zod (`src/schemas/beerXmlSchema.ts`), при старте вызывается `navigator.storage.persist()`.
5. **Производительность мобильного WebView:** все тяжелые вкладки в `src/App.tsx` загружаются через `React.lazy` + `Suspense` + `TabKeepAlive`, переключение через `React.startTransition`, запись в Dexie.js идет с дебаунсом, без бесконечных анимаций `MarqueeText` внутри списков карточек.
6. **Порт и запуск:** dev-сервер запускается через `npm run dev` (`tsx server.ts` на порту `3000`, Express + `vite.middlewares`). Никаких `window.alert` / `window.open` в UI.

### 3. Что было сделано в последних сессиях (актуальный статус на v1.0.34)
1. **Счетчик рецептов:** исправлено захардкоженное «34» в `Navbar.tsx` (теперь динамический `recipesCount={recipes.length}`, фактически **210** рецептов) и обновлен текст в `InstallAppTab.tsx` («200+ рецептами BJCP»).
2. **Аудит-улучшения (Quick Wins & Deep Signals):**
   * **Экономика партии (`src/utils/costCalculator.ts`):** расчет себестоимости варки и цены за 0.5 л с учетом цен склада и дефолтных ориентиров.
   * **Трекер свежести хмеля (`src/utils/freshnessTracker.ts`):** учет потери альфа-кислот (модель HSI/хранения) по дате урожая/условиям хранения.
   * **Список покупок (`src/utils/shoppingList.ts`):** расчет недостающего сырья под выбранный рецепт с учетом текущих остатков на складе и экспортом списка.
   * **Интерактивный онбординг (`src/components/OnboardingTour.tsx`):** 4-шаговый тур знакомства с разделами при первом запуске.
   * **Схема валидации склада:** добавлена `InventoryItemSchema` в `src/schemas/beerXmlSchema.ts`, iOS-безопасный fallback в `src/services/nativeBridge.ts`.
3. **Нативный Android Wi-Fi HTTP-мост для локальной автоматики:**
   * Создан `android/app/src/main/res/xml/network_security_config.xml` (`cleartextTrafficPermitted="true"`).
   * Обновлены `android/app/src/main/AndroidManifest.xml` (`usesCleartextTraffic="true"`, `networkSecurityConfig`, `ACCESS_WIFI_STATE`), `MainActivity.java` (`MIXED_CONTENT_ALWAYS_ALLOW`), `capacitor.config.json` и `android/app/src/main/assets/capacitor.config.json` (`cleartext: true`).
   * В `android/app/src/main/java/com/mastervarka/app/plugins/MasterVarkaNativePlugin.kt` добавлен нативный `@PluginMethod fun localHttpRequest(call: PluginCall)`:
     * Принудительно привязывает сокет к `Network` с `TRANSPORT_WIFI` через `ConnectivityManager` (решает главную проблему Android — когда телефон подключен к точке доступа ESP `Uniholic` без интернета, а мобильная сеть 4G включена, обычный WebView/fetch уходит в мобильный интернет и не видит `192.168.4.1`).
     * Имеет строгий allowlist только для приватных/локальных IP (`192.168.x.x`, `10.x.x.x`, `172.16–31.x.x`, `169.254.x.x`, `.local`).
   * В `src/services/nativeBridge.ts` добавлена обертка `nativeLocalHttpRequest()`, подключенная в `breweryModels.ts`, `uniholicService.ts` и `breweryLiveClient.ts`.
4. **Реальная телеметрия, честные команды и диагностика автоматики Uniholic (`192.168.4.1`):**
   * Создан `src/services/breweryLiveClient.ts` + тесты `tests/breweryLiveClient.test.ts` (6 тестов):
     * `parseControllerTelemetry` — парсинг JSON, SSE (`data: {...}`), `key=value`; **сохраняет реальные нулевые значения `0` / `0.0°C`** (ранее `0` терялся/подменялся на `21.4°C`); нормализует ШИМ `0..255` в `0..100%`.
     * `extractDiscoveredPathsFromHtml` — извлекает API-пути из HTML/JS корневой страницы контроллера.
     * `discoverAndReadBreweryTelemetry` — автопоиск рабочего эндпоинта (`/`, найденные в HTML пути, `/status`, `/api/status`, `/api/telemetry`, `/state`, `/data`, `/sensors`, `/api/sensors`, `/json`, `/status.php`).
     * `sendBreweryCommand` — отправка реальных команд (`start`, `pause`, `stop`, `next_stage`, `heater`, `pump`, `load_recipe`) на `/api/control`, `/control`, `/cmd`, `/button.php`, `/api/recipe`, `/recipe`, `/automation.php`. Возвращает `accepted: true` **только** при HTTP 200..299.
   * Обновлены `src/types/uniholic.ts` (`TelemetryLinkState = 'telemetry_active' | 'http_only_no_api' | 'disconnected' | 'simulator'`, `hasRealTelemetry?: boolean`) и `src/components/UniholicBreweryController.tsx`:
     * Симулятор физики (`+0.4°C/s` и стартовые `21.4°C`) **полностью отключен** в режиме `real` (`if (device.connectionMode !== 'simulator') return;`).
     * При отсутствии телеметрии в `real` режиме дисплей честно показывает `—.—°C`, а при наличии телеметрии — точное значение с датчика (включая `0.0°C`).
     * Реализован опрос по HTTP каждые 2.5с + WebSocket (`ws://ip:port/ws`, fallback `ws://ip:81/`).
     * Кнопки **Старт / Пауза / Стоп / Следующая пауза / ТЭН / Насос / Загрузить рецепт** отправляют реальные запросы и **не меняют локальное состояние обманом**, если контроллер отклонил запрос (выводится честное уведомление).
     * 4 понятных статуса связи в шапке пульта:
       * `Телеметрия активна` (Wi-Fi + реальные данные датчика),
       * `Wi-Fi есть • API не распознан` (страница контроллера отвечает, но формат API прошивки нестандартный),
       * `Нет связи с автоматикой`,
       * `Симулятор (демо-данные)`.
     * Встроен переключатель режимов прямо внутри экрана: **«Пульт МастерВарки» | «Веб-пульт автоматики (`http://192.168.4.1`)» (iframe) | «Диагностика API»** с кнопкой **«Копировать лог»**.

### 4. Текущие открытые задачи / Следующие шаги
1. **Сборка свежего Android APK и тест на физической автоматике Uniholic (`192.168.4.1`):**
   * Пользователю нужно пересобрать и переустановить APK (через `npm run cap:build` + Android Studio или GitHub Actions workflow `.github/workflows/build-apk.yml`), чтобы в телефоне заработал нативный Kotlin-метод `localHttpRequest` и обновленный `UniholicBreweryController.tsx`.
2. **Точный маппинг конкретной прошивки Uniholic (например, Uniholic 3.1.32), если ее API окажется проприетарным:**
   * Если после подключения статус покажет `Wi-Fi есть • API не распознан`, пользователь открывает **«Диагностика API» → «Копировать лог»** (и при желании исходный JS/HTML веб-пульта) и отправляет в чат.
   * На основании этого лога в `src/services/breweryLiveClient.ts` добавляются точные маршруты чтения статуса и отправки команд под конкретную прошивку пользователя.
   * До этого момента пользователь уже может управлять пивоварней прямо из приложения через встроенную вкладку **«Веб-пульт автоматики (192.168.4.1)»**.
3. **Опционально — дальнейшее развитие:**
   * Автосохранение температурного лога реальной варки с Uniholic напрямую в запись `BrewLog` для автоматического построения фактической температурной кривой в PDF-отчете.
   * Поддержка WebSocket-команд для конкретной прошивки Uniholic/BrewManiacEx (если прошивка принимает управление только через WS-фреймы, а не HTTP).

---

## 🏛 Архитектура системы

```
+--------------------------------------------------------------------------------------------+
|                                     «МастерВарка» (v1.0.34)                                |
+--------------------------------------------------------------------------------------------+
| 📱 Frontend (React 19 + TypeScript Strict + Tailwind CSS v4 + Vite 8 + PWA)                |
|  • Калькулятор рецепта (OG/FG/ABV/IBU Tinseth/EBC Morey/BU:GU/гидромодуль/BJCP 2021)       |
|  • 210 встроенных эталонных рецептов + адаптация под Курский солод + BeerXML + Бир.РФ      |
|  • Кладовая (склад), трекер свежести хмеля, экономика партии, список покупок, «Что сварить»|
|  • Журнал варок, дегустация BJCP (50 баллов), PDF-отчеты с SVG-графиками температур        |
|  • Календарь ферментации + таймер «Грязные руки» + Wake Lock + Web Audio зуммер            |
|  • Пульт автоматики Uniholic (HTTP auto-discovery + WebSocket + iframe-пульт + диагностика)|
|  • BLE-виджет ареометров Tilt / iSpindel + Конструктор этикеток (Gemini AI / Offline)      |
|  • 100% Offline: Service Worker (vite-plugin-pwa) + Dexie.js (IndexedDB) + Zod-валидация   |
+--------------------------------------------------------------------------------------------+
| 🤖 Android Native Layer (Capacitor 8 + Kotlin — android/app/src/main/java/com/mastervarka) |
|  • MasterVarkaNativePlugin.kt:                                                             |
|    - localHttpRequest(): HTTP-клиент с привязкой к TRANSPORT_WIFI (обходит конфликт 4G/AP) |
|    - scheduleExactAlarm() / cancelExactAlarm(): AlarmManager + BrewAlarmReceiver.kt (Doze) |
|    - startBleScan() / stopBleScan(): TiltBleScanner.kt (8 цветов Tilt iBeacon + iSpindel)  |
|    - requestIgnoreBatteryOptimizations(): обход ограничений фона (MIUI/OneUI/EMUI)         |
|  • MainActivity.java: MIXED_CONTENT_ALWAYS_ALLOW + регистрация MasterVarkaNativePlugin     |
|  • network_security_config.xml + AndroidManifest.xml: cleartext HTTP для локальных IP      |
+--------------------------------------------------------------------------------------------+
| 🛡️ Backend Server (Node.js + Express + TypeScript — server.ts + server/routes/*)           |
|  • /api/ai        — Google Gemini API (этикетки, BJCP-анализ, генерация названий)          |
|  • /api/recipes   — SSRF-защищенный импорт рецептов по URL (Бир.РФ и др.)                  |
|  • /api/uniholic  — серверный прокси для локального контроллера (при веб-запуске в LAN)    |
|  • /api/sync      — релей E2E-зашифрованных бэкапов (AES-GCM-256 + PBKDF2, TTL 7 дней)     |
|  • /api/telegram  — публикация рецептов и багрепортов в Telegram (@mastervarka)            |
|  • /api/history   — синхронизация 3-дневных исторических дат пивоварения                   |
|  • /api/updates   — проверка свежих APK/Web-релизов с GitHub Releases                      |
|  • /api/community — посты сообщества и обмен опытом                                        |
|  • /api/project   — служебные маршруты (download-zip заблокирован в production)            |
+--------------------------------------------------------------------------------------------+
```

---

## 🌟 Полный функционал приложения

### 1. Калькулятор варки и конструктор рецептов (`RecipeBuilder.tsx`)
* **Плотность и спирт:** расчет OG, FG, ABV с учетом эффективности варочника (50–95%) и аттенюации дрожжей.
* **Горечь (IBU Tinseth):** учет плотности сусла при кипении, времени кипячения, первого сусла, вирпула и сухого охмеления + график `HopBitternessChart.tsx`.
* **Цветность (EBC / SRM Morey):** точный расчет цвета и HEX-оттенка пива в бокале.
* **Баланс (BU:GU) и BJCP 2021:** сравнение с границами выбранного стиля + модальное окно детального анализа (`BjcpStyleAnalysisModal.tsx`).
* **Вода и затирание:** гидромодуль, заторная и промывочная вода, температура залива (Strike Temp), многопаузный график затирания (`MashProfileChart.tsx`), водоподготовка (соли и молочная кислота), прайминг и норма задачи дрожжей.
* **Пропорциональное масштабирование:** при изменении объема партии (например, 20 л → 30 л → 50 л) автоматически пересчитываются все солода, хмели и добавки с сохранением OG, FG, ABV, IBU и EBC.
* **Экономика партии (`costCalculator.ts`):** автоматический расчет полной себестоимости варки и стоимости 0.5 л пива.
* **Список покупок (`shoppingList.ts`):** сравнение рецепта со складом, расчет недостающих граммов и экспорт списка для закупки.
* **Печатный варочный лист (`PrintableBrewSheetModal.tsx`)** и публикация рецепта в Telegram (`TelegramPublishModal.tsx`).

### 2. Каталог из 210 эталонных рецептов (`RecipeCatalogue.tsx`, `src/data/recipes/`)
* **210 проверенных рецептов**, распределенных по категориям: лагеры, эли и IPA, пшеничные и исторические, стауты и портеры, бельгийские, кислые и гозе, британские, советские/российские рецепты ГОСТ, крафтовые гибриды и расширенный каталог BJCP (`massiveRecipeDataset.ts`).
* Адаптация любого мирового рецепта под **Курский солод** в один клик (`src/utils/brewingSubstitutions.ts`).
* Импорт **BeerXML 1.0**, импорт по ссылке с **Бир.РФ** (`src/utils/birRfParser.ts`, `universalRecipeParser.ts`) и онлайн-хаб (`OnlineRecipeHubModal.tsx`, `RecipeFileImportModal.tsx`).

### 3. Склад (Кладовая) и подбор «Что сварить?» (`IngredientMatcher.tsx`)
* Учет солодов, хмелей, дрожжей и прочих добавок с фильтрацией по диапазонам **EBC**, проценту **α-кислоты**, регионам и уровню остатков (`inventoryCharacteristics.ts`).
* **Трекер свежести хмеля (`freshnessTracker.ts`):** предупреждения о потере альфа-кислот и пересчет актуальной горечи.
* **Строгая изоляция спецсолодов:** базовый солод никогда не подменяет жженые/карамельные солода, а элевые дрожжи — лагерные.
* **Помощник аналогов:** подсветка точных совпадений и допустимых замен под выбранный рецепт.
* Автосписание ингредиентов со склада при старте варки.

### 4. Автоматика пивоварни Uniholic 3.x и аналоги (`UniholicBreweryController.tsx`, `breweryLiveClient.ts`)
* Поддержка нескольких профилей пивоварен (`AddBreweryModal.tsx`, `breweryModels.ts`), заводской адрес точки доступа `192.168.4.1:80` или LAN IP.
* **Реальная телеметрия:** автопоиск HTTP-эндпоинта + WebSocket (`ws://ip/ws`, `:81`), сохранение точных значений датчика включая `0.0°C`, нормализация ШИМ 0..255 → 0..100%.
* **Честные команды управления:** Старт, Пауза, Стоп, Следующая пауза, ТЭН, Насос, Загрузка пауз рецепта — без фиктивного изменения состояния при отказе контроллера.
* **Встроенный веб-пульт (`iframe` на `http://192.168.4.1`):** позволяет управлять родным интерфейсом автоматики прямо внутри приложения.
* **Диагностика API:** список проверенных маршрутов, HTTP-статусы, обнаруженные пути из HTML и кнопка «Копировать лог» для точной подгонки под любую прошивку.
* **Режим симулятора:** выделен в явный демо-режим с предупреждением и никогда не подменяет реальные показания в режиме `real`.

### 5. Журнал варок, PDF-отчеты и Календарь ферментации (`BrewLogJournal.tsx`, `BrewCalendar.tsx`)
* Полный журнал партий с фактическими OG/FG/ABV/pH/эффективностью и дегустационной картой BJCP (до 50 баллов).
* **Генератор PDF-отчета варки (`CompletedBrewPdfReportModal.tsx`, `brewReportGenerator.ts`):** многостраничный документ с векторными SVG-кривыми затирания и брожения (`BrewTemperatureCurveChart.tsx`).
* **Таймер «Грязные руки»:** работа по абсолютным меткам времени (без дрейфа в фоне), Wake Lock, громкий Web Audio зуммер + вибрация.
* **Календарь партий + Нативные будильники Android:** планирование сухого охмеления, диацетиловой паузы, колд-краша, розлива, карбонизации и дегустации через `@capacitor/local-notifications` и `AlarmManager` (`BrewAlarmReceiver.kt`).
* **BLE-виджет ареометров (`BleHydrometerWidget.tsx`):** прием показаний Tilt (8 цветов) и iSpindel в реальном времени.

### 6. Дизайнер этикеток, E2E-синхронизация, Клуб и История
* **ИИ-студия этикеток (`AiStudioLabelGenerator.tsx`):** 6 форм, 10 тем, фактуры, QR-код рецепта, генерация текстов через Gemini AI (`beerAiService.ts`) или автономный офлайн-движок (`craftBrewingAiEngine.ts`, `craftBeerNameGenerator.ts`).
* **Облачная E2E-синхронизация (`CloudSyncModal.tsx`, `cryptoSync.ts`):** перенос всей базы между устройствами без аккаунтов с шифрованием **AES-GCM-256 + PBKDF2** на клиенте.
* **Клуб пивоваров и 365 дней истории (`LifehacksGuide.tsx`, `CommunityFeed.tsx`, `BrewingHistoryModal.tsx`, `historySyncService.ts`).**
* **Автообновления APK (`AppUpdateModal.tsx`, `appUpdateService.ts`)** и форма багрепортов (`BetaFeedbackModal.tsx`).

---

## 💾 База данных (Dexie.js + Zod)

Класс `MasterVarkaDatabase` в `src/db/brewDb.ts` (IndexedDB `MasterVarkaDB`, версия схемы `2`):

| Таблица | Индексы | Назначение |
| :--- | :--- | :--- |
| `recipes` | `&id, name, style, category, collection, isCustom, updatedAt, createdAt` | 210 эталонных и пользовательских рецептов |
| `brewLogs` | `&id, recipeId, batchNumber, brewDate, status` | Журнал варок и дегустации BJCP |
| `inventory` | `&id, name, category, amount` | Кладовая сырья (солод, хмель, дрожжи, прочее) |
| `batches` | `&id, recipeId, batchNumber, startDate, isFinished` | Партии в календаре ферментации |
| `lifehacks` | `&id, category, title` | База лайфхаков и советов |
| `posts` | `&id, recipeName, author` | Заметки клуба пивоваров |
| `appSettings` | `&key` | Пользовательские настройки и флаги |

* Валидация рецептов и инвентаря: `src/schemas/beerXmlSchema.ts` (`StrictRecipeSchema`, `InventoryItemSchema`, `validateRecipeWithZod`).
* Автомиграция из legacy `localStorage` и безопасное досидирование новых системных рецептов через `initDatabaseAndMigrate()`.

---

## 📂 Фактическая структура проекта

```
mastervarka/
├── android/                                    # Нативный Android-проект (Capacitor 8 + Gradle)
│   └── app/src/main/
│       ├── AndroidManifest.xml                 # Разрешения BLE/Notifications/Alarms/Wi-Fi/Cleartext
│       ├── assets/capacitor.config.json        # Копия Capacitor-конфига (androidScheme: https, cleartext: true)
│       ├── res/xml/network_security_config.xml # Разрешение HTTP для локальной автоматики
│       └── java/com/mastervarka/app/
│           ├── MainActivity.java               # MIXED_CONTENT_ALWAYS_ALLOW + регистрация плагина
│           └── plugins/
│               ├── MasterVarkaNativePlugin.kt  # localHttpRequest (Wi-Fi), AlarmManager, BLE, Battery
│               ├── BrewAlarmReceiver.kt        # Приемник точных будильников в Doze Mode
│               └── TiltBleScanner.kt           # Нативный BLE-сканер Tilt iBeacon / iSpindel
├── .github/workflows/
│   ├── build-apk.yml                           # CI/CD: lint → test → build → cap sync → APK → Release + Pages
│   └── ci.yml                                  # Проверка качества кода
├── server/
│   ├── routes/                                 # ai, community, history, project, recipes, sync, telegram, uniholic, updates
│   ├── services/                               # Серверные сервисы (SSRF-защита, кеш и др.)
│   └── types/                                  # Серверные типы
├── server.ts                                   # Express + Vite middleware dev/prod точка входа (порт 3000)
├── src/
│   ├── App.tsx                                 # Корневой компонент, TabKeepAlive, Lazy Loading, навигация
│   ├── components/                             # 41 React-компонент (UI, графики, модальные окна, пульт Uniholic)
│   ├── data/
│   │   ├── defaultData.ts                      # Начальные рецепты (210), склад, лайфхаки, посты
│   │   ├── additionalIngredients.ts            # Справочник хмелей, дрожжей и добавок
│   │   ├── brewingHistoryData.ts               # 365 исторических событий пивоварения
│   │   └── recipes/                            # Модульная коллекция рецептов BJCP
│   ├── db/brewDb.ts                            # Dexie.js MasterVarkaDB + миграции + storage.persist()
│   ├── schemas/beerXmlSchema.ts                # Zod-схемы рецептов, BeerXML и склада
│   ├── services/
│   │   ├── breweryLiveClient.ts                # Реальная телеметрия, WebSocket, автопоиск API и команды автоматики
│   │   ├── breweryModels.ts                    # Профили пивоварен, проверка Wi-Fi и хранилище устройств
│   │   ├── uniholicService.ts                  # Протокол Uniholic и парсинг статуса
│   │   ├── nativeBridge.ts                     # Мост к MasterVarkaNativePlugin + Web/iOS fallback
│   │   ├── beerAiService.ts / bjcpAiService.ts # Клиенты к /api/ai
│   │   ├── appUpdateService.ts                 # Проверка обновлений GitHub Releases
│   │   ├── historySyncService.ts               # 3-дневная синхронизация истории
│   │   └── telegramService.ts                  # Форматирование и отправка в Telegram
│   ├── types/                                  # brewing.ts, uniholic.ts, breweryDevice.ts, aiSettings.ts
│   └── utils/                                  # brewingMath, brewingSubstitutions, costCalculator, freshnessTracker,
│                                               # shoppingList, beerXml, birRfParser, universalRecipeParser,
│                                               # brewReportGenerator, cryptoSync, audioAndNotifications и др.
├── tests/                                      # 22 тестовых набора Vitest (167 тестов)
├── capacitor.config.json                       # Конфигурация Capacitor 8 (appId: com.mastervarka.app)
├── metadata.json                               # Метаданные AI Studio
├── package.json                                # Скрипты и зависимости (v1.0.34)
└── vite.config.ts                              # Vite 8 + Tailwind v4 + vite-plugin-pwa (sourcemap: false)
```

---

## 🚀 Установка, запуск и разработка

### Требования
* **Node.js 20+** (в CI используется Node 22)
* **Java JDK 21** + Android SDK (только для локальной сборки APK)

### Локальный запуск Web / Full-stack
```bash
# 1. Установка зависимостей
npm install

# 2. Переменные окружения (опционально: GEMINI_API_KEY, TELEGRAM_BOT_TOKEN, APP_URL)
cp .env.example .env

# 3. Запуск Express + Vite dev-сервера на http://localhost:3000
npm run dev
```

### Проверка качества (обязательно перед коммитом / релизом)
```bash
# Проверка строгой типизации TypeScript
npm run lint

# Запуск всех 22 наборов тестов (167 тестов)
npm test

# Production-сборка (dist/)
npm run build
```

---

## 📱 Сборка Android APK (Capacitor 8)

### Локально
```bash
# 1. Сборка веб-бандла и синхронизация с проектом Android
npm run cap:build

# 2. Открытие в Android Studio
npm run cap:open
```
Либо из командной строки (при наличии Android SDK и JDK 21):
```bash
cd android
./gradlew assembleRelease   # Требует переменные окружения KEYSTORE_PASSWORD и KEY_PASSWORD
# или для тестовой сборки:
./gradlew assembleDebug
```

### Автоматическая сборка через GitHub Actions
Workflow `.github/workflows/build-apk.yml` при push в `main`/`master` или ручном запуске (`workflow_dispatch`):
1. Автоматически инкрементирует версию (`package.json`, `src/services/appUpdateService.ts`, `android/app/build.gradle`).
2. Прогоняет `npm run lint`, `npm test` и `npm run build`.
3. Выполняет `npx cap sync android` и собирает подписанный APK (`mastervarka-v*.apk`).
4. Публикует GitHub Release и обновляет GitHub Pages.

---

## 🧪 Тестовое покрытие (22 файла / 167 тестов)

| Файл теста | Что проверяет |
| :--- | :--- |
| `tests/breweryLiveClient.test.ts` | Реальная телеметрия (`0.0°C`), SSE, ШИМ 0..255, извлечение путей из HTML, статус `http_only`, честный отказ при HTTP 404 и принятие при HTTP 200 |
| `tests/uniholic.test.ts` | Протокол Uniholic 3.0 и вспомогательные функции контроллера |
| `tests/nativeBridge.test.ts` | Нативный мост Android (SG↔Plato, будильники, BLE, iOS/Web fallback) |
| `tests/brewingMath.test.ts` | Формулы OG/FG/ABV, IBU Tinseth, EBC Morey, гидромодуль, прайминг |
| `tests/recipeDatabase.test.ts` | Валидация всей базы из 210 рецептов по Zod-схеме, отсутствие дублей ID |
| `tests/beerXmlValidation.test.ts` | Парсинг BeerXML и защита Dexie.js от битых структур |
| `tests/dexieDb.test.ts` | IndexedDB `MasterVarkaDB`, миграции из `localStorage`, масштабирование |
| `tests/inventoryCharacteristics.test.ts` | Фильтрация склада по EBC, % α-кислоты, остаткам и аналогам |
| `tests/inventoryExactMatching.test.ts` | Точный подбор «Что сварить?», изоляция спецсолодов и дрожжей |
| `tests/costCalculator.test.ts` | Расчет себестоимости партии и цены 0.5 л |
| `tests/freshnessTracker.test.ts` | Деградация альфа-кислот хмеля при хранении |
| `tests/shoppingList.test.ts` | Формирование и экспорт списка покупок относительно склада |
| `tests/completedBrewReport.test.ts` | Генерация многостраничного PDF-отчета и температурных кривых |
| `tests/fermentationRemindersAndScaling.test.ts` | Парсер Бир.РФ, масштабирование партий, локальные уведомления |
| `tests/fileRecipeImportAndBjcp.test.ts` | Импорт файлов рецептов и BJCP-анализ (аналоги Курского солода) |
| `tests/onlineRecipeConversion.test.ts` | Конвертация внешних рецептов и строчного BeerXML |
| `tests/security.test.ts` | SSRF Guard (блокировка приватных IP, cloud metadata, лимит размера) |
| `tests/telegramService.test.ts` | Форматирование и публикация рецептов в Telegram |
| `tests/historySync.test.ts` | 3-дневная синхронизация истории пивоварения и офлайн-кэш |
| `tests/appUpdate.test.ts` | Проверка обновлений и fallback на GitHub API |
| `tests/craftBeerNameGenerator.test.ts` | Генератор крафтовых названий |
| `tests/jsonRepair.test.ts` | Восстановление усеченного JSON от ИИ |

---

## 🔒 Безопасность, бета-тестирование и лицензия

* **SSRF Guard:** серверные маршруты импорта по URL и прокси автоматики блокируют cloud metadata (`169.254.169.254`), `localhost`/`127.0.0.1` и опасные схемы; в нативном Android `localHttpRequest` разрешены только приватные LAN/AP подсети.
* **Сборка без утечек:** `sourcemap: false` в `vite.config.ts`, `android:allowBackup="false"` в `AndroidManifest.xml`, E2E-шифрование синхронизации на клиенте (`AES-GCM-256 + PBKDF2`).
* **Обратная связь и бета-тестирование:** встроенное окно EULA (`BetaTestingEulaModal`) и багрепорты (`BetaFeedbackModal`) с отправкой в официальный Telegram-канал **[@mastervarka](https://t.me/mastervarka)**.
* **Лицензия:** Copyright (c) 2026 **МастерВарка (MasterVarka)**. Все права защищены ([Proprietary Closed-Source License](LICENSE)).
