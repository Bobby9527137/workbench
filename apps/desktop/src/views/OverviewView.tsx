import { useCallback, useEffect, useState } from 'react';
import type { DataStats, ExportFile, InputSummary, LogEntry } from '@workbench/sdk';
import { formatBytes } from '@workbench/sdk';
import { Badge, Button, Card, EmptyState, Icon, Kbd, PageHeader, SectionHeading, toast } from '@workbench/ui';
import { eventBus } from '../core/eventBus';
import { describeError, getBackend } from '../lib/bridge';
import { relativeTime, formatUptime } from '../lib/format';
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
      // 最近动态只展示信息级以上的事件，避免设置切换等调试日志淹没关键链路。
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
  const isDesktop = bootstrap?.runtime === 'tauri';

  const handleClipboard = async () => {
    setBusyClipboard(true);
    try {
      const backend = getBackend();
      const item = await backend.inputCaptureClipboard();
      const all = await backend.inputsList(500, 0);
      useUiStore.getState().setInputCount(all.length);
      toast({ title: '已捕获到输入收件箱', description: item.title, tone: 'success' });
      await load();
    } catch (error) {
      toast({ title: '未能读取剪贴板文本', description: describeError(error), tone: 'danger' });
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
      hint: totalPlugins === 0 ? '尚未发现插件包' : '按契约装载并运行中',
      accent: true,
    },
    {
      view: 'data',
      icon: 'database',
      label: '数据记录',
      value: String(stats?.totalRecords ?? 0),
      hint: stats
        ? `${stats.collections.length} 个集合 · ${formatBytes(stats.filesBytes)} 长期文件`
        : '正在读取文件存储',
    },
    {
      view: 'inputs',
      icon: 'inbox',
      label: '输入收件箱',
      value: String(inputCount),
      hint: '剪贴板、文件与手动录入',
    },
    {
      view: 'tasks',
      icon: 'list-checks',
      label: '活动任务',
      value: String(pendingTaskCount),
      hint: pendingTaskCount > 0 ? '包含排队、执行与重试' : '队列当前空闲',
    },
  ];

  const quickActions: Array<{ key: string; icon: string; title: string; desc: string; run: () => void; loading?: boolean }> = [
    {
      key: 'clipboard',
      icon: 'clipboard',
      title: '读取剪贴板',
      desc: '一键存入收件箱',
      run: () => {
        void handleClipboard();
      },
      loading: busyClipboard,
    },
    {
      key: 'inputs',
      icon: 'upload',
      title: '导入文本或文件',
      desc: '统一进入输入收件箱',
      run: () => go('inputs'),
    },
    {
      key: 'data',
      icon: 'database',
      title: '浏览本地数据',
      desc: '查看 JSON 文件与记录',
      run: () => go('data'),
    },
    {
      key: 'plugins',
      icon: activePlugins > 0 ? 'blocks' : 'flask-conical',
      title: activePlugins > 0 ? '管理插件与权限' : '启用示例插件',
      desc: activePlugins > 0 ? `${activePlugins} 个插件运行中` : '用底座实验室验证链路',
      run: () => go('plugins'),
    },
  ];

  return (
    <div className="page overview">
      <PageHeader
        eyebrow="WORKSPACE / OVERVIEW"
        title="工作台已就绪"
        meta={<Badge tone="success" dot>本地运行</Badge>}
        description="一个入口，收拢你的本地工具。Workbench 提供壳层、设计系统与插件契约，具体工具在底座稳定后按需求接入。"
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
              打开命令面板
            </Button>
          </>
        }
      />

      <Card variant="accent" padding="lg" className="overview-hero">
        <div className="overview-hero__copy">
          <div className="overview-hero__chips">
            <Badge tone="accent" dot>
              LOCAL-FIRST
            </Badge>
            <Badge tone="neutral" mono>
              {isDesktop ? 'TAURI 2 · RUST KERNEL' : 'BROWSER PREVIEW'}
            </Badge>
            <Badge tone="neutral" mono>
              KERNEL {bootstrap?.kernelVersion ?? '0.1.0'}
            </Badge>
          </div>
          <h2 className="overview-hero__title">
            工具各自生长，
            <br />
            体验只此一套。
          </h2>
          <p className="overview-hero__desc">
            壳层、字体、间距、表格、弹窗与通知由统一设计系统约束；数据、输入、导出与任务由内核契约提供。新增工具只需要接入插件清单，不必重做底座。
          </p>
          <div className="overview-hero__actions">
            <Button variant="primary" leadingIcon={<Icon name="blocks" size={15} />} onClick={() => go('plugins')}>
              查看插件契约
            </Button>
            <Button variant="secondary" leadingIcon={<Icon name="inbox" size={15} />} onClick={() => go('inputs')}>
              打开输入收件箱
            </Button>
          </div>
        </div>

        <div className="overview-hero__visual" aria-label="Workbench 底座分层">
          <div className="stack-card">
            <div className="stack-card__head">
              <span className="wb-mono">STACK / v0.1</span>
              <span className="stack-card__uptime">
                <Icon name="clock" size={12} /> 已运行 {formatUptime(bootstrap?.startedAt)}
              </span>
            </div>
            <div className="stack-row">
              <span className="stack-row__index wb-mono">01</span>
              <span className="stack-row__icon">
                <Icon name="layout-dashboard" size={16} />
              </span>
              <span className="stack-row__text">
                <strong>桌面壳层 + 设计系统</strong>
                <em>React · Tauri 2 · 设计 Token</em>
              </span>
              <Badge tone="success" dot>
                就绪
              </Badge>
            </div>
            <div className="stack-row">
              <span className="stack-row__index wb-mono">02</span>
              <span className="stack-row__icon">
                <Icon name="puzzle" size={16} />
              </span>
              <span className="stack-row__text">
                <strong>插件运行时 + 契约校验</strong>
                <em>{activePlugins} 个激活 · {totalPlugins} 个已发现</em>
              </span>
              <Badge tone={activePlugins > 0 ? 'accent' : 'neutral'} dot>
                {activePlugins > 0 ? '运行中' : '待接入'}
              </Badge>
            </div>
            <div className="stack-row">
              <span className="stack-row__index wb-mono">03</span>
              <span className="stack-row__icon">
                <Icon name="database" size={16} />
              </span>
              <span className="stack-row__text">
                <strong>文件数据总线 + SQLite 运行时</strong>
                <em>
                  JSON 文件 {formatBytes(stats?.filesBytes ?? 0)} · 运行时库 {formatBytes(stats?.dbBytes ?? 0)}
                </em>
              </span>
              <Badge tone="success" dot>
                已连接
              </Badge>
            </div>
            <div className="stack-row">
              <span className="stack-row__index wb-mono">04</span>
              <span className="stack-row__icon">
                <Icon name="layers" size={16} />
              </span>
              <span className="stack-row__text">
                <strong>输入 / 导出 / 任务 / 日志</strong>
                <em>共享内核服务，不各自造轮子</em>
              </span>
              <Badge tone="neutral" dot>
                统一契约
              </Badge>
            </div>
          </div>
        </div>
      </Card>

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
            title="最近动态"
            description="壳层、内核与插件写入本地日志的最新记录"
            actions={
              <Button variant="ghost" size="sm" trailingIcon={<Icon name="arrow-right" size={14} />} onClick={() => go('logs')}>
                查看全部
              </Button>
            }
          />
          <Card padding="none" className="overview-feed-card">
            {logs.length === 0 ? (
              <EmptyState
                compact
                icon={<Icon name="scroll-text" size={18} />}
                title={loading ? '正在读取本地日志…' : '还没有操作记录'}
                description="启用插件或向收件箱添加输入后，这里会出现内核与插件写入的事件。"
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
          <SectionHeading title="快捷操作" description="从这里直接进入底座提供的通用能力" />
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
                  <em>{action.desc}</em>
                </span>
                <Icon name={action.loading ? 'loader-circle' : 'chevron-right'} size={15} className={action.loading ? 'wb-spin' : 'quick-action__arrow'} />
              </button>
            ))}
          </div>
        </section>
      </div>

      <div className="overview-grid overview-grid--split">
        <section className="overview-panel">
          <SectionHeading
            title="输入收件箱"
            description={`共 ${inputCount} 条 · 最近进入收件箱的内容`}
            actions={
              <Button variant="ghost" size="sm" trailingIcon={<Icon name="arrow-right" size={14} />} onClick={() => go('inputs')}>
                打开收件箱
              </Button>
            }
          />
          <Card padding="none" className="overview-mini-card">
            {inputs.length === 0 ? (
              <EmptyState
                compact
                icon={<Icon name="inbox" size={18} />}
                title="收件箱是空的"
                description="读取剪贴板、导入文本文件，或手动录入一段内容，把分散的原始输入先收进来。"
                action={
                  <Button variant="secondary" size="sm" leadingIcon={<Icon name="plus" size={14} />} onClick={() => go('inputs')}>
                    添加第一条输入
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
                          {item.preview ? ` · ${item.preview}` : ''}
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
            description="模板与导出层写入本机导出目录的文件"
            actions={
              exportsList.length > 0 ? (
                <Badge tone="neutral" mono>
                  {exportsList.length} FILES
                </Badge>
              ) : undefined
            }
          />
          <Card padding="none" className="overview-mini-card">
            {exportsList.length === 0 ? (
              <EmptyState
                compact
                icon={<Icon name="file-down" size={18} />}
                title="还没有导出文件"
                description="在「本地数据」导出集合，或启用底座实验室导出自检报告后，文件会出现在本机导出目录。"
              />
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
                      <Badge tone="neutral" mono>
                        {file.format}
                      </Badge>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>
      </div>

      <div className="overview-footnote">
        <Icon name="shield-check" size={14} />
        <span>
          {bootstrap
            ? `数据目录：${bootstrap.dataDir} · records/ 与 inbox/ 是可读 JSON 长期文件；SQLite 只保存设置、插件状态、任务与日志。`
            : '本地优先 · 无账号、无云同步。'}
        </span>
      </div>
    </div>
  );
}
