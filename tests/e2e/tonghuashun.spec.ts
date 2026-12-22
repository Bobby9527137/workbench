import { expect, test } from '@playwright/test';

test.describe('同花顺数据插件 · 固收工作台', () => {
  test('一个插件入口内切换 API Key / Token 两个通道，并共用统一随机实例入口', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('pageerror', (error) => consoleErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });

    await page.goto('/');
    await expect(page.locator('.overview-metrics')).toBeVisible();

    // 核心页面不显示“随机实例”，只对插件面板注入。
    await expect(page.getByTestId('random-example-button')).toHaveCount(0);

    // 启用插件（四个权限，其中 clipboard 可选）
    await page.getByTestId('nav-plugins').click();
    await expect(page.locator('.wb-page-header')).toContainText('插件包 v0.2.0');
    await page.getByTestId('plugin-enable-workbench.tonghuashun').click();
    await expect(page.getByRole('dialog')).toContainText('受控外网数据');
    await page.getByTestId('confirm-enable-plugin').click();
    await expect(page.getByTestId('nav-panel-workbench.tonghuashun-console')).toBeVisible();
    // 同花顺数据只占一个侧栏入口；API Key / Token 是插件内部的两个通道。
    await expect(page.locator('[data-testid^="nav-panel-workbench.tonghuashun"]')).toHaveCount(1);
    await expect(page.getByTestId('nav-panel-workbench.tonghuashun-fuyao')).toHaveCount(0);
    await expect(page.getByTestId('nav-panel-workbench.tonghuashun-ifind')).toHaveCount(0);

    // ── 打开插件后，默认进入 API Key 通道 ──
    await page.getByTestId('nav-panel-workbench.tonghuashun-console').click();
    await expect(page.getByRole('heading', { name: '同花顺数据', exact: true })).toBeVisible();
    const channelSwitch = page.locator('.ths-channel-bar');
    await expect(channelSwitch.getByRole('radio', { name: /API Key/ })).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('.ths-cred .wb-badge')).toContainText('未配置');
    await expect(page.getByTestId('ths-brief-export')).toBeDisabled();

    await page.locator('#ths-fuyao-key').fill('preview-fuyao-key-123456');
    await page.getByRole('button', { name: '保存到本机密钥' }).click();
    await expect(page.locator('.ths-cred .wb-badge')).toContainText('已配置');

    // 统一随机实例：随机挑一个功能、填入参数并实际运行
    await page.getByTestId('random-example-button').click();
    await expect(page.getByTestId('ths-result')).toContainText('RUN OK', { timeout: 10_000 });
    await expect(page.getByTestId('ths-brief-export')).toBeEnabled();
    await expect(page.locator('.ths-history__item').first()).toContainText('成功');

    // 导出收盘简报（同一份本机演练记录）
    await page.getByTestId('ths-brief-export').click();
    await expect(page.getByText('收盘简报已导出')).toBeVisible();

    // 逐个运行 6 个取数实例，确认全部可用（含披露口径日期解析）
    for (const id of ['futures', 'index', 'etf', 'fund', 'holdings', 'credit']) {
      await page.getByTestId(`ths-fuyao-preset-${id}`).click();
      await page.getByTestId('ths-fuyao-run').click();
      await expect(page.getByTestId('ths-result')).toContainText('RUN OK', { timeout: 10_000 });
    }
    await expect(page.getByTestId('ths-result')).toContainText('万科Ａ');

    // ── 在同一个插件里切到 Token 通道 ──
    await channelSwitch.getByRole('radio', { name: /Token/ }).click();
    await expect(channelSwitch.getByRole('radio', { name: /Token/ })).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#ths-ifind-token')).toBeVisible();
    await expect(page.locator('.ths-cred .wb-badge')).toContainText('未配置');
    await page.locator('#ths-ifind-token').fill('preview-refresh-token-123456');
    await page.getByRole('button', { name: '保存到本机密钥' }).click();
    await expect(page.locator('.ths-cred .wb-badge')).toContainText('已配置');

    await page.getByTestId('random-example-button').click();
    await expect(page.getByTestId('ths-result')).toContainText('RUN OK', { timeout: 10_000 });
    await expect(page.getByTestId('ths-result')).toContainText('errorcode');

    // 可编辑 JSON：非法 JSON 在本地拦住，不发起请求
    await page.locator('#ths-ifind-payload').fill('{bad json');
    await page.getByTestId('ths-ifind-run').click();
    await expect(page.locator('.ths-form-error')).toContainText('请求 JSON 解析失败');

    // iFinD 6 个函数实例全部可运行
    for (const id of ['bond-history', 'edb', 'basic', 'datapool', 'realtime', 'fundval']) {
      await page.getByTestId(`ths-ifind-preset-${id}`).click();
      await page.getByTestId('ths-ifind-run').click();
      await expect(page.getByTestId('ths-result')).toContainText('RUN OK', { timeout: 10_000 });
    }
    await expect(page.locator('.ths-history__item')).not.toHaveCount(0);

    expect(consoleErrors).toEqual([]);
  });

  test('底座实验室也获得统一随机实例按钮', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('nav-plugins').click();
    await page.getByTestId('plugin-enable-workbench.lab').click();
    await page.getByTestId('confirm-enable-plugin').click();
    await page.waitForSelector('[data-testid="nav-panel-workbench.lab-console"]');
    await page.getByTestId('nav-panel-workbench.lab-console').click();
    await page.waitForSelector('.lab-grid');

    await expect(page.getByTestId('random-example-button')).toBeVisible();
    const before = await page.locator('.lab-probe-note').count();
    await page.getByTestId('random-example-button').click();
    await expect.poll(async () => page.locator('.lab-probe-note').count(), { timeout: 10_000 }).toBeGreaterThan(before);
    await expect(page.locator('.wb-toast').last()).toContainText('随机实例');
  });

  test('插件按选择启用：未启用不加载模块；停用取消任务并清理，不保留后台工作', async ({ page }) => {
    const pluginEntryRequests: string[] = [];
    page.on('request', (request) => {
      const url = request.url();
      if (/\/plugins\/(?:tonghuashun|lab)\/index\.tsx(?:\?|$)/.test(url)) pluginEntryRequests.push(url);
    });

    await page.goto('/');
    await expect(page.locator('.overview-metrics')).toBeVisible();
    await page.getByTestId('nav-plugins').click();
    await expect(page.getByTestId('plugin-card-workbench.tonghuashun')).toContainText('已停用');
    await expect(page.getByTestId('plugin-card-workbench.lab')).toContainText('已停用');
    // 默认全部停用：启动阶段不加载任何插件入口模块（不执行插件代码，也不创建插件进程）。
    expect(pluginEntryRequests).toEqual([]);

    // 只启用所选插件：只加载它的入口，其他停用插件仍不加载。
    await page.getByTestId('plugin-enable-workbench.lab').click();
    await page.getByTestId('confirm-enable-plugin').click();
    await expect
      .poll(() => pluginEntryRequests.filter((url) => url.includes('/plugins/lab/index.tsx')).length)
      .toBeGreaterThan(0);
    expect(pluginEntryRequests.some((url) => url.includes('tonghuashun'))).toBe(false);

    // 启用后运行自检任务，在任务进行中停用插件：任务应被取消而不是继续执行或重试。
    await page.getByTestId('nav-panel-workbench.lab-console').click();
    await expect(page.locator('.lab-grid')).toBeVisible();
    await page.getByRole('button', { name: '运行链路自检' }).click();
    await page.waitForTimeout(220);
    await page.getByTestId('nav-plugins').click();
    await page.getByTestId('plugin-disable-workbench.lab').click();
    await expect(page.getByTestId('plugin-card-workbench.lab')).toContainText('已停用');
    await expect(page.getByTestId('nav-panel-workbench.lab-console')).toHaveCount(0);

    await page.getByTestId('nav-tasks').click();
    await expect(page.getByTestId('tasks-table')).toContainText('已取消');
    await page.waitForTimeout(1500);
    await expect(page.getByTestId('tasks-table')).not.toContainText('已完成');

    // 刷新后仍保持停用：重新启动不会加载任何插件模块。
    pluginEntryRequests.length = 0;
    await page.reload();
    await expect(page.getByTestId('nav-plugins')).toBeVisible();
    await page.getByTestId('nav-plugins').click();
    await expect(page.getByTestId('plugin-card-workbench.lab')).toContainText('已停用');
    await page.waitForTimeout(400);
    expect(pluginEntryRequests).toEqual([]);
  });
});
