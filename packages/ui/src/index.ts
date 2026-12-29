/**
 * @erp/ui — global, presentational components. No data fetching, no feature imports, no
 * authoritative business calculations. Data arrives via props; actions leave via callbacks.
 */
export { cn } from './lib/cn.ts';
export { Button, buttonVariants, type ButtonProps } from './primitives/button.tsx';
export { SelectMenu } from './primitives/select-menu.tsx';
export {
  ActionMenu,
  type ActionMenuItem,
  type ActionMenuProps,
} from './primitives/action-menu.tsx';
export {
  SEARCHABLE_THRESHOLD,
  SearchableSelect,
  type SearchableOption,
  type SearchableSelectProps,
} from './primitives/searchable-select.tsx';
export {
  Badge,
  badgeVariants,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Skeleton,
  type BadgeProps,
} from './primitives/primitives.tsx';
export {
  ErrorState,
  LoadingSkeleton,
  StatusBadge,
  type ErrorStateProps,
  type LoadingSkeletonProps,
  type StatusBadgeProps,
} from './composite/feedback/feedback.tsx';
export { PageContainer, PageHeader, type PageHeaderProps } from './composite/layout/layout.tsx';
export {
  isPartialDecimal,
  MoneyInput,
  type MoneyInputProps,
} from './composite/inputs/money-input.tsx';
export { Toaster, toast } from 'sonner';
export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTrigger,
  type DialogContentProps,
} from './primitives/dialog.tsx';
export {
  DataTable,
  type DataTableColumn,
  type DataTablePagination,
  type DataTableProps,
} from './composite/data-table/data-table.tsx';
export {
  FormField,
  NativeSelect,
  Textarea,
  type FormFieldProps,
} from './composite/form/form-field.tsx';
export {
  ConfirmDialog,
  useDisclosure,
  type ConfirmDialogProps,
} from './composite/feedback/confirm-dialog.tsx';
export { SaleReceipt, type ReceiptData } from './composite/print/sale-receipt.tsx';
