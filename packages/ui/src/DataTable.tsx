import type { ReactNode } from 'react';
import { cx } from './utils';

export interface DataTableColumn<T> {
  key: string;
  header: ReactNode;
  render: (row: T, index: number) => ReactNode;
  width?: string;
  align?: 'left' | 'center' | 'right';
  className?: string;
}

export interface DataTableProps<T> {
  columns: Array<DataTableColumn<T>>;
  rows: T[];
  getRowKey: (row: T, index: number) => string;
  empty?: ReactNode;
  loading?: boolean;
  onRowClick?: (row: T, index: number) => void;
  ariaLabel?: string;
  className?: string;
  rowClassName?: (row: T, index: number) => string | undefined;
  footer?: ReactNode;
}

/** 统一表格：固定表头、可访问语义、空状态与行点击。所有页面与插件都应使用它。 */
export function DataTable<T>({
  columns,
  rows,
  getRowKey,
  empty,
  loading = false,
  onRowClick,
  ariaLabel,
  className,
  rowClassName,
  footer,
}: DataTableProps<T>) {
  return (
    <div className={cx('wb-table-wrap', className)}>
      <div className="wb-table-scroll">
        <table className="wb-table" aria-label={ariaLabel} aria-busy={loading || undefined}>
          <thead>
            <tr>
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  style={column.width ? { width: column.width } : undefined}
                  className={cx(column.align && `is-${column.align}`, column.className)}
                >
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr className="wb-table__empty-row">
                <td colSpan={Math.max(1, columns.length)}>{empty ?? '暂无数据'}</td>
              </tr>
            ) : (
              rows.map((row, index) => (
                <tr
                  key={getRowKey(row, index)}
                  className={cx(onRowClick && 'is-clickable', rowClassName?.(row, index))}
                  onClick={onRowClick ? () => onRowClick(row, index) : undefined}
                  tabIndex={onRowClick ? 0 : undefined}
                  onKeyDown={
                    onRowClick
                      ? (event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            onRowClick(row, index);
                          }
                        }
                      : undefined
                  }
                >
                  {columns.map((column) => (
                    <td key={column.key} className={cx(column.align && `is-${column.align}`, column.className)}>
                      {column.render(row, index)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {footer ? <div className="wb-table__footer">{footer}</div> : null}
    </div>
  );
}
