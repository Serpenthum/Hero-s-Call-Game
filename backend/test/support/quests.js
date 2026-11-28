// Presets a player's quests so a test controls which quests a battle can finish.
const { dayKey, weekKey } = require('../../progress');

// dailyIds: that day's dailies. weekly: an optional weekly id, stored at that week's Monday.
// date (required): the Date the test's clock reads, never the real today.
async function presetQuests(database, userId, dailyIds, { weekly, date } = {}) {
  if (!(date instanceof Date)) throw new Error('presetQuests needs the test clock date');
  if (dailyIds.length) await database.insertQuestRows(userId, dayKey(date), 'daily', dailyIds);
  if (weekly) await database.insertQuestRows(userId, weekKey(date), 'weekly', [weekly]);
}

module.exports = { presetQuests };
