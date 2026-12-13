# Translation Index / Индекс переводов

This directory maps language companions and contains human-readable Russian translations of selected project documents. Здесь собраны парные языковые версии и русские переводы выбранных документов проекта.

## Authority and runtime boundary / Полномочия и граница runtime

- The original documents under `docs/knowledge/` remain the canonical, versioned runtime source. Их оригиналы в `docs/knowledge/` остаются каноническими версионируемыми источниками для runtime.
- Files in `docs/translations/` are reading translations only. They are not loaded by `server/knowledgeManager.ts`, do not carry runtime frontmatter, and must not be moved into the scanned knowledge categories. Файлы в `docs/translations/` предназначены только для чтения. Они не загружаются Knowledge Manager, не содержат runtime-frontmatter и не должны переноситься в сканируемые категории базы знаний.
- A translation does not create a second role, procedure, protocol, or approval record. Перевод не создаёт вторую роль, процедуру, протокол или запись утверждения.
- When a canonical source changes, review its translation in the same documentation change. При изменении канонического оригинала соответствующий перевод необходимо сверить в рамках того же изменения документации.
- Technical identifiers, schema names, status values, API routes, and code symbols are intentionally preserved. Технические идентификаторы, имена схем, значения статусов, API-маршруты и символы кода намеренно сохраняются.

## Core project documents / Основные документы проекта

| Existing version | Companion translation |
|---|---|
| [README.md](../../README.md) | [README.en.md](../../README.en.md) |
| [AGENTS.md](../../AGENTS.md) | [AGENTS.en.md](../../AGENTS.en.md) |
| [Documentation index](../README.md) | [Индекс документации](../README.ru.md) |
| [AI Working Rules](../governance/AI_WORKING_RULES.md) | [Правила работы AI-агентов](../governance/AI_WORKING_RULES.ru.md) |
| [Knowledge base index](../knowledge/README.md) | [Индекс базы знаний](../knowledge/README.ru.md) |

## Agent knowledge / База знаний агентов

### Architecture / Архитектура
- [Multi-agent Runtime Architecture (RU)](knowledge/architecture/multi-agent-runtime.ru.md) ← [English source](../knowledge/architecture/multi-agent-runtime.md)

### Roles / Роли
| Russian translation | English source |
|---|---|
| [Coordinator](knowledge/roles/coordinator.ru.md) | [coordinator.md](../knowledge/roles/coordinator.md) |
| [Manager](knowledge/roles/manager.ru.md) | [manager.md](../knowledge/roles/manager.md) |
| [Dispatcher](knowledge/roles/dispatcher.ru.md) | [dispatcher.md](../knowledge/roles/dispatcher.md) |
| [Researcher](knowledge/roles/researcher.ru.md) | [researcher.md](../knowledge/roles/researcher.md) |
| [Analyst](knowledge/roles/analyst.ru.md) | [analyst.md](../knowledge/roles/analyst.md) |
| [Architect](knowledge/roles/architect.ru.md) | [architect.md](../knowledge/roles/architect.md) |
| [Developer](knowledge/roles/developer.ru.md) | [developer.md](../knowledge/roles/developer.md) |
| [Coder](knowledge/roles/coder.ru.md) | [coder.md](../knowledge/roles/coder.md) |
| [Tester](knowledge/roles/tester.ru.md) | [tester.md](../knowledge/roles/tester.md) |
| [QA](knowledge/roles/qa.ru.md) | [qa.md](../knowledge/roles/qa.md) |
| [Reviewer](knowledge/roles/reviewer.ru.md) | [reviewer.md](../knowledge/roles/reviewer.md) |

### Procedures / Процедуры
| Russian translation | English source |
|---|---|
| [Lightweight Discovery and Triage](knowledge/procedures/lightweight-discovery.ru.md) | [lightweight-discovery.md](../knowledge/procedures/lightweight-discovery.md) |
| [Targeted Project Discovery](knowledge/procedures/project-discovery.ru.md) | [project-discovery.md](../knowledge/procedures/project-discovery.md) |
| [Bounded Team Execution](knowledge/procedures/team-execution.ru.md) | [team-execution.md](../knowledge/procedures/team-execution.md) |
| [UI and UX Audit](knowledge/procedures/ui-audit.ru.md) | [ui-audit.md](../knowledge/procedures/ui-audit.md) |

### Protocols / Протоколы
| Russian translation | English source |
|---|---|
| [File Content Provisioning](knowledge/protocols/file-content-provisioning.ru.md) | [file-content-provisioning.md](../knowledge/protocols/file-content-provisioning.md) |
| [Procedure Lifecycle](knowledge/protocols/procedure-lifecycle.ru.md) | [procedure-lifecycle.md](../knowledge/protocols/procedure-lifecycle.md) |
| [Task Handoff](knowledge/protocols/task-handoff.ru.md) | [task-handoff.md](../knowledge/protocols/task-handoff.md) |
| [Worker Result](knowledge/protocols/worker-result.ru.md) | [worker-result.md](../knowledge/protocols/worker-result.md) |

## Translation coverage / Покрытие переводами

- Governance: `AI_WORKING_RULES.md` has a Russian translation. Документ правил разработки переведён на русский.
- Agent instructions: `AGENTS.md` has an English companion. Инструкция агентам имеет английскую версию.
- Documentation indexes: `docs/README.md` and `docs/knowledge/README.md` have Russian companions. Индексы документации и базы знаний имеют русские версии.
- The architecture, project-status, and intelligence-architecture reference documents have not all been translated. They remain available in their current source language; do not assume that every document in the repository is bilingual. Не все архитектурные, статусные и Intelligence Architecture документы переведены. Они остаются на исходном языке; нельзя считать, что каждый документ репозитория уже двуязычный.
