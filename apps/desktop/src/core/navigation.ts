export interface CoreNavItem {
  view: 'overview' | 'inputs' | 'data' | 'tasks' | 'logs' | 'plugins' | 'settings';
  title: string;
  shortTitle: string;
  description: string;
  icon: string;
  keywords: string[];
  /** 侧栏分组：workspace / runtime / system */
  section: 'workspace' | 'runtime' | 'system';
}

export const CORE_NAV: CoreNavItem[] = [
  {
    view: 'overview',
    title: '工作台概览',
    shortTitle: '概览',
    description: '系统状态、底座分层与最近动态',
    icon: 'layout-dashboard',
    keywords: ['overview', 'home', 'dashboard', '首页', '概览', '状态'],
    section: 'workspace',
  },
  {
    view: 'inputs',
    title: '输入收件箱',
    shortTitle: '输入收件箱',
    description: '剪贴板、文件、文本补注与手动录入的统一入口',
    icon: 'inbox',
    keywords: ['input', 'inbox', 'clipboard', 'file', '输入', '收件箱', '剪贴板', '导入'],
    section: 'workspace',
  },
  {
    view: 'data',
    title: '本地数据',
    shortTitle: '本地数据',
    description: '浏览 SQLite 数据总线中的集合与记录',
    icon: 'database',
    keywords: ['data', 'sqlite', 'storage', 'database', '数据', '数据库', '存储'],
    section: 'workspace',
  },
  {
    view: 'tasks',
    title: '任务队列',
    shortTitle: '任务队列',
    description: '后台任务进度、自动重试与取消',
    icon: 'list-checks',
    keywords: ['task', 'queue', 'job', 'retry', '任务', '队列', '重试'],
    section: 'runtime',
  },
  {
    view: 'logs',
    title: '操作日志',
    shortTitle: '操作日志',
    description: '壳层、内核与插件产生的本地操作记录',
    icon: 'scroll-text',
    keywords: ['log', 'logs', 'event', '日志', '记录', '审计'],
    section: 'runtime',
  },
  {
    view: 'plugins',
    title: '插件中心',
    shortTitle: '插件中心',
    description: '启停插件、查看契约声明与配置权限',
    icon: 'blocks',
    keywords: ['plugin', 'plugins', 'extension', 'manifest', '插件', '扩展', '权限'],
    section: 'system',
  },
  {
    view: 'settings',
    title: '设置',
    shortTitle: '设置',
    description: '外观、本地存储、更新与关于',
    icon: 'settings',
    keywords: ['settings', 'preferences', 'theme', 'update', '设置', '外观', '主题', '更新'],
    section: 'system',
  },
];

export function coreNav(view: string): CoreNavItem | undefined {
  return CORE_NAV.find((item) => item.view === view);
}
