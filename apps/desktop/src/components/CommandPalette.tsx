import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import {
  Dialog,
  DialogContent,
  EmptyState,
  Icon,
  Input,
  Kbd,
  toast,
} from '@workbench/ui';
import { describeError, getBackend } from '../lib/bridge';
import { CORE_NAV } from '../core/navigation';
import { pluginRuntime } from '../core/pluginRuntime';
import { readAppearance, resolveTheme, saveSetting, useUiStore } from '../state/uiStore';

type CommandGroup = '页面' | '操作' | '插件命令';

interface PaletteCommand {
  id: string;
  group: CommandGroup;
  title: string;
  subtitle?: string;
  icon: ReactNode;
  keywords: string[];
  run: () => void | Promise<void>;
}

const GROUP_ORDER: CommandGroup[] = ['页面', '操作', '插件命令'];

function scoreCommand(command: PaletteCommand, query: string): number {
  if (!query) return 1;
  const title = command.title.toLowerCase();
  const subtitle = (command.subtitle ?? '').toLowerCase();
  const keywords = command.keywords.join(' ').toLowerCase();
  let score = 0;
  if (title === query) score += 30;
  else if (title.startsWith(query)) score += 18;
  else if (title.includes(query)) score += 11;
  if (subtitle.includes(query)) score += 5;
  if (keywords.includes(query)) score += 8;
  const tokens = query.split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && tokens.every((token) => `${title} ${subtitle} ${keywords}`.includes(token))) {
    score += 6;
  }
  return score;
}

export function CommandPalette() {
  const open = useUiStore((state) => state.paletteOpen);
  const setPaletteOpen = useUiStore((state) => state.setPaletteOpen);
  const setActiveView = useUiStore((state) => state.setActiveView);
  const pluginCommands = useUiStore((state) => state.pluginCommands);
  const plugins = useUiStore((state) => state.plugins);
  const settings = useUiStore((state) => state.settings);
  const sidebarCollapsed = useUiStore((state) => state.sidebarCollapsed);
  const setSidebarCollapsed = useUiStore((state) => state.setSidebarCollapsed);

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const commands = useMemo<PaletteCommand[]>(() => {
    const list: PaletteCommand[] = [];

    for (const item of CORE_NAV) {
      list.push({
        id: `page-${item.view}`,
        group: '页面',
        title: item.title,
        subtitle: item.description,
        icon: <Icon name={item.icon} size={16} />,
        keywords: [...item.keywords, item.shortTitle],
        run: () => setActiveView(item.view),
      });
    }

    const resolved = resolveTheme(readAppearance(settings).theme);
    const nextTheme = resolved === 'dark' ? 'light' : 'dark';
    list.push({
      id: 'action-theme',
      group: '操作',
      title: nextTheme === 'light' ? '切换到浅色外观' : '切换到深色外观',
      subtitle: '立即应用到壳层与所有插件面板',
      icon: <Icon name={nextTheme === 'light' ? 'sun' : 'moon'} size={16} />,
      keywords: ['主题', '外观', 'theme', '浅色', '深色', '暗色'],
      run: async () => {
        const saved = await saveSetting('ui.theme', nextTheme);
        if (saved) {
          toast({ title: `已切换到${nextTheme === 'light' ? '浅色' : '深色'}外观`, tone: 'success' });
        }
      },
    });
    list.push({
      id: 'action-sidebar',
      group: '操作',
      title: sidebarCollapsed ? '展开侧边栏' : '收起侧边栏',
      subtitle: '腾出更多内容空间',
      icon: <Icon name={sidebarCollapsed ? 'panel-left-open' : 'panel-left-close'} size={16} />,
      keywords: ['侧栏', '侧边栏', 'sidebar', '收起', '展开'],
      run: () => setSidebarCollapsed(!sidebarCollapsed),
    });
    list.push({
      id: 'action-clipboard',
      group: '操作',
      title: '捕获剪贴板文本到收件箱',
      subtitle: '读取系统剪贴板并存入本机输入收件箱',
      icon: <Icon name="clipboard" size={16} />,
      keywords: ['剪贴板', 'clipboard', '粘贴', '收件箱', 'input'],
      run: async () => {
        const backend = getBackend();
        const item = await backend.inputCaptureClipboard();
        const items = await backend.inputsList(500, 0);
        useUiStore.getState().setInputCount(items.length);
        setActiveView('inputs');
        toast({ title: '已捕获到输入收件箱', description: item.title, tone: 'success' });
      },
    });
    list.push({
      id: 'action-reload-plugins',
      group: '操作',
      title: '重新加载插件运行时',
      subtitle: '停用后按持久化状态重新装载全部插件',
      icon: <Icon name="refresh" size={16} />,
      keywords: ['插件', '重载', '刷新', 'reload', 'plugin'],
      run: async () => {
        await pluginRuntime.reloadAll();
        toast({
          title: '插件运行时已重新加载',
          description: `当前激活 ${useUiStore.getState().plugins.filter((plugin) => plugin.status === 'active').length} 个插件。`,
          tone: 'success',
        });
      },
    });

    for (const command of pluginCommands) {
      const plugin = plugins.find((entry) => entry.pluginId === command.pluginId);
      list.push({
        id: command.id,
        group: '插件命令',
        title: command.title,
        subtitle: [plugin?.manifest?.name, command.description].filter(Boolean).join(' · '),
        icon: <Icon name={command.icon ?? plugin?.manifest?.icon ?? 'puzzle'} size={16} />,
        keywords: [...command.keywords, command.commandId, plugin?.manifest?.name ?? '', command.pluginId],
        run: () => pluginRuntime.runCommand(command.pluginId, command.commandId),
      });
    }

    return list;
  }, [pluginCommands, plugins, setActiveView, setSidebarCollapsed, settings, sidebarCollapsed]);

  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    const scored = commands
      .map((command, order) => ({ command, order, score: scoreCommand(command, normalized) }))
      .filter((item) => item.score > 0);
    scored.sort((a, b) => {
      if (normalized && b.score !== a.score) return b.score - a.score;
      const groupDiff = GROUP_ORDER.indexOf(a.command.group) - GROUP_ORDER.indexOf(b.command.group);
      return groupDiff !== 0 ? groupDiff : a.order - b.order;
    });
    return scored.map((item) => item.command);
  }, [commands, query]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const item = document.getElementById(`palette-item-${activeIndex}`);
    item?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open, filtered.length]);

  const execute = async (command: PaletteCommand) => {
    setPaletteOpen(false);
    try {
      await command.run();
    } catch (error) {
      toast({ title: '命令执行失败', description: describeError(error), tone: 'danger' });
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (filtered.length > 0) setActiveIndex((index) => (index + 1) % filtered.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (filtered.length > 0) setActiveIndex((index) => (index - 1 + filtered.length) % filtered.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const command = filtered[activeIndex];
      if (command) void execute(command);
    }
  };

  let lastGroup: CommandGroup | null = null;

  return (
    <Dialog open={open} onOpenChange={setPaletteOpen}>
      <DialogContent
        title="命令面板"
        description="搜索页面、壳层操作与已启用插件贡献的命令"
        size="lg"
        hideClose
        className="palette-dialog"
      >
        <div className="palette">
          <div className="palette__search">
            <Input
              ref={inputRef}
              inputSize="md"
              leading={<Icon name="search" size={16} />}
              trailing={query ? <Kbd>Esc</Kbd> : <Kbd>⌘K</Kbd>}
              placeholder="输入页面名称、操作或插件命令…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleKeyDown}
              role="combobox"
              aria-expanded="true"
              aria-controls="palette-list"
              aria-activedescendant={filtered[activeIndex] ? `palette-item-${activeIndex}` : undefined}
              aria-label="搜索命令"
              autoComplete="off"
              spellCheck={false}
              data-testid="palette-input"
            />
          </div>

          <div className="palette__list" id="palette-list" role="listbox" aria-label="命令列表">
            {filtered.length === 0 ? (
              <EmptyState
                compact
                icon={<Icon name="search" size={18} />}
                title="没有找到匹配的命令"
                description={`没有与「${query.trim()}」匹配的页面、操作或插件命令。换个关键词，或先在插件中心启用更多插件。`}
              />
            ) : (
              filtered.map((command, index) => {
                const showGroup = command.group !== lastGroup;
                lastGroup = command.group;
                const active = index === activeIndex;
                return (
                  <div key={command.id}>
                    {showGroup ? (
                      <div className="palette__group-label">
                        <span>{command.group}</span>
                        <span className="palette__group-line" aria-hidden="true" />
                      </div>
                    ) : null}
                    <button
                      type="button"
                      id={`palette-item-${index}`}
                      role="option"
                      aria-selected={active}
                      className={`palette__item${active ? ' is-active' : ''}`}
                      onMouseMove={() => {
                        if (!active) setActiveIndex(index);
                      }}
                      onClick={() => void execute(command)}
                      data-testid={`palette-item-${command.id}`}
                    >
                      <span className="palette__item-icon">{command.icon}</span>
                      <span className="palette__item-text">
                        <span className="palette__item-title">{command.title}</span>
                        {command.subtitle ? <span className="palette__item-subtitle">{command.subtitle}</span> : null}
                      </span>
                      {active ? <span className="palette__item-enter">↵</span> : null}
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div className="palette__footer">
            <span className="palette__hint">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              选择
            </span>
            <span className="palette__hint">
              <Kbd>↵</Kbd>
              执行
            </span>
            <span className="palette__hint">
              <Kbd>Esc</Kbd>
              关闭
            </span>
            <span className="palette__count wb-mono">{filtered.length} 项</span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
