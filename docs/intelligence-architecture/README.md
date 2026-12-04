# Intelligence Library — архитектура General Agent

Статус: **Approved (Базовые контракты, runtime-ядро и вертикальный сценарий Code Audit: Ontology, Playbook Schema, Execution Model, Capability Contract, Decision Trace, Delegation Model, Skill Registry, Task Context Package, Code Audit — Approved; дорожная карта Implementation Roadmap — Draft)**.

## Назначение

Intelligence Library — локальный каталог канонических архитектурных сущностей, JSON Schemas (Draft 2020-12), контрактов и исполняемых модулей General Agent. Все документы и схемы хранятся в проекте и открываются полностью офлайн (без обращения к интернету) через `/api/system-graph/document` и страницу `Библиотека интеллекта`.

## Документы

| Документ | Назначение | Статус |
|---|---|---|
| [Ontology](ontology.md) | Термины, сущности, связи и инварианты | Approved |
| [Playbook Schema](playbook-schema.md) | Каноническая схема, валидатор, Runtime Resolver, DecisionPoint/WaitPolicy, schema_ref и Control Layer | Approved |
| [Execution Model](execution-model.md) | Жизненный цикл, Snapshot, Runtime Resolver, 4-слойная авторизация и Control Layer | Approved |
| [Capability Contract](capability-contract.md) | Контракт возможностей Tool, подтверждения, идемпотентности, компенсации и сверки эффектов | Approved |
| [Decision Trace](decision-trace.md) | Структурированный аудит решений, preflight_refusal, редактирование секретов и трассировка попыток | Approved |
| [Delegation Model](delegation-model.md) | Субагенты v2, ацикличный граф, пересечение полномочий, приёмка Manager и совместимость с v1 | Approved |
| [Skill Registry](skill-registry.md) | Карантинный импорт SKILL.md, статический security-аудит, версии, отзыв и подбор | Approved |
| [Task Context Package](task-context-package.md) | 9-слойный пакет контекста, 8-уровневые приоритеты, бюджет токенов и изоляция субагентов | Approved |
| [Code Audit](code-audit.md) | Первый сквозной сценарий проверки кода (`playbook.code_audit`) | Approved |
| [Implementation Roadmap](implementation-roadmap.md) | Этапы проектирования, реализации и проверки | Draft |

## JSON Schemas (Draft 2020-12)

Канонические локальные схемы лежат в `docs/intelligence-architecture/schemas/` (отдельно от `docs/knowledge/schemas/`, чтобы не смешиваться с v1 `agent-handoff` / `worker-result`):
- `docs/intelligence-architecture/schemas/playbook.v1.schema.json`
- `docs/intelligence-architecture/schemas/capability-contract.v1.schema.json`
- `docs/intelligence-architecture/schemas/decision-trace.v1.schema.json`
- `docs/intelligence-architecture/schemas/delegation-handoff.v2.schema.json`
- `docs/intelligence-architecture/schemas/delegation-result.v2.schema.json`
- `docs/intelligence-architecture/schemas/skill-registry.v1.schema.json`
- `docs/intelligence-architecture/schemas/task-context-package.v1.schema.json`

## Границы источников истины

- `docs/intelligence-architecture` — утверждённые канонические контракты и схемы General Agent и Intelligence Library.
- `docs/knowledge` — утверждённые runtime-роли, процедуры и протоколы в рамках Knowledge Manager (`status: approved`).
- `docs/knowledge/schemas` — действующие JSON-схемы `docs/knowledge/schemas/agent-handoff.v1.schema.json` и `docs/knowledge/schemas/worker-result.v1.schema.json`.
- Исходный код (`server/orchestration/*.ts`), API-эндпоинты (`/api/intelligence/*`, `/v1/*`) и тесты (`tests/integration.test.ts`) подтверждают фактическую реализацию каждого утверждённого контракта.
- UI Intelligence Library (`src/pages/ai-resources/IntelligenceLibraryPage.tsx`) отображает локальные документы, схемы и живые инспекторы runtime без сетевых зависимостей.

## Публикация

1. Новые архитектурные документы создаются со статусом `Draft`.
2. `Draft` не является исполняемой инструкцией и не попадает автоматически в контекст агента.
3. Изменение утверждённого (`Approved`) контракта требует новой версии схемы, проверки обратной совместимости и прохождения интеграционных тестов.
4. Перевод в `Approved` допускается только при наличии реализации в коде и подтверждении тестами.
5. Полные определения хранятся в одном каноническом документе и JSON-схеме; остальные документы ссылаются на них.
