import { useCallback, useEffect, useRef, useState } from 'react';
import type { LogEntry, LogLevel } from '@workbench/sdk';
import { formatSmartCopy } from '@workbench/sdk';
import {
  Badge,
  Button,
  Callout,
  Card,
  DataTable,
  Dialog,
  DialogContent,
  EmptyState,
  Icon,
  Input,
  PageHeader,
  Select,
  toast,
  type DataTableColumn,
  type Tone,
} from '@workbench/ui';
import { eventBus } from '../core/eventBus';
import { describeError, getBackend } from '../lib/bridge';
import { formatBytes, formatDateTime, oneLine, prettyJson } from '../lib/format';

type LevelFilter = 'all' | LogLevel;

const LEVEL_META: Record<string, { label: string; tone: Tone }> = {
  debug: { label: '调试', tone: 'neutral' },
  info: { label: '信息', tone: 'info' },
  warn: { label: '警告', tone: 'warning' },
  error: { label: '错误', tone: 'danger' },
};

const LEVEL_OPTIONS: Array<{ value: LevelFilter; label: string }> = [
  { value: 'all', label: '全部级别' },
  { value: 'debug', label: '调试 DEBUG' },
  { value: 'info', label: '信息 INFO' },
  { value: 'warn', label: '警告 WARN' },
  { value: 'error', label: '错误 ERROR' },
];

export function LogsView() {
  const backend = getBackend();
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [level, setLevel] = useState<LevelFilter>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [detail, setDetail] = useState<LogEntry | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [detailBusy, setDetailBusy] = useState(false);
  const firstLoad = useRef(true);

  const load = useCallback(
    async (mode: 'silent' | 'refresh' | 'initial' = 'silent') => {
      if (mode === 'initial') setLoading(true);
      if (mode === 'refresh') setRefreshing(true);
      try {
        const rows = await backend.logList({
          level: level === 'all' ? undefined : level,
          search: search.trim() || undefined,
          limit: 300,
          offset: 0,
        });
        setLogs(rows);
      } catch (error) {
        if (mode !== 'silent') {
          toast({ title: '读取操作日志失败', description: describeError(error), tone: 'danger' });
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [backend, level, search],
  );

  useEffect(() => {
    const timer = window.setTimeout(
      () => {
        void load(firstLoad.current ? 'initial' : 'silent');
        firstLoad.current = false;
      },
      search.trim() ? 180 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [load, search]);

  useEffect(() => {
    let timer: number | undefined;
    const off = eventBus.on('logs:appended', () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void load('silent');
      }, 280);
    });
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, [load]);

  const handleExport = async () => {
    setExporting(true);
    try {
      const rows = await backend.logList({
        level: level === 'all' ? undefined : level,
        search: search.trim() || undefined,
        limit: 1000,
        offset: 0,
      });
      if (rows.length === 0) {
        toast({ title: '当前筛选下没有可导出的日志', tone: 'neutral' });
        return;
      }
      const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
      const content = `${JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          filter: { level, search: search.trim() || null },
          count: rows.length,
          logs: rows,
        },
        null,
        2,
      )}\n`;
      const file = await backend.exportsSave({ filename: `workbench-logs-${stamp}`, format: 'json', content });
      toast({ title: '操作日志已导出', description: `${file.filename} · ${formatBytes(file.bytes)}`, tone: 'success' });
    } catch (error) {
      toast({ title: '导出日志失败', description: describeError(error), tone: 'danger' });
    } finally {
      setExporting(false);
    }
  };

  const handleClear = async () => {
    setClearing(true);
    try {
      const removed = await backend.logClear();
      setConfirmClear(false);
      setDetail(null);
      await load('silent');
      toast({ title: '操作日志已清空', description: `已删除 ${removed} 条本地日志记录。`, tone: 'neutral' });
    } catch (error) {
      toast({ title: '清空日志失败', description: describeError(error), tone: 'danger' });
    } finally {
      setClearing(false);
    }
  };

  const handleCopyDetail = async () => {
    if (!detail) return;
    setDetailBusy(true);
    try {
      const text = detail.detail !== null ? prettyJson(detail.detail) : detail.message;
      await backend.clipboardWriteText(formatSmartCopy(text, 'plain'));
      toast({ title: '已复制日志内容', tone: 'success' });
    } catch (error) {
      toast({ title: '复制失败', description: describeError(error), tone: 'danger' });
    } finally {
      setDetailBusy(false);
    }
  };

  const columns: Array<DataTableColumn<LogEntry>> = [
    {
      key: 'ts',
      header: '时间',
      width: '138px',
      render: (entry) => (
        <span className="log-time wb-mono" title={formatDateTime(entry.ts)}>
          {formatDateTime(entry.ts).slice(5)}
        </span>
      ),
    },
    {
      key: 'level',
      header: '级别',
      width: '76px',
      render: (entry) => {
        const meta = LEVEL_META[entry.level] ?? LEVEL_META.info!;
        return <Badge tone={meta.tone}>{meta.label}</Badge>;
      },
    },
    {
      key: 'source',
      header: '来源',
      width: '188px',
      render: (entry) => (
        <span className="log-source wb-mono wb-truncate" title={entry.source}>
          {entry.source}
        </span>
      ),
    },
    {
      key: 'event',
      header: '事件',
      width: '180px',
      render: (entry) => (
        <span className="log-event wb-mono wb-truncate" title={entry.event}>
          {entry.event}
        </span>
      ),
    },
    {
      key: 'message',
      header: '消息',
      render: (entry) => (
        <span className="log-message wb-truncate" title={entry.message}>
          {oneLine(entry.message, 140)}
        </span>
      ),
    },
  ];

  const hasFilter = level !== 'all' || search.trim().length > 0;

  return (
    <div className="page logs-page">
      <PageHeader
        eyebrow="OBSERVABILITY / LOCAL LOGS"
        title="操作日志"
        meta={
          <Badge tone="neutral" mono>
            LOCAL ONLY
          </Badge>
        }
        description="壳层、内核模块与插件写入的本地操作记录。日志不离开本机，超出 10,000 条时自动裁剪为最近 8,000 条。"
        actions={
          <>
            <Button
              variant="ghost"
              leadingIcon={<Icon name="refresh" size={15} className={refreshing ? 'wb-spin' : undefined} />}
              onClick={() => void load('refresh')}
            >
              刷新
            </Button>
            <Button
              variant="secondary"
              leadingIcon={<Icon name="file-down" size={15} />}
              loading={exporting}
              disabled={logs.length === 0}
              onClick={() => void handleExport()}
            >
              导出 JSON
            </Button>
            <Button
              variant="ghost"
              leadingIcon={<Icon name="trash-2" size={15} />}
              disabled={logs.length === 0 && !hasFilter}
              onClick={() => setConfirmClear(true)}
            >
              清空
            </Button>
          </>
        }
      />

      <Card className="logs-toolbar" padding="sm">
        <div className="logs-toolbar__search">
          <Input
            inputSize="sm"
            leading={<Icon name="search" size={15} />}
            placeholder="搜索来源、事件或消息…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="搜索日志"
            trailing={
              search ? (
                <button type="button" className="data-search-clear" aria-label="清除搜索" onClick={() => setSearch('')}>
                  <Icon name="x" size={13} />
                </button>
              ) : undefined
            }
          />
        </div>
        <Select
          selectSize="sm"
          value={level}
          onChange={(event) => setLevel(event.target.value as LevelFilter)}
          aria-label="按日志级别筛选"
          className="logs-toolbar__level"
        >
          {LEVEL_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
        <span className="logs-toolbar__count wb-mono">{loading ? 'LOADING…' : `${logs.length} ENTRIES`}</span>
      </Card>

      <div data-testid="logs-table">
        <DataTable<LogEntry>
          ariaLabel="操作日志列表"
          columns={columns}
          rows={logs}
          getRowKey={(entry) => String(entry.id)}
          onRowClick={(entry) => setDetail(entry)}
          className="logs-table"
          empty={
            hasFilter ? (
              <EmptyState
                compact
                icon={<Icon name="search" size={18} />}
                title="没有符合条件的日志"
                description="调整级别筛选或搜索关键词后再试。"
                action={
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setLevel('all');
                      setSearch('');
                    }}
                  >
                    清除筛选
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={<Icon name="scroll-text" size={20} />}
                title={loading ? '正在读取本地日志…' : '还没有操作日志'}
                description="内核启动、插件激活、输入捕获、任务重试与导出操作都会记录在这里，便于排查问题。"
              />
            )
          }
          footer={
            <>
              <span>按时间倒序 · 最多显示最近 300 条{hasFilter ? '筛选结果' : ''}</span>
              <span className="wb-mono">LEVEL {level.toUpperCase()}</span>
            </>
          }
        />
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
            title={detail.event}
            description={`${detail.source} · ${formatDateTime(detail.ts)} · #${detail.id}`}
            footer={
              <>
                <Button variant="ghost" onClick={() => setDetail(null)}>
                  关闭
                </Button>
                <Button
                  variant="primary"
                  leadingIcon={<Icon name="copy" size={14} />}
                  loading={detailBusy}
                  onClick={() => void handleCopyDetail()}
                >
                  复制内容
                </Button>
              </>
            }
          >
            <div className="log-detail">
              <div className="log-detail__meta">
                <Badge tone={(LEVEL_META[detail.level] ?? LEVEL_META.info!).tone}>
                  {(LEVEL_META[detail.level] ?? LEVEL_META.info!).label} · {detail.level}
                </Badge>
                {detail.pluginId ? <Badge tone="accent" mono>{detail.pluginId}</Badge> : null}
              </div>
              <div className="log-detail__message wb-selectable">{detail.message}</div>
              {detail.detail !== null ? (
                <>
                  <div className="record-detail__label">附加详情</div>
                  <pre className="json-view wb-selectable">{prettyJson(detail.detail)}</pre>
                </>
              ) : (
                <Callout tone="neutral" title="无附加详情">
                  这条日志只包含消息文本，没有结构化 detail 数据。
                </Callout>
              )}
            </div>
          </DialogContent>
        ) : null}
      </Dialog>

      <Dialog open={confirmClear} onOpenChange={setConfirmClear}>
        <DialogContent
          title="清空全部操作日志？"
          description="将删除 SQLite 运行时库中的全部日志记录，包括调试、信息、警告与错误日志；JSON 长期数据、输入文件与任务账本不受影响。"
          size="sm"
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmClear(false)}>
                取消
              </Button>
              <Button variant="danger" loading={clearing} onClick={() => void handleClear()} data-testid="confirm-clear-logs">
                确认清空日志
              </Button>
            </>
          }
        >
          <Callout tone="warning" title="清空后会写入一条新的审计记录">
            在桌面端，内核会在清空完成后记录一条「logs.cleared」事件，方便确认操作发生过。
          </Callout>
        </DialogContent>
      </Dialog>
    </div>
  );
}
