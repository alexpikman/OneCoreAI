import { Transform } from 'node:stream';

const NAME_WIDTH = 70;
const STATUS_WIDTH = 8;
const DURATION_WIDTH = 9;

function formatTestNumber(num) {
  return String(num).padStart(3, '0');
}

function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '0.0 ms';
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(1)} ms`;
}

function fitText(value, width) {
  const chars = Array.from(String(value ?? ''));
  if (chars.length > width) {
    return `${chars.slice(0, width - 1).join('')}…`;
  }
  return chars.join('');
}

function pad(value, width) {
  return String(value).padEnd(width, ' ');
}

function getFailureReason(error) {
  if (!error) return 'Причина не передана тестовым раннером';
  const parts = [];
  if (typeof error.message === 'string' && error.message.trim()) parts.push(error.message.trim());
  if (typeof error.code === 'string' && error.code.trim()) parts.push(\`Код: \${error.code.trim()}\`);
  if (typeof error.cause?.message === 'string' && error.cause.message.trim()) {
    parts.push(\`Причина: \${error.cause.message.trim()}\`);
  }
  if (parts.length) return parts.join(' | ').replace(/\\s+/g, ' ');
  if (typeof error === 'string') return error.replace(/\\s+/g, ' ');
  return 'Тест завершился с ошибкой без текстового описания';
}

function wrapText(value, width) {
  const words = String(value).split(/\\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    if (!word) continue;
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? \`\${line} \${word}\` : word;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : ['Причина не указана'];
}

function border(left, middle, right) {
  return `${left}${'─'.repeat(5)}${middle}${'─'.repeat(NAME_WIDTH + 2)}${middle}${'─'.repeat(STATUS_WIDTH + 2)}${middle}${'─'.repeat(DURATION_WIDTH + 2)}${right}\n`;
}

export default class OneCoreTestReporter extends Transform {
  #useColor;
  #counter = 0;
  #activeTests = [];
  #tablePrinted = false;
  #summaryPrinted = false;
  #lastFileSummary = null;
  #failedTestNumbers = [];
  #failedTests = [];
  #testNames = new Map(Object.entries({
  "diagnostic errors classify supported categories and preserve safe causal details": "Диагностика ошибок определяет категории и сохраняет безопасные детали",
  "agent journal marks stale running events interrupted during recovery": "Журнал агента отмечает прерванные операции при восстановлении",
  "external research library validates URLs and remains isolated from approved runtime knowledge": "Внешняя библиотека исследований проверяет URL и изолирует знания",
  "agent journal accepts structured trace metadata while retaining ordinary events": "Журнал агента сохраняет структурированные метаданные событий",
  "GGUF model directory follows the active profile and expands user paths": "Каталог GGUF-моделей учитывает профиль и раскрывает пользовательские пути",
  "fresh application data defaults to a DATA directory beside each project copy": "Новые копии приложения создают DATA рядом с папкой проекта",
  "module manifest validation accepts safe declarations and rejects unsafe paths and incompatible versions": "Манифесты модулей проверяют декларации, пути и совместимость версий",
  "module contribution adapters enforce grants, namespace configuration, and keep code execution disabled": "Адаптеры модулей проверяют разрешения и запрещают исполнение кода",
  "module registry starts empty, blocks direct writes and duplicates, and never executes declared entry code": "Реестр модулей блокирует дубли и прямую запись исполняемого кода",
  "modulesDir resolves from dataRoot and supports a per-directory override": "Папка модулей определяется через dataRoot и поддерживает переопределение",
  "llama.cpp runtime builds an explicit loopback command and validates inference limits": "Среда llama.cpp формирует безопасную локальную команду запуска",
  "LlamaServer request history persists token usage and runtime load snapshots": "История LlamaServer сохраняет токены и снимки загрузки",
  "llama.cpp API reports stopped state and rejects start without an active GGUF model": "API llama.cpp проверяет остановленное состояние и активную GGUF-модель",
  "local model library discovers valid GGUF files copied into the models directory": "Библиотека моделей находит скопированные файлы GGUF",
  "Ollama warm-up uses the native API and keeps the selected model loaded": "Ollama прогревает выбранную модель через штатный API",
  "page-level navigation shares the primary catalog and resolves active destinations": "Навигация страниц использует общий каталог и открывает нужные разделы",
  "navigation visibility catalog exactly matches rendered groups and destinations": "Каталог видимости навигации совпадает с группами и страницами",
  "remaining non-chat pages use the shared layout and explicit scroll ownership": "Остальные страницы используют общий макет и явное управление прокруткой",
  "shared page header owns subsection navigation directly below the page title": "Общий заголовок страницы размещает навигацию раздела под названием",
  "shared navigation ribbon uses a single-row neutral track and pages share unified SecondaryTabBar": "Лента навигации использует одну строку и общую панель вкладок",
  "integration navigation has no legacy settings submenu and all tabs route cleanly": "Навигация не показывает старое подменю настроек и открывает все вкладки",
  "knowledge manager lists versioned documents and only exposes approved procedures": "Менеджер знаний показывает версии документов и только одобренные процедуры",
  "recovered team roles and procedures are available to the knowledge runtime": "Восстановленные роли и процедуры доступны системе знаний",
  "operation cancellation propagates to children without cancelling siblings": "Отмена операции передаётся дочерним задачам, не затрагивая соседние",
  "operation registry recovers interrupted operations without replaying them": "Реестр операций восстанавливает прерванные задачи без повторного запуска",
  "agent journal flush persists the latest version of an updated event": "Журнал агента сохраняет последнюю версию изменённого события",
  "agent journal events inherit the active operation context": "События журнала агента наследуют контекст активной операции",
  "ONECORE_HOME overrides the default application data directory": "ONECORE_HOME переопределяет стандартную папку данных приложения",
  "personal notes API creates, updates, persists and deletes notes": "API заметок создаёт, изменяет, сохраняет и удаляет записи",
  "global tasks endpoint aggregates project tasks with project identity": "Общий список задач объединяет задачи проектов с указанием проекта",
  "model and project side effects reject requests without explicit approval": "Изменения моделей и проектов требуют явного подтверждения",
  "local API requires a bearer session for protected endpoints": "Локальный API защищает закрытые маршруты токеном сессии",
  "browser development session bootstrap is disabled by default": "Создание браузерной сессии разработки по умолчанию отключено",
  "browser development session bootstrap can be explicitly disabled": "Создание браузерной сессии можно явно отключить",
  "browser development session bootstrap cannot be enabled in production": "В production нельзя включить браузерную сессию разработки",
  "local API accepts only the native configured token when one is set": "Локальный API принимает только настроенный системный токен",
  "fresh fallback vault stores secrets with versioned scrypt metadata": "Резервное хранилище шифрует секреты с версионируемыми параметрами scrypt",
  "corrupt fallback vault is not silently replaced during secret writes": "Повреждённое резервное хранилище не заменяется при записи секретов",
  "project terminal permission UI uses the backend identifier and normalizes the legacy alias": "Терминал проекта использует правильный идентификатор разрешения",
  "side-effect permission approval requires an explicit affirmative decision": "Побочные действия требуют явного положительного подтверждения",
  "local API rejects untrusted browser origins": "Локальный API отклоняет запросы из недоверенных источников",
  "verification gate checks persisted file bytes, deletion, and command outcomes": "Проверка подтверждает запись файлов, удаление и результаты команд",
  "project path resolution rejects traversal and symbolic-link escapes": "Определение пути проекта блокирует выход за папку и обход через ссылки",
  "agent router distinguishes chat from browser, project, and terminal work": "Маршрутизатор отличает чат от браузера, проекта и терминала",
  "settings can be saved and loaded from the local settings store": "Настройки сохраняются и загружаются из локального хранилища",
  "SystemConfig unlimited switches are independent and preserve their numeric values": "Независимые переключатели SystemConfig сохраняют числовые значения",
  "agent documentation diagnostics repair formatting but leave metadata problems untouched": "Диагностика документации исправляет форматирование без изменения метаданных",
  "agent tools registry surfaces duplicate knowledge IDs instead of returning an empty catalog": "Реестр инструментов показывает повторяющиеся идентификаторы знаний",
  "knowledge document lookup errors distinguish document IDs from repository paths": "Ошибки поиска документа различают его ID и путь в репозитории",
  "chat sessions are persisted and restored independently from application settings": "Сессии чата сохраняются отдельно от настроек приложения",
  "switching projects restores each project chat and new chats inherit the active project": "При смене проекта восстанавливаются его чаты и создаются новые",
  "OpenAI-compatible cloud chat forwards conversation history and auth to the provider": "Облачный чат передаёт провайдеру историю диалога и авторизацию",
  "provider chat retries rate-limited models within the same provider and reports the fallback model": "Чат повторяет запрос после лимита и сообщает выбранную резервную модель",
  "provider chat does not retry OpenRouter free models after the shared daily quota is exhausted": "Бесплатные модели OpenRouter не повторяются после исчерпания дневной квоты",
  "general agent streams project replies and reconstructs fragmented tool calls": "Общий агент передаёт потоковый ответ и собирает фрагменты вызовов инструментов",
  "general agent executes real read-only project tools and returns their results to the model": "Общий агент выполняет реальные инструменты чтения файлов проекта",
  "general agent rejects pseudo tool calls and retries with verified file context": "Общий агент проверяет вызовы инструментов и повторяет запрос с контекстом",
  "general agent retries unsupported claims of background analysis and waiting": "Общий агент отклоняет ложные заявления о фоновой работе и ожидании",
  "streaming provider requests are aborted when the client disconnects": "Потоковый запрос провайдера прерывается при отключении клиента",
  "model capability probe separates self-reported abilities from application tools": "Проверка модели отделяет заявленные возможности от инструментов приложения",
  "live system map and external reference API keep runtime knowledge isolated": "Карта системы и внешний API не смешивают внешние и внутренние знания",
  "1. Real hardware detection & 3-tier recommendation logic": "Определение оборудования и выбор рекомендации по трём уровням",
  "2. Local desktop origins can access the API without opening it to remote origins": "Локальные приложения получают доступ к API без удалённого доступа",
  "2a. Browser tools only accept public HTTPS pages": "Инструменты браузера принимают только общедоступные HTTPS-страницы",
  "3. Real streaming download, pause, HTTP Range resume, SHA256 verify, corrupt block, and disk delete": "Загрузка поддерживает паузу, продолжение, проверку SHA256 и удаление",
  "4. Mandatory folder validation, real command execution, action log, /undo, and non-destructive project delete": "Проверка папок, выполнение команд, журнал и безопасное удаление проекта",
  "5. Real error handling for SSH / GitHub / Ollama without simulation": "Обработка реальных ошибок SSH, GitHub и Ollama без имитации",
  "6. Contract validator enforces agent-handoff.v1 and worker-result.v1 schemas strictly": "Проверка контрактов отклоняет неверные схемы передачи задач и результатов",
  "7. Knowledge schemas, approved-only document isolation, and multi-agent team execution": "Схемы знаний изолируют документы и поддерживают работу нескольких агентов",
  "8. Live HTTP MCP server inspector requires approval and discovers real JSON-RPC tools": "Инспектор MCP требует подтверждение и находит реальные JSON-RPC-инструменты",
  "9. ModelHubView supports project memory installation and writes GGUF model specs to project MEMORY.md": "ModelHub устанавливает память проекта и записывает параметры GGUF",
  "10. SecurityPage deduplicates duplicate subagent/role provider copies and renders collapsed-by-default groups": "Страница безопасности объединяет дубли ролей и сворачивает группы",
  "11. GitHub repository sync checks diffs, pulls updates, pushes changes, and enforces approval & validation": "Синхронизация GitHub проверяет изменения и требует разрешение на запись",
  "configuration layers merge objects, replace arrays and preserve lower layers": "Слои конфигурации объединяют объекты и сохраняют нижние значения",
  "configuration layer merge rejects prototype-pollution keys": "Слияние конфигурации блокирует подмену прототипа объекта",
  "configuration storage rejects secret-bearing property names": "Хранилище конфигурации отклоняет поля с секретными данными",
  "configuration dependency analysis accepts a valid hierarchy": "Анализ зависимостей принимает корректную иерархию",
  "configuration dependency analysis blocks missing and disabled dependencies": "Анализ зависимостей блокирует отсутствующие и отключённые элементы",
  "configuration dependency analysis detects dependency, parent and compatibility cycles": "Анализ зависимостей обнаруживает циклические связи",
  "configuration documents enforce schema version, revision, scope and JSON-safe values": "Документы конфигурации проверяют версию, область и JSON-значения",
  "configuration drafts are isolated, retain base revision and do not apply changes": "Черновики конфигурации изолированы и не применяются автоматически",
  "configuration documents reject cyclic object graphs before cloning": "Документы конфигурации отклоняют циклические структуры объектов",
  "configuration manager applies revisions, rejects stale drafts and restores history safely": "Менеджер конфигурации применяет версии и безопасно восстанавливает историю",
  "configuration manager serializes concurrent applies against the same base revision": "Менеджер конфигурации сериализует параллельное применение изменений",
  "Designer configuration API requires approval and exposes revision history and restore": "API конфигурации Designer требует подтверждение и хранит историю",
  "Designer creates a scoped desktop session without a pairing code": "Designer создаёт отдельную сессию рабочего стола без кода сопряжения",
  "configuration validation rejects excessively deep JSON structures": "Проверка конфигурации ограничивает чрезмерную глубину JSON",
  "built-in component registry maps every existing navigation item and protects composite pages": "Реестр компонентов связывает пункты навигации и защищает составные страницы",
  "navigation layout schema permits safe reordering and grouping without changing page targets": "Схема навигации разрешает безопасную перестановку и группировку",
  "navigation layout schema rejects missing, duplicate, unknown and remapped items": "Схема навигации блокирует отсутствующие и переназначенные пункты",
  "configuration manager refuses to persist invalid appearance tokens": "Менеджер конфигурации отклоняет недопустимые параметры оформления",
  "configuration manager refuses to persist an invalid navigation layout": "Менеджер конфигурации отклоняет недопустимую структуру навигации",
  "active navigation group follows renamed and rearranged layout groups": "Активная группа навигации учитывает переименование и перестановку",
  "page subnavigation resolves duplicate group labels by stable group ID": "Поднавигация различает одинаковые названия групп по стабильному ID",
  "active navigation group follows the immutable GitHub and SSH target IDs after groups split": "Активная группа сохраняет цели GitHub и SSH после разделения групп",
  "appearance tokens validate typography, geometry, opacity and both color schemes": "Параметры оформления проверяют шрифты, геометрию и цветовые схемы",
  "appearance stylesheet emits validated Tailwind theme variables for light and dark modes": "Таблица стилей создаёт проверенные темы для светлого и тёмного режима",
  "dashboard card editing preserves registered blocks and immutable section bindings": "Редактор карточек сохраняет зарегистрированные блоки и привязки",
  "dashboard layout validation protects required runtime sections and grid geometry": "Проверка макета панели защищает обязательные разделы и сетку",
  "Stage 2: Dispatcher task files and excerpts reach the Worker handoff": "Этап 2: диспетчер передаёт файлы задач и выдержки рабочему агенту",
  "Stage 2: Worker evidence is isolated and cannot reuse another Worker or parent reads": "Этап 2: данные одного рабочего агента изолированы от остальных",
  "Stage 4.1: provisioned Worker context is bounded and does not count as Worker read evidence": "Этап 4.1: контекст рабочего агента ограничен и не считается прочитанным",
  "Stage 5: fragment deduplication uses contentHash and refreshes changed file content": "Этап 5: повторные фрагменты удаляются по хэшу обновлённого содержимого",
  "Stage 5: needs_more_context permits exactly two retries per taskId": "Этап 5: запрос дополнительного контекста допускает только две попытки",
  "Stage 5: cancelling one child operation does not cancel its parent or sibling": "Этап 5: отмена дочерней операции не затрагивает родителя и соседей",
  "Stage 5: file reads report missing paths, reject traversal and validate line bounds": "Этап 5: чтение файлов проверяет наличие, пути и границы строк",
  "Project folders: information roots are readable and remain read-only": "Папки проекта доступны для чтения и остаются только для чтения",
  "Project file listing and search scan beyond the former 2000-file ceiling": "Список файлов и поиск проекта сканируют более 2000 файлов",
  "Stage 6: v1 public contracts validate without orchestration-internal fields": "Этап 6: публичные контракты не раскрывают внутренние поля оркестрации",
  "tools registry exposes all system tools with subagent links, (SYS) single-subagent flags, and verified doc/entity schemas": "Реестр инструментов показывает системные инструменты и связи с агентами",
  "ProcessesPage wires SystemEventGraphView and SystemDocsWindowModal without Header paragraph violations": "Страница процессов подключает карту событий и окно системной документации",
  "GET /api/system-graph scans repo docs, routes, Tauri IPC, macro layers, dead-ends, and verified bindings": "Карта системы сканирует документацию, маршруты, IPC и связи проекта",
  "GET /api/system-graph/document reads allowed repo docs and blocks traversal or sensitive files": "API документов карты системы разрешает чтение и блокирует опасные пути",
  "agentRouter routes direct file-name and path open/read prompts to project without requiring the word file": "Маршрутизатор открывает файлы по имени и пути без ключевого слова «файл»",
  "General Agent GOD mode opens normalized ./ files, creates & delegates to custom subagents, and pauses crash-risk actions until confirmed": "Агент работает с файлами проекта, делегирует задачи и подтверждает опасные действия",
  "GodPro requires 3-stage verification with exact control phrase, unlocks unrestricted host file read without project, and restores guard on deactivate": "API проверяет подтверждение условий доступа и восстанавливает ограничения после отключения",
  "GodProWarningModal renders 3 bilingual RU+EN stages, no-paste control phrase check, and developer liability waiver via createPortal": "Окно предупреждения проверяет этапы подтверждения и текст условий доступа",
  "General Agent rejects file-completion claims without matching verified writes": "Общий агент не заявляет о записи файла без подтверждённого результата",
  "General Agent creates a file-writing subagent in Standard ACT mode and delegates real-time file creation on disk": "Общий агент создаёт агента для записи файлов и делегирует работу",
  "Permissions Library enforces perm-subagent-exec deny and perm-fs-write ask in Standard ACT mode": "Библиотека разрешений проверяет запуск агентов и запись файлов",
  "Chat composer UI, Permissions Library rules, and instruction conflict audit match contract": "Композитор чата и правила разрешений соответствуют требованиям",
  "Token usage history API records agent runs, supports auto-compaction on exceed_context_size_error, and returns structured 400 when disabled": "История токенов записывает запуски и обрабатывает переполнение контекста",
  "System Tokens subpage, real-time 75/90/95% telemetry warnings, and ContextBudgetModal sliders match contract": "Страница токенов показывает предупреждения и настройки лимитов контекста",
  "Voice navigation, component registry, mic animation, and no-Windows-SAPI UI contract match architecture": "Голосовая навигация и компоненты соответствуют архитектуре приложения",
  "Voice API enforces auth, approval, SSRF guard, honest runtime probe, local model import/verify/delete, and vault secrets": "Голосовой API проверяет доступ, разрешения, модели и защиту секретов",
  "Voice runtime checks, managed Voice Server lifecycle, and project auto-connect enforce security and honest readiness": "Голосовой сервер и автоподключение проекта проверяют готовность",
  "Voice audit: deduplication by physical file, Piper/Kokoro engine isolation, /v1/audio/voices, install metadata, redirect hardening, and installed-only profiles": "Аудит голоса проверяет модели, движки, перенаправления и установку",
  "Playbook v1 Draft schema defines strict structure and rejects invalid contract combinations": "Схема черновика Playbook проверяет структуру и допустимые сочетания",
  "navigation restructuring migration upgrades saved 10-group layouts safely and /api/intelligence/playbook serves Approved runtime metadata": "Миграция навигации сохраняет группы и публикует метаданные Playbook",
  "Playbook Validator enforces static graph reachability, bounded cycles, Expression DSL, and strict ROLE_CONTRACTS admission": "Валидатор Playbook проверяет граф, циклы, выражения и роли",
  "Playbook Engine executes linear 3-phase run, handles on_failure escalation, cancellation cascade, budget limits, and API security": "Движок Playbook выполняет этапы, отмену, лимиты и защиту API",
  "Playbook Engine routes conditional transitions via Expression DSL (success vs fallback/error & unmatched termination logged in agentJournal)": "Движок Playbook выбирает ветви по условиям и фиксирует завершение",
  "Playbook Engine executes bounded parallel fan_out with concurrency cap, branch artifact isolation, and deterministic aggregation": "Движок Playbook выполняет параллельные ветви с изоляцией результатов",
  "Playbook Validator and Engine block runaway/nested fan_out with blocked or partial outcome and escalate to Manager": "Валидатор блокирует бесконечные и вложенные параллельные ветви",
  "Playbook Engine cascades cancellation across all active parallel fan_out branches via OperationRegistry": "Движок Playbook отменяет все активные параллельные ветви",
  "P0: approval tickets reject legacy bypasses, forged/mismatched scope/resource/session, and 409 replays": "P0: билеты подтверждения блокируют подделку и повторное использование",
  "P0: execSystemCommandDirect strips secret env vars and terminates full process tree on abort": "P0: команда завершает дерево процессов и очищает секреты окружения",
  "One Core Construct (OCC): navigation migration, registry refs, path sandbox, Class C config/file/rollback, and GOD TTL": "One Core Construct проверяет миграцию, реестр, песочницу и GOD TTL",
  "Authority labels, OCC sidebar, pipeline/subagent provider resolution, OCC player scenarios, and live permission sync": "Метки полномочий, OCC и синхронизация разрешений работают согласованно",
  "Intelligence Library promotes both Ontology and Playbook Schema to Approved, and resolves every localPath offline": "Библиотека знаний одобряет схемы и проверяет локальные пути без сети",
  "Playbook Engine handles DecisionPoint / WaitPolicy (pause, resume, timeout race, revoke, cancel, and HTTP decision API)": "Playbook обрабатывает решения, паузы, тайм-ауты и отмену",
  "Playbook Validator & Engine enforce runtime schema_ref payload validation for inputs and expected_outputs": "Playbook проверяет данные входов и ожидаемых результатов по схемам",
  "Playbook Engine built-in execution executor enforces Control Layer guardrails and executes real project actions when authorized": "Playbook выполняет разрешённые действия через защитные механизмы",
  "Playbook Engine creates immutable Execution Snapshot and runs Dynamic Runtime Resolver with live privilege & project tool enforcement": "Playbook создаёт снимок запуска и проверяет полномочия инструментов",
  "Code Audit (playbook.code_audit) runs read-only analysis, verified test execution, false-positive filtering, and Reviewer sign-off": "Аудит кода выполняет безопасную проверку и фильтрует ложные ошибки",
  "Control Layer persists idempotency cache to disk across resets and instruments Decision Trace on provider chat and MCP": "Control Layer сохраняет ключи идемпотентности и журнал решений",
  "Model Router ranks providers honestly and External OpenAI API Gateway handles scoped keys, /v1/models, /v1/chat/completions fallback, SSE, audit, and revocation": "Маршрутизатор моделей и внешний API поддерживают резервирование и SSE",
  "General Agent edit_project_file applies targeted replacement and search_project_code avoids per-file read event spam": "Общий агент точечно изменяет файлы и не дублирует события чтения",
  "General Agent recovers final report when model emits pseudo tool call on maxToolRounds boundary": "Общий агент восстанавливает итоговый отчёт после псевдовызова инструмента",
  "Error Registry: navigation migration, chat error capture, schema bindings, subagent remediation, and system management": "Реестр ошибок проверяет миграцию, чат, схемы и управление агентами",
  "apiFetch buildSafeHeaders encodes non-ISO-8859-1 header values and server decodes them for diagnostics": "API-запросы кодируют заголовки, а сервер корректно их декодирует",
  "Error Registry: task executor model selection persists, routes live subagent, and links executionSessionId": "Реестр ошибок сохраняет выбор модели и связывает сессию агента",
  "Analytical architectural prompts skip file-write Verification Gate and infer plan mode cleanly": "Архитектурные запросы не запускают проверку записи файлов",
  "General Agent detects fabricated non-existent repository paths and retries with grounded project files": "Общий агент распознаёт выдуманные пути и повторяет поиск по репозиторию",
  "CenterAgentPane collapses agent actions by default and implements wheel-aware auto-scroll": "Панель агента сворачивает действия и учитывает прокрутку колёсиком",
  "shared contracts decouple server module-system and configurationManager from src/": "Общие контракты отделяют серверные модули от клиентской части",
  "built-in Notes and Browser modules register as connected while external modules remain non-executable": "Встроенные модули Notes и Browser подключены, внешние не исполняются",
  "uiRegistry resolves registered built-in pages cleanly without affecting unknown tabs": "Реестр интерфейса открывает встроенные страницы и сохраняет неизвестные вкладки",
  "module system isolates broken built-in modules, guards duplicate mounts, and preserves active modules": "Система модулей изолирует ошибки и сохраняет работающие модули",
  "built-in modules HTTP API handles lifecycle enable/disable, 503 route gate, config revision/schema, and Designer isolation": "API модулей управляет жизненным циклом и изолирует Designer",
  "module dependency checks block disabling depended-upon module and non-active dependency enablement": "Проверка зависимостей запрещает отключение нужных модулей",
  "built-in core services enforce module storage confinement, symlink rejection, and SSRF protection": "Службы модулей ограничивают хранилище и защищают от SSRF",
  "built-in module tool adapter enforces permissions, PLAN/ACT guard, confirmation gate, timeout, audit, and General Agent execution": "Адаптер инструментов модулей проверяет права и подтверждение действий",
  "uiRegistry lifecycle filtering and Designer NavigationLayoutConfig preserve user customizations across module toggle": "Фильтрация модулей сохраняет пользовательские настройки навигации",
  "lifecycle coordinator isolates failed/pending-executor tools contributions and setModuleEnabledAndReload rolls back state on silent init failure": "Координатор модулей изолирует сбои и откатывает неудачный запуск",
  "pinned network lookup binds pre-validated IPs to sockets without duplicate DNS resolution and blocks rebinding": "Сетевой поиск закрепляет проверенный IP и блокирует DNS-подмену"
}));

  constructor() {
    super({ writableObjectMode: true });
    this.#useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
  }

  #c(code, text) {
    return this.#useColor ? `\x1b[${code}m${text}\x1b[0m` : text;
  }

  #printTableHeader() {
    if (this.#tablePrinted) return;
    this.#tablePrinted = true;

    this.push('\n');
    this.push(border('┌', '┬', '┐'));
    this.push(
      `│ ${pad('№', 3)} │ ${pad('Тест', NAME_WIDTH)} │ ${pad('Статус', STATUS_WIDTH)} │ ${pad('Время', DURATION_WIDTH)} │\n`,
    );
    this.push(border('├', '┼', '┤'));
  }

  #printTestRow(num, name, status, duration) {
    this.#printTableHeader();

    const statusColor = status === 'PASS'
      ? '32'
      : status === 'CANCEL'
        ? '33'
        : '36';
    const displayName = this.#testNames.get(name) ?? `Проверка: ${name}`;
    const numberText = pad(formatTestNumber(num), 3);
    const nameText = pad(fitText(displayName, NAME_WIDTH), NAME_WIDTH);
    const statusText = pad(status, STATUS_WIDTH);
    const durationText = pad(duration, DURATION_WIDTH);

    if (status === 'FAIL') {
      this.push(this.#c('31', `│ ${numberText} │ ${nameText} │ ${statusText} │ ${durationText} │\n`));
      return;
    }

    this.push(
      `│ ${numberText} │ ${nameText} │ ${this.#c(statusColor, statusText)} │ ${durationText} │\n`,
    );
  }
  #takeActiveTest(name) {
    for (let i = this.#activeTests.length - 1; i >= 0; i -= 1) {
      if (this.#activeTests[i].name === name) {
        const [removed] = this.#activeTests.splice(i, 1);
        return removed;
      }
    }
    return null;
  }

  #pushSummary(data) {
    if (!data || this.#summaryPrinted) return;
    this.#summaryPrinted = true;

    const counts = data.counts ?? {};
    const tests = counts.tests ?? 0;
    const passed = counts.passed ?? 0;
    const failed = counts.failed ?? 0;
    const cancelled = counts.cancelled ?? 0;
    const skipped = counts.skipped ?? 0;
    const todo = counts.todo ?? 0;
    const duration = typeof data.duration_ms === 'number' && Number.isFinite(data.duration_ms)
      ? formatDuration(data.duration_ms)
      : '0.0 ms';

    if (this.#tablePrinted) {
      this.push(border('└', '┴', '┘'));
    }

    const summary = [
      `ИТОГО: ${tests}`,
      this.#c('32', `PASS: ${passed}`),
      failed > 0 ? this.#c('31', `FAIL: ${failed}`) : `FAIL: ${failed}`,
      `SKIP: ${skipped}`,
      `CANCEL: ${cancelled}`,
      `TODO: ${todo}`,
      `ВРЕМЯ: ${duration}`,
    ];
    this.push(`\n${summary.join('  │  ')}\n`);
    this.push(\`УПАВШИЕ ТЕСТЫ: \${this.#failedTestNumbers.length ? this.#failedTestNumbers.join(', ') : 'нет'}\\n\`);

    if (this.#failedTests.length) {
      const numberWidth = 5;
      const nameWidth = 48;
      const reasonWidth = 88;
      const line = (left, middle, right) =>
        \`\${left}\${'─'.repeat(numberWidth + 2)}\${middle}\${'─'.repeat(nameWidth + 2)}\${middle}\${'─'.repeat(reasonWidth + 2)}\${right}\\n\`;

      this.push('\\nПРИЧИНЫ ПАДЕНИЯ\\n');
      this.push(line('┌', '┬', '┐'));
      this.push(\`│ \${pad('№', numberWidth)} │ \${pad('Тест', nameWidth)} │ \${pad('Причина', reasonWidth)} │\\n\`);
      this.push(line('├', '┼', '┤'));

      for (let failureIndex = 0; failureIndex < this.#failedTests.length; failureIndex += 1) {
        const failure = this.#failedTests[failureIndex];
        const name = fitText(failure.name, nameWidth);
        const reasonLines = wrapText(failure.reason, reasonWidth);
        reasonLines.forEach((reason, index) => {
          this.push(\`│ \${pad(index === 0 ? failure.num : '', numberWidth)} │ \${pad(index === 0 ? name : '', nameWidth)} │ \${pad(reason, reasonWidth)} │\\n\`);
        });
        if (failureIndex < this.#failedTests.length - 1) this.push(line('├', '┼', '┤'));
      }

      this.push(line('└', '┴', '┘'));
    }

    this.push('\\n');

  }

  _transform(event, _encoding, callback) {
    try {
      switch (event.type) {
        case 'test:start': {
          const data = event.data ?? {};
          const nesting = typeof data.nesting === 'number' ? data.nesting : 0;
          if (nesting === 0) {
            this.#counter += 1;
            const name = data.name ?? `Unnamed test ${this.#counter}`;
            this.#activeTests.push({ num: this.#counter, name });
            const label = this.#testNames.get(name) ?? `Проверка: ${name}`;
            this.push(`▶ ${formatTestNumber(this.#counter)} | ${label}\n`);
          }
          break;
        }

        case 'test:pass': {
          const data = event.data ?? {};
          const nesting = typeof data.nesting === 'number' ? data.nesting : 0;
          if (nesting === 0 && data.details?.type !== 'suite') {
            const active = this.#takeActiveTest(data.name);
            const num = active ? active.num : ++this.#counter;
            const status = data.skip !== undefined ? 'SKIP' : data.todo !== undefined ? 'TODO' : 'PASS';
            this.#printTestRow(num, data.name, status, formatDuration(data.details?.duration_ms));
          } else if (data.details?.type === 'suite') {
            this.#takeActiveTest(data.name);
          }
          break;
        }

        case 'test:fail': {
          const data = event.data ?? {};
          const nesting = typeof data.nesting === 'number' ? data.nesting : 0;
          if (nesting === 0 && data.details?.type !== 'suite') {
            const active = this.#takeActiveTest(data.name);
            const num = active ? active.num : ++this.#counter;
            const failureType = data.details?.error?.failureType;
            const status = failureType === 'cancelledByParent' || failureType === 'testCancellation'
              ? 'CANCEL'
              : 'FAIL';
            this.#printTestRow(num, data.name, status, formatDuration(data.details?.duration_ms));
            if (status === 'FAIL') {
              this.#failedTestNumbers.push(formatTestNumber(num));
              this.#failedTests.push({
                num: formatTestNumber(num),
                name: this.#testNames.get(data.name) ?? data.name ?? \`Тест \${num}\`,
                reason: getFailureReason(data.details?.error),
              });
            }
          } else if (data.details?.type === 'suite') {
            this.#takeActiveTest(data.name);
          }
          break;
        }

        case 'test:diagnostic': {
          const message = event.data?.message;
          if (typeof message === 'string' && message.trim()) {
            this.push(`\n${message.trim()}\n`);
          }
          break;
        }

        case 'test:summary': {
          const data = event.data;
          if (data && data.file === undefined) {
            this.#pushSummary(data);
          } else if (data) {
            this.#lastFileSummary = data;
          }
          break;
        }

        default:
          break;
      }
      callback();
    } catch (err) {
      callback(err);
    }
  }

  _flush(callback) {
    if (!this.#summaryPrinted && this.#lastFileSummary) {
      this.#pushSummary(this.#lastFileSummary);
    }
    callback();
  }
}
