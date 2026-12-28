/**
 * 打包并运行 Item 104 中英文本地化批次 B（工作台 center-view 文案）测试：
 * "obsidian" alias 到 mock（默认 getLanguage 返回 zh），并注入极简 DOM mock，无需无头浏览器。
 */
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";

const outfile = "scripts/.tmp-i18n-center.mjs";

await build({
  entryPoints: ["scripts/test-i18n-center.mts"],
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
