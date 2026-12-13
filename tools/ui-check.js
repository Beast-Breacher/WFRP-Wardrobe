/** Development-only visual/layout checks. Run through a Foundry script macro as GM. */
import { run as dataChecks } from "./live-check.js";
import { open, openEquipment } from "../scripts/module.js";
import { gearOf, equipped } from "../scripts/model.js";

export async function run() {
  const previous = await dataChecks();
  const actor = await fromUuid(previous.actor), results = [...previous.results];
  const check = (pass, detail = "Assertion failed") => { if (!pass) throw new Error(detail); };
  const test = async (name, task) => {
    try { await task(); results.push({ name, pass: true }); }
    catch (error) { results.push({ name, pass: false, reason: error.message }); }
  };
  const gm = await open(actor);
  await test("Кукла: шесть зон, отдельное окно и центровка галочек урона", () => {
    check(gm.element.querySelectorAll(".ww-body-zone").length === 6);
    check(!gm.element.querySelector(".ww-picker"));
    for (const button of gm.element.querySelectorAll('[data-ww-action="damage-save"]')) {
      const icon = button.querySelector("i"), a = button.getBoundingClientRect(), b = icon.getBoundingClientRect();
      check(Math.abs(a.x + a.width / 2 - b.x - b.width / 2) <= 1 && Math.abs(a.y + a.height / 2 - b.y - b.height / 2) <= 1, "Icon is not centred");
    }
  });
  for (const width of [700, 540]) for (const view of ["equip", "remove", "settings"]) await test(`${view}, ${width}px: отдельное окно без куклы и горизонтального переполнения`, async () => {
    const app = await openEquipment(actor, { view });
    app.setPosition({ width });
    check(!app.element.querySelector(".ww-sidebar, .ww-mannequin, [data-ww-action=overview]"));
    const main = app.element.querySelector(".ww-view");
    check(main.scrollWidth <= main.clientWidth + 1, `Overflow: ${main.scrollWidth} / ${main.clientWidth}`);
    for (const box of app.element.querySelectorAll('input[type="checkbox"]')) {
      const r = box.getBoundingClientRect(); check(r.width === 16 && r.height === 16, "Checkbox size");
    }
  });
  let app = await openEquipment(actor, { view: "remove" });
  await test("Снять всё → просмотр → применить: окно закрывается, одежда остаётся", async () => {
    await app.action("remove-all"); await app.action("preview"); await app.action("apply");
    check(!app.rendered && gearOf(actor).filter(equipped).length === 1);
  });
  await test("Надеть комплект → применить: окно закрывается, все вещи возвращены", async () => {
    app = await openEquipment(actor, { view: "equip" });
    for (const item of actor.items.filter(i => ["mail", "leather", "helmet", "sword", "shield"].includes(i.flags?.world?.wardrobeFixtureKey))) app.selection.add(item.id);
    app.syncRemovals(); await app.action("preview"); await app.action("apply");
    check(!app.rendered && gearOf(actor).filter(equipped).length === 6);
  });
  await test("Сохранение хранилищ закрывает окно без ложного предупреждения", async () => {
    app = await openEquipment(actor, { view: "settings" }); await app.action("save-settings"); check(!app.rendered);
  });
  await test("В инвентаре ровно три кнопки: надеть, снять, хранилища", async () => {
    await actor.sheet.render({ force: true });
    const buttons = actor.sheet.element.querySelectorAll(".ww-inventory-toolbar button");
    check(buttons.length === 3, `Buttons: ${buttons.length}`);
  });
  const report = { core: game.version, system: game.system.version, actor: actor.uuid, total: results.length, passed: results.filter(r => r.pass).length, results };
  await actor.setFlag("world", "wardrobeUIResults", report);
  const content = `<p><b>${report.passed} / ${report.total}</b> · Foundry ${game.version} · WFRP ${game.system.version}</p><div style="max-height:440px;overflow:auto">${results.map(r => `<p>${r.pass ? "✓" : "✗"} ${r.name}${r.reason ? ": " + r.reason : ""}</p>`).join("")}</div>`;
  new foundry.applications.api.DialogV2({ window: { title: "Wardrobe · Проверка интерфейса", resizable: true }, position: { width: 780 }, content, buttons: [{ action: "close", label: "Закрыть", default: true }] }).render({ force: true });
  return report;
}
