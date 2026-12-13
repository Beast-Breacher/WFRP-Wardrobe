// Foundry script macro. Also available from the token tools and the inventory toolbar.
const wardrobe = await import(foundry.utils.getRoute("modules/wfrp4e-wardrobe/scripts/module.js"));
wardrobe.activate();
await wardrobe.open();
