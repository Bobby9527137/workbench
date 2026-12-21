import { useCallback, useEffect, useState } from 'react';
import type { DataStats, ExportFile, InputSummary, LogEntry } from '@workbench/sdk';
import { formatBytes } from '@workbench/sdk';
import { Badge, Button, Card, EmptyState, Icon, Kbd, PageHeader, SectionHeading, toast } from '@workbench/ui';
import { eventBus } from '../core/eventBus';
import { describeError, getBackend } from '../lib/bridge';
import { relativeTime } from '../lib/format';
import { useUiStore } from '../state/uiStore';
import type { CoreView } from '../core/appTypes';

const sourceLabel: Record<string, string> = {
  manual: '手动录入',
  clipboard: '剪贴板',
  file: '文件导入',
  plugin: '插件',
};

const kindIcon: Record<string, string> = {
  text: 'file-text',
  clipboard: 'clipboard',
  file: 'file',
};

export function OverviewView() {
  const setActiveView = useUiStore((state) => state.setActiveView);
  const setPaletteOpen = useUiStore((state) => state.setPaletteOpen);
  const bootstrap = useUiStore((state) => state.bootstrap);
  const plugins = useUiStore((state) => state.plugins);
  const inputCount = useUiStore((state) => state.inputCount);
  const pendingTaskCount = useUiStore((state) => state.pendingTaskCount);

  const [loading, setLoading] = useState(true);
  const [busyClipboard, setBusyClipboard] = useState(false);
  const [stats, setStats] = useState<DataStats | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [inputs, setInputs] = useState<InputSummary[]>([]);
  const [exportsList, setExportsList] = useState<ExportFile[]>([]);

  const load = useCallback(async () => {
    try {
      const backend = getBackend();
      const [nextStats, nextLogs, nextInputs, nextExports] = await Promise.all([
        backend.dataStats(),
        backend.logList({ limit: 24 }),
        backend.inputsList(4, 0),
        backend.exportsList(),
      ]);
      setStats(nextStats);
      // 最近活动只展示信息级以上的事件，避免设置切换等调试日志淹没关键链路。
      setLogs(nextLogs.filter((entry) => entry.level !== 'debug').slice(0, 6));
      setInputs(nextInputs);
      setExportsList(nextExports.slice(0, 4));
    } catch (error) {
      console.warn('[overview] refresh failed', describeError(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const offs = ['inputs:changed', 'tasks:changed', 'logs:appended', 'plugins:changed'].map((event) =>
      eventBus.on(event, () => {
        void load();
      }),
    );
    return () => offs.forEach((off) => off());
  }, [load]);

  const activePlugins = plugins.filter((plugin) => plugin.status === 'active').length;
  const totalPlugins = plugins.filter((plugin) => !plugin.invalid).length;

  const handleClipboard = async () => {
    setBusyClipboard(true);
    try {
      const backend = getBackend();
      const item = await backend.inputCaptureClipboard();
      const all = await backend.inputsList(500, 0);
      useUiStore.getState().setInputCount(all.length);
      toast({ title: '已存入收件箱', description: item.title, tone: 'success' });
      await load();
    } catch (error) {
      toast({ title: '读取剪贴板失败', description: describeError(error), tone: 'danger' });
    } finally {
      setBusyClipboard(false);
    }
  };

  const go = (view: CoreView) => setActiveView(view);

  const metrics: Array<{
    view: CoreView;
    icon: string;
    label: string;
    value: string;
    hint: string;
    accent?: boolean;
  }> = [
    {
      view: 'plugins',
      icon: 'blocks',
      label: '已启用插件',
      value: `${activePlugins}/${totalPlugins}`,
      hint: totalPlugins === 0 ? '尚未发现插件' : '已启用 / 已发现',
      accent: true,
    },
    {
      view: 'data',
      icon: 'database',
      label: '数据记录',
      value: String(stats?.totalRecords ?? 0),
      hint: stats ? `${stats.collections.length} 个集合 · ${formatBytes(stats.filesBytes)}` : '读取中',
    },
    {
      view: 'inputs',
      icon: 'inbox',
      label: '输入收件箱',
      value: String(inputCount),
      hint: '本地 JSON 文件',
    },
    {
      view: 'tasks',
      icon: 'list-checks',
      label: '活动任务',
      value: String(pendingTaskCount),
      hint: pendingTaskCount > 0 ? '排队或执行中' : '队列空闲',
    },
  ];

  const quickActions: Array<{ key: string; icon: string; title: string; run: () => void; loading?: boolean }> = [
    {
      key: 'clipboard',
      icon: 'clipboard',
      title: '读取剪贴板',
      run: () => {
        void handleClipboard();
      },
      loading: busyClipboard,
    },
    {
      key: 'inputs',
      icon: 'upload',
      title: '导入内容',
      run: () => go('inputs'),
    },
    {
      key: 'data',
      icon: 'database',
      title: '浏览数据',
      run: () => go('data'),
    },
    {
      key: 'plugins',
      icon: activePlugins > 0 ? 'blocks' : 'puzzle',
      title: '管理插件',
      run: () => go('plugins'),
    },
  ];

  return (
    <div className="page overview">
      <PageHeader
        title="工作台"
        meta={
          <Badge tone="success" dot>
            本地运行
          </Badge>
        }
        helpLabel="关于本地工作台"
        help={
          <>
            <strong>本地优先的工作台底座</strong>
            长期记录与输入保存在 <code>records/</code>、<code>inbox/</code> 与 <code>exports/</code> 的可读文件中；SQLite 只保存设置、插件状态、任务与日志。没有账号、云同步或遥测。
            {bootstrap ? (
              <>
                <br />
                数据目录：{bootstrap.dataDir}
              </>
            ) : null}
          </>
        }
        actions={
          <>
            <Button variant="secondary" leadingIcon={<Icon name="blocks" size={15} />} onClick={() => go('plugins')}>
              插件中心
            </Button>
            <Button
              variant="primary"
              leadingIcon={<Icon name="command" size={15} />}
              trailingIcon={<Kbd className="overview__kbd">Ctrl K</Kbd>}
              onClick={() => setPaletteOpen(true)}
            >
              命令面板
            </Button>
          </>
        }
      />

      <div className="overview-metrics">
        {metrics.map((metric) => (
          <button
            key={metric.view}
            type="button"
            className={`overview-metric${metric.accent ? ' overview-metric--accent' : ''}`}
            onClick={() => go(metric.view)}
            data-testid={`metric-${metric.view}`}
          >
            <span className="overview-metric__top">
              <span className="overview-metric__icon">
                <Icon name={metric.icon} size={17} />
              </span>
              <Icon name="arrow-up-right" size={15} className="overview-metric__arrow" />
            </span>
            <span className="overview-metric__value wb-mono">{metric.value}</span>
            <span className="overview-metric__label">{metric.label}</span>
            <span className="overview-metric__hint">{metric.hint}</span>
          </button>
        ))}
      </div>

      <div className="overview-grid overview-grid--activity">
        <section className="overview-panel">
          <SectionHeading
            title="最近活动"
            help="壳层、内核与插件写入的本地日志，仅展示信息级以上的最近事件。完整记录在操作日志页。"
            helpLabel="查看最近活动说明"
            actions={
              <Button variant="ghost" size="sm" trailingIcon={<Icon name="arrow-right" size={14} />} onClick={() => go('logs')}>
                全部日志
              </Button>
            }
          />
          <Card padding="none" className="overview-feed-card">
            {logs.length === 0 ? (
              <EmptyState
                compact
                icon={<Icon name="scroll-text" size={18} />}
                title={loading ? '正在读取…' : '暂无活动记录'}
              />
            ) : (
              <ul className="log-feed">
                {logs.map((entry) => (
                  <li key={entry.id} className="log-feed__item">
                    <span className={`log-feed__dot log-feed__dot--${entry.level}`} aria-hidden="true" />
                    <div className="log-feed__main">
                      <div className="log-feed__message wb-truncate">{entry.message}</div>
                      <div className="log-feed__meta">
                        <span className="wb-mono">{entry.source}</span>
                        <span className="wb-mono log-feed__event">{entry.event}</span>
                      </div>
                    </div>
                    <span className="log-feed__time">{relativeTime(entry.ts)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>

        <section className="overview-panel">
          <SectionHeading title="快捷操作" help="常用入口。读取剪贴板会直接把当前文本保存到输入收件箱。" helpLabel="查看快捷操作说明" />
          <div className="quick-grid">
            {quickActions.map((action) => (
              <button
                key={action.key}
                type="button"
                className="quick-action"
                onClick={action.run}
                disabled={action.loading}
                data-testid={`quick-${action.key}`}
              >
                <span className="quick-action__icon">
                  <Icon name={action.icon} size={17} />
                </span>
                <span className="quick-action__text">
                  <strong>{action.title}</strong>
                </span>
                <Icon
                  name={action.loading ? 'loader-circle' : 'chevron-right'}
                  size={15}
                  className={action.loading ? 'wb-spin' : 'quick-action__arrow'}
                />
              </button>
            ))}
          </div>
        </section>
      </div>

      <div className="overview-grid overview-grid--split">
        <section className="overview-panel">
          <SectionHeading
            title="最近输入"
            help="输入收件箱的最新条目，保存在 inbox/ 下的独立 JSON 文件。完整列表、导入与清空在输入收件箱页。"
            helpLabel="查看最近输入说明"
            actions={
              <Button variant="ghost" size="sm" trailingIcon={<Icon name="arrow-right" size={14} />} onClick={() => go('inputs')}>
                全部输入
              </Button>
            }
          />
          <Card padding="none" className="overview-mini-card">
            {inputs.length === 0 ? (
              <EmptyState
                compact
                icon={<Icon name="inbox" size={18} />}
                title="收件箱是空的"
                action={
                  <Button variant="secondary" size="sm" leadingIcon={<Icon name="plus" size={14} />} onClick={() => go('inputs')}>
                    添加输入
                  </Button>
                }
              />
            ) : (
              <ul className="mini-list">
                {inputs.map((item) => (
                  <li key={item.id}>
                    <button type="button" className="mini-row" onClick={() => go('inputs')}>
                      <span className="mini-row__icon">
                        <Icon name={kindIcon[item.kind] ?? 'file'} size={16} />
                      </span>
                      <span className="mini-row__body">
                        <span className="mini-row__title wb-truncate">{item.title}</span>
                        <span className="mini-row__sub wb-truncate">
                          {sourceLabel[item.source] ?? item.source} · {formatBytes(item.size)}
                        </span>
                      </span>
                      <span className="mini-row__time">{relativeTime(item.createdAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>

        <section className="overview-panel">
          <SectionHeading
            title="最近导出"
            help="模板与导出层写入本机 exports/ 目录的文件，可在本地数据或各插件中导出。"
            helpLabel="查看最近导出说明"
          />
          <Card padding="none" className="overview-mini-card">
            {exportsList.length === 0 ? (
              <EmptyState compact icon={<Icon name="file-down" size={18} />} title="还没有导出文件" />
            ) : (
              <ul className="mini-list">
                {exportsList.map((file) => (
                  <li key={file.path}>
                    <div className="mini-row mini-row--static">
                      <span className="mini-row__icon">
                        <Icon name={file.format === 'xlsx' || file.format === 'csv' ? 'file-spreadsheet' : 'file-text'} size={16} />
                      </span>
                      <span className="mini-row__body">
                        <span className="mini-row__title wb-truncate">{file.filename}</span>
                        <span className="mini-row__sub wb-truncate">
                          {file.format.toUpperCase()} · {formatBytes(file.bytes)} · {relativeTime(file.createdAt)}
                        </span>
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>
      </div>
    </div>
  );
}
