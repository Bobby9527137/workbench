import { useCallback, useEffect, useRef, useState } from 'react';
import type { DragEvent, FormEvent } from 'react';
import type { CaptureInputRequest, InputItem, InputSummary, JsonObject } from '@workbench/sdk';
import { formatSmartCopy } from '@workbench/sdk';
import {
  Badge,
  Button,
  Callout,
  Card,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Icon,
  IconButton,
  Input,
  PageHeader,
  SectionHeading,
  SwitchRow,
  Textarea,
  cx,
  toast,
} from '@workbench/ui';
import { eventBus } from '../core/eventBus';
import { describeError, getBackend } from '../lib/bridge';
import { formatBytes, formatDateTime, makeTitleFromContent, prettyJson, relativeTime } from '../lib/format';
import { saveSetting, useUiStore } from '../state/uiStore';

const READ_LIMIT_BYTES = 512 * 1024;
const TEXT_EXTENSION_RE =
  /\.(txt|md|markdown|csv|tsv|json|jsonl|log|xml|ya?ml|toml|ini|cfg|conf|html?|css|scss|less|js|jsx|ts|tsx|py|rs|go|java|kt|sql|sh|ps1|bat|c|h|cpp|hpp|vue|svelte)$/i;
const TEXT_MIME_RE = /^(text\/|application\/(json|xml|javascript|x-javascript|x-yaml|yaml|toml|x-sh|x-httpd-php|x-python-code|sql))/i;

const SOURCE_LABEL: Record<string, string> = {
  manual: '手动录入',
  clipboard: '剪贴板',
  file: '文件导入',
  plugin: '插件',
};

const KIND_LABEL: Record<string, string> = {
  text: '文本',
  clipboard: '剪贴板',
  file: '文件',
};

const KIND_ICON: Record<string, string> = {
  text: 'file-text',
  clipboard: 'clipboard',
  file: 'file',
};

async function fileToCaptureRequest(file: File): Promise<CaptureInputRequest> {
  const looksText = TEXT_MIME_RE.test(file.type) || TEXT_EXTENSION_RE.test(file.name);
  const metadata: JsonObject = {
    name: file.name,
    size: file.size,
    type: file.type || 'application/octet-stream',
    lastModified: file.lastModified,
  };
  let content = '';
  let mime = file.type || (looksText ? 'text/plain' : 'application/octet-stream');

  if (looksText && file.size > 0) {
    const slice = file.slice(0, READ_LIMIT_BYTES);
    const text = await slice.text();
    if (text.slice(0, 4096).includes('\u0000')) {
      metadata.binary = true;
    } else {
      content = text;
      if (file.size > READ_LIMIT_BYTES) {
        metadata.truncated = true;
        metadata.capturedBytes = text.length;
        metadata.previewLimitBytes = READ_LIMIT_BYTES;
      }
    }
  } else if (file.size === 0) {
    metadata.empty = true;
  } else {
    metadata.binary = true;
  }

  if (!file.type && looksText) mime = 'text/plain';
  return {
    kind: 'file',
    source: 'file',
    title: file.name,
    mime,
    content,
    metadata,
  };
}

export function InputsView() {
  const setInputCount = useUiStore((state) => state.setInputCount);
  const watchEnabled = useUiStore((state) => state.settings['input.clipboardWatch'] === true);
  const backend = getBackend();
  const isDesktop = backend.kind === 'tauri';

  const [items, setItems] = useState<InputSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [detail, setDetail] = useState<InputItem | null>(null);
  const [detailBusy, setDetailBusy] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const list = await backend.inputsList(100, 0);
      setItems(list);
      setInputCount(list.length);
    } catch (error) {
      toast({ title: '读取输入收件箱失败', description: describeError(error), tone: 'danger' });
    } finally {
      setLoading(false);
    }
  }, [backend, setInputCount]);

  useEffect(() => {
    void load();
    const off = eventBus.on('inputs:changed', () => {
      void load();
    });
    return off;
  }, [load]);

  const handleClipboard = async () => {
    setBusy('clipboard');
    try {
      const item = await backend.inputCaptureClipboard();
      await load();
      toast({ title: '已捕获剪贴板文本', description: item.title, tone: 'success' });
    } catch (error) {
      toast({ title: '未能读取剪贴板', description: describeError(error), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!content.trim()) return;
    setBusy('submit');
    try {
      const request: CaptureInputRequest = {
        kind: 'text',
        source: 'manual',
        title: title.trim() || makeTitleFromContent(content, '手动录入'),
        mime: 'text/plain',
        content,
        metadata: { chars: content.length },
      };
      const item = await backend.inputsCapture(request);
      setTitle('');
      setContent('');
      await load();
      toast({ title: '已存入输入收件箱', description: item.title, tone: 'success' });
    } catch (error) {
      toast({ title: '保存输入失败', description: describeError(error), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  };

  const importFiles = async (files: File[]) => {
    if (files.length === 0) return;
    const selected = files.slice(0, 10);
    setBusy('files');
    let imported = 0;
    const errors: string[] = [];
    for (const file of selected) {
      try {
        const request = await fileToCaptureRequest(file);
        await backend.inputsCapture(request);
        imported += 1;
      } catch (error) {
        errors.push(`${file.name}：${describeError(error)}`);
      }
    }
    await load();
    setBusy(null);
    if (imported > 0) {
      toast({
        title: `已导入 ${imported} 个文件`,
        description: files.length > selected.length ? `一次最多处理 10 个文件，其余 ${files.length - selected.length} 个未处理。` : '文件已进入输入收件箱。',
        tone: errors.length > 0 ? 'warning' : 'success',
      });
    }
    if (errors.length > 0) {
      toast({ title: `${errors.length} 个文件未能导入`, description: errors.slice(0, 3).join('；'), tone: 'danger' });
    }
  };

  const handleFileInput = (files: FileList | null) => {
    if (files) void importFiles(Array.from(files));
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!dragActive) setDragActive(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragActive(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length > 0) void importFiles(files);
  };

  const handleWatchChange = async (checked: boolean) => {
    const saved = await saveSetting('input.clipboardWatch', checked);
    if (saved) {
      toast({
        title: checked ? '已开启剪贴板监听' : '已关闭剪贴板监听',
        description: checked ? '从现在起复制的文本会自动进入收件箱；开启前的剪贴板内容不会被回填。' : '后台不会再自动读取剪贴板内容。',
        tone: checked ? 'success' : 'neutral',
      });
    }
  };

  const openDetail = async (summary: InputSummary) => {
    setBusy(`open:${summary.id}`);
    try {
      const full = await backend.inputsGet(summary.id);
      setDetail(full);
    } catch (error) {
      toast({ title: '无法打开输入详情', description: describeError(error), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusy(`delete:${id}`);
    try {
      await backend.inputsDelete(id);
      if (detail?.id === id) setDetail(null);
      await load();
      toast({ title: '输入已删除', tone: 'neutral' });
    } catch (error) {
      toast({ title: '删除失败', description: describeError(error), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  };

  const handleClear = async () => {
    setBusy('clear');
    try {
      const removed = await backend.inputsClear();
      setConfirmClear(false);
      setDetail(null);
      await load();
      toast({ title: '收件箱已清空', description: `已删除 ${removed} 条输入。`, tone: 'neutral' });
    } catch (error) {
      toast({ title: '清空失败', description: describeError(error), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  };

  const handleDetailCopy = async () => {
    if (!detail?.content) return;
    setDetailBusy('copy');
    try {
      await backend.clipboardWriteText(formatSmartCopy(detail.content, 'plain'));
      toast({ title: '已复制规范化文本', description: '换行与行尾空白已统一处理。', tone: 'success' });
    } catch (error) {
      toast({ title: '复制失败', description: describeError(error), tone: 'danger' });
    } finally {
      setDetailBusy(null);
    }
  };

  const handleDetailExport = async () => {
    if (!detail) return;
    setDetailBusy('export');
    try {
      const body = detail.content || '（此文件为二进制或空文件，仅保存了元数据）';
      const markdown = `# ${detail.title}\n\n> 来源：${SOURCE_LABEL[detail.source] ?? detail.source} · 捕获时间：${detail.createdAt}\n\n${body}\n`;
      const file = await backend.exportsSave({
        filename: `input-${detail.id}`,
        format: 'md',
        content: markdown,
      });
      toast({ title: '已导出为 Markdown', description: `${file.filename} · ${formatBytes(file.bytes)}`, tone: 'success' });
    } catch (error) {
      toast({ title: '导出失败', description: describeError(error), tone: 'danger' });
    } finally {
      setDetailBusy(null);
    }
  };

  return (
    <div className="page inputs-page">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="wb-sr-only"
        onChange={(event) => handleFileInput(event.target.files)}
        tabIndex={-1}
        aria-hidden="true"
        data-testid="file-import-input"
      />
      <PageHeader
        eyebrow="INPUT LAYER / INBOX"
        title="输入收件箱"
        meta={
          <Badge tone="neutral" icon={<Icon name="shield-check" size={12} />}>
            仅存本机
          </Badge>
        }
        description="统一承接剪贴板、文件、文本补注与手动录入。这里只负责收件与暂存，不内置任何业务解析。"
        actions={
          <>
            <Button
              variant="secondary"
              leadingIcon={<Icon name="clipboard" size={15} />}
              loading={busy === 'clipboard'}
              onClick={() => void handleClipboard()}
              data-testid="capture-clipboard"
            >
              读取剪贴板
            </Button>
            <Button
              variant="primary"
              leadingIcon={<Icon name="upload" size={15} />}
              loading={busy === 'files'}
              onClick={() => fileInputRef.current?.click()}
            >
              导入文件
            </Button>
          </>
        }
      />

      <div className="inputs-top">
        <Card className="input-composer" padding="none">
          <div className="input-composer__head">
            <div>
              <h2 className="input-composer__title">收集任意输入</h2>
              <p className="input-composer__desc">先收进来，再决定交给哪个插件处理。支持纯文本与文本补注，最多 2 MB。</p>
            </div>
            <Badge tone="neutral" mono>
              TEXT / FILE / CLIPBOARD
            </Badge>
          </div>
          <form className="input-composer__form" onSubmit={(event) => void handleSubmit(event)}>
            <Field label="标题" optional htmlFor="input-title">
              <Input
                id="input-title"
                placeholder="留空时自动取内容首行"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={140}
                data-testid="input-title"
              />
            </Field>
            <Field
              label="内容"
              htmlFor="input-content"
              hint={`${content.length.toLocaleString('zh-CN')} 字符 · 最多 2 MB`}
            >
              <Textarea
                id="input-content"
                rows={6}
                placeholder="粘贴文本、会议记录、表格片段，或写下一段需要暂存的原始内容…"
                value={content}
                onChange={(event) => setContent(event.target.value)}
                data-testid="input-content"
              />
            </Field>
            <div className="input-composer__actions">
              <span className="input-composer__tip">
                <Icon name="info" size={14} />
                内容只写入本机 inbox/ 目录下的 JSON 文件，不会上传到任何服务。
              </span>
              <Button
                type="submit"
                variant="primary"
                leadingIcon={<Icon name="plus" size={15} />}
                loading={busy === 'submit'}
                disabled={!content.trim()}
                data-testid="input-submit"
              >
                存入收件箱
              </Button>
            </div>
          </form>
        </Card>

        <div className="inputs-side">
          <Card
            className={cx('input-dropzone', dragActive && 'is-dragging')}
            padding="none"
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <div className="input-dropzone__inner">
              <span className="input-dropzone__icon">
                <Icon name="upload" size={21} />
              </span>
              <h3>{dragActive ? '松开鼠标以导入文件' : '拖入文件，或点击选择'}</h3>
              <p>
                文本类文件最多读取前 512 KB 作为预览；二进制文件只记录文件名、大小与类型，不执行、不解析。
              </p>
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={<Icon name="folder-open" size={14} />}
                loading={busy === 'files'}
                onClick={() => fileInputRef.current?.click()}
              >
                选择文件
              </Button>
            </div>
          </Card>

          <Card className="input-watch" padding="md">
            <SwitchRow
              checked={watchEnabled}
              onCheckedChange={(checked) => void handleWatchChange(checked)}
              disabled={!isDesktop}
              label={
                <span className="input-watch__label">
                  <Icon name="clipboard" size={15} />
                  自动监听剪贴板
                </span>
              }
              description={
                isDesktop
                  ? '开启后，复制的新文本会自动进入收件箱（60 秒内相同内容去重）；开启前已有的剪贴板内容不会被采集。'
                  : '浏览器预览不会在后台监听剪贴板；请在桌面端使用，或点击「读取剪贴板」手动捕获。'
              }
            />
          </Card>
        </div>
      </div>

      <SectionHeading
        className="inputs-list-heading"
        title="收件箱"
        description={`${items.length} 条输入 · 最新在前`}
        actions={
          <>
            <Button variant="ghost" size="sm" leadingIcon={<Icon name="refresh" size={14} />} onClick={() => void load()}>
              刷新
            </Button>
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={<Icon name="trash-2" size={14} />}
              disabled={items.length === 0}
              onClick={() => setConfirmClear(true)}
            >
              清空
            </Button>
          </>
        }
      />

      {items.length === 0 ? (
        <Card padding="none">
          <EmptyState
            icon={<Icon name="inbox" size={20} />}
            title={loading ? '正在读取收件箱…' : '收件箱还是空的'}
            description="从上方粘贴一段文本、读取系统剪贴板，或把文件拖进来。后续接入的插件可以直接读取这些输入，而不必各自实现采集。"
          />
        </Card>
      ) : (
        <div className="input-list" data-testid="input-list">
          {items.map((item) => {
            const opening = busy === `open:${item.id}`;
            const deleting = busy === `delete:${item.id}`;
            return (
              <article key={item.id} className="input-row" data-testid="input-row">
                <button type="button" className="input-row__main" onClick={() => void openDetail(item)} disabled={opening}>
                  <span className={`input-row__icon input-row__icon--${item.kind}`}>
                    <Icon name={KIND_ICON[item.kind] ?? 'file'} size={17} />
                  </span>
                  <span className="input-row__body">
                    <span className="input-row__title-line">
                      <span className="input-row__title wb-truncate">{item.title}</span>
                      <Badge tone={item.source === 'clipboard' ? 'accent' : 'neutral'}>
                        {SOURCE_LABEL[item.source] ?? item.source}
                      </Badge>
                      {item.metadata.truncated === true ? <Badge tone="warning">已截断预览</Badge> : null}
                      {item.metadata.binary === true ? <Badge tone="neutral">仅元数据</Badge> : null}
                    </span>
                    <span className="input-row__preview wb-truncate">
                      {item.preview || (item.kind === 'file' ? '二进制或空文件 · 仅保存元数据' : '（无预览）')}
                    </span>
                  </span>
                  <span className="input-row__meta">
                    <span className="input-row__size wb-mono">{formatBytes(item.size)}</span>
                    <span className="input-row__time">{relativeTime(item.createdAt)}</span>
                  </span>
                </button>
                <div className="input-row__actions">
                  <IconButton
                    label="查看详情"
                    size="sm"
                    icon={<Icon name={opening ? 'loader-circle' : 'eye'} size={15} className={opening ? 'wb-spin' : undefined} />}
                    disabled={opening}
                    onClick={() => void openDetail(item)}
                  />
                  <IconButton
                    label="删除输入"
                    size="sm"
                    icon={<Icon name={deleting ? 'loader-circle' : 'trash-2'} size={15} className={deleting ? 'wb-spin' : undefined} />}
                    disabled={deleting}
                    onClick={() => void handleDelete(item.id)}
                  />
                </div>
              </article>
            );
          })}
        </div>
      )}

      <Dialog
        open={Boolean(detail)}
        onOpenChange={(open) => {
          if (!open) setDetail(null);
        }}
      >
        {detail ? (
          <DialogContent
            size="lg"
            title={detail.title}
            description={`${SOURCE_LABEL[detail.source] ?? detail.source} · ${formatDateTime(detail.createdAt)} · ${formatBytes(detail.size)}`}
            footer={
              <>
                <Button
                  variant="danger"
                  className="push-left"
                  leadingIcon={<Icon name="trash-2" size={14} />}
                  loading={detailBusy === 'delete'}
                  onClick={() => {
                    setDetailBusy('delete');
                    void handleDelete(detail.id).finally(() => setDetailBusy(null));
                  }}
                >
                  删除
                </Button>
                <Button
                  variant="secondary"
                  leadingIcon={<Icon name="file-down" size={14} />}
                  loading={detailBusy === 'export'}
                  onClick={() => void handleDetailExport()}
                >
                  导出 Markdown
                </Button>
                <Button
                  variant="primary"
                  leadingIcon={<Icon name="copy" size={14} />}
                  loading={detailBusy === 'copy'}
                  disabled={!detail.content}
                  onClick={() => void handleDetailCopy()}
                >
                  复制全文
                </Button>
              </>
            }
          >
            <div className="input-detail">
              <div className="input-detail__chips">
                <Badge tone="neutral" mono>
                  {detail.id}
                </Badge>
                <Badge tone="neutral">{KIND_LABEL[detail.kind] ?? detail.kind}</Badge>
                <Badge tone="neutral" mono>
                  {detail.mime}
                </Badge>
              </div>
              {detail.content ? (
                <pre className="input-detail__content wb-selectable" data-testid="input-detail-content">
                  {detail.content}
                </pre>
              ) : (
                <Callout tone="info" title="未读取正文">
                  此文件为空或不是受支持的文本类型，收件箱只保存了元数据，不会执行或解析其内容。
                </Callout>
              )}
              {detail.metadata && Object.keys(detail.metadata).length > 0 ? (
                <div className="input-detail__meta">
                  <div className="input-detail__meta-label">元数据</div>
                  <pre className="json-view wb-selectable">{prettyJson(detail.metadata)}</pre>
                </div>
              ) : null}
            </div>
          </DialogContent>
        ) : null}
      </Dialog>

      <Dialog open={confirmClear} onOpenChange={setConfirmClear}>
        <DialogContent
          title="清空输入收件箱？"
          description="将删除收件箱中的全部输入项；此操作不可撤销，已导出的文件不受影响。"
          size="sm"
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmClear(false)}>
                取消
              </Button>
              <Button variant="danger" loading={busy === 'clear'} onClick={() => void handleClear()}>
                确认清空 {items.length} 条
              </Button>
            </>
          }
        >
          <Callout tone="warning" title="本地数据删除提示">
            输入项以独立 JSON 文件保存在本机 inbox/ 目录。清空后无法从工作台恢复。
          </Callout>
        </DialogContent>
      </Dialog>
    </div>
  );
}
