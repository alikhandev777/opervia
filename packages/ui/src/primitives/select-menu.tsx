import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import { Select } from 'radix-ui';
import { useId } from 'react';
import { cn } from '../lib/cn.ts';
import { Button } from './button.tsx';
import { SEARCHABLE_THRESHOLD, SearchableSelect } from './searchable-select.tsx';

interface SelectMenuProps {
  label: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  onValueChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  stacked?: boolean;
}

export function SelectMenu({ label, value, options, onValueChange, placeholder, disabled, className, stacked }: SelectMenuProps) {
  const id = useId();
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", !stacked && "sm:flex-row sm:items-center sm:gap-2")}>
      <label htmlFor={id} className="shrink-0 text-xs font-medium text-muted-foreground">{label}</label>
      {options.length > SEARCHABLE_THRESHOLD ? (
        <SearchableSelect id={id} value={value} options={options} onValueChange={onValueChange}
          {...(placeholder ? { placeholder } : {})} {...(disabled ? { disabled } : {})} {...(className ? { className } : {})} />
      ) : (
      <Select.Root value={value} onValueChange={onValueChange} disabled={disabled}>
        <Select.Trigger asChild>
          <Button
            id={id}
            variant="outline"
            className={cn('min-w-0 justify-between px-3 font-normal focus:border-primary focus:outline-none data-[state=open]:border-primary', className)}
          >
            <span className="truncate"><Select.Value placeholder={placeholder} /></span>
            <Select.Icon asChild><ChevronDown aria-hidden="true" className="text-muted-foreground" /></Select.Icon>
          </Button>
        </Select.Trigger>
        <Select.Portal>
          <Select.Content
            position="popper"
            align="start"
            sideOffset={4}
            collisionPadding={8}
            className="z-50 max-h-[min(18rem,var(--radix-select-content-available-height))] w-(--radix-select-trigger-width) overflow-hidden rounded-md border bg-card text-card-foreground shadow-md outline-none"
          >
            <Select.ScrollUpButton className="flex justify-center py-1"><ChevronUp className="size-4" /></Select.ScrollUpButton>
            <Select.Viewport className="p-1">
              {options.map((option) => (
                <Select.Item
                  key={option.value}
                  value={option.value}
                  className="flex min-h-9 cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1 text-sm outline-none select-none data-[highlighted]:bg-muted data-[state=checked]:font-medium data-[state=checked]:text-primary"
                >
                  <Select.ItemText>{option.label}</Select.ItemText>
                  <Select.ItemIndicator><Check aria-hidden="true" className="size-4" /></Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.Viewport>
            <Select.ScrollDownButton className="flex justify-center py-1"><ChevronDown className="size-4" /></Select.ScrollDownButton>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
      )}
    </div>
  );
}
