import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface MarkdownLiteProps {
  content: string;
  showCursor?: boolean;
}

function renderInline(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={idx} className="font-semibold text-zinc-950 dark:text-zinc-50">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('*') && part.endsWith('*')) {
      return (
        <em key={idx} className="italic text-zinc-700 dark:text-zinc-300">
          {part.slice(1, -1)}
        </em>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={idx}
          className="font-mono text-[12px] px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800/90 text-blue-700 dark:text-blue-300 border border-zinc-200/80 dark:border-zinc-700/60"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

const TypingCaret: React.FC = () => (
  <span
    className="inline-block h-[1.05em] w-[2px] translate-y-[2px] ml-0.5 rounded-full bg-blue-600 dark:bg-blue-400 animate-pulse align-baseline"
    aria-hidden="true"
  />
);

const CodeFence: React.FC<{ lang: string; code: string; showCursor?: boolean }> = ({
  lang,
  code,
  showCursor = false,
}) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard?.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="my-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 overflow-hidden bg-zinc-950 text-zinc-100">
      <div className="flex items-center justify-between px-3 py-1.5 bg-zinc-900 border-b border-zinc-800 text-[11px] text-zinc-400">
        <span className="font-mono">{lang || 'text'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 hover:text-zinc-100 transition-colors"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? 'Скопировано' : 'Копировать'}</span>
        </button>
      </div>
      <pre className="p-3 text-xs font-mono leading-relaxed overflow-x-auto">
        {code}
        {showCursor && <TypingCaret />}
      </pre>
    </div>
  );
};

export const MarkdownLite: React.FC<MarkdownLiteProps> = ({ content, showCursor = false }) => {
  const segments = content.split(/```(\w*)\n([\s\S]*?)```/g);
  const blocks: Array<{
    key: string;
    supportsInlineCursor: boolean;
    render: (cursor: React.ReactNode) => React.ReactNode;
  }> = [];

  for (let i = 0; i < segments.length; i += 3) {
    const rawTextChunk = segments[i];
    const lang = segments[i + 1];
    const code = segments[i + 2];

    let textChunk = rawTextChunk;
    let unclosedFence: { lang: string; code: string } | null = null;
    if (textChunk && i + 3 >= segments.length && code === undefined) {
      const fenceMatch = textChunk.match(/```(\w*)\n([\s\S]*)$/);
      if (fenceMatch && fenceMatch.index !== undefined) {
        unclosedFence = {
          lang: fenceMatch[1] || 'code',
          code: fenceMatch[2],
        };
        textChunk = textChunk.slice(0, fenceMatch.index);
      }
    }

    if (textChunk) {
      const lines = textChunk.split('\n');
      lines.forEach((line, lineIdx) => {
        const key = `${i}-${lineIdx}`;
        if (line.startsWith('### ')) {
          blocks.push({
            key,
            supportsInlineCursor: true,
            render: (cursor) => (
              <h4 key={key} className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 mt-3 mb-1.5">
                {renderInline(line.slice(4))}
                {cursor}
              </h4>
            ),
          });
        } else if (line.trim().startsWith('- ') || line.trim().startsWith('* ')) {
          blocks.push({
            key,
            supportsInlineCursor: true,
            render: (cursor) => (
              <div key={key} className="flex items-start gap-2 pl-2 my-0.5 text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
                <span className="text-zinc-400 select-none mt-1">·</span>
                <span>
                  {renderInline(line.trim().slice(2))}
                  {cursor}
                </span>
              </div>
            ),
          });
        } else if (/^\d+\.\s/.test(line.trim())) {
          const match = line.trim().match(/^(\d+\.)\s(.*)$/);
          blocks.push({
            key,
            supportsInlineCursor: true,
            render: (cursor) => (
              <div key={key} className="flex items-start gap-2 pl-1 my-1 text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
                <span className="font-mono text-xs text-zinc-500 mt-0.5 tabular-nums">{match?.[1]}</span>
                <span>
                  {renderInline(match?.[2] ?? line)}
                  {cursor}
                </span>
              </div>
            ),
          });
        } else if (line.trim() === '') {
          blocks.push({
            key,
            supportsInlineCursor: false,
            render: () => <div key={key} className="h-1.5" />,
          });
        } else {
          blocks.push({
            key,
            supportsInlineCursor: true,
            render: (cursor) => (
              <p key={key} className="text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
                {renderInline(line)}
                {cursor}
              </p>
            ),
          });
        }
      });
    }

    if (unclosedFence) {
      const fence = unclosedFence;
      blocks.push({
        key: `unclosed-${i}`,
        supportsInlineCursor: true,
        render: (cursor) => (
          <CodeFence key={`unclosed-${i}`} lang={fence.lang} code={fence.code} showCursor={Boolean(cursor)} />
        ),
      });
    }

    if (code !== undefined) {
      blocks.push({
        key: `code-${i}`,
        supportsInlineCursor: false,
        render: () => <CodeFence key={`code-${i}`} lang={lang || 'code'} code={code.trimEnd()} />,
      });
    }
  }

  let cursorBlockIndex = -1;
  if (showCursor) {
    for (let idx = blocks.length - 1; idx >= 0; idx -= 1) {
      if (blocks[idx].supportsInlineCursor) {
        cursorBlockIndex = idx;
        break;
      }
    }
  }

  return (
    <div>
      {blocks.map((block, idx) => block.render(idx === cursorBlockIndex ? <TypingCaret /> : null))}
      {showCursor && cursorBlockIndex === -1 && <TypingCaret />}
    </div>
  );
};
