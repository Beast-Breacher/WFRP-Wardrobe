import { test } from "node:test";
import assert from "node:assert/strict";
// UI controller tests without emulating or modifying the user's Foundry session.
globalThis.foundry = { applications: { api: { ApplicationV2: class {
  async render() { this.renders = (this.renders ?? 0) + 1; return this; }
} } } };
const notifications = [];
globalThis.ui = { notifications: { error: message => notifications.push(message) } };
globalThis.game = { i18n: { lang: "ru" }, user: { isGM: true }, actors: { contents: [] }, settings: { get: () => true } };
const { WardrobeApp, EquipmentApp, escapeHTML, mannequin, actorFolderTree } = await import("../scripts/app.js");
const { ID, armourView } = await import("../scripts/model.js");

function fixture() {
  const items = [
    { id: "mail", name: '<img src=x onerror="alert(1)">', type: "armour", img: "icons/mail.webp", system: { equipped: { value: true }, AP: { body: 2, lArm: 2, rArm: 2 }, APdamage: { body: 1 }, quantity: { value: 1 }, location: { value: "" } } },
    { id: "shirt", name: "Одежда", type: "trapping", img: "icons/shirt.webp", system: { trappingType: { value: "clothingAccessories" }, equipped: { value: true }, quantity: { value: 1 }, location: { value: "" } } }
  ];
  const actor = { uuid: "Actor.ui", name: "Проверка", type: "character", img: "icons/actor.webp", isOwner: true, flags: { [ID]: { preferences: { keep: ["shirt"] } } }, items, system: { status: {} } };
  game.actors.contents = [actor];
  game.folders = [];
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

test("GM tree preserves nested Foundry Actor folders, omits empty folders and leaves unfiled actors at root", () => {
  const party = { id: "party", name: "Герои", type: "Actor", folder: null };
  const elves = { id: "elves", name: "Эльфы", type: "Actor", folder: "party" };
  const ignored = { id: "item-folder", name: "Предметы", type: "Item", folder: null };
  const empty = { id: "empty", name: "Пусто", type: "Actor", folder: null };
  const actors = [{ uuid: "Actor.a", name: "Талион", folder: elves }, { uuid: "Actor.b", name: "Вальдус", folder: "party" }, { uuid: "Actor.c", name: "Без папки", folder: null }];
  const tree = actorFolderTree(actors, { contents: [party, elves, ignored, empty] });
  assert.deepEqual(tree.children.map(f => f.id), ["party"]);
  assert.equal(tree.children[0].count, 2);
  assert.equal(tree.children[0].actors[0].name, "Вальдус");
  assert.equal(tree.children[0].children[0].actors[0].name, "Талион");
  assert.deepEqual(tree.actors.map(a => a.uuid), ["Actor.c"]);
});
test("GM folder HTML escapes labels and keeps folder/search state when another actor is chosen", async () => {
  const { actor, app } = fixture();
  actor.folder = { id: "folder", name: '<img onerror="alert(1)">', type: "Actor" };
  app.actorQuery = "проверка"; app.collapsedFolders.add("folder");
  const html = app.html();
  assert.ok(html.includes('data-ww-actor-search'));
  assert.ok(html.includes('&lt;img onerror=&quot;alert(1)&quot;&gt;'));
  assert.ok(!html.includes('<img onerror="alert(1)">'));
  assert.ok(html.includes('aria-expanded="false"'));
  assert.ok(html.includes('class="ww-folder-children" hidden'));
  await app.start("overview");
  assert.equal(app.actorQuery, "проверка"); assert.ok(app.collapsedFolders.has("folder"));
});
test("missing and cyclic folder parents cannot drop or duplicate actors", () => {
  const folders = [{ id: "a", name: "A", folder: "b" }, { id: "b", name: "B", folder: "a" }, { id: "c", name: "C", _source: { folder: "missing" } }];
  const actors = [{ uuid: "1", name: "One", folder: "a" }, { uuid: "2", name: "Two", folder: "c" }, { uuid: "3", name: "Three", folder: "gone" }];
  const tree = actorFolderTree(actors, folders);
  const collect = branch => [...branch.actors.map(a => a.uuid), ...branch.children.flatMap(collect)];
  assert.deepEqual(collect(tree).sort(), ["1", "2", "3"]);
});
test("actor search exposes matching ancestors without rendering, then restores collapsed folders", async () => {
  const { app } = fixture();
  const row = name => ({ dataset: { wwActorName: name }, hidden: false, closest() { return this.folder ?? null; } });
  const elf = row("ерик"), human = row("вальдус"), unfiled = row("талис");
  const folder = (id, rows) => ({ dataset: { wwFolder: id }, hidden: false, children: { hidden: false }, toggle: { setAttribute(name, value) { this[name] = value; } }, count: {}, querySelectorAll: () => rows,
    querySelector(selector) { return selector === ".ww-folder-toggle" ? this.toggle : selector === ".ww-folder-children" ? this.children : this.count; } });
  const inner = folder("inner", [elf]), outer = folder("outer", [elf, human]); elf.folder = inner; human.folder = outer;
  const empty = {}, label = {}, nav = { querySelectorAll: selector => selector === "[data-ww-actor-entry]" ? [elf, human, unfiled] : [outer, inner], querySelector: selector => selector === ".ww-no-actors" ? empty : label };
  app.element = { querySelector: () => nav }; app.collapsedFolders.add("outer"); app.collapsedFolders.add("inner");
  app.filterActors(); assert.equal(outer.children.hidden, true);
  app.actorQuery = "ЁРИК"; app.filterActors();
  assert.equal(elf.hidden, false); assert.equal(human.hidden, true); assert.equal(unfiled.hidden, true);
  assert.equal(outer.hidden, false); assert.equal(inner.hidden, false); assert.equal(outer.children.hidden, false); assert.equal(inner.children.hidden, false);
  assert.equal(outer.count.textContent, "1"); assert.equal(empty.hidden, true); assert.equal(label.hidden, true);
  app.actorQuery = "нет совпадений"; app.filterActors(); assert.equal(empty.hidden, false); assert.equal(outer.hidden, true);
  app.actorQuery = ""; app.filterActors(); assert.equal(outer.children.hidden, true); assert.equal(inner.children.hidden, true);
  await app.action("folder", { dataset: { folder: "outer" } });
  assert.equal(outer.children.hidden, false); assert.equal(app.renders, undefined);
});

function repairFixture() {
  const { actor } = fixture(), app = new EquipmentApp(actor);
  const bag = { id: "bag", name: '<Рюкзак "с собой">', type: "container", system: { location: { value: "bag" }, carries: { value: 20 } } };
  const child = { id: "child", name: "Вложенная сумка", type: "container", system: { location: { value: "bag" }, carries: { value: 10 } } };
  actor.items.push(bag, child); actor.items[0].system.location.value = "bag";
  actor.flags[ID].preferences.containers = { armour: "bag", weapon: "bag", clothing: "bag" };
  return { actor, app, bag, child };
}
test("storage warning names one shared self-referencing bag once, with a deliberate repair button", () => {
  const { app } = repairFixture();
  const html = app.settingsHTML();
  assert.equal((html.match(/data-ww-action="repair-container"/g) ?? []).length, 1);
  assert.ok(html.includes('data-id="bag"')); assert.ok(html.includes('&lt;Рюкзак &quot;с собой&quot;&gt;'));
  assert.ok(html.includes("все вещи останутся внутри неё"));
});
test("nested self-reference warning targets its ancestor and real cycles offer no automatic repair", () => {
  const { actor, app, bag, child } = repairFixture();
  app.settingsDraft = { containers: { armour: child.id, weapon: "", clothing: "" }, keep: ["shirt"], slots: {} };
  assert.ok(app.settingsHTML().includes('data-id="bag"'));
  bag.system.location.value = "child";
  const html = app.settingsHTML();
  assert.ok(!html.includes('data-ww-action="repair-container"')); assert.ok(html.includes("цепочка контейнеров повреждена"));
});
test("explicit bag repair preserves all unsaved form choices and contents and refreshes its snapshot", async () => {
  const { actor, app, bag } = repairFixture();
  const selects = ["armour", "weapon", "clothing"].map(category => ({ dataset: { wwStorage: category }, value: "bag" }));
  const keep = [{ dataset: { wwKeep: "shirt" }, checked: true }], slots = [{ dataset: { wwSlot: "shirt" }, value: "body" }];
  app.element = { setAttribute() {}, querySelectorAll(selector) { return selector === "[data-ww-storage]" ? selects : selector === "[data-ww-keep]:checked" ? keep : selector === "[data-ww-slot]" ? slots : []; }, querySelector: () => null };
  app.rendered = true; ui.notifications.info = () => {};
  actor.calls = [];
  actor.updateEmbeddedDocuments = async (type, updates) => { actor.calls.push(updates); bag.system.location.value = updates[0]["system.location.value"]; return [bag]; };
  await app.start("settings");
  await app.action("repair-container", { dataset: { id: "bag" } });
  assert.deepEqual(actor.calls, [[{ _id: "bag", "system.location.value": "" }]]);
  assert.equal(actor.items[0].system.location.value, "bag");
  assert.deepEqual(app.settingsDraft, { containers: { armour: "bag", weapon: "bag", clothing: "bag" }, keep: ["shirt"], slots: { shirt: "body" } });
  assert.equal(app.stale, false); assert.doesNotThrow(() => app.assertFresh());
  assert.ok(app.settingsHTML().includes('value="body" selected'));
});
test("silent document rejection cannot report a successful repair", async () => {
  const { actor, app, bag } = repairFixture();
  app.element = { setAttribute() {}, querySelectorAll: () => [], querySelector: () => null };
  app.rendered = true; const notices = []; ui.notifications.info = message => notices.push(message);
  actor.updateEmbeddedDocuments = async () => [];
  await app.start("settings");
  await assert.rejects(app.action("repair-container", { dataset: { id: "bag" } }), error => error.code === "updateRejected");
  assert.equal(bag.system.location.value, "bag"); assert.equal(notices.length, 0);
});
