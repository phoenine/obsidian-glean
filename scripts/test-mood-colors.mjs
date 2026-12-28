/**
 * 打包并运行 Item 61 设置页优化 / 心情配色纯逻辑与静态结构测试：
 * "obsidian" alias 到 mock，以便直接测试 normalizeSettings 迁移逻辑；
 * 同时包含颜色派生、对比度、校验、聚合/统计使用配置色与设置页移除项断言。
 */
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";

const outfile = "scripts/.tmp-mood-colors.mjs";

await build({
  entryPoints: ["scripts/test-mood-colors.mts"],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node18",
  outfile,
  external: ["yaml"],
  logLevel: "warning",
  plugins: [
    {
      name: "mock-obsidian",
      setup(build) {
        build.onResolve({ filter: /^obsidian$/ }, () => ({
          path: path.resolve("scripts/mocks/obsidian-mock.ts")
        }));
      }
    }
  ]
});

try {
  execFileSync(process.execPath, [outfile], { stdio: "inherit" });
} finally {
  rmSync(outfile, { force: true });
}
