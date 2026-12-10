# Navigation and Application Shell

## Navigation model

The left navigation is organized around `NAV_GROUPS` (`src/data/appNavigation.ts`) and renders up to 9 top-level navigation groups with floating sub-navigation popups (`NavigationGroupPopup`) plus a compact workspace launcher (`WorkspaceControlsModal`), a `PROD / DEBUG` footer switch (`debug-flow`), and a bottom `PLAN / ACT` mode switch:

- **Primary groups** — top-level sections rendered in `AppNavigation.tsx`. Each group can be hidden through Interface visibility settings (`src/data/navigationVisibility.ts`). A group with no visible items is omitted.
- **Popup & sub-items** — clicking a group opens `NavigationGroupPopup` (except direct single-item `chat-group`, which navigates directly). Selecting an item or sub-item activates its target `AppTab` and synchronized subpage/section state (`settingsSection`, `projectsSection`, `llamaModelsSection`, `occSubPage`, etc.).

## Navigation groups and items

| Group | Items, in order |
|---|---|
| Чат (`chat-group`) | Чат |
| Контекст (`context`) | Проекты (`Список проектов`, `Разрешённые инструменты`), Задачи, Процессы, Файлы, История проекта, Память |
| Провайдеры (`providers-group`) | Провайдеры (`Local`, `Cloud`, `Compatible`), LlamaServer (`Настройки`, `Управление запуском`, `PagedAttention`, `API Console`, `Бенчмарк`), Голосовой сервер |
| Модели (`models-group`) | Модели GGUF (`Каталог`, `Библиотека`, `Импорт`), Установленные модели, Голосовые модели |
| Агенты (`ai-agents`) | General Agent (`Разрешения`, `Системные указания`, `Инструкции`, `Роли`, `Инструменты агента`), SUB Agents (`Субагенты и делегирование`, `Командное выполнение`, `Реестр субагентов`), One Core Construct (`Плеер «СОЗДАЙ ФАЙЛ»`, `Конструктор прав и UI`, `Документы и код`, `Диагностика и история`, `Модульная карта ядра`) |
| Настройки (`settings`) | Интерфейс, Голос, Безопасность, Система (`Установка приложения`, `AI и диагностика`, `Токены и контекст`), Обновления |
| Интеграции (`integrations`) | Терминал, Браузер, Заметки, Remote connection (`GitHub`, `SSH-ХОСТЫ`, `SSH-Ключи`, `Configuration`), Messaging Gateway (`Telegram`, `Discord`, `Slack`), Execution Environments, Hooks, MCP |
| Знания (`knowledge`) | Библиотека навыков (`Каталог`, `Проверка`, `Просмотр`, `Подключение`), Регламенты и схемы (`Каталог`, `Просмотр`, `Редактирование`), Intelligence Library (`Фундамент`, `Playbook Engine`, `Исполнение`, `Делегирование`, `Контекст`, `Runtime`, `Реализация`, `Источники`), Справочники (`Данные`, `Термины`, `Константы`, `Поиск`) |
| Журналы (`logs`) | Журнал операций, История задач |

Secondary routes reachable outside `NAV_GROUPS`: `dashboard` (context sidebar card), `agent-journal` (`AgentHistoryPage`, from `RightInspectorPane`), `permissions` & `error-log` (`OperationsLogPage` views), and `debug-flow` (`DebugFlowPage`, from `PROD / DEBUG` footer switch).

## Routing behavior and subpage system

- Dashboard uses the dedicated `dashboard` tab and `DashboardPage` (with `showSubNavigation={false}`); Chat uses the `workstation` tab and remains a separate workspace without `PageSubNavigation` or `PageContextSidebar`.
- Pages with internal sub-sections share the unified `<SecondaryTabBar>` + `<PageContent scrollable={false}>` pattern:
  - `ProjectsPage.tsx`: **Список проектов** (`projectsSection: 'list'`) and **Разрешённые инструменты** (`projectsSection: 'allowed-tools'`, rendering `ProjectAllowedToolsSection`). Selecting a project updates the active project context; its optional single plan is edited in `ProjectPlanModal`.
  - `AgentTeamPage.tsx` (`General Agent`): **Разрешения**, **Системные указания**, **Инструкции**, **Роли**, and **Инструменты агента** (`AgentToolsRegistryPage.tsx`, backed by `GET /api/tools/registry` with subagent access mapping, `(SYS)` single-subagent markers, and document/entity-bound interaction schemas).
  - `ProvidersPage.tsx`, `LlamaServerSettingsPage.tsx`, `LlamaServerModelsPage.tsx`, `ModelHubView.tsx`, `SubAgentsPage.tsx`, `OneCoreConstructPage.tsx`, `SkillsDirectoryPage.tsx`, `InstructionsCatalogPage.tsx`, `IntelligenceLibraryPage.tsx`, `DirectoriesPage.tsx`, `SshGithubPage.tsx`, `VoiceSettingsPage.tsx`, and `SystemPage.tsx`.
- `OperationsLogPage.tsx` serves `operations-log`, `permissions`, and `error-log`, exposing both the operation journal and read-only permission/policy views linked to the authoritative policy editors (`General Agent → Разрешения`, `General Agent → Инструменты агента`, `Проекты → Разрешённые инструменты`).
- `ToolsHooksPage.tsx` renders **Hooks** (`hooks-item`) inside `Интеграции`; `ExecutionEnvPage.tsx` renders **Execution Environments**.
- `tasks` renders `TasksPage`, a cross-project list backed by `GET /api/tasks`; `processes` renders `ProcessesPage` with `Event Graph (Сканер)` (`SystemEventGraphView.tsx`, backed by `GET /api/system-graph`), live system-map, journal event views, and an openable `SystemDocsWindowModal` document & path inspector (`GET /api/system-graph/document`); `directories` renders versioned ONE CORE AI knowledge documents and the isolated external research library (`external-references.json`).
- The active navigation group is derived from `getActiveNavigationGroupId` / `getActiveNavigationGroup` using the current tab and section state, keeping `AppNavigation`, `NavigationGroupPopup`, `PageSubNavigation`, and `PageContextSidebar` synchronized.

## Horizontal page-level navigation

The left navigation remains the permanent primary navigation. Non-chat pages (except Dashboard) display the horizontal dynamic navigation ribbon (`PageSubNavigation` → `NavigationRibbon`) directly below the page title inside `PageHeader`.

- The ribbon is generated from the same `NAV_GROUPS` source as the left navigation; it never maintains a second list of labels or route mappings.
- Group and destination visibility settings are shared across `AppNavigation`, `NavigationGroupPopup`, and `PageSubNavigation`; hidden destinations do not reappear in the header.
- The ribbon renders directly on the page surface without a grey track (`track={false}`, `flex-nowrap overflow-x-auto`) with natural button widths and no horizontal wrapping.
- Chat is explicitly excluded (`activeTab === 'workstation'`), and Dashboard hides the sub-navigation strip (`showSubNavigation={false}`).
- `PageHeader` renders `PageSubNavigation`; `PageContent` contains only page content.
- When the sub-navigation ribbon renders, the header compacts to a single tight block: the title row drops from `h-10` to `h-8` and the ribbon row is exactly the button height (`h-6`), so there is no empty gap between the page title and the sub-menu. Pages without a visible sub-menu (Dashboard via `showSubNavigation={false}`, workstation, or all items hidden by visibility settings) keep the standalone `h-10` title row. `PageHeader` derives this from the same `getVisibleSubNavigationItems` helper used by `PageSubNavigation`, so the two never disagree.

## Visual shell constraints

The navigation is part of the shared three-column application shell:

1. Left navigation (`AppNavigation.tsx`).
2. Open central workspace (`src/pages/...`).
3. Right context/inspector panel (`PageContextSidebar.tsx` or `RightInspectorPane.tsx` in workstation).

Preserve the shared floating left/right surfaces and open central workspace without wrapping the whole page in a single card.

## Source locations

- `src/data/appNavigation.ts` — navigation taxonomy (`NAV_GROUPS`), sub-items, and route/active-group helpers.
- `src/data/navigationVisibility.ts` — visibility tree definitions (`LEFT_MENU_VISIBILITY`, `RIGHT_MENU_VISIBILITY`) and defaults.
- `src/components/layout/AppNavigation.tsx`, `NavigationGroupPopup.tsx`, `PageSubNavigation.tsx`, `NavigationRibbon.tsx`, `SecondaryTabBar.tsx`, `PageHeader.tsx`, `PageContent.tsx`, `PageContextSidebar.tsx`, `WorkspaceControlsModal.tsx` — shell & navigation components.
- `src/pages/context/ProjectsPage.tsx`, `ProjectAllowedToolsPage.tsx`, `TasksPage.tsx`, `ProcessesPage.tsx` — project context views.
- `src/pages/integrations/ToolsHooksPage.tsx` — Lifecycle Hooks management (`ToolsHooksPage`) and `ExecutionEnvironmentPanel`.
- `src/types/onecore.ts` — `AppTab`, `SettingsSectionId`, `ProjectsSectionId`, and section type contracts.
- `src/App.tsx` — active-tab routing.
- `docs/governance/AI_WORKING_RULES.md` — normative application-shell and visual-system constraints.

## Menu visibility configuration

`InterfaceSettingsPage.tsx` exposes two collapsible visibility trees (`LEFT_MENU_VISIBILITY` and `RIGHT_MENU_VISIBILITY`):

- **Left menu:** brand/header, the 9 primary navigation groups and their items, the workspace modal/sidebar controls, and navigation controls.
- **Right menu:** workstation inspector sections (`RightInspectorPane.tsx`).

Visibility preferences are stored in `navigationVisibility`, hydrated from `/api/settings`, and persisted on explicit Save Settings. Missing keys default to visible (`!== false`).
