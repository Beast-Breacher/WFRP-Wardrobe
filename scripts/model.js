/** WFRP 9.6–10.1 adapter. No Foundry globals: UI and future system adapters use this boundary. */
export const ID = "wfrp4e-wardrobe";
export const ZONES = ["head", "body", "rArm", "lArm", "rLeg", "lLeg"];
export class WardrobeError extends Error {
  constructor(code, details = {}) { super(code); this.code = code; this.details = details; }
}
const fail = (code, details) => { throw new WardrobeError(code, details); };
const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;
export const itemsOf = actor => Array.from(actor?.items?.contents ?? actor?.items ?? []);
export const equipped = item => {
  const native = item.system?.isEquipped ?? item.isEquipped;
  return typeof native === "boolean" ? native : !!item.system?.equipped?.value;
};
// Foundry subtype modules (e.g. archives3) keep the WFRP model/tags, but namespace
// the document type. Match the same semantic tags used by actor.itemTags/sheets.
export function itemKind(item) {
  const system = item?.system ?? {}, tags = system.tags;
  const tagged = name => typeof tags?.has === "function" ? tags.has(name) : Array.isArray(tags) && tags.includes(name);
  for (const [kind, modelFlag] of [["armour", "isArmour"], ["weapon", "isWeapon"], ["container", "isContainer"], ["trapping", "isTrapping"]]) {
    if (item?.type === kind || system[modelFlag] === true || tagged(kind)) return kind;
  }
  return item?.type ?? "";
}
export function category(item) {
  const kind = itemKind(item);
  return kind === "armour" || kind === "weapon" ? kind
    : kind === "trapping" && item.system?.trappingType?.value === "clothingAccessories" ? "clothing" : null;
}
export const gearOf = actor => itemsOf(actor).filter(i => category(i));
export const covers = item => ZONES.filter(z => number(item.system.AP?.[z]) > 0);
export const durable = item => Math.max(0, number(item.system.properties?.qualities?.durable?.value));
export function currentAP(item, zone) {
  return Math.max(0, number(item.system.currentAP?.[zone] ?? (number(item.system.AP?.[zone])
    - Math.max(0, number(item.system.APdamage?.[zone]) - durable(item)))));
}
export function prefsOf(actor) {
  const prefs = actor.flags?.[ID]?.preferences ?? actor.flags?.world?.wfrp4eWardrobe ?? {};
  return { containers: { armour: "", weapon: "", clothing: "", ...prefs.containers },
    keep: Array.isArray(prefs.keep) ? prefs.keep : gearOf(actor).filter(i => category(i) === "clothing").map(i => i.id), slots: prefs.slots ?? {} };
}
/** Saved IDs deliberately survive deleted inventory items, so applying a set cannot be partial. */
export function presetsOf(actor) {
  const stored = actor?.flags?.[ID]?.presets ?? actor?.flags?.world?.wfrp4eWardrobePresets;
  if (!Array.isArray(stored)) return [];
  return stored.filter(p => p && typeof p === "object" && !Array.isArray(p)).map(p => {
    const itemIds = Array.isArray(p.itemIds) ? [...new Set(p.itemIds.filter(id => typeof id === "string" && id))] : [];
    return { id: typeof p.id === "string" ? p.id : "", name: typeof p.name === "string" ? p.name : "", itemIds,
      itemNames: Object.fromEntries(itemIds.map(id => [id, typeof p.itemNames?.[id] === "string" ? p.itemNames[id] : id])),
      replace: p.replace !== false };
  });
}
export function presetUpdate(actor, value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("presetInvalid");
  let { id, name, itemIds, replace = true } = value;
  if (typeof id !== "string" || !id.trim() || typeof replace !== "boolean" || !Array.isArray(itemIds)
    || itemIds.some(itemId => typeof itemId !== "string" || !itemId)) fail("presetInvalid");
  name = typeof name === "string" ? name.trim() : "";
  if (!name || name.length > 80) fail("presetName");
  const presets = presetsOf(actor), folded = name.normalize("NFKC").toLocaleLowerCase();
  if (presets.some(p => p.id !== id && p.name.trim().normalize("NFKC").toLocaleLowerCase() === folded)) fail("presetNameExists");
  itemIds = [...new Set(itemIds)];
  if (!itemIds.length) fail("nothingSelected");
  const gear = new Map(gearOf(actor).map(i => [i.id, i]));
  const missing = itemIds.filter(itemId => !gear.has(itemId));
  if (missing.length) {
    const old = presets.find(p => p.id === id);
    fail("presetMissingItems", { names: missing.map(itemId => old?.itemNames[itemId] ?? itemId).join(", ") });
  }
  const next = { id, name, itemIds, itemNames: Object.fromEntries(itemIds.map(itemId => [itemId, gear.get(itemId).name])), replace };
  const index = presets.findIndex(p => p.id === id);
  if (index === -1) presets.push(next);
  else presets[index] = next;
  return presets;
}
export function presetDelete(actor, id) {
  if (typeof id !== "string" || !id.trim()) fail("presetInvalid");
  const presets = presetsOf(actor);
  if (!presets.some(p => p.id === id)) fail("presetMissing");
  return presets.filter(p => p.id !== id);
}
export function containerPath(actor, item) {
  const items = new Map(itemsOf(actor).map(i => [i.id, i]));
  const names = [], visited = new Set([item.id]);
  let child = item, id = child.system.location?.value;
  while (id) {
    if (visited.has(id)) return { names: names.reverse(), invalid: true, reason: id === child.id ? "self" : "cycle", reference: id };
    visited.add(id);
    const parent = items.get(id);
    if (!parent || itemKind(parent) !== "container") return { names: names.reverse(), invalid: true, reason: "missing", reference: id };
    names.push(parent.name);
    child = parent;
    id = child.system.location?.value;
  }
  return { names: names.reverse(), invalid: false };
}
/** Explicitly requested repair only: clear a container's self-parent, preserve its contents. */
export function containerRepairUpdate(actor, itemId) {
  const container = itemsOf(actor).find(i => i.id === itemId);
  if (!container || itemKind(container) !== "container" || container.system.location?.value !== container.id) fail("stale");
  return { _id: container.id, "system.location.value": "" };
}
export function armourView(actor) {
  const armour = gearOf(actor).filter(i => category(i) === "armour" && equipped(i));
  return ZONES.map(zone => {
    const layers = armour.filter(i => covers(i).includes(zone));
    const max = layers.reduce((n, i) => n + number(i.system.AP[zone]), 0);
    const remaining = layers.reduce((n, i) => n + currentAP(i, zone), 0);
    const damage = layers.reduce((n, i) => n + number(i.system.APdamage?.[zone]), 0);
    const value = number(actor.system?.status?.armour?.[zone]?.value ?? remaining);
    const ratio = max ? remaining / max : 0;
    const state = !max ? "none" : ratio <= 0.25 ? "critical" : damage > 0 ? "damaged" : "intact";
    // Additional/magical AP are displayed, but do not hide destruction of physical armour.
    return { zone, layers, max, remaining, value, damage, ratio, state, extra: value - remaining };
  });
}
export function damageUpdate(actor, itemId, zone, value, isGM) {
  if (!isGM) fail("gmOnly");
  const item = itemsOf(actor).find(i => i.id === itemId);
  if (!item || category(item) !== "armour" || !equipped(item) || !covers(item).includes(zone)) fail("stale");
  const max = number(item.system.AP[zone]) + durable(item);
  if (!Number.isInteger(value) || value < 0 || value > max) fail("damageRange", { max });
  return { _id: item.id, [`system.APdamage.${zone}`]: value };
}
/** Relevant source data, not derived values modified when a character sheet is rendered. */
export function fingerprint(actor) {
  return JSON.stringify({ uuid: actor.uuid, preferences: prefsOf(actor), presets: presetsOf(actor),
    settings: actor.system?.settings?.equipPoints, effects: actor._source?.effects ?? [],
    items: itemsOf(actor).map(i => {
      const s = i._source?.system ?? i.system;
      return [i.id, i.type, itemKind(i), i.name, s.equipped?.value, s.location?.value, s.quantity?.value,
        s.encumbrance?.value, s.carries?.value, s.AP, s.APdamage, s.armorType?.value,
        s.twohanded?.value, s.offhand?.value, s.qualities, s.trappingType?.value, i._source?.effects ?? []];
    }).sort((a, b) => a[0].localeCompare(b[0])) });
}
export function suggestedRemovals(actor, equipIds) {
  const prefs = prefsOf(actor);
  const incoming = gearOf(actor).filter(i => equipIds.includes(i.id));
  return gearOf(actor).filter(old => equipped(old) && !equipIds.includes(old.id) && !prefs.keep.includes(old.id)
    && incoming.some(next => {
      if (category(old) === "armour" && category(next) === "armour") return old.system.armorType?.value === next.system.armorType?.value
        && covers(old).some(z => covers(next).includes(z));
      if (category(old) === "weapon" && category(next) === "weapon") return true;
      return category(old) === "clothing" && category(next) === "clothing" && !!prefs.slots[old.id]
        && prefs.slots[old.id] === prefs.slots[next.id];
    })).map(i => i.id);
}
export function validatePreferences(actor, preferences) {
  const all = itemsOf(actor), ids = new Set(all.filter(i => itemKind(i) === "container").map(i => i.id));
  for (const key of ["armour", "weapon", "clothing"]) {
    const id = preferences.containers?.[key] ?? "";
    if (id && !ids.has(id)) fail("missingContainer");
    if (id && containerPath(actor, all.find(i => i.id === id)).invalid) fail("badContainer", { name: all.find(i => i.id === id).name });
  }
  const clothing = new Set(all.filter(i => category(i) === "clothing").map(i => i.id));
  const validSlots = new Set(["head", "neck", "shoulders", "back", "body", "arms", "hands", "waist", "ring1", "ring2", "feet"]);
  return { containers: Object.fromEntries(["armour", "weapon", "clothing"].map(k => [k, preferences.containers?.[k] ?? ""])),
    keep: [...new Set(preferences.keep ?? [])].filter(id => clothing.has(id)),
    slots: Object.fromEntries(Object.entries(preferences.slots ?? {}).filter(([id, slot]) => clothing.has(id) && validSlots.has(slot))) };
}
export function buildPlan(actor, { equipIds = [], removeIds = [], limitWeapons = true } = {}) {
  const gear = gearOf(actor), all = itemsOf(actor), byId = new Map(all.map(i => [i.id, i]));
  equipIds = [...new Set(equipIds)]; removeIds = [...new Set(removeIds)];
  const prefs = prefsOf(actor);
  const take = ids => ids.map(id => {
    const item = gear.find(i => i.id === id);
    if (!item) fail("stale");
    return item;
  });
  const putOn = take(equipIds), takeOff = take(removeIds);
  if (equipIds.some(id => removeIds.includes(id))) fail("overlap");
  if (putOn.some(i => equipped(i) || number(i.system.quantity?.value ?? 1) <= 0) || takeOff.some(i => !equipped(i))) fail("stale");
  if (!putOn.length && !takeOff.length) fail("nothingSelected");
  const changes = [];
  for (const item of takeOff) {
    const destination = prefs.containers[category(item)] ?? "";
    if (destination && itemKind(byId.get(destination)) !== "container") fail("missingContainer", { name: item.name });
    if (destination && containerPath(actor, byId.get(destination)).invalid) fail("badContainer", { name: byId.get(destination).name });
    changes.push({ id: item.id, equip: false, location: destination, item });
  }
  for (const item of putOn) changes.push({ id: item.id, equip: true, location: "", item });

  // Respect the system's optional equipped weapon limit, including weapons being kept.
  const finalWeapons = gear.filter(i => category(i) === "weapon" && (equipIds.includes(i.id) || equipped(i) && !removeIds.includes(i.id)));
  const points = finalWeapons.reduce((n, i) => n + (i.system.twohanded?.value ? 2 : 1), 0);
  const maxPoints = number(actor.system?.settings?.equipPoints ?? 2);
  if (putOn.some(i => category(i) === "weapon") && limitWeapons && actor.type !== "vehicle" && points > maxPoints) fail("weaponLimit", { points, max: maxPoints });

  const projected = new Map(changes.map(c => [c.id, c]));
  const capacities = [];
  for (const container of all.filter(i => itemKind(i) === "container")) {
    // Same direct-child accounting as WFRP's inventory sheet. Stored gear loses the worn encumbrance discount.
    const used = all.reduce((sum, item) => {
      const change = projected.get(item.id);
      const location = change ? change.location : item.system.location?.value;
      if (location !== container.id) return sum;
      const enc = change ? number(item.system.encumbrance?.value) * number(item.system.quantity?.value ?? 1)
        : number(item.system.encumbrance?.total ?? number(item.system.encumbrance?.value) * number(item.system.quantity?.value ?? 1));
      return sum + enc;
    }, 0);
    const max = number(container.system.carries?.value);
    const receives = changes.some(c => !c.equip && c.location === container.id);
    if (receives && used > max + 0.000001) fail("containerFull", { name: container.name, used: Math.round(used * 100) / 100, max });
    if (receives) capacities.push({ name: container.name, used, max });
  }
  const warnings = [];
  for (const item of takeOff.filter(i => category(i) === "armour" && covers(i).length > 1)) warnings.push({ key: "wholeItem", name: item.name });
  // Assign the secondary weapon after equip updates; WFRP resets offhand when equipped changes.
  const handOrder = [...finalWeapons].sort((a, b) => Number(!!a.system.properties?.qualities?.shield) - Number(!!b.system.properties?.qualities?.shield)
    || Number(!!a.system.offhand?.value) - Number(!!b.system.offhand?.value));
  const offhands = handOrder.map((item, index) => ({ id: item.id, value: index === 1 && points === 2 && !item.system.twohanded?.value }));
  return { actorUuid: actor.uuid, fingerprint: fingerprint(actor), changes, warnings, capacities, offhands,
    before: changes.map(c => ({ id: c.id, equip: equipped(c.item), location: c.item.system.location?.value ?? "", offhand: !!c.item.system.offhand?.value })),
    weaponBefore: gear.filter(i => category(i) === "weapon").map(i => ({ id: i.id, offhand: !!i.system.offhand?.value })) };
}

/** Presets use the same validation and transaction boundary as manual equipment changes. */
export function buildPresetPlan(actor, id, mode, { limitWeapons = true } = {}) {
  if (typeof id !== "string" || !id.trim() || !["equip", "remove"].includes(mode)) fail("presetInvalid");
  const preset = presetsOf(actor).find(p => p.id === id);
  if (!preset) fail("presetMissing");
  if (!preset.name.trim() || preset.name.length > 80 || !preset.itemIds.length) fail("presetInvalid");
  const gear = new Map(gearOf(actor).map(i => [i.id, i]));
  const missing = preset.itemIds.filter(itemId => !gear.has(itemId));
  if (missing.length) fail("presetMissingItems", { names: missing.map(itemId => preset.itemNames[itemId]).join(", ") });
  if (mode === "remove") {
    const removeIds = preset.itemIds.filter(itemId => equipped(gear.get(itemId)));
    return removeIds.length ? buildPlan(actor, { removeIds, limitWeapons }) : null;
  }
  const equipIds = preset.itemIds.filter(itemId => !equipped(gear.get(itemId)));
  if (!equipIds.length) return null;
  // Replacement must protect members already worn, including a weapon paired with an incoming shield.
  const removeIds = preset.replace ? suggestedRemovals(actor, equipIds).filter(itemId => !preset.itemIds.includes(itemId)) : [];
  return buildPlan(actor, { equipIds, removeIds, limitWeapons });
}

const busyActors = new Set();
/** Document API updates trigger WFRP equip effects. Compensating rollback keeps failures visible. */
export async function executePlan(actor, plan, { canEdit = false, limitWeapons = true } = {}) {
  if (!canEdit) fail("notOwner");
  if (busyActors.has(actor.uuid)) fail("busy");
  if (actor.uuid !== plan.actorUuid || fingerprint(actor) !== plan.fingerprint) fail("stale");
  // Revalidate live data and rules; never trust a submitted plan's update payload.
  const checked = buildPlan(actor, { equipIds: plan.changes.filter(c => c.equip).map(c => c.id), removeIds: plan.changes.filter(c => !c.equip).map(c => c.id), limitWeapons });
  busyActors.add(actor.uuid);
  const update = async updates => {
    const get = (document, path) => path.split(".").reduce((value, key) => value?.[key], document?._source ?? document);
    for (const data of updates) {
      let document = itemsOf(actor).find(i => i.id === data._id);
      if (!document) fail("stale");
      const fields = Object.entries(data).filter(([key]) => key !== "_id");
      if (fields.every(([key, value]) => get(document, key) === value)) continue;
      // Foundry omits unchanged documents from the returned array. Verify persisted fields,
      // not the array length. Sequential updates also avoid overlapping WFRP effect transfers.
      await actor.updateEmbeddedDocuments("Item", [data]);
      document = itemsOf(actor).find(i => i.id === data._id);
      if (!document || fields.some(([key, value]) => get(document, key) !== value)) fail("updateRejected");
    }
  };
  const gearUpdate = c => ({ _id: c.id, "system.equipped.value": c.equip, "system.location.value": c.location });
  try {
    await update(checked.changes.filter(c => !c.equip).map(gearUpdate));
    // Sequential equips let WFRP check the current weapon limit after each update.
    for (const change of checked.changes.filter(c => c.equip)) await update([gearUpdate(change)]);
    if (checked.changes.some(c => category(c.item) === "weapon")) await update(checked.offhands.map(c => ({ _id: c.id, "system.offhand.value": c.value })));
    for (const change of checked.changes) {
      const item = itemsOf(actor).find(i => i.id === change.id);
      if (!item || equipped(item) !== change.equip || (item.system.location?.value ?? "") !== change.location) fail("updateRejected");
    }
    return checked;
  } catch (cause) {
    let rollbackFailed = false;
    try {
      await update(checked.before.map(c => gearUpdate({ ...c, equip: false })));
      for (const original of checked.before.filter(c => c.equip)) await update([gearUpdate(original)]);
      await update(checked.weaponBefore.map(c => ({ _id: c.id, "system.offhand.value": c.offhand })));
      for (const original of checked.before) {
        const item = itemsOf(actor).find(i => i.id === original.id);
        if (!item || equipped(item) !== original.equip || (item.system.location?.value ?? "") !== original.location) fail("updateRejected");
      }
      for (const original of checked.weaponBefore) {
        const item = itemsOf(actor).find(i => i.id === original.id);
        if (!item || !!item.system.offhand?.value !== original.offhand) fail("updateRejected");
      }
    } catch { rollbackFailed = true; }
    throw new WardrobeError(rollbackFailed ? "rollbackFailed" : "rolledBack", { reason: cause.message });
  } finally { busyActors.delete(actor.uuid); }
}
