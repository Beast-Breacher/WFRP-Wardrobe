import { test } from "node:test";
import assert from "node:assert/strict";
const listeners = new Map(), once = new Map();
globalThis.Hooks = { on: (name, fn) => listeners.set(name, fn), once: (name, fn) => once.set(name, fn) };
globalThis.foundry = { applications: { api: { ApplicationV2: class {} } } };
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
