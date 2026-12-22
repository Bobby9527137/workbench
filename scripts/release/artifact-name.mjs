#!/usr/bin/env node
/**
 * 输出某个发行版 / 平台 / 架构的规范化产物文件名。
 * 用法：node scripts/release/artifact-name.mjs --edition core|full --kind windows-installer|macos-dmg|macos-zip --arch x64|aarch64
 */
import { artifactName, loadReleaseConfig } from '../lib/release-config.mjs';

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith('--')) continue;
    args[key.slice(2)] = argv[index + 1];
    index += 1;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const config = loadReleaseConfig();
if (!config.ok) {
  console.error(config.errors.join('\n'));
  process.exit(1);
}
if (!args.edition || !args.kind || !args.arch) {
  console.error('用法：artifact-name.mjs --edition core|full --kind windows-installer|macos-dmg|macos-zip --arch x64|aarch64');
  process.exit(2);
}
console.log(artifactName({
  edition: args.edition,
  pluginPack: config.pluginPack,
  coreVersion: config.coreVersion,
  kind: args.kind,
  arch: args.arch,
}));
