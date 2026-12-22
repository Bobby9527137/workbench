import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildMarkdownDocument,
  definePlugin,
  formatBytes,
  type DataRecord,
  type ExportResult,
  type ExportTable,
  type JsonValue,
  type PanelProps,
  type PluginContext,
  type PluginTaskHelpers,
  type Task,
} from '@workbench/sdk';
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
  PageHeader,
  Progress,
  SectionHeading,
  type DataTableColumn,
} from '@workbench/ui';

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('任务已取消', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('任务已取消', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** 模拟任务：首次尝试在第二步故意失败，用来验证内核的 retry_wait → 自动重试 → 完成链路。 */
async function simulatedTask({ attempt, signal, report }: PluginTaskHelpers) {
  const steps = 4;
  for (let step = 1; step <= steps; step += 1) {
    await wait(420, signal);
    await report(step / steps, `第 ${attempt} 次尝试 · 步骤 ${step}/${steps}`);
    if (attempt === 1 && step === 2) {
      throw new Error('模拟首次尝试失败，用于验证自动重试');
    }
  }
  return {
    attempts: attempt,
    note: '第二次尝试完成全部步骤',
    finishedAt: new Date().toISOString(),
  };
}

function dataFields(record: DataRecord): Record<string, JsonValue> {
  return record.data && typeof record.data === 'object' && !Array.isArray(record.data)
    ? (record.data as Record<string, JsonValue>)
    : {};
}

async function performSelfCheck(ctx: PluginContext, origin: 'panel' | 'palette-command') {
  const probe = await ctx.storage.put('probes', null, {
    note: origin === 'panel' ? '从实验室面板发起链路自检' : '从命令面板发起链路自检',
    createdBy: origin,
    sequence: Date.now(),
  });
  if (ctx.hasPermission('events')) {
    ctx.events.emit('self-check', {
      probeId: probe.id,
      origin,
      at: new Date().toISOString(),
    });
  }
  await ctx.tasks.run({
    title: '底座自检模拟任务',
    maxAttempts: 3,
    payload: { source: 'workbench.lab', origin, probeId: probe.id },
    handler: simulatedTask,
  });
  ctx.logger.info('lab.self-check', '底座自检已启动：探针已写入，事件已广播，模拟任务已入队', {
    probeId: probe.id,
    origin,
    events: ctx.hasPermission('events'),
  });
  return probe;
}

const taskStatusMeta: Record<Task['status'], { label: string; tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' }> = {
  queued: { label: '排队中', tone: 'neutral' },
  running: { label: '执行中', tone: 'accent' },
  retry_wait: { label: '等待重试', tone: 'warning' },
  completed: { label: '已完成', tone: 'success' },
  failed: { label: '失败', tone: 'danger' },
  cancelled: { label: '已取消', tone: 'neutral' },
};

function clock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString('zh-CN', { hour12: false });
}

function LabPanel({ ctx }: PanelProps) {
  const [probes, setProbes] = useState<DataRecord[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [dataError, setDataError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pingCount, setPingCount] = useState(0);
  const [lastPing, setLastPing] = useState('尚未收到事件');
  const [lastExport, setLastExport] = useState<ExportResult | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const list = await ctx.storage.list('probes', { limit: 8 });
      setProbes(list);
      setDataError(null);
    } catch (error) {
      setDataError(errorMessage(error));
    }
    try {
      const ownTasks = await ctx.tasks.list();
      setTasks(ownTasks.slice(0, 6));
    } catch {
      // 任务权限被撤销时保留上一次列表；写操作会给出明确错误。
    }
  }, [ctx]);

  useEffect(() => {
    void loadData();
    const timer = window.setInterval(() => {
      void ctx.tasks
        .list()
        .then((ownTasks) => setTasks(ownTasks.slice(0, 6)))
        .catch(() => undefined);
    }, 900);
    return () => window.clearInterval(timer);
  }, [ctx, loadData]);

  useEffect(() => {
    if (!ctx.hasPermission('events')) return undefined;
    try {
      return ctx.events.on('ping', (payload) => {
        setPingCount((count) => count + 1);
        setLastPing(payload === undefined ? '（无负载）' : JSON.stringify(payload));
      });
    } catch {
      return undefined;
    }
  }, [ctx]);

  const optionalMissing = useMemo(
    () => ctx.manifest.permissions.filter((permission) => !permission.required && !ctx.hasPermission(permission.id)),
    [ctx],
  );

  const runAction = async (key: string, action: () => Promise<void>, errorTitle: string) => {
    setBusy(key);
    try {
      await action();
    } catch (error) {
      ctx.notifications.toast({ title: errorTitle, description: errorMessage(error), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  };

  const handleSelfCheck = () =>
    runAction(
      'self-check',
      async () => {
        await performSelfCheck(ctx, 'panel');
        await loadData();
        ctx.notifications.toast({
          title: '自检已启动',
          description: '探针已写入，模拟任务已入队；首次尝试会失败一次并自动重试，可在「任务」页观察全过程。',
          tone: 'success',
        });
      },
      '链路自检未能启动',
    );

  useEffect(() => {
    return ctx.examples.register('console', [
      {
        id: 'lab-self-check',
        title: '运行一次底座自检链路',
        hint: '写入只读探针、广播事件并提交可重试任务；这是该面板最小可运行的完整示例。',
        apply: async () => {
          setBusy('self-check');
          try {
            await performSelfCheck(ctx, 'panel');
            await loadData();
          } finally {
            setBusy(null);
          }
        },
      },
      {
        id: 'lab-probe',
        title: '手动写入一条自检探针',
        hint: '展示插件专属 JSON 数据集合如何新增一条可读记录。',
        apply: async () => {
          await ctx.storage.put('probes', null, {
            note: `随机实例探针 · ${clock(new Date().toISOString())}`,
            createdBy: 'panel',
            sequence: Date.now(),
          });
          await loadData();
        },
      },
    ]);
  }, [ctx, loadData]);

  const handleWriteProbe = () =>
    runAction(
      'probe',
      async () => {
        await ctx.storage.put('probes', null, {
          note: `手动写入探针 · ${clock(new Date().toISOString())}`,
          createdBy: 'panel',
          sequence: Date.now(),
        });
        await loadData();
      },
      '写入探针失败',
    );

  const handleClearProbes = () =>
    runAction(
      'clear',
      async () => {
        const removed = await ctx.storage.clear('probes');
        setConfirmClear(false);
        await loadData();
        ctx.notifications.toast({ title: '探针集合已清空', description: `共移除 ${removed} 条记录。`, tone: 'neutral' });
      },
      '清空探针失败',
    );

  const handlePing = () =>
    runAction(
      'ping',
      async () => {
        ctx.events.emit('ping', {
          from: 'lab-panel',
          at: new Date().toISOString(),
          nonce: Math.floor(Math.random() * 9000) + 1000,
        });
      },
      '事件发送失败',
    );

  const handleTask = () =>
    runAction(
      'task',
      async () => {
        await ctx.tasks.run({
          title: '底座实验室 · 可重试任务',
          maxAttempts: 3,
          payload: { source: 'panel-button' },
          handler: simulatedTask,
        });
        await loadData();
        ctx.notifications.toast({
          title: '模拟任务已提交',
          description: '可在「任务」页或下方列表观察重试与完成状态。',
          tone: 'success',
        });
      },
      '任务提交失败',
    );

  const reportTable = useMemo<ExportTable>(
    () => ({
      columns: [
        { key: 'id', label: '记录 ID' },
        { key: 'note', label: '说明' },
        { key: 'createdBy', label: '来源' },
        { key: 'createdAt', label: '写入时间' },
      ],
      rows: probes.map((probe) => {
        const fields = dataFields(probe);
        return {
          id: probe.id,
          note: typeof fields.note === 'string' ? fields.note : '',
          createdBy: typeof fields.createdBy === 'string' ? fields.createdBy : '',
          createdAt: probe.createdAt,
        };
      }),
    }),
    [probes],
  );

  const handleExport = () =>
    runAction(
      'export',
      async () => {
        const generatedAt = new Date().toISOString();
        const content = buildMarkdownDocument({
          title: 'Workbench 底座自检报告',
          summary: [
            `- 生成时间：${generatedAt}`,
            `- 插件：${ctx.manifest.name}（${ctx.pluginId}）v${ctx.manifest.version}`,
            `- 内核契约：${ctx.kernelVersion}`,
            `- 自检探针：${probes.length} 条（展示最近 ${probes.length} 条）`,
            `- 任务记录：${tasks.length} 条（展示最近 ${tasks.length} 条）`,
          ].join('\n'),
          table: reportTable,
          footer: '由 workbench.lab 示例插件通过统一导出层生成，仅保存于本机导出目录。',
        });
        const stamp = generatedAt.replace(/[:T]/g, '-').slice(0, 19);
        const file = await ctx.export.save({
          filename: `workbench-lab-report-${stamp}`,
          format: 'md',
          content,
        });
        setLastExport(file);
        ctx.notifications.toast({
          title: '自检报告已导出',
          description: `${file.filename} · ${formatBytes(file.bytes)}`,
          tone: 'success',
        });
      },
      '导出自检报告失败',
    );

  const handleCopy = () =>
    runAction(
      'copy',
      async () => {
        const summary = [
          '# Workbench 底座自检摘要',
          '',
          `- 生成时间：${new Date().toISOString()}`,
          `- 插件：${ctx.pluginId} v${ctx.manifest.version}`,
          `- 数据探针：${probes.length} 条`,
          `- 事件 ping：${pingCount} 次`,
          `- 最近任务：${tasks[0] ? `${tasks[0].title}（${taskStatusMeta[tasks[0].status].label}）` : '暂无'}`,
        ].join('\n');
        await ctx.export.copy(summary, { mode: 'markdown' });
        ctx.notifications.toast({ title: '已智能复制为 Markdown', description: '规范化换行与空行后写入系统剪贴板。', tone: 'success' });
      },
      '复制自检摘要失败',
    );

  const probeColumns: Array<DataTableColumn<DataRecord>> = [
    {
      key: 'note',
      header: '说明',
      render: (record) => {
        const fields = dataFields(record);
        return <span className="lab-probe-note">{typeof fields.note === 'string' ? fields.note : '—'}</span>;
      },
    },
    {
      key: 'origin',
      header: '来源',
      width: '132px',
      render: (record) => (
        <Badge mono>{typeof dataFields(record).createdBy === 'string' ? String(dataFields(record).createdBy) : 'unknown'}</Badge>
      ),
    },
    {
      key: 'createdAt',
      header: '写入时间',
      width: '108px',
      align: 'right',
      render: (record) => <span className="lab-time wb-mono">{clock(record.createdAt)}</span>,
    },
  ];

  return (
    <div className="page lab-panel">
      <PageHeader
        title="底座实验室"
        meta={<Badge tone="success" dot>运行中</Badge>}
        help={
          <>
            <strong>示例插件，不是业务工具</strong>
            用同一套契约演示权限检查、专属数据集合、事件、任务重试、导出与智能复制如何协同。数据记录写入 <code>records/plugin/workbench.lab/probes/*.json</code>，不进入 SQLite。
          </>
        }
        helpLabel="关于底座实验室"
        actions={
          <Button variant="primary" loading={busy === 'self-check'} leadingIcon={<Icon name="sparkles" size={15} />} onClick={handleSelfCheck}>
            运行链路自检
          </Button>
        }
      />

      {optionalMissing.length > 0 ? (
        <Callout tone="warning" title="部分可选权限未授予" className="lab-callout">
          未授予：{optionalMissing.map((permission) => permission.title).join('、')}。对应操作会返回 <code>permission_denied</code>。
        </Callout>
      ) : null}

      <div className="lab-grid">
        <Card className="lab-span-5 lab-card" padding="none">
          <div className="lab-card__head">
            <div>
              <div className="lab-step">链路 01</div>
              <h2 className="lab-card__title">权限与上下文</h2>
            </div>
            <Badge tone="accent">{ctx.manifest.permissions.length} 项声明</Badge>
          </div>
          <div className="lab-card__body lab-permissions">
            {ctx.manifest.permissions.map((permission) => {
              const granted = ctx.hasPermission(permission.id);
              return (
                <div key={permission.id} className="lab-permission">
                  <span className={`lab-permission__icon ${granted ? 'is-granted' : 'is-denied'}`}>
                    <Icon name={granted ? 'check' : 'lock-keyhole'} size={13} />
                  </span>
                  <div className="lab-permission__text">
                    <div className="lab-permission__title">
                      <span>{permission.title}</span>
                      <code className="lab-code-chip">{permission.id}</code>
                      <Badge tone={permission.required ? 'neutral' : 'accent'}>{permission.required ? '必需' : '可选'}</Badge>
                    </div>
                    <p>{permission.description}</p>
                  </div>
                  <Badge tone={granted ? 'success' : 'warning'}>{granted ? '已授权' : '未授权'}</Badge>
                </div>
              );
            })}
          </div>
          <div className="lab-card__foot">
            <Icon name="database" size={14} />
            <span>
              专属命名空间 <code className="lab-code-chip">plugin:{ctx.pluginId}</code> · 只能访问清单声明的 <code className="lab-code-chip">probes</code>
            </span>
          </div>
        </Card>

        <Card className="lab-span-7 lab-card" padding="none">
          <div className="lab-card__head">
            <div>
              <div className="lab-step">链路 02</div>
              <h2 className="lab-card__title">事件总线</h2>
            </div>
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={<Icon name="zap" size={14} />}
              disabled={!ctx.hasPermission('events')}
              loading={busy === 'ping'}
              onClick={handlePing}
            >
              发送 ping
            </Button>
          </div>
          <div className="lab-card__body lab-events">
            <div className="lab-event-counter">
              <div className="lab-event-counter__value">{pingCount}</div>
              <div className="lab-event-counter__label">当前面板已收到的 <code>plugin:workbench.lab:ping</code> 事件</div>
            </div>
            <div className="lab-event-log">
              <div className="lab-event-log__label">最近一次负载</div>
              <pre>{lastPing}</pre>
            </div>
          </div>
          <div className="lab-card__foot">
            <Icon name="shield-check" size={14} />
            <span>事件名自动加上插件前缀，避免不同插件之间互相串扰；面板关闭时监听器会被统一清理。</span>
          </div>
        </Card>

        <Card className="lab-span-7 lab-card" padding="none">
          <div className="lab-card__head">
            <div>
              <div className="lab-step">链路 03</div>
              <h2 className="lab-card__title">本地数据探针</h2>
            </div>
            <div className="lab-card__actions">
              <Button variant="secondary" size="sm" leadingIcon={<Icon name="plus" size={14} />} loading={busy === 'probe'} onClick={handleWriteProbe}>
                写入探针
              </Button>
              <Button
                variant="ghost"
                size="sm"
                leadingIcon={<Icon name="trash-2" size={14} />}
                disabled={probes.length === 0}
                onClick={() => setConfirmClear(true)}
              >
                清空
              </Button>
            </div>
          </div>
          <div className="lab-card__body lab-card__body--flush">
            {dataError ? (
              <div className="lab-inline-error">
                <Icon name="circle-x" size={15} /> {dataError}
              </div>
            ) : (
              <DataTable
                ariaLabel="自检探针"
                columns={probeColumns}
                rows={probes}
                getRowKey={(record) => record.id}
                empty={
                  <EmptyState
                    compact
                    icon={<Icon name="database" size={18} />}
                    title="还没有探针记录"
                    description="点击「写入探针」后，记录会写入 records/ 下的 plugin:workbench.lab/probes JSON 文件。"
                  />
                }
              />
            )}
          </div>
          <div className="lab-card__foot">
            <Icon name="hard-drive" size={14} />
            <span>通过统一数据总线读写本地 JSON 文件；已加载最近 {probes.length} 条。</span>
          </div>
        </Card>

        <Card className="lab-span-5 lab-card" padding="none">
          <div className="lab-card__head">
            <div>
              <div className="lab-step">链路 04</div>
              <h2 className="lab-card__title">任务与重试</h2>
            </div>
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={<Icon name="play" size={13} />}
              loading={busy === 'task'}
              onClick={handleTask}
            >
              提交模拟任务
            </Button>
          </div>
          <div className="lab-card__body lab-tasks">
            {tasks.length === 0 ? (
              <EmptyState
                compact
                icon={<Icon name="list-checks" size={18} />}
                title="暂无任务"
              />
            ) : (
              tasks.map((task) => {
                const meta = taskStatusMeta[task.status];
                return (
                  <div key={task.id} className="lab-task">
                    <div className="lab-task__top">
                      <span className="lab-task__title">{task.title}</span>
                      <Badge tone={meta.tone} dot={task.status === 'running' || task.status === 'retry_wait'}>
                        {meta.label}
                      </Badge>
                    </div>
                    <Progress
                      value={task.progress}
                      tone={task.status === 'failed' ? 'danger' : task.status === 'retry_wait' ? 'warning' : task.status === 'completed' ? 'success' : 'accent'}
                    />
                    <div className="lab-task__meta">
                      <span>{task.message}</span>
                      <span className="wb-mono">
                        {task.attempts}/{task.maxAttempts} 次
                      </span>
                    </div>
                    {task.error ? (
                      <div className="lab-task__error">
                        <Icon name="triangle-alert" size={13} /> {task.error}
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
          <div className="lab-card__foot">
            <Icon name="rotate-ccw" size={14} />
            <span>状态机由内核账本持久化；在「任务」页可以取消与手动重试。</span>
          </div>
        </Card>

        <Card className="lab-span-12 lab-card lab-export" padding="none">
          <div className="lab-card__head">
            <div>
              <div className="lab-step">链路 05</div>
              <h2 className="lab-card__title">模板、导出与智能复制</h2>
            </div>
            <Badge tone="neutral">Markdown</Badge>
          </div>
          <div className="lab-card__body lab-export__body">
            <div className="lab-export__copy">
              <p>
                <strong>导出报告</strong> 会把当前探针列表渲染成统一的 Markdown 表格，并写入本机导出目录；文件名冲突时由内核自动去重。
              </p>
              <p>
                <strong>智能复制</strong> 会先统一换行、去掉行尾空白与多余空行，再通过系统剪贴板写入，不依赖浏览器页面焦点。
              </p>
              {lastExport ? (
                <div className="lab-export__result">
                  <Icon name="check-circle" size={15} />
                  <div>
                    <div className="lab-export__filename">
                      {lastExport.filename} <span>· {formatBytes(lastExport.bytes)}</span>
                    </div>
                    <code>{lastExport.path}</code>
                  </div>
                </div>
              ) : null}
            </div>
            <div className="lab-export__actions">
              <Button
                variant="primary"
                leadingIcon={<Icon name="file-down" size={15} />}
                loading={busy === 'export'}
                onClick={handleExport}
              >
                导出自检报告
              </Button>
              <Button
                variant="secondary"
                leadingIcon={<Icon name="clipboard" size={15} />}
                loading={busy === 'copy'}
                disabled={!ctx.hasPermission('clipboard')}
                onClick={handleCopy}
              >
                智能复制摘要
              </Button>
            </div>
          </div>
          <div className="lab-card__foot">
            <Icon name="workflow" size={14} />
            <span>清单声明了 1 个面板、1 个命令、1 个数据集合与 1 种导出；所有贡献都经由同一套插件运行时注册。</span>
          </div>
        </Card>
      </div>

      <Dialog open={confirmClear} onOpenChange={setConfirmClear}>
        <DialogContent
          title="清空探针集合？"
          description="只会删除 plugin:workbench.lab 命名空间下 probes 集合中的记录，不影响其他插件或核心设置。"
          size="sm"
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmClear(false)}>
                取消
              </Button>
              <Button variant="danger" loading={busy === 'clear'} onClick={handleClearProbes}>
                确认清空
              </Button>
            </>
          }
        >
          <div className="lab-confirm-summary">
            <SectionHeading title="即将删除" description={`${probes.length} 条探针记录`} />
            <p>此操作不可撤销；如需保留，请先导出报告。</p>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default definePlugin({
  panels: {
    console: LabPanel,
  },
  commands: {
    'self-check': async (ctx) => {
      try {
        await performSelfCheck(ctx, 'palette-command');
        ctx.navigation.openPanel('console');
        ctx.notifications.toast({
          title: '底座自检已启动',
          description: '探针已写入，模拟任务已入队；首次尝试失败后会自动重试。',
          tone: 'success',
        });
      } catch (error) {
        ctx.notifications.toast({
          title: '底座自检未能启动',
          description: errorMessage(error),
          tone: 'danger',
        });
      }
    },
  },
});
