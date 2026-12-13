import { test } from "node:test";
import assert from "node:assert/strict";
// UI controller tests without emulating or modifying the user's Foundry session.
globalThis.foundry = { applications: { api: { ApplicationV2: class {
  async render() { this.renders = (this.renders ?? 0) + 1; return this; }
} } } };
const notifications = [];
globalThis.ui = { notifications: { error: message => notifications.push(message) } };
globalThis.game = { i18n: { lang: "ru" }, user: { isGM: true }, actors: { contents: [] }, settings: { get: () => true } };
const { WardrobeApp, EquipmentApp, escapeHTML, mannequin } = await import("../scripts/app.js");
const { ID, armourView } = await import("../scripts/model.js");

function fixture() {
  const items = [
    { id: "mail", name: '<img src=x onerror="alert(1)">', type: "armour", img: "icons/mail.webp", system: { equipped: { value: true }, AP: { body: 2, lArm: 2, rArm: 2 }, APdamage: { body: 1 }, quantity: { value: 1 }, location: { value: "" } } },
    { id: "shirt", name: "Одежда", type: "trapping", img: "icons/shirt.webp", system: { trappingType: { value: "clothingAccessories" }, equipped: { value: true }, quantity: { value: 1 }, location: { value: "" } } }
  ];
  const actor = { uuid: "Actor.ui", name: "Проверка", type: "character", img: "icons/actor.webp", isOwner: true, flags: { [ID]: { preferences: { keep: ["shirt"] } } }, items, system: { status: {} } };
  game.actors.contents = [actor];
  return { actor, app: new WardrobeApp(actor) };
}
test("item names and HTML attribute characters are escaped in the rendered interface", () => {
  const { app } = fixture();
  const html = app.html();
  assert.ok(!html.includes('<img src=x onerror="alert(1)">'));
  assert.ok(html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"));
  assert.equal(escapeHTML("<\"&'>"), "&lt;&quot;&amp;&#39;&gt;");
});
test("archives3 armour appears in the doll layers, worn list and standalone equipment picker", async () => {
  const { actor, app } = fixture();
  const mail = actor.items[0];
  mail.type = "wfrp4e-archives3.armour";
  mail.system.tags = new Set(["physical", "equippable", "properties", "armour"]);
  const html = app.html();
  assert.ok(html.includes('data-ww-damage="mail"'));
  assert.ok(!html.includes("На этой зоне нет надетой брони."));
  assert.ok(html.includes("Туловище, Правая рука, Левая рука"));
  const equipment = new EquipmentApp(actor);
  await equipment.start("remove");
  assert.ok(equipment.html().includes('data-ww-selection="mail"'));
  await equipment.action("remove-all");
  assert.ok(equipment.selection.has("mail"));
  mail.system.equipped.value = false;
  await equipment.start("equip");
  assert.ok(equipment.html().includes('data-category="armour"'));
});
test("unequip all keeps protected clothing while manual selection can still remove it", async () => {
  const { actor } = fixture(), app = new EquipmentApp(actor);
  await app.start("remove");
  await app.action("remove-all");
  assert.deepEqual([...app.selection], ["mail"]);
  app.selection.add("shirt");
  await app.action("preview");
  assert.equal(app.view, "review");
  assert.deepEqual(app.plan.changes.map(c => c.id), ["mail", "shirt"]);
});
test("stale inventory prevents the UI from creating an actionable review", async () => {
  const { actor } = fixture(), app = new EquipmentApp(actor);
  await app.start("remove");
  app.selection.add("mail");
  actor.items[0].system.APdamage.body = 2;
  await assert.rejects(app.action("preview"), error => error.code === "stale");
  assert.equal(app.view, "remove");
});
test("players cannot render or navigate the GM armour app, including direct API use", async () => {
  const { app } = fixture();
  game.user.isGM = false;
  try {
    assert.throws(() => app.html(), error => error.code === "gmOverviewOnly");
    assert.throws(() => app.overviewHTML(), error => error.code === "gmOverviewOnly");
    await assert.rejects(app._prepareContext(), error => error.code === "gmOverviewOnly");
    await assert.rejects(app.action("zone", { dataset: { zone: "head" } }), error => error.code === "gmOverviewOnly");
  } finally { game.user.isGM = true; }
});
test("standalone equipment app has three views and never exposes the doll or actor browser", async () => {
  const { actor } = fixture(), app = new EquipmentApp(actor);
  game.user.isGM = false;
  try {
    for (const view of ["equip", "remove", "settings"]) {
      await app.start(view);
      const html = app.html();
      assert.ok(!/ww-sidebar|ww-mannequin|data-ww-action="overview"|data-ww-action="actor"|damage-save|data-ww-action="macro"/.test(html));
      for (const action of ["equip", "remove", "settings"]) assert.ok(html.includes(`data-ww-action="${action}"`));
    }
    assert.throws(() => app.start("overview"), error => error.code === "gmOverviewOnly");
    await assert.rejects(app.action("zone"), error => error.code === "gmOverviewOnly");
    await assert.rejects(app.action("damage-save"), error => error.code === "gmOverviewOnly");
    actor.isOwner = false;
    assert.throws(() => app.html(), error => error.code === "notOwner");
    await assert.rejects(app.action("preview"), error => error.code === "notOwner");
  } finally { game.user.isGM = true; }
});
test("mannequin has six accessible zones, with orange at half AP and red at destruction", () => {
  const { actor } = fixture();
  const zones = armourView(actor);
  const html = mannequin(zones, "body");
  assert.equal((html.match(/role="button"/g) ?? []).length, 6);
  assert.ok(html.includes('fill="hsl(32 33% 72%)"'));
  actor.items[0].system.APdamage.body = 2;
  assert.ok(mannequin(armourView(actor), "body").includes('fill="hsl(0 33% 72%)"'));
});
test("successful standalone settings save closes the picker without reopening or marking its own changes stale", async () => {
  const { actor } = fixture(), app = new EquipmentApp(actor);
  app.rendered = true;
  app.element = { setAttribute() {}, querySelectorAll: () => [] };
  app.close = async () => { app.rendered = false; };
  game.modules = new Map([[ID, {}]]);
  ui.notifications.info = () => {};
  actor.setFlag = async (scope, key, value) => { actor.flags[scope] = { [key]: value }; };
  await app.start("settings");
  const renders = app.renders;
  await app.action("save-settings");
  assert.equal(app.rendered, false);
  assert.equal(app.renders, renders);
  assert.equal(app.stale, false);
  assert.equal(app.pending, false);
});
test("fresh snapshot is captured after the real render lifecycle, not before sheet preparation", async () => {
  const { actor } = fixture(), app = new EquipmentApp(actor);
  app.render = async () => { actor.items[0].system.APdamage.body = 2; return app; };
  await app.start("remove");
  assert.doesNotThrow(() => app.assertFresh());
});
