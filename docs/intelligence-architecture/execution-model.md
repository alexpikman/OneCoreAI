# Execution Model

Статус: **Approved**. Жизненный цикл, Preflight Snapshot, Dynamic Runtime Resolver, 4-слойная модель авторизации (deny-overrides), Control Layer, привязанные к хешу одноразовые тикеты подтверждения, дедупликация/идемпотентность и Decision Trace реализованы и проверены в локальном runtime.

## 1. Компоненты

| Компонент | Ответственность | Реализация |
|---|---|---|
| Intent Resolver | Определяет Intent, оценку соответствия и альтернативы | `server/orchestration/controlLayer.ts` |
| Playbook Resolver | Находит совместимый Playbook и разрешает ссылки | `server/orchestration/playbookResolver.ts`, `server/orchestration/controlLayer.ts` |
| Preflight Resolver | Проверяет потенциальные специализации, зависимости и политики | `server/orchestration/playbookValidator.ts`, `server/orchestration/playbookResolver.ts` |
| Registry | Предоставляет версионируемые сущности и связи | `server/orchestration/capabilityContracts.ts`, `server/orchestration/playbookSchemaRegistry.ts`, `server/orchestration/skillRegistry.ts` |
| Playbook Engine | Управляет фазами, переходами, бюджетами и состоянием | `server/orchestration/playbookEngine.ts` |
| Runtime Resolver | Выбирает специализацию для текущей фазы | `server/orchestration/playbookResolver.ts` |
| Control Layer | Проверяет каждую операцию Tool до исполнения и сверяет эффекты после | `server/orchestration/controlLayer.ts` |
| Execution Engine | Выполняет разрешённую операцию с локальными адаптерами | `server/orchestration/playbookEngine.ts`, `server/projectAgent.ts`, `server/verificationGate.ts` |
| Decision Trace | Фиксирует решения, проверки, запросы и результаты | `server/orchestration/decisionTrace.ts` |

Playbook Engine и Execution Engine — логически отдельные модули с явным контрактом (`server/orchestration/controlLayer.ts`); они исполняются в одном локальном процессе без сетевых зависимостей.

## 2. Жизненный цикл

1. Принять задачу и доступный контекст (`runPlaybook` + `buildTaskContextPackage`).
2. Разрешить Intent; сохранить оценку соответствия и альтернативы (`resolveExecutionIntent` + событие `intent_resolution`).
3. Выбрать Playbook по критериям совместимости (`selectExecutionPlaybook` + событие `playbook_selection`).
4. Выполнить Preflight: разрешить зависимости, проверить кандидатов, Skills, Tools, `schema_ref`, политики и бюджеты (`validatePlaybook`, `runPlaybookPreflight`). При отказе фиксируется `preflight_refusal` со `snapshot_id: null`.
5. Сформировать неизменяемый `ExecutionSnapshot` (`snapshotId`, версии Playbook/фаз/ролей/инструментов, допустимые кандидаты).
6. Перед каждой фазой выполнить Dynamic Runtime Resolution (`resolveRuntimeSpecialization` с режимами `fixed`, `agent_choice`, `system_choice`) и записать `specialization_selection`.
7. Сформировать вход фазы / изолированный `TaskContextPackage` и передать работу выбранной специализации.
8. Каждую операцию провести через Control Layer (`executeThroughControlLayer`).
9. Проверить `expected_outputs` по `schema_ref`, `exit_condition` и `transitions` (сверху вниз).
10. Зафиксировать терминальное событие Decision Trace (`execution_completed`, `execution_failed` или `execution_cancelled`).

## 3. Preflight

Каждый кандидат специализации обязан самостоятельно покрывать все обязательные компетенции фазы и иметь необходимые Skills, Tools и доступные операции (`ROLE_CONTRACTS` в `server/orchestration/roleContracts.ts`). Нельзя объединять неполное покрытие нескольких кандидатов.

Preflight не выбирает фактическую специализацию для `agent_choice` или `system_choice`, а фиксирует множество допущенных кандидатов, из которых Runtime Resolver делает выбор непосредственно перед фазой с учётом актуальных ограничений проекта и режима.

## 4. Execution Snapshot

`ExecutionSnapshot` закрепляет:
- ID и версию Playbook;
- версии фаз и связанных сущностей;
- допустимые специализации и основания совместимости по каждой фазе;
- ссылки на Role, Skill, Tool и Capability Contract (`capabilityContracts.ts`);
- ссылки на Instruction и Schema (`playbookSchemaRegistry.ts`);
- политики `Permission` и `Guardrail` на момент запуска;
- исходный контекстный пакет (`TaskContextPackage`) и бюджеты (`budgets`).

Snapshot фиксирует допустимое пространство, но не подменяет живую проверку: перед каждой фазой и перед каждой операцией Control Layer повторно проверяет актуальные разрешения проекта (`assertProjectToolAllowed`) и политики безопасности.

## 5. Runtime Resolver

Перед каждой фазой `resolveRuntimeSpecialization` получает требования фазы и актуальные входы, рассматривает только кандидатов из `ExecutionSnapshot`, проверяет актуальные ограничения проекта и `read_only`, выбирает специализацию по `fixed` / `agent_choice` / `system_choice` и записывает `specialization_selection` в Decision Trace. Смена специализации не может расширять разрешённые операции или ослаблять Guardrails.

## 6. Authorization, Guardrails и Confirmation

Authorization — формальная 4-слойная детерминированная функция (`evaluateCapabilityAuthorization` в `server/orchestration/controlLayer.ts`):

`is_authorized(operation, arguments, context) -> allow | deny`

Эффективный доступ последовательно сужается с семантикой **deny-overrides** по слоям:
1. `GlobalPolicy` (системные запреты, read-only / allowSideEffects-запрет мутаций);
2. `UserSessionRights` (права текущей сессии и Bearer-контекст);
3. `PlaybookRestrictions` (требования фазы, `read_only`, допустимые `required_tools`);
4. `ModeRestrictions` (`read` / `write` / `command` и проектный allowlist `assertProjectToolAllowed`).

Guardrail проверяется отдельно (`evaluateOperationGuardrails` + `godModeGuard.ts` + containment/path traversal checks) и может запретить операцию независимо от Authorization.

Confirmation — отдельное риск-ориентированное условие выполнения уже разрешённой операции. Тикет (`ConfirmationTicket`, `issueConfirmationTicket` / `consumeConfirmationTicket`) криптографически привязан к `operation_id`, канонизированному SHA-256 `args_hash` и `context_hash`, имеет TTL и строго одноразовый статус (`pending -> approved -> consumed` либо `denied` / `timed_out` / `revoked`). Отказ, истечение срока или отзыв не превращаются в разрешение, а подмена аргументов или повторное использование тикета отклоняются.

## 7. Control Layer

Перед и после каждой операции `executeThroughControlLayer` в `server/orchestration/controlLayer.ts` выполняет 10 шагов:
1. Разрешает Tool и версию Capability Contract (`resolveCapabilityContract` из `server/orchestration/capabilityContracts.ts`).
2. Валидирует аргументы по `input_schema` через Ajv Draft 2020-12.
3. Проверяет объявленные `effects[]`.
4. Выполняет 4-слойную `Authorization` (`deny-overrides`) для конкретной операции и аргументов.
5. Проверяет `Guardrails` (filesystem containment/symlink check, критические пути, опасные shell-шаблоны, секреты).
6. Проверяет/погашает одноразовый `ConfirmationTicket`, привязанный к `args_hash` и `context_hash`.
7. Применяет лимиты, отмену (`AbortSignal`) и дедупликацию по `idempotency_key` (повтор с теми же аргументами возвращает сохранённый результат; конфликт аргументов отклоняется).
8. Передаёт операцию реальному исполнителю (`projectAgent.ts`, `verificationGate.ts`).
9. Валидирует выход по `output_schema` и сверяет наблюдаемые эффекты с объявленным контрактом (`verifyObservedEffects`; расхождение помечается как `effect_violation` и контролируемый отказ).
10. Записывает подробное событие `tool_operation` (без секретов) в `Decision Trace`.

## 8. Outputs и переходы

- Каждый обязательный `expected_output` валидируется по JSON Schema 2020-12 через `playbookSchemaRegistry.ts`.
- Отсутствие обязательного `output` или несоответствие схеме блокирует переход (`blocked`).
- `exit_condition` опциональна; если задана, должна быть истинна для нормального выхода.
- `transitions` проверяются сверху вниз (DSL `evaluatePlaybookExpression`); выбирается первый истинный переход.
- Отсутствие подходящего перехода завершает запуск контролируемым отказом или эскалацией.

## 9. Отказы и отмена

Runtime строго различает коды и причины терминальных состояний: `validation_failure`, `authorization_denial`, `guardrail_denial`, `confirmation_denied` / `confirmation_timeout` / `confirmation_revoked`, `effect_violation`, `tool_timeout` / `tool_failure`, `budget_exceeded`, `cancellation` и `output_validation_failure`.

Компенсация (`fs.project.undo` -> `undoLastProjectAction`) регистрируется как явный контракт отката и проверяется через `VerificationGate`.

## 10. Статус и закрытые вопросы

1. Алгебра `Authorization` (4 слоя с `deny-overrides`) формализована и протестирована в `server/orchestration/controlLayer.ts`.
2. Риск-модель и одноразовые тикеты `Confirmation` с привязкой к `args_hash` и `context_hash` реализованы.
3. Контракты компенсации (`fs.project.undo` / `undoLastProjectAction`) подключены и верифицируются.
4. Runtime enforcement пути ФС (`safeResolveInside`), shell-команд, секретов и сверки фактических эффектов работает локально.
5. Живой отзыв политик/инструментов проекта между фазами перепроверяется в `Runtime Resolver` и `Control Layer`.
6. Локальный API: `GET /api/intelligence/capabilities`, `GET /api/intelligence/traces`, `GET /api/intelligence/traces/:attemptId` (под Bearer-аутентификацией), интерактивный просмотр доступен на странице `Intelligence Library` (`src/pages/ai-resources/IntelligenceLibraryPage.tsx`).
