import { useListSalespeople } from '@erp/api-client';
import { FormField, NativeSelect } from '@erp/ui';

/** Sale attribution: empty means the signed-in user. */
export function SalespersonSelect({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  const people = useListSalespeople();
  return (
    <FormField label="Salesperson">
      {(c) => (
        <NativeSelect
          {...c}
          disabled={disabled}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">Me (signed-in user)</option>
          {people.data?.items.map((p) => (
            <option key={p.id} value={p.id}>
              {p.displayName}
            </option>
          ))}
        </NativeSelect>
      )}
    </FormField>
  );
}
