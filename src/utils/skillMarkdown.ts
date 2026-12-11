import type { AgentMessage, AgentSkill } from '../types/onecore';

const MAX_LEARNED_SKILL_BODY_CHARS = 12_000;

export function extractReasoningAndAnswer(rawContent: string): {
  thoughts: string[];
  answer: string;
} {
  const source = rawContent ?? '';
  if (!source.trim()) {
    return { thoughts: [], answer: '' };
  }

  const thoughts: string[] = [];
  let stripped = source.replace(
    /<(think|reasoning)\b[^>]*>([\s\S]*?)<\/\1>/gi,
    (_match, _tag: string, inner: string) => {
      const cleaned = inner.trim();
      if (cleaned) thoughts.push(cleaned);
      return '\n';
    },
  );

  stripped = stripped.replace(
    /\[think\]([\s\S]*?)\[\/think\]/gi,
    (_match, inner: string) => {
      const cleaned = inner.trim();
      if (cleaned) thoughts.push(cleaned);
      return '\n';
    },
  );

  const unclosedMatch = stripped.match(/<(think|reasoning)\b[^>]*>([\s\S]*)$/i);
  if (unclosedMatch && unclosedMatch.index !== undefined) {
    const trailing = unclosedMatch[2].trim();
    if (trailing) thoughts.push(trailing);
    stripped = stripped.slice(0, unclosedMatch.index);
  }

  const answer = stripped.replace(/\n{3,}/g, '\n\n').trim();
  return {
    thoughts,
    answer: answer || source.trim(),
  };
}

export function formatYamlQuoted(value: string): string {
  const singleLine = value.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  return JSON.stringify(singleLine);
}

function buildSkillSlugBase(value: string): string {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  return normalized || 'learned-skill';
}

export function buildLearnedSkillPayload(input: {
  message: AgentMessage;
  userPromptMessage?: AgentMessage;
  sessionTitle?: string;
  projectName?: string;
  timestampMs?: number;
}): {
  title: string;
  category: AgentSkill['category'];
  triggerHint: string;
  contentMarkdown: string;
} {
  const { message, userPromptMessage, sessionTitle, projectName } = input;
  const { answer } = extractReasoningAndAnswer(message.content);
  const cleanSnippet = answer.replace(/\s+/g, ' ').trim();
  const promptSnippet = userPromptMessage?.content.replace(/\s+/g, ' ').trim() ?? '';

  const title = message.diff
    ? `Патч: ${message.diff.filePath.split('/').pop() || message.diff.filePath}`
    : message.command
      ? `Команда: ${message.command.command.slice(0, 40)}`
      : promptSnippet
        ? promptSnippet.slice(0, 56)
        : cleanSnippet.slice(0, 56) || 'Автообученный навык';

  const triggerHint = (
    message.diff?.summary ||
    message.command?.description ||
    promptSnippet.slice(0, 140) ||
    'Решение из чата ONE CORE AI'
  ).trim();

  const category: AgentSkill['category'] = message.command
    ? 'DevOps'
    : message.diff
      ? 'Разработка'
      : 'Автоматизация';

  const skillCodeName = `learned-${buildSkillSlugBase(
    message.diff?.filePath.split('/').pop() || message.command?.command || title,
  )}-${(input.timestampMs ?? Date.now()).toString(36)}`;

  const actionLines: string[] = [];
  if (projectName) {
    actionLines.push(`- Проект: ${projectName}`);
  }
  if (message.readFiles?.length) {
    actionLines.push(`- Прочитанные файлы: ${message.readFiles.join(', ')}`);
  }
  if (message.openedFiles?.length) {
    actionLines.push(`- Открытые файлы: ${message.openedFiles.join(', ')}`);
  }
  if (message.diff) {
    actionLines.push(
      `- Изменение файла: \`${message.diff.filePath}\` (${message.diff.status}) — ${message.diff.summary}`,
    );
  }
  if (message.command) {
    actionLines.push(
      `- Команда (${message.command.shell}): \`${message.command.command}\` [${message.command.status}]`,
    );
  }

  const sections: string[] = [];
  if (promptSnippet) {
    sections.push(`## Контекст задачи\n${userPromptMessage!.content.trim().slice(0, 1200)}`);
  }
  if (actionLines.length > 0) {
    sections.push(`## Подтверждённые действия\n${actionLines.join('\n')}`);
  }

  const bodyAnswer =
    answer.length > MAX_LEARNED_SKILL_BODY_CHARS
      ? `${answer.slice(0, MAX_LEARNED_SKILL_BODY_CHARS)}\n\n...[содержимое сокращено до лимита навыка]`
      : answer;
  sections.push(`## Инструкция и решение\n${bodyAnswer}`);

  const description = triggerHint || `Извлечённый навык из сессии «${sessionTitle ?? 'ONE CORE AI'}»`;
  const contentMarkdown = [
    '---',
    `name: ${skillCodeName}`,
    'version: 1.0.0',
    `description: ${formatYamlQuoted(description)}`,
    '---',
    '',
    sections.join('\n\n'),
  ].join('\n');

  return {
    title,
    category,
    triggerHint,
    contentMarkdown,
  };
}
