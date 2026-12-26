import { test } from "node:test";
import assert from "node:assert/strict";

// Exercise the real UI controller against Foundry's Document API boundary.
let generatedIds = 0;
globalThis.foundry = {
  applications: { api: { ApplicationV2: class {
    async render() { this.renders = (this.renders ?? 0) + 1; return this; }
  } } },
  utils: { randomID: () => `generated-${++generatedIds}` }
};
const notices = [];
globalThis.ui = { notifications: {
  info: message => notices.push({ level: "info", message }),
  error: message => notices.push({ level: "error", message })
} };
globalThis.game = { i18n: { lang: "ru" }, user: { isGM: false }, actors: { contents: [] }, settings: { get: () => true }, modules: new Map() };
const { EquipmentApp } = await import("../scripts/app.js");
const { ID, fingerprint, presetsOf } = await import("../scripts/model.js");

const item = (id, type, system = {}) => ({ id, type, name: id, img: `icons/${id}.webp`, system: structuredClone({
  equipped: { value: false }, location: { value: "" }, quantity: { value: 1 }, encumbrance: { value: 1, total: 1 },
  AP: {}, APdamage: {}, armorType: { value: "mail" }, properties: { qualities: {} }, ...system
}) });
const saved = (itemIds, { id = "travel", name = "Дорожный комплект", replace = true } = {}) => ({
  id, name, itemIds, itemNames: Object.fromEntries(itemIds.map(id => [id, id])), replace
});
const byId = (actor, id) => actor.items.find(item => item.id === id);
const code = expected => error => error.code === expected;

function fixture(presets = []) {
  notices.length = 0;
  generatedIds = 0;
  game.user.isGM = false;
  game.modules = new Map([[ID, {}]]);
  const actor = {
    uuid: "Actor.presets", name: "Персонаж", type: "character", isOwner: true, img: "icons/actor.webp",
    flags: { [ID]: { preferences: { containers: { armour: "bag", weapon: "bag", clothing: "bag" }, keep: ["shirt"], slots: { shirt: "body" } }, presets: structuredClone(presets), other: "retain" }, anotherModule: { retain: true } },
    system: { settings: { equipPoints: 2 }, status: {} },
    items: [
      item("bag", "container", { carries: { value: 100 } }),
      item("pouch", "container", { carries: { value: 10 }, location: { value: "bag" } }),
      item("old", "armour", { equipped: { value: true }, AP: { body: 2 } }),
      item("mail", "armour", { location: { value: "pouch" }, AP: { body: 2 }, APdamage: { body: 1 } }),
      item("sword", "weapon", { equipped: { value: true }, offhand: { value: false } }),
      item("shield", "weapon", { location: { value: "bag" }, offhand: { value: false }, properties: { qualities: { shield: { value: 2 } } } }),
      item("shirt", "trapping", { equipped: { value: true }, trappingType: { value: "clothingAccessories" } })
    ],
    flagCalls: [], documentCalls: [],
    async setFlag(scope, key, value) {
      this.flagCalls.push({ scope, key, value: structuredClone(value) });
      (this.flags[scope] ??= {})[key] = structuredClone(value);
    },
    async updateEmbeddedDocuments(kind, updates) {
      this.documentCalls.push({ kind, updates: structuredClone(updates) });
      return updates.map(update => {
        const document = byId(this, update._id);
        assert.ok(document, "the controller must update an existing embedded Item");
        for (const [path, value] of Object.entries(update)) {
          if (path === "_id") continue;
          const keys = path.split(".");
          let object = document;
          for (const key of keys.slice(0, -1)) object = object[key] ??= {};
          object[keys.at(-1)] = value;
        }
        // WFRP resets the secondary-hand flag when equip state changes.
        if (document.type === "weapon" && "system.equipped.value" in update) document.system.offhand.value = false;
        return document;
      });
    }
  };
  game.actors.contents = [actor];
  const controls = [{ disabled: false }, { disabled: true }];
  const app = new EquipmentApp(actor);
  app.element = { setAttribute() {}, querySelectorAll: selector => selector.startsWith(".ww-root button") ? controls : [], querySelector: () => null };
  app.rendered = true;
  app.close = async () => { app.closes = (app.closes ?? 0) + 1; app.rendered = false; };
  return { actor, app, controls };
}

test("saving a new preset, updating it and deleting it preserves preferences, draft selection and a fresh snapshot", async () => {
  const other = saved(["shirt"], { id: "other", name: "Обычная одежда" });
  const { actor, app, controls } = fixture([other]);
  const preferences = structuredClone(actor.flags[ID].preferences), inventory = structuredClone(actor.items);
  await app.start("remove");
  app.selection = new Set(["old", "sword"]);
  app.presetName = "  Походный комплект  ";
  app.autoReplace = false; // This hidden equip-only option does not change a new removal preset's default.
  app.query = "меч"; app.filterCategory = "weapon";
  const originalSnapshot = app.snapshot;
  await app.action("preset-save");
  const id = app.presetId;
  assert.equal(id, "generated-1");
  assert.equal(app.presetName, "Походный комплект");
  assert.deepEqual(actor.flagCalls[0], { scope: ID, key: "presets", value: [other, saved(["old", "sword"], { id, name: "Походный комплект" })] });
  assert.deepEqual([...app.selection], ["old", "sword"]);
  assert.notEqual(app.snapshot, originalSnapshot);
  assert.equal(app.snapshot, fingerprint(actor));
  assert.doesNotThrow(() => app.assertFresh());

  app.selection = new Set(["sword"]); app.presetName = "Ночной комплект"; app.autoReplace = true;
  await app.action("preset-save");
  assert.equal(generatedIds, 1, "updating an existing preset must keep its ID");
  assert.deepEqual(presetsOf(actor), [other, saved(["sword"], { id, name: "Ночной комплект" })]);
  assert.deepEqual([...app.selection], ["sword"]);
  assert.equal(app.snapshot, fingerprint(actor));

  await app.action("preset-delete");
  assert.deepEqual(presetsOf(actor), [other]);
  assert.equal(app.presetId, ""); assert.equal(app.presetName, "");
  assert.deepEqual([...app.selection], ["sword"]);
  assert.equal(app.query, "меч"); assert.equal(app.filterCategory, "weapon");
  assert.deepEqual(actor.flags[ID].preferences, preferences);
  assert.deepEqual(actor.items, inventory);
  assert.equal(actor.flags[ID].other, "retain");
  assert.deepEqual(actor.flags.anotherModule, { retain: true });
  assert.equal(actor.documentCalls.length, 0);
  assert.equal(app.pending, false); assert.equal(app.stale, false);
  assert.deepEqual(controls.map(c => c.disabled), [false, true]);
  assert.equal(app.snapshot, fingerprint(actor));
  assert.doesNotThrow(() => app.assertFresh());
  assert.equal(notices.filter(n => n.level === "info").length, 3);
});

test("macro fallback stores presets in its own world flag without overwriting storage preferences", async () => {
  const { actor, app } = fixture();
  game.modules.clear();
  delete actor.flags[ID].presets;
  actor.flags.world = { wfrp4eWardrobe: { keep: ["shirt"] }, unrelated: "retain" };
  const preferences = structuredClone(actor.flags[ID].preferences), worldPreferences = structuredClone(actor.flags.world.wfrp4eWardrobe);
  await app.start("remove");
  app.selection.add("old"); app.presetName = "Макрос";
  await app.action("preset-save");
  assert.equal(actor.flagCalls[0].scope, "world");
  assert.equal(actor.flagCalls[0].key, "wfrp4eWardrobePresets");
  assert.deepEqual(presetsOf(actor).map(p => p.itemIds), [["old"]]);
  assert.deepEqual(actor.flags[ID].preferences, preferences);
  assert.deepEqual(actor.flags.world.wfrp4eWardrobe, worldPreferences);
  assert.equal(actor.flags.world.unrelated, "retain");
  assert.doesNotThrow(() => app.assertFresh());
});

test("every preset action rejects stale inventory and revoked actor ownership before writing", async () => {
  for (const reason of ["stale", "notOwner"]) {
    for (const action of ["preset-save", "preset-delete", "preset-load", "preset-apply"]) {
      const { actor, app } = fixture([saved(["old"])]);
      await app.start("remove");
      app.presetId = "travel"; app.presetName = "Обновлённый комплект"; app.selection.add("old");
      if (reason === "stale") byId(actor, "old").system.APdamage.body = 1;
      else actor.isOwner = false;
      const before = fingerprint(actor);
      await assert.rejects(app.action(action), code(reason), `${action}: ${reason}`);
      assert.equal(fingerprint(actor), before);
      assert.equal(actor.flagCalls.length, 0); assert.equal(actor.documentCalls.length, 0);
      assert.deepEqual([...app.selection], ["old"]);
      assert.equal(app.closes, undefined); assert.equal(app.pending, false);
    }
  }
});

test("choosing a preset restores its replacement option without changing draft selection, then loading selects contextual gear", async () => {
  const { actor, app } = fixture([saved(["sword", "shield", "mail"]), saved(["mail"], { id: "stealth", name: "Ночной комплект", replace: false })]);
  await app.start("equip");
  app.selection.add("shirt");
  await app.changed({ target: { value: "stealth", matches: selector => selector === "[data-ww-preset]" } });
  assert.equal(app.autoReplace, false);
  await app.changed({ target: { value: "travel", matches: selector => selector === "[data-ww-preset]" } });
  assert.equal(app.presetId, "travel"); assert.equal(app.presetName, "Дорожный комплект");
  assert.equal(app.autoReplace, true);
  assert.deepEqual([...app.selection], ["shirt"], "selecting the dropdown must not discard an in-progress manual selection");

  app.query = "меч"; app.filterCategory = "weapon";
  app.manualRemovals.set("shirt", true);
  await app.action("preset-load");
  assert.deepEqual([...app.selection].sort(), ["mail", "shield"]);
  assert.deepEqual([...app.removals], ["old"], "the already worn sword is a preset member and must not be replaced by its shield");
  assert.equal(app.autoReplace, true);
  assert.equal(app.query, ""); assert.equal(app.filterCategory, "");
  assert.equal(app.manualRemovals.has("shirt"), false);
  assert.equal(actor.flagCalls.length, 0); assert.equal(actor.documentCalls.length, 0);

  await app.start("remove");
  await app.action("preset-load");
  assert.deepEqual([...app.selection], ["sword"]);
  assert.equal(actor.flagCalls.length, 0); assert.equal(actor.documentCalls.length, 0);
});

test("saving from the removal view preserves an existing preset's hidden replacement preference", async () => {
  const { actor, app } = fixture([saved(["sword", "mail"], { replace: false })]);
  await app.start("remove"); app.presetId = "travel"; app.presetName = "Ночное снаряжение";
  await app.action("preset-load");
  app.autoReplace = true;
  await app.action("preset-save");
  assert.equal(presetsOf(actor)[0].replace, false);
  assert.deepEqual(presetsOf(actor)[0].itemIds.toSorted(), ["mail", "sword"]);
  assert.equal(actor.documentCalls.length, 0);
});

test("silent flag write rejection cannot report a successful preset save or delete", async () => {
  for (const action of ["preset-save", "preset-delete"]) {
    const { actor, app, controls } = fixture([saved(["old"])]);
    await app.start("remove");
    app.presetId = "travel"; app.presetName = "Изменённое название"; app.selection.add("sword");
    const before = structuredClone(actor.flags), snapshot = app.snapshot;
    actor.setFlag = async (scope, key, value) => { actor.flagCalls.push({ scope, key, value: structuredClone(value) }); };
    await assert.rejects(app.action(action), code("updateRejected"));
    assert.deepEqual(actor.flags, before);
    assert.equal(actor.flagCalls.length, 1); assert.equal(actor.documentCalls.length, 0);
    assert.equal(notices.length, 0); assert.equal(app.closes, undefined); assert.equal(app.pending, false);
    assert.equal(app.presetId, "travel"); assert.equal(app.snapshot, snapshot);
    assert.deepEqual([...app.selection], ["sword"]);
    assert.deepEqual(controls.map(c => c.disabled), [false, true]);
    assert.doesNotThrow(() => app.assertFresh());
  }
});

test("re-saving a mixed worn/stored preset retains members absent from each mode's checkbox list", async () => {
  for (const mode of ["equip", "remove"]) {
    const { actor, app } = fixture([saved(["sword", "shield", "mail"])]);
    await app.start(mode); app.presetId = "travel"; app.presetName = "Дорожный комплект";
    await app.action("preset-load");
    const contextualSelection = [...app.selection];
    await app.action("preset-save");
    assert.deepEqual(presetsOf(actor)[0].itemIds.toSorted(), ["mail", "shield", "sword"], `${mode}: retain members that cannot be selected here`);
    assert.deepEqual([...app.selection], contextualSelection);
    assert.doesNotThrow(() => app.assertFresh());

    const removed = mode === "equip" ? "shield" : "sword";
    app.selection.delete(removed);
    await app.action("preset-save");
    assert.deepEqual(presetsOf(actor)[0].itemIds.toSorted(), ["mail", "shield", "sword"].filter(id => id !== removed), `${mode}: a deliberately unchecked visible member must still be removed`);
    assert.equal(actor.documentCalls.length, 0);
  }
});

test("loading a preset with a missing item fails without partially replacing the current selection", async () => {
  const { actor, app } = fixture([saved(["mail", "deleted"])]);
  await app.start("equip"); app.presetId = "travel";
  app.selection.add("shield"); app.query = "щит";
  await assert.rejects(app.action("preset-load"), code("presetMissingItems"));
  assert.deepEqual([...app.selection], ["shield"]); assert.equal(app.query, "щит");
  assert.equal(actor.flagCalls.length, 0); assert.equal(actor.documentCalls.length, 0);
});

test("one-click equip uses embedded Item updates, protects worn members and closes without a review", async () => {
  const { actor, app, controls } = fixture([saved(["sword", "shield", "mail"])]);
  const beforeCount = actor.items.length, damage = structuredClone(byId(actor, "mail").system.APdamage);
  await app.start("equip"); app.presetId = "travel";
  // Direct apply must use the chosen preset rather than unrelated draft checkboxes.
  app.selection.add("shirt"); app.manualRemovals.set("sword", true);
  const renders = app.renders;
  await app.action("preset-apply");
  assert.deepEqual(actor.documentCalls, [
    { kind: "Item", updates: [{ _id: "old", "system.equipped.value": false, "system.location.value": "bag" }] },
    { kind: "Item", updates: [{ _id: "shield", "system.equipped.value": true, "system.location.value": "" }] },
    { kind: "Item", updates: [{ _id: "mail", "system.equipped.value": true, "system.location.value": "" }] },
    { kind: "Item", updates: [{ _id: "shield", "system.offhand.value": true }] }
  ]);
  assert.equal(byId(actor, "sword").system.equipped.value, true);
  assert.equal(byId(actor, "shirt").system.equipped.value, true);
  assert.deepEqual(byId(actor, "mail").system.APdamage, damage);
  assert.equal(actor.items.length, beforeCount); assert.equal(actor.flagCalls.length, 0);
  assert.equal(app.closes, 1); assert.equal(app.rendered, false);
  assert.equal(app.view, "equip"); assert.equal(app.plan, null); assert.equal(app.renders, renders);
  assert.equal(app.pending, false); assert.deepEqual(controls.map(c => c.disabled), [false, true]);
  assert.equal(notices.length, 1); assert.equal(notices[0].level, "info");
});

test("one-click remove moves only worn preset members to their configured storage and closes", async () => {
  const { actor, app } = fixture([saved(["mail", "old", "sword"])]);
  await app.start("remove"); app.presetId = "travel";
  await app.action("preset-apply");
  assert.deepEqual(actor.documentCalls, [
    { kind: "Item", updates: [{ _id: "old", "system.equipped.value": false, "system.location.value": "bag" }] },
    { kind: "Item", updates: [{ _id: "sword", "system.equipped.value": false, "system.location.value": "bag" }] }
  ]);
  assert.equal(byId(actor, "mail").system.location.value, "pouch", "already stored members are left where they are");
  assert.equal(byId(actor, "shirt").system.equipped.value, true);
  assert.equal(app.closes, 1); assert.equal(actor.flagCalls.length, 0);
});

test("applying an already equipped or already removed preset is a read-only no-op", async () => {
  for (const [mode, ids] of [["equip", ["old", "sword"]], ["remove", ["mail", "shield"]]]) {
    const { actor, app } = fixture([saved(ids)]);
    await app.start(mode); app.presetId = "travel"; app.selection.add("shirt");
    const before = fingerprint(actor), renders = app.renders, snapshot = app.snapshot;
    await app.action("preset-apply");
    assert.equal(fingerprint(actor), before); assert.equal(app.snapshot, snapshot);
    assert.equal(actor.documentCalls.length, 0); assert.equal(actor.flagCalls.length, 0);
    assert.equal(app.closes, undefined); assert.equal(app.rendered, true); assert.equal(app.renders, renders);
    assert.deepEqual([...app.selection], ["shirt"]); assert.equal(app.pending, false);
    assert.equal(notices.length, 1); assert.equal(notices[0].level, "info");
  }
});

test("preset names and IDs are escaped in the selector and name editor", async () => {
  const name = '<svg onload="alert(1)"> & \'комплект\'', id = 'set" autofocus onfocus="alert(1)';
  const { app } = fixture([saved(["old"], { name, id })]);
  await app.start("remove"); app.presetId = id; app.presetName = name;
  const html = app.presetsHTML();
  assert.ok(!html.includes(name)); assert.ok(!html.includes(id));
  assert.ok(html.includes('&lt;svg onload=&quot;alert(1)&quot;&gt; &amp; &#39;комплект&#39;'));
  assert.ok(html.includes('value="set&quot; autofocus onfocus=&quot;alert(1)" selected'));
  assert.ok(html.includes('value="&lt;svg onload=&quot;alert(1)&quot;&gt; &amp; &#39;комплект&#39;"'));
  assert.ok(!/<svg\b|<[^>]+\sonfocus="/.test(html));
});
