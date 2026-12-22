import * as RadixTabs from '@radix-ui/react-tabs';
import type { ReactNode } from 'react';

export interface TabItem {
  value: string;
  label: string;
  badge?: number | string;
  content: ReactNode;
}

export function Tabs({
  items,
  value,
  defaultValue,
  onValueChange,
  className = '',
}: {
  items: readonly TabItem[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  className?: string;
}) {
  return (
    <RadixTabs.Root
      value={value}
      defaultValue={defaultValue ?? items[0]?.value}
      onValueChange={onValueChange}
      className={className}
    >
      <RadixTabs.List className="inline-flex flex-wrap items-center gap-1 rounded-sm border border-border bg-surface-muted p-1">
        {items.map((item) => (
          <RadixTabs.Trigger
            key={item.value}
            value={item.value}
            className="inline-flex items-center gap-1.5 rounded-[6px] px-3 py-1.5 text-xs font-medium text-fg-muted transition-colors duration-fast ease-standard data-[state=active]:bg-surface data-[state=active]:text-fg data-[state=active]:shadow-sm"
          >
            <span>{item.label}</span>
            {item.badge !== undefined && (
              <span className="rounded-pill bg-surface-muted px-1.5 py-0.5 text-[10px] font-semibold text-fg-muted">
                {item.badge}
              </span>
            )}
          </RadixTabs.Trigger>
        ))}
      </RadixTabs.List>
      {items.map((item) => (
        <RadixTabs.Content key={item.value} value={item.value} className="mt-4 focus:outline-none">
          {item.content}
        </RadixTabs.Content>
      ))}
    </RadixTabs.Root>
  );
}
