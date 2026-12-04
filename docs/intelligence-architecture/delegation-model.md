# Delegation Model — субагенты и делегирование

Статус: **Approved**. Модель делегирования v2 (ациклический граф с проверкой Kahn, пересечение полномочий без расширения прав, запрет самоприёмки воркером, Manager-only приёмка, каскадная отмена и двунаправленные адаптеры с v1) интегрирована с `teamOrchestrator.ts` и фазами `fan_out` в `playbookEngine.ts`.

JSON Schemas v2:
- `docs/intelligence-architecture/schemas/delegation-handoff.v2.schema.json`
- `docs/intelligence-architecture/schemas/delegation-result.v2.schema.json`

Обратная совместимость v1 (сохранена):
- `docs/knowledge/schemas/agent-handoff.v1.schema.json`
- `docs/knowledge/schemas/worker-result.v1.schema.json`

Реализация: `server/orchestration/delegationEngine.ts`, `server/orchestration/teamOrchestrator.ts`, `server/orchestration/playbookEngine.ts`.
API-валидация графа и пересечения прав: `POST /api/intelligence/delegation/validate`.

## 1. Термины

- **General Agent** — постоянная идентичность главного агента, отвечающего за задачу и итоговый ответ.
- **Specialization** — выбранный профиль компетенций General Agent на конкретной фазе.
- **Subagent** — отдельный worker execution для ограниченного поручения, а не новая постоянная идентичность продукта.
- **Role** — функциональная ответственность worker: `architect`, `researcher`, `analyst`, `developer`, `coder`, `tester`, `qa`, `reviewer`, `manager`, `dispatcher`.
- **Delegation** — передача ограниченного поручения от Manager к worker с контрактом входа (`DelegationHandoffV2`) и результата (`DelegationResultV2`).
- **Manager** — единственный владелец декомпозиции, порядка, повторов, отмены, эскалации и итоговой приёмки (`approve_graph`).
- **Dispatcher** — предлагает план делегирования и распределение поручений (`decompose_tasks`); не выдаёт права и не принимает итоговую работу самостоятельно.

## 2. Интеграция с существующим runtime

Расширение встроено поверх существующих `teamOrchestrator.ts`, `contractValidator.ts`, `operationRegistry.ts` и `agentJournal.ts` без создания параллельного оркестратора или второй системы разрешений. Адаптеры `adaptHandoffV1ToV2` и `adaptHandoffV2ToV1` в `delegationEngine.ts` обеспечивают бесшовную совместимость между `AgentHandoffContract` v1 и `DelegationHandoffV2`.

## 3. Модель делегирования

1. General Agent / Manager получает задачу и критерии приёмки.
2. Playbook / Team Orchestrator определяет фазы, требуемые компетенции и допустимые формы делегирования.
3. Dispatcher предлагает ограниченный граф поручений (`PlannedSubtask[]`).
4. Manager + `validateDelegationGraph` проверяют граф: уникальность `delegation_id`, целостность `parent_delegation_id`, строгую ацикличность (Kahn topological sort по `dependency_ids` и родительским связям), глубину (`maxDepth`, `allowNested`), параллелизм и бюджеты.
5. Для каждого поручения формируются изолированный `buildWorkerContextSubset` (`taskContextPackage.ts`), пересечение полномочий (`computeDelegatedPermissionScope`) и `DelegationHandoffV2` + `AgentHandoffContract` v1.
6. Worker выполняет только свой `scope` и возвращает `WorkerResultContract` v1 + `DelegationResultV2`.
7. `validateDelegationResultV2` проверяет схему v2, соответствие IDs, фактические `confirmedReadFiles` / `confirmedChecks`, доказательства `evidence_refs` и жёстко отклоняет самоподтверждение воркера.
8. `reconcileDelegationResults` (исключительно Manager) выставляет `acceptance_state` (`accepted | rejected | needs_revision`).
9. General Agent формирует итоговый ответ только по подтверждённым результатам и зафиксированным артефактам.

## 4. Контракт поручения (v1 и v2)

Действующие контракты `docs/knowledge/schemas/agent-handoff.v1.schema.json` и `docs/knowledge/schemas/worker-result.v1.schema.json` полностью сохранены для текущего runtime (`GET /api/knowledge/schemas`). Расширение v2 описано в `docs/intelligence-architecture/schemas/delegation-handoff.v2.schema.json` и `docs/intelligence-architecture/schemas/delegation-result.v2.schema.json` и включает:
- `delegation_id` и `parent_delegation_id`;
- `execution_attempt_id` и `phase_id`;
- `objective` и `acceptance_criteria[]`;
- `specialization_ref` / `role_ref`;
- `playbook_ref` и `instruction_refs[]`;
- `task_context_package_ref` (`context_package_id`, `context_hash`);
- `allowed_skill_refs[]` и `allowed_tool_operations[]`;
- `permission_scope` (`read_only`, `allowed_tools`, `allowed_capabilities`, `write_scope_paths`);
- `dependency_ids[]`, `depth`, `deadline_ms`, `token_budget`, `tool_budget`;
- `output_schema_ref`, `cancellation_policy` и `v1_handoff` (при необходимости адаптации).

## 5. Ограничения графа

- Каждое поручение имеет одного родителя (`parent_delegation_id`) и явную цель (`objective`).
- Граф строго ацикличен (`validateDelegationGraph`); worker не может самовольно расширять граф.
- Вложенное делегирование запрещено по умолчанию (`allowNested: false`, `maxDepth: 1`) и включается только явной политикой.
- Ограничиваются глубина, число веток `fan_out`, циклы (`maxCycles`), длительность, токены и вызовы Tool.
- Параллельные workers получают изолированные контексты (`buildWorkerContextSubset`) и непересекающиеся `write_scope_paths`.
- Worker не может подтверждать собственный результат (`acceptance_state === 'accepted'` или `accepted_by_manager === true` от воркера отклоняется как нарушение контракта).
- Ошибка, `blocked`, `cancelled` или timeout воркера никогда не переводятся в `accepted`.

## 6. Контекст и полномочия

Worker получает минимальный изолированный подпакет (`buildWorkerContextSubset` в `server/orchestration/taskContextPackage.ts`): свою цель, критерии приёмки, совместимые `SkillRef`, минимальные файлы/выдержки, результаты зависимостей и свой `permission_scope`.

`computeDelegatedPermissionScope` вычисляет строгое пересечение прав:
`session.allowedTools ∩ parent.scope ∩ phase.scope ∩ ROLE_CONTRACTS[role]`.
Полномочия ребёнка никогда не могут стать шире родительских: если родитель или фаза имеет `readOnly: true`, дочернее поручение остаётся строго `readOnly: true` даже для роли `developer`.

## 7. Приёмка результата

`validateDelegationResultV2` и `reconcileDelegationResults` проверяют:
- соответствие `task_id` / `delegation_id` / `operation_id`;
- валидность по `docs/intelligence-architecture/schemas/delegation-result.v2.schema.json` и `docs/knowledge/schemas/worker-result.v1.schema.json`;
- фактически прочитанные файлы (`confirmedReadFiles`) и реально выполненные проверки (`confirmedChecks`);
- `evidence_refs[]` и отсутствие самоприёмки воркером;
- критерии приёмки и конфликты между результатами нескольких веток.

Статус worker `completed` означает завершение работы воркера, но финальная приёмка (`accepted | rejected | needs_revision`) принадлежит исключительно Manager.

## 8. Отмена и сбои

У каждого поручения есть `operation_id`, `parent_operation_id`, `deadline_ms`, терминальный статус и запись в `Decision Trace` + `Agent Journal`. Функция `collectCascadeCancellationIds` определяет все дочерние и зависимые поручения для каскадной отмены при остановке родителя. Повтор возможен только в пределах лимита `maxCycles` и безопасной retry policy.

## 9. Статус и закрытые вопросы

1. Сопоставление `AgentHandoff` / `WorkerResult` v1 с `DelegationHandoffV2` / `DelegationResultV2` выполнено с двусторонними адаптерами без поломки v1.
2. Ацикличность графа, запрет вложенного делегирования по умолчанию и пересечение полномочий реализованы в `server/orchestration/delegationEngine.ts`.
3. `teamOrchestrator.ts` и `playbookEngine.ts` (`fan_out`) интегрированы с `TaskContextPackage`, `validateDelegationGraph`, `computeDelegatedPermissionScope` и `reconcileDelegationResults`.
4. Локальный endpoint `POST /api/intelligence/delegation/validate` и интерактивный тестер в `src/pages/ai-resources/IntelligenceLibraryPage.tsx` позволяют проверять графы и пересечение прав офлайн.
