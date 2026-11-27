import { useEffect, useState, type ReactNode } from 'react';
import { articleCodeList, type Article } from '../../hooks/useWarehouse';

// Small pieces shared by the Skladišče tabs (migration 068).

export const CELL_INPUT =
  'w-full min-w-0 rounded border border-transparent bg-transparent px-1.5 py-1 text-sm text-[var(--ink,#1c2624)] hover:border-[var(--line,#ccd6d4)] focus:border-[var(--accent,#2e6e62)] focus:bg-[var(--surface,#fff)] focus:outline-none disabled:hover:border-transparent';

export const FIELD_INPUT =
  'rounded border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] px-2 py-1.5 text-sm text-[var(--ink,#1c2624)] focus:border-[var(--accent,#2e6e62)] focus:outline-none';

export const PRIMARY_BUTTON = 'rounded bg-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50';

export const SECONDARY_BUTTON =
  'rounded border border-[var(--line,#ccd6d4)] px-3 py-1.5 text-sm text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)] disabled:opacity-50';

/**
 * A table cell that edits in place and saves when it loses focus (Enter too),
 * like Cenik. `onCommit` returns an error to show; the text then goes back.
 */
export function CommitInput({
  value,
  onCommit,
  disabled,
  placeholder,
  align = 'left',
  className = '',
  ariaLabel,
}: {
  value: string;
  onCommit: (text: string) => Promise<{ error?: string } | void> | { error?: string } | void;
  disabled?: boolean;
  placeholder?: string;
  align?: 'left' | 'right';
  className?: string;
  ariaLabel?: string;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);

  async function commit() {
    if (text === value) return;
    const result = await onCommit(text);
    if (result && result.error) setText(value);
  }

  return (
    <input
      value={text}
      disabled={disabled}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setText(value);
          (e.target as HTMLInputElement).blur();
        }
      }}
      className={`${CELL_INPUT} ${align === 'right' ? 'text-right tabular-nums' : ''} ${className}`}
    />
  );
}

export function Notice({ error, children }: { error?: boolean; children: ReactNode }) {
  return <p className={`text-xs ${error ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--accent,#2e6e62)]'}`}>{children}</p>;
}

/** An article's identification codes: the EAN, else its HIBC / GS1 or UDI code; "+N" for more (hover lists all). */
export function ArticleCode({ article }: { article: Article }) {
  const all = articleCodeList(article);
  if (!all.length) return <span className="text-[var(--muted,#6f7c79)]">—</span>;
  return (
    <span className="whitespace-nowrap font-mono text-xs text-[var(--ink-soft,#45524f)]" title={all.join('\n')}>
      {all[0]}
      {all.length > 1 && <span className="ml-1 font-sans text-[10px] text-[var(--accent,#2e6e62)]">+{all.length - 1}</span>}
    </span>
  );
}
