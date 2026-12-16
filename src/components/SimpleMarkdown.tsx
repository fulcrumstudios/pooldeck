import { memo } from 'react';

function renderInline(text: string) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={idx} className="font-bold text-ink">{part.slice(2, -2)}</strong>;
    if (part.startsWith('`') && part.endsWith('`')) return <code key={idx} className="rounded surface-subtle px-1 py-0.5 font-mono-tabular text-[11px]">{part.slice(1, -1)}</code>;
    return <span key={idx}>{part}</span>;
  });
}

export const SimpleMarkdown = memo(function SimpleMarkdown({ content }: { content: string }) {
  const blocks = content.split(/\n{2,}/);
  return (
    <div className="space-y-2 text-xs leading-relaxed text-ink-secondary">
      {blocks.map((block, i) => {
        const trimmed = block.trim();
        if (!trimmed) return null;
        if (trimmed.startsWith('```')) {
          const code = trimmed.replace(/^```[a-zA-Z0-9_-]*\n?/, '').replace(/```$/, '');
          return <pre key={i} className="overflow-x-auto rounded-xl surface-elevated p-2.5 font-mono-tabular text-[11px] text-ink">{code}</pre>;
        }
        if (/^#{1,3}\s/.test(trimmed)) {
          return <h4 key={i} className="text-xs font-extrabold text-ink pt-1">{trimmed.replace(/^#{1,3}\s+/, '')}</h4>;
        }
        const lines = trimmed.split('\n');
        if (lines.every((l) => /^([-*]|\d+\.)\s/.test(l.trim()))) {
          return (
            <ul key={i} className="list-disc pl-4 space-y-1">
              {lines.map((l, j) => <li key={j}>{renderInline(l.trim().replace(/^([-*]|\d+\.)\s+/, ''))}</li>)}
            </ul>
          );
        }
        return <p key={i}>{renderInline(trimmed)}</p>;
      })}
    </div>
  );
});
