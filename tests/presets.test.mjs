import { test } from "node:test";
import assert from "node:assert/strict";
import { ID, WardrobeError, presetsOf, presetUpdate, presetDelete, buildPresetPlan, executePlan, fingerprint } from "../scripts/model.js";

const item = (id, type = "weapon", system = {}) => ({ id, type, name: id, system: structuredClone({
  equipped: { value: false }, location: { value: "" }, quantity: { value: 1 },
  encumbrance: { value: 1, total: 1 }, properties: { qualities: {} }, ...system
}) });
const worn = { equipped: { value: true } };
function actor(items, preferences = {}) {
  return { uuid: "Actor.presets", type: "character", items, calls: [],
    flags: { [ID]: { preferences } }, system: { settings: { equipPoints: 2 } },
    async updateEmbeddedDocuments(kind, updates) {
      this.calls.push(structuredClone(updates));
      return updates.map(update => {
        const document = this.items.find(i => i.id === update._id);
        for (const [path, value] of Object.entries(update)) {
          if (path === "_id") continue;
          const keys = path.split(".");
          let target = document;
          for (const key of keys.slice(0, -1)) target = target[key] ??= {};
          target[keys.at(-1)] = value;
        }
        return document;
      });
    }
  };
}
function save(a, options) {
  a.flags[ID].presets = presetUpdate(a, { id: "travel", name: "Походный", itemIds: a.items.map(i => i.id), ...options });
  return a.flags[ID].presets[0];
}
const code = expected => error => error instanceof WardrobeError && error.code === expected;

test("preset upsert saves named snapshots without mutating flags and supports namespaced gear", () => {
  const a = actor([
    item("mail", "wfrp4e-archives3.armour", { tags: ["physical", "armour"] }),
    item("coat", "custom.trapping", { tags: new Set(["trapping"]), trappingType: { value: "clothingAccessories" } })
  ]);
  a.items[0].name = "Кольчуга";
  const saved = presetUpdate(a, { id: "set", name: "  Походный  ", itemIds: ["mail", "coat", "mail"] });
  assert.equal(a.flags[ID].presets, undefined);
  assert.deepEqual(saved, [{ id: "set", name: "Походный", itemIds: ["mail", "coat"], itemNames: { mail: "Кольчуга", coat: "coat" }, replace: true }]);
  a.flags[ID].presets = saved;
  a.items[0].name = "Новая кольчуга";
  const updated = presetUpdate(a, { id: "set", name: "Городской", itemIds: ["mail"], replace: false });
  assert.equal(updated.length, 1);
  assert.equal(updated[0].itemNames.mail, "Новая кольчуга");
  assert.equal(updated[0].replace, false);
  assert.equal(saved[0].name, "Походный");
  assert.equal(saved[0].itemNames.mail, "Кольчуга");
});

test("preset reads support legacy world flags and return independent data including missing IDs", () => {
  const a = actor([item("sword")]);
  const legacy = [{ id: "old", name: "Old", itemIds: ["sword", "deleted", "sword"], itemNames: { deleted: "Lost shield" }, replace: false }];
  a.flags.world = { wfrp4eWardrobePresets: legacy };
  const read = presetsOf(a);
  assert.deepEqual(read[0].itemIds, ["sword", "deleted"]);
  assert.equal(read[0].itemNames.deleted, "Lost shield");
  read[0].itemNames.deleted = "Changed";
  read[0].itemIds.push("other");
  assert.equal(legacy[0].itemNames.deleted, "Lost shield");
  assert.equal(legacy[0].itemIds.length, 3);
  a.flags[ID].presets = [];
  assert.deepEqual(presetsOf(a), []);
  assert.deepEqual(presetsOf({}), []);
});

test("preset names require 1–80 characters and are unique after trimming and case folding", () => {
  const a = actor([item("sword")]);
  save(a);
  for (const name of ["", "   ", "x".repeat(81), null]) {
    assert.throws(() => presetUpdate(a, { id: "new", name, itemIds: ["sword"] }), code("presetName"));
  }
  assert.throws(() => presetUpdate(a, { id: "other", name: " походный ", itemIds: ["sword"] }), code("presetNameExists"));
  assert.equal(presetUpdate(a, { id: "travel", name: "ПОХОДНЫЙ", itemIds: ["sword"] }).length, 1);
  assert.equal(presetUpdate(a, { id: "long", name: "x".repeat(80), itemIds: ["sword"] }).length, 2);
});

test("preset saves reject empty selections, non-gear, unknown IDs and invalid structures", () => {
  const a = actor([item("sword"), item("bag", "container"), item("skill", "skill")]);
  for (const itemIds of [["bag"], ["skill"], ["lost"]]) {
    assert.throws(() => presetUpdate(a, { id: "set", name: "Set", itemIds }), code("presetMissingItems"));
  }
  assert.throws(() => presetUpdate(a, { id: "set", name: "Set", itemIds: [] }), code("nothingSelected"));
  for (const value of [null, [], { name: "Set", itemIds: ["sword"] }, { id: "set", name: "Set", itemIds: "sword" },
    { id: "set", name: "Set", itemIds: [1] }, { id: "set", name: "Set", itemIds: ["sword"], replace: "false" }]) {
    assert.throws(() => presetUpdate(a, value), code("presetInvalid"));
  }
  assert.deepEqual(a.calls, []);
});

test("preset deletion returns a new list and deleted selections fail clearly", () => {
  const a = actor([item("sword")]);
  save(a);
  const removed = presetDelete(a, "travel");
  assert.deepEqual(removed, []);
  assert.equal(presetsOf(a).length, 1);
  a.flags[ID].presets = removed;
  assert.throws(() => buildPresetPlan(a, "travel", "equip"), code("presetMissing"));
  assert.throws(() => presetDelete(a, "travel"), code("presetMissing"));
  assert.throws(() => presetDelete(a, ""), code("presetInvalid"));
});

test("equipping a partial preset preserves every worn member while replacing other gear", async () => {
  const a = actor([
    item("sword", "weapon", worn), item("axe", "weapon", worn),
    item("shield", "custom.weapon", { tags: ["weapon"], properties: { qualities: { shield: { value: 2 } } } }),
    item("mail", "custom.armour", { tags: ["armour"], ...worn, armorType: { value: "mail" }, AP: { body: 2 } }),
    item("padding", "armour", { armorType: { value: "mail" }, AP: { body: 1 } })
  ]);
  save(a, { itemIds: ["sword", "shield", "mail", "padding"] });
  const plan = buildPresetPlan(a, "travel", "equip");
  assert.deepEqual(plan.changes.map(c => [c.id, c.equip]), [["axe", false], ["shield", true], ["padding", true]]);
  await executePlan(a, plan, { canEdit: true });
  assert.equal(a.items.find(i => i.id === "sword").system.equipped.value, true);
  assert.equal(a.items.find(i => i.id === "mail").system.equipped.value, true);
  assert.equal(a.items.find(i => i.id === "axe").system.equipped.value, false);
  assert.equal(a.items.find(i => i.id === "shield").system.offhand.value, true);
  assert.equal(buildPresetPlan(a, "travel", "equip"), null);
});

test("non-replacing presets preserve existing gear and unequipping removes only worn members, including kept clothing", async () => {
  const a = actor([
    item("sword", "weapon", worn), item("spare"),
    item("coat", "custom.clothes", { tags: ["trapping"], trappingType: { value: "clothingAccessories" }, ...worn }),
    item("boots", "trapping", { trappingType: { value: "clothingAccessories" } }),
    item("bag", "container", { carries: { value: 5 } })
  ], { keep: ["coat"], containers: { clothing: "bag" } });
  save(a, { itemIds: ["spare", "coat", "boots"], replace: false });
  const equip = buildPresetPlan(a, "travel", "equip");
  assert.deepEqual(equip.changes.map(c => [c.id, c.equip]), [["spare", true], ["boots", true]]);
  const remove = buildPresetPlan(a, "travel", "remove");
  assert.deepEqual(remove.changes.map(c => [c.id, c.equip, c.location]), [["coat", false, "bag"]]);
  await executePlan(a, remove, { canEdit: true });
  assert.equal(a.items[0].system.equipped.value, true);
  assert.equal(a.items[2].system.equipped.value, false);
  assert.equal(a.items[2].system.location.value, "bag");
  assert.equal(buildPresetPlan(a, "travel", "remove"), null);
});

test("missing inventory members reject both preset modes before updates and retain their saved names", () => {
  const a = actor([item("sword", "weapon", worn), item("shield")]);
  a.items[1].name = "Потерянный щит";
  save(a);
  a.items.pop();
  for (const mode of ["equip", "remove"]) {
    assert.throws(() => buildPresetPlan(a, "travel", mode), error => code("presetMissingItems")(error) && error.details.names === "Потерянный щит");
  }
  assert.deepEqual(presetsOf(a)[0].itemIds, ["sword", "shield"]);
  assert.deepEqual(a.calls, []);
  assert.equal(a.items[0].system.equipped.value, true);
});

test("invalid preset modes and malformed selections raise WardrobeError", () => {
  const a = actor([item("sword")]);
  save(a);
  for (const mode of ["unequip", "", undefined, null]) assert.throws(() => buildPresetPlan(a, "travel", mode), code("presetInvalid"));
  assert.throws(() => buildPresetPlan(a, null, "equip"), code("presetInvalid"));
  a.flags[ID].presets[0].itemIds = [];
  assert.throws(() => buildPresetPlan(a, "travel", "equip"), code("presetInvalid"));
});

test("preset weapon limit failures are atomic and the existing limit override is respected", async () => {
  const a = actor([item("sword", "weapon", worn), item("greatsword", "custom.weapon", { tags: ["weapon"], twohanded: { value: true } })]);
  save(a, { itemIds: ["greatsword"], replace: false });
  const before = structuredClone(a.items);
  assert.throws(() => buildPresetPlan(a, "travel", "equip"), code("weaponLimit"));
  assert.deepEqual(a.items, before);
  assert.deepEqual(a.calls, []);
  const plan = buildPresetPlan(a, "travel", "equip", { limitWeapons: false });
  await executePlan(a, plan, { canEdit: true, limitWeapons: false });
  assert.ok(a.items.every(i => i.system.equipped.value));
});

test("preset storage capacity failures block both removal and replacement before updates", () => {
  const a = actor([
    item("old", "armour", { ...worn, AP: { body: 2 }, armorType: { value: "mail" }, encumbrance: { value: 2, total: 1 } }),
    item("new", "armour", { AP: { body: 2 }, armorType: { value: "mail" } }),
    item("bag", "container", { carries: { value: 1 } })
  ], { containers: { armour: "bag" } });
  save(a, { itemIds: ["old"] });
  save(a, { id: "replacement", name: "Replacement", itemIds: ["new"] });
  const before = structuredClone(a.items);
  assert.throws(() => buildPresetPlan(a, "travel", "remove"), code("containerFull"));
  assert.throws(() => buildPresetPlan(a, "replacement", "equip"), code("containerFull"));
  assert.deepEqual(a.items, before);
  assert.deepEqual(a.calls, []);
});

test("preset changes invalidate pending plans and applying still requires edit permission", async () => {
  const a = actor([item("sword")]);
  save(a);
  const before = fingerprint(a), plan = buildPresetPlan(a, "travel", "equip");
  await assert.rejects(() => executePlan(a, plan), code("notOwner"));
  a.flags[ID].presets = presetUpdate(a, { id: "travel", name: "Changed", itemIds: ["sword"] });
  assert.notEqual(fingerprint(a), before);
  await assert.rejects(() => executePlan(a, plan, { canEdit: true }), code("stale"));
  assert.deepEqual(a.calls, []);
  assert.equal(a.items[0].system.equipped.value, false);
});
