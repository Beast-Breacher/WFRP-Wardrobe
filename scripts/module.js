import { ID } from "./model.js";
import { WardrobeApp, EquipmentApp, canEdit, reportError } from "./app.js";
import { t } from "./strings.js";

let application;
const equipmentApplications = new Map();
let refreshTimer;
let activated = false;
export async function open(actor, { view = "overview" } = {}) {
  if (game.system.id !== "wfrp4e") return ui.notifications.error(t("unsupported"));
  if (!game.user.isGM) return ui.notifications.warn(t("gmOverviewOnly"));
  if (view !== "overview") return openEquipment(actor, { view });
  if (typeof actor === "string") actor = await fromUuid(actor);
  if (!actor) actor = canvas?.tokens?.controlled?.find(token => canEdit(token.actor))?.actor ?? game.user.character;
  if (actor && !canEdit(actor)) return ui.notifications.warn(t("notOwner"));
  application ??= new WardrobeApp(actor);
  if (actor) application.actor = actor;
  if (!application.actor) application.actor = application.actors()[0];
  await application.start(view);
  application.bringToFront();
  return application;
}
export async function openEquipment(actor, { view = "equip" } = {}) {
  if (game.system.id !== "wfrp4e") return ui.notifications.error(t("unsupported"));
  if (typeof actor === "string") actor = await fromUuid(actor);
  actor ??= game.user.character ?? globalThis.canvas?.tokens?.controlled?.find(token => canEdit(token.actor))?.actor;
  if (!canEdit(actor)) return ui.notifications.warn(t("notOwner"));
  if (!["equip", "remove", "settings"].includes(view)) return ui.notifications.warn(t("gmOverviewOnly"));
  let app = equipmentApplications.get(actor.uuid);
  if (!app) { app = new EquipmentApp(actor); equipmentApplications.set(actor.uuid, app); }
  await app.start(view);
  app.bringToFront();
  return app;
}
export async function createMacro() {
  if (!game.user.isGM) return ui.notifications.warn(t("gmOnly"));
  let macro = game.macros.find(m => m.flags?.[ID]?.launcher || m.flags?.world?.wfrp4eWardrobeLauncher);
  if (!macro) macro = await (foundry.documents.Macro ?? globalThis.Macro).create({
    name: t("title"), type: "script", img: "icons/equipment/chest/breastplate-collared-steel.webp",
    command: 'const wardrobe = await import(foundry.utils.getRoute("modules/wfrp4e-wardrobe/scripts/module.js")); wardrobe.activate(); await wardrobe.open();',
    ownership: { default: 0 }, flags: { world: { wfrp4eWardrobeLauncher: true } }
  });
  ui.notifications.info(t("macroCreated"));
  macro.sheet.render({ force: true });
  return macro;
}
export function injectToolbar(sheet, html) {
  const actor = sheet.actor ?? sheet.document;
  if (!actor || !canEdit(actor) || !["character", "npc", "creature"].includes(actor.type)) return;
  const root = html instanceof HTMLElement ? html : html?.[0] ?? sheet.element?.[0] ?? sheet.element;
  // WFRP 9.6 and 10.1 use the trappings tab and the same encumbrance section.
  const inventory = root?.querySelector('section[data-tab="inventory"], section[data-tab="trappings"]')
    ?? root?.querySelector('.encumbrance-section')?.parentElement;
  if (!inventory || inventory.querySelector(".ww-inventory-toolbar")) return;
  const toolbar = document.createElement("div");
  toolbar.className = "ww-inventory-toolbar";
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", t("toolbarHint"));
  for (const [view, title, icon] of [["equip", "equip", "shirt"], ["remove", "remove", "box-open"], ["settings", "storage", "suitcase"]]) {
    const button = document.createElement("button");
    button.type = "button";
    const glyph = document.createElement("i");
    glyph.className = `fa-solid fa-${icon}`;
    glyph.setAttribute("aria-hidden", "true");
    button.append(glyph, document.createTextNode(` ${t(title)}`));
    button.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); openEquipment(actor, { view }).catch(reportError); });
    toolbar.append(button);
  }
  inventory.prepend(toolbar);
}
function refresh(document) {
  const applications = [application, ...equipmentApplications.values()].filter(app => app?.rendered);
  if (!applications.length) return;
  const actor = document?.documentName === "Actor" ? document : document?.actor ?? document?.parent;
  if (applications.some(app => actor?.uuid === app.actor?.uuid) || document?.documentName === "Actor") {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => applications.forEach(app => Promise.resolve(app.invalidate()).catch(reportError)), 80);
  }
}
function registerAPI() {
  if (game.modules.has(ID)) game.modules.get(ID).api = { open, openEquipment, createMacro };
  game.wfrp4eWardrobe = { open, openEquipment, createMacro };
}
export function activate() {
  if (activated) return;
  activated = true;
  registerAPI();
  // A launcher macro can also use the files immediately, before a server restart discovers the new module.
  if (!document.querySelector('link[data-ww-styles], link[href*="wfrp4e-wardrobe/styles/wardrobe.css"]')) {
    const link = document.createElement("link");
    link.rel = "stylesheet"; link.dataset.wwStyles = "true";
    link.href = new URL("../styles/wardrobe.css", import.meta.url).href;
    document.head.append(link);
  }
  for (const hook of ["renderActorSheetV2", "renderBaseWFRP4eActorSheet", "renderActorSheet"]) Hooks.on(hook, injectToolbar);
  for (const kind of ["Actor", "Item", "ActiveEffect"]) for (const operation of ["create", "update", "delete"]) Hooks.on(`${operation}${kind}`, refresh);
  for (const operation of ["create", "update", "delete"]) Hooks.on(`${operation}Folder`, folder => {
    if (folder.type === "Actor" && !folder.pack && application?.rendered) Promise.resolve(application.invalidate()).catch(reportError);
  });
  Hooks.on("updateUser", () => [application, ...equipmentApplications.values()].forEach(app => Promise.resolve(app?.invalidate()).catch(reportError)));
  Hooks.on("deleteActor", actor => {
    if (application?.actor?.uuid === actor.uuid) { application.actor = null; application.start("overview").catch(reportError); }
    const app = equipmentApplications.get(actor.uuid);
    if (app) { app.close(); equipmentApplications.delete(actor.uuid); }
  });
  for (const actor of game.actors.contents) for (const app of Object.values(actor.apps ?? {})) if (app.rendered) injectToolbar(app, app.element);
}
// Register before ready: Foundry renders scene controls while initializing the canvas.
Hooks.on("getSceneControlButtons", controls => {
    if (!game.user.isGM) return;
    const tokens = controls.tokens ?? controls.token;
    if (!tokens?.tools) return;
    tokens.tools.wwWardrobe = {
      name: "wwWardrobe", title: t("title"), icon: "fa-solid fa-user-shield", button: true,
      visible: true, order: Object.keys(tokens.tools).length, onChange: () => open().catch(reportError)
    };
});
if (game.ready) activate();
else { Hooks.once("init", registerAPI); Hooks.once("ready", activate); }
