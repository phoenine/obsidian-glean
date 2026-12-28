import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

const packageJson = JSON.parse(await readFile("package.json", "utf8"));
const packageLock = JSON.parse(await readFile("package-lock.json", "utf8"));
const manifest = JSON.parse(await readFile("manifest.json", "utf8"));
const versions = JSON.parse(await readFile("versions.json", "utf8"));
let releaseTag = null;
let zipPath = null;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--zip") {
    zipPath = args[++i] ?? null;
    assert(Boolean(zipPath), "--zip requires a path");
  } else if (arg.startsWith("--zip=")) {
    zipPath = arg.slice("--zip=".length);
    assert(Boolean(zipPath), "--zip requires a path");
  } else if (!arg.startsWith("-")) {
    releaseTag = arg;
  } else {
    throw new Error(`Unknown release check argument: ${arg}`);
  }
}
const version = manifest.version;

assert(/^\d+\.\d+\.\d+$/.test(version), `manifest version must be semantic (x.y.z), received: ${version}`);
assert(packageJson.version === version, `package.json ${packageJson.version} does not match manifest.json ${version}`);
assert(
  packageLock.version === version,
  `package-lock.json ${packageLock.version} does not match manifest.json ${version}`,
);
assert(
  packageLock.packages?.[""]?.version === version,
  `package-lock.json packages[""].version ${packageLock.packages?.[""]?.version} does not match manifest.json ${version}`,
);
assert(versions[version] === manifest.minAppVersion, `versions.json must map ${version} to ${manifest.minAppVersion}`);
if (releaseTag) {
  assert(releaseTag === version, `release tag ${releaseTag} does not match manifest version ${version}`);
}

assert(manifest.id === "zhaizhai", `manifest.json id must remain "zhaizhai", received: ${manifest.id}`);
assertBasicLatin(manifest.name, "manifest.json name");
assert(!/obsidian/i.test(manifest.name), "manifest.json name must not contain \"Obsidian\"");
// Brand-word check only applies to user-visible name/description; the technical plugin id stays "zhaizhai".
assert(
  !/zhai/i.test(manifest.name),
  "manifest.json name must not contain the legacy brand word \"zhai\" or \"zhaizhai\"",
);
assert(!/^this plugin/i.test(manifest.name.trim()), "manifest.json name must not call itself \"This plugin\"");
assertBasicLatin(manifest.description, "manifest.json description");
assert(
  manifest.description.length >= 10 && manifest.description.length <= 250,
  `manifest.json description must be 10-250 characters, received: ${manifest.description.length}`,
);
assert(
  !/^this plugin/i.test(manifest.description.trim()),
  "manifest.json description must not start with \"This plugin\"",
);
assert(!/obsidian/i.test(manifest.description), "manifest.json description must not contain \"Obsidian\"");
assert(
  !/zhai/i.test(manifest.description),
  "manifest.json description must not contain the legacy brand word \"zhai\" or \"zhaizhai\"",
);
assert(manifest.description.trim().endsWith("."), "manifest.json description must end with an ASCII period");
assertHttpUrl(manifest.authorUrl, "manifest.json authorUrl");

assert(
  packageJson.repository && typeof packageJson.repository === "object",
  "package.json repository is required",
);
assert(packageJson.repository.type === "git", "package.json repository.type must be \"git\"");
assertHttpUrl(packageJson.repository.url, "package.json repository.url");
assert(typeof packageJson.homepage === "string" && packageJson.homepage.trim(), "package.json homepage is required");
assertHttpUrl(packageJson.homepage, "package.json homepage");
const bugsUrl = typeof packageJson.bugs === "string" ? packageJson.bugs : packageJson.bugs?.url;
assert(typeof bugsUrl === "string" && bugsUrl.trim(), "package.json bugs URL is required");
assertHttpUrl(bugsUrl, "package.json bugs URL");

function normalizeLicenseText(text) {
  return text.replace(/\r\n/g, "\n").trim();
}

const yamlLicense = normalizeLicenseText(await readFile("node_modules/yaml/LICENSE", "utf8"));
assert(yamlLicense.includes("Copyright Eemeli Aro"), "yaml LICENSE missing copyright notice");
assert(/Permission to use, copy, modify/.test(yamlLicense), "yaml LICENSE missing ISC permission notice");
assert(/THE SOFTWARE IS PROVIDED "AS IS"/.test(yamlLicense), "yaml LICENSE missing warranty disclaimer");

let mainJs;
try {
  mainJs = await readFile("main.js", "utf8");
} catch {
  assert(false, "main.js is missing. Run npm run build before npm run release:check.");
}
assert(
  normalizeLicenseText(mainJs).includes(yamlLicense),
  "main.js must include the full yaml LICENSE notice (copyright + ISC permission). Run npm run build."
);

if (zipPath) {
  let zipMainJs;
  try {
    zipMainJs = execFileSync("unzip", ["-p", zipPath, "main.js"], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    assert(false, `Release ZIP ${zipPath} does not contain a readable main.js: ${detail}`);
  }
  assert(
    normalizeLicenseText(zipMainJs).includes(yamlLicense),
    `Release ZIP ${zipPath} main.js must include the full yaml LICENSE notice.`
  );
}

console.log(
  zipPath
    ? `Release metadata (manifest, package metadata, versions, bundled yaml license) valid for ${manifest.name} ${version} (main.js + ${zipPath}).`
    : `Release metadata (manifest, package metadata, versions, bundled yaml license) valid for ${manifest.name} ${version} (main.js).`
);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertBasicLatin(value, label) {
  assert(typeof value === "string" && value.length > 0, `${label} must be a non-empty string`);
  assert(/^[\x20-\x7E]+$/.test(value), `${label} must contain Basic Latin (printable ASCII) characters only`);
}

function assertHttpUrl(value, label) {
  assert(typeof value === "string" && value.trim() !== "", `${label} must be a non-empty URL`);
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    assert(false, `${label} must be a valid http(s) URL, received: ${value}`);
  }
  assert(
    parsed.protocol === "http:" || parsed.protocol === "https:",
    `${label} must use http:// or https://, received: ${value}`,
  );
}
