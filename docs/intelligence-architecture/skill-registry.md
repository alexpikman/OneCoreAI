# Skill Registry — каталог и жизненный цикл навыков

Статус: **Approved**. Локальный реестр навыков, криптографический учёт provenance (`content_hash`), обязательный карантин при импорте, статический неисполняющий security-аудит `SKILL.md`, дедупликация, апрув/отзыв с сохранением `historical_hashes` и ranked matching реализованы и проверены.

JSON Schema реестра: `docs/intelligence-architecture/schemas/skill-registry.v1.schema.json`.
Реализация: `server/orchestration/skillRegistry.ts`.
API управления навыками: `GET /api/intelligence/skills`, `POST /api/intelligence/skills/import`, `POST /api/intelligence/skills/:skillId/approve`, `POST /api/intelligence/skills/:skillId/revoke`, `POST /api/intelligence/skills/match`.

## 1. Назначение

`Skill Registry` ведёт локальный каталог проверенных навыков (`%ONECORE_HOME%/skill-registry.json`), контролирует их происхождение и версии, изолирует непроверенные импорты и допускает к подбору только утверждённые (`approved`) навыки.

`Skill` — повторно используемая инструкция/методика. Он не является `Tool`, `Permission`, `Role` или `Playbook` и не может выдавать права на действия.

## 2. Источники

Поддерживаемые типы источников provenance (`docs/intelligence-architecture/schemas/skill-registry.v1.schema.json`):
- `builtin` — встроенные навыки OneCoreAI;
- `user_local` — пользовательские `SKILL.md` с локального диска;
- `local_directory` / `git_local` — локальные каталоги и локальные репозитории;
- `agent_generated` — навыки, подготовленные пользователем или General Agent на ревью;
- `archive_import` — локально распакованные пакеты.

Каждый импорт фиксирует `provenance`: `source_type`, `source_ref` (путь/локальный репозиторий без сетевых загрузок), `author`, `revision`, `imported_at`, `content_hash` (SHA-256).

## 3. Метаданные Skill

Каноническая запись в `docs/intelligence-architecture/schemas/skill-registry.v1.schema.json` содержит:
- `skill_id`, `name`, `description`, `version`, `format_version`;
- `provenance` и `content_hash` (SHA-256) + `historical_hashes[]`;
- `status`: `discovered | quarantined | review | approved | disabled | deprecated | rejected`;
- `trust_level`: `untrusted | community | reviewed | verified_internal`;
- `security_audit` (результат `inspectSkillMarkdown`: `passed`, `risk_score`, `findings[]`, `audited_at`);
- `review_record` (`reviewer`, `reviewed_at`, `decision`, `comment`);
- `tags[]`, `triggers[]`, `supported_tasks[]`, `required_competencies[]`, `compatible_roles[]`;
- `declared_tools[]`, `required_tool_operations[]`, `estimated_context_tokens`, `license`, `attribution`;
- `created_at`, `updated_at`, `last_verified_at`.

## 4. Жизненный цикл импорта

Реализованный конвейер в `server/orchestration/skillRegistry.ts`:
1. **Discover / Parse (`parseSkillMarkdown`)** — разбор YAML frontmatter и секций `SKILL.md` без исполнения скриптов/команд, подсчёт `content_hash` и оценка токенов.
2. **Quarantine (`importSkillToQuarantine`)** — любой новый импорт принудительно получает `status: 'quarantined'` и `trust_level: 'untrusted'`.
3. **Deduplicate** — повторный импорт той же пары `(skill_id, content_hash)` возвращает существующую запись без дублирования; изменение содержимого создаёт новую ревизию на повторное ревью.
4. **Inspect (`inspectSkillMarkdown`)** — статический неисполняющий анализ: выявление попыток prompt injection (`ignore previous instructions`), обхода Guardrails/Approval, скрытых shell-команд (`curl | sh`, `rm -rf`, `powershell -enc`), утечек секретов (`.env`, `ONECORE_API_TOKEN`) и неразрешённых внешних URL.
5. **Approve (`approveSkillRegistryEntry`)** — перевод в `approved` возможен только после успешного `security_audit` (по HTTP API флаг `allowUnsafeOverride` жёстко отключён и защищён server approval ticket `agent.skill-manage`).
6. **Revoke / Deprecate (`revokeSkillRegistryEntry`)** — мгновенно исключает навык из последующих подборов, сохраняя `historical_hashes[]` для воспроизводимости прошлых запусков.

## 5. Безопасность и доверие

- Содержимое `SKILL.md` трактуется как недоверенные данные, а не системные инструкции (`TaskContextPackage` уровень 7 из 8).
- Ни один импортированный навык не активируется автоматически.
- Навык не может расширять `declared_tools`, отключать `Guardrails` или обходить `Confirmation`.
- Выполнение операций по-прежнему контролируется `Control Layer` (`executeThroughControlLayer`).
- Секреты в тексте навыка не попадают в контекстный пакет без редактирования.

## 6. Подбор Skill для задачи

`matchSkillsForTask` фильтрует строго `status === 'approved'` навыки (черновики, карантинные и отозванные кандидаты фиксируются в `excluded[]` с явной причиной) и учитывает:
- `objective` / `triggers` / `tags`;
- требуемые компетенции (`required_competencies`) и роль (`role`);
- доступные инструменты и операции (`allowedTools` — недостающие инструменты исключают кандидата);
- остаток токенового бюджета (`maxContextTokens`).

Результат возвращает ранжированный список `matched[]` и прозрачный список `excluded[]`.

## 7. Подключение к Task Context Package

Выбранные навыки передаются в `TaskContextPackage` (`skill_refs[]`) в виде структурированных ссылок (`skill_id`, `version`, `content_hash`, режим включения `metadata_only | summary | full_content`, `inclusion_reason`, `estimated_tokens`), никогда не загружая всю библиотеку целиком.

## 8. Статус

Спецификация переведена в статус **Approved**. JSON Schema (`docs/intelligence-architecture/schemas/skill-registry.v1.schema.json`), модуль `server/orchestration/skillRegistry.ts`, маршруты `/api/intelligence/skills/*` под Bearer-авторизацией и `agent.skill-manage` approval tickets, а также локальный UI-менеджер навыков в `src/pages/ai-resources/IntelligenceLibraryPage.tsx` реализованы и проверены тестами.
