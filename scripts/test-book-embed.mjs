/**
 * 打包并运行 Item 74 卡片块（zhaizhai-book）与三态设置测试：
 * "obsidian" alias 到 mock，并注入极简 DOM mock，无需无头浏览器。
 */
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";

const outfile = "scripts/.tmp-book-embed.mjs";

await build({
  entryPoints: ["scripts/test-book-embed.mts"],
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
