# Code Audit — первый вертикальный сценарий

Статус: **Approved / read-only v1** (`playbook.code_audit`).

## 1. Цель

Проверить сквозную архитектуру General Agent на реальной задаче без риска изменения проекта. Сценарий `playbook.code_audit` в `server/orchestration/playbookValidator.ts`, `server/orchestration/playbookEngine.ts` и `server/orchestration/controlLayer.ts` обеспечивает маршрутизацию по намерению (`resolveExecutionIntent` / `selectPlaybookForIntent`), независимый допуск ролей, строгую schema validation артефактов, 10-шаговый Control Layer и полную трассировку в `Decision Trace`.

## 2. Intent

`code_audit`: анализ существующего кода, выявление дефектов, рисков и пробелов проверки без изменения файлов проекта.

Входы (`playbook.inputs`):
- `objective` (`schema.objective@1.0.0`) — цель аудита;
- корень проекта (`projectId`) и доступная файловая область;
- опциональные ограничения, глубина проверки и безопасная read-only команда тестирования (`context.testCommand`) в `POST /api/intelligence/playbook/run`.

## 3. Фазы и независимые роли

| Фаза | activity_type | Требуемые компетенции | Роль (`roleContracts.ts`) | Специализация | Ожидаемый результат |
|---|---|---|---|---|---|
| `analyze` | `analysis` | `code_analysis`, `architecture_analysis` | `role.analyst` (`docs/knowledge/roles/analyst.md`) | `specialist.analysis` | `analysis_report` (`schema.analysis_report@1.0.0`) |
| `test` | `verification` | `test_execution`, `regression_testing` | `role.tester` (`docs/knowledge/roles/tester.md`) | `specialist.qa` | `test_report` (`schema.test_report@1.0.0`) |
| `review` | `verification` | `code_review`, `quality_assessment` | `role.reviewer` (`docs/knowledge/roles/reviewer.md`) | `specialist.qa` | `review_report` (`schema.review_report@1.0.0`) |

Независимость ревью гарантируется отдельным read-only контрактом `role.reviewer` (таблица `ROLE_CONTRACTS` в `server/orchestration/roleContracts.ts` и регламент `docs/knowledge/roles/reviewer.md`). Каждый выбор роли, допуск и прерывание фиксируются в `server/orchestration/decisionTrace.ts`.

## 4. Read-only ограничения и Control Layer

- Фазы `analyze`, `test` и `review` работают с `read_only: true`.
- Запрещены запись (`fs.project.write_file`), удаление (`fs.project.delete_file`), переименование и установка зависимостей.
- Операции `fs.project.list_files` и `fs.project.read_file` проходят через `executeThroughControlLayer` (`server/orchestration/controlLayer.ts`) с проверкой проекта, бюджета вызовов и автоматической редакцией секретов (`scrubTraceString`).
- Запуск `process.project.exec` в фазе `test` разрешается в `mode.verify` **только** при одновременном соблюдении условий:
  - роль фазы — `tester` или `qa`;
  - команда прошла строгий allowlist `validateReadOnlyAuditCommand()` (запрещены `;`, `|`, `&`, `<`, `>`, `` ` ``, `$(`, флаги `--write`/`--fix`/`-w`/`-u`/`--update` и команды установки/изменения/удаления);
  - в проекте разрешён инструмент `run_command` и передано разрешение `allowSideEffects: true`.
- При отсутствии подтверждённой read-only команды или отключённом `run_command` фаза честно фиксирует `status: "skipped"` или `"blocked"` и список `limitations` без фейковых кодов возврата.

## 5. Artifacts и Ajv Schema Validation

Схемы определены в `server/orchestration/playbookSchemaRegistry.ts` и валидируются между фазами:
- `schema.analysis_report@1.0.0`: `phaseId`, `roleId`, `inspectedFilesCount`, `inspectedFiles`, `limitations[]`, `summary`, и массив реальных находок `findings[]` с `id`, `severity`, `title`, `file`, `line`, `evidence` (с замаскированными секретами), `impact`, `recommendation`. При чистом коде массив `findings` пуст (синтетические находки запрещены).
- `schema.test_report@1.0.0`: `phaseId`, `roleId`, `status` (`passed` | `failed` | `skipped` | `blocked`), `commands[]` (`command`, `status`, `exitCode`, `durationMs`, `output`, `readOnlyVerified`, `reason`), `limitations[]`, `summary`.
- `schema.review_report@1.0.0`: `phaseId`, `roleId`, `completenessPassed`, `confirmedDefects[]`, `hypothesesAndRisks[]`, `falsePositivesFiltered[]` (отсев неподтверждённых находок, не опирающихся на реально прочитанные файлы и `evidence`), `priorities[]`, `residualRisks[]`, `summary`, `finalReport`.

## 6. Интеграция в API, UI и тесты

- API: `GET /api/intelligence/playbook` (`codeAuditPlaybook`), `POST /api/intelligence/playbook/validate`, `POST /api/intelligence/playbook/run` с `playbookId: "playbook.code_audit"`, а также `GET /api/intelligence/traces/:attemptId` в `server/app.ts`.
- UI: переключатель `Code Audit (playbook.code_audit)` и карточки артефактов `analysis_report` / `test_report` / `review_report` в `src/pages/ai-resources/IntelligenceLibraryPage.tsx`.
- Интеграционное покрытие: `tests/integration.test.ts` проверяет сценарий с реальными уязвимостями, чистый проект без выдуманных находок, отсев ложноположительных срабатываний, блокировку мутирующих команд, исполнение read-only тестов и запись полной цепочки в Decision Trace.

## 7. За рамками read-only v1 (следующий этап)

Контролируемый write-путь (специализация `developer` с `write_file_proposal`, одноразовыми `ConfirmationTicket` с привязкой к `args_hash`/`context_hash`, `fs.project.undo` и повторной верификацией независимым `role.reviewer`) выполняется только через отдельные write-плейбуки и не входит в `playbook.code_audit` v1.
