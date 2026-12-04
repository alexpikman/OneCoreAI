# Intelligence Library — Implementation Roadmap

Статус: **Draft (В разработке / Partial & Target Architecture)**. Базовые контракты General Agent, сценарий `Code Audit`, `Model Router`, внешний OpenAI-шлюз и дисковая идемпотентность Control Layer реализованы и подтверждены тестами, однако ряд системных требований этапов 4–5 (песочница ОС/контейнеров, обязательные блокировки файлов на уровне ОС, удалённые исполнители SSH/Docker и полная матрица Class C) остаётся в статусе проектной или частичной реализации.

> Правило достоверности (`docs/intelligence-architecture/README.md` и `docs/architecture/IMPLEMENTATION_STATUS.md`): механизм не считается реализованным без подтверждения в исходном коде и интеграционных тестах.

## Этап 0. Каноническая документация — [Выполнено]

- [x] Создать индекс Intelligence Library (`docs/intelligence-architecture/README.md`).
- [x] Зафиксировать `Ontology`, `Playbook Schema`, `Execution Model`, `Capability Contract`, `Decision Trace`, `Delegation Model`, `Skill Registry`, `Task Context Package` и `Code Audit` как утверждённые (`Approved`) контракты со схемами `docs/intelligence-architecture/schemas/`.
- [x] Описать дорожную карту и матрицу готовности этапов (`docs/architecture/IMPLEMENTATION_AUDIT_BY_STAGE.md`).
- [x] Отобразить канонические документы и runtime-инспекторы в UI (`src/pages/ai-resources/IntelligenceLibraryPage.tsx`, `server/orchestration/workflowGraphScanner.ts`).

## Этап 1. Аудит текущей реализации — [Выполнено]

- [x] Проверить фактические модели ролей, Skills, Tools и permissions в `server/` и `src/`.
- [x] Зафиксировать разделение **Реализовано / В развитии / Запланировано** в `docs/architecture/IMPLEMENTATION_STATUS.md` и `docs/architecture/ARCHITECTURE_AUDIT_AND_ROADMAP.md`.
- [x] Опубликовать действующие v1-схемы `docs/knowledge/schemas/agent-handoff.v1.schema.json` и `docs/knowledge/schemas/worker-result.v1.schema.json`.

## Этап 2. Ограниченный срез командной оркестрации и трассировка — [Существенно реализовано]

- [x] Реализовать контракты 11 ролей (включая независимую роль `role.reviewer`) и пересечение capabilities (`server/orchestration/roleContracts.ts`).
- [x] Реализовать валидацию handoff и worker-result против реально прочитанных файлов (`server/orchestration/contractValidator.ts`).
- [x] Ограничить контекст Worker и изоляцию evidence (`server/orchestration/contextBuilder.ts`, `needs_more_context` до 2 повторов; `server/orchestration/taskContextPackage.ts`).
- [x] Проверить дочернюю отмену и контракты v1 интеграционными тестами (`tests/integration.test.ts`).
- [x] Инструментировать единый `Decision Trace` (`server/orchestration/decisionTrace.ts`) для Playbook Engine, Control Layer, `POST /api/providers/chat`, `GET /api/browser/search`, `GET /api/browser/read`, `POST /api/mcp/inspect` и внешнего шлюза `/v1/*` с автоматической редакцией секретов.
- [ ] Довести до конца унификацию обычного одноагентного чата, проектных задач и пайплайнов поверх единого универсального конвейера `Control Layer`.

## Этап 3. Registry, контекст и Playbook Engine — [Реализовано]

- [x] Реализовать каталог утверждённых знаний (`server/knowledgeManager.ts`) и реестр инструментов (`server/orchestration/toolsRegistry.ts`).
- [x] Реализовать динамическое создание и делегирование кастомных субагентов в реальном времени (`server/agentOrchestrator.ts`) и управление бюджетом токенов (`src/components/workstation/ContextBudgetModal.tsx`, `src/components/system/SystemTokensView.tsx`).
- [x] Реализовать полноценный конвейер приёма сторонних `SKILL.md` (`server/orchestration/skillRegistry.ts`: provenance, обязательный `quarantined`, статический security-аудит, SHA-256 hash pinning, approve/revoke с защитой активных Snapshot).
- [x] Реализовать валидатор, Runtime Resolver, DecisionPoint/WaitPolicy, ограниченный `fan_out` и вертикальный сценарий `playbook.code_audit` (`server/orchestration/playbookValidator.ts`, `server/orchestration/playbookEngine.ts`, `server/orchestration/playbookSchemaRegistry.ts`).

## Этап 4. Контролируемое выполнение и безопасность — [В развитии / Запланировано]

- [x] Разделение режимов полномочий General Agent: `Standard`, `GOD` (серверные `pendingConfirmations`) и `GodPro` (3-этапное двуязычное RU+EN подтверждение).
- [x] Серверная целостность `god-confirm`, исключение `ONECORE_API_TOKEN` из дочернего окружения `execProjectCommand` и каскадное завершение дерева процессов (`server/projectAgent.ts`).
- [x] Первичная проверка записи/удаления файлов и кодов завершения команд (`server/verificationGate.ts`) + дисковая персистентность кэша идемпотентности Control Layer (`server/orchestration/controlLayer.ts`).
- [x] Внедрить серверные одноразовые привязанные к запросу **Approval Tickets** (`server/permissionManager.ts`) для ключевых Class C маршрутов (`agent.playbook-run`, `agent.skill-manage`, `gateway.verify`, `project.*`, `model.*`).
- [ ] Завершить полную матрицу аудита и route-specific preview для всех оставшихся мутирующих маршрутов (`docs/architecture/API_SECURITY_MATRIX.md`).
- [ ] Реализовать обязательные файловые блокировки на уровне ОС поверх текущей кооперативной блокировки `proper-lockfile`.
- [ ] Внедрить гибридную песочницу уровня ОС/контейнеров, удалённые исполнители SSH/Docker и расширенный откат сложных многошаговых операций.

## Этап 5. Расширение, Model Router и внешний API — [Существенно реализовано]

- [x] Подключить проверяемый вертикальный сценарий `Code Audit` (`playbook.code_audit`) с реальным анализом, read-only тестами и независимым ревью с end-to-end интеграционными тестами.
- [x] Реализовать task-aware `Model Router` (`server/orchestration/modelRouter.ts`, `GET /api/intelligence/model-router`, `POST /api/intelligence/model-router/resolve`) с маршрутизацией по типу задачи и роли, проверкой VRAM/RAM, контекста и политикой cross-provider fallback.
- [x] Реализовать внешний OpenAI-совместимый API-шлюз ONE CORE AI (`server/orchestration/openAiGateway.ts`, `GET /v1/models`, `POST /v1/chat/completions`, хешированные ключи с scopes и модельными allowlist, редактируемый JSONL-аудит и потоковый SSE).
- [x] Добавить дисковую персистентность `idempotency_key` в Control Layer и прерывание зависших операций при старте (`server/operationRegistry.ts`, `server/orchestration/controlLayer.ts`).
- [ ] Добавить одновременную изоляцию нескольких управляемых локальных runtime (`llama-server` сейчас держит одну активную модель) и автоматическое сквозное восстановление/перезапуск прерванных внешних цепочек после рестарта.
