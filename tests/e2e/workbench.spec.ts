import { expect, test, type Page } from '@playwright/test';

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  return errors;
}

async function openFresh(page: Page): Promise<string[]> {
  const errors = trackErrors(page);
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('.overview-metrics')).toBeVisible();
  return errors;
}

async function enableLab(page: Page) {
  await page.getByTestId('nav-plugins').click();
  await page.getByTestId('plugin-enable-workbench.lab').click();
  await expect(page.getByTestId('confirm-enable-plugin')).toBeVisible();
  await page.getByTestId('confirm-enable-plugin').click();
  await expect(page.getByTestId('nav-panel-workbench.lab-console')).toBeVisible();
}

async function expectNoErrors(errors: string[]) {
  expect(errors, errors.join('\n')).toEqual([]);
}

test('壳层、导航、命令面板与侧栏折叠', async ({ page }) => {
  const errors = await openFresh(page);
  await expect(page).toHaveTitle('Workbench');
  await expect(page.getByRole('heading', { name: '工作台', exact: true })).toBeVisible();
  // 默认固定为浅色冷灰，不随 colorScheme=dark 的浏览器偏好改变。
  await expect(page.locator('html')).toHaveAttribute('data-wb-theme', 'light');
  await expect(page.locator('html')).toHaveAttribute('data-wb-accent', 'ember');
  await expect(page.locator('.overview-metric')).toHaveCount(4);
  await expect(page.locator('.sidebar__item')).toHaveCount(7);

  // 侧栏分类标题不再小于导航项字号；页面说明收进小问号 Tooltip。
  const sidebarType = await page.evaluate(() => ({
    label: parseFloat(getComputedStyle(document.querySelector('.sidebar__section-label')!).fontSize),
    item: parseFloat(getComputedStyle(document.querySelector('.sidebar__item')!).fontSize),
  }));
  expect(sidebarType.label).toBeGreaterThanOrEqual(sidebarType.item);
  const help = page.getByRole('button', { name: '关于本地工作台' });
  await help.click();
  await expect(page.locator('.wb-tooltip')).toContainText('SQLite 只保存设置');
  await help.click();
  await expect(page.locator('.wb-tooltip')).toHaveCount(0);

  // 逐个访问核心页面
  const routes: Array<[string, string]> = [
    ['nav-inputs', '输入收件箱'],
    ['nav-data', '本地数据'],
    ['nav-plugins', '插件中心'],
    ['nav-tasks', '任务队列'],
    ['nav-logs', '操作日志'],
    ['nav-settings', '设置'],
  ];
  for (const [testId, heading] of routes) {
    await page.getByTestId(testId).click();
    await expect(page.locator('.wb-page-header__title')).toHaveText(heading);
  }
  await page.getByTestId('nav-overview').click();
  await expect(page.locator('.overview-metrics')).toBeVisible();

  // 命令面板：Ctrl+K 打开，搜索并跳转，Esc 关闭
  await page.keyboard.press('Control+k');
  const paletteInput = page.getByTestId('palette-input');
  await expect(paletteInput).toBeVisible();
  await paletteInput.fill('本地数据');
  await expect(page.locator('.palette__item').first()).toContainText('本地数据');
  await page.keyboard.press('Enter');
  await expect(page.locator('.wb-page-header__title')).toHaveText('本地数据');
  await expect(paletteInput).toBeHidden();

  await page.keyboard.press('Control+k');
  await expect(paletteInput).toBeVisible();
  await paletteInput.fill('不存在的命令xyz');
  await expect(page.locator('.palette__item')).toHaveCount(0);
  await expect(page.locator('.palette')).toContainText('没有找到匹配的命令');
  await page.keyboard.press('Escape');
  await expect(paletteInput).toBeHidden();

  // 侧栏折叠与持久化（先回到概览，刷新后应恢复该页面）
  await page.getByTestId('nav-overview').click();
  await expect(page.locator('.overview-metrics')).toBeVisible();
  await page.getByTestId('sidebar-toggle').click();
  await expect(page.locator('.sidebar')).toHaveClass(/is-collapsed/);
  await expect(page.locator('.titlebar')).toHaveClass(/titlebar--sidebar-collapsed/);
  await page.reload();
  await expect(page.locator('.overview-metrics')).toBeVisible();
  await expect(page.locator('.sidebar')).toHaveClass(/is-collapsed/);
  await page.getByTestId('sidebar-toggle').click();
  await expect(page.locator('.sidebar')).not.toHaveClass(/is-collapsed/);

  await expectNoErrors(errors);
});

test('插件启用授权、权限调整、自检任务、数据与导出链路', async ({ page }) => {
  const errors = await openFresh(page);
  await page.getByTestId('nav-plugins').click();
  const card = page.getByTestId('plugin-card-workbench.lab');
  await expect(card).toContainText('底座实验室');
  await expect(card).toContainText('已停用');
  await expect(card).toContainText('0/5 项权限已授权');
  await expect(page.getByTestId('nav-panel-workbench.lab-console')).toHaveCount(0);

  // 启用时取消两个可选权限
  await page.getByTestId('plugin-enable-workbench.lab').click();
  await expect(page.getByTestId('confirm-enable-plugin')).toBeVisible();
  const eventsRow = page.locator('.enable-dialog__perms .wb-check-row').filter({ hasText: '插件事件' });
  const clipboardRow = page.locator('.enable-dialog__perms .wb-check-row').filter({ hasText: '系统剪贴板' });
  await expect(eventsRow.locator('input')).toBeChecked();
  await eventsRow.locator('input').uncheck();
  await clipboardRow.locator('input').uncheck();
  await page.getByTestId('confirm-enable-plugin').click();
  await expect(page.getByTestId('nav-panel-workbench.lab-console')).toBeVisible();
  await expect(card).toContainText('运行中');
  await expect(card).toContainText('3/5 项权限已授权');

  // 打开详情，改为授予 events，保存后可选权限剩 clipboard 未授权
  await page.getByTestId('plugin-detail-workbench.lab').click();
  const detail = page.locator('.wb-dialog__content');
  await expect(detail).toContainText('权限配置');
  await expect(detail).toContainText('自检探针');
  const detailEvents = detail.locator('.plugin-detail__perms .wb-check-row').filter({ hasText: '插件事件' });
  const detailClipboard = detail.locator('.plugin-detail__perms .wb-check-row').filter({ hasText: '系统剪贴板' });
  await expect(detailEvents.locator('input')).not.toBeChecked();
  await expect(detailClipboard.locator('input')).not.toBeChecked();
  await detailEvents.locator('input').check();
  await page.getByTestId('save-plugin-permissions').click();
  await expect(page.locator('.wb-toast').filter({ hasText: '权限配置已保存' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card).toContainText('4/5 项权限已授权');

  // 打开插件面板
  await page.getByTestId('nav-panel-workbench.lab-console').click();
  await expect(page.locator('.lab-grid')).toBeVisible();
  await expect(page.locator('.lab-callout')).toContainText('系统剪贴板');
  await expect(page.getByRole('button', { name: '智能复制摘要' })).toBeDisabled();

  // 发送事件
  const pingButton = page.getByRole('button', { name: '发送 ping' });
  await pingButton.click();
  await pingButton.click();
  await expect(page.locator('.lab-event-counter__value')).toHaveText('2');
  await expect(page.locator('.lab-event-log pre')).toContainText('lab-panel');

  // 运行链路自检，等待自动重试并完成
  await page.getByRole('button', { name: '运行链路自检' }).click();
  await expect(page.locator('.lab-permission')).toHaveCount(5);
  await expect(page.locator('.lab-tasks')).toContainText('底座自检模拟任务');
  await expect(page.locator('.lab-tasks')).toContainText('已完成', { timeout: 15_000 });
  await expect(page.locator('.lab-tasks')).toContainText('2/3 次');
  await expect(page.locator('.lab-tasks')).not.toContainText('模拟首次尝试失败');
  await expect(page.locator('.lab-probe-note').first()).toContainText('从实验室面板发起链路自检');

  // 任务页：列表、详情、筛选
  await page.getByTestId('nav-tasks').click();
  await expect(page.locator('[data-testid="tasks-table"] tbody tr')).toHaveCount(1);
  await expect(page.locator('[data-testid="tasks-table"] tbody tr').first()).toContainText('已完成');
  await expect(page.locator('[data-testid="tasks-table"] tbody tr').first()).toContainText('2/3');
  await page.locator('[data-testid="tasks-table"] tbody tr').first().click();
  await expect(page.locator('.task-detail')).toContainText('任务载荷');
  await expect(page.locator('.task-detail')).toContainText('执行结果');
  await expect(page.locator('.task-detail')).toContainText('第二次尝试完成全部步骤');
  await page.keyboard.press('Escape');

  // 数据页：集合、记录、导出 CSV 下载
  await page.getByTestId('nav-data').click();
  await expect(page.locator('.data-collection')).toHaveCount(1);
  await expect(page.locator('[data-testid="data-record-row"]')).toHaveCount(1);
  await page.getByRole('button', { name: '导出集合' }).click();
  await expect(page.locator('.export-dialog')).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: /导出 CSV/ }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^probes-.*\.csv$/);
  await expect(page.locator('.wb-toast').filter({ hasText: '集合已导出' })).toBeVisible();

  // 操作日志应包含完整任务生命周期
  await page.getByTestId('nav-logs').click();
  await expect(page.locator('.logs-table')).toContainText('task.retry_scheduled');
  await expect(page.locator('.logs-table')).toContainText('task.completed');
  await expect(page.locator('.logs-table')).toContainText('plugin.enabled');
  await page.getByRole('combobox', { name: '按日志级别筛选' }).selectOption('warn');
  await expect(page.locator('.logs-table')).toContainText('task.retry_scheduled');
  await expect(page.locator('.logs-table')).not.toContainText('task.completed');
  await page.getByRole('combobox', { name: '按日志级别筛选' }).selectOption('all');
  await page.getByLabel('搜索日志').fill('plugin.activated');
  await expect(page.locator('.logs-table tbody tr')).toHaveCount(1);

  await expectNoErrors(errors);
});

test('插件停用与重新启用后保留数据与授权', async ({ page }) => {
  const errors = await openFresh(page);
  await enableLab(page);
  await page.getByTestId('nav-panel-workbench.lab-console').click();
  await page.getByRole('button', { name: '写入探针' }).click();
  await expect(page.locator('.lab-probe-note').first()).toContainText('手动写入探针');

  // 停用后侧栏入口消失，但数据仍保留
  await page.getByTestId('nav-plugins').click();
  await page.getByTestId('plugin-disable-workbench.lab').click();
  await expect(page.getByTestId('plugin-card-workbench.lab')).toContainText('已停用');
  await expect(page.getByTestId('nav-panel-workbench.lab-console')).toHaveCount(0);
  await page.getByTestId('nav-data').click();
  await expect(page.locator('.data-collection')).toHaveCount(1);
  await expect(page.locator('[data-testid="data-record-row"]')).toHaveCount(1);

  // 重新启用时保留原有授权预选，数据重新出现
  await page.getByTestId('nav-plugins').click();
  await page.getByTestId('plugin-enable-workbench.lab').click();
  await expect(page.locator('.enable-dialog__perms .wb-check-row').filter({ hasText: '系统剪贴板' }).locator('input')).toBeChecked();
  await page.getByTestId('confirm-enable-plugin').click();
  await expect(page.getByTestId('nav-panel-workbench.lab-console')).toBeVisible();
  await page.getByTestId('nav-panel-workbench.lab-console').click();
  await expect(page.locator('.lab-probe-note').first()).toContainText('手动写入探针');

  // 刷新后运行状态、插件入口与数据都从本地持久化恢复
  await page.reload();
  await expect(page.locator('.lab-grid')).toBeVisible();
  await expect(page.locator('.lab-probe-note').first()).toContainText('手动写入探针');
  await expect(page.getByTestId('nav-panel-workbench.lab-console')).toBeVisible();
  await expectNoErrors(errors);
});

test('输入收件箱：手动录入、文件导入、剪贴板去重、详情复制导出与清空', async ({ page }) => {
  const errors = await openFresh(page);
  await page.getByTestId('nav-inputs').click();

  // 浏览器预览不允许后台监听剪贴板
  const watch = page.locator('.input-watch .wb-switch');
  await expect(watch).toBeDisabled();
  await expect(watch).toHaveAttribute('data-state', 'unchecked');

  // 手动录入
  await page.getByTestId('input-content').fill('把分散的输入先收进来\n\n- 第一行内容\n- 第二行内容');
  await page.getByTestId('input-submit').click();
  await expect(page.locator('[data-testid="input-row"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="input-row"]').first()).toContainText('把分散的输入先收进来');

  // 文件导入（Markdown）
  await page.locator('[data-testid="file-import-input"]').setInputFiles({
    name: 'meeting-notes.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# 会议纪要\n\n- 统一入口\n- 统一导出\n'),
  });
  await expect(page.locator('[data-testid="input-row"]')).toHaveCount(2);
  await expect(page.locator('[data-testid="input-row"]').first()).toContainText('meeting-notes.md');

  // 剪贴板手动捕获与 60 秒去重
  await page.evaluate(() => navigator.clipboard.writeText('来自系统剪贴板的文本'));
  await page.getByTestId('capture-clipboard').click();
  await expect(page.locator('[data-testid="input-row"]')).toHaveCount(3);
  await expect(page.locator('[data-testid="input-row"]').first()).toContainText('来自系统剪贴板的文本');
  await page.getByTestId('capture-clipboard').click();
  await expect(page.locator('[data-testid="input-row"]')).toHaveCount(3);

  // 详情：复制全文与导出 Markdown
  await page.locator('[data-testid="input-row"] .input-row__main').nth(1).click();
  await expect(page.getByTestId('input-detail-content')).toContainText('# 会议纪要');
  await page.getByRole('button', { name: '复制全文' }).click();
  await expect.poll(async () => page.evaluate(() => navigator.clipboard.readText())).toContain('# 会议纪要');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 Markdown' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^input-.*\.md$/);
  await expect(page.locator('.wb-toast').filter({ hasText: '已导出为 Markdown' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.wb-dialog__content')).toHaveCount(0);

  // 删除单条
  await page.locator('[data-testid="input-row"]').first().getByRole('button', { name: '删除输入' }).click();
  await expect(page.locator('[data-testid="input-row"]')).toHaveCount(2);

  // 清空全部
  await page.getByRole('button', { name: '清空', exact: true }).click();
  await page.getByRole('button', { name: /确认清空 2 条/ }).click();
  await expect(page.locator('[data-testid="input-row"]')).toHaveCount(0);
  await expect(page.locator('.inputs-page')).toContainText('收件箱还是空的');
  await expectNoErrors(errors);
});

test('设置：主题、强调色、密度持久化与更新检查', async ({ page }) => {
  const errors = await openFresh(page);
  await page.getByTestId('nav-settings').click();
  await expect(page.locator('.settings-page')).toBeVisible();

  await page.getByRole('radio', { name: '浅色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-wb-theme', 'light');
  await page.getByTestId('accent-cobalt').click();
  await expect(page.locator('html')).toHaveAttribute('data-wb-accent', 'cobalt');
  await page.getByRole('radio', { name: '紧凑' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-wb-density', 'compact');

  // 检查更新在未配置发布源时给出诚实反馈
  await page.getByTestId('check-update').click();
  await expect(page.locator('.settings-update .wb-callout')).toContainText('尚未配置发布源');
  await expect(page.locator('.settings-update .wb-callout')).toContainText('浏览器预览');

  // 刷新后设置仍然生效
  await page.reload();
  await page.getByTestId('nav-settings').click();
  await expect(page.locator('html')).toHaveAttribute('data-wb-theme', 'light');
  await expect(page.locator('html')).toHaveAttribute('data-wb-accent', 'cobalt');
  await expect(page.locator('html')).toHaveAttribute('data-wb-density', 'compact');
  await expect(page.getByRole('radio', { name: '浅色' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('accent-cobalt')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('radio', { name: '紧凑' })).toHaveAttribute('aria-checked', 'true');

  // 切回深色 + 默认强调色，验证主题实时变化
  await page.getByRole('radio', { name: '深色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-wb-theme', 'dark');
  await page.getByTestId('accent-ember').click();
  await expect(page.locator('html')).toHaveAttribute('data-wb-accent', 'ember');
  await expectNoErrors(errors);
});

test('操作日志：筛选、详情、导出与清空', async ({ page }) => {
  const errors = await openFresh(page);
  await page.getByTestId('nav-logs').click();
  await expect(page.locator('.logs-table tbody tr').first()).toBeVisible();
  await expect(page.locator('.logs-table')).toContainText('shell.ready');

  // 级别筛选：错误日志为空
  await page.getByRole('combobox', { name: '按日志级别筛选' }).selectOption('error');
  await expect(page.locator('.logs-table')).toContainText('没有符合条件的日志');
  await page.getByRole('button', { name: '清除筛选' }).click();
  await expect(page.locator('.logs-table')).toContainText('shell.ready');

  // 搜索
  await page.getByLabel('搜索日志').fill('shell.ready');
  await expect(page.locator('.logs-table tbody tr')).toHaveCount(1);
  await page.locator('.logs-table tbody tr').first().click();
  await expect(page.locator('.log-detail')).toContainText('壳层就绪');
  await expect(page.locator('.log-detail')).toContainText('browser-preview');
  await page.keyboard.press('Escape');

  // 导出 JSON
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 JSON' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^workbench-logs-.*\.json$/);

  // 清空
  await page.getByLabel('搜索日志').fill('');
  await page.getByRole('button', { name: '清空', exact: true }).click();
  await page.getByTestId('confirm-clear-logs').click();
  await expect(page.locator('.logs-table')).toContainText('还没有操作日志');
  await expectNoErrors(errors);
});
