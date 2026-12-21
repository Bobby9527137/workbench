import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CollectionStat, DataRecord, DataStats, ExportTable, JsonObject } from '@workbench/sdk';
import { formatSmartCopy, tableToCsv, tableToXlsxBase64 } from '@workbench/sdk';
import {
  Badge,
  Button,
  Callout,
  Card,
  Dialog,
  DialogContent,
  EmptyState,
  HelpTip,
  Icon,
  IconButton,
  Input,
  PageHeader,
  SegmentedControl,
  toast,
} from '@workbench/ui';
import { describeError, getBackend } from '../lib/bridge';
import { formatBytes, formatDateTime, prettyJson, relativeTime, shortJsonPreview } from '../lib/format';
import { useUiStore } from '../state/uiStore';

const MAX_EXPORT_RECORDS = 5000;

function collectionKey(namespace: string, collection: string): string {
  return `${namespace}::${collection}`;
}

function recordJson(record: DataRecord): JsonObject {
  return record.data && typeof record.data === 'object' && !Array.isArray(record.data)
    ? (record.data as JsonObject)
    : { value: record.data };
}

type ExportChoice = 'csv' | 'json' | 'xlsx';

export function DataView() {
  const backend = getBackend();
  const plugins = useUiStore((state) => state.plugins);
  const setActiveView = useUiStore((state) => state.setActiveView);

  const [stats, setStats] = useState<DataStats | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [records, setRecords] = useState<DataRecord[]>([]);
  const [search, setSearch] = useState('');
  const [loadingRecords, setLoadingRecords] = useState(false);
  const [detail, setDetail] = useState<DataRecord | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<ExportChoice>('csv');
  const [exporting, setExporting] = useState(false);

  const declarations = useMemo(() => {
    const map = new Map<string, { title: string; description?: string; schema?: JsonObject; pluginName: string }>();
    for (const plugin of plugins) {
      const manifest = plugin.manifest;
      if (!manifest) continue;
      for (const declaration of manifest.contributes.data ?? []) {
        const namespace = `plugin:${plugin.pluginId}`;
        map.set(collectionKey(namespace, declaration.collection), {
          title: declaration.title,
          description: declaration.description,
          schema: declaration.schema,
          pluginName: manifest.name,
        });
      }
    }
    return map;
  }, [plugins]);

  const refreshAll = useCallback(
    async (preferredKey?: string | null) => {
      try {
        const next = await backend.dataStats();
        setStats(next);
        setSelected((previous) => {
          const wanted = preferredKey !== undefined ? preferredKey : previous;
          if (wanted && next.collections.some((item) => collectionKey(item.namespace, item.collection) === wanted)) {
            return wanted;
          }
          const first = next.collections[0];
          return first ? collectionKey(first.namespace, first.collection) : null;
        });
      } catch (error) {
        toast({ title: '读取本地数据统计失败', description: describeError(error), tone: 'danger' });
      }
    },
    [backend],
  );

  useEffect(() => {
    void refreshAll(null);
  }, [refreshAll]);

  const selectedStat: CollectionStat | null = useMemo(() => {
    if (!stats || !selected) return null;
    return stats.collections.find((item) => collectionKey(item.namespace, item.collection) === selected) ?? null;
  }, [selected, stats]);

  useEffect(() => {
    if (!selectedStat) {
      setRecords([]);
      return undefined;
    }
    let cancelled = false;
    setLoadingRecords(true);
    const timer = window.setTimeout(
      () => {
        void backend
          .dataList({
            namespace: selectedStat.namespace,
            collection: selectedStat.collection,
            search: search.trim() || undefined,
            limit: 200,
            offset: 0,
          })
          .then((rows) => {
            if (!cancelled) setRecords(rows);
          })
          .catch((error) => {
            if (!cancelled) {
              setRecords([]);
              toast({ title: '读取集合记录失败', description: describeError(error), tone: 'danger' });
            }
          })
          .finally(() => {
            if (!cancelled) setLoadingRecords(false);
          });
      },
      search.trim() ? 180 : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [backend, search, selectedStat]);

  const handleDeleteRecord = async (record: DataRecord) => {
    setBusy(`delete:${record.id}`);
    try {
      await backend.dataDelete(record.namespace, record.collection, record.id);
      if (detail?.id === record.id) setDetail(null);
      await refreshAll(selected);
      toast({ title: '记录已删除', description: record.id, tone: 'neutral' });
    } catch (error) {
      toast({ title: '删除记录失败', description: describeError(error), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  };

  const handleClearCollection = async () => {
    if (!selectedStat) return;
    setBusy('clear');
    try {
      const removed = await backend.dataClearCollection(selectedStat.namespace, selectedStat.collection);
      setConfirmClear(false);
      setDetail(null);
      await refreshAll(selected);
      toast({ title: '集合已清空', description: `已移除 ${removed} 条记录。`, tone: 'neutral' });
    } catch (error) {
      toast({ title: '清空集合失败', description: describeError(error), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  };

  const handleCopyRecord = async (record: DataRecord) => {
    setBusy('copy');
    try {
      await backend.clipboardWriteText(formatSmartCopy(prettyJson(record.data), 'plain'));
      toast({ title: '已复制记录 JSON', tone: 'success' });
    } catch (error) {
      toast({ title: '复制失败', description: describeError(error), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  };

  const handleExport = async () => {
    if (!selectedStat) return;
    setExporting(true);
    try {
      const all: DataRecord[] = [];
      let offset = 0;
      while (all.length < MAX_EXPORT_RECORDS) {
        const page = await backend.dataList({
          namespace: selectedStat.namespace,
          collection: selectedStat.collection,
          search: search.trim() || undefined,
          limit: 500,
          offset,
        });
        all.push(...page);
        if (page.length < 500) break;
        offset += 500;
      }
      const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
      let format: 'csv' | 'json' | 'xlsx' = exportFormat;
      let content: string;
      let encoding: 'utf8' | 'base64' = 'utf8';
      if (exportFormat === 'json') {
        content = `${JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            namespace: selectedStat.namespace,
            collection: selectedStat.collection,
            search: search.trim() || null,
            count: all.length,
            records: all,
          },
          null,
          2,
        )}\n`;
      } else {
        const table: ExportTable = {
          columns: [
            { key: 'id', label: 'id' },
            { key: 'revision', label: 'revision' },
            { key: 'createdAt', label: 'createdAt' },
            { key: 'updatedAt', label: 'updatedAt' },
            { key: 'data', label: 'data' },
          ],
          rows: all.map((record) => ({
            id: record.id,
            revision: record.revision,
            createdAt: record.createdAt,
            updatedAt: record.updatedAt,
            data: JSON.stringify(record.data),
          })),
        };
        if (exportFormat === 'csv') {
          content = tableToCsv(table);
        } else {
          content = await tableToXlsxBase64(table, selectedStat.collection);
          encoding = 'base64';
        }
      }
      const file = await backend.exportsSave({
        filename: `${selectedStat.collection}-${stamp}`,
        format,
        content,
        encoding,
      });
      setExportOpen(false);
      toast({
        title: '集合已导出',
        description: `${file.filename} · ${formatBytes(file.bytes)}${all.length >= MAX_EXPORT_RECORDS ? '（达到 5,000 条上限）' : ''}`,
        tone: 'success',
      });
    } catch (error) {
      toast({ title: '导出集合失败', description: describeError(error), tone: 'danger' });
    } finally {
      setExporting(false);
    }
  };

  const declaration = selectedStat
    ? declarations.get(collectionKey(selectedStat.namespace, selectedStat.collection))
    : undefined;

  const selectedRecordsCount = selectedStat?.count ?? 0;

  return (
    <div className="page data-page">
      <PageHeader
        title="本地数据"
        meta={
          <Badge tone="neutral" mono>
            JSON + SQLITE v{stats?.schemaVersion ?? 2}
          </Badge>
        }
        help={
          <>
            <strong>长期数据与运行时数据分开存放</strong>
            数据记录以可读 JSON 文件保存在 <code>records/&lt;命名空间&gt;/&lt;集合&gt;/&lt;记录&gt;.json</code>，可直接备份与迁移；SQLite 只保存设置、插件状态、任务与日志等运行时状态。集合详情可查看、检索、导出与清理。
          </>
        }
        helpLabel="关于本地数据存储"
        actions={
          <Button
            variant="secondary"
            leadingIcon={<Icon name="refresh" size={15} className={busy === 'refresh' ? 'wb-spin' : undefined} />}
            onClick={() => {
              setBusy('refresh');
              void refreshAll(selected).finally(() => setBusy(null));
            }}
          >
            刷新
          </Button>
        }
      />

      <div className="stat-strip">
        <div className="stat-tile">
          <span className="stat-tile__label">长期数据文件</span>
          <span className="stat-tile__value wb-mono">{formatBytes(stats?.filesBytes ?? 0)}</span>
          <span className="stat-tile__hint">records + inbox · 可读 JSON</span>
        </div>
        <div className="stat-tile">
          <span className="stat-tile__label">数据记录</span>
          <span className="stat-tile__value wb-mono">{stats?.totalRecords ?? 0}</span>
          <span className="stat-tile__hint">{stats?.collections.length ?? 0} 个集合 · 按命名空间隔离</span>
        </div>
        <div className="stat-tile">
          <span className="stat-tile__label">输入 / 任务 / 日志</span>
          <span className="stat-tile__value wb-mono">
            {(stats?.totalInputs ?? 0) + (stats?.totalTasks ?? 0) + (stats?.totalLogs ?? 0)}
          </span>
          <span className="stat-tile__hint">
            输入 {stats?.totalInputs ?? 0} · 任务 {stats?.totalTasks ?? 0} · 日志 {stats?.totalLogs ?? 0}
          </span>
        </div>
        <div className="stat-tile">
          <span className="stat-tile__label">SQLite 运行时库</span>
          <span className="stat-tile__value wb-mono">{formatBytes(stats?.dbBytes ?? 0)}</span>
          <span className="stat-tile__hint">仅设置、插件、任务与日志 · WAL</span>
        </div>
      </div>

      <div className="data-layout">
        <Card className="data-collections" padding="none">
          <div className="data-collections__head">
            <div>
              <h2>集合</h2>
            </div>
            <Badge tone="neutral" mono>
              {stats?.collections.length ?? 0}
            </Badge>
          </div>
          <div className="data-collections__list">
            {!stats ? (
              <div className="data-placeholder">正在读取文件存储统计…</div>
            ) : stats.collections.length === 0 ? (
              <EmptyState
                compact
                icon={<Icon name="database" size={18} />}
                title="还没有数据集合"
                description="启用底座实验室并运行自检，或让已接入的插件通过数据总线写入记录后，集合会以 JSON 文件出现在这里。"
                action={
                  <Button variant="secondary" size="sm" onClick={() => setActiveView('plugins')}>
                    前往插件中心
                  </Button>
                }
              />
            ) : (
              stats.collections.map((item) => {
                const key = collectionKey(item.namespace, item.collection);
                const active = key === selected;
                const meta = declarations.get(key);
                return (
                  <button
                    key={key}
                    type="button"
                    className={`data-collection${active ? ' is-active' : ''}`}
                    onClick={() => {
                      setSelected(key);
                      setSearch('');
                    }}
                    data-testid={`collection-${item.namespace}-${item.collection}`}
                  >
                    <span className="data-collection__icon">
                      <Icon name="database" size={15} />
                    </span>
                    <span className="data-collection__text">
                      <strong className="wb-truncate">{meta?.title ?? item.collection}</strong>
                      <em className="wb-mono wb-truncate">
                        {item.namespace}/{item.collection}
                      </em>
                    </span>
                    <span className="data-collection__count wb-mono">{item.count}</span>
                  </button>
                );
              })
            )}
          </div>
          <div className="data-collections__foot">
            <Icon name="lock-keyhole" size={13} />
            <span>插件只能访问自己声明的集合</span>
          </div>
        </Card>

        <div className="data-records">
          {selectedStat ? (
            <>
              <div className="data-records__head">
                <div className="data-records__title">
                  <div className="data-records__eyebrow wb-mono">
                    {selectedStat.namespace} / {selectedStat.collection}
                  </div>
                  <div className="data-records__title-row">
                    <h2>{declaration?.title ?? selectedStat.collection}</h2>
                    <HelpTip
                      label="集合说明"
                      content={
                        <>
                          {declaration?.description ??
                            '该集合由内核或插件写入，每条记录是一个 JSON 文件，修改会递增 revision。'}
                          <br />
                          最多显示最近 200 条{search.trim() ? '匹配' : ''}记录，导出最多收集 {MAX_EXPORT_RECORDS.toLocaleString('zh-CN')} 条。
                          {declaration?.schema ? ' 该集合已在插件清单中声明字段 schema。' : ''}
                        </>
                      }
                    />
                  </div>
                  <div className="data-records__badges">
                    <Badge tone="neutral">{selectedRecordsCount} 条记录</Badge>
                    <Badge tone="neutral" mono>
                      {formatBytes(selectedStat.bytes)}
                    </Badge>
                    {declaration ? <Badge tone="accent">{declaration.pluginName} 声明</Badge> : null}
                    {selectedStat.updatedAt ? (
                      <span className="data-records__updated">最近更新 {relativeTime(selectedStat.updatedAt)}</span>
                    ) : null}
                  </div>
                </div>
                <div className="data-records__actions">
                  <Button
                    variant="secondary"
                    size="sm"
                    leadingIcon={<Icon name="file-down" size={14} />}
                    disabled={selectedRecordsCount === 0}
                    onClick={() => setExportOpen(true)}
                  >
                    导出集合
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    leadingIcon={<Icon name="trash-2" size={14} />}
                    disabled={selectedRecordsCount === 0}
                    onClick={() => setConfirmClear(true)}
                  >
                    清空
                  </Button>
                </div>
              </div>

              <div className="data-records__toolbar">
                <Input
                  inputSize="sm"
                  leading={<Icon name="search" size={15} />}
                  placeholder="搜索记录 ID 或 JSON 内容…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  trailing={
                    search ? (
                      <button
                        type="button"
                        className="data-search-clear"
                        aria-label="清除搜索"
                        onClick={() => setSearch('')}
                      >
                        <Icon name="x" size={13} />
                      </button>
                    ) : undefined
                  }
                  aria-label="搜索集合记录"
                />
                <span className="data-records__shown wb-mono">{loadingRecords ? '读取中…' : `${records.length} 条`}</span>
              </div>

              <div className={`data-table${loadingRecords ? ' is-loading' : ''}`}>
                <table className="wb-table data-table__table" aria-label={`${selectedStat.collection} 集合记录`}>
                  <thead>
                    <tr>
                      <th scope="col" style={{ width: '160px' }}>
                        记录 ID
                      </th>
                      <th scope="col">数据预览</th>
                      <th scope="col" style={{ width: '58px' }} className="is-right">
                        版本
                      </th>
                      <th scope="col" style={{ width: '104px' }} className="is-right">
                        更新时间
                      </th>
                      <th scope="col" style={{ width: '82px' }} className="is-right">
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {records.length === 0 && !loadingRecords ? (
                      <tr className="wb-table__empty-row">
                        <td colSpan={5}>
                          <EmptyState
                            compact
                            icon={<Icon name={search.trim() ? 'search' : 'database'} size={18} />}
                            title={search.trim() ? '没有匹配的记录' : '集合里还没有记录'}
                            description={
                              search.trim()
                                ? '搜索同时匹配记录 ID 与 JSON 内容。'
                                : '插件调用 ctx.storage.put 后，记录会出现在这里。'
                            }
                          />
                        </td>
                      </tr>
                    ) : records.length === 0 ? (
                      <tr className="wb-table__empty-row">
                        <td colSpan={5}>
                          <div className="data-placeholder">正在读取记录…</div>
                        </td>
                      </tr>
                    ) : (
                      records.map((record) => (
                        <tr
                          key={record.id}
                          className="is-clickable"
                          tabIndex={0}
                          onClick={() => setDetail(record)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              setDetail(record);
                            }
                          }}
                          data-testid="data-record-row"
                        >
                          <td>
                            <span className="data-id wb-mono wb-truncate" title={record.id}>
                              {record.id}
                            </span>
                          </td>
                          <td>
                            <span className="data-preview wb-mono" title={shortJsonPreview(record.data, 400)}>
                              {shortJsonPreview(record.data, 128)}
                            </span>
                          </td>
                          <td className="is-right">
                            <span className="data-rev wb-mono">v{record.revision}</span>
                          </td>
                          <td className="is-right">
                            <span className="data-updated" title={formatDateTime(record.updatedAt)}>
                              {relativeTime(record.updatedAt)}
                            </span>
                          </td>
                          <td className="is-right">
                            <div className="row-actions">
                              <IconButton
                                label="查看记录 JSON"
                                size="sm"
                                icon={<Icon name="eye" size={14} />}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setDetail(record);
                                }}
                              />
                              <IconButton
                                label="删除记录"
                                size="sm"
                                icon={
                                  <Icon
                                    name={busy === `delete:${record.id}` ? 'loader-circle' : 'trash-2'}
                                    size={14}
                                    className={busy === `delete:${record.id}` ? 'wb-spin' : undefined}
                                  />
                                }
                                disabled={busy === `delete:${record.id}`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void handleDeleteRecord(record);
                                }}
                              />
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              {declaration?.schema ? (
                <div className="data-records__foot">
                  <span />
                  <span className="data-records__schema wb-mono">
                    <Icon name="code-2" size={13} /> schema 已声明
                  </span>
                </div>
              ) : null}
            </>
          ) : (
            <Card padding="none">
              <EmptyState
                icon={<Icon name="database" size={20} />}
                title={stats ? '选择一个集合开始浏览' : '正在打开本地数据…'}
                description="数据按「命名空间 / 集合 / 记录」组织并保存为 JSON 文件。"
              />
            </Card>
          )}
        </div>
      </div>

      <Dialog
        open={Boolean(detail)}
        onOpenChange={(open) => {
          if (!open) setDetail(null);
        }}
      >
        {detail ? (
          <DialogContent
            size="lg"
            title="记录详情"
            description={`${detail.namespace} / ${detail.collection} / ${detail.id}`}
            footer={
              <>
                <Button
                  variant="secondary"
                  leadingIcon={<Icon name="copy" size={14} />}
                  loading={busy === 'copy'}
                  onClick={() => void handleCopyRecord(detail)}
                >
                  复制 JSON
                </Button>
                <Button
                  variant="danger"
                  leadingIcon={<Icon name="trash-2" size={14} />}
                  loading={busy === `delete:${detail.id}`}
                  onClick={() => void handleDeleteRecord(detail)}
                >
                  删除记录
                </Button>
              </>
            }
          >
            <div className="record-detail">
              <div className="record-detail__meta">
                <div>
                  <span>修订版本</span>
                  <strong className="wb-mono">v{detail.revision}</strong>
                </div>
                <div>
                  <span>创建时间</span>
                  <strong>{formatDateTime(detail.createdAt)}</strong>
                </div>
                <div>
                  <span>更新时间</span>
                  <strong>{formatDateTime(detail.updatedAt)}</strong>
                </div>
              </div>
              <pre className="json-view json-view--lg wb-selectable">{prettyJson(recordJson(detail))}</pre>
              {declaration?.schema ? (
                <>
                  <div className="record-detail__label">清单声明的字段约定</div>
                  <pre className="json-view wb-selectable">{prettyJson(declaration.schema)}</pre>
                </>
              ) : null}
            </div>
          </DialogContent>
        ) : null}
      </Dialog>

      <Dialog open={exportOpen} onOpenChange={setExportOpen}>
        <DialogContent
          title="导出集合"
          description={
            selectedStat
              ? `${selectedStat.namespace} / ${selectedStat.collection} · 当前筛选下最多 ${MAX_EXPORT_RECORDS.toLocaleString('zh-CN')} 条`
              : undefined
          }
          footer={
            <>
              <Button variant="ghost" onClick={() => setExportOpen(false)}>
                取消
              </Button>
              <Button
                variant="primary"
                leadingIcon={<Icon name="file-down" size={14} />}
                loading={exporting}
                onClick={() => void handleExport()}
              >
                导出 {exportFormat.toUpperCase()}
              </Button>
            </>
          }
        >
          <div className="export-dialog">
            <SegmentedControl<ExportChoice>
              value={exportFormat}
              onChange={setExportFormat}
              fullWidth
              ariaLabel="导出格式"
              options={[
                { value: 'csv', label: 'CSV', icon: <Icon name="file-text" size={14} /> },
                { value: 'xlsx', label: 'Excel (XLSX)', icon: <Icon name="file-spreadsheet" size={14} /> },
                { value: 'json', label: 'JSON', icon: <Icon name="file-json" size={14} /> },
              ]}
            />
            <Callout tone="info" title="统一导出规范">
              {exportFormat === 'json'
                ? '导出完整记录对象（含元数据），保留原始数据类型，适合备份或交给其他工具。'
                : 'CSV 与 XLSX 使用同一套列：id、revision、createdAt、updatedAt、data（JSON 文本）。XLSX 通过模板与导出层在本地生成，不经过网络。'}
            </Callout>
            <p className="export-dialog__note">
              文件会写入本机数据目录下的 <code className="lab-code-chip">exports/</code>；如果重名，内核会自动追加序号，不覆盖既有文件。
            </p>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmClear} onOpenChange={setConfirmClear}>
        <DialogContent
          title={selectedStat ? `清空 ${selectedStat.collection} 集合？` : '清空集合？'}
          description={
            selectedStat
              ? `将删除 ${selectedStat.namespace}/${selectedStat.collection} 下的全部 ${selectedStat.count} 条记录，且不可撤销。`
              : undefined
          }
          size="sm"
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmClear(false)}>
                取消
              </Button>
              <Button variant="danger" loading={busy === 'clear'} onClick={() => void handleClearCollection()}>
                确认清空
              </Button>
            </>
          }
        >
          <Callout tone="warning" title="只影响当前集合">
            其他集合、输入、任务和日志不会被删除；建议先导出一份备份。
          </Callout>
        </DialogContent>
      </Dialog>
    </div>
  );
}
