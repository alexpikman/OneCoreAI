# Decision Trace

Статус: **Approved**. Формат событий, JSON Schema 2020-12, строгий порядок `seq`, фиксация `preflight_refusal` со `snapshot_id: null`, автоматическая редакция секретов, корреляция с `agentJournal` и API-эндпоинты просмотра реализованы и проверены.

JSON Schema трассировки: `docs/intelligence-architecture/schemas/decision-trace.v1.schema.json`.
Реализация: `server/orchestration/decisionTrace.ts`, интеграция в `server/orchestration/playbookEngine.ts`, `server/orchestration/controlLayer.ts`, `server/orchestration/teamOrchestrator.ts`.
API просмотра: `GET /api/intelligence/traces` и `GET /api/intelligence/traces/:attemptId`.

## 1. Назначение

`Decision Trace` — структурированный локальный журнал фактических решений и событий одного `execution attempt`. Он позволяет детерминированно восстановить, какой Intent и Playbook выбрала система, какие политики и ограничения проверила, какие Tool operations запросила и что реально произошло.

Trace не является `chain-of-thought` и не требует раскрытия скрытых рассуждений модели.

## 2. Обязательные поля события

Каждое событие валидируется по `docs/intelligence-architecture/schemas/decision-trace.v1.schema.json`:
- `event_id` — уникальный идентификатор события;
- `execution_attempt_id` — обязателен всегда, включая отказ до Snapshot;
- `seq` — монотонно возрастающий порядковый номер внутри `execution_attempt_id`;
- `snapshot_id` — `string | null` (строго `null` до успешного Preflight/Snapshot);
- `timestamp` — ISO-8601 время фиксации;
- `event_type` — канонический тип события;
- `actor` — `runtime | general_agent | specialization | worker | tool | manager | dispatcher | human`;
- `phase_id` — идентификатор фазы (или `null`);
- `decision` — выбранное действие, вариант или решение;
- `alternatives[]` — допустимые альтернативы с причинами выбора/отклонения;
- `evidence_refs[]` — ссылки на проверяемые факты, пути, хеши и версии контрактов;
- `policy_checks[]` — результаты проверок `Authorization`, `Guardrail`, `Confirmation` и `Schema`;
- `input_refs[]` / `output_refs[]` — ссылки на данные без копирования секретов;
- `status` (`ok | info | warning | blocked | failed | cancelled`) и `failure_code` (при отказе/сбое).

Поле `model_rationale` допускается только как необязательное краткое пояснение, никогда не используется вместо `evidence_refs` и хранится отдельно от проверенных фактов.

## 3. Типы событий

Канонический список `event_type` в `docs/intelligence-architecture/schemas/decision-trace.v1.schema.json`:
- `preflight_refusal`
- `intent_resolution`
- `playbook_selection`
- `specialization_selection`
- `phase_transition`
- `confirmation_request`
- `confirmation_response`
- `escalation`
- `tool_operation`
- `budget_event`
- `artifact_validation`
- `execution_completed`
- `execution_failed`
- `execution_cancelled`

## 4. Фиксация Tool operation

Для события `tool_operation` фиксируется структура `tool_operation`: `tool_id`, `operation_id`, `contract_version`, SHA-256 `args_hash`, `declared_effects[]`, `observed_effects[]`, `policy_summary` (`authorization`, `guardrails`, `confirmation`), `idempotency_key` / `deduplicated`, `duration_ms`, `outcome` и `failure_code`.

Все текстовые поля и метаданные событий автоматически проходят через санитизатор `redactSensitivePayload` в `server/orchestration/decisionTrace.ts` (редактирование `Bearer ...`, `apiKey`, `token=...`, `secret`, `password=...`, `-----BEGIN ... PRIVATE KEY-----`).

## 5. Отказ до Snapshot

При провале Preflight или входной валидации до создания `ExecutionSnapshot` функция `recordPreflightRefusal` создаёт событие `preflight_refusal` с обязательным `execution_attempt_id`, `snapshot_id: null`, кодом причины (`failure_code`), списком проверенных политик (`policy_checks[]`) и доступными альтернативами.

## 6. Целостность

- События одного `execution_attempt_id` имеют строгий монотонный порядок `seq` и уникальные `event_id`.
- Факт выполнения (`evidence_refs`, `policy_checks`, `tool_operation`) отделён от объяснения модели (`model_rationale`).
- Исторические события хранятся в append-only журнале попыток в памяти и файле `%ONECORE_HOME%/decision-traces.jsonl` с привязкой к `agentJournal` и не переписываются при последующем изменении настроек.
- В событиях фиксируются фактические версии контрактов и политик.
- Trace никогда не хранит секреты в открытом виде.

## 7. Статус

Спецификация переведена в статус **Approved**. JSON Schema (`docs/intelligence-architecture/schemas/decision-trace.v1.schema.json`), локальный трекер трасс (`server/orchestration/decisionTrace.ts`), интеграция в `playbookEngine.ts` / `controlLayer.ts` / `teamOrchestrator.ts`, HTTP API (`/api/intelligence/traces`, `/api/intelligence/traces/:attemptId`) и UI-просмотрщик на странице `Intelligence Library` реализованы и проверены тестами.
