#!/usr/bin/env node
/** 校验本体版本、内核契约版本、插件包版本与各插件清单的独立性与兼容范围一致性。 */
import { loadReleaseConfig } from './lib/release-config.mjs';

const config = loadReleaseConfig();

if (!config.ok) {
  console.error('✗ 版本 / 插件包元数据不一致：');
  for (const error of config.errors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log(`✓ 版本校验通过`);
console.log(`  · 本体版本：${config.coreVersion}（内核契约 ${config.kernelVersion}）`);
console.log(`  · 插件包：${config.pluginPack.name} v${config.pluginPack.version}（适用本体 ${config.pluginPack.compatibleCore}）`);
for (const plugin of config.plugins) {
  console.log(`  · 插件 ${plugin.name}（${plugin.id}）v${plugin.version} · 适用本体 ${plugin.kernel}`);
}
