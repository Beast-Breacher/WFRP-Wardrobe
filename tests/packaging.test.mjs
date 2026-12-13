import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { inflateRawSync } from "node:zlib";
import { createHash } from "node:crypto";
import { buildRelease, releaseManifest, parseRepository, zipFiles, crc32, projectRoot } from "../tools/package-lib.mjs";

const source = JSON.parse(await readFile(join(projectRoot, "module.json"), "utf8"));
function unzipLocalRecords(bytes) {
  const files = new Map();
  let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    const method = bytes.readUInt16LE(offset + 8), crc = bytes.readUInt32LE(offset + 14);
    const length = bytes.readUInt32LE(offset + 18), nameLength = bytes.readUInt16LE(offset + 26), extraLength = bytes.readUInt16LE(offset + 28);
    const name = bytes.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
    const start = offset + 30 + nameLength + extraLength;
    assert.equal(method, 8);
    const content = inflateRawSync(bytes.subarray(start, start + length));
    assert.equal(crc32(content), crc, `CRC: ${name}`);
    files.set(name, content); offset = start + length;
  }
  assert.equal(bytes.readUInt32LE(offset), 0x02014b50);
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50);
  assert.equal(bytes.readUInt16LE(end + 10), files.size);
  return files;
}
test("release manifest pins ZIP to its version while updates use the latest manifest", () => {
  const manifest = releaseManifest(source, { repository: "example/wardrobe", tag: `v${source.version}` });
  assert.equal(manifest.manifest, "https://github.com/example/wardrobe/releases/latest/download/module.json");
  assert.equal(manifest.download, `https://github.com/example/wardrobe/releases/download/v${source.version}/wfrp4e-wardrobe.zip`);
  assert.equal(source.manifest, "https://github.com/Beast-Breacher/WFRP-Wardrobe/releases/latest/download/module.json");
  assert.throws(() => releaseManifest(source, { repository: "example/wardrobe", tag: "v999.0.0" }), /must match/);
});
test("repository validation accepts canonical names and refuses paths or non-GitHub URLs", () => {
  assert.equal(parseRepository("https://github.com/example/wardrobe.git"), "example/wardrobe");
  for (const invalid of ["../wardrobe", "one/two/three", "https://evil.test/owner/repo", "owner/repo?token=secret"]) assert.throws(() => parseRepository(invalid));
  for (const path of ["../file", "/absolute", "foo\\bar"]) assert.throws(() => zipFiles([[path, "x"]]));
});
test("install ZIP has a root manifest, matching assets and no source-only files; source ZIP has workflows", async () => {
  const output = await mkdtemp(join(tmpdir(), "wfrp-wardrobe-package-"));
  try {
    await buildRelease({ repository: "example/wardrobe", output, sourceArchive: true });
    const zip = await readFile(join(output, "wfrp4e-wardrobe.zip"));
    const files = unzipLocalRecords(zip);
    assert.ok(files.has("module.json"));
    const manifest = JSON.parse(files.get("module.json"));
    for (const path of [...manifest.esmodules, ...manifest.styles, manifest.license]) assert.ok(files.has(path), path);
    assert.deepEqual(files.get("module.json"), await readFile(join(output, "module.json")));
    assert.ok([...files.keys()].every(name => !/^(?:tests|tools|\.git|node_modules)\//.test(name)));
    const macro = JSON.parse(files.get("macros/fvtt-Macro-wardrobe.json"));
    assert.match(macro.command, /foundry\.utils\.getRoute/);
    assert.ok(!macro.command.includes('import("./modules/'));
    const sources = unzipLocalRecords(await readFile(join(output, "wfrp4e-wardrobe-source.zip")));
    assert.ok(sources.has("wfrp4e-wardrobe/.github/workflows/release.yml"));
    assert.ok(sources.has("wfrp4e-wardrobe/tools/live-check.js"));
    assert.ok(![...sources.keys()].some(name => /\/(dist|node_modules|\.git)\//.test(name)));
    const sums = await readFile(join(output, "SHA256SUMS"), "utf8");
    assert.ok(sums.includes(createHash("sha256").update(zip).digest("hex")));
  } finally {
    const temporaryRoot = resolve(tmpdir()) + sep + "wfrp-wardrobe-package-";
    if (!resolve(output).startsWith(temporaryRoot)) throw new Error("Unexpected temporary build path");
    await rm(output, { recursive: true, force: true });
  }
});
