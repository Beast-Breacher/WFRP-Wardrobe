import { test } from "node:test";
import assert from "node:assert/strict";
import { ID, ZONES, armourView, damageUpdate, currentAP, buildPlan, executePlan, fingerprint,
  suggestedRemovals, containerPath, containerRepairUpdate, prefsOf, validatePreferences, gearOf, itemKind, category, equipped } from "../scripts/model.js";
import { translations } from "../scripts/strings.js";

const item = (id, type, system = {}) => ({ id, type, name: id, system: structuredClone({
  equipped: { value: false }, location: { value: "" }, quantity: { value: 1 }, encumbrance: { value: 1, total: 1 },
  AP: Object.fromEntries(ZONES.map(z => [z, 0])), APdamage: Object.fromEntries(ZONES.map(z => [z, 0])),
  armorType: { value: "mail" }, properties: { qualities: {} }, ...system
}) });
const armour = (id, ap, system = {}) => item(id, "armour", { AP: { ...Object.fromEntries(ZONES.map(z => [z, 0])), ...ap }, ...system });
const worn = { equipped: { value: true } };
function actor(items, preferences = {}, config = {}) {
  return {
    uuid: "Actor.test", type: "character", flags: { [ID]: { preferences } },
    system: { settings: { equipPoints: 2 }, status: {} }, items, calls: [],
    async updateEmbeddedDocuments(kind, updates) {
      this.calls.push(structuredClone(updates));
      if (config.failCall === this.calls.length || config.failAlwaysAfter && this.calls.length >= config.failAlwaysAfter) throw new Error("System failure");
      if (config.rejectCall === this.calls.length) return [];
      const changed = [];
      for (const update of updates) {
        const document = this.items.find(i => i.id === update._id);
        if (!document) throw new Error("Missing Item");
        if (config.limit && document.type === "weapon" && update["system.equipped.value"]) {
          const points = this.items.filter(i => i.type === "weapon" && i.system.equipped.value).reduce((n, i) => n + (i.system.twohanded?.value ? 2 : 1), 0);
          if (points + (document.system.twohanded?.value ? 2 : 1) > 2) throw new Error("Weapon limit");
        }
        for (const [path, value] of Object.entries(update)) {
          if (path === "_id") continue;
          const keys = path.split(".");
          let obj = document;
          for (const key of keys.slice(0, -1)) obj = obj[key] ??= {};
          obj[keys.at(-1)] = value;
        }
        if (document.type === "weapon" && "system.equipped.value" in update) document.system.offhand = { value: false };
        changed.push(document);
      }
      return changed;
    }
  };
}
const code = expected => error => error.code === expected;

// Shape reported from WFRP 9.6.4 + archives3: subtype differs, WFRP semantic tag remains.
function archivesFixture() {
  const data = [
    ["bascinet", { head: 3 }, { head: 1 }],
    ["cuirass", { body: 3 }, {}],
    ["vambraces", { lArm: 3, rArm: 3 }, { lArm: 1, rArm: 1 }],
    ["greaves", { lLeg: 3, rLeg: 3 }, {}],
    ["mail", { body: 2 }, {}],
    ["padding", { body: 1, lArm: 1, rArm: 1, lLeg: 1, rLeg: 1 }, {}]
  ];
  const items = data.map(([id, AP, damage]) => {
    const document = armour(id, AP, { ...worn, APdamage: { ...Object.fromEntries(ZONES.map(z => [z, 0])), ...damage },
      tags: new Set(["wfrp4e-archives3.armour", "physical", "equippable", "properties", "armour"]) });
    document.type = "wfrp4e-archives3.armour";
    Object.defineProperty(document.system, "isEquipped", { get() { return this.equipped.value; } });
    return document;
  });
  const a = actor(items);
  a.system.status.armour = Object.fromEntries(Object.entries({ head: 2, body: 6, lArm: 3, rArm: 3, lLeg: 4, rLeg: 4 }).map(([z, value]) => [z, { value }]));
  return a;
}
test("archives3 9.6.4 armour is listed as six worn items with the reported Combat totals and damage", () => {
  const a = archivesFixture();
  assert.equal(gearOf(a).length, 6);
  for (const i of a.items) { assert.equal(category(i), "armour"); assert.equal(equipped(i), true); }
  const zones = armourView(a);
  assert.deepEqual(zones.map(z => z.layers.length), [1, 3, 2, 2, 2, 2]);
  assert.deepEqual(zones.map(z => z.value), [2, 6, 3, 3, 4, 4]);
  assert.deepEqual(zones.map(z => z.max), [3, 6, 4, 4, 4, 4]);
  assert.ok(zones.every(z => z.extra === 0 && z.state !== "none"));
  assert.equal(zones[0].state, "damaged");
  assert.equal(zones[1].state, "intact");
  assert.deepEqual(damageUpdate(a, "bascinet", "head", 2, true), { _id: "bascinet", "system.APdamage.head": 2 });
});
test("semantic item kinds accept Set/array tags and native model flags without guessing type suffixes", () => {
  assert.equal(itemKind({ type: "custom.armour", system: { tags: ["armour"] } }), "armour");
  assert.equal(itemKind({ type: "custom.armour", system: { isArmour: true } }), "armour");
  assert.equal(itemKind({ type: "custom.weapon", system: { tags: new Set(["weapon"]) } }), "weapon");
  assert.equal(itemKind({ type: "custom.container", system: { isContainer: true } }), "container");
  assert.equal(category({ type: "custom.trapping", system: { tags: ["trapping"], trappingType: { value: "clothingAccessories" } } }), "clothing");
  assert.equal(category({ type: "unknown.armour", system: {} }), null);
  assert.equal(equipped({ system: { isEquipped: false, equipped: { value: true } } }), false);
});
test("archives3 armour can be removed to a namespaced bag and equipped again through the existing Document API", async () => {
  const a = archivesFixture();
  const bag = item("bag", "custom.container", { tags: ["container"], carries: { value: 30 } });
  a.items.push(bag);
  a.flags[ID].preferences.containers = { armour: "bag" };
  const ids = gearOf(a).map(i => i.id);
  const plan = buildPlan(a, { removeIds: ids });
  assert.equal(plan.warnings.length, 3);
  await executePlan(a, plan, { canEdit: true });
  assert.ok(gearOf(a).every(i => !equipped(i) && i.system.location.value === "bag"));
  assert.equal(containerPath(a, a.items[0]).invalid, false);
  await executePlan(a, buildPlan(a, { equipIds: ids }), { canEdit: true });
  assert.ok(gearOf(a).every(i => equipped(i) && i.system.location.value === ""));
  assert.equal(a.items[0].system.APdamage.head, 1);
});
test("standard and namespaced armour of the same material suggest replacing each other", () => {
  const a = archivesFixture();
  a.items.push(armour("replacement", { body: 2 }));
  assert.deepEqual(suggestedRemovals(a, ["replacement"]).sort(), ["cuirass", "mail", "padding"]);
});
test("namespaced weapons still enforce hand limits and receive the offhand assignment", async () => {
  const a = actor([item("sword", "custom.weapon", { tags: ["weapon"] }), item("shield", "custom.weapon", { tags: ["weapon"], properties: { qualities: { shield: { value: 2 } } } }), item("extra", "custom.weapon", { tags: ["weapon"] })]);
  assert.throws(() => buildPlan(a, { equipIds: ["sword", "shield", "extra"] }), code("weaponLimit"));
  await executePlan(a, buildPlan(a, { equipIds: ["sword", "shield"] }), { canEdit: true });
  assert.equal(a.items[1].system.offhand.value, true);
});

test("layers use all six locations and the system's computed Combat total", () => {
  const mail = armour("mail", { body: 2, rArm: 2, lArm: 2 }, worn);
  const leather = armour("leather", { body: 1 }, { ...worn, armorType: { value: "softLeather" } });
  const a = actor([mail, leather]);
  a.system.status.armour = { body: { value: 4 } };
  const zones = armourView(a), body = zones.find(z => z.zone === "body");
  assert.equal(zones.length, 6);
  assert.deepEqual([body.max, body.remaining, body.value, body.extra], [3, 3, 4, 1]);
  assert.equal(zones.find(z => z.zone === "lArm").max, 2);
  assert.equal(zones.find(z => z.zone === "head").state, "none");
});
test("destroyed armour remains red; unequipped armour is not counted", () => {
  const damaged = armour("mail", { body: 2 }, { ...worn, APdamage: { body: 2 } });
  const a = actor([damaged, armour("spare", { head: 3 })]);
  assert.equal(armourView(a).find(z => z.zone === "body").state, "critical");
  assert.equal(armourView(a).find(z => z.zone === "head").state, "none");
  damaged.system.APdamage.body = 1;
  assert.equal(armourView(a).find(z => z.zone === "body").ratio, 0.5);
});
test("Durable and system computed AP are preserved", () => {
  const mail = armour("durable", { body: 2 }, { ...worn, APdamage: { body: 2 }, properties: { qualities: { durable: { value: 1 } } } });
  assert.equal(currentAP(mail, "body"), 1);
  mail.system.currentAP = { body: 2 };
  assert.equal(currentAP(mail, "body"), 2);
  const a = actor([mail]);
  assert.deepEqual(damageUpdate(a, "durable", "body", 3, true), { _id: "durable", "system.APdamage.body": 3 });
  assert.throws(() => damageUpdate(a, "durable", "body", 4, true), code("damageRange"));
});
test("damage changes only one item/location and requires GM", async () => {
  const a = actor([armour("mail", { body: 2, lArm: 2 }, worn)]);
  await a.updateEmbeddedDocuments("Item", [damageUpdate(a, "mail", "lArm", 1, true)]);
  assert.equal(a.items[0].system.APdamage.lArm, 1);
  assert.equal(a.items[0].system.APdamage.body, 0);
  assert.throws(() => damageUpdate(a, "mail", "lArm", 1, false), code("gmOnly"));
  assert.throws(() => damageUpdate(a, "mail", "head", 0, true), code("stale"));
  for (const invalid of [NaN, Infinity, -1, 0.5]) assert.throws(() => damageUpdate(a, "mail", "body", invalid, true), code("damageRange"));
});
test("same-material replacements remove a multi-zone item as a whole and preserve other layers", () => {
  const a = actor([armour("mail", { body: 2, lArm: 2 }, worn), armour("leather", { body: 1 }, { ...worn, armorType: { value: "softLeather" } }), armour("newMail", { body: 2 })]);
  assert.deepEqual(suggestedRemovals(a, ["newMail"]), ["mail"]);
  const plan = buildPlan(a, { equipIds: ["newMail"], removeIds: ["mail"] });
  assert.equal(plan.warnings[0].key, "wholeItem");
  assert.deepEqual(plan.changes.map(c => c.id), ["mail", "newMail"]);
});
test("nested containers are searched and equipping extracts the actual existing item", async () => {
  const bag = item("bag", "container", { carries: { value: 10 } });
  const chest = item("chest", "container", { carries: { value: 20 } });
  bag.system.location.value = "chest";
  const mail = armour("mail", { body: 2 }, { location: { value: "bag" }, APdamage: { body: 1 } });
  const a = actor([chest, bag, mail]);
  assert.deepEqual(containerPath(a, mail), { names: ["chest", "bag"], invalid: false });
  await executePlan(a, buildPlan(a, { equipIds: ["mail"] }), { canEdit: true });
  assert.equal(mail.system.equipped.value, true);
  assert.equal(mail.system.location.value, "");
  assert.equal(mail.system.APdamage.body, 1);
  assert.equal(mail.system.quantity.value, 1);
  assert.equal(a.items.length, 3);
});
test("removed equipment goes to its category's configured bag", async () => {
  const a = actor([item("armourBag", "container", { carries: { value: 10 } }), item("weaponBag", "container", { carries: { value: 10 } }), armour("mail", { body: 2 }, worn), item("sword", "weapon", worn)],
    { containers: { armour: "armourBag", weapon: "weaponBag" } });
  await executePlan(a, buildPlan(a, { removeIds: ["mail", "sword"] }), { canEdit: true });
  assert.equal(a.items.find(i => i.id === "mail").system.location.value, "armourBag");
  assert.equal(a.items.find(i => i.id === "sword").system.location.value, "weaponBag");
});
test("one shared bag accounts for the combined load and worn encumbrance discount", () => {
  const a = actor([item("bag", "container", { carries: { value: 3 } }), armour("mail", { body: 2 }, { ...worn, encumbrance: { value: 3, total: 2 } }), item("sword", "weapon", worn)],
    { containers: { armour: "bag", weapon: "bag" } });
  assert.throws(() => buildPlan(a, { removeIds: ["mail", "sword"] }), code("containerFull"));
  assert.equal(a.calls.length, 0);
  assert.equal(buildPlan(a, { removeIds: ["mail"] }).capacities[0].used, 3);
});
test("outgoing contents free capacity before incoming equipment is stored", () => {
  const a = actor([item("bag", "container", { carries: { value: 1 } }), armour("old", { body: 1 }, worn), armour("new", { body: 1 }, { location: { value: "bag" } })], { containers: { armour: "bag" } });
  assert.equal(buildPlan(a, { equipIds: ["new"], removeIds: ["old"] }).capacities[0].used, 1);
});
test("missing and cyclic destinations are rejected before mutations", () => {
  const a = actor([armour("mail", { body: 2 }, worn)], { containers: { armour: "deleted" } });
  assert.throws(() => buildPlan(a, { removeIds: ["mail"] }), code("missingContainer"));
  const bag = item("bag", "container", { carries: { value: 10 }, location: { value: "bag" } });
  a.items.push(bag); a.flags[ID].preferences.containers.armour = "bag";
  assert.throws(() => buildPlan(a, { removeIds: ["mail"] }), code("badContainer"));
});
test("settings identify the selected self-parent bag even when another chosen bag is valid", () => {
  const warehouse = item("warehouse", "container", { location: { value: "warehouse" } });
  warehouse.name = "Склад брони";
  const backpack = item("backpack", "container");
  const a = actor([warehouse, backpack]);
  const prefs = { containers: { armour: "warehouse", weapon: "backpack", clothing: "backpack" } };
  assert.deepEqual(containerPath(a, warehouse), { names: [], invalid: true, reason: "self", reference: "warehouse" });
  assert.throws(() => validatePreferences(a, prefs), error => error.code === "badContainer" && error.details.name === "Склад брони");
  assert.equal(a.calls.length, 0);
  assert.equal(warehouse.system.location.value, "warehouse");
  assert.doesNotThrow(() => validatePreferences(a, { containers: { armour: "backpack", weapon: "backpack", clothing: "backpack" } }));
});
test("explicit self-parent repair keeps contents and permits one common bag for all categories", async () => {
  const bag = item("bag", "custom.container", { tags: ["container"], location: { value: "bag" }, carries: { value: 20 } });
  const stored = item("stored", "trapping", { location: { value: "bag" } });
  const mail = armour("mail", { body: 2 }, worn), sword = item("sword", "weapon", worn);
  const a = actor([bag, stored, mail, sword]);
  const update = containerRepairUpdate(a, bag.id);
  assert.deepEqual(update, { _id: "bag", "system.location.value": "" });
  assert.equal(bag.system.location.value, "bag", "Generating repair does not mutate any document");
  await a.updateEmbeddedDocuments("Item", [update]);
  assert.equal(stored.system.location.value, "bag");
  assert.equal(a.items.length, 4);
  const prefs = validatePreferences(a, { containers: { armour: "bag", weapon: "bag", clothing: "bag" } });
  a.flags[ID].preferences = prefs;
  await executePlan(a, buildPlan(a, { removeIds: ["mail", "sword"] }), { canEdit: true });
  assert.ok([stored, mail, sword].every(i => i.system.location.value === "bag"));
  assert.equal(bag.system.location.value, "");
});
test("nested container paths identify the self-parent ancestor without moving their contents", async () => {
  const parent = item("parent", "container", { location: { value: "parent" } });
  const child = item("child", "container", { location: { value: "parent" } });
  const gear = item("gear", "weapon", { location: { value: "child" } });
  const a = actor([parent, child, gear]);
  const issue = containerPath(a, gear);
  assert.deepEqual(issue, { names: ["parent", "child"], invalid: true, reason: "self", reference: "parent" });
  await a.updateEmbeddedDocuments("Item", [containerRepairUpdate(a, issue.reference)]);
  assert.deepEqual(containerPath(a, gear), { names: ["parent", "child"], invalid: false });
  assert.equal(child.system.location.value, "parent");
  assert.equal(gear.system.location.value, "child");
});
test("self-parent repair refuses multi-container cycles, missing references and unrelated items", () => {
  const a = actor([
    item("first", "container", { location: { value: "second" } }),
    item("second", "container", { location: { value: "first" } }),
    item("missing", "container", { location: { value: "deleted" } }),
    item("weapon", "weapon", { location: { value: "weapon" } })
  ]);
  assert.equal(containerPath(a, a.items[0]).reason, "cycle");
  assert.equal(containerPath(a, a.items[2]).reason, "missing");
  for (const id of ["first", "second", "missing", "deleted", "weapon"]) assert.throws(() => containerRepairUpdate(a, id), code("stale"));
  assert.throws(() => validatePreferences(a, { containers: { armour: "first" } }), code("badContainer"));
  assert.equal(a.calls.length, 0);
});
test("clothing defaults to staying on, explicit slots allow replacement", () => {
  const a = actor([item("shirt", "trapping", { ...worn, trappingType: { value: "clothingAccessories" } }), item("coat", "trapping", { trappingType: { value: "clothingAccessories" } })]);
  assert.deepEqual(prefsOf(a).keep, ["shirt", "coat"]);
  assert.deepEqual(suggestedRemovals(a, ["coat"]), []);
  a.flags[ID].preferences = { keep: [], slots: { shirt: "body", coat: "body" } };
  assert.deepEqual(suggestedRemovals(a, ["coat"]), ["shirt"]);
});
test("only armour, weapons and clothing/accessories are candidates", () => {
  const a = actor([item("skill", "skill"), item("bag", "container"), item("rope", "trapping", { trappingType: { value: "misc" } }), item("shirt", "trapping", { trappingType: { value: "clothingAccessories" } })]);
  assert.deepEqual(gearOf(a).map(i => i.id), ["shirt"]);
});
test("weapon limit uses final hands, including kept weapons", () => {
  const a = actor([item("sword", "weapon", worn), item("greatsword", "weapon", { twohanded: { value: true } })]);
  assert.throws(() => buildPlan(a, { equipIds: ["greatsword"] }), code("weaponLimit"));
  assert.equal(buildPlan(a, { equipIds: ["greatsword"], removeIds: ["sword"] }).changes.length, 2);
  assert.equal(buildPlan(a, { equipIds: ["greatsword"], limitWeapons: false }).changes.length, 1);
});
test("removals precede equips so the real system weapon limit is not exceeded", async () => {
  const a = actor([item("greatsword", "weapon", { ...worn, twohanded: { value: true } }), item("sword", "weapon"), item("shield", "weapon")], {}, { limit: true });
  await executePlan(a, buildPlan(a, { equipIds: ["sword", "shield"], removeIds: ["greatsword"] }), { canEdit: true });
  assert.equal(a.items[0].system.equipped.value, false);
  assert.equal(a.items[1].system.equipped.value, true);
  assert.equal(a.items[2].system.offhand.value, true);
});
test("stale previews fail without writing, including source damage/container changes", async () => {
  const a = actor([armour("mail", { body: 2 })]);
  const plan = buildPlan(a, { equipIds: ["mail"] });
  a.items[0].system.APdamage.body = 1;
  await assert.rejects(executePlan(a, plan, { canEdit: true }), code("stale"));
  assert.equal(a.calls.length, 0);
});
test("owner permission is required even with a valid plan", async () => {
  const a = actor([armour("mail", { body: 2 })]);
  await assert.rejects(executePlan(a, buildPlan(a, { equipIds: ["mail"] })), code("notOwner"));
  assert.equal(a.calls.length, 0);
});
test("a failed equip restores original equipment, containers and offhand", async () => {
  const sword = item("sword", "weapon", { ...worn, offhand: { value: true } });
  const replacement = item("replacement", "weapon", { location: { value: "bag" } });
  const a = actor([item("bag", "container", { carries: { value: 5 } }), sword, replacement], { containers: { weapon: "bag" } }, { failCall: 2 });
  const before = structuredClone(a.items);
  await assert.rejects(executePlan(a, buildPlan(a, { equipIds: ["replacement"], removeIds: ["sword"] }), { canEdit: true }), code("rolledBack"));
  assert.equal(sword.system.equipped.value, true);
  assert.equal(sword.system.location.value, "");
  assert.equal(sword.system.offhand.value, true);
  assert.equal(replacement.system.location.value, "bag");
  assert.equal(replacement.system.equipped.value, false);
  assert.equal(a.items.length, before.length);
});
test("a document API rejection is detected; incomplete recovery is reported", async () => {
  const a = actor([armour("mail", { body: 2 })], {}, { rejectCall: 1 });
  await assert.rejects(executePlan(a, buildPlan(a, { equipIds: ["mail"] }), { canEdit: true }), code("rolledBack"));
  const b = actor([armour("old", { body: 2 }, worn), armour("mail", { body: 2 })], {}, { failAlwaysAfter: 2 });
  await assert.rejects(executePlan(b, buildPlan(b, { equipIds: ["mail"], removeIds: ["old"] }), { canEdit: true }), code("rollbackFailed"));
});
test("preferences validate category destinations and filter obsolete keep/slot IDs", () => {
  const a = actor([item("shirt", "trapping", { trappingType: { value: "clothingAccessories" } }), item("bag", "container")]);
  const prefs = validatePreferences(a, { containers: { armour: "bag" }, keep: ["shirt", "deleted"], slots: { shirt: "body", deleted: "head" } });
  assert.deepEqual(prefs.keep, ["shirt"]);
  assert.deepEqual(prefs.slots, { shirt: "body" });
  assert.throws(() => validatePreferences(a, { containers: { clothing: "deleted" } }), code("missingContainer"));
});
test("source fingerprint ignores derived inventory decorations", () => {
  const a = actor([armour("mail", { body: 2 })]);
  a.items[0]._source = { system: structuredClone(a.items[0].system) };
  const before = fingerprint(a);
  a.items[0].system.location.name = "Decorative sheet metadata";
  a.items[0].system.encumbrance.total = 50;
  assert.equal(fingerprint(a), before);
  a.items[0]._source.system.APdamage.body = 1;
  assert.notEqual(fingerprint(a), before);
});
test("all user-facing keys have Russian and English translations", () => {
  assert.deepEqual(Object.keys(translations.ru).sort(), Object.keys(translations.en).sort());
});
test("unchanged offhand flags do not cause a false failure when Foundry omits no-op documents", async () => {
  const a = actor([item("sword", "weapon", { offhand: { value: false } }), item("shield", "weapon", { offhand: { value: false }, properties: { qualities: { shield: { value: 2 } } } })]);
  const originalUpdate = a.updateEmbeddedDocuments;
  a.updateEmbeddedDocuments = async function(kind, updates) {
    const changed = updates.filter(data => Object.entries(data).some(([path, value]) => path !== "_id" && path.split(".").reduce((o, k) => o?.[k], this.items.find(i => i.id === data._id)) !== value));
    if (!changed.length) return [];
    return originalUpdate.call(this, kind, changed);
  };
  await executePlan(a, buildPlan(a, { equipIds: ["sword", "shield"] }), { canEdit: true });
  assert.equal(a.items[0].system.equipped.value, true);
  assert.equal(a.items[1].system.offhand.value, true);
  assert.ok(a.calls.every(updates => updates.length === 1));
});
