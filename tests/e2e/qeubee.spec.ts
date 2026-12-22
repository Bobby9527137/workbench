import { expect, test } from '@playwright/test';

test.describe('QB 数据插件 · qeubee MCP', () => {
  test('单入口完成凭据保存、授权清单加载、动态参数、查询、筛选、随机实例与清理', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('pageerror', (error) => consoleErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });

    await page.goto('/');
    await page.getByTestId('nav-plugins').click();
    await expect(page.locator('.wb-page-header')).toContainText('插件包 v0.2.0');

    await page.getByTestId('plugin-enable-workbench.qeubee').click();
    await expect(page.getByRole('dialog')).toContainText('受控外网数据');
    await page.getByTestId('confirm-enable-plugin').click();
    await expect(page.getByTestId('nav-panel-workbench.qeubee-console')).toBeVisible();
    await expect(page.locator('[data-testid^="nav-panel-workbench.qeubee"]')).toHaveCount(1);

    await page.getByTestId('nav-panel-workbench.qeubee-console').click();
    await expect(page.getByTestId('qb-page')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'QB 数据', exact: true })).toBeVisible();
    await expect(page.getByText('未配置', { exact: true }).first()).toBeVisible();
    await expect(page.getByTestId('qb-run-query')).toHaveCount(0);

    // 保存 Access Key → 建立 MCP 会话 → list_tools → listAvailableApis
    await page.getByTestId('qb-access-key').fill('preview-qeubee-access-key-123456');
    await page.getByTestId('qb-save-key').click();
    await expect(page.getByText('已连接 · 6 个 API', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.qb-api-item')).toHaveCount(6);
    await expect(page.locator('.qb-token-flags')).toContainText('Access Key 已保存');

    // 选择 API → getApiDetail → 动态参数表单 → queryData
    await page.locator('[data-testid="qb-api-item"][data-api-name="bond_basic_info"]').click();
    await expect(page.getByTestId('qb-param-bondCode')).toHaveValue('250210.IB');
    await page.getByTestId('qb-run-query').click();
    await expect(page.getByTestId('qb-result')).toContainText('查询成功', { timeout: 10_000 });
    await expect(page.getByTestId('qb-result')).toContainText('26附息国债10');
    await expect(page.getByTestId('qb-result')).toContainText('AAA');
    await page.getByText('原始返回 JSON').click();
    await expect(page.locator('.qb-raw pre').first()).toContainText('bondCode');
    await expect(page.locator('[data-testid="qb-history-item"]').first()).toContainText('债券基本信息');

    // 必填参数校验：清空后不发查询，直接在字段下给出错误
    await page.locator('[data-testid="qb-api-item"][data-api-name="primary_bond_issuance"]').click();
    await expect(page.getByTestId('qb-param-startDate')).toHaveValue('2026-12-01');
    await page.getByTestId('qb-param-startDate').fill('');
    await page.getByTestId('qb-run-query').click();
    await expect(page.locator('.wb-field__error')).toContainText('必填参数不能为空');

    // 搜索过滤
    await page.getByTestId('qb-api-filter').fill('宏观');
    await expect(page.locator('.qb-api-item')).toHaveCount(1);
    await expect(page.locator('.qb-api-item')).toContainText('宏观指标');
    await page.getByTestId('qb-api-filter').fill('');
    await expect(page.locator('.qb-api-item')).toHaveCount(6);

    // 统一随机实例：从当前授权 API 中随机运行一个
    await page.getByTestId('random-example-button').click();
    await expect(page.getByTestId('qb-result')).toContainText('查询成功', { timeout: 10_000 });
    await expect(page.locator('[data-testid="qb-history-item"]').first()).toBeVisible();

    // 可选 OAuth Token 保存，随后清除全部凭据回到未配置状态
    await page.getByText('高级：OAuth Access Token（可选）').click();
    await page.getByTestId('qb-oauth-token').fill('preview-qeubee-oauth-token-123456');
    await page.getByTestId('qb-save-token').click();
    await expect(page.locator('.qb-token-flags')).toContainText('OAuth Token 已保存');
    await page.getByTestId('qb-clear-secrets').click();
    await expect(page.getByText('未配置', { exact: true }).first()).toBeVisible();
    await expect(page.locator('.qb-api-item')).toHaveCount(0);
    await expect(page.locator('.qb-token-flags')).toContainText('Access Key 未保存');

    expect(consoleErrors).toEqual([]);
  });
});
