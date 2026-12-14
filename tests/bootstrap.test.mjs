import { test } from "node:test";
import assert from "node:assert/strict";
const listeners = new Map(), once = new Map();
globalThis.Hooks = { on: (name, fn) => listeners.set(name, fn), once: (name, fn) => once.set(name, fn) };
globalThis.foundry = { applications: { api: { ApplicationV2: class {
  async render() { this.rendered = true; this.renders = (this.renders ?? 0) + 1; return this; }
  bringToFront() {}
} } } };
globalThis.game = { ready: false, user: { isGM: true }, system: { id: "wfrp4e" }, i18n: { lang: "ru" }, modules: new Map([["wfrp4e-wardrobe", {}]]) };
const module = await import("../scripts/module.js");
test("token control is registered before ready, when Foundry initializes its canvas", () => {
  const callback = listeners.get("getSceneControlButtons");
  assert.equal(typeof callback, "function");
  const controls = { tokens: { tools: {} } };
  callback(controls);
  assert.equal(controls.tokens.tools.wwWardrobe.button, true);
  assert.equal(controls.tokens.tools.wwWardrobe.title, "Экипировка и броня");
});
test("player token controls and GM API do not expose the armour app", async () => {
  game.user.isGM = false;
  const warnings = [];
  globalThis.ui = { notifications: { warn: message => warnings.push(message) } };
  try {
    const controls = { tokens: { tools: {} } };
    listeners.get("getSceneControlButtons")(controls);
    assert.equal(controls.tokens.tools.wwWardrobe, undefined);
    await module.open();
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /только мастеру/);
  } finally { game.user.isGM = true; }
});
test("public API is exposed at init without touching actors", () => {
  once.get("init")();
  assert.equal(typeof game.wfrp4eWardrobe.open, "function");
  assert.deepEqual(game.modules.get("wfrp4e-wardrobe").api, game.wfrp4eWardrobe);
});
test("world Actor folder edits refresh the GM browser while journal and compendium folders do not", async () => {
  const actor = { id: "a", uuid: "Actor.a", type: "character", name: "A", isOwner: true, items: [], flags: {} };
  game.actors = { contents: [actor] };
  globalThis.document = { querySelector: () => ({}) };
  module.activate();
  const app = await module.open(actor), before = app.renders;
  for (const hook of ["createFolder", "updateFolder", "deleteFolder"]) {
    listeners.get(hook)({ type: "JournalEntry" });
    listeners.get(hook)({ type: "Actor", pack: "some.pack" });
  }
  assert.equal(app.renders, before);
  for (const hook of ["createFolder", "updateFolder", "deleteFolder"]) await listeners.get(hook)({ type: "Actor" });
  assert.equal(app.renders, before + 3);
});
