// Unread MESSAGES on a lab order (migration 092) — "💬 2 novi sporočili".

function phrase(n: number): string {
  const mod = n % 100;
  if (mod === 1) return `${n} novo sporočilo`;
  if (mod === 2) return `${n} novi sporočili`;
  if (mod === 3 || mod === 4) return `${n} nova sporočila`;
  return `${n} novih sporočil`;
}

export function UnreadBadge({ count }: { count: number | undefined }) {
  if (!count) return null;
  return (
    <span className="ml-2 inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-[#fdecea] px-2 py-0.5 text-[11px] font-semibold text-[var(--danger,#b3261e)]">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
      {phrase(count)}
    </span>
  );
}
