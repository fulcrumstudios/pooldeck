import { memo, type ReactNode } from 'react';

interface Block {
  kind: 'code' | 'heading' | 'bullets' | 'numbers' | 'text';
  /** Lines of code or text, or the items of a list. */
  parts: string[];
  /** The first number of a numbered list. */
  start?: number;
}

/** Splits an answer into blocks line by line, so one that is still coming in already reads well. */
function parseBlocks(content: string): Block[] {
  const blocks: Block[] = [];
  let code: string[] | null = null;
  let afterGap = false;

  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (code) {
      if (line === '```') code = null;
      else code.push(raw);
      continue;
    }
    if (line.startsWith('```')) {
      code = [];
      blocks.push({ kind: 'code', parts: code });
      continue;
    }
    // Models like to put lines such as --- between sections.
    if (!line || /^([-*_])\1{2,}$/.test(line)) {
      afterGap = true;
      continue;
    }

    const last = blocks.at(-1);
    const heading = /^#{1,6}\s+(.+)/.exec(line);
    const bullet = /^[-*•]\s+(.+)/.exec(line);
    const numbered = /^(\d+)[.)]\s+(.+)/.exec(line);
    const isMore = !afterGap || /^\s{2,}/.test(raw);
    if (heading) blocks.push({ kind: 'heading', parts: [heading[1]] });
    else if (bullet && last?.kind === 'bullets') last.parts.push(bullet[1]);
    else if (bullet) blocks.push({ kind: 'bullets', parts: [bullet[1]] });
    else if (numbered && last?.kind === 'numbers' && numbered[1] !== '1') last.parts.push(numbered[2]);
    else if (numbered) blocks.push({ kind: 'numbers', parts: [numbered[2]], start: Number(numbered[1]) });
    else if ((last?.kind === 'bullets' || last?.kind === 'numbers') && isMore) last.parts[last.parts.length - 1] += `\n${line}`;
    else if (last?.kind === 'text' && !afterGap) last.parts.push(line);
    else blocks.push({ kind: 'text', parts: [line] });
    afterGap = false;
  }
  return blocks;
}

function renderInline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={i} className="font-bold text-ink">{renderInline(part.slice(2, -2))}</strong>;
    if (/^`[^`]+`$/.test(part)) return <code key={i} className="rounded surface-subtle px-1 py-0.5 font-mono-tabular text-[11px]">{part.slice(1, -1)}</code>;
    return part;
  });
}

function renderBlock({ kind, parts, start }: Block, key: number): ReactNode {
  const items = () => parts.map((item, i) => <li key={i}>{renderInline(item)}</li>);
  switch (kind) {
    case 'code':
      return <pre key={key} className="overflow-x-auto rounded-xl surface-elevated p-2.5 font-mono-tabular text-[11px] text-ink">{parts.join('\n')}</pre>;
    case 'heading':
      return <h4 key={key} className="text-xs font-extrabold text-ink pt-1">{renderInline(parts[0])}</h4>;
    case 'bullets':
      return <ul key={key} className="list-disc pl-4 space-y-1">{items()}</ul>;
    case 'numbers':
      return <ol key={key} start={start} className="list-decimal pl-5 space-y-1">{items()}</ol>;
    case 'text':
      return <p key={key}>{renderInline(parts.join('\n'))}</p>;
  }
}

/** Shows a model's answer. It never turns into HTML, so nothing in it can run. */
export const SimpleMarkdown = memo(function SimpleMarkdown({ content }: { content: string }) {
  return <div className="space-y-2 text-xs leading-relaxed text-ink-secondary whitespace-pre-line">{parseBlocks(content).map(renderBlock)}</div>;
});
