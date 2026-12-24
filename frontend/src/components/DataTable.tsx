import type { ButtonHTMLAttributes, Key, ReactNode } from 'react';
import { motion } from 'framer-motion';

export interface DataTableColumn<T> {
  id: string;
  header: ReactNode;
  headerClassName?: string;
  cellClassName?: string;
  render: (row: T, index: number) => ReactNode;
}

type TableAccessibleNameProps =
  | {
      caption: string;
      captionVisible?: boolean;
      ariaLabelledBy?: never;
    }
  | {
      ariaLabelledBy: string;
      caption?: never;
      captionVisible?: never;
    };

export type DataTableProps<T> = TableAccessibleNameProps & {
  data: T[];
  columns: DataTableColumn<T>[];
  getRowKey: (row: T, index: number) => Key;
  wrapperClassName?: string;
  tableClassName?: string;
  theadClassName?: string;
  tbodyClassName?: string;
  defaultHeaderClassName?: string;
  defaultCellClassName?: string;
  rowClassName?: string | ((row: T, index: number) => string);
  animateRows?: boolean;
  loading?: boolean;
  loadingContent?: ReactNode;
  emptyState?: ReactNode;
  hideTableWhenEmpty?: boolean;
};

export interface RowActionButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  ariaLabel: string;
}

export function RowActionButton({
  ariaLabel,
  className = '',
  type = 'button',
  children,
  ...props
}: RowActionButtonProps) {
  const hasCustomDisplay = /\b(hidden|block|inline-block|flex|inline-flex|grid|inline-grid)\b/.test(
    className
  );
  const baseClasses = hasCustomDisplay
    ? 'min-h-[24px] min-w-[24px] px-2 py-1 items-center justify-center'
    : 'min-h-[24px] min-w-[24px] px-2 py-1 inline-flex items-center justify-center';

  return (
    <button
      type={type}
      aria-label={ariaLabel}
      className={`${baseClasses} ${className}`.trim()}
      {...props}
    >
      {children}
    </button>
  );
}

export default function DataTable<T>({
  data,
  columns,
  getRowKey,
  caption,
  captionVisible = false,
  ariaLabelledBy,
  wrapperClassName = 'overflow-x-auto',
  tableClassName = 'w-full',
  theadClassName = 'bg-gray-50',
  tbodyClassName = 'divide-y',
  defaultHeaderClassName = 'px-4 py-3 text-left text-sm font-medium',
  defaultCellClassName = 'px-4 py-3',
  rowClassName = 'hover:bg-gray-50',
  animateRows = false,
  loading = false,
  loadingContent,
  emptyState,
  hideTableWhenEmpty = false,
}: DataTableProps<T>) {
  if (loading) {
    return <>{loadingContent ?? <div className="p-8 text-center">Loading...</div>}</>;
  }

  if (hideTableWhenEmpty && data.length === 0) {
    return <>{emptyState ?? null}</>;
  }

  const resolveRowClassName = (row: T, index: number) =>
    typeof rowClassName === 'function' ? rowClassName(row, index) : rowClassName;

  return (
    <>
      <div className={wrapperClassName}>
        <table className={tableClassName} aria-labelledby={ariaLabelledBy}>
          {caption && (
            <caption
              className={
                captionVisible
                  ? 'px-4 py-3 text-left text-sm font-semibold text-gray-900'
                  : 'sr-only'
              }
            >
              {caption}
            </caption>
          )}
          <thead className={theadClassName || undefined}>
            <tr>
              {columns.map((column) => (
                <th
                  key={column.id}
                  scope="col"
                  className={column.headerClassName ?? (defaultHeaderClassName || undefined)}
                >
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className={tbodyClassName || undefined}>
            {data.map((row, index) => {
              const key = getRowKey(row, index);
              const trClassName = resolveRowClassName(row, index) || undefined;

              const cells = columns.map((column) => (
                <td
                  key={column.id}
                  className={column.cellClassName ?? (defaultCellClassName || undefined)}
                >
                  {column.render(row, index)}
                </td>
              ));

              if (animateRows) {
                return (
                  <motion.tr
                    key={key}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className={trClassName}
                  >
                    {cells}
                  </motion.tr>
                );
              }

              return (
                <tr key={key} className={trClassName}>
                  {cells}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!hideTableWhenEmpty && data.length === 0 && emptyState}
    </>
  );
}
