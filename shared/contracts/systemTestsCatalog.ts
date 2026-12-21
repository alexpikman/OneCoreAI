export type SystemTestCategoryId =
  | 'core-security'
  | 'agent-streaming'
  | 'projects-tools'
  | 'navigation-ui'
  | 'models-voice'
  | 'playbook-occ'
  | 'modules-config';

export interface SystemTestCategoryMeta {
  id: SystemTestCategoryId;
  label: string;
  description: string;
}

export interface SystemTestDescriptor {
  titleRu: string;
  descriptionRu: string;
  category: SystemTestCategoryId;
}

export interface SystemTestCatalogEntry extends SystemTestDescriptor {
  number: number;
  code: string;
  rawName: string;
  lineNumber: number;
}

export type SystemTestExecutionStatus =
  | 'idle'
  | 'queued'
  | 'running'
  | 'passed'
  | 'failed'
  | 'skipped'
  | 'cancelled';

export type SystemTestRunStatus = 'idle' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface SystemTestResultEntry {
  number: number;
  code: string;
  status: SystemTestExecutionStatus;
  durationMs: number | null;
  reason: string | null;
}

export interface SystemTestRunSnapshot {
  runId: string | null;
  status: SystemTestRunStatus;
  scope: 'all' | 'category' | 'selected';
  categoryId: SystemTestCategoryId | null;
  targetNumbers: number[];
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  totalExpected: number;
  completedCount: number;
  passedCount: number;
  failedCount: number;
  skippedCount: number;
  currentTestNumber: number | null;
  resultsByNumber: Record<number, SystemTestResultEntry>;
  error: string | null;
  logs: string[];
}

export const SYSTEM_TEST_CATEGORIES: readonly SystemTestCategoryMeta[] = [
  {
    id: 'core-security',
    label: 'Ядро, доступ и хранилище',
    description: 'Авторизация API, одноразовые тикеты подтверждения, шифрование секретов, изоляция путей и настройки.',
  },
  {
    id: 'agent-streaming',
    label: 'Агенты, потоки и восстановление',
    description: 'Потоковые ответы SSE, сборка вызовов инструментов, отмена, повторы, журнал и операции.',
  },
  {
    id: 'projects-tools',
    label: 'Проекты, файлы, Git и браузер',
    description: 'Файловые операции проектов, терминал, /undo, GitHub, SSH, MCP и безопасный браузер.',
  },
  {
    id: 'models-voice',
    label: 'Модели, токены и голос',
    description: 'Локальные GGUF, llama.cpp, Ollama, облачные провайдеры, контекст токенов и голосовой контур.',
  },
  {
    id: 'playbook-occ',
    label: 'Playbook, оркестрация и OCC',
    description: 'Схемы Playbook, графы переходов, субагенты, аудит кода, Control Layer и One Core Construct.',
  },
  {
    id: 'modules-config',
    label: 'Модули, реестры и конфигурация',
    description: 'Встроенные модули, зависимости, слои конфигурации, ревизии и откат.',
  },
  {
    id: 'navigation-ui',
    label: 'Навигация, структура и интерфейс',
    description: 'Маршрутизация вкладок, редактор структуры, видимость элементов и системные экраны.',
  },
];

export function formatSystemTestCode(num: number): string {
  return String(Math.max(0, Math.floor(num))).padStart(3, '0');
}

export const SYSTEM_TEST_DESCRIPTIONS: Record<string, SystemTestDescriptor> = {
  'diagnostic errors classify supported categories and preserve safe causal details': {
    titleRu: 'Диагностика ошибок определяет категории и сохраняет детали',
    descriptionRu: 'Проверяет классификацию сбоев по категориям и передачу безопасного описания причины без утечки внутренних данных.',
    category: 'core-security',
  },
  'agent journal marks stale running events interrupted during recovery': {
    titleRu: 'Журнал агента отмечает зависшие события прерванными',
    descriptionRu: 'Проверяет, что после перезапуска незавершённые записи журнала переводятся в статус interrupted.',
    category: 'agent-streaming',
  },
  'external research library validates URLs and remains isolated from approved runtime knowledge': {
    titleRu: 'Внешняя библиотека проверяет URL и изолирует знания',
    descriptionRu: 'Проверяет фильтрацию ссылок и строгое разделение внешних материалов от одобренных регламентов ядра.',
    category: 'core-security',
  },
  'agent journal accepts structured trace metadata while retaining ordinary events': {
    titleRu: 'Журнал агента сохраняет метаданные трассировки и обычные события',
    descriptionRu: 'Проверяет совместимость новых полей trace/correlation с обычными событиями журнала без потерь.',
    category: 'agent-streaming',
  },
  'general agent journal traces provider credentials and HTTP responses without secrets': {
    titleRu: 'Трассировка агента фиксирует авторизацию и ответы провайдера без секретов',
    descriptionRu: 'Проверяет цепочку разрешения профиля и учётных данных провайдера, HTTP-запрос и ответ, а также отсутствие утечки секретов.',
    category: 'agent-streaming',
  },
  'GGUF model directory follows the active profile and expands user paths': {
    titleRu: 'Каталог GGUF-моделей учитывает профиль и раскрывает пути',
    descriptionRu: 'Проверяет корректное раскрытие пользовательских путей (~ и переменные окружения) для хранения моделей.',
    category: 'models-voice',
  },
  'fresh application data defaults to a DATA directory beside each project copy': {
    titleRu: 'Новые копии приложения создают DATA рядом с проектом',
    descriptionRu: 'Проверяет выбор локальной папки DATA по умолчанию для изолированного хранения настроек и истории.',
    category: 'core-security',
  },
  'module manifest validation accepts safe declarations and rejects unsafe paths and incompatible versions': {
    titleRu: 'Валидатор манифестов модулей проверяет пути и версии',
    descriptionRu: 'Проверяет допуск корректных описаний модулей и блокировку небезопасных путей или несовместимых версий.',
    category: 'modules-config',
  },
  'module contribution adapters enforce grants, namespace configuration, and keep code execution disabled': {
    titleRu: 'Адаптеры модулей проверяют права и запрещают запуск произвольного кода',
    descriptionRu: 'Проверяет разграничение пространств имён модулей и блокировку несанкционированного исполнения.',
    category: 'modules-config',
  },
  'module registry starts empty, blocks direct writes and duplicates, and never executes declared entry code': {
    titleRu: 'Реестр модулей защищён от дублей и прямой записи кода',
    descriptionRu: 'Проверяет инициализацию реестра модулей, защиту от дубликатов и запрет прямого исполнения entry-кода.',
    category: 'modules-config',
  },
  'modulesDir resolves from dataRoot and supports a per-directory override': {
    titleRu: 'Каталог модулей определяется от dataRoot и поддерживает переопределение',
    descriptionRu: 'Проверяет вычисление пути к папке модулей и работу пользовательского переопределения каталога.',
    category: 'modules-config',
  },
  'llama.cpp runtime builds an explicit loopback command and validates inference limits': {
    titleRu: 'Среда llama.cpp формирует локальную команду и проверяет лимиты',
    descriptionRu: 'Проверяет привязку llama-server к localhost и валидацию параметров инференса перед запуском.',
    category: 'models-voice',
  },
  'detectLlamaCppBinaryCapabilities distinguishes CUDA, Vulkan, and CPU binaries': {
    titleRu: 'Определение возможностей бинарника llama.cpp (CUDA, Vulkan, CPU)',
    descriptionRu: 'Проверяет распознавание бэкенда сборки llama-server по --list-devices и соседним DLL/библиотекам CUDA/Vulkan.',
    category: 'models-voice',
  },
  'validateLlamaCppBackendCompatibility checks both CUDA and Vulkan while allowing unknown builds': {
    titleRu: 'Проверка совместимости GPU backend (CUDA и Vulkan) перед запуском llama-server',
    descriptionRu: 'Проверяет симметричную блокировку несовместимых сборок CUDA/Vulkan и отсутствие ложных блокировок при неизвестном бэкенде.',
    category: 'models-voice',
  },
  'parseLlamaCppGpuTelemetry extracts backend, offloaded layers, VRAM, CPU fallback, and CUDA errors': {
    titleRu: 'Разбор телеметрии GPU llama-server (слои, VRAM, ошибки CUDA)',
    descriptionRu: 'Проверяет извлечение активного GPU-бэкенда, числа выгруженных слоёв, объёма VRAM и ошибок CUDA из логов запуска.',
    category: 'models-voice',
  },
  'LlamaServer request history persists token usage and runtime load snapshots': {
    titleRu: 'История LlamaServer сохраняет токены и снимки нагрузки',
    descriptionRu: 'Проверяет запись статистики токенов и состояния сервера при запросах к локальной модели.',
    category: 'models-voice',
  },
  'llama.cpp API reports stopped state and rejects start without an active GGUF model': {
    titleRu: 'API llama.cpp отслеживает статус и не запускается без модели GGUF',
    descriptionRu: 'Проверяет честный статус остановленного сервера и отказ запуска при отсутствии выбранной модели.',
    category: 'models-voice',
  },
  'local model library discovers valid GGUF files copied into the models directory': {
    titleRu: 'Библиотека моделей находит скопированные GGUF-файлы',
    descriptionRu: 'Проверяет сканирование каталога моделей и распознавание корректных файлов GGUF.',
    category: 'models-voice',
  },
  'Ollama warm-up uses the native API and keeps the selected model loaded': {
    titleRu: 'Прогрев Ollama использует штатный API и удерживает модель в памяти',
    descriptionRu: 'Проверяет запрос прогрева к локальному Ollama API и корректную передачу параметра keep_alive.',
    category: 'models-voice',
  },
  'page-level navigation shares the primary catalog and resolves active destinations': {
    titleRu: 'Навигация страниц использует общий каталог и открывает разделы',
    descriptionRu: 'Проверяет согласованность каталога групп/страниц и корректный выбор активной цели при переходе.',
    category: 'navigation-ui',
  },
  'navigation visibility catalog exactly matches rendered groups and destinations': {
    titleRu: 'Каталог видимости совпадает со всеми группами и пунктами меню',
    descriptionRu: 'Проверяет, что все группы и страницы навигации присутствуют в настройках видимости интерфейса.',
    category: 'navigation-ui',
  },
  'knowledge manager lists versioned documents and only exposes approved procedures': {
    titleRu: 'Менеджер знаний хранит версии и выдаёт только одобренные регламенты',
    descriptionRu: 'Проверяет версионирование документов и защиту от попадания черновиков в рабочее исполнение.',
    category: 'playbook-occ',
  },
  'recovered team roles and procedures are available to the knowledge runtime': {
    titleRu: 'Восстановленные роли и процедуры доступны среде знаний',
    descriptionRu: 'Проверяет доступность базовых ролей команды и утверждённых процедур для агентов.',
    category: 'playbook-occ',
  },
  'operation cancellation propagates to children without cancelling siblings': {
    titleRu: 'Отмена операции передаётся дочерним задачам без влияния на соседние',
    descriptionRu: 'Проверяет дерево отмены в OperationRegistry: дочерние задачи прерываются, а параллельные ветки сохраняются.',
    category: 'agent-streaming',
  },
  'operation registry recovers interrupted operations without replaying them': {
    titleRu: 'Реестр операций восстанавливает прерванные задачи без повторного запуска',
    descriptionRu: 'Проверяет безопасное восстановление состояния после сбоя без нежелательного повторного исполнения.',
    category: 'agent-streaming',
  },
  'agent journal flush persists the latest version of an updated event': {
    titleRu: 'Сброс журнала агента сохраняет актуальную версию события',
    descriptionRu: 'Проверяет атомарную запись обновлённых событий журнала агента на диск без потери правок.',
    category: 'agent-streaming',
  },
  'agent journal events inherit the active operation context': {
    titleRu: 'События журнала автоматически наследуют контекст активной операции',
    descriptionRu: 'Проверяет автоматическую привязку operationId и метаданных операции к новым записям журнала.',
    category: 'agent-streaming',
  },
  'ONECORE_HOME overrides the default application data directory': {
    titleRu: 'Переменная ONECORE_HOME переопределяет папку данных приложения',
    descriptionRu: 'Проверяет изоляцию пользовательских данных при явном указании каталога через ONECORE_HOME.',
    category: 'core-security',
  },
  'portable structure files remain project-scoped with external user storage configured': {
    titleRu: 'Файлы структуры остаются привязанными к проекту при внешнем хранилище',
    descriptionRu: 'Проверяет сохранение переносимых настроек структуры проекта независимо от внешнего профиля данных.',
    category: 'modules-config',
  },
  'global structure configuration exports, imports from a second project copy, and rolls back on export failure': {
    titleRu: 'Экспорт/импорт конфигурации структуры работает и откатывается при сбое',
    descriptionRu: 'Проверяет перенос глобальной структуры между копиями проекта и безопасный откат при ошибке записи.',
    category: 'modules-config',
  },
  'personal notes API creates, updates, persists and deletes notes': {
    titleRu: 'API заметок создаёт, редактирует, сохраняет и удаляет записи',
    descriptionRu: 'Проверяет полный жизненный цикл заметок через локальный HTTP API и хранение на диске.',
    category: 'projects-tools',
  },
  'global tasks endpoint aggregates project tasks with project identity': {
    titleRu: 'Общий эндпоинт задач объединяет задачи всех проектов с их идентификаторами',
    descriptionRu: 'Проверяет агрегацию списка задач из подключённых проектов с указанием проекта-источника.',
    category: 'projects-tools',
  },
  'model and project side effects reject requests without explicit approval': {
    titleRu: 'Опасные операции с моделями и проектами отклоняются без подтверждения',
    descriptionRu: 'Проверяет защиту критических маршрутов API: без одноразового тикета подтверждения возвращается отказ.',
    category: 'core-security',
  },
  'local API requires a bearer session for protected endpoints': {
    titleRu: 'Локальный API требует токен сессии Bearer для защищённых маршрутов',
    descriptionRu: 'Проверяет отклонение неавторизованных запросов к закрытым эндпоинтам приложения.',
    category: 'core-security',
  },
  'browser development session bootstrap is disabled by default': {
    titleRu: 'Автовыдача браузерной сессии разработки отключена по умолчанию',
    descriptionRu: 'Проверяет, что без явного разрешения сервер не выдаёт автоматический токен браузеру.',
    category: 'core-security',
  },
  'browser development session bootstrap can be explicitly disabled': {
    titleRu: 'Выдачу браузерной dev-сессии можно принудительно отключить',
    descriptionRu: 'Проверяет уважение флага отключения dev-bootstrap даже в режиме разработки.',
    category: 'core-security',
  },
  'browser development session bootstrap cannot be enabled in production': {
    titleRu: 'В production-режиме браузерная dev-сессия заблокирована',
    descriptionRu: 'Проверяет жёсткий запрет выдачи тестовой браузерной сессии при работе в production.',
    category: 'core-security',
  },
  'local API accepts only the native configured token when one is set': {
    titleRu: 'Локальный API принимает только заданный системный токен',
    descriptionRu: 'Проверяет сверку Bearer-токена с настроенным нативным секретом и отклонение поддельных токенов.',
    category: 'core-security',
  },
  'fresh fallback vault stores secrets with versioned scrypt metadata': {
    titleRu: 'Резервное хранилище шифрует секреты с версионируемым scrypt',
    descriptionRu: 'Проверяет надёжное шифрование ключей и паролей в локальном vault с сохранением параметров KDF.',
    category: 'core-security',
  },
  'corrupt fallback vault is not silently replaced during secret writes': {
    titleRu: 'Повреждённое хранилище секретов не перезаписывается втихую',
    descriptionRu: 'Проверяет защиту от случайной потери секретов при повреждении файла vault.',
    category: 'core-security',
  },
  'project terminal permission UI uses the backend identifier and normalizes the legacy alias': {
    titleRu: 'Права терминала проекта используют актуальный ID и миграцию старого алиаса',
    descriptionRu: 'Проверяет согласованность идентификатора разрешения project.terminal между UI и сервером.',
    category: 'core-security',
  },
  'side-effect permission approval requires an explicit affirmative decision': {
    titleRu: 'Подтверждение побочных действий требует явного положительного ответа',
    descriptionRu: 'Проверяет, что отказ, отмена или закрытие окна не подтверждают выполнение опасного действия.',
    category: 'core-security',
  },
  'local API rejects untrusted browser origins': {
    titleRu: 'Локальный API блокирует запросы с недоверенных Origin',
    descriptionRu: 'Проверяет защиту от CSRF и межсайтовых запросов с посторонних веб-страниц.',
    category: 'core-security',
  },
  'verification gate checks persisted file bytes, deletion, and command outcomes': {
    titleRu: 'Проверка результата подтверждает реальную запись, удаление и итог команд',
    descriptionRu: 'Проверяет Verification Gate: агент не может отчитаться об успехе без фактического результата на диске.',
    category: 'agent-streaming',
  },
  'project path resolution rejects traversal and symbolic-link escapes': {
    titleRu: 'Контроль путей проекта блокирует выход наружу и обход через симлинки',
    descriptionRu: 'Проверяет защиту песочницы проекта от ../ и символических ссылок, ведущих за пределы корня.',
    category: 'projects-tools',
  },
  'agent router distinguishes chat from browser, project, and terminal work': {
    titleRu: 'Маршрутизатор агента различает чат, браузер, проект и терминал',
    descriptionRu: 'Проверяет корректную классификацию пользовательского запроса по нужному контуру исполнения.',
    category: 'agent-streaming',
  },
  'settings can be saved and loaded from the local settings store': {
    titleRu: 'Настройки приложения сохраняются и восстанавливаются с диска',
    descriptionRu: 'Проверяет персистентность настроек конфигурации в локальном хранилище.',
    category: 'core-security',
  },
  'SystemConfig unlimited switches are independent and preserve their numeric values': {
    titleRu: 'Переключатели безлимита SystemConfig независимы и сохраняют числа',
    descriptionRu: 'Проверяет, что включение безлимитного режима по одному параметру не сбрасывает числовое значение и соседние флаги.',
    category: 'modules-config',
  },
  'SystemConfig supports global unlimited toggle across all limits and subsystem enforcement': {
    titleRu: 'Глобальный безлимитный режим применяется ко всем лимитам подсистем',
    descriptionRu: 'Проверяет работу единого переключателя снятия ограничений и соблюдение лимитов в рантайме.',
    category: 'modules-config',
  },
  'agent documentation diagnostics repair formatting but leave metadata problems untouched': {
    titleRu: 'Диагностика документации чинит форматирование без искажения метаданных',
    descriptionRu: 'Проверяет аккуратное восстановление разметки документации с сохранением исходных метаданных.',
    category: 'playbook-occ',
  },
  'agent tools registry surfaces duplicate knowledge IDs instead of returning an empty catalog': {
    titleRu: 'Реестр инструментов выявляет дубли ID знаний вместо молчаливого пустого списка',
    descriptionRu: 'Проверяет диагностику конфликтующих идентификаторов в базе знаний.',
    category: 'playbook-occ',
  },
  'knowledge document lookup errors distinguish document IDs from repository paths': {
    titleRu: 'Ошибки поиска документа различают ID документа и путь в репозитории',
    descriptionRu: 'Проверяет точность сообщений диагностики при обращении к отсутствующим документам знаний.',
    category: 'playbook-occ',
  },
  'chat sessions are persisted and restored independently from application settings': {
    titleRu: 'Сессии чата сохраняются и восстанавливаются отдельно от общих настроек',
    descriptionRu: 'Проверяет раздельное хранение переписок и системных настроек без взаимного затирания.',
    category: 'agent-streaming',
  },
  'switching projects restores each project chat and new chats inherit the active project': {
    titleRu: 'Смена проекта восстанавливает его историю чата и привязывает новые чаты',
    descriptionRu: 'Проверяет корректное переключение контекста чата при выборе другого рабочего проекта.',
    category: 'projects-tools',
  },
  'OpenAI-compatible cloud chat forwards conversation history and auth to the provider': {
    titleRu: 'Облачный чат передаёт историю диалога и авторизацию OpenAI-совместимому API',
    descriptionRu: 'Проверяет формирование заголовков авторизации и сообщений диалога при обращении к облачным провайдерам.',
    category: 'models-voice',
  },
  'provider chat retries rate-limited models within the same provider and reports the fallback model': {
    titleRu: 'Чат переключается на резервную модель при rate-limit и сообщает об этом',
    descriptionRu: 'Проверяет автоматический повтор и fallback модели внутри провайдера при HTTP 429.',
    category: 'models-voice',
  },
  'provider chat does not retry OpenRouter free models after the shared daily quota is exhausted': {
    titleRu: 'Бесплатные модели OpenRouter не повторяются после исчерпания суточной квоты',
    descriptionRu: 'Проверяет предотвращение бесконечных ретраев при исчерпанном дневном лимите OpenRouter.',
    category: 'models-voice',
  },
  'general agent streams project replies and reconstructs fragmented tool calls': {
    titleRu: 'Общий агент ведёт стриминг и собирает фрагментированные вызовы инструментов',
    descriptionRu: 'Проверяет потоковую сборку JSON-аргументов tool_calls, пришедших частями в чанках SSE.',
    category: 'agent-streaming',
  },
  'general agent executes real read-only project tools and returns their results to the model': {
    titleRu: 'Общий агент запускает реальные инструменты чтения проекта и передаёт результат модели',
    descriptionRu: 'Проверяет многораундовый цикл: вызов инструмента чтения, выполнение на диске и продолжение ответа модели.',
    category: 'agent-streaming',
  },
  'general agent rejects pseudo tool calls and retries with verified file context': {
    titleRu: 'Общий агент отклоняет псевдовызовы инструментов и повторяет запрос с реальным контекстом',
    descriptionRu: 'Проверяет защиту от текстовой имитации инструментов моделью с повторным запросом.',
    category: 'agent-streaming',
  },
  'general agent retries unsupported claims of background analysis and waiting': {
    titleRu: 'Общий агент пресекает ложные обещания «фонового анализа» и «ожидания»',
    descriptionRu: 'Проверяет обнаружение неподтверждённых заявлений о фоновой работе и принудительный повтор с выполнением.',
    category: 'agent-streaming',
  },
  'streaming provider requests are aborted when the client disconnects': {
    titleRu: 'Потоковый запрос к провайдеру прерывается при отключении клиента',
    descriptionRu: 'Проверяет проброс AbortSignal от закрытого клиентского запроса до исходящего запроса модели.',
    category: 'agent-streaming',
  },
  'model capability probe separates self-reported abilities from application tools': {
    titleRu: 'Проверка возможностей модели отделяет её заявления от инструментов приложения',
    descriptionRu: 'Проверяет честную диагностику поддерживаемых функций модели без путаницы с инструментами OneCoreAI.',
    category: 'models-voice',
  },
  'live system map and external reference API keep runtime knowledge isolated': {
    titleRu: 'Живая карта системы и внешний справочник не смешивают внутренние знания',
    descriptionRu: 'Проверяет эндпоинты карты системы и изоляцию внешних справочных данных.',
    category: 'playbook-occ',
  },
  '1. Real hardware detection & 3-tier recommendation logic': {
    titleRu: 'Определение оборудования и трёхуровневые рекомендации моделей',
    descriptionRu: 'Проверяет анализ CPU/GPU/RAM/диска и подбор подходящих уровней локальных моделей.',
    category: 'models-voice',
  },
  '2. Local desktop origins can access the API without opening it to remote origins': {
    titleRu: 'Допуск локальных desktop-источников (Tauri) с блокировкой удалённых',
    descriptionRu: 'Проверяет политику Origin для локальной оболочки и отклонение внешних доменов.',
    category: 'core-security',
  },
  '2a. Browser tools only accept public HTTPS pages': {
    titleRu: 'Инструменты браузера открывают только публичные HTTPS-страницы',
    descriptionRu: 'Проверяет защиту от SSRF: блокировку локальных IP, file:// и незащищённых адресов.',
    category: 'projects-tools',
  },
  '3. Real streaming download, pause, HTTP Range resume, SHA256 verify, corrupt block, and disk delete': {
    titleRu: 'Загрузка моделей: пауза, докачка Range, проверка SHA256 и удаление',
    descriptionRu: 'Проверяет реальную потоковую загрузку файла с поддержкой возобновления, контрольной суммы и очистки диска.',
    category: 'models-voice',
  },
  '4. Mandatory folder validation, real command execution, action log, /undo, and non-destructive project delete': {
    titleRu: 'Проекты: проверка папки, команды терминала, журнал, /undo и безопасное удаление',
    descriptionRu: 'Проверяет подключение локальной папки, запуск команд, откат правок и удаление проекта без стирания файлов на диске.',
    category: 'projects-tools',
  },
  '5. Real error handling for SSH / GitHub / Ollama without simulation': {
    titleRu: 'Честная обработка реальных ошибок SSH, GitHub и Ollama без заглушек',
    descriptionRu: 'Проверяет возврат реальных диагностических ошибок при недоступных узлах или неверных параметрах.',
    category: 'projects-tools',
  },
  '6. Contract validator enforces agent-handoff.v1 and worker-result.v1 schemas strictly': {
    titleRu: 'Валидатор контрактов строго проверяет схемы передачи задач и результатов',
    descriptionRu: 'Проверяет JSON-схемы agent-handoff.v1 и worker-result.v1 и отклонение некорректных сообщений.',
    category: 'playbook-occ',
  },
  'file mutation verification permits recovery after a failed write when requested files were later written': {
    titleRu: 'Проверка записи допускает восстановление при успешной последующей записи файла',
    descriptionRu: 'Проверяет корректную оценку результата после повторной попытки записи файла агентом.',
    category: 'agent-streaming',
  },
  'team execution status follows Manager reconciliation when worker evidence is rejected': {
    titleRu: 'Статус командного запуска учитывает сверку менеджера при отказе работника',
    descriptionRu: 'Проверяет итоговый статус оркестрации при отклонении недостоверного отчёта субагента.',
    category: 'playbook-occ',
  },
  '7. Knowledge schemas, approved-only document isolation, and multi-agent team execution': {
    titleRu: 'Схемы знаний, изоляция документов и многоагентное командное выполнение',
    descriptionRu: 'Проверяет взаимодействие одобренной базы знаний с командным оркестратором.',
    category: 'playbook-occ',
  },
  '8. Live HTTP MCP server inspector requires approval and discovers real JSON-RPC tools': {
    titleRu: 'Инспектор MCP требует подтверждение и находит реальные JSON-RPC инструменты',
    descriptionRu: 'Проверяет подключение к живому тестовому MCP-серверу, тикет подтверждения и получение списка tools.',
    category: 'projects-tools',
  },
  '9. ModelHubView supports project memory installation and writes GGUF model specs to project MEMORY.md': {
    titleRu: 'ModelHub сохраняет спецификации GGUF-моделей в MEMORY.md проекта',
    descriptionRu: 'Проверяет установку профиля памяти проекта и запись характеристик модели.',
    category: 'models-voice',
  },
  '10. SecurityPage deduplicates duplicate subagent/role provider copies and renders collapsed-by-default groups': {
    titleRu: 'Страница безопасности убирает дубли провайдеров и сворачивает группы по умолчанию',
    descriptionRu: 'Проверяет дедупликацию ключей провайдеров в интерфейсе безопасности.',
    category: 'core-security',
  },
  '11. GitHub repository sync checks diffs, pulls updates, pushes changes, and enforces approval & validation': {
    titleRu: 'Синхронизация GitHub проверяет diff, pull, push и требует подтверждение',
    descriptionRu: 'Проверяет операции синхронизации репозитория GitHub, валидацию путей и тикеты подтверждения.',
    category: 'projects-tools',
  },
  'configuration layers merge objects, replace arrays and preserve lower layers': {
    titleRu: 'Слои конфигурации объединяют объекты и сохраняют базовые значения',
    descriptionRu: 'Проверяет корректное наложение слоёв конфигурации (дефолт → глобальный → проектный).',
    category: 'modules-config',
  },
  'configuration layer merge rejects prototype-pollution keys': {
    titleRu: 'Слияние конфигурации блокирует ключи prototype pollution',
    descriptionRu: 'Проверяет защиту от __proto__, constructor и prototype при объединении объектов.',
    category: 'core-security',
  },
  'configuration storage rejects secret-bearing property names': {
    titleRu: 'Хранилище конфигурации отклоняет поля с секретными именами',
    descriptionRu: 'Проверяет, что пароли, токены и ключи не могут попасть в обычную JSON-конфигурацию.',
    category: 'core-security',
  },
  'configuration dependency analysis accepts a valid hierarchy': {
    titleRu: 'Анализ зависимостей конфигурации принимает корректную иерархию',
    descriptionRu: 'Проверяет валидацию связей между блоками и разделами конфигурации.',
    category: 'modules-config',
  },
  'configuration dependency analysis blocks missing and disabled dependencies': {
    titleRu: 'Анализ зависимостей блокирует отсутствующие и отключённые связи',
    descriptionRu: 'Проверяет выявление сломанных или выключенных зависимостей до сохранения конфигурации.',
    category: 'modules-config',
  },
  'configuration dependency analysis detects dependency, parent and compatibility cycles': {
    titleRu: 'Анализ зависимостей обнаруживает циклические ссылки',
    descriptionRu: 'Проверяет поиск циклов в родительских связях, зависимостях и правилах совместимости.',
    category: 'modules-config',
  },
  'configuration documents enforce schema version, revision, scope and JSON-safe values': {
    titleRu: 'Документы конфигурации проверяют версию схемы, ревизию, область и JSON',
    descriptionRu: 'Проверяет строгий контракт документа конфигурации перед валидацией и сохранением.',
    category: 'modules-config',
  },
  'configuration drafts are isolated, retain base revision and do not apply changes': {
    titleRu: 'Черновики конфигурации изолированы и не применяются автоматически',
    descriptionRu: 'Проверяет работу черновиков с фиксацией базовой ревизии без изменения рабочего состояния.',
    category: 'modules-config',
  },
  'configuration documents reject cyclic object graphs before cloning': {
    titleRu: 'Документы конфигурации отклоняют циклические ссылки объектов',
    descriptionRu: 'Проверяет защиту клонирования конфигурации от бесконечной рекурсии.',
    category: 'modules-config',
  },
  'configuration manager applies revisions, rejects stale drafts and restores history safely': {
    titleRu: 'Менеджер конфигурации применяет ревизии, отклоняет устаревшие черновики и откатывает историю',
    descriptionRu: 'Проверяет оптимистичную блокировку версий конфигурации и безопасный возврат к прошлым ревизиям.',
    category: 'modules-config',
  },
  'configuration manager serializes concurrent applies against the same base revision': {
    titleRu: 'Менеджер конфигурации сериализует параллельные сохранения одной ревизии',
    descriptionRu: 'Проверяет отсутствие гонок при одновременном сохранении изменений конфигурации.',
    category: 'modules-config',
  },
  'Designer configuration API requires approval and exposes revision history and restore': {
    titleRu: 'API конфигурации Designer требует подтверждение и поддерживает историю и откат',
    descriptionRu: 'Проверяет защиту эндпоинтов изменения конфигурации, журнал версий и восстановление.',
    category: 'modules-config',
  },
  'Designer creates a scoped desktop session without a pairing code': {
    titleRu: 'Designer создаёт локальную desktop-сессию без кода сопряжения',
    descriptionRu: 'Проверяет безопасную выдачу ограниченной сессии для встроенного редактора.',
    category: 'core-security',
  },
  'configuration validation rejects excessively deep JSON structures': {
    titleRu: 'Валидация конфигурации ограничивает чрезмерную глубину JSON',
    descriptionRu: 'Проверяет защиту от переполнения стека и слишком глубоких вложенных объектов.',
    category: 'core-security',
  },
  'built-in component registry maps every existing navigation item and protects composite pages': {
    titleRu: 'Реестр компонентов связывает все пункты навигации и защищает составные страницы',
    descriptionRu: 'Проверяет полноту регистрации встроенных страниц и их защитные флаги.',
    category: 'navigation-ui',
  },
  'navigation layout schema permits safe reordering and grouping without changing page targets': {
    titleRu: 'Схема навигации разрешает перестановку и группировку без подмены целей',
    descriptionRu: 'Проверяет допустимые пользовательские перестановки разделов и элементов меню.',
    category: 'navigation-ui',
  },
  'navigation layout schema rejects missing, duplicate, unknown and remapped items': {
    titleRu: 'Схема навигации отклоняет дубли, неизвестные и подменённые пункты',
    descriptionRu: 'Проверяет целостность структуры меню и блокировку некорректных макетов.',
    category: 'navigation-ui',
  },
  'global configuration sync migrates newly required navigation items and persists the migrated revision': {
    titleRu: 'Синхронизация конфигурации переносит новые обязательные пункты навигации',
    descriptionRu: 'Проверяет миграцию устаревшей глобальной конфигурации, сохранение новых обязательных пунктов и перенос пользовательской видимости.',
    category: 'modules-config',
  },
  'configuration manager refuses to persist invalid appearance tokens': {
    titleRu: 'Менеджер конфигурации не сохраняет некорректные параметры темы оформления',
    descriptionRu: 'Проверяет отказ записи невалидных токенов внешнего вида.',
    category: 'modules-config',
  },
  'configuration manager refuses to persist an invalid navigation layout': {
    titleRu: 'Менеджер конфигурации не сохраняет сломанную структуру навигации',
    descriptionRu: 'Проверяет отказ записи макета меню, не прошедшего валидацию.',
    category: 'modules-config',
  },
  'active navigation group follows renamed and rearranged layout groups': {
    titleRu: 'Активная группа навигации корректно определяется после переименования и перестановки',
    descriptionRu: 'Проверяет работу подсветки текущей группы при пользовательских изменениях меню.',
    category: 'navigation-ui',
  },
  'page subnavigation resolves duplicate group labels by stable group ID': {
    titleRu: 'Поднавигация различает группы с одинаковым названием по стабильному ID',
    descriptionRu: 'Проверяет привязку ленты подразделов к неизменяемому идентификатору группы.',
    category: 'navigation-ui',
  },
  'active navigation group follows the immutable GitHub and SSH target IDs after groups split': {
    titleRu: 'Активная группа учитывает неизменяемые ID целей GitHub и SSH после разделения',
    descriptionRu: 'Проверяет корректность выделения пунктов Remote connection / SSH при разных разделах.',
    category: 'navigation-ui',
  },
  'filterDisabledModuleNavigationGroups preserves empty custom sections when modules are disabled': {
    titleRu: 'Фильтрация отключённых модулей сохраняет пользовательские секции',
    descriptionRu: 'Проверяет, что отключение модуля скрывает только его страницы и не разрушает пользовательские разделы.',
    category: 'navigation-ui',
  },
  'menu editor 4-level layout, protected item moves, block portability validation and revision restore work through Configuration Engine': {
    titleRu: 'Редактор структуры, перенос блоков, переносимость и откат работают через Configuration Engine',
    descriptionRu: 'Проверяет 4-уровневую конфигурацию макета, защиту системных элементов и восстановление ревизий.',
    category: 'navigation-ui',
  },
  'appearance tokens validate typography, geometry, opacity and both color schemes': {
    titleRu: 'Токены оформления проверяют типографику, геометрию, прозрачность и обе темы',
    descriptionRu: 'Проверяет строгую валидацию параметров светлой и тёмной цветовых схем.',
    category: 'modules-config',
  },
  'appearance stylesheet emits validated Tailwind theme variables for light and dark modes': {
    titleRu: 'Генератор стилей формирует проверенные CSS-переменные для обеих тем',
    descriptionRu: 'Проверяет корректную генерацию таблицы стилей оформления без инъекций.',
    category: 'modules-config',
  },
  'dashboard card editing preserves registered blocks and immutable section bindings': {
    titleRu: 'Редактирование карточек дашборда сохраняет привязки разделов',
    descriptionRu: 'Проверяет целостность карточек главной панели и защиту обязательных блоков.',
    category: 'navigation-ui',
  },
  'dashboard layout validation protects required runtime sections and grid geometry': {
    titleRu: 'Валидация дашборда защищает обязательные секции и сетку',
    descriptionRu: 'Проверяет допустимые размеры, расположение и обязательное наличие системных карточек.',
    category: 'navigation-ui',
  },
  'Stage 2: Dispatcher task files and excerpts reach the Worker handoff': {
    titleRu: 'Диспетчер передаёт файлы и фрагменты контекста рабочему агенту',
    descriptionRu: 'Проверяет передачу выдержек и списка файлов при делегировании задачи субагенту.',
    category: 'playbook-occ',
  },
  'Stage 2: Worker evidence is isolated and cannot reuse another Worker or parent reads': {
    titleRu: 'Доказательства чтения рабочего агента изолированы от других исполнителей',
    descriptionRu: 'Проверяет, что субагент не может ссылаться на чужие чтения файлов без собственного чтения.',
    category: 'playbook-occ',
  },
  'Stage 4.1: provisioned Worker context is bounded and does not count as Worker read evidence': {
    titleRu: 'Выданный контекст ограничен по размеру и не засчитывается как чтение работника',
    descriptionRu: 'Проверяет лимитирование переданного контекста и честный учёт фактически прочитанных файлов.',
    category: 'playbook-occ',
  },
  'Stage 5: fragment deduplication uses contentHash and refreshes changed file content': {
    titleRu: 'Дедупликация фрагментов по хэшу обновляет изменившиеся файлы',
    descriptionRu: 'Проверяет обновление фрагментов в контексте, если содержимое файла изменилось на диске.',
    category: 'playbook-occ',
  },
  'Stage 5: needs_more_context permits exactly two retries per taskId': {
    titleRu: 'Запрос дополнительного контекста допускает ровно две повторные попытки',
    descriptionRu: 'Проверяет ограничение числа дозапросов контекста на одну задачу во избежание зацикливания.',
    category: 'playbook-occ',
  },
  'Stage 5: cancelling one child operation does not cancel its parent or sibling': {
    titleRu: 'Отмена одного субагента не прерывает родителя и параллельные ветки',
    descriptionRu: 'Проверяет точечную изоляцию отмены дочерней операции оркестратора.',
    category: 'playbook-occ',
  },
  'Stage 5: file reads report missing paths, reject traversal and validate line bounds': {
    titleRu: 'Чтение файлов сообщает об отсутствии пути, блокирует traversal и проверяет строки',
    descriptionRu: 'Проверяет обработку граничных условий и ошибок при чтении диапазонов строк.',
    category: 'projects-tools',
  },
  'Project folders: information roots are readable and remain read-only': {
    titleRu: 'Информационные папки проекта доступны для чтения и защищены от записи',
    descriptionRu: 'Проверяет подключение дополнительных справочных папок в режиме только для чтения.',
    category: 'projects-tools',
  },
  'Project file listing and search scan beyond the former 2000-file ceiling': {
    titleRu: 'Список файлов и поиск по проекту сканируют более 2000 файлов',
    descriptionRu: 'Проверяет снятие прежнего потолка в 2000 файлов при индексации крупных проектов.',
    category: 'projects-tools',
  },
  'Stage 6: v1 public contracts validate without orchestration-internal fields': {
    titleRu: 'Публичные контракты v1 проходят проверку без внутренних служебных полей',
    descriptionRu: 'Проверяет чистоту публичных схем обмена данными между агентами.',
    category: 'playbook-occ',
  },
  'tools registry exposes all system tools with subagent links, (SYS) single-subagent flags, and verified doc/entity schemas': {
    titleRu: 'Реестр инструментов раскрывает системные инструменты, связи с агентами и схемы',
    descriptionRu: 'Проверяет полноту метаданных всех встроенных инструментов и их привязок к документации.',
    category: 'playbook-occ',
  },
  'GET /api/system-graph scans repo docs, routes, Tauri IPC, macro layers, dead-ends, and verified bindings': {
    titleRu: 'Карта системы сканирует документацию, маршруты, IPC и связи репозитория',
    descriptionRu: 'Проверяет работу живого графа архитектуры и выявление разрывов связей.',
    category: 'playbook-occ',
  },
  'GET /api/system-graph/document reads allowed repo docs and blocks traversal or sensitive files': {
    titleRu: 'API чтения документов карты системы разрешает документацию и блокирует секреты',
    descriptionRu: 'Проверяет белый список разрешённых документов и защиту от чтения секретов и ../ путей.',
    category: 'core-security',
  },
  'agentRouter routes direct file-name and path open/read prompts to project without requiring the word file': {
    titleRu: 'Маршрутизатор открывает файлы по имени и пути без ключевого слова «файл»',
    descriptionRu: 'Проверяет распознавание прямых путей и имён файлов в запросах пользователя.',
    category: 'agent-streaming',
  },
  'General Agent GOD mode opens normalized ./ files, creates & delegates to custom subagents, and pauses crash-risk actions until confirmed': {
    titleRu: 'Режим EXPERT открывает файлы, делегирует субагентам и ставит опасные действия на паузу',
    descriptionRu: 'Проверяет нормализацию путей, создание кастомного субагента и стоп-контроль опасных операций.',
    category: 'agent-streaming',
  },
  'Profi requires 3-stage verification with exact control phrase, unlocks unrestricted host file read without project, and restores guard on deactivate': {
    titleRu: 'Режим PROFI требует 3-этапное подтверждение и возвращает защиту при отключении',
    descriptionRu: 'Проверяет ввод контрольной фразы, снятие ограничений в PROFI и восстановление барьеров после выхода.',
    category: 'core-security',
  },
  'Verification Gate distinguishes missing write attempts from failed writes': {
    titleRu: 'Verification Gate различает отсутствие попытки записи и неудачную запись',
    descriptionRu: 'Проверяет, что диагностика отдельно сообщает об отсутствии вызова инструмента записи и о неуспешной или неподтверждённой записи.',
    category: 'agent-streaming',
  },
  'General Agent rejects file-completion claims without matching verified writes': {
    titleRu: 'Общий агент отклоняет отчёт о записи файла без подтверждённого результата',
    descriptionRu: 'Проверяет блокировку голословных ответов о создании/изменении файлов без записи на диск.',
    category: 'agent-streaming',
  },
  'General Agent creates a file-writing subagent in Standard ACT mode and delegates real-time file creation on disk': {
    titleRu: 'Общий агент создаёт субагента в режиме ACT и делегирует реальную запись на диск',
    descriptionRu: 'Проверяет делегирование задачи создания файла субагенту с фактической проверкой записи.',
    category: 'agent-streaming',
  },
  'Permissions Library enforces perm-subagent-exec deny and perm-fs-write ask in Standard ACT mode': {
    titleRu: 'Библиотека разрешений применяет запрет запуска агентов и запрос на запись файлов',
    descriptionRu: 'Проверяет исполнение политик разрешений при работе в безопасном режиме.',
    category: 'core-security',
  },
  'Permissions Library rules and instruction conflict audit match runtime contract': {
    titleRu: 'Правила библиотеки разрешений и аудит конфликтов инструкций соответствуют контракту',
    descriptionRu: 'Проверяет уникальность правил INITIAL_PERMISSIONS, отсутствие конфликтов и пропуск проектных инструкций при useGeneralToolRuntime.',
    category: 'core-security',
  },
  'Token usage history API records agent runs, supports auto-compaction on exceed_context_size_error, and returns structured 400 when disabled': {
    titleRu: 'API истории токенов фиксирует запуски и поддерживает автосжатие контекста',
    descriptionRu: 'Проверяет учёт токенов, обработку ошибки переполнения контекста и корректный 400 при отключённом автосжатии.',
    category: 'models-voice',
  },
  'Token estimator, budget bounds, and exceed_context_size_error parser match runtime contract': {
    titleRu: 'Оценка токенов, границы бюджета и разбор ошибок переполнения контекста соответствуют контракту',
    descriptionRu: 'Проверяет нормализацию бюджета токенов, подсчёт токенов сообщений, парсер exceed_context_size_error и подбор contextSize.',
    category: 'models-voice',
  },
  'Voice navigation, component registry, and no-Windows-SAPI contract match architecture': {
    titleRu: 'Регистрация голосового раздела и отказ от Windows SAPI соблюдены',
    descriptionRu: 'Проверяет регистрацию страницы голоса и использование локальных движков вместо браузерного speechSynthesis.',
    category: 'models-voice',
  },
  'Voice API enforces auth, approval, SSRF guard, honest runtime probe, local model import/verify/delete, and vault secrets': {
    titleRu: 'Голосовой API проверяет авторизацию, SSRF, модели и хранение ключей в vault',
    descriptionRu: 'Проверяет защиту всех эндпоинтов голосовой подсистемы и импорт/удаление локальных моделей.',
    category: 'models-voice',
  },
  'Voice runtime checks, managed Voice Server lifecycle, and project auto-connect enforce security and honest readiness': {
    titleRu: 'Голосовой сервер проверяет готовность и безопасность при управлении и автоподключении',
    descriptionRu: 'Проверяет жизненный цикл управляемого голосового сервера и честные проверки доступности.',
    category: 'models-voice',
  },
  'Voice audit: deduplication by physical file, Piper/Kokoro engine isolation, /v1/audio/voices, install metadata, redirect hardening, and installed-only profiles': {
    titleRu: 'Аудит голоса: дедупликация файлов, изоляция Piper/Kokoro и жёсткие редиректы',
    descriptionRu: 'Проверяет изоляцию голосовых движков, список установленных голосов и безопасность загрузок.',
    category: 'models-voice',
  },
  'Playbook v1 Draft schema defines strict structure and rejects invalid contract combinations': {
    titleRu: 'Схема Playbook v1 задаёт строгую структуру и отклоняет неверные сочетания',
    descriptionRu: 'Проверяет контракт черновика сценариев Playbook и отлов недопустимых полей.',
    category: 'playbook-occ',
  },
  'navigation restructuring migration upgrades saved 10-group layouts safely and /api/intelligence/playbook serves Approved runtime metadata': {
    titleRu: 'Миграция навигации обновляет старые макеты и API публикует одобренные метаданные Playbook',
    descriptionRu: 'Проверяет безопасное обновление сохранённых макетов меню и выдачу утверждённой схемы Playbook.',
    category: 'playbook-occ',
  },
  'Playbook Validator enforces static graph reachability, bounded cycles, Expression DSL, and strict ROLE_CONTRACTS admission': {
    titleRu: 'Валидатор Playbook проверяет достижимость графа, циклы, DSL-условия и роли',
    descriptionRu: 'Проверяет статический анализ графа переходов до запуска сценария.',
    category: 'playbook-occ',
  },
  'Playbook Engine executes linear 3-phase run, handles on_failure escalation, cancellation cascade, budget limits, and API security': {
    titleRu: 'Движок Playbook выполняет линейный прогон, эскалацию ошибок, лимиты и отмену',
    descriptionRu: 'Проверяет базовое выполнение фаз Playbook, обработку сбоев, бюджеты шагов и защиту API.',
    category: 'playbook-occ',
  },
  'Playbook Engine routes conditional transitions via Expression DSL (success vs fallback/error & unmatched termination logged in agentJournal)': {
    titleRu: 'Движок Playbook выбирает условные переходы через Expression DSL',
    descriptionRu: 'Проверяет ветвление по условиям success/error и запись завершения в журнал агента.',
    category: 'playbook-occ',
  },
  'Playbook Engine executes bounded parallel fan_out with concurrency cap, branch artifact isolation, and deterministic aggregation': {
    titleRu: 'Движок Playbook выполняет параллельный fan_out с изоляцией веток и сборкой',
    descriptionRu: 'Проверяет ограничение параллелизма, разделение артефактов веток и детерминированную агрегацию.',
    category: 'playbook-occ',
  },
  'Playbook Validator and Engine block runaway/nested fan_out with blocked or partial outcome and escalate to Manager': {
    titleRu: 'Валидатор и движок блокируют вложенный или бесконечный fan_out с эскалацией',
    descriptionRu: 'Проверяет защиту от лавинообразного разветвления задач и эскалацию менеджеру.',
    category: 'playbook-occ',
  },
  'Playbook Engine cascades cancellation across all active parallel fan_out branches via OperationRegistry': {
    titleRu: 'Движок Playbook отменяет все активные параллельные ветки через OperationRegistry',
    descriptionRu: 'Проверяет каскадную остановку всех дочерних веток fan_out при отмене запуска.',
    category: 'playbook-occ',
  },
  'P0: approval tickets reject legacy bypasses, forged/mismatched scope/resource/session, and 409 replays': {
    titleRu: 'Билеты подтверждения блокируют подделку, неверную область/сессию и повторный ввод',
    descriptionRu: 'Проверяет криптозащиту и одноразовость серверных тикетов подтверждения (защита от replay 409).',
    category: 'core-security',
  },
  'P0: execSystemCommandDirect strips secret env vars and terminates full process tree on abort': {
    titleRu: 'Прямой запуск команд очищает секреты окружения и убивает всё дерево процессов',
    descriptionRu: 'Проверяет вырезание секретных env-переменных и корректное завершение дочерних процессов при отмене.',
    category: 'core-security',
  },
  'OCC history rolls back multi-file snapshots and preserves legacy single-file entries': {
    titleRu: 'OCC откатывает пакетные снимки файлов и сохраняет поддержку старого формата',
    descriptionRu: 'Проверяет восстановление всех файлов пакетного снимка OCC и обратную совместимость с историческими одиночными резервными копиями.',
    category: 'playbook-occ',
  },
  'OCC reports knowledge scan failures instead of treating them as clean results': {
    titleRu: 'OCC показывает ошибки сканирования базы знаний',
    descriptionRu: 'Проверяет, что сбой чтения каталога знаний фиксируется как отдельная диагностика, а не трактуется как отсутствие проблем.',
    category: 'playbook-occ',
  },
  'One Core Construct (OCC): navigation migration, registry refs, path sandbox, Class C config/file/rollback, and GOD TTL': {
    titleRu: 'One Core Construct: песочница путей, изменения конфигурации, откат и TTL подтверждений',
    descriptionRu: 'Проверяет работу конструктора ядра OCC, историю откатов и ограниченный срок жизни критических подтверждений.',
    category: 'playbook-occ',
  },
  'Authority labels, pipeline/subagent provider resolution, and OCC player scenarios': {
    titleRu: 'Метки полномочий, подбор провайдеров субагентов и сценарии плеера OCC',
    descriptionRu: 'Проверяет согласованность режимов полномочий, разрешение провайдеров и работу сценариев плеера OCC.',
    category: 'playbook-occ',
  },
  'Intelligence Library promotes both Ontology and Playbook Schema to Approved, and resolves every localPath offline': {
    titleRu: 'Библиотека интеллекта переводит онтологию и схемы в Approved и проверяет пути оффлайн',
    descriptionRu: 'Проверяет наличие и валидность всех локальных путей в библиотеке ядра без обращения в сеть.',
    category: 'playbook-occ',
  },
  'Playbook Engine handles DecisionPoint / WaitPolicy (pause, resume, timeout race, revoke, cancel, and HTTP decision API)': {
    titleRu: 'Движок Playbook обрабатывает DecisionPoint / WaitPolicy (пауза, решение, таймаут, отзыв)',
    descriptionRu: 'Проверяет остановку сценария на точке ожидания решения пользователя, таймауты и HTTP API ответов.',
    category: 'playbook-occ',
  },
  'Playbook Validator & Engine enforce runtime schema_ref payload validation for inputs and expected_outputs': {
    titleRu: 'Валидатор и движок Playbook проверяют входы и выходы по schema_ref',
    descriptionRu: 'Проверяет соответствие передаваемых данных JSON-схемам на границах шагов.',
    category: 'playbook-occ',
  },
  'Playbook Engine built-in execution executor enforces Control Layer guardrails and executes real project actions when authorized': {
    titleRu: 'Встроенный исполнитель Playbook соблюдает Control Layer и выполняет действия проекта',
    descriptionRu: 'Проверяет исполнение реальных операций с проектом через защитный слой Control Layer.',
    category: 'playbook-occ',
  },
  'Playbook Engine creates immutable Execution Snapshot and runs Dynamic Runtime Resolver with live privilege & project tool enforcement': {
    titleRu: 'Движок Playbook создаёт снимок выполнения и проверяет права в реальном времени',
    descriptionRu: 'Проверяет неизменяемость снимка запуска и динамическое разрешение инструментов и полномочий.',
    category: 'playbook-occ',
  },
  'Code Audit (playbook.code_audit) runs read-only analysis, verified test execution, false-positive filtering, and Reviewer sign-off': {
    titleRu: 'Аудит кода выполняет безопасный анализ, запуск проверок и отсев ложных срабатываний',
    descriptionRu: 'Проверяет полный цикл сценария аудита кода с подписью ревьюера.',
    category: 'playbook-occ',
  },
  'Control Layer persists idempotency cache to disk across resets and instruments Decision Trace on provider chat and MCP': {
    titleRu: 'Control Layer сохраняет кэш идемпотентности на диск и пишет Decision Trace',
    descriptionRu: 'Проверяет защиту от дублирования операций после перезапуска и трассировку решений в чате/MCP.',
    category: 'core-security',
  },
  'Model Router ranks providers honestly and External OpenAI API Gateway handles scoped keys, /v1/models, /v1/chat/completions fallback, SSE, audit, and revocation': {
    titleRu: 'Маршрутизатор моделей и внешний API-шлюз (/v1/*) работают с ключами, SSE и отзывом',
    descriptionRu: 'Проверяет ранжирование провайдеров, выпуск и отзыв API-ключей шлюза, резервирование и стриминг.',
    category: 'models-voice',
  },
  'General Agent edit_project_file applies targeted replacement and search_project_code avoids per-file read event spam': {
    titleRu: 'Точечная правка файла и поиск по коду не засоряют журнал лишними событиями',
    descriptionRu: 'Проверяет точечное редактирование edit_project_file и компактное логирование поиска search_project_code.',
    category: 'agent-streaming',
  },
  'General Agent recovers final report when model emits pseudo tool call on maxToolRounds boundary': {
    titleRu: 'Общий агент восстанавливает итоговый ответ на границе maxToolRounds',
    descriptionRu: 'Проверяет корректное формирование отчёта при достижении лимита раундов инструментов.',
    category: 'agent-streaming',
  },
  'Error Registry: navigation migration, chat error capture, schema bindings, subagent remediation, and system management': {
    titleRu: 'Реестр ошибок: захват сбоев чата, привязка схем, субагент исправления и управление',
    descriptionRu: 'Проверяет регистрацию ошибок в реестре, связь со схемами и постановку задач на устранение.',
    category: 'core-security',
  },
  'apiFetch buildSafeHeaders encodes non-ISO-8859-1 header values and server decodes them for diagnostics': {
    titleRu: 'Заголовки apiFetch безопасно кодируют кириллицу, а сервер их декодирует',
    descriptionRu: 'Проверяет передачу русских описаний в диагностических HTTP-заголовках без сбоев fetch.',
    category: 'core-security',
  },
  'Error Registry: task executor model selection persists, routes live subagent, and links executionSessionId': {
    titleRu: 'Реестр ошибок сохраняет модель исполнителя и связывает сессию субагента',
    descriptionRu: 'Проверяет выбор модели для задачи исправления ошибки и привязку executionSessionId.',
    category: 'agent-streaming',
  },
  'Analytical architectural prompts skip file-write Verification Gate and infer plan mode cleanly': {
    titleRu: 'Аналитические вопросы пропускают проверку записи файлов и работают в режиме планирования',
    descriptionRu: 'Проверяет, что вопросы без запроса на правку кода не блокируются проверкой записи файлов.',
    category: 'agent-streaming',
  },
  'General Agent detects fabricated non-existent repository paths and retries with grounded project files': {
    titleRu: 'Общий агент выявляет выдуманные пути и повторяет поиск по реальным файлам',
    descriptionRu: 'Проверяет защиту от галлюцинаций несуществующих путей файлов проекта.',
    category: 'agent-streaming',
  },
  'shared contracts decouple server module-system and configurationManager from src/': {
    titleRu: 'Общие контракты отделяют серверную систему модулей от клиентского src/',
    descriptionRu: 'Проверяет отсутствие прямых зависимостей сервера от фронтенд-компонентов.',
    category: 'modules-config',
  },
  'built-in Notes and Browser modules register as connected while external modules remain non-executable': {
    titleRu: 'Встроенные модули Заметки и Браузер подключаются, а внешние не исполняются',
    descriptionRu: 'Проверяет регистрацию штатных модулей и изоляцию сторонних манифестов.',
    category: 'modules-config',
  },
  'uiRegistry resolves registered built-in pages cleanly without affecting unknown tabs': {
    titleRu: 'Реестр интерфейса открывает встроенные страницы модулей и не ломает прочие вкладки',
    descriptionRu: 'Проверяет разрешение встроенных модульных страниц через uiRegistry.',
    category: 'modules-config',
  },
  'module system isolates broken built-in modules, guards duplicate mounts, and preserves active modules': {
    titleRu: 'Система модулей изолирует сбойные модули и защищает активные от дублирования',
    descriptionRu: 'Проверяет отказоустойчивость: сбой одного модуля не останавливает остальные.',
    category: 'modules-config',
  },
  'built-in modules HTTP API handles lifecycle enable/disable, 503 route gate, config revision/schema, and Designer isolation': {
    titleRu: 'API модулей управляет включением/отключением, блокировкой 503 и ревизиями',
    descriptionRu: 'Проверяет жизненный цикл модулей по HTTP, заглушку 503 для выключенного модуля и изоляцию настроек.',
    category: 'modules-config',
  },
  'module dependency checks block disabling depended-upon module and non-active dependency enablement': {
    titleRu: 'Контроль зависимостей не даёт отключить нужный модуль или включить модуль без опоры',
    descriptionRu: 'Проверяет граф зависимостей при управлении состоянием модулей.',
    category: 'modules-config',
  },
  'built-in core services enforce module storage confinement, symlink rejection, and SSRF protection': {
    titleRu: 'Сервисы модулей ограничивают файловую область, блокируют симлинки и SSRF',
    descriptionRu: 'Проверяет базовые гарантии безопасности для инструментов встроенных модулей.',
    category: 'modules-config',
  },
  'built-in module tool adapter enforces permissions, PLAN/ACT guard, confirmation gate, timeout, audit, and General Agent execution': {
    titleRu: 'Адаптер инструментов модулей проверяет права, PLAN/ACT, подтверждение и аудит',
    descriptionRu: 'Проверяет единый контур безопасности при вызове инструментов модулей общим агентом.',
    category: 'modules-config',
  },
  'uiRegistry lifecycle filtering and Designer NavigationLayoutConfig preserve user customizations across module toggle': {
    titleRu: 'Переключение модулей сохраняет пользовательскую раскладку навигации',
    descriptionRu: 'Проверяет, что скрытие и повторное включение модуля не сбрасывает пользовательский макет меню.',
    category: 'modules-config',
  },
  'lifecycle coordinator isolates failed/pending-executor tools contributions and setModuleEnabledAndReload rolls back state on silent init failure': {
    titleRu: 'Координатор модулей изолирует ошибки инициализации и откатывает состояние',
    descriptionRu: 'Проверяет откат включения модуля, если его инициализация завершилась скрытым сбоем.',
    category: 'modules-config',
  },
  'pinned network lookup binds pre-validated IPs to sockets without duplicate DNS resolution and blocks rebinding': {
    titleRu: 'Сетевой клиент закрепляет проверенный IP и защищает от DNS-rebinding',
    descriptionRu: 'Проверяет защиту исходящих сетевых запросов модулей от подмены DNS после проверки адреса.',
    category: 'core-security',
  },
  'API middleware separates genuine single-step HTTP calls from pipeline operations without leaking secrets': {
    titleRu: 'Middleware API разделяет одиночные HTTP-запросы и операции без утечки секретов',
    descriptionRu: 'Проверяет корректную фиксацию операций и очистку чувствительных данных в телеметрии API.',
    category: 'core-security',
  },
  'General Agent records full correlated stages, subagent hierarchy, retry, latency metrics, and redacts secrets': {
    titleRu: 'Общий агент пишет связанные этапы, иерархию субагентов, метрики и скрывает секреты',
    descriptionRu: 'Проверяет полную трассировку выполнения агента и редактирование секретных значений в журнале.',
    category: 'agent-streaming',
  },
  'General Agent records terminal failed/cancelled status without dangling running stages': {
    titleRu: 'Общий агент корректно закрывает этапы со статусом failed/cancelled без зависаний',
    descriptionRu: 'Проверяет отсутствие «вечно выполняющихся» этапов при ошибке или отмене задачи.',
    category: 'agent-streaming',
  },
  'agent journal SSE stream emits real-time frames with event ids and cleans up on abort': {
    titleRu: 'Поток журнала агента SSE отправляет события в реальном времени и закрывается при отмене',
    descriptionRu: 'Проверяет работу SSE-подписки на журнал агента и очистку слушателей при закрытии соединения.',
    category: 'agent-streaming',
  },
  'journalTraceTree handles legacy events without trace or correlationId and never invents missing durations': {
    titleRu: 'Дерево трассировки журнала обрабатывает старые события без выдумывания длительности',
    descriptionRu: 'Проверяет обратную совместимость визуализации журнала со старыми записями без traceId.',
    category: 'agent-streaming',
  },
  'general agent avoids 2048-token truncation, recovers from LlamaServer tool-call JSON 500/SSE errors, and classifies them as MODEL_ERROR': {
    titleRu: 'Общий агент избегает обрезки 2048 токенов и восстанавливается при сбоях JSON LlamaServer',
    descriptionRu: 'Проверяет устойчивость к ошибкам разбора JSON-аргументов инструментов со стороны llama-server.',
    category: 'agent-streaming',
  },
  'write_project_file repairs malformed non-truncated JSON, supports chunked append recovery, and clears resolved parse failures': {
    titleRu: 'Инструмент write_project_file чинит битый JSON, поддерживает дозапись и очищает ошибки',
    descriptionRu: 'Проверяет автопочинку аргументов записи файла и восстановление при пошаговой дозаписи.',
    category: 'projects-tools',
  },
  '5-level structure audit: catalog covers all built-in pages, blocks and SYSTEM rules, and tool is renamed to Редактор структуры': {
    titleRu: 'Аудит 5-уровневой структуры: каталог покрывает страницы, блоки и правила блокировки',
    descriptionRu: 'Проверяет полноту каталога структуры приложения и правил защиты системных элементов.',
    category: 'navigation-ui',
  },
  '5-level SYSTEM guards: navigation layout, block portability, and direct move-item API block unsafe operations': {
    titleRu: 'Защита структуры: блокировка небезопасного переноса системных элементов и блоков',
    descriptionRu: 'Проверяет серверные и контрактные запреты на перемещение непереносимых блоков и системных элементов.',
    category: 'navigation-ui',
  },
  'Configuration Engine validates and atomically persists navigation + dashboard layout (levels 1-5)': {
    titleRu: 'Configuration Engine проверяет и атомарно сохраняет структуру меню и дашборда',
    descriptionRu: 'Проверяет комплексное сохранение 5-уровневой конфигурации интерфейса.',
    category: 'modules-config',
  },
  'Agent terminal blocks application restarts during an active task': {
    titleRu: 'Терминал агента запрещает перезапуск приложения во время активной задачи',
    descriptionRu: 'Проверяет защитный барьер от аварийного прерывания выполняющейся задачи через команды рестарта.',
    category: 'core-security',
  },
  'PROFI legacy settings migration: god-pro and godProActivation normalize to profi and profiActivation without breaking authorization': {
    titleRu: 'Миграция настроек PROFI: старые god-pro / godProActivation преобразуются без потери доступа',
    descriptionRu: 'Проверяет обратную совместимость сохранённых конфигураций после переименования режима в PROFI.',
    category: 'core-security',
  },
  'PROFI end-to-end SSE multi-round streaming, retry, mid-stream error, cancellation, and re-run preserve a single message, IDs, partial text, and operation/journal consistency': {
    titleRu: 'Сквозная проверка SSE PROFI: многораундовый поток, повтор, обрыв, отмена и новый запуск',
    descriptionRu: 'Проверяет полный сценарий реального SSE-стриминга: сохранение текста при ошибке/отмене, единое сообщение и чистый повтор.',
    category: 'agent-streaming',
  },
  'Structure Editor supports reordering and hiding internal subItems and renders lock-only indicators': {
    titleRu: 'Редактор структуры меняет порядок и видимость внутренних вкладок и показывает замок',
    descriptionRu: 'Проверяет управление внутренними подразделами (subItems), переключение их видимости и отображение иконки замка.',
    category: 'navigation-ui',
  },
  'System tests catalog, numbered breakdown, and runner API validation work together': {
    titleRu: 'Каталог тестов, расшифровка по номерам и API запуска согласованы',
    descriptionRu: 'Проверяет покрытие всех тестов расшифровкой по номерам и защиту эндпоинтов запуска тестов системы.',
    category: 'core-security',
  },
  'FilesPage external folder API enforces read-only protection while allowing editable work folder writes': {
    titleRu: 'API внешних папок запрещает запись и разрешает изменения в рабочей папке',
    descriptionRu: 'Проверяет блокировку записи во внешние папки (read-only) и сохранение файлов в разрешённой рабочей папке.',
    category: 'projects-tools',
  },
  'Agent response note formatter captures prompt, reasoning, journal actions, and answer and persists via Notes API': {
    titleRu: 'Сохранение полного ответа агента в заметки включает запрос, размышления, действия и ответ',
    descriptionRu: 'Проверяет форматирование ответа агента со всеми шагами журнала и мыслями и его сохранение через API заметок.',
    category: 'projects-tools',
  },
  'Learned skills build complete SKILL.md frontmatter, persist to settings, and remain active in agent prompts': {
    titleRu: 'Сохраняемые навыки формируют полный SKILL.md, сохраняются в настройках и передаются агентам',
    descriptionRu: 'Проверяет отсутствие обрезки SKILL.md, сохранение навыка на диск через настройки и подстановку активных навыков в системный контекст.',
    category: 'agent-streaming',
  },
  'Message-level fallback probe separates provider reachability from exhausted OpenRouter free-tier quota': {
    titleRu: 'Проверка fallback различает доступность провайдера и исчерпание бесплатной квоты OpenRouter',
    descriptionRu: 'Проверяет отдельную диагностику доступности API-провайдера и исчерпанной дневной квоты бесплатной модели OpenRouter.',
    category: 'models-voice',
  },
  'Per-provider model order, auto-fallback toggle, and per-model quota split govern probes, chat retries, and modelRouter': {
    titleRu: 'Порядок моделей, автопереключение и квоты учитываются при проверках и запросах',
    descriptionRu: 'Проверяет независимый порядок моделей провайдеров, переключатель автоматического fallback и раздельный учёт квот при проверках доступности и повторных запросах.',
    category: 'models-voice',
  },
  'Fallback availability checks, OpenRouter/DeepSeek/header quota probes, and alert channels persist and evaluate accurately': {
    titleRu: 'FALLBACKS проверяет доступность провайдеров, квоты и оповещения при приближении к лимиту',
    descriptionRu: 'Проверяет маршруты статуса и проверки доступности провайдеров, опрос квот OpenRouter/DeepSeek и rate-limit заголовков, а также настройки каналов оповещения.',
    category: 'models-voice',
  },
  'pluggable tool-access module persists 3-mode core policies in config/agent-tool-policy.json and enforces them even when module is disabled': {
    titleRu: 'Модуль 3-режимного доступа инструментов записывает правила в ядро и работает даже после отключения модуля',
    descriptionRu: 'Проверяет запись матрицы LITE/STANDARD/PROFI и прав ролей (SYS) в config/agent-tool-policy.json, изоляцию от localStorage/ONECORE_HOME и сохранение runtime-блокировок при отключённом модуле.',
    category: 'modules-config',
  },
  'Agent scripts API executes deterministic discovery scripts, assigns agents, and enforces single-column modal UI': {
    titleRu: 'Скрипты агентов (Pocket Scripts): API и автоделегация Исследователю',
    descriptionRu: 'Проверяет CRUD/выполнение скриптов агентов и автоподбор скрипта для Исследователя.',
    category: 'projects-tools',
  },
  'Chat mode routes only to conversation or browser, while Plan and Act retain project routing': {
    titleRu: 'Chat ограничен разговором и браузером, Plan и Act сохраняют проектную маршрутизацию',
    descriptionRu: 'Проверяет, что Chat не запускает проектные действия, а Plan и Act используют соответствующие маршруты выполнения.',
    category: 'agent-streaming',
  },
  'Plan mode cannot expose or execute subagent and team delegation tools': {
    titleRu: 'Plan не раскрывает и не запускает инструменты делегирования',
    descriptionRu: 'Проверяет серверную read-only границу режима Plan для субагентов, командного выполнения и инструментов изменения.',
    category: 'playbook-occ',
  },
  'Role document triggers resolve overlapping specialist assignments deterministically': {
    titleRu: 'Триггеры ролевых документов разрешают пересечения специалистов',
    descriptionRu: 'Проверяет специфичность совпадений, разрешение равных оценок и детерминированный выбор специалиста при пересекающихся триггерах.',
    category: 'playbook-occ',
  },
  'Worker context cannot regain capabilities omitted from the parent package': {
    titleRu: 'Worker не получает capabilities, отсутствующие в пакете родителя',
    descriptionRu: 'Проверяет строгое пересечение разрешений Worker с capabilities, явно разрешёнными в родительском TaskContextPackage.',
    category: 'playbook-occ',
  },
  'Team specialist capabilities obey authority-tier tool policy': {
    titleRu: 'Полномочия специалиста учитывают политику инструментов',
    descriptionRu: 'Проверяет, что доступность capability определяется фактическим инструментом и уровнем полномочий LITE, STANDARD или PROFI.',
    category: 'core-security',
  },
  'Dependent Workers receive only explicit validated dependency findings': {
    titleRu: 'Зависимый Worker получает только проверенные результаты своих зависимостей',
    descriptionRu: 'Проверяет передачу только прямых зависимостей текущего цикла и исключение findings из неуспешных или неподтверждённых задач.',
    category: 'playbook-occ',
  },
  'Team workers receive isolated task packages without the shared parent starter context': {
    titleRu: 'Worker получает изолированный пакет задачи без стартового контекста родителя',
    descriptionRu: 'Проверяет отсутствие общей истории родителя в prompt Worker и передачу только его TaskContextPackage.',
    category: 'playbook-occ',
  },
  'Team workers execute in Act with tool access restricted to delegated capabilities': {
    titleRu: 'Worker выполняется в Act только с делегированными capabilities',
    descriptionRu: 'Проверяет режим Act и серверное ограничение инструментов фактическим набором capabilities Worker.',
    category: 'playbook-occ',
  },
  'Dispatcher dependency graph orders prerequisites and safely falls back on cycles': {
    titleRu: 'Dispatcher упорядочивает зависимости и безопасно обрабатывает циклы',
    descriptionRu: 'Проверяет топологический порядок подзадач и последовательный fallback при некорректном графе зависимостей.',
    category: 'playbook-occ',
  },
  'Worker context resolves role-compatible skills directly from Skill Registry': {
    titleRu: 'Worker получает навыки из Skill Registry с учётом собственной роли',
    descriptionRu: 'Проверяет, что Worker подбирает утверждённые навыки непосредственно по своей роли и задаче, даже если эти навыки отсутствовали в пакете Manager.',
    category: 'playbook-occ',
  },
  'OperationsLogPage tracks elapsed time for running operations and groups trace by project and task': {
    titleRu: 'Журнал операций показывает время выполнения и группирует трассировку по проектам и задачам',
    descriptionRu: 'Проверяет расчёт прошедшего времени для активных операций, группировку трассировки по проектам и задачам и вывод инициатора, названия запроса и ожидаемого результата.',
    category: 'agent-streaming',
  },
  'keyless providers avoid secret-missing errors and subagent scopes inherit primary provider keys with role override': {
    titleRu: 'Локальные провайдеры без ключа не выдают ошибку секрета, а субагенты наследуют основной ключ',
    descriptionRu: 'Проверяет статус secret-not-required для провайдеров с requiresKey=false, наследование основного API-ключа для subagent/roleId и приоритет собственного ключа роли.',
    category: 'core-security',
  },
  'Chat modes configuration normalizes colors and policies, gates tools dynamically, and persists via settings': {
    titleRu: 'Настройки режимов чата нормализуют цвета и политики, управляют инструментами и сохраняются в настройках',
    descriptionRu: 'Проверяет нормализацию HEX-цветов и политик CHAT/PLAN/ACT, динамическое включение инструментов в buildTools и сохранение chatModesConfig через /api/settings.',
    category: 'modules-config',
  },
  'Audit regression: confirmed subagent/team guards, delete_any_file secret confirmation, and UI/API fixes': {
    titleRu: 'Регрессия аудита: подтверждения субагентов/команды, защита секретов delete_any_file и фиксы UI/API',
    descriptionRu: 'Проверяет сохранение подтверждённого create_custom_subagent, обработчики delegate_subagent_task и run_approved_team_execution, запрос подтверждения delete_any_file для секретных файлов при secretsAccess=confirm и исправления AppNavigation/PageBlockRenderer/CheckpointHistoryControl.',
    category: 'core-security',
  },
  'Tasks 8-15 regression: DecisionTrace end-to-end, TaskContextPackage capability/constraint propagation, upstream dependency blocking, and HUB recovery status': {
    titleRu: 'Регрессия задач 8–15: трассировка DecisionTrace, TaskContextPackage, блокировка зависимостей и recovery HUB',
    descriptionRu: 'Проверяет сохранение разрешений и ограничений зависимостей в buildWorkerContextSubset, поле recovery в /api/hub/status, запись intent_resolution/tool_operation/execution_completed в executeGeneralAgentTask и трассировку specialization_selection + блокировку зависимых подзадач при падении upstream в runTeamExecution.',
    category: 'playbook-occ',
  },
  'GPU offload regression: modern llama.cpp telemetry, latched stream parsing, GPU binary/library priority, CUDA version matching, and restart logic': {
    titleRu: 'Регрессия GPU-ускорения: телеметрия llama.cpp, приоритет GPU-сборки, CUDA и перезапуск',
    descriptionRu: 'Проверяет разбор современных строк логов CUDA/Vulkan/ROCm, сохранение телеметрии при ротации логов, раздельные буферы stdout/stderr, выбор GPU-бинарника и LD_LIBRARY_PATH/cwd, ограничение версии CUDA, принудительный перезапуск по кнопке «Сохранить и перезапустить» и предупреждения диагностики.',
    category: 'models-voice',
  },
  'Context Inspector maps prompt fragments to source ranges and hashes': {
    titleRu: 'Context Inspector сопоставляет фрагменты промпта с источниками',
    descriptionRu: 'Проверяет поиск исходных секций в фактическом system prompt, диапазоны символов, статусы отсутствующих блоков и SHA-256.',
    category: 'models-voice',
  },
  'Context Inspector allocates cumulative tokenizer tokens across source boundaries exactly': {
    titleRu: 'Context Inspector распределяет токены по секциям без потерь',
    descriptionRu: 'Проверяет последовательную токенизацию префиксов, перенос пограничных BPE-токенов к следующей секции и точное равенство суммы распределения общему числу токенов.',
    category: 'models-voice',
  },
  'Context Inspector retains the exact latest provider request and reports token provenance': {
    titleRu: 'Context Inspector сохраняет фактический запрос и источник числа токенов',
    descriptionRu: 'Проверяет сохранение JSON payload, раунда выполнения и происхождения точного общего числа prompt tokens.',
    category: 'models-voice',
  },
};

export function inferSystemTestCategory(rawName: string): SystemTestCategoryId {
  const lower = rawName.toLowerCase();
  if (/playbook|occ|one core construct|intelligence library|knowledge|dispatcher|worker|audit/.test(lower)) {
    return 'playbook-occ';
  }
  if (/module|config|appearance|structure/.test(lower)) {
    return 'modules-config';
  }
  if (/navigation|page|tab|ribbon|subitem|debugflowpage|centeragentpane|authority.*switch/.test(lower)) {
    return 'navigation-ui';
  }
  if (/voice|llama|ollama|gguf|model|token|provider/.test(lower)) {
    return 'models-voice';
  }
  if (/project|file|git|ssh|browser|mcp|notes|tasks/.test(lower)) {
    return 'projects-tools';
  }
  if (/stream|agent|journal|operation|retry|cancel|profi/.test(lower)) {
    return 'agent-streaming';
  }
  return 'core-security';
}

export function resolveSystemTestDescriptor(rawName: string): SystemTestDescriptor {
  const known = SYSTEM_TEST_DESCRIPTIONS[rawName];
  if (known) return known;
  return {
    titleRu: rawName,
    descriptionRu: 'Интеграционная проверка работоспособности подсистемы.',
    category: inferSystemTestCategory(rawName),
  };
}
