// Creates the queue bot accounts from queueBot/names.json. Each looks like an ordinary mid-level player: a random
// profile icon, level 8-20, 20-120 wins with losses within 15% of the wins, part-way XP for the level. Every bot owns
// every enabled hero. Running it again creates only the missing bots and gives every bot the heroes enabled since.
// A name already taken by a player is skipped and reported.
//
// createBotAccounts(database) takes a Database (database.js), so it runs on whatever database it is handed.
// From the command line it runs on a local SQLite file only:  node scripts/create-bot-accounts.js <file.sqlite>
const { xpForNextLevel } = require('../economy');

function randomInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}

// A believable record for a new bot.
function seedProfile(rng, heroes) {
  const level = randomInt(rng, 8, 20);
  const wins = randomInt(rng, 20, 120);
  const spread = Math.floor(wins * 0.15);
  return {
    profileIcon: heroes[randomInt(rng, 0, heroes.length - 1)],
    level,
    xp: randomInt(rng, 0, xpForNextLevel(level) - 1),
    wins,
    losses: wins + randomInt(rng, -spread, spread),
  };
}

function enabledHeroes() {
  return require('../heros.json').filter(hero => !hero.disabled).map(hero => hero.name);
}

// Runs on every server start, so it writes nothing when nothing changed, and one failing name never stops the rest
// (a name that fails, taken by a player or otherwise, is reported in clashes).
async function createBotAccounts(database, {
  names = require('../queueBot/names.json'),
  heroes = enabledHeroes(),
  rng = Math.random,
} = {}) {
  const bots = new Map((await database.getBotAccounts()).map(bot => [bot.username.toLowerCase(), bot]));
  const heroList = JSON.stringify(heroes);
  const created = [];
  const existing = [];
  const clashes = [];
  for (const name of names) {
    try {
      const bot = bots.get(name.toLowerCase());
      if (bot) {
        existing.push(bot.username);
        if (JSON.stringify(bot.availableHeroes) !== heroList) await database.setOwnedHeroes(bot.id, heroes);
        continue;
      }
      if (await database.findUserByName(name)) {
        clashes.push(name);
        continue;
      }
      const userId = await database.createBotAccount({ username: name, ...seedProfile(rng, heroes) });
      await database.setOwnedHeroes(userId, heroes);
      created.push(await database.getUsername(userId));
    } catch (err) {
      clashes.push(name);
    }
  }
  return { created, existing, clashes };
}

module.exports = { createBotAccounts };

if (require.main === module) {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: node scripts/create-bot-accounts.js <file.sqlite>');
    process.exit(1);
  }
  const Database = require('../database');
  const { createCompatDb } = require('../sql/compat');
  const { createNodeDriver } = require('../sql/nodeDriver');
  const database = new Database(createCompatDb(createNodeDriver(file)));
  createBotAccounts(database)
    .then(({ created, existing, clashes }) => {
      console.log(`Created ${created.length}: ${created.join(', ')}`);
      console.log(`Already there ${existing.length}`);
      console.log(`Name taken by a player ${clashes.length}: ${clashes.join(', ')}`);
    })
    .catch(err => { console.error(err); process.exitCode = 1; })
    .finally(() => database.close());
}
