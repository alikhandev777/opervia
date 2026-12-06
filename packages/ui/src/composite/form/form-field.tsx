import {
  type ChangeEvent, Children, type ComponentProps, Fragment, isValidElement, type ReactNode, type Ref, useId, useState,
} from 'react';
import { cn } from '../../lib/cn.ts';
import { Label } from '../../primitives/primitives.tsx';
import { SEARCHABLE_THRESHOLD, SearchableSelect, type SearchableOption } from '../../primitives/searchable-select.tsx';

export interface FormFieldProps {
  label: string;
  error?: string | undefined;
  hint?: string | undefined;
  className?: string;
  /** Render prop receiving the ids/aria attributes to spread onto the control. */
  children: (control: {
    id: string;
    'aria-invalid': true | undefined;
    'aria-describedby': string | undefined;
  }) => ReactNode;
}

/** Label + control + error/hint with correct ARIA wiring (TanStack Form or plain state). */
export function FormField({ label, error, hint, className, children }: FormFieldProps) {
  const id = useId();
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <Label htmlFor={id}>{label}</Label>
      {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy })}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

const textOf = (node: ReactNode): string =>
  typeof node === 'string' || typeof node === 'number'
    ? String(node)
    : Array.isArray(node)
      ? node.map(textOf).join('')
      : isValidElement<{ children?: ReactNode }>(node)
        ? textOf(node.props.children)
        : '';

/** Reads the `<option>`/`<optgroup>` children (through arrays and fragments) into a flat list. */
function collectOptions(children: ReactNode, group?: string, out: SearchableOption[] = []): SearchableOption[] {
  Children.forEach(children, (child) => {
    if (!isValidElement<{ children?: ReactNode; value?: unknown; disabled?: boolean; label?: string }>(child)) return;
    if (child.type === Fragment) collectOptions(child.props.children, group, out);
    else if (child.type === 'optgroup') collectOptions(child.props.children, child.props.label, out);
    else if (child.type === 'option') {
      const label = textOf(child.props.children);
      out.push({
        value: child.props.value === undefined ? label : String(child.props.value),
        label,
        ...(child.props.disabled ? { disabled: true } : {}),
        ...(group ? { group } : {}),
      });
    }
  });
  return out;
}

/**
 * The native `<select>`. With more than five options it becomes a searchable drop-down; callers
 * keep the same API (`<option>` children, `value`, `onChange(e)` reading `e.target.value`).
 */
export function NativeSelect({ className, children, ...props }: ComponentProps<'select'>) {
  const options = collectOptions(children);
  const searchable = !props.multiple && options.length > SEARCHABLE_THRESHOLD;
  const controlled = props.value !== undefined;
  const [inner, setInner] = useState(() =>
    props.defaultValue !== undefined ? String(props.defaultValue) : (options[0]?.value ?? ''));

  if (searchable) {
    const { onChange, value, ref, id, name, disabled, required, autoFocus } = props;
    const emit = (next: string) => {
      if (!controlled) setInner(next);
      const target = { value: next, name: name ?? '', id: id ?? '' } as unknown as EventTarget & HTMLSelectElement;
      onChange?.({ target, currentTarget: target, type: 'change' } as unknown as ChangeEvent<HTMLSelectElement>);
    };
    return (
      <SearchableSelect
        options={options}
        value={controlled ? String(value) : inner}
        onValueChange={emit}
        {...(ref ? { ref: ref as unknown as Ref<HTMLButtonElement> } : {})}
        {...(id ? { id } : {})}
        {...(name ? { name } : {})}
        {...(disabled ? { disabled } : {})}
        {...(required ? { required } : {})}
        {...(autoFocus ? { autoFocus } : {})}
        {...(props['aria-label'] ? { 'aria-label': props['aria-label'] } : {})}
        {...(props['aria-labelledby'] ? { 'aria-labelledby': props['aria-labelledby'] } : {})}
        {...(props['aria-describedby'] ? { 'aria-describedby': props['aria-describedby'] } : {})}
        {...(props['aria-invalid'] ? { 'aria-invalid': props['aria-invalid'] } : {})}
        {...(className ? { className } : {})}
      />
    );
  }
  return (
    <select
      className={cn(
        'h-9 w-full rounded-md border border-input bg-card px-3 text-sm disabled:opacity-50 aria-invalid:border-destructive',
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
}

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      className={cn(
        'min-h-20 w-full rounded-md border border-input bg-card px-3 py-2 text-sm placeholder:text-muted-foreground aria-invalid:border-destructive',
        className,
      )}
      {...props}
    />
  );
}
