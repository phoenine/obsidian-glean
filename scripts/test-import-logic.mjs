/**
 * 打包并运行 P3 高亮导入纯逻辑测试（Kindle / Apple Books 解析、书目匹配、
 * 账本/墓碑/基线匹配/文件名规划）：源码使用无扩展名相对导入，先 esbuild 打包再运行。
 */
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";

const outfile = "scripts/.tmp-import-logic.mjs";

await build({
  entryPoints: ["scripts/test-import-logic.mts"],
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
