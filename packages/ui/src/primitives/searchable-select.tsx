import { Check, ChevronDown, Search } from 'lucide-react';
import { Popover } from 'radix-ui';
import { type KeyboardEvent, type Ref, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cn } from '../lib/cn.ts';

export interface SearchableOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** Group heading (from `<optgroup>`), shown above the first option of each group. */
  group?: string;
}

/** Lists longer than this get a search box (NativeSelect and SelectMenu switch automatically). */
export const SEARCHABLE_THRESHOLD = 5;

export interface SearchableSelectProps {
  id?: string;
  value: string;
  options: ReadonlyArray<SearchableOption>;
  onValueChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  autoFocus?: boolean;
  className?: string;
  ref?: Ref<HTMLButtonElement>;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false' | 'grammar' | 'spelling';
}

/**
 * A drop-down with a search box: click (or press Enter, Space, an arrow key or start typing)
 * to open, type to filter, arrows to move, Enter to choose, Escape to close.
 */
export function SearchableSelect({
  id, value, options, onValueChange, placeholder = 'Select…', disabled, required, name, autoFocus,
  className, ref, ...aria
}: SearchableSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const selected = options.find((o) => o.value === value);
  const needle = query.trim().toLowerCase();
  const visible = useMemo(
    () => (needle
      ? options.filter((o) => o.label.toLowerCase().includes(needle) || !!o.group?.toLowerCase().includes(needle))
      : options),
    [options, needle],
  );

  useEffect(() => {
    if (open) listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  const firstEnabled = (list: ReadonlyArray<SearchableOption>) => Math.max(0, list.findIndex((o) => !o.disabled));
  function show(seed = '') {
    setQuery(seed);
    const index = seed ? -1 : options.findIndex((o) => o.value === value);
    setActive(index >= 0 ? index : firstEnabled(seed ? options.filter((o) => o.label.toLowerCase().includes(seed.toLowerCase())) : options));
    setOpen(true);
  }
  function choose(option: SearchableOption | undefined) {
    if (!option || option.disabled) return;
    setOpen(false);
    if (option.value !== value) onValueChange(option.value);
  }
  function move(step: 1 | -1, from = active) {
    for (let i = from + step; i >= 0 && i < visible.length; i += step) {
      if (!visible[i]!.disabled) return setActive(i);
    }
  }
  function onSearchKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Home') { e.preventDefault(); move(1, -1); }
    else if (e.key === 'End') { e.preventDefault(); move(-1, visible.length); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(visible[active]); }
    else if (e.key === 'Tab') setOpen(false);
  }
  function onTriggerKey(e: KeyboardEvent<HTMLButtonElement>) {
    if (open || disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); show(); }
    else if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); show(e.key); }
  }

  return (
    <Popover.Root open={open} onOpenChange={(next) => (next ? show() : setOpen(false))} modal>
      <Popover.Trigger asChild>
        <button
          ref={ref}
          id={id}
          type="button"
          disabled={disabled}
          autoFocus={autoFocus}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-required={required || undefined}
          {...aria}
          onKeyDown={onTriggerKey}
          className={cn(
            'flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-card px-3 text-left text-sm shadow-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive data-[state=open]:border-primary',
            className,
          )}
        >
          <span className={cn('truncate', !selected && 'text-muted-foreground')}>{selected?.label ?? placeholder}</span>
          <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </Popover.Trigger>
      {name ? <input type="hidden" name={name} value={value} /> : null}
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).querySelector('input')?.focus(); }}
          className="z-50 w-(--radix-popover-trigger-width) min-w-56 overflow-hidden rounded-md border bg-card text-card-foreground shadow-md outline-none"
        >
          <div className="flex items-center gap-2 border-b px-2">
            <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <input
              role="combobox"
              aria-label="Search options"
              aria-expanded="true"
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={visible[active] ? `${listId}-${active}` : undefined}
              autoComplete="off"
              placeholder="Search…"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setActive(0); }}
              onKeyDown={onSearchKey}
              className="h-9 w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
          <div ref={listRef} id={listId} role="listbox" className="max-h-64 overflow-y-auto p-1">
            {visible.length === 0 && <p className="px-2 py-2 text-sm text-muted-foreground">No matches</p>}
            {visible.map((option, index) => (
              <div key={`${option.group ?? ''}:${option.value}`}>
                {option.group && option.group !== visible[index - 1]?.group && (
                  <div role="presentation" className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">{option.group}</div>
                )}
                <div
                  id={`${listId}-${index}`}
                  role="option"
                  data-index={index}
                  data-value={option.value}
                  aria-selected={option.value === value}
                  aria-disabled={option.disabled || undefined}
                  onMouseMove={() => !option.disabled && setActive(index)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(option)}
                  className={cn(
                    'flex min-h-9 cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1 text-sm select-none',
                    index === active && 'bg-muted',
                    option.value === value && 'font-medium text-primary',
                    option.disabled && 'cursor-not-allowed opacity-50',
                  )}
                >
                  <span className="truncate">{option.label}</span>
                  {option.value === value && <Check aria-hidden="true" className="size-4 shrink-0" />}
                </div>
              </div>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
