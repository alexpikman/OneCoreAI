import type { ChatModePolicy } from '../../shared/contracts/chatModes';

export type AgentRouteKind = 'chat' | 'browser' | 'project' | 'terminal';

export interface AgentRoute {
  kind: AgentRouteKind;
  query?: string;
  browserAction?: 'search' | 'read';
}

const NON_FILE_OUTPUT_PHRASE =
  /(?:^|[\s,])(?:созда(?:й|йте|ть)|напиш(?:и|ите)|состав(?:ь|ьте|ить)|сдела(?:й|йте|ть)|сформиру(?:й|йте|овать)|спроектиру(?:й|йте|овать)|create|write|build|make|draft)\s+(?:[а-яёa-z0-9_-]+\s+){0,3}(?:таблиц\p{L}*|карт\p{L}*|схем\p{L}*|план\p{L}*|спис\p{L}*|отч[её]т\p{L}*|ответ\p{L}*|резюме|структур\p{L}*|диаграмм\p{L}*|анализ\p{L}*|обзор\p{L}*|документац\p{L}*|документ\p{L}*|table|map|diagram|list|report|summary|outline|response|analysis|overview)(?!\s+(?:в\s+файл|на\s+диск|to\s+file|to\s+disk))/giu;

export function isPureConversationalGreeting(prompt: string): boolean {
  const text = prompt.trim().toLowerCase().replace(/[!.,?]+$/g, '').trim();
  if (!text || text.length > 48) return false;
  return /^(?:привет(?:\s+(?:всем|друг|агент|бот|ии|ai|чат))?|здравствуй(?:те)?|добр(?:ое\s+утро|ый\s+день|ый\s+вечер|ой\s+ночи)|хай|ку|салют|даров|хеллоу|hi|hello|hey(?:\s+there)?|good\s+(?:morning|afternoon|evening)|how\s+are\s+you|как\s+дела|что\s+нового|ты\s+тут|ты\s+здесь|на\s+связи|спасибо|благодарю|thanks|thank\s+you|ок|окей|понятно)$/i.test(
    text,
  );
}

export function isClearlyGeneralChatPrompt(prompt: string): boolean {
  const text = prompt.trim();
  if (!text || text.length > 500) return false;

  const hasProjectContext =
    PROJECT_CONTEXT.test(text) ||
    /(?:в\s+(?:нашем|моём|моем|этом|текущем)\s+(?:приложени\p{L}*|проект\p{L}*|репозитори\p{L}*|коде|сервисе|системе)|\b(?:onecoreai|one\s*core\s*ai)\b|\b(?:у\s+нас|в\s+нашем\s+коде|в\s+этой\s+системе)\b)/iu.test(text);
  if (
    hasProjectContext ||
    FILE_OR_PATH_HINT.test(text) ||
    TERMINAL_INTENT.test(text) ||
    /^(?:а\s+)?(?:почему|как)\s+(?:так|это|он|она|они|его|её|их|здесь|там)(?![\p{L}\p{N}_])/iu.test(text)
  ) {
    return false;
  }

  return /^(?:(?:привет[,! ]*)?(?:расскажи|объясни)\s*,?\s*(?:как\s+(?:устроен|работает)|что\s+такое|кто\s+такой)|(?:что\s+такое|кто\s+такой|кто\s+такая|как\s+(?:устроен|работает)|почему)\s+|(?:переведи|перевод)\s+|(?:сколько\s+будет|посчитай|вычисли)\s+)/iu.test(text);
}

export function inferAgentMode(prompt: string, fallback: 'plan' | 'act' = 'act'): 'plan' | 'act' {
  const text = prompt.trim();
  const textWithoutChatDeliverables = text.replace(NON_FILE_OUTPUT_PHRASE, ' ');
  if (
    /^(?:\/run(?:\s|$)|\/undo(?:\s|$)|\/git\s+(?:commit|fetch|push|init)(?=$|[\s,]))/i.test(text) ||
    /(?:^|[\s,])(?:исправь|почини|создай|добавь|реализуй|измени|обнови|удали|запусти|выполни|напиши|сохрани|сделай|рефакторируй|перепиши|fix|create|add|implement|edit|modify|update|delete|run|execute|write|save|refactor|rewrite)(?=$|[\s,])/i.test(
      textWithoutChatDeliverables,
    )
  ) {
    return 'act';
  }
  if (
    /^(?:\/search(?:\s|$)|\/git(?:\s|$)|(?:пожалуйста\s+)?(?:объясни|расскажи|покажи|прочитай|открой|найди|проанализируй|проверь|сравни|перечисли|объяснить|рассказать|посмотреть|прочитать|составь|спроектируй|explain|describe|show|read|open|find|analyze|review|inspect|compare|list|what|why|how)(?=$|[\s,]))/i.test(
      text,
    ) ||
    /(?:проанализировать|составить\s+.*карт|таблиц\p{L}*\s+маппинг|формат\s+выходного\s+документа|архитектурн\p{L}*\s+карт)/iu.test(
      text,
    ) ||
    /\?$/.test(text)
  ) {
    return 'plan';
  }
  return fallback;
}

const WEB_ACTION =
  /(?:^|[\s,])(?:найди|поищи|посмотри|проверь|узнай|прочитай|открой|search|look up|browse|open|read)(?=$|[\s,])/i;
const WEB_CONTEXT =
  /(?:в интернете|по интернету|в сети|онлайн|search (?:the )?web|look up online|browse the web)/i;
const PROJECT_ACTION =
  /^(?:пожалуйста\s+)?(?:исправь|почини|создай|добавь|реализуй|измени|сделай|выполни|выполнить|заверши|продолжи|обнови|рефактор(?:ируй|инг)?|напиши|удали|проверь|проанализируй|прочитай|открой|посмотри|найди|покажи|перечисли|какие|какой|что|сколько|статус|объясни|fix|create|add|implement|execute|complete|finish|edit|modify|change|update|refactor|write|review|inspect|read|open|find|list|show|explain)(?=$|[\s,])/i;
const FILE_OR_PATH_HINT =
  /(?:^|\s)(?:src|server|docs|scripts|tests|designer|public)[\\/]|\b[a-zA-Z0-9_.-]+\.(?:tsx?|jsx?|json|md|css|html|yml|yaml|toml|rs|py|sh|ps1|txt|env|sql|svg)\b/i;
const PROJECT_CONTEXT =
  /(?:^|[\s,])(?:код|файл(?:ы|е|а|ов)?|проект(?:е|а)?|репозитор(?:ий|ия|ии)|приложение|задач(?:у|а|и|ам|ами)?|план|репорт|баг|ошибка в коде|функци(?:ю|я)|модул[ья]|тест(?:ы|а)?|директори(?:ю|я|и)|папк(?:у|а|е|и)|code|file|files|project|repo|application|task|tasks|plan|bug|feature|module|tests?|directory|folder)(?=$|[\s,.:;!?])|(?:^|\s)(?:src|server|docs|scripts|tests)[\\/]/i;
const TERMINAL_INTENT =
  /(?:^\/run(?:\s|$)|(?:запусти|выполни|выполнить)\s+(?:команду|тест(?:ы)?|сборку|в\s+терминале)|(?:в терминале).*(?:запусти|выполни)|(?:run|execute)\s+(?:this\s+)?(?:command|tests?)\b|\b(?:npm|pnpm|yarn|bun|cargo|pytest)\s+(?:test|run|build|lint)\b)/i;

function cleanQuery(query: string): string {
  return query
    .replace(/^(?:пожалуйста\s+)?(?:найди|поищи|посмотри|проверь|узнай|прочитай|открой)\s+/i, '')
    .replace(/^(?:в интернете|в сети|онлайн)\s*/i, '')
    .replace(/\s+\b(?:в интернете|в сети|онлайн)\b/gi, '')
    .replace(/^(?:search|look up|browse)\s+(?:the\s+)?web(?:\s+for)?\s*/i, '')
    .trim();
}

export function routeAgentPrompt(prompt: string): AgentRoute {
  const trimmed = prompt.trim();
  if (!trimmed) return { kind: 'chat' };

  if (/^\/(?:web|browse)\b/i.test(trimmed)) {
    const isRead = /^\/browse\b/i.test(trimmed);
    return {
      kind: 'browser',
      browserAction: isRead ? 'read' : 'search',
      query: trimmed.replace(/^\/(?:web|browse)\s*/i, '').trim(),
    };
  }

  if (TERMINAL_INTENT.test(trimmed)) return { kind: 'terminal' };
  if (/^\/(?:git|search|undo)\b/i.test(trimmed)) return { kind: 'project' };

  const url = trimmed.match(/https?:\/\/\S+/i)?.[0]?.replace(/[),.!?]+$/, '');
  if (
    (url &&
      /(?:^|[\s,])(?:проверь|прочитай|открой|посмотри|check|read|open|browse)(?=$|[\s,])/i.test(
        trimmed,
      )) ||
    (WEB_ACTION.test(trimmed) && WEB_CONTEXT.test(trimmed))
  ) {
    return {
      kind: 'browser',
      browserAction: url ? 'read' : 'search',
      query: url || cleanQuery(trimmed),
    };
  }

  if (PROJECT_ACTION.test(trimmed) && (PROJECT_CONTEXT.test(trimmed) || (!url && FILE_OR_PATH_HINT.test(trimmed)))) {
    return { kind: 'project' };
  }

  return { kind: 'chat' };
}

export function restrictAgentRouteForMode(
  route: AgentRoute,
  mode: 'chat' | 'plan' | 'act',
  modePolicy?: ChatModePolicy,
): AgentRoute {
  if (modePolicy) {
    if (route.kind === 'browser' && !modePolicy.webSearchAndBrowse) {
      return { kind: 'chat' };
    }
    if ((route.kind === 'project' || route.kind === 'terminal') && !modePolicy.projectRouting) {
      return { kind: 'chat' };
    }
    if (route.kind === 'terminal' && !modePolicy.slashCommands.run && modePolicy.tools.runTerminalCommands === 'deny') {
      return modePolicy.projectRouting ? { kind: 'project' } : { kind: 'chat' };
    }
    return route;
  }
  return mode === 'chat' && route.kind !== 'browser' ? { kind: 'chat' } : route;
}
