/** Development-only checks on the dedicated Wardrobe fixture through native Document/UI APIs. */
import { run as dataChecks } from "./live-check.js";
import { openEquipment } from "../scripts/module.js";
import { ID, gearOf, equipped, presetsOf, fingerprint } from "../scripts/model.js";

const esc = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
export async function run() {
  const previous = await dataChecks();
  const actor = await fromUuid(previous.actor), results = [...previous.results];
  const check = (pass, detail = "Assertion failed") => { if (!pass) throw new Error(detail); };
  const test = async (name, task) => {
    try { await task(); results.push({ name, pass: true }); }
    catch (error) { results.push({ name, pass: false, reason: error.message }); }
  };
  const item = key => actor.items.find(i => i.flags?.world?.wardrobeFixtureKey === key);
  const ids = ["mail", "leather", "helmet", "sword", "shield"].map(key => item(key).id);
  let app = await openEquipment(actor, { view: "remove" }), presetId;
  await test("Комплект: сохранение выбранных вещей, свежий снимок, предметы не меняются", async () => {
    app.presetId = presetsOf(actor).find(p => p.name === "Походный комплект")?.id ?? "";
    app.presetName = "Походный комплект";
    app.selection = new Set(ids);
    await app.action("preset-save");
    presetId = app.presetId;
    const saved = presetsOf(actor).find(p => p.id === presetId);
    check(saved && saved.itemIds.length === 5 && ids.every(id => saved.itemIds.includes(id)));
    check(!app.stale && app.rendered && app.selection.size === 5);
    app.assertFresh();
    check(gearOf(actor).filter(equipped).length === 6);
  });
  await test("Снять: список растёт по высоте и ширине, без горизонтального переполнения", async () => {
    app.setPosition({ width: 540, height: 480 }); await frame();
    const before = app.element.querySelector(".ww-candidates").getBoundingClientRect();
    check(app.element.querySelector(".ww-view").scrollWidth <= app.element.querySelector(".ww-view").clientWidth + 1);
    app.setPosition({ width: 1000, height: Math.min(920, innerHeight - 50) }); await frame();
    const after = app.element.querySelector(".ww-candidates").getBoundingClientRect();
    check(after.width > before.width + 200 && after.height > before.height + 70, `${before.width}×${before.height} → ${after.width}×${after.height}`);
  });
  await test("Снять комплект одной кнопкой: все пять вещей в своих сумках, одежда остаётся", async () => {
    await app.action("preset-apply");
    check(!app.rendered && gearOf(actor).filter(equipped).length === 1 && equipped(item("shirt")));
    check(ids.every(id => !!actor.items.get(id).system.location.value));
  });
  await test("Повторное снятие уже снятого набора ничего не меняет", async () => {
    app = await openEquipment(actor, { view: "remove" }); app.presetId = presetId;
    const before = fingerprint(actor);
    await app.action("preset-apply");
    check(app.rendered && fingerprint(actor) === before);
  });
  await test("Надеть: оба списка растут, checkbox остаётся 16×16", async () => {
    app = await openEquipment(actor, { view: "equip" }); app.presetId = presetId;
    app.setPosition({ width: 540, height: 480 }); await frame();
    const small = app.element.querySelector(".ww-candidates").getBoundingClientRect();
    const smallAlso = app.element.querySelector(".ww-also-remove").getBoundingClientRect();
    check(app.element.querySelector(".ww-view").scrollWidth <= app.element.querySelector(".ww-view").clientWidth + 1);
    app.setPosition({ width: 1000, height: Math.min(920, innerHeight - 50) }); await frame();
    const large = app.element.querySelector(".ww-candidates").getBoundingClientRect();
    const largeAlso = app.element.querySelector(".ww-also-remove").getBoundingClientRect();
    check(large.width > small.width + 200 && large.height > small.height + 10 && largeAlso.height > smallAlso.height + 5, `${small.height}/${smallAlso.height} → ${large.height}/${largeAlso.height}`);
    for (const box of app.element.querySelectorAll('input[type="checkbox"]')) {
      const r = box.getBoundingClientRect(); check(r.width === 16 && r.height === 16, `Checkbox ${r.width}×${r.height}`);
    }
  });
  await test("Надеть комплект сохраняет уже надетый меч из того же набора", async () => {
    await item("sword").update({ "system.equipped.value": true, "system.location.value": "" });
    await app.start("equip"); app.presetId = presetId;
    await app.action("preset-apply");
    check(!app.rendered && gearOf(actor).filter(equipped).length === 6);
    check(ids.every(id => equipped(actor.items.get(id)) && actor.items.get(id).system.location.value === ""));
  });
  await test("Удаление отдельного тестового набора сохраняет вещи и основной комплект", async () => {
    app = await openEquipment(actor, { view: "remove" }); app.presetId = ""; app.presetName = "Проверка удаления";
    app.selection = new Set([item("sword").id]);
    await app.action("preset-save"); const temporary = app.presetId;
    await app.action("preset-delete");
    check(!presetsOf(actor).some(p => p.id === temporary) && presetsOf(actor).some(p => p.id === presetId));
    check(equipped(item("sword")) && !app.stale); app.assertFresh();
  });
  app = await openEquipment(actor, { view: "remove" });
  app.presetId = presetId; app.presetName = "Походный комплект"; app.setPosition({ width: 760, height: 710 });
  await app.render({ force: true });
  const report = { core: game.version, system: game.system.version, actor: actor.uuid, total: results.length, passed: results.filter(r => r.pass).length, results };
  await actor.setFlag("world", "wardrobePresetResults", report);
  await app.start("remove");
  new foundry.applications.api.DialogV2({ window: { title: "Wardrobe · Комплекты 0.4.0", resizable: true }, position: { width: 780 }, content: `<p><b>${report.passed} / ${report.total}</b> · Foundry ${game.version} · WFRP ${game.system.version}</p><div style="max-height:440px;overflow:auto">${results.map(r => `<p>${r.pass ? "✓" : "✗"} ${esc(r.name)}${r.reason ? ": " + esc(r.reason) : ""}</p>`).join("")}</div>`, buttons: [{ action: "close", label: "Закрыть", default: true }] }).render({ force: true });
  return report;
}
