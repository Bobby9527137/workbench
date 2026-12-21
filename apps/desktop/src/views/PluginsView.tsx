import { useMemo, useState } from 'react';
import type { PluginPermissionDeclaration, PluginRuntimeStatus } from '@workbench/sdk';
import {
  Badge,
  Button,
  Callout,
  Card,
  CheckboxRow,
  CodeBlock,
  Dialog,
  DialogContent,
  EmptyState,
  Icon,
  PageHeader,
  SectionHeading,
  toast,
  type Tone,
} from '@workbench/ui';
import { pluginRuntime } from '../core/pluginRuntime';
import { describeError, getBackend } from '../lib/bridge';
import { prettyJson } from '../lib/format';
import { useUiStore } from '../state/uiStore';
import type { PluginViewEntry } from '../core/appTypes';

const STATUS_META: Record<PluginRuntimeStatus, { label: string; tone: Tone }> = {
  disabled: { label: '已停用', tone: 'neutral' },
  enabling: { label: '启用中', tone: 'warning' },
  active: { label: '运行中', tone: 'success' },
  disabling: { label: '停用中', tone: 'warning' },
  error: { label: '异常', tone: 'danger' },
  incompatible: { label: '内核不兼容', tone: 'warning' },
};

const SCAFFOLD_COMMAND = 'npm run plugin:new -- my-tool';

function normalizeDraft(plugin: PluginViewEntry, selected: string[]): string[] {
  const manifest = plugin.manifest;
  if (!manifest) return [];
  const wanted = new Set(selected);
  return manifest.permissions.filter((permission) => permission.required || wanted.has(permission.id)).map((permission) => permission.id);
}

function defaultDraft(plugin: PluginViewEntry): string[] {
  const manifest = plugin.manifest;
  if (!manifest) return [];
  if (plugin.grantedPermissions.length > 0) return normalizeDraft(plugin, plugin.grantedPermissions);
  return manifest.permissions.map((permission) => permission.id);
}

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((value) => set.has(value));
}

function PermissionLabel({ permission }: { permission: PluginPermissionDeclaration }) {
  return (
    <span className="permission-label">
      <span className="permission-label__title">{permission.title}</span>
      <code className="lab-code-chip">{permission.id}</code>
      <Badge tone={permission.required ? 'neutral' : 'accent'}>{permission.required ? '必需' : '可选'}</Badge>
    </span>
  );
}

export function PluginsView() {
  const plugins = useUiStore((state) => state.plugins);
  const backend = getBackend();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [enableId, setEnableId] = useState<string | null>(null);
  const [enableDraft, setEnableDraft] = useState<string[]>([]);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailDraft, setDetailDraft] = useState<string[]>([]);
  const [savingPermissions, setSavingPermissions] = useState(false);
  const [scaffoldOpen, setScaffoldOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const enableTarget = useMemo(() => plugins.find((plugin) => plugin.pluginId === enableId) ?? null, [enableId, plugins]);
  const detailPlugin = useMemo(() => plugins.find((plugin) => plugin.pluginId === detailId) ?? null, [detailId, plugins]);
  const validPlugins = plugins.filter((plugin) => !plugin.invalid);
  const activeCount = validPlugins.filter((plugin) => plugin.status === 'active').length;
  const errorCount = validPlugins.filter((plugin) => plugin.status === 'error').length;

  const openEnable = (plugin: PluginViewEntry) => {
    if (!plugin.manifest) return;
    setEnableId(plugin.pluginId);
    setEnableDraft(defaultDraft(plugin));
  };

  const openDetail = (plugin: PluginViewEntry) => {
    setDetailId(plugin.pluginId);
    setDetailDraft(defaultDraft(plugin));
  };

  const confirmEnable = async () => {
    if (!enableTarget?.manifest) return;
    setBusyId(enableTarget.pluginId);
    try {
      await pluginRuntime.enable(enableTarget.pluginId, normalizeDraft(enableTarget, enableDraft));
      setEnableId(null);
      toast({
        title: `已启用「${enableTarget.manifest.name}」`,
        description: '插件已按清单装载面板与命令，并出现在侧栏「工具插件」分组。',
        tone: 'success',
      });
    } catch (error) {
      toast({ title: '启用插件失败', description: describeError(error), tone: 'danger' });
    } finally {
      setBusyId(null);
    }
  };

  const handleDisable = async (plugin: PluginViewEntry) => {
    setBusyId(plugin.pluginId);
    try {
      await pluginRuntime.disable(plugin.pluginId);
      toast({
        title: `已停用「${plugin.manifest?.name ?? plugin.pluginId}」`,
        description: '面板与命令已从壳层移除，数据与权限配置仍保留在本机。',
        tone: 'neutral',
      });
    } catch (error) {
      toast({ title: '停用插件失败', description: describeError(error), tone: 'danger' });
    } finally {
      setBusyId(null);
    }
  };

  const handleReload = async () => {
    setReloading(true);
    try {
      await pluginRuntime.reloadAll();
      toast({
        title: '插件运行时已重新加载',
        description: `已按持久化状态重新装载，当前 ${useUiStore.getState().plugins.filter((plugin) => plugin.status === 'active').length} 个插件运行中。`,
        tone: 'success',
      });
    } catch (error) {
      toast({ title: '重新加载失败', description: describeError(error), tone: 'danger' });
    } finally {
      setReloading(false);
    }
  };

  const handleSavePermissions = async () => {
    if (!detailPlugin?.manifest) return;
    setSavingPermissions(true);
    try {
      const updated = await pluginRuntime.setPermissions(detailPlugin.pluginId, normalizeDraft(detailPlugin, detailDraft));
      setDetailDraft(normalizeDraft(detailPlugin, updated.grantedPermissions));
      toast({
        title: '权限配置已保存',
        description:
          detailPlugin.status === 'active'
            ? '新的权限立即对运行中的插件生效；受限操作将返回 permission_denied。'
            : '将在下次启用该插件时生效。',
        tone: 'success',
      });
    } catch (error) {
      toast({ title: '保存权限失败', description: describeError(error), tone: 'danger' });
    } finally {
      setSavingPermissions(false);
    }
  };

  const handleCopyScaffold = async () => {
    try {
      await backend.clipboardWriteText(SCAFFOLD_COMMAND);
      setCopied(true);
      toast({ title: '脚手架命令已复制', tone: 'success' });
      window.setTimeout(() => setCopied(false), 1800);
    } catch (error) {
      toast({ title: '复制失败', description: describeError(error), tone: 'danger' });
    }
  };

  const toggleDraft = (setter: typeof setEnableDraft, list: string[], id: string, checked: boolean) => {
    setter(checked ? [...new Set([...list, id])] : list.filter((value) => value !== id));
  };

  const detailDirty = detailPlugin?.manifest
    ? !sameSet(normalizeDraft(detailPlugin, detailDraft), normalizeDraft(detailPlugin, detailPlugin.grantedPermissions)) ||
      (detailPlugin.grantedPermissions.length === 0 && detailDraft.length > 0)
    : false;

  // 已启用插件始终包含必需权限；未启用插件尚未授权任何权限，但 draft 默认全选，保存后才会持久化。
  const effectiveSavedDraft = detailPlugin ? detailDraft : [];

  return (
    <div className="page plugins-page">
      <PageHeader
        eyebrow="PLUGIN RUNTIME / REGISTRY"
        title="插件中心"
        meta={
          <Badge tone={activeCount > 0 ? 'success' : 'neutral'} dot>
            {activeCount} / {validPlugins.length} 运行中
          </Badge>
        }
        description="Workbench 不把工具写死在壳层里。每个插件通过清单声明权限、面板、命令、数据集合与导出，再由运行时校验并装载。"
        actions={
          <>
            <Button
              variant="secondary"
              leadingIcon={<Icon name="refresh" size={15} className={reloading ? 'wb-spin' : undefined} />}
              loading={reloading}
              onClick={() => void handleReload()}
            >
              重新加载
            </Button>
            <Button
              variant="primary"
              leadingIcon={<Icon name="package-plus" size={15} />}
              onClick={() => setScaffoldOpen(true)}
              data-testid="open-scaffold"
            >
              创建插件
            </Button>
          </>
        }
      />

      <div className="plugins-banner">
        <Callout tone="info" title="契约先于实现" icon={<Icon name="workflow" size={16} />}>
          清单声明什么，运行时才会注册什么；面板或命令缺少实现会在激活前被拒绝。当前阶段插件随应用一同构建，停用 / 启用与权限配置即时生效，数据与设置全部保存在本机。
        </Callout>
      </div>

      <div className="stat-strip stat-strip--three">
        <div className="stat-tile">
          <span className="stat-tile__label">已发现插件</span>
          <span className="stat-tile__value wb-mono">{validPlugins.length}</span>
          <span className="stat-tile__hint">来自 plugins/* 的本地插件包</span>
        </div>
        <div className="stat-tile">
          <span className="stat-tile__label">运行中</span>
          <span className="stat-tile__value wb-mono">{activeCount}</span>
          <span className="stat-tile__hint">已激活并贡献面板 / 命令</span>
        </div>
        <div className="stat-tile">
          <span className="stat-tile__label">需要处理</span>
          <span className="stat-tile__value wb-mono">{errorCount + plugins.filter((plugin) => plugin.invalid).length}</span>
          <span className="stat-tile__hint">激活异常、清单无效或内核不兼容</span>
        </div>
      </div>

      <SectionHeading
        title="已安装插件"
        description="启用前会展示权限清单；停用后数据仍保留，可随时重新启用。"
        actions={
          <Badge tone="neutral" mono>
            {plugins.length} PACKAGES
          </Badge>
        }
      />

      {plugins.length === 0 ? (
        <Card padding="none">
          <EmptyState
            icon={<Icon name="blocks" size={20} />}
            title="还没有发现插件包"
            description="运行脚手架命令创建一个插件包，或在 plugins/ 目录中添加带 plugin.json 与 index.tsx 的目录。"
            action={
              <Button variant="primary" leadingIcon={<Icon name="package-plus" size={15} />} onClick={() => setScaffoldOpen(true)}>
                查看创建方式
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="plugin-grid" data-testid="plugin-grid">
          {plugins.map((plugin) => {
            const manifest = plugin.manifest;
            const status = STATUS_META[plugin.status] ?? STATUS_META.disabled;
            const enabledPermissions = manifest
              ? manifest.permissions.filter((permission) => plugin.grantedPermissions.includes(permission.id)).length
              : 0;
            const declaredPermissions = manifest?.permissions.length ?? 0;
            const contributions = manifest
              ? [
                  { label: '面板', count: manifest.contributes.panels?.length ?? 0 },
                  { label: '命令', count: manifest.contributes.commands?.length ?? 0 },
                  { label: '数据集合', count: manifest.contributes.data?.length ?? 0 },
                  { label: '导出', count: manifest.contributes.exports?.length ?? 0 },
                ]
              : [];
            const busy = busyId === plugin.pluginId;
            return (
              <Card
                key={`${plugin.packageKey}:${plugin.pluginId}`}
                className={`plugin-card${plugin.status === 'active' ? ' is-active' : ''}${plugin.invalid ? ' is-invalid' : ''}`}
                padding="none"
                data-testid={`plugin-card-${plugin.pluginId}`}
              >
                <div className="plugin-card__body">
                  <div className="plugin-card__top">
                    <span className="plugin-card__icon">
                      <Icon name={manifest?.icon ?? (plugin.invalid ? 'triangle-alert' : 'puzzle')} size={22} />
                    </span>
                    <div className="plugin-card__title">
                      <div className="plugin-card__name-row">
                        <h3>{manifest?.name ?? `无效清单 · ${plugin.packageKey}`}</h3>
                        <span className="plugin-card__version wb-mono">
                          v{manifest?.version ?? plugin.installedVersion ?? '—'}
                        </span>
                      </div>
                      <div className="plugin-card__id wb-mono">{plugin.pluginId}</div>
                    </div>
                    <Badge tone={status.tone} dot>
                      {status.label}
                    </Badge>
                  </div>

                  <p className="plugin-card__desc">
                    {manifest?.description ?? '清单未通过校验，运行时不会加载这个插件包。'}
                  </p>

                  {plugin.error ? (
                    <div className={`plugin-card__error${plugin.status === 'incompatible' ? ' is-warning' : ''}`}>
                      <Icon name="triangle-alert" size={14} />
                      <span>{plugin.error}</span>
                    </div>
                  ) : null}

                  {manifest ? (
                    <>
                      <div className="plugin-card__meta">
                        <span>
                          <Icon name="user" size={13} />
                          {manifest.author}
                        </span>
                        <span>
                          <Icon name="cpu" size={13} />
                          内核 <code className="wb-mono">{manifest.kernel}</code>
                        </span>
                        <span>
                          <Icon name="layers" size={13} />
                          {plugin.packageKey}/plugin.json
                        </span>
                      </div>
                      <div className="plugin-card__contributions">
                        {contributions.map((item) => (
                          <span key={item.label} className={`plugin-chip${item.count === 0 ? ' is-zero' : ''}`}>
                            {item.label} <strong className="wb-mono">{item.count}</strong>
                          </span>
                        ))}
                      </div>
                    </>
                  ) : null}
                </div>

                <div className="plugin-card__footer">
                  <span className="plugin-card__perms">
                    <Icon name="shield-check" size={14} />
                    {manifest
                      ? `${enabledPermissions}/${declaredPermissions} 项权限已授权`
                      : '清单校验失败 · 无法启用'}
                  </span>
                  <div className="plugin-card__actions">
                    <Button variant="ghost" size="sm" onClick={() => openDetail(plugin)} data-testid={`plugin-detail-${plugin.pluginId}`}>
                      详情
                    </Button>
                    {plugin.status === 'active' || (plugin.enabled && plugin.status === 'error') ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={busy}
                        onClick={() => void handleDisable(plugin)}
                        data-testid={`plugin-disable-${plugin.pluginId}`}
                      >
                        停用
                      </Button>
                    ) : plugin.status === 'disabled' || (plugin.status === 'error' && !plugin.enabled) ? (
                      <Button
                        variant="primary"
                        size="sm"
                        loading={busy}
                        onClick={() => openEnable(plugin)}
                        data-testid={`plugin-enable-${plugin.pluginId}`}
                      >
                        启用
                      </Button>
                    ) : null}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <div className="plugins-dev-note">
        <span className="plugins-dev-note__icon">
          <Icon name="terminal" size={16} />
        </span>
        <div>
          <strong>新增工具不需要重做壳层</strong>
          <p>
            运行 <code className="lab-code-chip">npm run plugin:new -- &lt;slug&gt;</code> 生成标准插件包；开发服务器会自动发现新清单，再由插件中心启用并授权。
          </p>
        </div>
        <Button variant="ghost" size="sm" trailingIcon={<Icon name="arrow-right" size={14} />} onClick={() => setScaffoldOpen(true)}>
          查看步骤
        </Button>
      </div>

      {/* 启用与授权对话框 */}
      <Dialog
        open={Boolean(enableTarget)}
        onOpenChange={(open) => {
          if (!open && !busyId) setEnableId(null);
        }}
      >
        {enableTarget?.manifest ? (
          <DialogContent
            title={`启用「${enableTarget.manifest.name}」`}
            description={`${enableTarget.manifest.id} · v${enableTarget.manifest.version} · ${enableTarget.manifest.author}`}
            footer={
              <>
                <Button variant="ghost" disabled={Boolean(busyId)} onClick={() => setEnableId(null)}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  leadingIcon={<Icon name="power" size={14} />}
                  loading={busyId === enableTarget.pluginId}
                  onClick={() => void confirmEnable()}
                  data-testid="confirm-enable-plugin"
                >
                  启用并授权
                </Button>
              </>
            }
          >
            <div className="enable-dialog">
              <p className="enable-dialog__lead">{enableTarget.manifest.description}</p>
              <Callout tone="info" title="按需授权，随时可改">
                必需权限用于保证插件正常工作；可选权限可以现在取消勾选，或稍后在详情中调整。未获授权的操作会被运行时拒绝并提示 <code className="lab-code-chip">permission_denied</code>。
              </Callout>
              <div className="enable-dialog__perms">
                {enableTarget.manifest.permissions.length === 0 ? (
                  <p className="muted-text">该插件未声明任何权限。</p>
                ) : (
                  enableTarget.manifest.permissions.map((permission) => (
                    <CheckboxRow
                      key={permission.id}
                      checked={permission.required === true || enableDraft.includes(permission.id)}
                      disabled={permission.required === true || Boolean(busyId)}
                      onCheckedChange={(checked) => toggleDraft(setEnableDraft, enableDraft, permission.id, checked)}
                      label={<PermissionLabel permission={permission} />}
                      description={permission.description}
                    />
                  ))
                )}
              </div>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>

      {/* 插件详情与权限配置 */}
      <Dialog
        open={Boolean(detailPlugin)}
        onOpenChange={(open) => {
          if (!open) setDetailId(null);
        }}
      >
        {detailPlugin ? (
          <DialogContent
            size="lg"
            title={detailPlugin.manifest?.name ?? `无效清单 · ${detailPlugin.packageKey}`}
            description={
              detailPlugin.manifest
                ? `${detailPlugin.manifest.id} · v${detailPlugin.manifest.version} · ${detailPlugin.manifest.author}`
                : `plugins/${detailPlugin.packageKey}/plugin.json`
            }
            footer={
              <>
                <Button variant="ghost" onClick={() => setDetailId(null)}>
                  关闭
                </Button>
                {detailPlugin.manifest ? (
                  <Button
                    variant="primary"
                    leadingIcon={<Icon name="save" size={14} />}
                    loading={savingPermissions}
                    disabled={!detailDirty || detailPlugin.status === 'enabling' || detailPlugin.status === 'disabling'}
                    onClick={() => void handleSavePermissions()}
                    data-testid="save-plugin-permissions"
                  >
                    保存权限
                  </Button>
                ) : null}
              </>
            }
          >
            {detailPlugin.manifest ? (
              <div className="plugin-detail">
                {detailPlugin.error ? (
                  <Callout
                    tone={detailPlugin.status === 'incompatible' ? 'warning' : 'danger'}
                    title={detailPlugin.status === 'incompatible' ? '内核版本不兼容' : '插件当前异常'}
                  >
                    {detailPlugin.error}
                  </Callout>
                ) : null}

                <p className="plugin-detail__lead">{detailPlugin.manifest.description}</p>

                <div className="plugin-detail__grid">
                  <div>
                    <span>状态</span>
                    <strong>
                      <Badge tone={STATUS_META[detailPlugin.status].tone} dot>
                        {STATUS_META[detailPlugin.status].label}
                      </Badge>
                    </strong>
                  </div>
                  <div>
                    <span>内核范围</span>
                    <strong className="wb-mono">{detailPlugin.manifest.kernel}</strong>
                  </div>
                  <div>
                    <span>入口文件</span>
                    <strong className="wb-mono">{detailPlugin.manifest.entry}</strong>
                  </div>
                  <div>
                    <span>来源</span>
                    <strong className="wb-mono">bundled · {detailPlugin.packageKey}</strong>
                  </div>
                  <div>
                    <span>安装版本</span>
                    <strong className="wb-mono">{detailPlugin.installedVersion ?? '—'}</strong>
                  </div>
                  <div>
                    <span>最近状态变更</span>
                    <strong>{detailPlugin.updatedAt ? new Date(detailPlugin.updatedAt).toLocaleString('zh-CN', { hour12: false }) : '—'}</strong>
                  </div>
                </div>

                <section className="plugin-detail__section">
                  <SectionHeading
                    title="权限配置"
                    description={
                      detailPlugin.status === 'active'
                        ? '运行中的插件会立即应用新的授权结果。'
                        : '保存后会在下次启用时生效；启用时默认预选已保存的授权。'
                    }
                  />
                  {detailPlugin.manifest.permissions.length === 0 ? (
                    <p className="muted-text">该插件未声明任何权限。</p>
                  ) : (
                    <div className="plugin-detail__perms">
                      {detailPlugin.manifest.permissions.map((permission) => {
                        const checked = permission.required === true || effectiveSavedDraft.includes(permission.id);
                        return (
                          <CheckboxRow
                            key={permission.id}
                            checked={checked}
                            disabled={
                              permission.required === true ||
                              savingPermissions ||
                              detailPlugin.status === 'enabling' ||
                              detailPlugin.status === 'disabling'
                            }
                            onCheckedChange={(next) => toggleDraft(setDetailDraft, detailDraft, permission.id, next)}
                            label={<PermissionLabel permission={permission} />}
                            description={permission.description}
                          />
                        );
                      })}
                    </div>
                  )}
                </section>

                <section className="plugin-detail__section">
                  <SectionHeading title="贡献点" description="清单声明的面板、命令、数据集合与导出" />
                  <div className="plugin-contrib">
                    {(detailPlugin.manifest.contributes.panels ?? []).map((panel) => (
                      <div key={`panel-${panel.id}`} className="plugin-contrib__row">
                        <span className="plugin-contrib__kind">
                          <Icon name={panel.icon ?? 'panel-top'} size={15} />
                        </span>
                        <div>
                          <strong>{panel.title}</strong>
                          <code className="lab-code-chip">panel:{detailPlugin.pluginId}:{panel.id}</code>
                          {panel.description ? <p>{panel.description}</p> : null}
                        </div>
                        <Badge tone="neutral">面板</Badge>
                      </div>
                    ))}
                    {(detailPlugin.manifest.contributes.commands ?? []).map((command) => (
                      <div key={`command-${command.id}`} className="plugin-contrib__row">
                        <span className="plugin-contrib__kind">
                          <Icon name={command.icon ?? 'command'} size={15} />
                        </span>
                        <div>
                          <strong>{command.title}</strong>
                          <code className="lab-code-chip">commands.{command.id}</code>
                          {command.description ? <p>{command.description}</p> : null}
                        </div>
                        <Badge tone="neutral">命令</Badge>
                      </div>
                    ))}
                    {(detailPlugin.manifest.contributes.data ?? []).map((data) => (
                      <div key={`data-${data.collection}`} className="plugin-contrib__row plugin-contrib__row--stacked">
                        <span className="plugin-contrib__kind">
                          <Icon name="database" size={15} />
                        </span>
                        <div>
                          <strong>{data.title}</strong>
                          <code className="lab-code-chip">plugin:{detailPlugin.pluginId} / {data.collection}</code>
                          {data.description ? <p>{data.description}</p> : null}
                          {data.schema ? (
                            <details className="plugin-schema">
                              <summary>查看字段约定</summary>
                              <pre className="json-view">{prettyJson(data.schema)}</pre>
                            </details>
                          ) : null}
                        </div>
                        <Badge tone="accent">数据</Badge>
                      </div>
                    ))}
                    {(detailPlugin.manifest.contributes.exports ?? []).map((entry) => (
                      <div key={`export-${entry.id}`} className="plugin-contrib__row">
                        <span className="plugin-contrib__kind">
                          <Icon name="file-down" size={15} />
                        </span>
                        <div>
                          <strong>{entry.title}</strong>
                          <code className="lab-code-chip">exports.{entry.id} · {entry.format}</code>
                          {entry.description ? <p>{entry.description}</p> : null}
                        </div>
                        <Badge tone="neutral">{entry.format.toUpperCase()}</Badge>
                      </div>
                    ))}
                    {(detailPlugin.manifest.contributes.panels?.length ?? 0) +
                      (detailPlugin.manifest.contributes.commands?.length ?? 0) +
                      (detailPlugin.manifest.contributes.data?.length ?? 0) +
                      (detailPlugin.manifest.contributes.exports?.length ?? 0) ===
                    0 ? (
                      <p className="muted-text">该插件没有声明任何贡献点。</p>
                    ) : null}
                  </div>
                </section>
              </div>
            ) : (
              <Callout tone="danger" title="插件包未通过清单校验">
                {detailPlugin.error ?? '未知校验错误'}
                <div className="plugin-invalid-path wb-mono">plugins/{detailPlugin.packageKey}/plugin.json</div>
              </Callout>
            )}
          </DialogContent>
        ) : null}
      </Dialog>

      {/* 插件脚手架说明 */}
      <Dialog open={scaffoldOpen} onOpenChange={setScaffoldOpen}>
        <DialogContent
          size="md"
          title="创建插件脚手架"
          description="在仓库根目录运行命令，生成一个可直接被插件中心发现的插件包。"
          footer={
            <>
              <Button variant="ghost" onClick={() => setScaffoldOpen(false)}>
                关闭
              </Button>
              <Button
                variant="primary"
                leadingIcon={<Icon name={copied ? 'check' : 'copy'} size={14} />}
                onClick={() => void handleCopyScaffold()}
              >
                {copied ? '已复制' : '复制命令'}
              </Button>
            </>
          }
        >
          <div className="scaffold-dialog">
            <CodeBlock caption="终端 · 仓库根目录" code={SCAFFOLD_COMMAND} />
            <ol className="scaffold-steps">
              <li>
                <span className="scaffold-steps__n wb-mono">01</span>
                <div>
                  <strong>生成插件包</strong>
                  <p>
                    在 <code className="lab-code-chip">apps/desktop/plugins/&lt;slug&gt;/</code> 下生成 <code className="lab-code-chip">plugin.json</code> 与 <code className="lab-code-chip">index.tsx</code>，包含一个面板、一个命令、一个数据集合与导出声明。
                  </p>
                </div>
              </li>
              <li>
                <span className="scaffold-steps__n wb-mono">02</span>
                <div>
                  <strong>使用统一设计系统</strong>
                  <p>
                    只从 <code className="lab-code-chip">@workbench/ui</code> 引入按钮、卡片、表格、弹窗与提示；通过 <code className="lab-code-chip">PluginContext</code> 访问数据、任务、导出与剪贴板。
                  </p>
                </div>
              </li>
              <li>
                <span className="scaffold-steps__n wb-mono">03</span>
                <div>
                  <strong>在插件中心启用并验证</strong>
                  <p>
                    重启或等待热更新后，插件会出现在「插件中心」。启用时确认权限，随后即可从侧栏或命令面板使用。
                  </p>
                </div>
              </li>
            </ol>
            <Callout tone="neutral" title="脚手架会做什么">
              运行 <code className="lab-code-chip">npm run plugin:new -- --help</code> 查看全部选项；已存在的目录不会被覆盖。
            </Callout>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
