# Intelligence Library — Implementation Roadmap

Статус: **Draft (В разработке / Partial & Target Architecture)**. Документы каталога `docs/intelligence-architecture/` описывают целевую архитектуру General Agent. Часть базовых контрактов и ограниченного командного среза реализована, однако значительная часть механизмов этапа 3–5 остаётся в разработке или в статусе проектной спецификации.

> Правило достоверности (`docs/intelligence-architecture/README.md` и `docs/architecture/IMPLEMENTATION_STATUS.md`): механизм не считается реализованным без подтверждения в исходном коде и интеграционных тестах.

## Этап 0. Каноническая документация — [Выполнено]

- [x] Создать индекс Intelligence Library (`docs/intelligence-architecture/README.md`).
- [x] Зафиксировать Ontology, Playbook Schema, Execution Model, Capability Contract и Decision Trace как проектные документы (`Draft`).
- [x] Описать сценарий Code Audit и модели Delegation, Skill Registry и Task Context Package.
- [x] Отобразить канонические документы в UI (`Intelligence Library`, `workflowGraphScanner.ts`) без создания дублирующих копий правил.

## Этап 1. Аудит текущей реализации — [Выполнено]

- [x] Проверить фактические модели ролей, Skills, Tools и permissions в `server/` и `src/`.
- [x] Зафиксировать актуальное разделение **Реализовано / В развитии / Запланировано** в `docs/architecture/IMPLEMENTATION_STATUS.md` и `docs/architecture/ARCHITECTURE_AUDIT_AND_ROADMAP.md`.
- [x] Опубликовать действующие v1-схемы `docs/knowledge/schemas/agent-handoff.v1.schema.json` и `docs/knowledge/schemas/worker-result.v1.schema.json`.

## Этап 2. Ограниченный срез командной оркестрации — [Частично реализовано]

- [x] Реализовать контракты ролей и пересечение capabilities (`server/orchestration/roleContracts.ts`).
- [x] Реализовать валидацию handoff и worker-result против реально прочитанных файлов (`server/orchestration/contractValidator.ts`).
- [x] Ограничить контекст Worker и изоляцию evidence (`server/orchestration/contextBuilder.ts`, `needs_more_context` до 2 повторов).
- [x] Проверить дочернюю отмену и контракты v1 интеграционными тестами (`tests/integration.test.ts`).
- [ ] Завершить полную трассировку Decision Trace от каждого intent до всех стадий стандартного чата, пайплайнов и сторонних инструментов.

## Этап 3. Registry, контекст и каталог — [Частично реализовано]

- [x] Реализовать каталог утверждённых знаний (`server/knowledgeManager.ts`) и реестр инструментов с привязкой к субагентам (`server/orchestration/toolsRegistry.ts`).
- [x] Реализовать динамическое создание и делегирование кастомных субагентов в реальном времени (`create_custom_subagent`, `delegate_subagent_task` в `server/agentOrchestrator.ts`) и управление бюджетом токенов (`ContextBudgetModal`, `SystemTokensView`).
- [ ] Реализовать полноценный конвейер приёма сторонних Skills (provenance, quarantine, review, deduplication, cryptographic hash pinning, revocation).
- [ ] Добавить универсальную компиляцию и оценку `Playbook` как исполняемого графа в runtime поверх общего оркестратора.

## Этап 4. Контролируемое выполнение и безопасность — [В развитии / Запланировано]

- [x] Разделение режимов полномочий General Agent: `Standard`, `GOD` (стоп-правила риска краха с серверным хранилищем `pendingConfirmations`) и `GodPro` (3-этапное двуязычное RU+EN подтверждение без вставки фразы).
- [x] Серверная целостность `god-confirm` (отказ от клиентских fallback-параметров), исключение `ONECORE_API_TOKEN` из дочернего окружения `execProjectCommand` и каскадное завершение дерева процессов (`taskkill /T`, `-pid`).
- [x] Первичная проверка записи/удаления файлов и кодов завершения команд (`server/verificationGate.ts`).
- [ ] Внедрить одноразовые криптографически привязанные **Approval Tickets** (`APPROVAL_REQUIRED`) вместо флагов `approved: true` для всех Class C маршрутов.
- [ ] Реализовать оптимистическую блокировку файлов (SHA-256 fingerprint и HTTP 409 при конфликте).
- [ ] Внедрить гибридную песочницу уровня ОС/контейнеров, формальные deny-overrides политики и компенсационные контракты отката сложных операций.

## Этап 5. Расширение, Model Router и внешний API — [Запланировано]

- [ ] Подключать новые проверяемые Playbooks с обязательными end-to-end интеграционными тестами.
- [ ] Реализовать Model Router с маршрутизацией по задачам, политиками fallback, VRAM/контекст-планированием и изоляцией нескольких одновременных runtime.
- [ ] Реализовать внешний OpenAI-совместимый API-шлюз ONE CORE AI (`/v1/models`, `/v1/chat/completions`, API-ключи, scopes, аудит запросов).
- [ ] Добавить сквозное восстановление прерванных операций после перезапуска сервера и идемпотентность повторных вызовов.
