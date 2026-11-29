// Shop endpoints: card packs (20 coins, rule in packs.js: one card, a 1 in 10 holographic, a repeat
// gives 10 shards), crafting (100 shards for any enabled hero not yet owned, never a holographic) and
// holographic crafting (200 shards for the holographic of an enabled hero the player owns and has no
// holographic of yet), Gilded borders (300 shards, /craft-gilded) and saving a hero's look (/look). A server
// without one of these routes answers it with a plain 404.
// Every route needs a login token, acts only on the token's own account, and spends coins or shards
// through a guarded statement so simultaneous requests can never overspend.
const { createRouter } = require('./http/router');
const { rollPack, PACK_PRICE, CRAFT_PRICE, HOLO_CRAFT_PRICE } = require('./packs');
const { GILDED_CRAFT_PRICE, lookError } = require('./looks');

function createShopRouter({ database, getHeroes, auth, random = Math.random, progress = null }) {
  const router = createRouter();
  router.use(auth.requireUser);

  // "Open packs", "Craft cards" and the collection achievements move after the purchase is saved. A progress
  // failure is logged and never fails the purchase.
  async function countProgress(method, userId) {
    if (!progress) return;
    try {
      await progress[method](userId);
    } catch (error) {
      console.error(`Failed to record shop progress (${method}):`, error.message);
    }
  }

  // Requests for the same user run one at a time (read balance -> spend -> write heroes)
  const queues = new Map();
  function runExclusive(userId, task) {
    const previous = queues.get(userId) || Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.catch(() => {});
    queues.set(userId, tail);
    tail.then(() => { if (queues.get(userId) === tail) queues.delete(userId); });
    return run;
  }

  const fail = (res, status, message) => res.status(status).json({ success: false, message });

  router.post('/purchase-pack', (req, res) => {
    runExclusive(req.userId, async () => {
      const user = await database.getUserById(req.userId);
      if (!user) return fail(res, 404, 'User not found');
      if (user.victory_points < PACK_PRICE) return fail(res, 400, 'Not enough to buy this.');

      const heroes = getHeroes();
      const { card, shards } = rollPack({
        heroes, owned: user.available_heroes, holo: user.holo_heroes, enchanted: user.enchanted_heroes || [], random,
      });
      // The hero if it is new, and each finish it rolled that the player lacks; a repeat gives shards only
      const repeat = card.kind === 'repeat';
      const addHeroes = !repeat && !user.available_heroes.includes(card.name) ? [card.name] : [];
      const addHolo = !repeat && card.holo && !user.holo_heroes.includes(card.name) ? [card.name] : [];
      const addEnchanted = !repeat && card.enchanted && !(user.enchanted_heroes || []).includes(card.name) ? [card.name] : [];

      const purchase = await database.savePack(req.userId, { cost: PACK_PRICE, shards, addHeroes, addHolo, addEnchanted });
      if (!purchase.success) return fail(res, 400, purchase.error);
      await countProgress('afterPack', req.userId);
      const shown = { ...card, hero: heroes.find(h => h.name === card.name) };
      res.json({
        success: true,
        message: 'Pack opened!',
        card: shown,
        cards: [shown],
        coinsSpent: PACK_PRICE,
        coinsBack: 0,
        shardsGained: shards,
        shards: purchase.shards,
        newVP: purchase.newVP,
        holo_heroes: purchase.holo_heroes,
        enchanted_heroes: purchase.enchanted_heroes,
        hero_looks: purchase.hero_looks,
        available_heroes: purchase.available_heroes,
        heroCount: purchase.available_heroes.length,
        heroesReceived: addHeroes
      });
    }).catch(error => fail(res, 500, error.message || 'Failed to purchase pack'));
  });

  router.post('/craft', (req, res) => {
    const heroName = req.body && req.body.heroName;
    runExclusive(req.userId, async () => {
      if (typeof heroName !== 'string' || !heroName) return fail(res, 400, 'Hero name is required');

      const user = await database.getUserById(req.userId);
      if (!user) return fail(res, 404, 'User not found');

      const hero = getHeroes().find(h => h.name === heroName);
      if (!hero || hero.disabled) return fail(res, 400, 'Hero not available');
      if (user.available_heroes.includes(heroName)) return fail(res, 400, 'You already have this hero.');
      if (user.shards < CRAFT_PRICE) return fail(res, 400, 'Not enough shards.');

      const crafted = await database.craftHero(req.userId, heroName, CRAFT_PRICE);
      if (!crafted.success) return fail(res, 400, crafted.error);
      await countProgress('afterCraft', req.userId);
      res.json({
        success: true,
        heroName,
        hero,
        shards: crafted.shards,
        available_heroes: crafted.available_heroes,
        heroCount: crafted.available_heroes.length
      });
    }).catch(error => fail(res, 500, error.message || 'Failed to craft hero'));
  });

  // The holographic of a hero the player owns. It moves "Craft cards" like any craft and "Own holographics"
  // through the same afterCraft call, only once the craft is saved. As with packs and crafts, the reply's
  // `shards` is the balance right after the craft: it leaves out achievement-step shards this craft just
  // paid (the reveal and the next /api/user carry those).
  router.post('/craft-holo', (req, res) => {
    const heroName = req.body && req.body.heroName;
    runExclusive(req.userId, async () => {
      if (typeof heroName !== 'string' || !heroName) return fail(res, 400, 'Hero name is required');

      const user = await database.getUserById(req.userId);
      if (!user) return fail(res, 404, 'User not found');

      const hero = getHeroes().find(h => h.name === heroName);
      if (!hero || hero.disabled) return fail(res, 400, 'Hero not available');
      if (!user.available_heroes.includes(heroName)) return fail(res, 400, "You don't have this hero yet.");
      if (user.holo_heroes.includes(heroName)) return fail(res, 400, 'You already have this holographic.');
      if (user.shards < HOLO_CRAFT_PRICE) return fail(res, 400, 'Not enough shards.');

      const crafted = await database.craftHolo(req.userId, heroName, HOLO_CRAFT_PRICE);
      if (!crafted.success) return fail(res, 400, crafted.error);
      await countProgress('afterCraft', req.userId);
      res.json({
        success: true,
        heroName,
        hero,
        shards: crafted.shards,
        holo_heroes: crafted.holo_heroes,
        hero_looks: crafted.hero_looks,
        available_heroes: user.available_heroes
      });
    }).catch(error => fail(res, 500, error.message || 'Failed to craft holographic'));
  });

  // The Gilded border of a hero the player owns: 300 shards, equipped at once. It is a border, not a card, so it
  // does not move "Craft cards"; the live check moves "Gild heroes".
  router.post('/craft-gilded', (req, res) => {
    const heroName = req.body && req.body.heroName;
    runExclusive(req.userId, async () => {
      if (typeof heroName !== 'string' || !heroName) return fail(res, 400, 'Hero name is required');

      const user = await database.getUserById(req.userId);
      if (!user) return fail(res, 404, 'User not found');

      const hero = getHeroes().find(h => h.name === heroName);
      if (!hero || hero.disabled) return fail(res, 400, 'Hero not available');
      if (!user.available_heroes.includes(heroName)) return fail(res, 400, "You don't have this hero yet.");
      if ((user.gilded_heroes || []).includes(heroName)) return fail(res, 400, 'You already have this border.');
      if (user.shards < GILDED_CRAFT_PRICE) return fail(res, 400, 'Not enough shards.');

      const crafted = await database.craftGilded(req.userId, heroName, GILDED_CRAFT_PRICE);
      if (!crafted.success) return fail(res, 400, crafted.error);
      await countProgress('checkLive', req.userId);
      res.json({
        success: true,
        heroName,
        shards: crafted.shards,
        gilded_heroes: crafted.gilded_heroes,
        hero_looks: crafted.hero_looks,
      });
    }).catch(error => fail(res, 500, error.message || 'Failed to craft border'));
  });

  // Equips one hero's look { border, rarity, legacy }: each must be one this player has for this hero.
  router.post('/look', (req, res) => {
    const { heroName, border, rarity, legacy } = req.body || {};
    runExclusive(req.userId, async () => {
      if (typeof heroName !== 'string' || !heroName) return fail(res, 400, 'Hero name is required');
      const user = await database.getUserById(req.userId);
      if (!user) return fail(res, 404, 'User not found');
      const look = { border, rarity, legacy };
      const error = lookError(user, heroName, look);
      if (error) return fail(res, 400, error);
      const looks = await database.setHeroLook(req.userId, heroName, look);
      res.json({ success: true, heroName, hero_looks: looks });
    }).catch(error => fail(res, 500, error.message || 'Failed to save look'));
  });

  return router;
}

module.exports = { createShopRouter, PACK_PRICE, CRAFT_PRICE };
