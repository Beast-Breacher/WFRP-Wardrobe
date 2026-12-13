/** Development-only Foundry macro entry point. Uses a dedicated fixture, never other actors. */
import { ID, ZONES, armourView, gearOf, equipped, damageUpdate, buildPlan, executePlan, containerPath, suggestedRemovals } from "../scripts/model.js";
import { open, activate } from "../scripts/module.js";

const FIXTURE = "wardrobe-live-check-v1";
const esc = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export async function run() {
  if (!game.user.isGM) throw new Error("GM only");
  activate();
  const results = [];
  const check = (value, detail = "Assertion failed") => { if (!value) throw new Error(detail); };
  const test = async (name, task) => {
    try { await task(); results.push({ name, pass: true }); }
    catch (error) { console.error(`${ID} live | ${name}`, error); results.push({ name, pass: false, reason: error.message }); }
  };
  let actor = game.actors.find(a => a.flags?.world?.wardrobeFixture === FIXTURE);
  if (!actor) actor = await foundry.documents.Actor.create({
    name: "TEST · Экипировка WFRP", type: "character", img: "icons/equipment/chest/breastplate-collared-steel.webp",
    system: { settings: { autoCalc: { encumbrance: false } }, status: { encumbrance: { max: 100 } } },
    flags: { world: { wardrobeFixture: FIXTURE } }
  });
  await actor.update({ "system.settings.autoCalc.encumbrance": false, "system.status.encumbrance.max": 100 });
  const descriptions = [
    ["chest", "Сундук брони", "container", { carries: { value: 30 }, countEnc: { value: true }, encumbrance: { value: 2 } }],
    ["weapons", "Сумка оружия", "container", { carries: { value: 15 }, countEnc: { value: true }, wearable: { value: true }, encumbrance: { value: 1 } }],
    ["clothes", "Сумка одежды", "container", { carries: { value: 10 }, countEnc: { value: true }, wearable: { value: true }, encumbrance: { value: 1 } }],
    ["pouch", "Вложенный мешок", "container", { carries: { value: 10 }, countEnc: { value: true }, encumbrance: { value: 0.5 } }],
    ["mail", "Кольчуга · торс и обе руки", "armour", { AP: { body: 2, lArm: 2, rArm: 2 }, armorType: { value: "mail" }, encumbrance: { value: 3 } }],
    ["leather", "Кожаный слой · все зоны", "armour", { AP: Object.fromEntries(ZONES.map(z => [z, 1])), armorType: { value: "softLeather" }, encumbrance: { value: 2 } }],
    ["helmet", "Прочный шлем · Durable 1", "armour", { AP: { head: 2 }, armorType: { value: "plate" }, qualities: { value: [{ name: "durable", value: 1 }] } }],
    ["plate", "Запасная кираса из вложенной сумки", "armour", { AP: { body: 2 }, armorType: { value: "plate" }, encumbrance: { value: 2 } }],
    ["shirt", "Базовая одежда", "trapping", { trappingType: { value: "clothingAccessories" }, encumbrance: { value: 1 } }],
    ["coat", "Запасной плащ", "trapping", { trappingType: { value: "clothingAccessories" }, encumbrance: { value: 1 } }],
    ["sword", "Меч", "weapon", { weaponGroup: { value: "basic" }, damage: { value: "SB+4" }, reach: { value: "average" }, encumbrance: { value: 1 } }],
    ["shield", "Щит", "weapon", { weaponGroup: { value: "basic" }, damage: { value: "SB+2" }, reach: { value: "short" }, qualities: { value: [{ name: "shield", value: 2 }] }, encumbrance: { value: 1 } }],
    ["greatsword", "Двуручный меч", "weapon", { weaponGroup: { value: "twohanded" }, damage: { value: "SB+5" }, reach: { value: "long" }, twohanded: { value: true }, encumbrance: { value: 2 } }]
  ];
  for (const [key, name, type, system] of descriptions) {
    if (actor.items.some(i => i.flags?.world?.wardrobeFixtureKey === key)) continue;
    await actor.createEmbeddedDocuments("Item", [{ name, type, img: type === "armour" ? "icons/equipment/chest/breastplate-collared-steel.webp" : type === "container" ? "icons/containers/bags/pack-simple-leather.webp" : "icons/svg/item-bag.svg", system: { quantity: { value: 1 }, encumbrance: { value: 1 }, ...system }, flags: { world: { wardrobeFixtureKey: key } } }]);
  }
  const item = key => actor.items.find(i => i.flags?.world?.wardrobeFixtureKey === key);
  for (const [key, , , system] of descriptions) await item(key).update({ "system.encumbrance.value": system.encumbrance?.value ?? 1 });
  for (const [key, capacity] of [["chest", 30], ["weapons", 15], ["clothes", 10], ["pouch", 10]]) await item(key).update({ "system.carries.value": capacity });
  // Reset only this fixture; sequential equips respect the system's weapon limit.
  await actor.updateEmbeddedDocuments("Item", descriptions.map(([key]) => ({ _id: item(key).id, "system.equipped.value": false, "system.location.value": "" })));
  await actor.updateEmbeddedDocuments("Item", [
    { _id: item("pouch").id, "system.location.value": item("chest").id },
    { _id: item("plate").id, "system.location.value": item("pouch").id },
    { _id: item("greatsword").id, "system.location.value": item("weapons").id },
    { _id: item("coat").id, "system.location.value": item("clothes").id }
  ]);
  for (const key of ["mail", "leather", "helmet"]) await item(key).update({ "system.APdamage": Object.fromEntries(ZONES.map(z => [z, 0])) });
  for (const key of ["mail", "leather", "helmet", "shirt", "sword", "shield"]) await item(key).update({ "system.equipped.value": true });
  await item("shield").update({ "system.offhand.value": true });
  const preferences = { containers: { armour: item("chest").id, weapon: item("weapons").id, clothing: item("clothes").id }, keep: [item("shirt").id], slots: { [item("shirt").id]: "body", [item("coat").id]: "back" } };
  if (game.modules.has(ID)) await actor.setFlag(ID, "preferences", preferences);
  else await actor.setFlag("world", "wfrp4eWardrobe", preferences);
  const ids = keys => keys.map(key => item(key).id);
  const execute = options => executePlan(actor, buildPlan(actor, options), { canEdit: true, limitWeapons: true });
  const ap = zone => actor.system.status.armour[zone].value;

  await test("6 зон: кукла совпадает с вкладкой «Бой»", () => {
    const expected = { head: 3, body: 3, lArm: 3, rArm: 3, lLeg: 1, rLeg: 1 };
    for (const z of armourView(actor)) check(z.value === ap(z.zone) && z.value === expected[z.zone], `${z.zone}: ${z.value}, expected ${expected[z.zone]}`);
  });
  await test("Урон левой руке не меняет торс и правую руку", async () => {
    await actor.updateEmbeddedDocuments("Item", [damageUpdate(actor, item("mail").id, "lArm", 1, true)]);
    check(ap("lArm") === 2 && ap("body") === 3 && ap("rArm") === 3);
  });
  await test("Восстановление возвращает ОБ во вкладке «Бой»", async () => {
    await actor.updateEmbeddedDocuments("Item", [damageUpdate(actor, item("mail").id, "lArm", 0, true)]);
    check(ap("lArm") === 3);
  });
  await test("Durable: первое повреждение не снижает ОБ", async () => {
    await actor.updateEmbeddedDocuments("Item", [damageUpdate(actor, item("helmet").id, "head", 1, true)]);
    check(ap("head") === 3, `AP=${ap("head")}`);
    await actor.updateEmbeddedDocuments("Item", [damageUpdate(actor, item("helmet").id, "head", 2, true)]);
    check(ap("head") === 2, `AP=${ap("head")}`);
    await actor.updateEmbeddedDocuments("Item", [damageUpdate(actor, item("helmet").id, "head", 0, true)]);
  });
  await test("Вложенная сумка: путь из двух контейнеров", () => check(containerPath(actor, item("plate")).names.length === 2));
  await test("Надевание извлекает предмет из вложенной сумки", async () => {
    await execute({ equipIds: ids(["plate"]) });
    check(equipped(item("plate")) && !item("plate").system.location.value && ap("body") === 5);
  });
  await test("Снятие брони помещает её в сундук брони", async () => {
    await execute({ removeIds: ids(["plate"]) });
    check(!equipped(item("plate")) && item("plate").system.location.value === item("chest").id && ap("body") === 3);
  });
  await test("Снять всё: вещи в сумках, базовая одежда остаётся", async () => {
    await execute({ removeIds: gearOf(actor).filter(i => equipped(i) && i.id !== item("shirt").id).map(i => i.id) });
    check(gearOf(actor).filter(equipped).length === 1 && equipped(item("shirt")));
    check(item("mail").system.location.value === item("chest").id);
    check(item("sword").system.location.value === item("weapons").id);
    check(ZONES.every(zone => ap(zone) === 0));
  });
  await test("Надеть комплект обратно; щит во второй руке", async () => {
    await execute({ equipIds: ids(["mail", "leather", "helmet", "sword", "shield"]) });
    check(ap("body") === 3 && ap("head") === 3 && ap("lArm") === 3);
    check(item("shield").system.offhand.value && !item("sword").system.offhand.value);
  });
  await test("Заполненный сундук блокирует снятие до записи", async () => {
    await item("chest").update({ "system.carries.value": 0 });
    try {
      let error;
      try { buildPlan(actor, { removeIds: ids(["mail"]) }); } catch (caught) { error = caught; }
      check(error?.code === "containerFull" && equipped(item("mail")));
    } finally { await item("chest").update({ "system.carries.value": 30 }); }
  });
  await test("Лимит оружия блокирует лишний двуручный меч", () => {
    let error;
    try { buildPlan(actor, { equipIds: ids(["greatsword"]) }); } catch (caught) { error = caught; }
    check(error?.code === "weaponLimit");
  });
  await test("Замена меча и щита на двуручный меч", async () => {
    await execute({ equipIds: ids(["greatsword"]), removeIds: ids(["sword", "shield"]) });
    check(equipped(item("greatsword")) && !equipped(item("sword")) && !equipped(item("shield")));
  });
  await test("Обратная замена оружия и восстановление щита", async () => {
    await execute({ equipIds: ids(["sword", "shield"]), removeIds: ids(["greatsword"]) });
    check(equipped(item("sword")) && equipped(item("shield")) && item("shield").system.offhand.value);
  });
  await test("Устаревший план отклонён без переодевания", async () => {
    const plan = buildPlan(actor, { removeIds: ids(["mail"]) });
    await item("mail").update({ "system.APdamage.body": 1 });
    let error;
    try { await executePlan(actor, plan, { canEdit: true }); } catch (caught) { error = caught; }
    check(error?.code === "stale" && equipped(item("mail")));
    await item("mail").update({ "system.APdamage.body": 0 });
  });
  await test("Без прав владельца изменение отклонено", async () => {
    let error;
    try { await executePlan(actor, buildPlan(actor, { removeIds: ids(["mail"]) }), { canEdit: false }); } catch (caught) { error = caught; }
    check(error?.code === "notOwner" && equipped(item("mail")));
  });
  await test("Урон брони через интерфейс доступен только мастеру", () => {
    let error;
    try { damageUpdate(actor, item("mail").id, "body", 1, false); } catch (caught) { error = caught; }
    check(error?.code === "gmOnly");
  });
  await test("Предложение замены сохраняет другие слои", () => check(!suggestedRemovals(actor, ids(["plate"])).includes(item("leather").id)));
  const app = await open(actor);
  await test("ApplicationV2 отрисован: шесть зон куклы", () => check(app.element.querySelectorAll(".ww-body-zone").length === 6));
  // Leave the fixture equipped for manual UI checks.
  const report = { core: game.version, system: game.system.version, actor: actor.uuid, passed: results.filter(r => r.pass).length, total: results.length, results };
  const content = `<p><b>${report.passed} / ${report.total}</b> · Foundry ${esc(report.core)} · WFRP ${esc(report.system)}</p><div style="max-height:440px;overflow:auto;font-size:14px">${results.map(r => `<p style="margin:4px 0;color:${r.pass ? "#8ab786" : "#e48f81"}">${r.pass ? "✓" : "✗"} ${esc(r.name)}${r.reason ? `: ${esc(r.reason)}` : ""}</p>`).join("")}</div>`;
  new foundry.applications.api.DialogV2({ window: { title: "WFRP Wardrobe · Живая проверка", resizable: true }, position: { width: 760 }, content, buttons: [{ action: "close", label: "Закрыть", default: true }] }).render({ force: true });
  console.info(`${ID} live results`, JSON.stringify(report));
  await actor.setFlag("world", "wardrobeLiveResults", report);
  return report;
}
