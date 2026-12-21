import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ENDPOINT = process.env.TAURI_CDP ?? 'http://127.0.0.1:9223';
const DATA_DIR = process.env.WORKBENCH_SMOKE_DATA ?? 'C:\\wb-smoke-data';
const OUT = 'artifacts';
const checks = [];
const errors = [];
const ok = (name, condition, detail = '') => {
  checks.push({ name, pass: Boolean(condition), detail });
  console.log(`${condition ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const setClipboard = (text) => {
  // 剪贴板监听线程可能短暂占用系统剪贴板；在 PowerShell 内重试几次。
  const script =
    '1..12 | ForEach-Object { try { Set-Clipboard -Value $env:WB_CLIP; exit 0 } catch { Start-Sleep -Milliseconds 150 } }; exit 1';
  execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
    env: { ...process.env, WB_CLIP: text },
    stdio: 'ignore',
  });
};
const getClipboard = () =>
  execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-Clipboard -Raw'], { encoding: 'utf8' }).replace(/\r?\n$/, '');

const browser = await chromium.connectOverCDP(ENDPOINT);
const context = browser.contexts()[0];
const page = context.pages()[0];
page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(`console: ${message.text()}`);
});

await page.waitForSelector('.overview-metrics', { timeout: 15000 });
ok('桌面壳层加载（Tauri 运行时）', (await page.title()) === 'Workbench' && (await page.locator('.overview').innerText()).includes('本地运行'));
ok('默认浅色冷灰主题', (await page.locator('html').getAttribute('data-wb-theme')) === 'light' && (await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)) === 'rgb(236, 238, 241)', await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor));
ok('自定义标题栏显示原生窗口控制', await page.locator('.window-controls__btn').count() === 3);
ok('桌面端不显示浏览器预览标记', (await page.locator('.titlebar__preview').count()) === 0);
await page.screenshot({ path: `${OUT}/tauri-overview.png` });

// 原生窗口最大化 / 还原
const maxButton = page.locator('.window-controls__btn').nth(1);
const beforeLabel = await maxButton.getAttribute('aria-label');
await maxButton.click();
await page.waitForTimeout(700);
const afterMaxLabel = await maxButton.getAttribute('aria-label');
ok('原生窗口最大化切换', beforeLabel === '最大化窗口' && afterMaxLabel === '还原窗口', `${beforeLabel} → ${afterMaxLabel}`);
if (afterMaxLabel === '还原窗口') {
  await maxButton.click();
  await page.waitForTimeout(600);
  ok('原生窗口还原', (await maxButton.getAttribute('aria-label')) === '最大化窗口');
}

// 插件启用、权限、面板
await page.getByTestId('nav-plugins').click();
await page.waitForSelector('[data-testid="plugin-card-workbench.lab"]');
await page.getByTestId('plugin-enable-workbench.lab').click();
await page.getByTestId('confirm-enable-plugin').click();
await page.waitForSelector('[data-testid="nav-panel-workbench.lab-console"]');
await page.getByTestId('nav-panel-workbench.lab-console').click();
await page.waitForSelector('.lab-grid');

const ping = page.getByRole('button', { name: '发送 ping' });
await ping.click();
await ping.click();
await page.waitForTimeout(150);
ok('插件事件总线（plugin:workbench.lab:ping）', (await page.locator('.lab-event-counter__value').innerText()) === '2');

await page.getByRole('button', { name: '运行链路自检' }).click();
await page.waitForFunction(() => document.querySelector('.lab-tasks')?.textContent?.includes('已完成') && document.querySelector('.lab-tasks')?.textContent?.includes('2/3 次'), null, { timeout: 20000 });
ok('真实 SQLite 任务账本：首次失败→自动重试→完成', (await page.locator('.lab-tasks').innerText()).includes('2/3 次'));

await page.getByRole('button', { name: '写入探针' }).click();
await page.waitForFunction(() => document.querySelectorAll('.lab-probe-note').length >= 2);
ok('插件专属数据集合写入（plugin:workbench.lab/probes）', (await page.locator('.lab-probe-note').count()) === 2);
await page.screenshot({ path: `${OUT}/tauri-lab.png` });

// 面板内导出 Markdown 到真实文件系统
await page.getByRole('button', { name: '导出自检报告' }).click();
await page.waitForSelector('.lab-export__result');
ok('统一导出层写入本机 exports 目录（Markdown 报告）', (await page.locator('.lab-export__result').innerText()).includes('workbench-lab-report-'));

// 智能复制写入系统剪贴板
await page.getByRole('button', { name: '智能复制摘要' }).click();
await page.waitForTimeout(400);
const copied = getClipboard();
ok('智能复制写入系统剪贴板', copied.includes('# Workbench 底座自检摘要') && copied.includes('workbench.lab'));

// 任务页：真实任务账本
await page.getByTestId('nav-tasks').click();
await page.waitForSelector('[data-testid="tasks-table"] tbody tr');
const taskRowText = await page.locator('[data-testid="tasks-table"] tbody tr').first().innerText();
ok('任务队列页面显示已完成与重试次数', taskRowText.includes('已完成') && taskRowText.includes('2/3'), taskRowText.replace(/\s+/g, ' '));
await page.locator('[data-testid="tasks-table"] tbody tr').first().click();
await page.waitForSelector('.task-detail');
ok('任务详情包含执行结果 JSON', (await page.locator('.task-detail').innerText()).includes('第二次尝试完成全部步骤'));
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

// 数据页 + XLSX 导出到真实目录
await page.getByTestId('nav-data').click();
await page.waitForSelector('[data-testid="data-record-row"]');
ok('数据浏览器展示探针集合', (await page.locator('[data-testid="data-record-row"]').count()) === 2);
await page.getByRole('button', { name: '导出集合' }).click();
await page.waitForSelector('.export-dialog');
await page.getByRole('radio', { name: 'Excel (XLSX)' }).click();
await page.getByRole('button', { name: /导出 XLSX/ }).click();
await page.waitForFunction(() => document.querySelector('.wb-toast')?.textContent?.includes('集合已导出'), null, { timeout: 15000 });
ok('XLSX 集合导出（base64 写入真实文件）', true);

// 输入层：剪贴板监听、手动录入、文件导入
await page.getByTestId('nav-inputs').click();
await page.waitForSelector('.inputs-page');
const watch = page.locator('.input-watch .wb-switch');
ok('桌面端剪贴板监听可选开启', !(await watch.isDisabled()));
setClipboard('Tauri 自动监听测试文本');
await page.waitForTimeout(400);
await watch.click();
await page.waitForTimeout(250);
setClipboard('Tauri 自动监听捕获的新文本 2026');
await page.waitForSelector('[data-testid="input-row"]', { timeout: 6000 });
ok('Rust 剪贴板监听捕获新文本并写入 SQLite', (await page.locator('[data-testid="input-row"]').first().innerText()).includes('Tauri 自动监听捕获的新文本 2026'));
await watch.click();
await page.waitForTimeout(300);

setClipboard('Tauri 手动剪贴板捕获内容');
await page.getByTestId('capture-clipboard').click();
await page.waitForFunction(() => document.querySelectorAll('[data-testid="input-row"]').length >= 2);
const countAfterManual = await page.locator('[data-testid="input-row"]').count();
await page.getByTestId('capture-clipboard').click();
await page.waitForTimeout(500);
ok('剪贴板手动捕获与 60 秒去重', (await page.locator('[data-testid="input-row"]').count()) === countAfterManual);

await page.getByTestId('input-content').fill('Tauri 桌面端手动录入的文本\n第二行内容');
await page.getByTestId('input-submit').click();
await page.waitForFunction(() => document.querySelectorAll('[data-testid="input-row"]').length >= 3);
await page.locator('[data-testid="file-import-input"]').setInputFiles({
  name: 'tauri-notes.md',
  mimeType: 'text/markdown',
  buffer: Buffer.from('# Tauri 文件导入\n\n- 真实 SQLite 持久化\n'),
});
await page.waitForFunction(() => document.querySelectorAll('[data-testid="input-row"]').length >= 4);
ok('手动录入与文件导入进入真实收件箱', (await page.locator('[data-testid="input-row"]').count()) === 4);

// 详情导出 Markdown 到真实目录
await page.locator('[data-testid="input-row"] .input-row__main').filter({ hasText: 'tauri-notes.md' }).click();
await page.waitForSelector('[data-testid="input-detail-content"]');
await page.getByRole('button', { name: '导出 Markdown' }).click();
await page.waitForFunction(() => Array.from(document.querySelectorAll('.wb-toast')).some((el) => el.textContent?.includes('已导出为 Markdown')), null, { timeout: 10000 });
ok('输入详情导出 Markdown 到本机', true);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

// 设置：真实更新检查（未配置发布源）
await page.getByTestId('nav-settings').click();
await page.waitForSelector('.settings-page');
await page.getByTestId('check-update').click();
await page.waitForSelector('.settings-update .wb-callout');
const updateText = await page.locator('.settings-update .wb-callout').innerText();
ok('Rust 更新检查：未配置发布源时诚实提示', updateText.includes('尚未配置发布源') && updateText.includes('GitHub'));
ok('设置页显示真实桌面端存储路径', (await page.locator('.settings-page').innerText()).includes('C:\\wb-smoke-data'));

// 操作日志（真实 SQLite logs）
await page.getByTestId('nav-logs').click();
await page.waitForSelector('.logs-table tbody tr');
const logsText = await page.locator('.logs-table').innerText();
for (const event of ['task.retry_scheduled', 'task.completed', 'plugin.enabled', 'export.saved', 'input.captured']) {
  ok(`日志包含 ${event}`, logsText.includes(event));
}

// 长期数据落盘为 JSON 文件；SQLite 只保留运行时表（settings / plugin_states / tasks / logs）。
const recordsDir = join(DATA_DIR, 'records', 'plugin', 'workbench.lab', 'probes');
const recordFiles = existsSync(recordsDir) ? readdirSync(recordsDir).filter((name) => name.endsWith('.json')) : [];
ok('长期记录写入 records/<命名空间>/<集合>/<id>.json', recordFiles.length === 2, recordFiles.join(', '));
const inboxDir = join(DATA_DIR, 'inbox');
const inboxFiles = existsSync(inboxDir) ? readdirSync(inboxDir).filter((name) => name.endsWith('.json')) : [];
ok('输入收件箱写入独立 inbox/<id>.json 文件', inboxFiles.length === 4, inboxFiles.join(', '));
const probeText = recordFiles.length ? readFileSync(join(recordsDir, recordFiles[0]), 'utf8') : '';
ok('记录 JSON 可读且带 revision / namespace', probeText.includes('"revision"') && probeText.includes('"plugin:workbench.lab"'));

const py = [
  'import sqlite3, sys',
  'conn = sqlite3.connect(sys.argv[1])',
  'tables = conn.execute("SELECT group_concat(name) FROM (SELECT name FROM sqlite_master WHERE type=\'table\' AND name NOT LIKE \'sqlite_%\' ORDER BY name)").fetchone()[0] or ""',
  'print(tables)',
  'print(conn.execute("PRAGMA user_version").fetchone()[0])',
].join('\n');
let tableNames = '';
let userVersion = '';
try {
  const dbInfo = execFileSync('python', ['-c', py, join(DATA_DIR, 'workbench.sqlite3')], { encoding: 'utf8' }).trim().split(/\r?\n/);
  tableNames = dbInfo[0] ?? '';
  userVersion = dbInfo[1] ?? '';
} catch (error) {
  errors.push(`sqlite inspect failed: ${error.message}`);
}
ok('SQLite 只保留运行时表，不包含 records / inputs', tableNames === 'logs,plugin_states,settings,tasks', tableNames);
ok('SQLite schema 版本为 2', userVersion === '2', userVersion);

// 导出文件落盘验证
const exportDir = join(DATA_DIR, 'exports');
const files = existsSync(exportDir) ? readdirSync(exportDir) : [];
ok('exports 目录存在并写入 Markdown 与 XLSX 文件', files.some((f) => f.endsWith('.md')) && files.some((f) => f.endsWith('.xlsx')), files.join(', '));

ok('运行期间无页面错误', errors.length === 0, errors.join(' | '));
const failed = checks.filter((check) => !check.pass);
console.log(`\n${checks.length - failed.length}/${checks.length} 项通过`);
// 不调用 browser.close()：connectOverCDP 的 close 可能连带关闭被检查的桌面应用。
// 直接结束当前 Node 进程，让 CDP WebSocket 随进程退出而断开。
process.exit(failed.length > 0 ? 1 : 0);
