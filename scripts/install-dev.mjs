import { constants, copyFile, mkdir, readFile, writeFile, access } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const repoRoot = process.cwd();
const vaultRoot = process.env.ZHAIZHAI_VAULT || "/Users/phoenine/Documents/KnowledgeOS";
const obsidianDir = path.join(vaultRoot, ".obsidian");
const pluginsDir = path.join(obsidianDir, "plugins");
const communityPluginsPath = path.join(obsidianDir, "community-plugins.json");

const manifestPath = path.join(repoRoot, "manifest.json");
const mainPath = path.join(repoRoot, "main.js");
const stylesPath = path.join(repoRoot, "styles.css");
const pluginId = await readPluginId(manifestPath);
const targetDir = path.join(pluginsDir, pluginId);
const dryRun = process.argv.includes("--dry-run");

await assertReadable(mainPath, "Build output main.js is missing. Run npm run build first.");
await assertReadable(manifestPath, "manifest.json is missing.");
await assertReadable(stylesPath, "styles.css is missing.");
await assertReadable(communityPluginsPath, "community-plugins.json is missing. Refusing to install without checking plugin enablement.");

const enabledPlugins = await readCommunityPlugins(communityPluginsPath);
if (enabledPlugins.includes(pluginId) && process.env.ZHAIZHAI_ALLOW_ENABLED_INSTALL !== "1") {
  throw new Error(
    `Plugin "${pluginId}" is already enabled in community-plugins.json. ` +
    "Disable it in Obsidian first, or rerun with ZHAIZHAI_ALLOW_ENABLED_INSTALL=1 if you intentionally want to overwrite an enabled dev plugin."
  );
}

const files = [
  ["main.js", mainPath, path.join(targetDir, "main.js")],
  ["manifest.json", manifestPath, path.join(targetDir, "manifest.json")],
  ["styles.css", stylesPath, path.join(targetDir, "styles.css")]
];

if (dryRun) {
  console.log(`[dry-run] Vault: ${vaultRoot}`);
  console.log(`[dry-run] Target: ${targetDir}`);
  for (const [name, source, target] of files) {
    console.log(`[dry-run] copy ${name}: ${source} -> ${target}`);
  }
  console.log(`[dry-run] community-plugins.json checked. "${pluginId}" will not be enabled automatically.`);
  console.log(`[dry-run] To enable: add "${pluginId}" to ${communityPluginsPath} and restart Obsidian.`);
  process.exit(0);
}

await mkdir(targetDir, { recursive: true });
for (const [, source, target] of files) {
  await copyFile(source, target);
}

console.log(`Installed 拾墨 Glean dev build to ${targetDir}`);
console.log("Copied: main.js, manifest.json, styles.css");
console.log(`Checked community-plugins.json. "${pluginId}" was not enabled automatically.`);
console.log(`To enable: add "${pluginId}" to ${communityPluginsPath} and restart Obsidian.`);

async function readPluginId(filePath) {
  const raw = await readFile(filePath, "utf8");
  const manifest = JSON.parse(raw);
  if (!manifest || typeof manifest.id !== "string" || !manifest.id.trim()) {
    throw new Error("manifest.json must contain a non-empty id.");
  }
  return manifest.id.trim();
}

async function readCommunityPlugins(filePath) {
  const raw = await readFile(filePath, "utf8");
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
    throw new Error("community-plugins.json must be a JSON array of plugin ids.");
  }
  return parsed;
}

async function assertReadable(filePath, message) {
  try {
    await access(filePath, constants.R_OK);
  } catch {
    throw new Error(message);
  }
}
