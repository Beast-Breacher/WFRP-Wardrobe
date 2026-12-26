import { ID, ZONES, WardrobeError, itemsOf, gearOf, itemKind, category, equipped, covers, currentAP, durable,
  prefsOf, presetsOf, presetUpdate, presetDelete, buildPresetPlan, armourView, containerPath, containerRepairUpdate, fingerprint, suggestedRemovals, buildPlan, executePlan, damageUpdate, validatePreferences } from "./model.js";
import { t } from "./strings.js";
import { silhouette as shapes, anchors, outline, viewBox, drawOrder } from "./mannequin.js";

export const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const e = escapeHTML;
const label = (key, values) => e(t(key, values));
const btn = (action, text, icon = "", attrs = "") => `<button type="button" data-ww-action="${action}" ${attrs}>${icon ? `<i class="fa-solid fa-${icon}" aria-hidden="true"></i>` : ""}${label(text)}</button>`;
const check = condition => condition ? " checked" : "";
export function reportError(error) {
  console.error(`${ID} |`, error);
  ui.notifications.error(error instanceof WardrobeError ? t(error.code, error.details) : t("error", { reason: error.message }));
}
export const canEdit = actor => !!actor && (game.user.isGM || actor.isOwner);
const ruleLimit = () => !!game.settings.get("wfrp4e", "limitEquippedWeapons");
const folderId = folder => typeof folder === "string" ? folder : folder?.id ?? folder?._id ?? "";
const folderParent = folder => folder.folder ?? folder._source?.folder;
const actorSearch = value => String(value ?? "").trim().toLocaleLowerCase().replaceAll("ё", "е");

/** Only populated Actor folders and their ancestors, with safe handling of missing/cyclic parents. */
export function actorFolderTree(actors, folders = []) {
  const documents = new Map(Array.from(folders?.contents ?? folders).filter(f => !f.type || f.type === "Actor").map(f => [folderId(f), f]));
  for (const actor of actors) {
    let folder = actor.folder ?? actor._source?.folder;
    const visited = new Set();
    while (folder && typeof folder === "object" && folderId(folder) && !visited.has(folderId(folder))) {
      visited.add(folderId(folder)); documents.set(folderId(folder), folder); folder = folderParent(folder);
    }
  }
  const used = new Set();
  for (const actor of actors) {
    let id = folderId(actor.folder ?? actor._source?.folder);
    const visited = new Set();
    while (documents.has(id) && !visited.has(id)) { visited.add(id); used.add(id); id = folderId(folderParent(documents.get(id))); }
  }
  const nodes = new Map([...used].map(id => { const folder = documents.get(id); return [id, { id, name: folder.name ?? "", sort: Number(folder.sort) || 0, parentId: folderId(folderParent(folder)), actors: [], children: [], count: 0 }]; }));
  const root = { actors: [], children: [] };
  for (const actor of actors) (nodes.get(folderId(actor.folder ?? actor._source?.folder)) ?? root).actors.push(actor);
  for (const node of nodes.values()) {
    let parent = nodes.get(node.parentId), cursor = parent;
    const visited = new Set([node.id]);
    while (cursor) { if (visited.has(cursor.id)) { parent = null; break; } visited.add(cursor.id); cursor = nodes.get(cursor.parentId); }
    (parent ?? root).children.push(node);
  }
  const sort = branch => {
    branch.actors.sort((a, b) => a.name.localeCompare(b.name));
    branch.children.sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
    branch.count = branch.actors.length + branch.children.reduce((count, child) => count + sort(child), 0);
    return branch.count;
  };
  sort(root);
  return root;
}

export function mannequin(zones, selected) {
  return `<svg class="ww-mannequin" viewBox="${viewBox}" role="group" aria-label="${label("chooseZone")}">
    <defs><clipPath id="ww-human-outline"><path d="${outline}"/></clipPath></defs>
    ${drawOrder.map(zone => zones.find(z => z.zone === zone)).filter(Boolean).map(z => {
      const [x, y] = anchors[z.zone];
      const ratio = Math.max(0, Math.min(1, z.ratio));
      const hue = ratio <= 0.25 ? 0 : ratio <= 0.5 ? (ratio - 0.25) * 128 : 32 + (ratio - 0.5) * 146;
      const fill = z.max ? `hsl(${Math.round(hue)} 33% 72%)` : "#b9b3a5";
      return `<g class="ww-body-zone ${z.zone === selected ? "is-selected" : ""}" role="button" tabindex="0" data-ww-action="zone" data-zone="${z.zone}" aria-label="${label(z.zone)}: ${z.value} ${label("ap")}, ${label(z.state)}" aria-pressed="${z.zone === selected}">
        <title>${label(z.zone)} · ${z.value} ${label("ap")} · ${label(z.state)}</title>
        <path d="${shapes[z.zone]}" fill="${fill}" clip-path="url(#ww-human-outline)"/>
        <circle cx="${x}" cy="${y}" r="30"/><text x="${x}" y="${y + 11}" text-anchor="middle">${z.value}</text></g>`;
    }).join("")}
    <path class="ww-silhouette-outline" d="${outline}"/>
  </svg>`;
}

export class WardrobeApp extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "wfrp4e-wardrobe", classes: ["wfrp4e", "ww-window"], tag: "div",
    window: { title: "Equipment & Armour", icon: "fa-solid fa-user-shield", resizable: true },
    position: { width: 1040, height: 720 }
  };
  constructor(actor, options = {}) {
    super(options);
    this.actor = actor;
    this.zone = "body";
    this.view = "overview";
    this.includeNPCs = false;
    this.actorQuery = "";
    this.collapsedFolders = new Set();
    this.selection = new Set();
    this.removals = new Set();
    this.manualRemovals = new Map();
    this.autoReplace = true;
    this.query = "";
    this.filterCategory = "";
    this.presetId = "";
    this.presetName = "";
    this.presetEditorOpen = false;
    this.pending = false;
    this.stale = false;
  }
  get title() { return t("title"); }
  get masterView() { return true; }
  actors() {
    const actors = game.actors.contents.filter(a => ["character", "npc", "creature"].includes(a.type)
      && (game.user.isGM ? this.includeNPCs || a.type === "character" : a.isOwner));
    if (this.actor && !actors.some(a => a.uuid === this.actor.uuid) && canEdit(this.actor)) actors.unshift(this.actor);
    return actors.sort((a, b) => a.name.localeCompare(b.name));
  }
  async _prepareContext() {
    if (this.masterView && !game.user.isGM) throw new WardrobeError("gmOverviewOnly");
    if (this.actor && !canEdit(this.actor)) this.actor = null;
    this.actor ??= this.actors()[0];
    return {};
  }
  async _renderHTML() { return this.html(); }
  _replaceHTML(result, content) { content.innerHTML = result; }
  async _onRender(context, options) {
    await super._onRender(context, options);
    const root = this.element.querySelector(".ww-root");
    root.addEventListener("click", event => {
      const target = event.target.closest("[data-ww-action]");
      if (!target || target.disabled || this.pending) return;
      event.preventDefault();
      event.stopPropagation();
      this.action(target.dataset.wwAction, target).catch(reportError);
    });
    root.addEventListener("keydown", event => {
      const target = event.target.closest(".ww-body-zone");
      if (target && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); target.dispatchEvent(new MouseEvent("click", { bubbles: true })); }
    });
    root.addEventListener("submit", event => event.preventDefault());
    root.addEventListener("change", event => this.changed(event).catch(reportError));
    root.querySelector("[data-ww-search]")?.addEventListener("input", event => { this.query = event.target.value; this.filterRows(); });
    root.querySelector("[data-ww-actor-search]")?.addEventListener("input", event => { this.actorQuery = event.target.value; this.filterActors(); });
    root.querySelector("[data-ww-preset-name]")?.addEventListener("input", event => { this.presetName = event.target.value; });
    root.querySelector("[data-ww-preset-editor]")?.addEventListener("toggle", event => { this.presetEditorOpen = event.target.open; });
    this.filterRows();
    this.filterActors();
  }
  html() {
    if (this.masterView && !game.user.isGM) throw new WardrobeError("gmOverviewOnly");
    return `<div class="ww-root" aria-busy="${this.pending}">
      <aside class="ww-sidebar"><h2>${label("group")}</h2>
      <div class="ww-actor-search"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i><input type="search" data-ww-actor-search placeholder="${label("actorSearch")}" aria-label="${label("actorSearch")}" value="${e(this.actorQuery)}"></div>
      ${game.user.isGM ? `<label class="ww-checkbox ww-npc"><input type="checkbox" data-ww-npc${check(this.includeNPCs)}>${label("allActors")}</label>` : ""}
      <nav aria-label="${label("chooseActor")}">${this.actorTreeHTML()}<p class="ww-empty ww-no-actors" hidden>${label("noActorMatches")}</p></nav>
      ${game.user.isGM ? `<div class="ww-sidebar-footer">${btn("macro", "createMacro", "scroll")}</div>` : ""}</aside>
      <main class="ww-main">${this.actor ? this.actorHTML() : `<p class="ww-empty">${label("noActors")}</p>`}</main>
    </div>`;
  }
  actorTreeHTML() {
    const tree = actorFolderTree(this.actors(), game.folders ?? []);
    const actorButton = a => `<button type="button" class="ww-actor ${a.uuid === this.actor?.uuid ? "is-active" : ""}" data-ww-actor-entry data-ww-actor-name="${e(actorSearch(a.name))}" data-ww-action="actor" data-uuid="${e(a.uuid)}" aria-pressed="${a.uuid === this.actor?.uuid}"><img src="${e(a.img)}" alt=""><span>${e(a.name)}${a.isToken ? " <small>Token</small>" : ""}</span></button>`;
    const folderHTML = node => `<section class="ww-actor-folder" data-ww-folder="${e(node.id)}"><button type="button" class="ww-folder-toggle" data-ww-action="folder" data-folder="${e(node.id)}" aria-expanded="${!this.collapsedFolders.has(node.id)}"><i class="fa-solid fa-chevron-down ww-folder-chevron" aria-hidden="true"></i><i class="fa-solid fa-folder" aria-hidden="true"></i><span>${e(node.name)}</span><small data-ww-folder-count>${node.count}</small></button><div class="ww-folder-children" ${this.collapsedFolders.has(node.id) ? "hidden" : ""}>${node.children.map(folderHTML).join("")}${node.actors.map(actorButton).join("")}</div></section>`;
    return `${tree.children.map(folderHTML).join("")}${tree.actors.length && tree.children.length ? `<div class="ww-unfiled-label">${label("unfiledActors")}</div>` : ""}${tree.actors.map(actorButton).join("")}`;
  }
  filterActors() {
    if (!this.masterView) return;
    const nav = this.element.querySelector('.ww-sidebar nav');
    if (!nav) return;
    const query = actorSearch(this.actorQuery);
    const rows = Array.from(nav.querySelectorAll("[data-ww-actor-entry]"));
    for (const row of rows) row.hidden = !!query && !row.dataset.wwActorName.includes(query);
    for (const folder of Array.from(nav.querySelectorAll("[data-ww-folder]")).reverse()) {
      const matches = Array.from(folder.querySelectorAll("[data-ww-actor-entry]")).filter(row => !row.hidden).length;
      folder.hidden = matches === 0;
      const toggle = folder.querySelector(".ww-folder-toggle"), children = folder.querySelector(".ww-folder-children");
      const expanded = !!query || !this.collapsedFolders.has(folder.dataset.wwFolder);
      toggle.setAttribute("aria-expanded", String(expanded)); children.hidden = !expanded;
      folder.querySelector("[data-ww-folder-count]").textContent = String(matches);
    }
    const empty = nav.querySelector(".ww-no-actors");
    if (empty) empty.hidden = rows.some(row => !row.hidden);
    const unfiled = nav.querySelector(".ww-unfiled-label");
    if (unfiled) unfiled.hidden = !rows.some(row => !row.hidden && !row.closest("[data-ww-folder]"));
  }
  actorHTML() {
    const actor = this.actor;
    return `<header class="ww-header"><img src="${e(actor.img)}" alt=""><div><h1>${e(actor.name)}</h1><span class="ww-sync"><i class="fa-solid fa-circle" aria-hidden="true"></i> ${label("live")}</span></div>${btn("sheet", "sheet", "address-book")}</header>
      <div class="ww-toolbar">${[["equip", "equip", "shirt"], ["remove", "remove", "box-open"], ["settings", "storage", "suitcase"]].map(([view, text, icon]) => btn(this.masterView ? `equipment-${view}` : view, text, icon, `class="${!this.masterView && this.view === view ? "is-active" : ""}"`)).join("")}${btn("refresh", "refresh", "arrows-rotate", "class=\"ww-refresh\"")}</div>
      <div class="ww-stale" role="status" ${this.stale ? "" : "hidden"}>${label("staleNotice")}</div>
      <div class="ww-view">${this.view === "overview" ? this.overviewHTML() : this.view === "settings" ? this.settingsHTML() : this.view === "review" ? this.reviewHTML() : this.pickerHTML()}</div>`;
  }
  overviewHTML() {
    if (!game.user.isGM) throw new WardrobeError("gmOverviewOnly");
    const zones = armourView(this.actor), selected = zones.find(z => z.zone === this.zone);
    const gear = gearOf(this.actor).filter(equipped);
    return `<div class="ww-overview"><section class="ww-doll-panel"><div class="ww-panel-heading"><h2>${label("armour")}</h2><span>${label("ap")}</span></div>
      <div class="ww-doll-stage">${mannequin(zones, this.zone)}</div>
      <p class="ww-facing">${label("facing")}</p><div class="ww-legend">${["intact", "damaged", "critical", "none"].map(state => `<span><i class="ww-dot ${state}"></i>${label(state)}</span>`).join("")}</div>
      <div class="ww-zone-summary">${zones.map(z => `<button type="button" data-ww-action="zone" data-zone="${z.zone}" class="${this.zone === z.zone ? "is-active" : ""}" title="${e(z.layers.map(i => i.name).join(" · ") || t("none"))}"><i class="ww-dot ${z.state}"></i><span>${label(z.zone)}</span><strong>${z.value}</strong><small>${z.layers.map(i => e(i.name)).join(" · ") || label("none")}</small></button>`).join("")}</div></section>
      <section class="ww-detail-panel"><div class="ww-panel-heading"><h2>${label(this.zone)}</h2><span class="ww-ap-total" title="${label("totalAP")}">${selected.value} ${label("ap")}</span></div>
      <div class="ww-zone-condition"><span class="ww-dot ${selected.state}"></span>${label(selected.state)}<span>${selected.remaining} / ${selected.max}</span></div>
      ${selected.extra ? `<p class="ww-note">${label("extra")}: ${selected.extra > 0 ? "+" : ""}${selected.extra} ${label("ap")}</p>` : ""}
      <div class="ww-layers">${selected.layers.length ? selected.layers.map(i => this.layerHTML(i)).join("") : `<p class="ww-empty">${label("noArmour")}</p>`}</div>
      <p class="ww-note">${label(game.user.isGM ? "damageHint" : "viewOnly")}</p>
      <div class="ww-panel-heading ww-worn-heading"><h2>${label("worn")}</h2><span>${gear.length}</span></div>
      <div class="ww-worn-list">${gear.length ? gear.map(i => `<div class="ww-worn-row"><img src="${e(i.img)}" alt=""><button type="button" class="ww-item-link" data-ww-action="item" data-id="${e(i.id)}">${e(i.name)}</button><span class="ww-item-meta">${category(i) === "armour" ? covers(i).map(z => label(z)).join(", ") : label(category(i))}</span>${category(i) === "weapon" && i.system.damageToItem?.value ? `<span class="ww-damage-badge" title="${label("itemDamage", { value: i.system.damageToItem.value })}">${e(i.system.damageToItem.value)} <i class="fa-solid fa-hammer"></i></span>` : ""}</div>`).join("") : `<p class="ww-empty">${label("noGear")}</p>`}</div>
      <p class="ww-note ww-shield">${label("shield")}: ${e(this.actor.system.status?.armour?.shield ?? 0)} ${label("ap")}</p></section></div>`;
  }
  layerHTML(item) {
    const max = Number(item.system.AP[this.zone]), damage = Number(item.system.APdamage?.[this.zone] ?? 0), dur = durable(item);
    return `<article class="ww-layer"><div class="ww-layer-title"><img src="${e(item.img)}" alt=""><button type="button" class="ww-item-link" data-ww-action="item" data-id="${e(item.id)}">${e(item.name)}</button><b>${currentAP(item, this.zone)} / ${max}</b></div>
      <div class="ww-meter" role="meter" aria-label="${label("condition")}" aria-valuenow="${currentAP(item, this.zone)}" aria-valuemin="0" aria-valuemax="${max}"><span style="width:${100 * Math.min(1, currentAP(item, this.zone) / max)}%"></span></div>
      ${covers(item).length > 1 ? `<p class="ww-note">${covers(item).map(z => label(z)).join(" · ")}</p>` : ""}
      ${dur ? `<p class="ww-note">${label("durableHint", { value: dur })}</p>` : ""}
      <div class="ww-damage-controls"><span>${label("damage")}</span>${game.user.isGM ? `<button type="button" data-ww-action="damage-step" data-id="${e(item.id)}" data-step="-1" aria-label="${label("damageMinus")}" ${damage <= 0 ? "disabled" : ""}>−</button><input type="number" min="0" max="${max + dur}" step="1" value="${damage}" data-ww-damage="${e(item.id)}" aria-label="${label("damage")}"><button type="button" data-ww-action="damage-step" data-id="${e(item.id)}" data-step="1" aria-label="${label("damagePlus")}" ${damage >= max + dur ? "disabled" : ""}>+</button><button type="button" data-ww-action="damage-save" data-id="${e(item.id)}" aria-label="${label("damageSave")}"><i class="fa-solid fa-check"></i></button>` : `<b>${damage}</b>`}</div></article>`;
  }
  pickerHTML() {
    const isEquip = this.view === "equip", prefs = prefsOf(this.actor);
    const candidates = gearOf(this.actor).filter(i => isEquip ? !equipped(i) && Number(i.system.quantity?.value ?? 1) > 0 : equipped(i));
    const worn = gearOf(this.actor).filter(equipped);
    return `<section class="ww-picker"><h2>${label(isEquip ? "pickEquip" : "pickRemove")}</h2>
      ${this.presetsHTML()}
      <div class="ww-search"><input type="search" data-ww-search placeholder="${label("search")}" aria-label="${label("search")}" value="${e(this.query)}"><select data-ww-category aria-label="${label("allCategories")}"><option value="">${label("allCategories")}</option>${["armour", "weapon", "clothing"].map(c => `<option value="${c}" ${this.filterCategory === c ? "selected" : ""}>${label(c)}</option>`).join("")}</select></div>
      <div class="ww-selection-tools">${btn("select-visible", "selectAll")}${btn("clear", "clear")}${!isEquip ? btn("remove-all", "removeAll") : ""}<span data-ww-count>${label("selected", { count: this.selection.size })}</span></div>
      <div class="ww-candidates">${candidates.map(i => this.candidateHTML(i, this.selection.has(i.id), false, prefs)).join("")}${!candidates.length ? `<p class="ww-empty">${label("noCandidates")}</p>` : ""}<p class="ww-empty ww-no-matches" hidden>${label("noCandidates")}</p></div>
      ${isEquip ? `<label class="ww-checkbox ww-replace"><input type="checkbox" data-ww-replace${check(this.autoReplace)}>${label("replace")}</label><p class="ww-note">${label("replaceHint")}</p><h3>${label("removeAlso")}</h3><div class="ww-also-remove">${worn.map(i => this.candidateHTML(i, this.removals.has(i.id), true, prefs)).join("") || `<p class="ww-empty">${label("noGear")}</p>`}</div>` : `<p class="ww-note">${label("keepHint")}</p>`}
      <footer class="ww-footer">${btn("close", "cancel")}${btn("preview", "preview", "list-check", 'class="ww-primary"')}</footer></section>`;
  }
  presetsHTML() {
    const presets = presetsOf(this.actor), selected = presets.find(p => p.id === this.presetId);
    const retained = this.retainedPresetItems().length;
    return `<div class="ww-presets"><div class="ww-preset-row"><select data-ww-preset aria-label="${label("preset")}"><option value="">${label("presetNew")}</option>${presets.map(p => `<option value="${e(p.id)}" ${p.id === this.presetId ? "selected" : ""}>${e(p.name)} (${p.itemIds.length})</option>`).join("")}</select>${btn("preset-apply", this.view === "equip" ? "presetEquip" : "presetRemove", this.view === "equip" ? "shirt" : "box-open", `class="ww-primary" ${!selected || this.stale ? "disabled" : ""}`)}</div>
      <details class="ww-preset-editor" data-ww-preset-editor ${this.presetEditorOpen ? "open" : ""}><summary>${label("presetManage")}</summary><div class="ww-preset-row"><input type="text" data-ww-preset-name maxlength="80" placeholder="${label("presetNamePlaceholder")}" aria-label="${label("presetNamePlaceholder")}" value="${e(this.presetName)}">${btn("preset-save", "presetSave", "floppy-disk", this.stale ? "disabled" : "")}</div><div class="ww-preset-row">${btn("preset-load", "presetLoad", "list-check", !selected ? "disabled" : "")}${btn("preset-delete", "presetDelete", "trash", !selected || this.stale ? "disabled" : "")}</div><p class="ww-note">${label("presetHint")}</p>${retained ? `<p class="ww-note">${label("presetRetained", { count: retained })}</p>` : ""}</details></div>`;
  }
  retainedPresetItems() {
    const preset = presetsOf(this.actor).find(p => p.id === this.presetId);
    return preset ? gearOf(this.actor).filter(i => preset.itemIds.includes(i.id) && (this.view === "equip" ? equipped(i) : !equipped(i))).map(i => i.id) : [];
  }
  selectedPreset() {
    const preset = presetsOf(this.actor).find(p => p.id === this.presetId);
    if (!preset) throw new WardrobeError("presetMissing");
    return preset;
  }
  candidateHTML(item, selected, removing, prefs) {
    const path = containerPath(this.actor, item), cat = category(item);
    return `<label class="ww-candidate" ${removing ? "" : `data-ww-row data-name="${e(item.name.toLocaleLowerCase())}" data-category="${cat}"`}>
      <input type="checkbox" data-ww-${removing ? "removal" : "selection"}="${e(item.id)}"${check(selected)}><img src="${e(item.img)}" alt=""><span class="ww-candidate-name">${e(item.name)}<small>${cat === "armour" ? covers(item).map(z => label(z)).join(" · ") : label(cat)}</small><small class="${path.invalid ? "ww-warning-text" : ""}">${path.invalid ? label("invalidPath") : path.names.length ? e(path.names.join(" / ")) : label("inventory")}</small></span><span class="ww-quantity" title="${label("quantity")}">×${e(item.system.quantity?.value ?? 1)}</span>${prefs.keep.includes(item.id) ? `<span class="ww-keep-badge">${label("keptBadge")}</span>` : ""}</label>`;
  }
  settingsHTML() {
    const prefs = this.settingsDraft ?? prefsOf(this.actor), all = itemsOf(this.actor), containers = all.filter(i => itemKind(i) === "container"), clothing = all.filter(i => category(i) === "clothing");
    const slots = ["head", "neck", "shoulders", "back", "body", "arms", "hands", "waist", "ring1", "ring2", "feet"];
    const warnings = new Map();
    for (const id of Object.values(prefs.containers)) {
      const selected = containers.find(c => c.id === id);
      if (!selected) continue;
      const path = containerPath(this.actor, selected);
      if (!path.invalid) continue;
      const faulty = containers.find(c => c.id === path.reference) ?? selected;
      const key = path.reason === "self" ? faulty.id : selected.id;
      warnings.set(key, `<div class="ww-warning ww-container-warning"><p>${label(path.reason === "self" ? "selfContainerHint" : "invalidContainerHint", { name: path.reason === "self" ? faulty.name : selected.name })}</p>${path.reason === "self" ? btn("repair-container", "repairContainer", "link-slash", `data-id="${e(faulty.id)}"`) : ""}</div>`);
    }
    return `<section class="ww-settings"><h2>${label("options")}</h2><p>${label("storageHint")}</p>
      <div class="ww-storage-grid">${["armour", "weapon", "clothing"].map(cat => `<label><span>${label(cat)}</span><select data-ww-storage="${cat}"><option value="">${label("inventory")}</option>${containers.map(c => `<option value="${e(c.id)}" ${prefs.containers[cat] === c.id ? "selected" : ""}>${e([...containerPath(this.actor, c).names, c.name].join(" / "))} (${e(c.system.carries?.value ?? 0)})</option>`).join("")}${prefs.containers[cat] && !containers.some(c => c.id === prefs.containers[cat]) ? `<option value="${e(prefs.containers[cat])}" selected disabled>${label("missingContainer")}</option>` : ""}</select></label>`).join("")}</div>
      ${[...warnings.values()].join("")}
      <h3>${label("keptClothing")}</h3><p class="ww-note">${label("keepHint")}</p>
      <div class="ww-clothing-settings">${clothing.map(i => `<div class="ww-clothing-row"><label class="ww-checkbox"><input type="checkbox" data-ww-keep="${e(i.id)}"${check(prefs.keep.includes(i.id))}>${e(i.name)}</label><select data-ww-slot="${e(i.id)}" aria-label="${label("slot")}: ${e(i.name)}"><option value="">${label("noSlot")}</option>${slots.map(slot => `<option value="${slot}" ${prefs.slots[i.id] === slot ? "selected" : ""}>${label(slot)}</option>`).join("")}</select></div>`).join("") || `<p class="ww-empty">${label("noClothing")}</p>`}</div>
      <footer class="ww-footer">${btn("close", "cancel")}${btn("save-settings", "save", "check", 'class="ww-primary"')}</footer></section>`;
  }
  reviewHTML() {
    const plan = this.plan, all = itemsOf(this.actor);
    return `<section class="ww-review"><h2>${label("review")}</h2><p>${label("moves", { count: plan.changes.length })}</p>
      ${[true, false].map(on => `<h3>${label(on ? "willEquip" : "willRemove")}</h3><div class="ww-review-list">${plan.changes.filter(c => c.equip === on).map(c => `<div class="ww-review-row"><img src="${e(c.item.img)}" alt=""><b>${e(c.item.name)}</b><span>${on ? e(containerPath(this.actor, c.item).names.join(" / ")) || label("inventory") : label("worn")} <i class="fa-solid fa-arrow-right" aria-hidden="true"></i> ${on ? label("worn") : e(all.find(i => i.id === c.location)?.name) || label("inventory")}</span></div>`).join("") || "—"}</div>`).join("")}
      ${plan.warnings.map(w => `<p class="ww-warning"><i class="fa-solid fa-triangle-exclamation"></i> ${label(w.key, w)}</p>`).join("")}
      ${plan.capacities.map(c => `<p class="ww-note">${label("capacity", { ...c, used: Math.round(c.used * 100) / 100 })}</p>`).join("")}
      <footer class="ww-footer">${btn("back", "backButton")}${btn("apply", "apply", "check", `class="ww-primary" ${this.stale ? "disabled" : ""}`)}</footer></section>`;
  }
  filterRows() {
    const rows = this.element.querySelectorAll("[data-ww-row]");
    let visible = 0;
    for (const row of rows) {
      row.hidden = !(row.dataset.name.includes(this.query.trim().toLocaleLowerCase()) && (!this.filterCategory || row.dataset.category === this.filterCategory));
      if (!row.hidden) visible++;
    }
    const empty = this.element.querySelector(".ww-no-matches");
    if (empty) empty.hidden = visible > 0 || rows.length === 0;
  }
  readPreferences() {
    const preferences = { containers: {}, keep: [], slots: {} };
    for (const select of this.element.querySelectorAll("[data-ww-storage]")) preferences.containers[select.dataset.wwStorage] = select.value;
    for (const box of this.element.querySelectorAll("[data-ww-keep]:checked")) preferences.keep.push(box.dataset.wwKeep);
    for (const select of this.element.querySelectorAll("[data-ww-slot]")) if (select.value) preferences.slots[select.dataset.wwSlot] = select.value;
    return preferences;
  }
  syncRemovals() {
    this.removals = new Set(this.autoReplace ? suggestedRemovals(this.actor, [...this.selection]) : []);
    for (const [id, value] of this.manualRemovals) value ? this.removals.add(id) : this.removals.delete(id);
  }
  async changed(event) {
    const target = event.target;
    if (this.pending) return;
    if (target.matches("[data-ww-storage], [data-ww-keep], [data-ww-slot]")) {
      this.settingsDraft = this.readPreferences();
      if (target.matches("[data-ww-storage]")) return this.render({ force: true });
      return;
    }
    if (target.matches("[data-ww-npc]")) { this.includeNPCs = target.checked; return this.render({ force: true }); }
    if (target.matches("[data-ww-category]")) { this.filterCategory = target.value; return this.filterRows(); }
    if (target.matches("[data-ww-preset]")) {
      this.presetId = target.value;
      const preset = presetsOf(this.actor).find(p => p.id === this.presetId);
      this.presetName = preset?.name ?? "";
      this.autoReplace = preset?.replace ?? true;
      if (this.view === "equip") this.syncRemovals();
      return this.render({ force: true });
    }
    if (target.matches("[data-ww-selection]")) {
      target.checked ? this.selection.add(target.dataset.wwSelection) : this.selection.delete(target.dataset.wwSelection);
      if (this.view === "equip") this.syncRemovals();
      this.element.querySelector("[data-ww-count]").textContent = t("selected", { count: this.selection.size });
      for (const box of this.element.querySelectorAll("[data-ww-removal]")) box.checked = this.removals.has(box.dataset.wwRemoval);
    }
    if (target.matches("[data-ww-removal]")) {
      this.manualRemovals.set(target.dataset.wwRemoval, target.checked); this.syncRemovals();
    }
    if (target.matches("[data-ww-replace]")) { this.autoReplace = target.checked; this.syncRemovals(); return this.render({ force: true }); }
  }
  async start(view) {
    if (this.masterView) {
      if (!game.user.isGM) throw new WardrobeError("gmOverviewOnly");
      view = "overview";
    }
    this.view = view; this.stale = false; this.plan = null; this.selection.clear(); this.removals.clear(); this.manualRemovals.clear();
    this.query = ""; this.filterCategory = "";
    this.settingsDraft = null;
    await this.render({ force: true });
    this.snapshot = this.actor ? fingerprint(this.actor) : "";
    return this;
  }
  assertFresh() {
    if (!canEdit(this.actor)) throw new WardrobeError("notOwner");
    if (this.stale || fingerprint(this.actor) !== this.snapshot) throw new WardrobeError("stale");
  }
  async action(action, target) {
    if (this.masterView && !game.user.isGM) throw new WardrobeError("gmOverviewOnly");
    if (action === "folder" && this.masterView) {
      const id = target.dataset.folder;
      this.collapsedFolders.has(id) ? this.collapsedFolders.delete(id) : this.collapsedFolders.add(id);
      return this.filterActors();
    }
    if (action === "close") return this.close();
    if (action.startsWith("equipment-")) return game.wfrp4eWardrobe.openEquipment(this.actor, { view: action.slice(10) });
    if (action === "actor") {
      const actor = await fromUuid(target.dataset.uuid);
      if (!canEdit(actor)) throw new WardrobeError("notOwner");
      this.actor = actor; return this.start("overview");
    }
    if (action === "macro") return game.wfrp4eWardrobe.createMacro();
    if (!this.actor) return;
    if (action === "sheet") return this.actor.sheet.render({ force: true });
    if (action === "item") return this.actor.items.get(target.dataset.id)?.sheet.render({ force: true });
    if (["overview", "equip", "remove", "settings"].includes(action)) return this.start(action);
    if (action === "refresh") return this.start(this.view === "review" ? this.reviewFrom : this.view);
    if (action === "zone") { this.zone = target.dataset.zone; return this.render({ force: true }); }
    if (action === "back") { this.view = this.reviewFrom; return this.render({ force: true }); }
    if (action.startsWith("preset-") && ["equip", "remove"].includes(this.view)) {
      this.assertFresh();
      if (action === "preset-save") {
        const id = this.presetId || foundry.utils.randomID();
        const itemIds = [...new Set([...this.selection, ...this.retainedPresetItems()])];
        const replace = this.view === "remove" ? presetsOf(this.actor).find(p => p.id === this.presetId)?.replace ?? true : this.autoReplace;
        const presets = presetUpdate(this.actor, { id, name: this.presetName, itemIds, replace });
        return this.withPending(async () => {
          await this.writePresets(presets);
          this.presetId = id;
          this.presetName = presets.find(p => p.id === id).name;
          ui.notifications.info(t("presetSaved"));
        }, { refreshSnapshot: true });
      }
      const preset = this.selectedPreset();
      if (action === "preset-delete") {
        const presets = presetDelete(this.actor, preset.id);
        return this.withPending(async () => {
          await this.writePresets(presets);
          this.presetId = ""; this.presetName = "";
          ui.notifications.info(t("presetDeleted"));
        }, { refreshSnapshot: true });
      }
      if (action === "preset-load") {
        const gear = gearOf(this.actor), missing = preset.itemIds.filter(id => !gear.some(i => i.id === id));
        if (missing.length) throw new WardrobeError("presetMissingItems", { names: missing.map(id => preset.itemNames[id] || id).join(", ") });
        this.selection = new Set(gear.filter(i => preset.itemIds.includes(i.id) && (this.view === "equip" ? !equipped(i) : equipped(i))).map(i => i.id));
        this.manualRemovals.clear();
        this.autoReplace = preset.replace;
        for (const id of preset.itemIds) this.manualRemovals.set(id, false);
        this.syncRemovals();
        this.query = ""; this.filterCategory = "";
        return this.render({ force: true });
      }
      if (action === "preset-apply") {
        const plan = buildPresetPlan(this.actor, preset.id, this.view, { limitWeapons: ruleLimit() });
        if (!plan) return ui.notifications.info(t(this.view === "equip" ? "presetAlreadyEquipped" : "presetAlreadyRemoved"));
        return this.withPending(async () => {
          await executePlan(this.actor, plan, { canEdit: canEdit(this.actor), limitWeapons: ruleLimit() });
          ui.notifications.info(t("applied")); await this.close();
        });
      }
      return;
    }
    if (["select-visible", "remove-all", "clear"].includes(action)) {
      if (action === "clear") this.selection.clear();
      else if (action === "remove-all") this.selection = new Set(gearOf(this.actor).filter(i => equipped(i) && !prefsOf(this.actor).keep.includes(i.id)).map(i => i.id));
      else for (const row of this.element.querySelectorAll("[data-ww-row]:not([hidden])")) this.selection.add(row.querySelector("input").dataset.wwSelection);
      if (this.view === "equip") this.syncRemovals();
      return this.render({ force: true });
    }
    if (action.startsWith("damage-")) {
      const item = this.actor.items.get(target.dataset.id);
      if (!item) throw new WardrobeError("stale");
      const input = this.element.querySelector(`[data-ww-damage="${CSS.escape(item.id)}"]`);
      const value = action === "damage-step" ? Number(item.system.APdamage[this.zone]) + Number(target.dataset.step) : input.value === "" ? NaN : Number(input.value);
      const update = damageUpdate(this.actor, item.id, this.zone, value, game.user.isGM);
      return this.withPending(async () => { await this.actor.updateEmbeddedDocuments("Item", [update]); await this.render({ force: true }); });
    }
    if (action === "repair-container") {
      this.assertFresh();
      this.settingsDraft = this.readPreferences();
      const update = containerRepairUpdate(this.actor, target.dataset.id);
      return this.withPending(async () => {
        await this.actor.updateEmbeddedDocuments("Item", [update]);
        const repaired = itemsOf(this.actor).find(item => item.id === update._id);
        if (!repaired || repaired.system.location?.value !== "") throw new WardrobeError("updateRejected");
        ui.notifications.info(t("repairedContainer", { name: repaired.name }));
      }, { refreshSnapshot: true });
    }
    if (action === "save-settings") {
      this.assertFresh();
      const preferences = this.readPreferences();
      const validated = validatePreferences(this.actor, preferences);
      return this.withPending(async () => {
        if (game.modules.has(ID)) await this.actor.setFlag(ID, "preferences", validated);
        else await this.actor.setFlag("world", "wfrp4eWardrobe", validated);
        ui.notifications.info(t("saved")); await this.close();
      });
    }
    if (action === "preview") {
      this.assertFresh();
      this.plan = buildPlan(this.actor, { equipIds: this.view === "equip" ? [...this.selection] : [], removeIds: this.view === "equip" ? [...this.removals] : [...this.selection], limitWeapons: ruleLimit() });
      this.reviewFrom = this.view; this.view = "review";
      return this.render({ force: true });
    }
    if (action === "apply") {
      this.assertFresh();
      return this.withPending(async () => {
        await executePlan(this.actor, this.plan, { canEdit: canEdit(this.actor), limitWeapons: ruleLimit() });
        ui.notifications.info(t("applied")); await this.close();
      });
    }
  }
  async writePresets(presets) {
    if (game.modules.has(ID)) await this.actor.setFlag(ID, "presets", presets);
    else await this.actor.setFlag("world", "wfrp4eWardrobePresets", presets);
    if (JSON.stringify(presetsOf(this.actor)) !== JSON.stringify(presets)) throw new WardrobeError("updateRejected");
  }
  async withPending(callback, { refreshSnapshot = false } = {}) {
    this.pending = true;
    this.element?.setAttribute("aria-busy", "true");
    const controls = this.element.querySelectorAll(".ww-root button, .ww-root input, .ww-root select");
    const enabled = Array.from(controls).filter(control => !control.disabled);
    enabled.forEach(control => control.disabled = true);
    let completed = false;
    try { await callback(); completed = true; }
    finally {
      this.pending = false; this.element?.setAttribute("aria-busy", "false");
      enabled.forEach(control => control.disabled = false);
      if (this.rendered) {
        if (completed && refreshSnapshot) { this.snapshot = fingerprint(this.actor); this.stale = false; }
        await this.render({ force: false });
        if (completed && refreshSnapshot) { this.snapshot = fingerprint(this.actor); this.stale = false; }
        await this.invalidate();
      }
    }
  }
  invalidate() {
    if (!this.rendered || this.pending) return;
    if (this.masterView && !game.user.isGM) return this.close();
    if (!canEdit(this.actor)) { this.actor = null; return this.start("overview"); }
    if (this.view === "overview") return this.render({ force: false });
    if (fingerprint(this.actor) !== this.snapshot) {
      this.stale = true;
      const notice = this.element.querySelector(".ww-stale");
      if (notice) notice.hidden = false;
      const apply = this.element.querySelector('[data-ww-action="apply"]');
      if (apply) apply.disabled = true;
    }
  }
}

/** Standalone, actor-bound inventory add-on. No actor browser or armour overview. */
export class EquipmentApp extends WardrobeApp {
  static DEFAULT_OPTIONS = {
    id: "wfrp4e-wardrobe-equipment", classes: ["wfrp4e", "ww-window", "ww-equipment-window"],
    position: { width: 700, height: 660 }, window: { title: "Equipment", icon: "fa-solid fa-shirt", resizable: true }
  };
  constructor(actor, options = {}) {
    super(actor, { ...options, id: `wfrp4e-wardrobe-equipment-${actor.id ?? actor.uuid.replaceAll(".", "-")}` });
    this.view = "equip";
  }
  get masterView() { return false; }
  get title() { return `${t("equipmentTitle")} · ${this.actor?.name ?? ""}`; }
  async _prepareContext() {
    if (!canEdit(this.actor)) throw new WardrobeError("notOwner");
    return {};
  }
  html() {
    if (!canEdit(this.actor)) throw new WardrobeError("notOwner");
    return `<div class="ww-root ww-equipment-root" aria-busy="${this.pending}"><main class="ww-main">${this.actorHTML()}</main></div>`;
  }
  start(view) {
    if (!canEdit(this.actor)) throw new WardrobeError("notOwner");
    if (!["equip", "remove", "settings"].includes(view)) throw new WardrobeError("gmOverviewOnly");
    return super.start(view);
  }
  async action(action, target) {
    if (!canEdit(this.actor)) throw new WardrobeError("notOwner");
    if (["actor", "overview", "zone", "macro"].includes(action) || action.startsWith("damage-") || action.startsWith("equipment-")) throw new WardrobeError("gmOverviewOnly");
    return super.action(action, target);
  }
  invalidate() {
    if (!canEdit(this.actor)) return this.close();
    return super.invalidate();
  }
}
