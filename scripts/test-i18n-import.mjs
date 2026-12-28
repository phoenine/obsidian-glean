/**
 * 打包并运行 Item 107 中英文本地化批次 C（导入视图 import-view 与导入链路文案）测试：
 * "obsidian" alias 到 mock（默认 getLanguage 返回 zh），并注入极简 DOM mock，无需无头浏览器。
 */
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";

const outfile = "scripts/.tmp-i18n-import.mjs";

await build({
  entryPoints: ["scripts/test-i18n-import.mts"],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node18",
  outfile,
  external: ["yaml"],
  loader: { ".txt": "text" },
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
