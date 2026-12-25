/**
 * 打包并运行 P3 高亮导入管线集成测试：
 * "obsidian" alias 到 mock，使用内存 Vault + 内存适配器验证
 * Kindle / Apple Books（真实 /usr/bin/sqlite3 临时小库）导入、取消、重试、删除不复活、
 * 基线匹配、账本持久化失败与损坏账本保护。
 */
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";

const outfile = "scripts/.tmp-import-pipeline.mjs";

await build({
  entryPoints: ["scripts/test-import-pipeline.mts"],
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
