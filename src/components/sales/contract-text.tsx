import { contractLines, type ContractLine } from '@/lib/sales/contract';
import { cn } from '@/lib/utils';

type Item = Extract<ContractLine, { kind: 'item' }>;

/** Lines in a row that belong to the same list. */
function blocks(text: string): (Exclude<ContractLine, Item> | Item[])[] {
  const found: ReturnType<typeof blocks> = [];
  for (const line of contractLines(text)) {
    const last = found.at(-1);
    if (line.kind !== 'item') found.push(line);
    else if (Array.isArray(last)) last.push(line);
    else found.push([line]);
  }
  return found;
}

/** A contract to read. Its look comes from how each line starts. */
export function ContractText({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  return (
    <div className={cn('space-y-3 leading-relaxed break-words', className)}>
      {blocks(text).map((block, i) => {
        if (Array.isArray(block)) {
          return (
            <ul key={i} className="list-disc space-y-1.5 pl-5">
              {block.map((item, j) => (
                <li key={j}>{item.text}</li>
              ))}
            </ul>
          );
        }
        switch (block.kind) {
          case 'title':
            return (
              <h3 key={i} className="text-lg leading-snug font-semibold">
                {block.text}
              </h3>
            );
          case 'heading':
            return (
              <h4
                key={i}
                className="pt-4 font-semibold print:break-after-avoid"
              >
                {block.text}
              </h4>
            );
          case 'columns':
            return (
              <div
                key={i}
                className="flex flex-col gap-x-8 gap-y-2 sm:flex-row"
              >
                {block.cells.map((cell, j) => (
                  <p key={j} className="flex-1">
                    {cell}
                  </p>
                ))}
              </div>
            );
          case 'text':
            return <p key={i}>{block.text}</p>;
        }
      })}
    </div>
  );
}
