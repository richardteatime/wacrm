import { cn } from '@/lib/utils';

/** Up to two weeks, one box for each day. */
const MAX_BOXES = 14;

/** How many of the days have gone. Said in words next to it. */
export function DayBar({
  total,
  done,
  isLate = false,
}: {
  total: number;
  done: number;
  isLate?: boolean;
}) {
  const color = isLate ? 'bg-destructive' : 'bg-primary';
  if (total > MAX_BOXES) {
    const share = Math.min(100, Math.max(0, (done / total) * 100));
    return (
      <div aria-hidden className="bg-muted h-1.5 overflow-hidden rounded-full">
        <div className={cn('h-full', color)} style={{ width: `${share}%` }} />
      </div>
    );
  }
  return (
    <div aria-hidden className="flex gap-1">
      {Array.from({ length: total }, (_, i) => (
        <span
          key={i}
          className={cn(
            'h-2 flex-1 rounded-full',
            i < done ? color : 'bg-muted'
          )}
        />
      ))}
    </div>
  );
}
