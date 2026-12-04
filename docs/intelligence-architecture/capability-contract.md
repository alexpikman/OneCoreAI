# Capability Contract

Статус: **Approved**. Каноническая JSON Schema, встроенный реестр контрактов операций OneCoreAI, 4-слойная авторизация, проверка входных/выходных схем, привязанные к хешу тикеты подтверждения, идемпотентность, компенсация и сверка наблюдаемых эффектов реализованы и проверены.

JSON Schema контракта: `docs/intelligence-architecture/schemas/capability-contract.v1.schema.json`.
Реализация реестра и Control Layer: `server/orchestration/capabilityContracts.ts`, `server/orchestration/controlLayer.ts`.
API-инспекция контрактов: `GET /api/intelligence/capabilities`.

## 1. Назначение

Каждый Tool публикует набор версионированных операций. Операция имеет типизированные JSON-схемы входов/выходов (Draft 2020-12), декларацию ожидаемых побочных эффектов, требования `Authorization`, `Guardrails`, политику подтверждения (`ConfirmationPolicy`), правила идемпотентности, отмены, компенсации и наблюдаемости.

## 2. Структура Tool

Каждая запись `docs/intelligence-architecture/schemas/capability-contract.v1.schema.json` включает:
- `schema_version` (`1`), `tool_id`, `version` (semver), `status` (`draft | approved | deprecated`);
- `operations[]` — перечень операций инструмента;
- `runtime_requirements` — требуемые права проекта, режим выполнения и изоляция среды;
- `enforcement_profile` — профили защиты (`filesystem`, `process`, `network`, `secrets`, `external`);
- `observability` — обязательные события аудита, хеширование аргументов и редактирование секретов.

## 3. Структура Operation

| Поле | Назначение |
|---|---|
| `operation_id` | Стабильный ID операции (`fs.project.list_files`, `fs.project.read_file`, `fs.project.search_code`, `fs.project.write_file`, `fs.project.undo`, `process.project.exec`, `vcs.project.git`) |
| `input_schema` | JSON Schema 2020-12 аргументов операции (валидируется до выполнения) |
| `output_schema` | JSON Schema 2020-12 результата операции (валидируется после выполнения) |
| `effects[]` | Декларация ожидаемых побочных эффектов (`effect_type`, `scope`, `mutable`) |
| `required_authorization[]` | Требуемые типы доступа и области ресурсов |
| `guardrails[]` | Применимые запреты и инварианты |
| `confirmation_policy` | Риск-ориентированное правило подтверждения (`required`, `risk_level`, `mode_overrides`, `ttl_ms`) |
| `idempotency` | Режим (`none | key_dedup | content_idempotent`) и правила конфликта |
| `cancellation` | Поддержка отмены (`supported`, `abort_signal`, `partial_effects_possible`) |
| `compensation` | Контракт компенсации (`supported`, `compensation_operation_id`, `preconditions`) |
| `observability` | Уровень трассировки и обязательные поля доказательств |

## 4. Типы эффектов

Канонический словарь `docs/intelligence-architecture/schemas/capability-contract.v1.schema.json`:
- `filesystem.read`
- `filesystem.write`
- `filesystem.delete`
- `process.exec`
- `network.request`
- `secret.access`
- `external.side_effect`

Каждый эффект декларирует конкретную область (`scope`) и проверяется в `verifyObservedEffects` (`server/orchestration/controlLayer.ts`) против фактически наблюдённых эффектов выполнения.

## 5. Confirmation

`Confirmation` не выводится автоматически из `idempotent=false`. Политика учитывает риск операции (`low | medium | high | critical`), тип эффекта, область воздействия, режим (`PLAN` / `ACT` / `GOD`) и политику пользователя.

Одноразовый тикет подтверждения (`ConfirmationTicket`) в `controlLayer.ts`:
- привязывается к `operation_id`, канонизированному SHA-256 `args_hash`, `context_hash` и субъекту сессии;
- имеет ограниченный TTL (`expires_at`) и одноразовый статус (`pending`, `approved`, `denied`, `timed_out`, `revoked`, `consumed`);
- при любом изменении аргументов или контекста, истечении срока или повторном использовании жёстко отклоняется.

## 6. Idempotency, cancellation и compensation

- **Идемпотентность**: повторный вызов с тем же `idempotency_key` и идентичным `args_hash` возвращает сохранённый результат без повторных побочных эффектов; вызов с тем же ключом и другим `args_hash` отклоняется как конфликт (`idempotency_conflict`).
- **Отмена**: операции поддерживают `AbortSignal` через `OperationRegistry` и tree-aware завершение дочерних shell-процессов (`execProjectCommand`).
- **Компенсация**: для `fs.project.write_file` объявлен и реализован явный контракт компенсации `fs.project.undo` (`undoLastProjectAction` в `server/projectAgent.ts` + `VerificationGate` `verifyFileContent` / `verifyFileRemoved`). Несостоятельные заявления `reversible=true` без контракта компенсации запрещены схемой.

## 7. Enforcement

Control Layer проверяет аргументы и политику до исполнения. Runtime ограничивает и наблюдает фактические эффекты:
- `filesystem`: root containment через `safeResolveInside`, проверка симлинков, Windows reserved names, блокировка критичных конфигов и `.env` через `godModeGuard.ts`;
- `process`: изоляция `cwd` в корне проекта, санитизация переменных окружения (удаление `ONECORE_API_TOKEN`), таймауты, деструктивные guardrails и остановка дерева процессов;
- `secrets`: автоматическое редактирование секретов (`redactSensitivePayload`) в журналах, контекстных пакетах и Decision Trace;
- `external` / `git`: разделение read-only (`status`/`diff`/`log`) и мутаций с обязательным server approval ticket.

Несоответствие фактических наблюдаемых эффектов декларации контракта фиксируется как событие безопасности (`effect_violation`) и приводит к контролируемому отказу.

## 8. Статус

Спецификация переведена в статус **Approved**. JSON Schema (`docs/intelligence-architecture/schemas/capability-contract.v1.schema.json`), встроенный каталог контрактов (`server/orchestration/capabilityContracts.ts`), 10-шаговый `Control Layer` (`server/orchestration/controlLayer.ts`), endpoint `GET /api/intelligence/capabilities` и панель обзора контрактов в `src/pages/ai-resources/IntelligenceLibraryPage.tsx` реализованы и покрыты интеграционными тестами.
