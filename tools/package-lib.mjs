import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { createHash } from "node:crypto";

export const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export function parseRepository(value) {
  if (!value) return null;
  const repo = value.replace(/^https:\/\/github\.com\//, "").replace(/\/$/, "").replace(/\.git$/, "");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || repo.split("/").some(part => part === "." || part === "..")) throw new Error("Use --repo owner/repository (or its GitHub URL).");
  return repo;
}
export function releaseManifest(source, { repository, tag } = {}) {
  const manifest = structuredClone(source);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(manifest.id)) throw new Error("Invalid module ID");
  if (!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(manifest.version)) throw new Error("Invalid module version");
  if (tag && tag !== `v${manifest.version}`) throw new Error(`Tag ${tag} must match v${manifest.version}`);
  const repo = parseRepository(repository);
  if (repo) {
    const base = `https://github.com/${repo}`;
    Object.assign(manifest, { url: base, manifest: `${base}/releases/latest/download/module.json`,
      download: `${base}/releases/download/v${manifest.version}/${manifest.id}.zip`,
      readme: `${base}/blob/HEAD/README.md`, changelog: `${base}/blob/HEAD/CHANGELOG.md`, bugs: `${base}/issues` });
  }
  return manifest;
}
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  return (crc ^ 0xffffffff) >>> 0;
}
export function zipFiles(files) {
  const entries = [], central = [], seen = new Set();
  let offset = 0;
  for (const [name, input] of files) {
    if (name.startsWith("/") || name.includes("\\") || name.split("/").some(p => p === ".." || p === ".") || seen.has(name)) throw new Error(`Unsafe or duplicate ZIP path: ${name}`);
    seen.add(name);
    const bytes = Buffer.from(input), filename = Buffer.from(name), compressed = deflateRawSync(bytes), crc = crc32(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(8, 8); local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(filename.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50); record.writeUInt16LE(20, 4); record.writeUInt16LE(20, 6); record.writeUInt16LE(0x800, 8); record.writeUInt16LE(8, 10); record.writeUInt16LE(33, 14);
    record.writeUInt32LE(crc, 16); record.writeUInt32LE(compressed.length, 20); record.writeUInt32LE(bytes.length, 24); record.writeUInt16LE(filename.length, 28); record.writeUInt32LE(offset, 42);
    entries.push(local, filename, compressed); central.push(record, filename);
    offset += local.length + filename.length + compressed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...entries, directory, end]);
}
async function collect(directory, prefix) {
  const files = [];
  const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const path = join(directory, entry.name), name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await collect(path, name));
    else if (entry.isFile()) files.push([name, await readFile(path)]);
  }
  return files;
}
export async function buildRelease({ repository, tag, output = join(projectRoot, "dist"), sourceArchive = false } = {}) {
  const source = JSON.parse(await readFile(join(projectRoot, "module.json"), "utf8"));
  const pkg = JSON.parse(await readFile(join(projectRoot, "package.json"), "utf8"));
  if (pkg.version !== source.version) throw new Error("package.json and module.json versions must match");
  repository ??= source.url;
  const manifest = releaseManifest(source, { repository, tag });
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
  const files = [["module.json", manifestBytes]];
  for (const name of ["scripts", "styles", "macros"]) files.push(...await collect(join(projectRoot, name), name));
  for (const name of ["README.md", "GITHUB-SETUP.md", "TESTING.md", "CHANGELOG.md", "LICENSE"]) files.push([name, await readFile(join(projectRoot, name))]);
  const macro = { name: "Экипировка и броня", type: "script", img: "icons/equipment/chest/breastplate-collared-steel.webp",
    command: await readFile(join(projectRoot, "macros/open.js"), "utf8"), flags: { world: { wfrp4eWardrobeLauncher: true } } };
  files.push(["macros/fvtt-Macro-wardrobe.json", Buffer.from(JSON.stringify(macro, null, 2) + "\n")]);
  const zip = zipFiles(files);
  await mkdir(output, { recursive: true });
  const target = join(output, manifest.id);
  for (const [name, bytes] of files) {
    const destination = join(target, name);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, bytes);
  }
  await writeFile(join(output, "module.json"), manifestBytes);
  await writeFile(join(output, `${manifest.id}.zip`), zip);
  const sums = [["module.json", manifestBytes], [`${manifest.id}.zip`, zip]].map(([name, bytes]) => `${createHash("sha256").update(bytes).digest("hex")}  ${name}`).join("\n") + "\n";
  await writeFile(join(output, "SHA256SUMS"), sums);
  const install = manifest.manifest ? `Install manifest: ${manifest.manifest}` : "Local build. Pass --repo owner/repository to generate public installation URLs.";
  await writeFile(join(output, "release-notes.md"), `WFRP4e — Armour & Wardrobe ${manifest.version}\n\n${install}\n\nFoundry 14.369 / WFRP 10.1.2. See CHANGELOG.md and TESTING.md for changes and validation.\n`);
  if (sourceArchive) {
    const sourceFiles = [];
    for (const name of [".github", "scripts", "styles", "macros", "tools", "tests", "artwork"]) sourceFiles.push(...await collect(join(projectRoot, name), `wfrp4e-wardrobe/${name}`));
    for (const name of [".gitignore", ".gitattributes", ".editorconfig", "module.json", "package.json", "README.md", "GITHUB-SETUP.md", "TESTING.md", "CHANGELOG.md", "LICENSE"]) sourceFiles.push([`wfrp4e-wardrobe/${name}`, await readFile(join(projectRoot, name))]);
    await writeFile(join(output, `${manifest.id}-source.zip`), zipFiles(sourceFiles));
  }
  return { version: manifest.version, repository: parseRepository(repository), output: resolve(output), files: files.length, manifest: manifest.manifest ?? null, download: manifest.download ?? null };
}
