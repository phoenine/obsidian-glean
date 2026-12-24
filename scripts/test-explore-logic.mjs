/**
 * 打包并运行 P1 聚合浏览纯逻辑测试：
 * 源码模块使用与插件一致的无扩展名相对导入，因此先用 esbuild 打包，
 * 再交给 Node 执行（与 test-pipeline.mjs 相同的测试运行方式）。
 */
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";

const outfile = "scripts/.tmp-explore-logic.mjs";

await build({
  entryPoints: ["scripts/test-explore-logic.mts"],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node18",
  outfile,
  logLevel: "warning"
});

try {
  execFileSync(process.execPath, [outfile], { stdio: "inherit" });
} finally {
  rmSync(outfile, { force: true });
}
