import { useCallback, useEffect, useState } from 'react';
import type { DataStats, UpdateCheckResult } from '@workbench/sdk';
import { formatBytes } from '@workbench/sdk';
import {
  Badge,
  Button,
  Callout,
  Card,
  HelpTip,
  Icon,
  IconButton,
  PageHeader,
  SegmentedControl,
  SwitchRow,
  toast,
  cx,
} from '@workbench/ui';
import iconUrl from '../assets/icon.svg';
import type { AccentName, Density, ThemePreference } from '../core/appTypes';
import { describeError, getBackend } from '../lib/bridge';
import { formatDateTime } from '../lib/format';
import { readAppearance, saveSetting, useUiStore } from '../state/uiStore';

const ACCENTS: Array<{ value: AccentName; label: string }> = [
  { value: 'ember', label: '余烬' },
  { value: 'cobalt', label: '钴蓝' },
  { value: 'moss', label: '苔绿' },
  { value: 'iris', label: '鸢尾' },
];

const UPDATE_TONE: Record<UpdateCheckResult['status'], 'neutral' | 'success' | 'info' | 'warning' | 'danger'> = {
  up_to_date: 'success',
  update_available: 'info',
  unconfigured: 'neutral',
  error: 'danger',
};

const UPDATE_TITLE: Record<UpdateCheckResult['status'], string> = {
  up_to_date: '已是最新版本',
  update_available: '发现新版本',
  unconfigured: '尚未配置发布源',
  error: '更新检查失败',
};

export function SettingsView() {
  const backend = getBackend();
  const bootstrap = useUiStore((state) => state.bootstrap);
  const settings = useUiStore((state) => state.settings);
  const sidebarCollapsed = useUiStore((state) => state.sidebarCollapsed);
  const setSidebarCollapsed = useUiStore((state) => state.setSidebarCollapsed);
  const appearance = readAppearance(settings);

  const [stats, setStats] = useState<DataStats | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);

  const loadStats = useCallback(async () => {
    try {
      setStats(await backend.dataStats());
    } catch (error) {
      toast({ title: '读取本地存储统计失败', description: describeError(error), tone: 'danger' });
    }
  }, [backend]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  const handleTheme = async (value: ThemePreference) => {
    const saved = await saveSetting('ui.theme', value);
    if (saved) {
      toast({
        title: '外观主题已更新',
        description: value === 'system' ? '现在跟随操作系统的浅色 / 深色偏好。' : `已固定为${value === 'dark' ? '深色' : '浅色'}外观。`,
        tone: 'success',
      });
    }
  };

  const handleAccent = async (value: AccentName) => {
    const saved = await saveSetting('ui.accent', value);
    if (saved) {
      const label = ACCENTS.find((item) => item.value === value)?.label ?? value;
      toast({ title: `强调色已切换为「${label}」`, tone: 'success' });
    }
  };

  const handleDensity = async (value: Density) => {
    const saved = await saveSetting('ui.density', value);
    if (saved) {
      toast({ title: value === 'compact' ? '已切换为紧凑密度' : '已切换为舒适密度', tone: 'success' });
    }
  };

  const copyValue = async (key: string, value: string) => {
    try {
      await backend.clipboardWriteText(value);
      setCopied(key);
      toast({ title: '已复制到剪贴板', description: value, tone: 'success' });
      window.setTimeout(() => setCopied((current) => (current === key ? null : current)), 1800);
    } catch (error) {
      toast({ title: '复制失败', description: describeError(error), tone: 'danger' });
    }
  };

  const handleCheckUpdate = async () => {
    setChecking(true);
    try {
      const result = await backend.updateCheck(bootstrap?.appVersion ?? '0.2.2');
      setUpdateResult(result);
    } catch (error) {
      setUpdateResult({
        status: 'error',
        currentVersion: bootstrap?.appVersion ?? '0.2.2',
        latestVersion: null,
        url: null,
        source: null,
        message: describeError(error),
        checkedAt: new Date().toISOString(),
        feedsConfigured: 0,
        notes: null,
      });
    } finally {
      setChecking(false);
    }
  };

  const paths: Array<{ key: string; label: string; value: string; hint: string }> = [
    { key: 'dataDir', label: '应用数据目录', value: bootstrap?.dataDir ?? '—', hint: '长期文件、运行时库、导出与插件' },
    { key: 'recordsDir', label: '长期数据文件', value: bootstrap?.recordsDir ?? '—', hint: 'records/<命名空间>/<集合>/<记录>.json' },
    { key: 'inboxDir', label: '输入收件箱文件', value: bootstrap?.inboxDir ?? '—', hint: 'inbox/<输入 id>.json' },
    { key: 'dbPath', label: 'SQLite 运行时库', value: bootstrap?.dbPath ?? '—', hint: '只保存设置、插件状态、任务与日志' },
    { key: 'exportsDir', label: '导出目录', value: bootstrap?.exportsDir ?? '—', hint: 'Markdown / CSV / XLSX / JSON 等' },
    { key: 'pluginsDir', label: '插件目录', value: bootstrap?.pluginsDir ?? '—', hint: '预留给后续外部插件包安装' },
  ];

  const isDesktop = bootstrap?.runtime === 'tauri';

  return (
    <div className="page settings-page">
      <PageHeader
        title="设置"
        meta={<Badge tone="neutral" mono>LOCAL ONLY</Badge>}
        help={
          <>
            <strong>本机偏好与存储</strong>
            外观与壳层偏好保存在 SQLite 运行时库；长期数据保存在本地 JSON 文件。没有账号、云同步、远程存储或系统级全局快捷键；应用内使用 Ctrl/⌘ + K 打开命令面板。
          </>
        }
        helpLabel="关于设置"
      />

      <div className="settings-grid">
        <Card className="settings-card settings-span-7" padding="none">
          <div className="settings-card__head">
            <div className="settings-card__title-row">
              <h2>外观与偏好</h2>
              <HelpTip
                label="关于外观与偏好"
                content="外观偏好会立即应用到壳层与所有插件面板，并缓存一份到本机用于首屏防闪烁；设置保存在 SQLite 运行时库。"
              />
            </div>
            <span className="settings-card__glyph">
              <Icon name="sparkles" size={18} />
            </span>
          </div>
          <div className="settings-card__body">
            <div className="settings-row">
              <div className="settings-row__label">
                <strong>外观主题</strong>
                <HelpTip label="外观主题说明" content="默认浅色冷灰，不跟随系统；“跟随系统”会读取操作系统深浅色偏好，也可固定为浅色或深色。" />
              </div>
              <SegmentedControl<ThemePreference>
                value={appearance.theme}
                onChange={(value) => void handleTheme(value)}
                ariaLabel="外观主题"
                options={[
                  { value: 'system', label: '跟随系统', icon: <Icon name="monitor" size={14} /> },
                  { value: 'light', label: '浅色', icon: <Icon name="sun" size={14} /> },
                  { value: 'dark', label: '深色', icon: <Icon name="moon" size={14} /> },
                ]}
              />
            </div>
            <div className="settings-divider" />
            <div className="settings-row">
              <div className="settings-row__label">
                <strong>强调色</strong>
                <HelpTip label="强调色说明" content="用于主按钮、选中态、链接与焦点环；同一套设计 token 贯穿壳层和所有插件面板。" />
              </div>
              <div className="accent-picker" role="radiogroup" aria-label="强调色">
                {ACCENTS.map((option) => {
                  const active = appearance.accent === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      aria-label={`强调色：${option.label}`}
                      className={cx('accent-option', active && 'is-active')}
                      onClick={() => void handleAccent(option.value)}
                      data-testid={`accent-${option.value}`}
                    >
                      <span className="accent-option__swatch" data-accent={option.value}>
                        {active ? <Icon name="check" size={14} strokeWidth={2.4} /> : null}
                      </span>
                      <span className="accent-option__label">{option.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="settings-divider" />
            <div className="settings-row">
              <div className="settings-row__label">
                <strong>界面密度</strong>
                <HelpTip label="界面密度说明" content="紧凑模式会缩小控件高度、表格行高与页面留白，适合信息密集场景。" />
              </div>
              <SegmentedControl<Density>
                value={appearance.density}
                onChange={(value) => void handleDensity(value)}
                ariaLabel="界面密度"
                options={[
                  { value: 'comfortable', label: '舒适' },
                  { value: 'compact', label: '紧凑' },
                ]}
              />
            </div>
            <div className="settings-divider" />
            <SwitchRow
              checked={sidebarCollapsed}
              onCheckedChange={setSidebarCollapsed}
              label="收起侧边栏"
              helpLabel="收起侧边栏说明"
              help="只保留图标导航，为内容区腾出更多横向空间；也可以随时点击侧栏底部的按钮切换。"
            />
          </div>
        </Card>

        <Card className="settings-card settings-span-5" padding="none">
          <div className="settings-card__head">
            <div className="settings-card__title-row">
              <h2>版本与更新</h2>
              <HelpTip
                label="关于版本与更新"
                content="从配置的 GitHub / GitCode Release 源检查新版本，只读取公开的 Release 元数据，不上传任何本地数据。当前版本的更新检查为只读提示，下载与安装由 Release 安装包完成；macOS ad-hoc 签名包的首次启动引导见 docs/install-macos.md。"
              />
            </div>
            <span className="settings-card__glyph">
              <Icon name="download" size={18} />
            </span>
          </div>
          <div className="settings-card__body settings-update">
            <div className="settings-update__current">
              <span className="settings-update__logo">
                <img src={iconUrl} alt="" />
              </span>
              <div>
                <strong>Workbench v{bootstrap?.appVersion ?? '0.2.2'}</strong>
                <em>
                  stable 通道 · 内核契约 {bootstrap?.kernelVersion ?? '0.2.0'}
                </em>
              </div>
              <Badge tone={isDesktop ? 'success' : 'warning'} dot>
                {isDesktop ? '桌面端' : '浏览器预览'}
              </Badge>
            </div>
            <Button
              variant="secondary"
              block
              leadingIcon={<Icon name="refresh" size={15} className={checking ? 'wb-spin' : undefined} />}
              loading={checking}
              onClick={() => void handleCheckUpdate()}
              data-testid="check-update"
            >
              检查更新
            </Button>
            {updateResult ? (
              <Callout tone={UPDATE_TONE[updateResult.status]} title={UPDATE_TITLE[updateResult.status]}>
                <p>{updateResult.message}</p>
                <div className="settings-update__meta">
                  <span>当前 {updateResult.currentVersion}</span>
                  {updateResult.latestVersion ? <span>最新 {updateResult.latestVersion}</span> : null}
                  {updateResult.url ? <code className="wb-mono">{updateResult.url}</code> : null}
                  <span>检查于 {formatDateTime(updateResult.checkedAt)}</span>
                </div>
                {updateResult.notes ? <p className="settings-update__notes">{updateResult.notes}</p> : null}
              </Callout>
            ) : null}
          </div>
        </Card>

        <Card className="settings-card settings-span-12" padding="none">
          <div className="settings-card__head">
            <div className="settings-card__title-row">
              <h2>本地存储与运行环境</h2>
              <HelpTip
                label="关于本地存储"
                content="数据默认只保存在本机。卸载应用不会自动删除数据目录，需要自行备份或清理。长期记录与输入是 records/、inbox/ 下的可读文件；SQLite 只保存设置、插件状态、任务与日志。"
              />
            </div>
            <span className="settings-card__glyph">
              <Icon name="hard-drive" size={18} />
            </span>
          </div>
          <div className="settings-card__body">
            <div className="settings-paths">
              {paths.map((row) => (
                <div key={row.key} className="path-row">
                  <div className="path-row__label">
                    <div className="path-row__label-row">
                      <strong>{row.label}</strong>
                      <HelpTip content={row.hint} label={`${row.label}说明`} />
                    </div>
                  </div>
                  <div className="path-row__value-wrap">
                    <code className="path-row__value wb-mono" title={row.value}>
                      {row.value}
                    </code>
                    <IconButton
                      label={`复制${row.label}`}
                      size="sm"
                      icon={<Icon name={copied === row.key ? 'check' : 'copy'} size={14} />}
                      onClick={() => void copyValue(row.key, row.value)}
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="settings-storage-strip">
              <div>
                <span>长期数据文件</span>
                <strong className="wb-mono">{formatBytes(stats?.filesBytes ?? 0)}</strong>
              </div>
              <div>
                <span>SQLite 运行时库</span>
                <strong className="wb-mono">{formatBytes(stats?.dbBytes ?? bootstrap?.dbBytes ?? 0)}</strong>
              </div>
              <div>
                <span>数据记录</span>
                <strong className="wb-mono">{stats?.totalRecords ?? 0}</strong>
              </div>
              <div>
                <span>输入 / 任务 / 日志</span>
                <strong className="wb-mono">
                  {stats?.totalInputs ?? 0} / {stats?.totalTasks ?? 0} / {stats?.totalLogs ?? 0}
                </strong>
              </div>
              <div>
                <span>Schema</span>
                <strong className="wb-mono">v{stats?.schemaVersion ?? bootstrap?.schemaVersion ?? 2}</strong>
              </div>
              <div>
                <span>运行环境</span>
                <strong className="wb-mono">{bootstrap?.runtime === 'tauri' ? 'TAURI 2' : 'BROWSER PREVIEW'}</strong>
              </div>
            </div>

          </div>
        </Card>

        <Card className="settings-about settings-span-12" padding="none">
          <div className="settings-about__brand">
            <img src={iconUrl} alt="" className="settings-about__logo" />
            <div className="settings-about__text">
              <div className="settings-about__title-row">
                <h2>Workbench</h2>
                <Badge tone="accent" mono>
                  v{bootstrap?.appVersion ?? '0.2.2'}
                </Badge>
              </div>
              <p>本地优先的跨平台桌面工作平台底座，不内置具体业务工具。</p>
            </div>
            <div className="settings-about__meta">
              <span>© 2026 Workbench Contributors</span>
            </div>
          </div>
          <div className="settings-about__chips">
            <Badge tone="neutral">Tauri 2</Badge>
            <Badge tone="neutral">React 19</Badge>
            <Badge tone="neutral">TypeScript</Badge>
            <Badge tone="neutral">Rust</Badge>
            <Badge tone="neutral">SQLite 运行时</Badge>
            <Badge tone="neutral">JSON 文件</Badge>
            <Badge tone="accent">插件契约 v0.1</Badge>
            <Badge tone="neutral">设计 Token</Badge>
          </div>
          <div className="settings-about__foot">
            <Icon name="shield-check" size={14} />
            数据保存在本机 · 无账号 · 无云同步
          </div>
        </Card>
      </div>
    </div>
  );
}
