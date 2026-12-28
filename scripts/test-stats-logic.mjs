/**
 * 打包并运行 P2 读书统计纯逻辑测试：
 * 源码模块使用与插件一致的无扩展名相对导入，因此先用 esbuild 打包，
 * 再交给 Node 执行（与 test-explore-logic.mjs 相同的测试运行方式）。
 */
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";

const outfile = "scripts/.tmp-stats-logic.mjs";

await build({
  entryPoints: ["scripts/test-stats-logic.mts"],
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
