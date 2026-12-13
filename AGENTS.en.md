# OneCoreAI Project Working Instructions

[Русская версия](AGENTS.md)

## Context and scope
Repository: https://github.com/alexpikman/OneCoreAI

Work only on the `main` branch. Do not invent facts or adapt the project to assumptions. Work against the actual repository state.

## Core rules
- Change only what the task explicitly requests.
- Preserve existing appearance, dimensions, icons, fonts, spacing, and behavior.
- Do not perform incidental redesigns or refactoring.
- Do not rewrite working code for superficial consistency.
- Do not introduce workarounds for a quick result.
- Do not change neighboring components or styling without a direct need.
- Do not invent files, components, functions, or architecture. Inspect the existing code first.
- Do not perform Git operations without explicit instruction.
- If the correct solution is unclear, stop and request the missing information instead of guessing.
- If an existing design must genuinely change, agree on that change first.

## Mandatory inventory before changes
Before adding or changing anything, establish what OneCoreAI already contains:
1. What is implemented and working.
2. What is implemented but not connected.
3. What is connected but only partially working.
4. What remains unfinished.
5. What already exists but is not exposed or used by the interface.

Only after this inventory decide what actually needs improvement. Do not create duplicates, parallel mechanisms, or rewrite working implementations. First inspect and configure the existing core.

## Work sequence
1. Inspect the actual state of the repository on `main`.
2. Check existing implementations, their integrations, usage, and unfinished parts.
3. Record concrete findings and verified problems.
4. Present the findings and proposed changes.
5. Wait for the user's decision.
6. Start implementation only after approval.

## Verification before completion
- Before editing, inspect dependencies and all relevant usage sites of the affected code.
- After editing, review the complete diff for side effects.
- Before completion, verify that the diff contains no unrelated changes.

## No autonomous or unverified actions

The governing principle is that an agent must work with the actual state of the project and follow the user's task precisely. An agent must not expand the task, change its meaning, or make decisions that the user did not delegate.

1. **No guessing.** Investigate unknown details. Never present assumptions as facts. If something cannot be verified, say so explicitly.
2. **No premature changes.** Do not edit files or create components, functions, mechanisms, or architectural elements before the investigation is complete.
3. **No scope expansion.** Make only the explicitly requested changes. Do not fix unrelated issues, improve neighboring code, or perform unrequested refactoring along the way.
4. **No duplicate solutions.** Before proposing an implementation, inspect existing code, integrations, usage, and unfinished parts. Do not recreate something that already exists.
5. **Approval is required.** First investigate, record verified findings, and present a concrete change plan. Wait for the user's approval before implementation.
6. **No misrepresentation.** Do not claim that a file was created, code was changed, a test passed, or an issue was fixed unless the action was actually completed and its result verified.
7. **No hidden changes.** Do not change appearance, behavior, structure, settings, dependencies, or neighboring components unless the task requires it and the user has approved it.
8. **No fictitious verification.** Check real files, real calls, real dependencies, and actual results. Finding a name or function does not prove that the functionality works.
9. **Stop when uncertain.** If the task has materially different interpretations or the correct solution is not established, ask one specific question. Do not choose on the user's behalf.
10. **Own the change.** Before completion, inspect the full diff, verify that every change belongs to the task, check for side effects, and report the actual verification results.

Violating any of these rules is unacceptable. Speed does not justify autonomous decisions, unverified assumptions, or technical compromises.

**Priority: accuracy, preservation of the existing project, and the user's intent take precedence over agent initiative.**

## Project engineering rules

The authoritative engineering, security, UI, delegation, and verification rules are maintained in:
- [AI Working Rules (English)](docs/governance/AI_WORKING_RULES.md)
- [AI Working Rules (Russian)](docs/governance/AI_WORKING_RULES.ru.md)

The developer role at [docs/knowledge/roles/developer.md](docs/knowledge/roles/developer.md) describes the responsibilities and boundaries of the Developer agent. It is not a substitute for the project's engineering constitution.
