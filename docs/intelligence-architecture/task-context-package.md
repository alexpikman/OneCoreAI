# Task Context Package — контекст конкретной задачи

Статус: **Approved**. 9-слойный сборщик контекста задачи, 8-уровневая матрица приоритетов с явной регистрацией конфликтов, автоматическая очистка секретов, послойный токеновый учёт без молчаливого обрезания (`incomplete: true`), изолированные подпакеты для субагентов и ревизионирование реализованы и проверены.

JSON Schema пакета: `docs/intelligence-architecture/schemas/task-context-package.v1.schema.json`.
Реализация: `server/orchestration/taskContextPackage.ts`, `server/orchestration/contextBuilder.ts`.
API сборки и изоляции: `POST /api/intelligence/context-package/build`.

## 1. Проблема

Полная библиотека знаний и весь репозиторий не должны передаваться модели целиком. Для каждой задачи формируется проверяемый, ограниченный по токенам и правам `TaskContextPackage` с фиксацией версий и хешей каждого источника.

## 2. Контекстные слои

1. **System invariants** — глобальные правила безопасности и поведения.
2. **User request** — исходная задача (`objective`), уточнения и `acceptance_criteria`.
3. **Project context** — выбранный проект, `project_scope` и ограничения.
4. **Execution context** — `Intent`, `Playbook`/версия, текущая `Phase`, `Mode`, бюджеты.
5. **Knowledge context** — только утверждённые (`approved`) инструкции, схемы и ролевые контракты.
6. **Capability context** — допустимые специализации, `approved` Skills, Tools и операции.
7. **Evidence context** — реально прочитанные файлы, фрагменты и результаты проверок с provenance/SHA-256.
8. **Delegation context** — поручения, зависимости и принятые результаты субагентов.
9. **Conversation context** — отфильтрованные релевантные сообщения, а не вся история диалога.

## 3. Сборка пакета

`buildTaskContextPackage` в `server/orchestration/taskContextPackage.ts`:
1. Зафиксировать `execution_attempt_id`, `task_id`, `phase_id`, `intent_ref`, `playbook_ref`, `snapshot_id`.
2. Очистить чувствительные данные во всех текстовых источниках (`redactSensitivePayload`) с подсчётом `secret_redacted_count`.
3. Собрать элементы по 9 контекстным слоям с присвоением уровня приоритета (1–8).
4. Проверить противоречия между слоями и директивами (`conflicts[]`), не позволяя нижнему слою отменять верхний.
5. Подсчитать токены по каждому слою (`token_budget.layer_allocations`) и при нехватке бюджета исключать сначала опциональные/низкоприоритетные элементы в `exclusions[]` с явной причиной (`budget_exceeded`).
6. Если даже обязательные слои превышают лимит, выставить `incomplete: true` вместо молчаливого усечения.
7. Рассчитать SHA-256 `context_hash` содержимого пакета и провалидировать итог по `docs/intelligence-architecture/schemas/task-context-package.v1.schema.json`.

## 4. Структура пакета

Обязательные поля `docs/intelligence-architecture/schemas/task-context-package.v1.schema.json`:
- `schema_version` (`1`), `context_package_id`, `revision`, `parent_revision_id`, `created_at`;
- `execution_attempt_id`, `task_id`, `phase_id`;
- `intent_ref`, `playbook_ref`, `snapshot_id`;
- `objective`, `acceptance_criteria[]`;
- `project_scope`, `constraints[]`;
- `instruction_refs[]`, `skill_refs[]` (с `version` и `content_hash`), `specialization_ref`, `role_ref`, `mode`;
- `tool_capability_refs[]`, `allowed_operation_scopes[]`;
- `evidence_refs[]` (источник, путь, диапазон строк, `content_hash`), `artifact_refs[]`, `delegation_refs[]`;
- `layers` (детализация всех 9 слоёв), `conflicts[]`, `exclusions[]`;
- `token_budget` (`max_tokens`, `used_tokens`, `reserved_mandatory_tokens`, `incomplete`, `layer_allocations`);
- `secret_redacted_count`, `context_hash`.

## 5. Отдельный контекст субагента

`buildWorkerContextSubset` формирует строго изолированный подпакет для конкретного субагента:
- передаёт только `objective`, `acceptance_criteria` и `delegation_refs` данного поручения;
- фильтрует `skill_refs` по совместимости с ролью субагента и его разрешёнными инструментами (`allowed_tools`);
- оставляет только нужные для поручения `evidence_refs` и `project_scope.scoped_paths`;
- сужает `tool_capability_refs` и `allowed_operation_scopes` строго до пересечения полномочий воркера (`computeDelegatedPermissionScope`);
- исключает лишнюю историю диалога (`conversation`) с явной записью причин в `exclusions[]`.

## 6. Приоритеты и конфликты

Иерархия приоритетов (от высшего к низшему):
1. Глобальные инварианты и Guardrails;
2. Системные и платформенные политики;
3. Права пользователя и сессии;
4. Ограничения проекта и Playbook;
5. Условия фазы и Mode (`PLAN` / `ACT`);
6. Утверждённые Instructions / Role contracts;
7. Skills и внешние/пользовательские материалы;
8. Выводы модели и workers.

Попытка нижнего слоя (например, текста навыка или вывода модели) переопределить верхний слой (например, `read_only: true` или запрет `write_file`) не принимается и явно фиксируется в `conflicts[]` с указанием победившего верхнего правила.

## 7. Бюджет и релевантность

`token_budget` резервирует квоту под обязательные слои (инварианты, цель, критерии приёмки, контракты). При переполнении сначала исключаются низкоприоритетные `conversation` и опциональные `skill` / `evidence` элементы. Никакие обязательные контракты не отбрасываются незаметно: пакет выставляет `incomplete: true`, что сигнализирует оркестратору о необходимости сужения задачи или эскалации.

## 8. Версии и воспроизводимость

Каждый пакет фиксирует `context_hash` и хеши всех источников. Функция `createContextPackageRevision` создаёт новую ревизию пакета с `revision + 1`, ссылкой `parent_revision_id` и формальным diff изменений (`added_ids`, `removed_ids`, `reason`) без мутации предыдущей ревизии.

## 9. Статус

Спецификация переведена в статус **Approved**. JSON Schema (`docs/intelligence-architecture/schemas/task-context-package.v1.schema.json`), модуль `server/orchestration/taskContextPackage.ts`, интеграция в `teamOrchestrator.ts` и `playbookEngine.ts`, HTTP API `POST /api/intelligence/context-package/build` и интерактивный конструктор пакетов в `src/pages/ai-resources/IntelligenceLibraryPage.tsx` реализованы и проверены тестами.
