# Playbook Schema

Статус: **Approved**. Структура, JSON Schema 2020-12 и полный runtime-контур Playbook Engine реализованы и проверены: статический и графовый валидатор (`playbookValidator`), preflight `Execution Snapshot` + динамический `Runtime Resolver`, runtime-валидация payload по `schema_ref` (`playbookSchemaRegistry`), интерактивное ожидание `DecisionPoint` / `WaitPolicy` (pause/resume, timeout, cancel, revoke) и безопасный исполнитель `execution` с Control Layer (`playbookEngine`).

## 1. Назначение и область действия

Playbook — версионируемый сценарий выполнения Intent. Он описывает входы, требования к контексту, фазы, выбор исполнителей, переходы, результаты, бюджеты, эскалацию и наблюдаемость. Playbook не содержит копий системных промптов и не выдаёт исполнителю права доступа. Фактические права определяются runtime-контрактами и механизмами разрешений.

JSON Schema находится в `docs/intelligence-architecture/schemas/playbook.v1.schema.json`. Она является канонической спецификацией Playbook v1 и проверяется `playbookValidator` / `playbookEngine` отдельно от `docs/knowledge/schemas/`, чтобы загрузчик `loadKnowledgeSchemas()` обслуживал контракты Handoff/WorkerResult v1 без смешения пространств имён.

## 2. Корневой объект

Корневой объект имеет `additionalProperties: false` и содержит только следующие поля:

| Поле | Тип | Требование | Назначение |
|---|---|---|---|
| schema_version | integer, const 1 | required | Версия формата |
| id | string, 1–120 символов | required | Стабильный идентификатор |
| version | string, semver | required | Версия Playbook |
| name | string, 1–200 символов | required | Отображаемое имя |
| description | string, 1–4000 символов | required | Назначение |
| status | enum | required | draft, review, approved, deprecated |
| intent | IntentRef | required | Идентификатор и версия класса задачи |
| entry_phase_id | PhaseId | required | Единственная точка входа |
| inputs | InputSpec[] | required | Входные данные |
| context_requirements | ContextRequirement[] | required | Требования к контексту; пустой массив допустим |
| phases | Phase[] | required, non-empty | Граф фаз |
| decision_points | DecisionPoint[] | required | Точки выбора; пустой массив допустим |
| escalation | EscalationPolicy | required | Правила эскалации |
| observability | ObservabilitySpec | required | Правила наблюдаемости |
| budgets | BudgetSpec | required | Общие лимиты |
| metadata | Metadata | optional | Авторство и классификация |

Все объектные структуры, определённые этой спецификацией, закрыты: `additionalProperties: false`. Исключение — JSON Schema как внешняя мета-схема не встраивается в InputSpec; входные значения описываются ссылкой SchemaRef.

### 2.1 Ссылочные типы

- `IntentRef`, `SchemaRef`: объект `{ id: string, version: semver }`.
- `PhaseId`, `SpecializationRef`, `RoleRef`, `ModeRef`, `SkillRef`, `CompetencyRef`, `ToolRef`: непустые строки с ограничением длины 1–120 символов.
- Массивы идентификаторов не должны содержать дубликаты.

## 3. InputSpec

Объект закрыт и содержит:
- `id: string` — обязательный стабильный идентификатор;
- `type: string` — обязательный тип входа;
- `required: boolean` — обязательный признак обязательности;
- `description: string` — обязательное описание;
- `schema_ref: SchemaRef` — обязательная версия схемы входного значения;
- `default_value: JSON value` — необязательное значение по умолчанию.

Неизвестные поля запрещены. Если `required=true`, отсутствие значения является ошибкой входной валидации; значение по умолчанию не отменяет проверку типа и Schema.

## 4. ContextRequirement

Объект закрыт и содержит:
- `source: enum("artifacts", "context", "budgets")` — обязательный источник;
- `path: string` — обязательный путь внутри объявленного источника;
- `required: boolean` — обязательный признак необходимости;
- `description: string` — обязательное объяснение;
- `on_missing: enum("block", "escalate", "continue")` — обязательное поведение при отсутствии.

Путь проверяется по Schema соответствующего источника. Произвольный доступ к файловой системе, окружению или неописанным данным этим полем не предоставляется.

## 5. Phase и выбор исполнителя

Каждая фаза — закрытый объект со следующими полями:

| Поле | Тип | Требование |
|---|---|---|
| id | PhaseId | required |
| name | string | required |
| activity_type | enum: analysis, execution, verification | required |
| required_competencies | CompetencyRef[] | required, non-empty |
| selection | enum: fixed, agent_choice, system_choice | required |
| fixed_specialization | SpecializationRef | conditional |
| allowed_specializations | SpecializationRef[] | conditional |
| role | RoleRef | required |
| mode | ModeRef | required |
| skills | SkillRef[] | required |
| required_tools | ToolRef[] | required |
| required_capabilities | string[] | required |
| read_only | boolean | required |
| entry_condition | Expression | optional |
| exit_condition | Expression | optional |
| next | PhaseId или TerminalState | conditional |
| transitions | Transition[] | conditional |
| on_failure | FailureTransition | optional |
| expected_outputs | OutputSpec[] | required |
| budgets_override | BudgetSpec | optional |
| retry_limit | integer >= 0 | optional |
| fan_out | FanOutSpec | optional |

Правила selection:
- `fixed`: `fixed_specialization` обязателен; `allowed_specializations` запрещён.
- `agent_choice`: `fixed_specialization` запрещён; `allowed_specializations` может отсутствовать или быть непустым.
- `system_choice`: `fixed_specialization` запрещён; `allowed_specializations` обязателен и непуст.
- Поля, несовместимые с выбранным режимом, отклоняются.

### 5.1 Строгий допуск кандидатов

Допуск выполняется до ранжирования. Кандидат допускается только если одновременно выполнены все условия:
1. Кандидат покрывает **все** элементы `required_competencies` (hasAll).
2. Кандидат имеет все обязательные `skills` (hasAll).
3. Кандидат предоставляет все `required_tools` и `required_capabilities` (hasAll); capability сравнивается с фактическим идентификатором capability.
4. Ограничение `read_only` совместимо с реальным `ROLE_CONTRACTS.readOnly`: фаза с `read_only=true` допускает только read-only роль; фаза с `read_only=false` не должна считать read-only роль способной выполнять требуемые записи/побочные эффекты.
5. Специализация соответствует selection и, если задан, `allowed_specializations`.

Набор фактических capabilities берётся из `ROLE_CONTRACTS.allowedCapabilities`; нельзя выводить права из имени роли, Skills, описания задачи или ранга. Каждый кандидат самостоятельно должен покрывать полный набор требований: суммирование компетенций нескольких кандидатов не считается допуском одного исполнителя. Ранжирование, scoring и tie-break выполняются только среди кандидатов, прошедших все проверки допуска. Если множество допущенных кандидатов пусто, фаза не запускается и применяется явно заданный путь отказа/эскалации.

### 5.2 Контролируемое параллельное разветвление (`fan_out`)

Опциональное поле `fan_out` (`FanOutSpec`) на фазе описывает ограниченное параллельное выполнение веток без нарушения границ безопасности:
- обязательные лимиты: `max_concurrency` (лимит одновременных веток) и `max_branches` (лимит общего числа веток);
- источник веток: явный массив `branches[]` (`FanOutBranch`) и/или путь `source_path` (`context.*` | `artifacts.*`);
- запрет вложенности: `allow_nested` может быть только `false` (максимальная глубина `fan_out = 1`, вложенный `fan_out` отклоняется статически и в runtime);
- изоляция артефактов: каждая ветка получает снимок `artifacts` и сохраняет результаты под собственным ключом (`artifacts.branches[branchId]` и агрегат `artifacts.fan_out[phaseId]`), не перезаписывая соседние ветки;
- защита от runaway fan-out: при превышении `max_branches`, системных ограничений, вложенности или глобального бюджета `budgets.max_phases` запуск новых веток прекращается, фиксируется причина в `agentJournal` и формируется эскалация на роль `role.manager`; при 0 завершённых веток прогон переводится в `blocked`, при наличии успешно завершённых веток — в `partial`.

## 6. Переходы, граф и терминальные состояния

Закрытый набор `TerminalState`:

- `completed` — Playbook успешно завершён;
- `failed` — выполнение завершилось ошибкой;
- `blocked` — продолжение невозможно из-за невыполненного обязательного условия или запрета;
- `cancelled` — выполнение отменено внешним субъектом;
- `escalated` — управление передано человеку/внешнему обработчику.

Значение `done` недопустимо. В поле `next` и в `Transition.target` допускается либо ID существующей фазы, либо одно из пяти значений TerminalState. ID фазы не может совпадать с зарезервированными значениями TerminalState; строка `done` не является терминальным состоянием и не может использоваться как цель.

`Transition` — закрытый объект:
- `when: Expression | "always"` — обязательное условие;
- `target: PhaseId | TerminalState` — обязательная цель.

Для каждой фазы должно быть задано ровно одно из `next` или `transitions`. `transitions` — непустой массив; условия проверяются по порядку, выбирается первое истинное. `always` может присутствовать не более одного раза и только последним. Если все условия ложны и `always` отсутствует, применяется явно определённая политика отказа/эскалации; неявный переход запрещён.

### 6.1 Статическая валидация графа

До исполнения валидатор обязан проверить:
1. `entry_phase_id` указывает ровно на одну существующую фазу; это единственная точка входа.
2. ID фаз уникальны.
3. Каждая фаза достижима из `entry_phase_id` по рёбрам `next` и `transitions`. Недостижимые фазы запрещены.
4. Каждая ссылка на фазу разрешается; каждая терминальная цель принадлежит TerminalState.
5. Каждая фаза имеет детерминированный выход: ровно одно из `next` или `transitions`, а у transitions корректный fallback через последний `always` либо явно определённую политику отказа.
6. Обратные рёбра и циклы разрешены только если цикл ограничен явным `retry_limit` фазы и/или конечным бюджетом повторов Playbook. Неограниченный цикл запрещён.
7. Проверяются дубликаты рёбер и конфликтующие/недостижимые условия, насколько это возможно статически.

JSON Schema проверяет локальную структуру и условные ограничения объекта. Уникальность ID, ссылочную целостность, достижимость, циклы и положение `always` проверяет отдельный статический анализатор графа; эти свойства нельзя считать обеспеченными одним `additionalProperties` или проверкой типов.

### 6.2 Ошибки и точки ожидания

Для каждой точки ожидания реализация обязана определять исходы:
- `timeout`: по истечении положительного `timeout_ms` из WaitPolicy ожидание прекращается и применяется `on_timeout`. Бесконечное ожидание без timeout запрещено.
- `cancel`: внешний `AbortSignal`/отмена через `OperationRegistry` прекращает ожидание и дочерние операции; применяется `on_cancel=cancelled`.
- `revoked`: отзыв разрешения, контекста или доступа немедленно прекращает зависимое действие; повторный запрос к отозванному ресурсу запрещён и применяется `on_revoked`.

При гонке событий применяется первое атомарно зафиксированное терминальное событие. После терминального состояния новые переходы и побочные эффекты не запускаются.

## 7. Expression DSL

Expression — закрытая рекурсивная структура. Разрешены только операторы `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `and`, `or`, `not`, `in`, `exists`.

- Сравнение: `{ op, left, right }`, где операнды — литерал или ссылка на путь.
- Логика: `{ op: "and" | "or", args: Expression[] }`; отрицание: `{ op: "not", arg: Expression }`.
- Проверка членства: `{ op: "in", value: Operand, set: Operand }`.
- Проверка существования: `{ op: "exists", path: Path }`.
- Operand: либо `{ path: Path }`, либо типизированный JSON-литерал `{ value: JSON value }`.
- Path допускает только корни `artifacts.*`, `context.*`, `budgets.*`; каждый сегмент пути проверяется по Schema источника.

Произвольный код, eval, вызов функций, динамические имена полей и доступ к неописанным источникам запрещены. Неизвестный оператор или источник отклоняется.

## 8. DecisionPoint

Закрытый объект:
- `id: string` — required;
- `phase_id: PhaseId` — required;
- `description: string` — required;
- `options: DecisionOption[]` — required, non-empty;
- `default_option_id: string` — optional;
- `awaits_external_input: boolean` — required;
- `wait_policy: WaitPolicy` — required, если awaits_external_input=true; запрещён, если false.

WaitPolicy — закрытый объект: `timeout_ms: integer >= 1`, `on_timeout: enum("blocked", "failed", "escalated")`, `on_cancel: const "cancelled"`, `on_revoked: enum("blocked", "escalated")`. Истечение timeout_ms запускает on_timeout; внешний AbortSignal/OperationRegistry запускает on_cancel и прекращает дочерние операции; отзыв разрешения, контекста или доступа запускает on_revoked и запрещает повторный доступ к отозванному ресурсу. Первое атомарно зафиксированное терминальное событие выигрывает гонку.

DecisionOption — закрытый объект `{ id: string, description: string }`; ID вариантов уникальны в пределах точки. Если задан default_option_id, он обязан ссылаться на существующий вариант.

## 9. OutputSpec

Закрытый объект:
- `id: string` — required, стабильный идентификатор результата;
- `schema_ref: SchemaRef` — required;
- `required: boolean` — required;
- `description: string` — required.

Отсутствие обязательного результата или ошибка его Schema блокирует переход. Проверяется только объявленный набор outputs; не каждая фаза обязана создавать отдельный Artifact.

## 10. Бюджеты и эскалация

### 10.1 BudgetSpec

Закрытый объект. Поля: `max_phases`, `max_tool_calls`, `max_tokens`, `max_duration_ms`, `max_retries`; все обязательны, целые числа больше нуля. `budgets_override` фазы может только ужесточать соответствующие лимиты Playbook. Бюджет повторов конечен и участвует в ограничении циклов.

### 10.2 EscalationPolicy

Закрытый объект:
- `enabled: boolean` — required;
- `triggers: string[]` — required (пустой массив допустим только при enabled=false);
- `target: string` — required;
- `channel: string` — required;
- `timeout_ms: integer >= 1` — required;
- `on_no_response: enum("blocked", "failed", "cancelled")` — required;
- `resume_options: enum("resume", "restart", "terminate")[]` — required.

Превышение бюджета не разрешает автоматически расширять лимиты. Эскалация не предоставляет дополнительных permissions.

## 11. ObservabilitySpec

Закрытый объект:
- `level: enum("minimal", "standard", "verbose")` — required;
- `events: string[]` — required, non-empty;
- `include_artifact_refs: boolean` — required;
- `include_expression_results: boolean` — required;
- `retention_days: integer >= 1` — required.

Наблюдаемость не должна записывать секреты, значения секретных полей или содержимое, запрещённое политикой доступа.

## 12. Статус и итоги

Спецификация переведена в статус **Approved**. Все ключевые требования Playbook v1 реализованы в runtime и подтверждены интеграционными тестами:
- JSON Schema Draft 2020-12 + статический/графовый валидатор и допуск `hasAll` (`server/orchestration/playbookValidator.ts`);
- runtime-валидация `inputs` и `expected_outputs` по версионированным `schema_ref` (`server/orchestration/playbookSchemaRegistry.ts`);
- preflight-снимок кандидатов `Execution Snapshot` (без преждевременной фиксации выбора) и динамический `Runtime Resolver` для `fixed` / `system_choice` / `agent_choice` (`server/orchestration/playbookResolver.ts`);
- условные переходы `transitions` + Expression DSL, ограниченный параллельный `fan_out` с изоляцией артефактов и эскалацией на `role.manager`;
- интерактивное ожидание `DecisionPoint` (`awaits_external_input`) с `WaitPolicy` (`timeout_ms`, `on_timeout`, `on_cancel=cancelled`, `on_revoked`) и атомарным победителем гонки событий (`submitPlaybookDecision`, `revokePlaybookDecisionAccess`, `cancelPlaybookRun`);
- безопасный встроенный исполнитель `execution` с Control Layer (проверка `read_only`, `allowSideEffects`, `ROLE_CONTRACTS` / `isProjectToolAllowed`, guardrails `godModeGuard` и подтверждённая запись/запуск команд через `projectAgent`).

Схема расположена в `docs/intelligence-architecture/schemas/playbook.v1.schema.json` и используется `playbookValidator`, тогда как `loadKnowledgeSchemas()` в `docs/knowledge/schemas/` по-прежнему обслуживает approved v1 runtime-контракты Agent Handoff и Worker Result.
