import type { AgentJournalEvent, AgentMessage } from '../types/onecore';
import { extractReasoningAndAnswer } from './skillMarkdown';

const MAX_NOTE_TITLE_CHARS = 160;
const MAX_NOTE_CONTENT_CHARS = 49_500;

function formatDurationMs(ms?: number | null): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return null;
  return ms < 1000 ? `${Math.round(ms)} мс` : `${(ms / 1000).toFixed(2)} с`;
}

function formatEventTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function clipText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 24))}\n...[сокращено: ${value.length} симв.]`;
}

function deriveNoteTitle(input: {
  message: AgentMessage;
  userPromptMessage?: AgentMessage;
  sessionTitle?: string;
}): string {
  const { message, userPromptMessage, sessionTitle } = input;
  const promptSnippet = userPromptMessage?.content.replace(/\s+/g, ' ').trim() ?? '';
  const { answer } = extractReasoningAndAnswer(message.content);
  const answerSnippet = answer.replace(/\s+/g, ' ').trim();
  const topic =
    promptSnippet.slice(0, 90) ||
    message.diff?.filePath ||
    message.command?.command.slice(0, 60) ||
    answerSnippet.slice(0, 90) ||
    sessionTitle?.trim() ||
    'Сессия чата';
  const rawTitle = `Ответ агента: ${topic}`;
  return rawTitle.length > MAX_NOTE_TITLE_CHARS
    ? `${rawTitle.slice(0, MAX_NOTE_TITLE_CHARS - 1)}…`
    : rawTitle;
}

function formatJournalEventLine(event: AgentJournalEvent, index: number): string {
  const parts: string[] = [
    `${index + 1}. **[${event.status}] ${event.title}** (${formatEventTime(event.timestamp)}${
      event.durationMs !== undefined ? `, ${formatDurationMs(event.durationMs) ?? ''}` : ''
    })`,
  ];
  if (event.trace?.toolName) {
    parts.push(`   - Инструмент: \`${event.trace.toolName}\``);
  }
  if (event.summary && event.summary !== event.title) {
    parts.push(`   - Итог: ${clipText(event.summary, 1200)}`);
  }
  if (event.trace?.inputSummary) {
    parts.push(`   - Вход: ${clipText(event.trace.inputSummary, 800)}`);
  }
  if (event.trace?.outputSummary) {
    parts.push(`   - Выход: ${clipText(event.trace.outputSummary, 1000)}`);
  }
  return parts.join('\n');
}

export function formatAgentResponseAsNote(input: {
  message: AgentMessage;
  userPromptMessage?: AgentMessage;
  sessionTitle?: string;
  projectName?: string;
  roleName?: string;
  modelName?: string;
  activityEvents?: AgentJournalEvent[];
  activityDurationMs?: number;
}): { title: string; content: string } {
  const {
    message,
    userPromptMessage,
    sessionTitle,
    projectName,
    roleName,
    modelName,
    activityEvents = [],
    activityDurationMs,
  } = input;

  const title = deriveNoteTitle({ message, userPromptMessage, sessionTitle });
  const { thoughts, answer } = extractReasoningAndAnswer(message.content);

  const metaLines: string[] = [
    `- **Роль**: ${roleName || message.roleName || 'Основной агент'}`,
    `- **Модель**: ${modelName || message.modelName || 'Агент проекта'}`,
    `- **Режим**: ${message.mode.toUpperCase()}`,
    `- **Время сообщения**: ${message.timestamp}`,
  ];
  if (sessionTitle) metaLines.push(`- **Чат**: ${sessionTitle}`);
  if (projectName) metaLines.push(`- **Проект**: ${projectName}`);
  const durLabel = formatDurationMs(activityDurationMs);
  if (durLabel) metaLines.push(`- **Длительность выполнения**: ${durLabel}`);
  if (message.checkpointId) metaLines.push(`- **Чекпоинт**: \`${message.checkpointId}\``);
  if (message.operationId) metaLines.push(`- **Операция**: \`${message.operationId}\``);
  if (message.tokenUsage) {
    metaLines.push(
      `- **Токены**: всего ${message.tokenUsage.totalTokens} (вход: ${message.tokenUsage.promptTokens}, ответ: ${message.tokenUsage.completionTokens})`,
    );
  }

  const sections: string[] = [`## Метаданные\n${metaLines.join('\n')}`];

  if (userPromptMessage?.content?.trim()) {
    const promptAttachments = userPromptMessage.attachments?.length
      ? `\n\nПрикреплённые файлы: ${userPromptMessage.attachments.map((att) => att.name).join(', ')}`
      : '';
    sections.push(`## Запрос пользователя\n${userPromptMessage.content.trim()}${promptAttachments}`);
  }

  const sortedEvents = [...activityEvents].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const roundTraces = sortedEvents.filter(
    (ev) =>
      ev.trace?.stepKind === 'model-round' ||
      ev.trace?.stepKind === 'stream-start' ||
      ev.trace?.stepKind === 'retry',
  );

  const reasoningBlocks: string[] = [];
  if (thoughts.length > 0) {
    thoughts.forEach((block, idx) => {
      reasoningBlocks.push(
        thoughts.length > 1 ? `### Блок размышлений ${idx + 1}\n${block}` : block,
      );
    });
  }
  if (roundTraces.length > 0) {
    reasoningBlocks.push(
      `### Раунды и шаги рассуждений\n${roundTraces
        .map((ev) => {
          const detail = ev.trace?.outputSummary || ev.summary || ev.title;
          return `- **${ev.title}** (${formatEventTime(ev.timestamp)}): ${detail}`;
        })
        .join('\n')}`,
    );
  }
  if (reasoningBlocks.length > 0) {
    sections.push(`## Размышления агента\n${reasoningBlocks.join('\n\n')}`);
  } else {
    sections.push(
      '## Размышления агента\nОтдельные скрытые блоки размышлений (`<think>`) не передавались; ход решения отражён в действиях и итоговом ответе.',
    );
  }

  const actionParts: string[] = [];
  if (sortedEvents.length > 0) {
    actionParts.push(
      `### Журнал шагов (${sortedEvents.length})\n${sortedEvents
        .map((ev, idx) => formatJournalEventLine(ev, idx))
        .join('\n')}`,
    );
  }
  if (message.readFiles?.length) {
    actionParts.push(`### Прочитанные файлы\n${message.readFiles.map((file) => `- \`${file}\``).join('\n')}`);
  }
  if (message.openedFiles?.length) {
    actionParts.push(`### Открытые файлы\n${message.openedFiles.map((file) => `- \`${file}\``).join('\n')}`);
  }
  if (message.diff) {
    actionParts.push(
      [
        `### Предложенное изменение файла (\`${message.diff.filePath}\`)`,
        `- Статус: **${message.diff.status}**`,
        `- Описание: ${message.diff.summary}`,
        message.diff.newContent
          ? `\`\`\`\n${clipText(message.diff.newContent, 4000)}\n\`\`\``
          : '',
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }
  if (message.command) {
    const cmdOutput = message.command.output.join('\n').trim();
    actionParts.push(
      [
        `### Команда терминала (${message.command.shell})`,
        `- Команда: \`${message.command.command}\``,
        `- Каталог: \`${message.command.cwd}\``,
        `- Статус: **${message.command.status}**${
          typeof message.command.exitCode === 'number' ? ` (код ${message.command.exitCode})` : ''
        }`,
        cmdOutput ? `\`\`\`\n${clipText(cmdOutput, 4000)}\n\`\`\`` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }
  if (message.taskProposal) {
    const created = message.taskProposal.createTasks.map((t) => `- [создать: ${t.status}] ${t.title}`);
    const updated = message.taskProposal.updateTasks.map(
      (t) => `- [обновить: ${t.expectedStatus} -> ${t.status}] ${t.expectedTitle}`,
    );
    actionParts.push(
      [
        `### Предложение по задачам (${message.taskProposal.status})`,
        ...created,
        ...updated,
      ].join('\n'),
    );
  }
  if (message.subagentRun) {
    actionParts.push(
      [
        `### Субагент: ${message.subagentRun.title}`,
        `- Роль: ${message.subagentRun.roleName} · Модель: ${message.subagentRun.modelName} · Статус: ${message.subagentRun.status}`,
        message.subagentRun.resultSummary ? `- Результат: ${message.subagentRun.resultSummary}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }
  if (message.criticalConfirmations?.length) {
    actionParts.push(
      `### Подтверждения критических действий\n${message.criticalConfirmations
        .map(
          (req) =>
            `- **${req.titleRu}** (${req.riskLevel}, ${req.status}): \`${req.toolName}: ${req.targetSummary}\`${
              req.resultOutput ? ` — ${req.resultOutput}` : ''
            }`,
        )
        .join('\n')}`,
    );
  }
  if (message.webSources?.length) {
    actionParts.push(
      `### Источники\n${message.webSources.map((src) => `- [${src.title || src.url}](${src.url})`).join('\n')}`,
    );
  }
  if (message.diagnostic) {
    actionParts.push(
      [
        `### Диагностика ошибки (${message.diagnostic.category})`,
        `- Сообщение: ${message.diagnostic.userMessage}`,
        message.diagnostic.rootCause ? `- Причина: ${message.diagnostic.rootCause}` : '',
        `- Технически: ${message.diagnostic.technicalMessage}`,
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }

  if (actionParts.length > 0) {
    sections.push(`## Действия агента\n${actionParts.join('\n\n')}`);
  } else {
    sections.push('## Действия агента\nДополнительных вызовов инструментов, файлов или команд не выполнялось.');
  }

  sections.push(`## Ответ агента\n${answer}`);

  const fullContent = sections.join('\n\n');
  if (fullContent.length <= MAX_NOTE_CONTENT_CHARS) {
    return { title, content: fullContent };
  }

  return {
    title,
    content: clipText(fullContent, MAX_NOTE_CONTENT_CHARS),
  };
}
