# 设计系统

`@workbench/ui` 是 Workbench 的唯一视觉与交互基础。壳层页面、核心视图与所有插件面板共享同一套 token、组件与反馈模式；插件不得绕开设计系统自造基础组件。

默认外观是**浅色冷灰**：页面底色 `#eceef1`、抬升底色 `#f4f5f7`、表面 `#ffffff`、主文字 `#1e2329`、次文字 `#56606c`，不使用暖米色；默认主题固定为 `light`，用户仍可在设置中切换“跟随系统 / 浅色 / 深色”。应用图标也为浅灰底圆角方块 + 炭黑/石墨色 W + 余烬橙色点，不再使用深色底。

![底座实验室](screenshots/lab.png)

## 1. 设计语言

- **气质**：冷静、精确、像一张做工考究的浅灰工作台。冷中性浅灰层级 + 单一强调色 + 高可读性的中英混排；深色主题作为可选外观保留。
- **字体**：`Inter Variable`（拉丁与数字）+ 系统中文优先（macOS `PingFang SC`、Windows `Microsoft YaHei UI`）+ `Noto Sans SC Variable` 跨平台回退 + `JetBrains Mono Variable`（代码、ID、时间与数据）。中文正文优先使用系统原生字体以获得更清晰的小字号渲染；Noto Sans SC 随应用打包用于缺少系统中文字体的环境，离线可用。
- **层级**：页面标题 28px / 600 / 轻字距；卡片标题 17px；正文 14–15px；辅助文字 12–13px；最小字号 11px。**侧栏分类标题与导航项同为 14px**（分类 600 字重、次级文字色；导航项 400–500 字重），不再使用 10px 等宽大写分类标签。
- **形状**：8–13px 圆角为主，弹窗 18px，徽标使用全圆角；边框为低对比度半透明灰，强调色只用于主动作、选中态与关键数字。
- **背景**：主内容区有极淡的 44px 工程网格；Hero 风格的大面积营销文案已移除，页面只呈现关键指标、动作与结构性信息。

## 2. Token 体系

定义位置：`packages/ui/src/styles/tokens.css`。主题、强调色、密度通过 `<html>` 上的 `data-wb-theme`、`data-wb-accent`、`data-wb-density` 切换；Portal 内容（Dialog / Toast / Tooltip）天然继承。

### 2.1 颜色

| 类别 | 变量示例 | 说明 |
| --- | --- | --- |
| 背景与表面 | `--wb-bg`、`--wb-bg-elevated`、`--wb-surface`、`--wb-surface-raised`、`--wb-surface-inset`、`--wb-surface-hover`、`--wb-surface-active` | 深浅主题各自定义 |
| 边框 | `--wb-border`、`--wb-border-strong`、`--wb-border-faint` | 分隔与描边 |
| 文字 | `--wb-text`、`--wb-text-secondary`、`--wb-text-muted`、`--wb-text-faint`、`--wb-text-inverse` | 四级文字层次 |
| 语义色 | `--wb-success`、`--wb-warning`、`--wb-danger`、`--wb-info` 及 `*-soft`、`*-border` | 状态徽标、Callout、进度条 |
| 强调色 | `--wb-accent`、`--wb-accent-hover`、`--wb-accent-pressed`、`--wb-accent-ink`、`--wb-accent-soft`、`--wb-accent-border`、`--wb-accent-glow` | 由强调色方案覆盖基础变量，再由 `color-mix` 派生 |
| 遮罩与阴影 | `--wb-overlay`、`--wb-shadow-xs/sm/md/lg` | 弹窗与浮层 |

四套强调色：

| 名称 | `data-wb-accent` | 深色主色 | 浅色主色 |
| --- | --- | --- | --- |
| 余烬（默认） | `ember` | `#ff6b3d` | `#e5532a` |
| 钴蓝 | `cobalt` | `#7aa2ff` | `#3566d6` |
| 苔绿 | `moss` | `#9ccb70` | `#3d874c` |
| 鸢尾 | `iris` | `#b49bff` | `#6f52d9` |

### 2.2 字体与字号

| Token | 值 |
| --- | --- |
| `--wb-font-sans` | `Inter Variable`, `PingFang SC`, `Microsoft YaHei UI`, `Microsoft YaHei`, `Noto Sans SC Variable`, system-ui |
| `--wb-font-mono` | `JetBrains Mono Variable`, `Cascadia Code`, `SFMono-Regular`, Consolas, `Microsoft YaHei UI` |
| `--wb-text-2xs` … `--wb-text-4xl` | 11 / 12 / 13 / 14 / 15 / 17 / 21 / 28 / 34 / 44 px |
| `--wb-leading-tight/snug/normal/relaxed` | 1.22 / 1.42 / 1.62 / 1.75 |
| `--wb-weight-regular/medium/semibold/bold` | 400 / 500 / 600 / 700 |

### 2.3 间距、圆角、控件与动效

- 间距：`--wb-space-0-5` = 2px、`1` = 4px、`2` = 8px、`3` = 12px、`4` = 16px、`5` = 20px、`6` = 24px、`8` = 32px、`10` = 40px、`12` = 48px、`16` = 64px 等。
- 圆角：`--wb-radius-xs/sm/md/lg/xl/2xl/full` = 4 / 6 / 9 / 13 / 18 / 24 / 999px。
- 控件高度：`--wb-control-h-sm/md/lg`；表格行高 `--wb-row-h`；页面留白 `--wb-page-pad-x/y`、`--wb-card-pad`。
- 密度：`data-wb-density="compact"` 缩小控件高度、表格行高与页面 / 卡片留白，不改变字体层级。
- 动效：`--wb-ease`、`--wb-ease-out`、`--wb-duration-fast/base/slow`；系统开启“减少动态效果”时全局降级为 0.01ms。

## 3. 组件清单

| 组件 | 导出 | 要点 |
| --- | --- | --- |
| Button | `Button`（primary / secondary / ghost / outline / danger；sm / md / lg） | 支持 leadingIcon、trailingIcon、loading、block |
| IconButton | `IconButton` | 必须提供 `label` 作为无障碍名称与原生 tooltip |
| 表单 | `Field`、`Input`、`Textarea`、`Select`、`Switch`、`SwitchRow`、`CheckboxRow` | 统一 label / hint / error；Switch 基于 Radix |
| 徽标与卡片 | `Badge`、`Card`（default / flat / outlined / accent） | 语义 tone：neutral / accent / success / warning / danger / info |
| 页面结构 | `PageHeader`、`SectionHeading`、`Eyebrow` | 标题、动作区与 `help` 小问号；次要说明不常驻页面 |
| 说明 | `HelpTip` | 字段 / 标题旁的小问号（14px 图标，20px 点击热区）；悬浮显示，点击固定，再点或点外部关闭；触屏点击切换，键盘 Tab 聚焦打开、Esc / 失焦关闭 |
| 状态 | `EmptyState`、`Callout`、`Progress`、`Spinner` | 空状态、提示与进度 |
| 数据展示 | `DataTable`、`Kbd`、`CodeBlock` | 泛型列定义、固定表头、空状态、行点击 / 键盘选择 |
| 导航 | `Tabs`、`TabsList`、`TabsTrigger`、`TabsContent`、`SegmentedControl` | Radix Tabs + 分段单选 |
| 浮层 | `Dialog`、`DialogContent`、`Tooltip`、`TooltipProvider` | Radix Dialog / Tooltip；统一标题、描述、页脚 |
| 通知 | `Toaster`、`toast()`、`dismissToast()`、`clearToasts()` | 全局队列、语义图标与 tone、自动消失 |
| 图标 | `Icon`、`iconRegistry` | 受限名称注册表，未知名称回退 `Puzzle` |

### 布局原语（`layout.css`）

供插件面板使用，避免自行发明间距：

- `.wb-page`：页面最大宽度与留白；
- `.wb-stack` / `.wb-stack--tight`：纵向弹性间距；
- `.wb-row` / `.wb-row--between` / `.wb-row--end`：横向排列；
- `.wb-grid-2`：响应式两列网格（最小 280px 自动换列）；
- `.wb-list` / `.wb-list-item` / `__main` / `__title` / `__meta`：简单条目列表；
- `.wb-muted` / `.wb-text`：辅助与正文文字。

核心页面还需要壳层专用布局类（如 `.overview-*`、`.data-*`、`.plugin-*`）；这些类位于 `apps/desktop/src/styles/`，同样只消费 token。插件不应依赖这些应用私有类。

## 4. 使用约定

1. **先找组件，再写样式**：能用 Button / Card / DataTable / Callout 表达的内容，不手写基础控件。
2. **页面只留关键信息，解释进小问号**：页面顶部不放长说明段落和装饰性英文 eyebrow；标题、关键数字、身份信息与主操作直接可见，用法、存储位置、限制与背景解释收进 `HelpTip`（`PageHeader help`、`SectionHeading help`、`Field help`、`SwitchRow help`，或独立 `<HelpTip content="…" />`）。空状态只保留一句短引导，破坏性确认保留必要后果说明。
3. **字号层级**：侧栏分类标题与导航项同为 14px，通过字重与颜色区分；不要在页面中新增 9–10px 的常驻标签，最小字号为 11px（`--wb-text-2xs`）。
4. **颜色只来自 token**：业务代码与插件禁止写死颜色；需要强调时使用 `Badge tone`、`Callout tone`、`var(--wb-accent-*)` 或 `color-mix` 派生。
5. **不写内联样式对象**：布局用组件属性或 `wb-*` 布局类。边界检查会拒绝插件中的 `style={{ ... }}` 与裸颜色。
6. **可访问性**：图标按钮必须有 `label`；Dialog 统一携带标题与描述（无可见描述时提供 screen-reader 文本）；表格用 `aria-label`；焦点环使用 `--wb-accent`。
7. **破坏性操作二次确认**：清空输入、清空集合、清空任务记录、清空日志均使用统一 Dialog + danger Button；单条删除直接执行并给出 Toast。
8. **反馈一致**：成功、信息、警告、失败分别使用 success / info / warning / danger tone；失败 Toast 包含可读错误（`describeError`）。

## 5. 自动化约束

`npm run check:boundaries`（`scripts/check-boundaries.mjs`）检查：

- 插件只能导入 `react`、`react-dom`、`@workbench/ui`、`@workbench/sdk` 或包内相对路径；
- 插件目录内不得出现 `.css` / `.scss` / `.less` 文件；
- 插件源码中不得出现裸 hex / rgb / hsl 颜色与内联样式对象；
- 非 `tokens.css` 的设计系统样式不得写死颜色；
- `@workbench/ui` 不得依赖 `@workbench/sdk` 或应用壳层。

## 6. 扩展设计系统

新增基础组件时：

1. 只使用 `tokens.css` 已有变量；若确需新 token，先在 `tokens.css` 定义深/浅主题取值并补充本文件；
2. 放在 `packages/ui/src/` 并在 `index.ts` 导出；
3. 为交互状态（hover / active / focus-visible / disabled / loading）补齐样式；
4. 在 `components.css` 或新样式文件中只引用 token，并运行 `npm run check:boundaries`、`npm run typecheck`、`npm run test:e2e`。
