const { hashPassword, verifyPassword, randomPasswordHash } = require('./passwords');
const { applyXP, xpForNextLevel } = require('./economy');
const { latestReleaseId } = require('./heroNews');
const { START_LEVEL: BOT_START_LEVEL } = require('./queueBot/level');

// Every username starts with a capital letter ("bob" is saved as "Bob"); the rest is kept as typed.
function capitalizeUsername(name) {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

// The unseen Survival pack openings stored on a user row; anything unreadable counts as none.
// A JSON list or object column; anything unreadable reads as empty.
function parseJson(text, empty) {
  try {
    const value = JSON.parse(text || '');
    if (Array.isArray(empty)) return Array.isArray(value) ? value : empty;
    return value && typeof value === 'object' && !Array.isArray(value) ? value : empty;
  } catch (_) {
    return empty;
  }
}

// The hero-looks fields of a users row (enchanted_heroes, gilded_heroes, hero_looks).
function looksFields(row) {
  return {
    enchanted_heroes: parseJson(row.enchanted_heroes, []),
    gilded_heroes: parseJson(row.gilded_heroes, []),
    hero_looks: parseJson(row.hero_looks, {}),
  };
}

// hero_looks with each [hero, change] merged into that hero's saved look (a newly gained finish or border).
function equipLooks(looks, changes) {
  const next = { ...(looks || {}) };
  for (const [hero, change] of changes) next[hero] = { ...(next[hero] || {}), ...change };
  return next;
}

function parsePackReveal(text) {
  try {
    const cards = JSON.parse(text || '[]');
    return Array.isArray(cards) ? cards : [];
  } catch (e) {
    return [];
  }
}

class Database {
  constructor(db) {
    this.db = db;
    this.createTables();
  }

  createTables() {
    
    // Users table
    const createUsersTable = `
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        victory_points INTEGER DEFAULT 0,
        survival_wins INTEGER DEFAULT 0,
        survival_losses INTEGER DEFAULT 0,
        survival_used_heroes TEXT DEFAULT '[]',
        available_heroes TEXT DEFAULT '[]',
        best_gauntlet_trial INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        last_login DATETIME DEFAULT CURRENT_TIMESTAMP,
        favorite_heroes TEXT DEFAULT '[]',
        player_id TEXT,
        tutorial_completed INTEGER DEFAULT 1,
        holo_heroes TEXT DEFAULT '[]',
        shards INTEGER DEFAULT 0
      )
    `;

    // Friends table
    const createFriendsTable = `
      CREATE TABLE IF NOT EXISTS friends (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        friend_id INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users (id),
        FOREIGN KEY (friend_id) REFERENCES users (id),
        UNIQUE(user_id, friend_id)
      )
    `;

    // Messages table for private messaging
    const createMessagesTable = `
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sender_id INTEGER NOT NULL,
        receiver_id INTEGER NOT NULL,
        message TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sender_id) REFERENCES users (id),
        FOREIGN KEY (receiver_id) REFERENCES users (id)
      )
    `;

    // Gauntlet save states table
    const createGauntletSaveStatesTable = `
      CREATE TABLE IF NOT EXISTS gauntlet_save_states (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER UNIQUE NOT NULL,
        current_trial INTEGER NOT NULL,
        rerolls_remaining INTEGER NOT NULL,
        shop_actions_remaining INTEGER NOT NULL,
        roster TEXT NOT NULL,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users (id)
      )
    `;

    this.db.run(createUsersTable, (err) => {
      console.log('CREATE TABLE callback executed');
      if (err) {
        console.error('Error creating users table:', err.message);
        console.error('Full error:', err);
      } else {
        console.log('Users table created or already exists');
        console.log('Database initialization complete');
      }
    });

    // Names saved before capitals were the rule get a capital first letter. A name that would then match
    // another account's (bob and Bob both exist) is left alone; login still finds both by exact spelling.
    // A player's old "admin3" is never turned into "Admin3": the admin auto-login owns those names.
    this.db.run(`
      UPDATE users SET username = upper(substr(username, 1, 1)) || substr(username, 2)
      WHERE substr(username, 1, 1) BETWEEN 'a' AND 'z'
        AND lower(username) NOT GLOB 'admin[0-9]*'
        AND NOT EXISTS (SELECT 1 FROM users other
                        WHERE other.id != users.id AND other.username = users.username COLLATE NOCASE)
    `, (err) => {
      if (err) console.error('Error capitalizing usernames:', err.message);
    });

    // Databases made before holographics existed lack the column; add it once (a no-op error after that).
    this.db.run("ALTER TABLE users ADD COLUMN holo_heroes TEXT DEFAULT '[]'", (err) => {
      if (err && !String(err.message).includes('duplicate column')) {
        console.error('Error adding holo_heroes column:', err.message);
      }
    });

    // Databases made before shards existed lack the column; add it once (a no-op error after that).
    this.db.run('ALTER TABLE users ADD COLUMN shards INTEGER DEFAULT 0', (err) => {
      if (err && !String(err.message).includes('duplicate column')) {
        console.error('Error adding shards column:', err.message);
      }
    });

    this.db.run(createFriendsTable, (err) => {
      if (err) {
        console.error('Error creating friends table:', err.message);
      } else {
        console.log('Friends table created or already exists');
      }
    });

    // Player stats table for XP, levels, and game statistics
    const createPlayerStatsTable = `
      CREATE TABLE IF NOT EXISTS player_stats (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER UNIQUE NOT NULL,
        level INTEGER DEFAULT 1,
        xp INTEGER DEFAULT 0,
        total_wins INTEGER DEFAULT 0,
        total_losses INTEGER DEFAULT 0,
        favorite_hero TEXT DEFAULT NULL,
        hero_usage_count TEXT DEFAULT '{}',
        highest_survival_run INTEGER DEFAULT 0,
        profile_icon TEXT DEFAULT 'Sorcerer',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users (id)
      )
    `;

    this.db.run(createMessagesTable, (err) => {
      if (err) {
        console.error('Error creating messages table:', err.message);
      } else {
        console.log('Messages table created or already exists');
      }
    });

    this.db.run(createGauntletSaveStatesTable, (err) => {
      if (err) {
        console.error('Error creating gauntlet_save_states table:', err.message);
      } else {
        console.log('Gauntlet save states table created or already exists');
      }
    });

    this.db.run(createPlayerStatsTable, (err) => {
      if (err) {
        console.error('Error creating player_stats table:', err.message);
      } else {
        console.log('Player stats table created or already exists');
      }
    });

    this.db.run(`
      CREATE TABLE IF NOT EXISTS player_quests (
        user_id INTEGER NOT NULL,
        quest_id TEXT NOT NULL,
        quest_date TEXT NOT NULL,
        progress INTEGER DEFAULT 0,
        completed INTEGER DEFAULT 0,
        PRIMARY KEY (user_id, quest_id, quest_date),
        FOREIGN KEY (user_id) REFERENCES users (id)
      )
    `, (err) => {
      if (err) {
        console.error('Error creating player_quests table:', err.message);
      }
    });

    // Quests and achievements (2026-11-28). Daily and weekly quest rows are told apart by kind; rows made
    // before it (kind NULL) carry old quest ids and are never read again.
    const addColumn = (table, column, definition) => {
      this.db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`, (err) => {
        if (err && !String(err.message).includes('duplicate column')) {
          console.error(`Error adding ${table}.${column} column:`, err.message);
        }
      });
    };
    addColumn('player_quests', 'kind', 'TEXT');
    addColumn('player_stats', 'win_streak', 'INTEGER DEFAULT 0');
    addColumn('player_stats', 'first_win_date', 'TEXT');
    addColumn('users', 'progress_backfilled', 'INTEGER DEFAULT 0');
    // Survival redesign (2026-11-29): the run the player has paid for but not finished, and the
    // pack openings they have not watched yet (a JSON list of PackCard { name, kind, holo, hero }).
    addColumn('users', 'survival_paid', 'INTEGER DEFAULT 0');
    // Which paid run this is: +1 each time a run is paid for (or an older run is marked paid)
    addColumn('users', 'survival_run', 'INTEGER DEFAULT 0');
    addColumn('users', 'survival_pack_reveal', "TEXT DEFAULT '[]'");
    // Hero news (2026-12-15): the newest release this account has seen (heroNews.js). NULL = an account from before
    // hero news, which sees every release; a new account starts at the newest one.
    addColumn('users', 'hero_news_seen', 'TEXT');
    // Friends revamp (2026-12-15): messages are kept for a week; read_at NULL = not read yet
    addColumn('messages', 'read_at', 'DATETIME');
    // Hero looks (2026-11-29): Enchanted and Gilded heroes, and each hero's chosen border, rarity and legacy
    // ({ [hero]: { border, rarity, legacy } }, only for heroes the player changed).
    addColumn('users', 'enchanted_heroes', "TEXT DEFAULT '[]'");
    addColumn('users', 'gilded_heroes', "TEXT DEFAULT '[]'");
    addColumn('users', 'hero_looks', "TEXT DEFAULT '{}'");

    const progressTables = {
      player_counters: `
        CREATE TABLE IF NOT EXISTS player_counters (
          user_id INTEGER NOT NULL,
          counter TEXT NOT NULL,
          value INTEGER DEFAULT 0,
          PRIMARY KEY (user_id, counter),
          FOREIGN KEY (user_id) REFERENCES users (id)
        )
      `,
      player_won_heroes: `
        CREATE TABLE IF NOT EXISTS player_won_heroes (
          user_id INTEGER NOT NULL,
          hero TEXT NOT NULL,
          PRIMARY KEY (user_id, hero),
          FOREIGN KEY (user_id) REFERENCES users (id)
        )
      `,
      player_achievements: `
        CREATE TABLE IF NOT EXISTS player_achievements (
          user_id INTEGER NOT NULL,
          achievement_id TEXT NOT NULL,
          steps_paid INTEGER DEFAULT 0,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (user_id, achievement_id),
          FOREIGN KEY (user_id) REFERENCES users (id)
        )
      `,
      // Legacy stats per hero (looks.js LEGACY_STATS): wins, poison, defeats, taken, lone_wins
      hero_legacy: `
        CREATE TABLE IF NOT EXISTS hero_legacy (
          user_id INTEGER NOT NULL,
          hero TEXT NOT NULL,
          stat TEXT NOT NULL,
          value INTEGER DEFAULT 0,
          PRIMARY KEY (user_id, hero, stat),
          FOREIGN KEY (user_id) REFERENCES users (id)
        )
      `,
      pending_reveals: `
        CREATE TABLE IF NOT EXISTS pending_reveals (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          kind TEXT NOT NULL,
          merge_key TEXT,
          payload TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users (id)
        )
      `,
      // Queue bot (2026-12-15): which accounts are bots (no client sees or sets this), each player's bot level
      // (queueBot/level.js; no row = START_LEVEL), and one row per finished bot match.
      bot_accounts: `
        CREATE TABLE IF NOT EXISTS bot_accounts (
          user_id INTEGER PRIMARY KEY
        )
      `,
      bot_levels: `
        CREATE TABLE IF NOT EXISTS bot_levels (
          user_id INTEGER PRIMARY KEY,
          level INTEGER NOT NULL
        )
      `,
      bot_matches: `
        CREATE TABLE IF NOT EXISTS bot_matches (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          game_id TEXT,
          bot_user_id INTEGER,
          player_user_id INTEGER,
          mode TEXT,
          level INTEGER,
          player_won INTEGER,
          backup_moves INTEGER,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `,
    };
    for (const [name, sql] of Object.entries(progressTables)) {
      this.db.run(sql, (err) => {
        if (err) console.error(`Error creating ${name} table:`, err.message);
      });
    }
  }

  // DISABLED: No longer automatically giving all heroes to users
  // Heroes must now be purchased in the shop
  async initializeAvailableHeroes() {
    console.log('⚠️ Hero auto-initialization disabled - heroes must be purchased in shop');
    // No longer automatically giving all heroes to users
    return;
  }

  // DISABLED: No longer automatically refreshing heroes
  async refreshAvailableHeroes() {
    console.log('⚠️ Hero auto-refresh disabled - heroes must be purchased in shop');
    // No longer automatically adding newly enabled heroes
    return;
  }

  // User authentication methods
  async createUser(username, password) {
    username = capitalizeUsername(username);
    return new Promise((resolve, reject) => {
      // First check if username already exists, in any mix of capitals ("bob" is taken when "Bob" is)
      this.db.get('SELECT id FROM users WHERE username = ? COLLATE NOCASE', [username], (err, row) => {
        if (err) {
          reject(err);
          return;
        }
        
        if (row) {
          reject(new Error('Username already exists'));
          return;
        }

        // Hash the password
        hashPassword(password).then((hash) => {

          // Get starter heroes for new user (same as Gauntlet starter heroes)
          try {
            const { GAUNTLET_STARTER_HEROES } = require('./database');
            const starterHeroes = [...GAUNTLET_STARTER_HEROES];
            const heroesJson = JSON.stringify(starterHeroes);

            // Insert new user
            // A new player has every hero as news already: the pop-up is for accounts from before a release
            const insertQuery = `
              INSERT INTO users (username, password_hash, available_heroes, tutorial_completed, hero_news_seen)
              VALUES (?, ?, ?, 0, ?)
            `;

            this.db.run(insertQuery, [username, hash, heroesJson, latestReleaseId()], function(insertErr) {
              if (insertErr) {
                reject(insertErr);
                return;
              }

              resolve({
                id: this.lastID,
                username: username,
                victory_points: 0,
                survival_wins: 0,
                survival_losses: 0,
                survival_used_heroes: [],
                available_heroes: starterHeroes,
                holo_heroes: [],
                shards: 0
              });
            });
          } catch (heroErr) {
            reject(new Error('Error loading heroes data'));
          }
        }).catch(reject);
      });
    });
  }

  async authenticateUser(username, password) {
    return new Promise((resolve, reject) => {
      const query = `
        SELECT id, username, password_hash, victory_points, survival_wins, 
               survival_losses, survival_used_heroes, available_heroes, holo_heroes, shards, tutorial_completed,
               survival_paid, survival_run, survival_pack_reveal,
               enchanted_heroes, gilded_heroes, hero_looks
        FROM users 
        WHERE username = ? COLLATE NOCASE
        ORDER BY username = ? DESC
      `;

      // Capitals don't matter at login ("bob", "BOB" and "Bob" all find Bob). If two old accounts differ
      // only in capitals, the exact spelling is tried first, then the one whose password matches.
      this.db.all(query, [username, username], async (err, rows) => {
        if (err) {
          reject(err);
          return;
        }

        if (!rows || rows.length === 0) {
          reject(new Error('User not found'));
          return;
        }

        // Compare password
        let row = null;
        try {
          for (const candidate of rows) {
            if (await verifyPassword(password, candidate.password_hash)) {
              row = candidate;
              break;
            }
          }
        } catch (verifyErr) {
          reject(verifyErr);
          return;
        }
        Promise.resolve(row !== null).then(async (isMatch) => {

          if (!isMatch) {
            reject(new Error('Invalid password'));
            return;
          }

          // Update last login
          this.db.run('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?', [row.id]);

          // Parse JSON fields
          let survivalUsedHeroes = [];
          let availableHeroes = [];
          let holoHeroes = [];
          const survivalPackReveal = parsePackReveal(row.survival_pack_reveal);
          
          try {
            survivalUsedHeroes = JSON.parse(row.survival_used_heroes || '[]');
            availableHeroes = JSON.parse(row.available_heroes || '[]');
            holoHeroes = JSON.parse(row.holo_heroes || '[]');
          } catch (parseErr) {
            console.error('Error parsing user data:', parseErr);
          }

          // Get player stats (XP and level)
          try {
            const playerStats = await this.getPlayerStats(row.id);
            
            resolve({
              id: row.id,
              username: row.username,
              victory_points: row.victory_points,
              survival_wins: row.survival_wins,
              survival_losses: row.survival_losses,
              survival_used_heroes: survivalUsedHeroes,
              available_heroes: availableHeroes,
              holo_heroes: holoHeroes,
              shards: row.shards || 0,
              tutorial_completed: row.tutorial_completed !== 0,
              survival_paid: !!row.survival_paid,
              survival_run: row.survival_run || 0,
              survival_pack_reveal: survivalPackReveal,
              ...looksFields(row),
              hero_legacy: await this.getHeroLegacy(row.id).catch(() => ({})),
              xp: playerStats.xp,
              level: playerStats.level
            });
          } catch (statsErr) {
            console.error('Error fetching player stats:', statsErr);
            // Still resolve with user data, just without XP/level
            resolve({
              id: row.id,
              username: row.username,
              victory_points: row.victory_points,
              survival_wins: row.survival_wins,
              survival_losses: row.survival_losses,
              survival_used_heroes: survivalUsedHeroes,
              available_heroes: availableHeroes,
              holo_heroes: holoHeroes,
              shards: row.shards || 0,
              tutorial_completed: row.tutorial_completed !== 0,
              survival_paid: !!row.survival_paid,
              survival_run: row.survival_run || 0,
              survival_pack_reveal: survivalPackReveal,
              ...looksFields(row),
              hero_legacy: {},
              xp: 0,
              level: 1
            });
          }
        }).catch(reject);
      });
    });
  }

  async getUserById(userId) {
    return new Promise((resolve, reject) => {
      const query = `
        SELECT 
          u.id, u.username, u.victory_points, u.survival_wins, 
          u.survival_losses, u.survival_used_heroes, u.available_heroes, u.holo_heroes, u.shards,
          u.favorite_heroes, u.best_gauntlet_trial, u.player_id,
          u.survival_paid, u.survival_run, u.survival_pack_reveal,
          u.enchanted_heroes, u.gilded_heroes, u.hero_looks,
          ps.level, ps.xp
        FROM users u
        LEFT JOIN player_stats ps ON u.id = ps.user_id
        WHERE u.id = ?
      `;

      this.db.get(query, [userId], (err, row) => {
        if (err) {
          reject(err);
          return;
        }

        if (!row) {
          reject(new Error('User not found'));
          return;
        }

        // Parse JSON fields
        let survivalUsedHeroes = [];
        let availableHeroes = [];
        let holoHeroes = [];
        let favoriteHeroes = [];
        
        try {
          survivalUsedHeroes = JSON.parse(row.survival_used_heroes || '[]');
          availableHeroes = JSON.parse(row.available_heroes || '[]');
          holoHeroes = JSON.parse(row.holo_heroes || '[]');
          favoriteHeroes = JSON.parse(row.favorite_heroes || '[]');
        } catch (parseErr) {
          console.error('Error parsing user data:', parseErr);
        }

        const user = {
          id: row.id,
          username: row.username,
          victory_points: row.victory_points || 0,
          survival_wins: row.survival_wins || 0,
          survival_losses: row.survival_losses || 0,
          survival_used_heroes: survivalUsedHeroes,
          available_heroes: availableHeroes,
          holo_heroes: holoHeroes,
          shards: row.shards || 0,
          favorite_heroes: favoriteHeroes,
          xp: row.xp || 0,
          level: row.level || 1,
          best_gauntlet_trial: row.best_gauntlet_trial || 0,
          player_id: row.player_id || null,
          survival_paid: !!row.survival_paid,
          survival_run: row.survival_run || 0,
          survival_pack_reveal: parsePackReveal(row.survival_pack_reveal),
          ...looksFields(row),
        };
        this.getHeroLegacy(row.id)
          .then(legacy => resolve({ ...user, hero_legacy: legacy }))
          .catch(() => resolve({ ...user, hero_legacy: {} }));
      });
    });
  }

  // Hero news: the newest release the account has seen (null: none yet)
  async getHeroNewsSeen(userId) {
    return new Promise((resolve, reject) => {
      this.db.get('SELECT hero_news_seen FROM users WHERE id = ?', [userId], (err, row) => {
        if (err) return reject(err);
        resolve(row ? row.hero_news_seen ?? null : null);
      });
    });
  }

  async setHeroNewsSeen(userId, releaseId) {
    return new Promise((resolve, reject) => {
      this.db.run('UPDATE users SET hero_news_seen = ? WHERE id = ?', [releaseId, userId], function(err) {
        if (err) return reject(err);
        resolve(this.changes > 0);
      });
    });
  }

  async isTutorialCompleted(userId) {
    return new Promise((resolve, reject) => {
      this.db.get('SELECT tutorial_completed FROM users WHERE id = ?', [userId], (err, row) => {
        if (err) return reject(err);
        resolve(!row || row.tutorial_completed !== 0);
      });
    });
  }

  // Marks the tutorial done only if it was not already, in one statement: resolves true for the one
  // caller that made the change, so two requests at once can never both claim the reward.
  async claimTutorialCompletion(userId) {
    return new Promise((resolve, reject) => {
      this.db.run('UPDATE users SET tutorial_completed = 1 WHERE id = ? AND tutorial_completed = 0', [userId], function(err) {
        if (err) return reject(err);
        resolve(this.changes === 1);
      });
    });
  }

  async markTutorialCompleted(userId) {
    return new Promise((resolve, reject) => {
      this.db.run('UPDATE users SET tutorial_completed = 1 WHERE id = ?', [userId], function(err) {
        if (err) return reject(err);
        resolve(this.changes > 0);
      });
    });
  }

  async updateUserVictoryPoints(userId, points) {
    return new Promise((resolve, reject) => {
      const query = 'UPDATE users SET victory_points = victory_points + ? WHERE id = ?';
      
      this.db.run(query, [points, userId], function(err) {
        if (err) {
          reject(err);
          return;
        }
        resolve(this.changes > 0);
      });
    });
  }

  // kind is 'daily' or 'weekly'; rows from before kinds existed (kind NULL) are never read.
  async getQuestRows(userId, questDate, kind) {
    return new Promise((resolve, reject) => {
      this.db.all(
        'SELECT quest_id, progress, completed FROM player_quests WHERE user_id = ? AND quest_date = ? AND kind = ?',
        [userId, questDate, kind],
        (err, rows) => (err ? reject(err) : resolve(rows || []))
      );
    });
  }

  // Resolves true only if a row was inserted/updated; already-completed quests are left untouched.
  async saveQuestProgress(userId, questId, questDate, progress, completed) {
    return new Promise((resolve, reject) => {
      const query = `
        INSERT INTO player_quests (user_id, quest_id, quest_date, progress, completed)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id, quest_id, quest_date) DO UPDATE SET
          progress = excluded.progress,
          completed = excluded.completed
        WHERE player_quests.completed = 0
      `;
      this.db.run(query, [userId, questId, questDate, progress, completed ? 1 : 0], function(err) {
        if (err) {
          reject(err);
          return;
        }
        resolve(this.changes > 0);
      });
    });
  }

  // ---- Quests and achievements storage (2026-11-28) ----
  // Small promise wrappers for the statements below.
  _run(sql, params) {
    return new Promise((resolve, reject) => {
      this.db.run(sql, params, function(err) {
        if (err) return reject(err);
        resolve({ changes: this.changes, lastID: this.lastID });
      });
    });
  }

  _get(sql, params) {
    return new Promise((resolve, reject) => {
      this.db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
    });
  }

  _all(sql, params) {
    return new Promise((resolve, reject) => {
      this.db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
    });
  }

  // The day's (or week's) quests are written as rows with progress 0 when chosen; writing the same set
  // again changes nothing.
  async insertQuestRows(userId, questDate, kind, questIds) {
    for (const questId of questIds) {
      await this._run(
        'INSERT OR IGNORE INTO player_quests (user_id, quest_id, quest_date, progress, completed, kind) VALUES (?, ?, ?, 0, 0, ?)',
        [userId, questId, questDate, kind]);
    }
  }

  async getCounters(userId) {
    const rows = await this._all('SELECT counter, value FROM player_counters WHERE user_id = ?', [userId]);
    const counters = {};
    for (const row of rows) counters[row.counter] = row.value || 0;
    return counters;
  }

  async addCounters(userId, deltas) {
    for (const [counter, delta] of Object.entries(deltas || {})) {
      if (!delta) continue;
      await this._run(
        `INSERT INTO player_counters (user_id, counter, value) VALUES (?, ?, ?)
         ON CONFLICT(user_id, counter) DO UPDATE SET value = player_counters.value + excluded.value`,
        [userId, counter, delta]);
    }
  }

  // Keeps the larger of the stored value and this one (for "best" counts).
  async raiseCounter(userId, counter, value) {
    await this._run(
      `INSERT INTO player_counters (user_id, counter, value) VALUES (?, ?, ?)
       ON CONFLICT(user_id, counter) DO UPDATE SET value = MAX(player_counters.value, excluded.value)`,
      [userId, counter, value]);
  }

  async setCounter(userId, counter, value) {
    await this._run(
      `INSERT INTO player_counters (user_id, counter, value) VALUES (?, ?, ?)
       ON CONFLICT(user_id, counter) DO UPDATE SET value = excluded.value`,
      [userId, counter, value]);
  }

  // Resolves the number of different heroes the player has now won with.
  async addWonHeroes(userId, heroes) {
    for (const hero of heroes || []) {
      await this._run('INSERT OR IGNORE INTO player_won_heroes (user_id, hero) VALUES (?, ?)', [userId, hero]);
    }
    const row = await this._get('SELECT COUNT(*) AS n FROM player_won_heroes WHERE user_id = ?', [userId]);
    return (row && row.n) || 0;
  }

  async getAchievementSteps(userId) {
    const rows = await this._all(
      'SELECT achievement_id, steps_paid FROM player_achievements WHERE user_id = ?', [userId]);
    const steps = {};
    for (const row of rows) steps[row.achievement_id] = row.steps_paid || 0;
    return steps;
  }

  // Compare-and-set: moves steps_paid from fromSteps to toSteps only if it still is fromSteps (a missing row
  // counts as 0). Resolves true for the one caller that made the change, so a step never pays twice.
  async markAchievementSteps(userId, achievementId, fromSteps, toSteps) {
    if (fromSteps === 0) {
      const inserted = await this._run(
        'INSERT OR IGNORE INTO player_achievements (user_id, achievement_id, steps_paid) VALUES (?, ?, ?)',
        [userId, achievementId, toSteps]);
      if (inserted.changes === 1) return true;
    }
    const updated = await this._run(
      `UPDATE player_achievements SET steps_paid = ?, updated_at = CURRENT_TIMESTAMP
       WHERE user_id = ? AND achievement_id = ? AND steps_paid = ?`,
      [toSteps, userId, achievementId, fromSteps]);
    return updated.changes === 1;
  }

  // Resolves the new shard balance.
  async addShards(userId, amount) {
    await this._run('UPDATE users SET shards = shards + ? WHERE id = ?', [amount, userId]);
    const row = await this._get('SELECT shards FROM users WHERE id = ?', [userId]);
    return (row && row.shards) || 0;
  }

  // Resolves the new reveal's id.
  async addReveal(userId, kind, mergeKey, payload) {
    const result = await this._run(
      'INSERT INTO pending_reveals (user_id, kind, merge_key, payload) VALUES (?, ?, ?, ?)',
      [userId, kind, mergeKey == null ? null : mergeKey, JSON.stringify(payload)]);
    return result.lastID;
  }

  // Oldest first.
  async getReveals(userId) {
    const rows = await this._all(
      'SELECT id, kind, merge_key, payload, created_at FROM pending_reveals WHERE user_id = ? ORDER BY id',
      [userId]);
    return rows.map((row) => {
      let payload = {};
      try { payload = JSON.parse(row.payload || '{}'); } catch (e) { payload = {}; }
      return { id: row.id, kind: row.kind, merge_key: row.merge_key, payload, created_at: row.created_at };
    });
  }

  async updateRevealPayload(id, payload) {
    await this._run('UPDATE pending_reveals SET payload = ? WHERE id = ?', [JSON.stringify(payload), id]);
  }

  // Stores a changed reveal under a new id and deletes the old row, so a "seen" for the old id (sent by a
  // device that fetched it before the change) cannot delete the changed reveal. Resolves the new id.
  async replaceReveal(userId, oldId, kind, mergeKey, payload) {
    const id = await this.addReveal(userId, kind, mergeKey, payload);
    await this._run('DELETE FROM pending_reveals WHERE user_id = ? AND id = ?', [userId, oldId]);
    return id;
  }

  // Deletes only the caller's own rows; resolves how many went.
  async deleteReveals(userId, ids) {
    const list = (ids || []).filter((id) => Number.isInteger(id));
    if (list.length === 0) return 0;
    const marks = list.map(() => '?').join(', ');
    const result = await this._run(
      `DELETE FROM pending_reveals WHERE user_id = ? AND id IN (${marks})`, [userId, ...list]);
    return result.changes || 0;
  }

  async setWinStreak(userId, streak) {
    await this.getPlayerStats(userId); // makes the stats row if it is missing
    await this._run(
      'UPDATE player_stats SET win_streak = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?', [streak, userId]);
  }

  // Claims the first-win bonus for a UTC day; resolves true for the one caller that claimed it.
  async claimFirstWin(userId, day) {
    await this.getPlayerStats(userId); // makes the stats row if it is missing
    const result = await this._run(
      'UPDATE player_stats SET first_win_date = ? WHERE user_id = ? AND (first_win_date IS NULL OR first_win_date <> ?)',
      [day, userId, day]);
    return result.changes === 1;
  }

  // Claims the day-one credit; resolves true once per account.
  async claimBackfill(userId) {
    const result = await this._run(
      'UPDATE users SET progress_backfilled = 1 WHERE id = ? AND progress_backfilled = 0', [userId]);
    return result.changes === 1;
  }

  async updateSurvivalState(userId, wins, losses, usedHeroes) {
    return new Promise((resolve, reject) => {
      const usedHeroesJson = JSON.stringify(usedHeroes);
      const query = `
        UPDATE users 
        SET survival_wins = ?, survival_losses = ?, survival_used_heroes = ?
        WHERE id = ?
      `;
      
      this.db.run(query, [wins, losses, usedHeroesJson, userId], function(err) {
        if (err) {
          reject(err);
          return;
        }
        resolve(this.changes > 0);
      });
    });
  }

  async resetSurvivalState(userId) {
    return new Promise((resolve, reject) => {
      const query = `
        UPDATE users 
        SET survival_wins = 0, survival_losses = 0, survival_used_heroes = '[]'
        WHERE id = ?
      `;
      
      this.db.run(query, [userId], function(err) {
        if (err) {
          reject(err);
          return;
        }
        resolve(this.changes > 0);
      });
    });
  }

  async updateLastLogin(userId) {
    return new Promise((resolve, reject) => {
      const query = 'UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?';
      this.db.run(query, [userId], function(err) {
        if (err) {
          reject(err);
          return;
        }
        resolve(this.changes > 0);
      });
    });
  }

  // Friends system methods
  async sendFriendRequest(userId, friendId) {
    return new Promise((resolve, reject) => {
      // Check if users exist
      if (userId === friendId) {
        reject(new Error('Cannot add yourself as a friend'));
        return;
      }

      // Check if friendship already exists (either direction)
      const checkQuery = `
        SELECT * FROM friends 
        WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)
      `;

      this.db.get(checkQuery, [userId, friendId, friendId, userId], (err, row) => {
        if (err) {
          reject(err);
          return;
        }

        if (row) {
          if (row.status === 'accepted') {
            reject(new Error('Already friends'));
          } else if (row.status === 'pending') {
            reject(new Error('Friend request already sent'));
          }
          return;
        }

        // Insert new friend request
        const insertQuery = `
          INSERT INTO friends (user_id, friend_id, status)
          VALUES (?, ?, 'pending')
        `;

        this.db.run(insertQuery, [userId, friendId], function(insertErr) {
          if (insertErr) {
            reject(insertErr);
            return;
          }
          resolve({ success: true, requestId: this.lastID });
        });
      });
    });
  }

  async acceptFriendRequest(userId, requesterId) {
    return new Promise((resolve, reject) => {
      // Update the friend request to accepted
      const updateQuery = `
        UPDATE friends 
        SET status = 'accepted' 
        WHERE user_id = ? AND friend_id = ? AND status = 'pending'
      `;

      this.db.run(updateQuery, [requesterId, userId], function(err) {
        if (err) {
          reject(err);
          return;
        }

        if (this.changes === 0) {
          reject(new Error('Friend request not found'));
          return;
        }

        resolve({ success: true });
      });
    });
  }

  async rejectFriendRequest(userId, requesterId) {
    return new Promise((resolve, reject) => {
      const deleteQuery = `
        DELETE FROM friends 
        WHERE user_id = ? AND friend_id = ? AND status = 'pending'
      `;

      this.db.run(deleteQuery, [requesterId, userId], function(err) {
        if (err) {
          reject(err);
          return;
        }

        if (this.changes === 0) {
          reject(new Error('Friend request not found'));
          return;
        }

        resolve({ success: true });
      });
    });
  }

  async getUsername(userId) {
    return new Promise((resolve, reject) => {
      this.db.get('SELECT username FROM users WHERE id = ?', [userId], (err, row) => {
        if (err) return reject(err);
        resolve(row ? row.username : null);
      });
    });
  }

  async getFriends(userId) {
    return new Promise((resolve, reject) => {
      const query = `
        SELECT u.id, u.username, f.status, f.user_id as requester_id,
          (SELECT ps.profile_icon FROM player_stats ps WHERE ps.user_id = u.id LIMIT 1) AS profile_icon
        FROM friends f
        JOIN users u ON (
          CASE 
            WHEN f.user_id = ? THEN u.id = f.friend_id
            ELSE u.id = f.user_id
          END
        )
        WHERE (f.user_id = ? OR f.friend_id = ?) AND f.status = 'accepted'
      `;

      this.db.all(query, [userId, userId, userId], (err, rows) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(rows);
      });
    });
  }

  async getFriendRequests(userId) {
    return new Promise((resolve, reject) => {
      const query = `
        SELECT u.id, u.username, f.created_at,
          (SELECT ps.profile_icon FROM player_stats ps WHERE ps.user_id = u.id LIMIT 1) AS profile_icon
        FROM friends f
        JOIN users u ON u.id = f.user_id
        WHERE f.friend_id = ? AND f.status = 'pending'
      `;

      this.db.all(query, [userId], (err, rows) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(rows);
      });
    });
  }

  async getUserByUsername(username) {
    return new Promise((resolve, reject) => {
      // Exact spelling: the admin auto-login relies on it (a player's "admin1" is not the Admin1 account)
      const query = 'SELECT id, username FROM users WHERE username = ?';
      
      this.db.get(query, [username], (err, row) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(row);
      });
    });
  }

  // A player typing someone's name: capitals don't matter ("bob" finds Bob); the exact spelling wins
  // if two old accounts differ only in capitals.
  async findUserByName(username) {
    return new Promise((resolve, reject) => {
      const query = 'SELECT id, username FROM users WHERE username = ? COLLATE NOCASE ORDER BY username = ? DESC';
      this.db.get(query, [username, username], (err, row) => (err ? reject(err) : resolve(row)));
    });
  }

  async removeFriend(userId, friendId) {
    return new Promise((resolve, reject) => {
      // Remove friendship from both directions
      const deleteQuery = `
        DELETE FROM friends 
        WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)
      `;

      this.db.run(deleteQuery, [userId, friendId, friendId, userId], function(err) {
        if (err) {
          reject(err);
          return;
        }

        if (this.changes === 0) {
          reject(new Error('No friendship found to remove'));
          return;
        }

        resolve({ message: 'Friend removed successfully' });
      });
    });
  }

  // Messaging system methods
  async sendMessage(senderId, receiverId, message) {
    return new Promise((resolve, reject) => {
      const insertQuery = `
        INSERT INTO messages (sender_id, receiver_id, message)
        VALUES (?, ?, ?)
      `;

      this.db.run(insertQuery, [senderId, receiverId, message], function(err) {
        if (err) {
          reject(err);
          return;
        }

        resolve({
          id: this.lastID,
          sender_id: senderId,
          receiver_id: receiverId,
          message: message,
          created_at: new Date().toISOString()
        });
      });
    });
  }

  async getMessages(userId1, userId2, limit = 50) {
    return new Promise((resolve, reject) => {
      const query = `
        SELECT m.*, s.username as sender_username, r.username as receiver_username
        FROM messages m
        JOIN users s ON s.id = m.sender_id
        JOIN users r ON r.id = m.receiver_id
        WHERE (m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?)
        ORDER BY m.created_at DESC
        LIMIT ?
      `;

      this.db.all(query, [userId1, userId2, userId2, userId1, limit], (err, rows) => {
        if (err) {
          reject(err);
          return;
        }
        // Reverse to show oldest first
        resolve(rows.reverse());
      });
    });
  }

  // True when the two players are friends (an accepted request, either way round)
  areFriends(userId1, userId2) {
    return new Promise((resolve, reject) => {
      this.db.get(
        `SELECT 1 AS yes FROM friends
         WHERE ((user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)) AND status = 'accepted'`,
        [userId1, userId2, userId2, userId1],
        (err, row) => (err ? reject(err) : resolve(!!row)));
    });
  }

  // Unread messages to this player, one entry per sender: [{ senderId, username, count }]
  getUnreadMessageCounts(userId) {
    return new Promise((resolve, reject) => {
      this.db.all(
        `SELECT m.sender_id AS senderId, u.username AS username, COUNT(*) AS count
         FROM messages m JOIN users u ON u.id = m.sender_id
         WHERE m.receiver_id = ? AND m.read_at IS NULL
         GROUP BY m.sender_id, u.username`,
        [userId],
        (err, rows) => (err ? reject(err) : resolve((rows || []).map(r => ({ ...r, count: Number(r.count) })))));
    });
  }

  // The player has read everything this friend sent them
  markMessagesRead(userId, fromUserId) {
    return new Promise((resolve, reject) => {
      this.db.run(
        'UPDATE messages SET read_at = CURRENT_TIMESTAMP WHERE receiver_id = ? AND sender_id = ? AND read_at IS NULL',
        [userId, fromUserId],
        err => (err ? reject(err) : resolve()));
    });
  }

  // Messages are kept for a week, then deleted
  pruneOldMessages(days = 7) {
    return new Promise((resolve, reject) => {
      this.db.run(
        `DELETE FROM messages WHERE created_at < datetime('now', ?)`,
        [`-${days} days`],
        err => (err ? reject(err) : resolve()));
    });
  }

  // Delete all messages for a user (no longer called: messages are kept for a week, see pruneOldMessages)
  deleteAllUserMessages(userId) {
    return new Promise((resolve, reject) => {
      const query = `
        DELETE FROM messages 
        WHERE sender_id = ? OR receiver_id = ?
      `;

      this.db.run(query, [userId, userId], function(err) {
        if (err) {
          reject(err);
          return;
        }
        console.log(`Deleted ${this.changes} messages for user ${userId}`);
        resolve(this.changes);
      });
    });
  }

  // Player Stats Methods
  async getPlayerStats(userId) {
    return new Promise((resolve, reject) => {
      const query = `
        SELECT * FROM player_stats WHERE user_id = ?
      `;

      this.db.get(query, [userId], (err, row) => {
        if (err) {
          reject(err);
          return;
        }

        if (!row) {
          // Create default stats for new user
          this.createPlayerStats(userId)
            .then(stats => resolve(stats))
            .catch(error => reject(error));
        } else {
          // Parse hero usage count JSON
          try {
            row.hero_usage_count = JSON.parse(row.hero_usage_count || '{}');
          } catch (e) {
            row.hero_usage_count = {};
          }
          resolve(row);
        }
      });
    });
  }

  async createPlayerStats(userId) {
    return new Promise((resolve, reject) => {
      const query = `
        INSERT INTO player_stats (user_id, level, xp, total_wins, total_losses, hero_usage_count, highest_survival_run, profile_icon)
        VALUES (?, 1, 0, 0, 0, '{}', 0, 'Sorcerer')
      `;

      this.db.run(query, [userId], function(err) {
        if (err) {
          reject(err);
          return;
        }

        resolve({
          id: this.lastID,
          user_id: userId,
          level: 1,
          xp: 0,
          total_wins: 0,
          total_losses: 0,
          favorite_hero: null,
          hero_usage_count: {},
          highest_survival_run: 0,
          profile_icon: 'Sorcerer',
          win_streak: 0,
          first_win_date: null
        });
      });
    });
  }

  // levelUpCoins false: the levels are gained without their coins (queue-bot accounts)
  async updatePlayerXP(userId, xpGain, { levelUpCoins = true } = {}) {
    return new Promise((resolve, reject) => {
      // First get current stats
      this.getPlayerStats(userId)
        .then(stats => {
          // Carries the leftover XP across as many levels as it covers; levels have no cap.
          const { level: currentLevel, xp: currentXP, levelsGained, coinsGained } =
            applyXP({ level: stats.level, xp: stats.xp }, xpGain);

          const query = `
            UPDATE player_stats 
            SET xp = ?, level = ?, updated_at = CURRENT_TIMESTAMP 
            WHERE user_id = ?
          `;

          this.db.run(query, [currentXP, currentLevel, userId], (err) => {
            if (err) {
              reject(err);
              return;
            }

            // Every level gained pays LEVEL_UP_COINS
            if (levelsGained > 0 && levelUpCoins) {
              const vpGained = coinsGained;
              this.updateUserVictoryPoints(userId, vpGained)
                .then(() => {
                  resolve({
                    ...stats,
                    xp: currentXP,
                    level: currentLevel,
                    xpGained: xpGain,
                    leveledUp: levelsGained > 0,
                    levelsGained,
                    vpGained
                  });
                })
                .catch(reject);
            } else {
              resolve({
                ...stats,
                xp: currentXP,
                level: currentLevel,
                xpGained: xpGain,
                leveledUp: levelsGained > 0,
                levelsGained,
                vpGained: 0
              });
            }
          });
        })
        .catch(reject);
    });
  }

  getXPRequiredForLevel(level) {
    // XP needed to go from this level to the next (no level cap)
    return xpForNextLevel(level);
  }

  async checkAndLevelUpPlayer(userId) {
    // Check if player has excess XP and level them up with carryover
    return new Promise((resolve, reject) => {
      this.getPlayerStats(userId)
        .then(stats => {
          // Carries the leftover XP across as many levels as it covers; levels have no cap.
          const { level: currentLevel, xp: currentXP, levelsGained, coinsGained } =
            applyXP({ level: stats.level, xp: stats.xp }, 0);
          const leveledUp = levelsGained > 0;

          if (leveledUp) {
            console.log(`🎉 Player ${userId} leveled up to ${currentLevel}! Remaining XP: ${currentXP}`);
            // Every level gained pays LEVEL_UP_COINS
            const vpGained = coinsGained;

            // Update database with new level, remaining XP, and VP
            const updateQuery = `
              UPDATE player_stats 
              SET xp = ?, level = ?, updated_at = CURRENT_TIMESTAMP 
              WHERE user_id = ?
            `;
            
            this.db.run(updateQuery, [currentXP, currentLevel, userId], (err) => {
              if (err) {
                reject(err);
                return;
              }
              
              // Award Victory Points
              this.updateUserVictoryPoints(userId, vpGained)
                .then(() => {
                  resolve({
                    ...stats,
                    xp: currentXP,
                    level: currentLevel,
                    leveledUp: true,
                    oldLevel: stats.level,
                    levelsGained,
                    vpGained
                  });
                })
                .catch(reject);
            });
          } else {
            resolve({ ...stats, leveledUp: false });
          }
        })
        .catch(reject);
    });
  }

  // Counts a win or a loss. Battle XP is paid separately (economy.battleXP).
  async updatePlayerStats(userId, isWin) {
    return new Promise((resolve, reject) => {
      const winInc = isWin ? 1 : 0;
      const lossInc = isWin ? 0 : 1;

      const query = `
        UPDATE player_stats 
        SET total_wins = total_wins + ?, total_losses = total_losses + ?, updated_at = CURRENT_TIMESTAMP 
        WHERE user_id = ?
      `;

      this.db.run(query, [winInc, lossInc, userId], function(err) {
        if (err) {
          reject(err);
          return;
        }
        resolve({ winsAdded: winInc, lossesAdded: lossInc });
      });
    });
  }

  // Keeps the player's best Survival run. Runs give no XP of their own (Survival redesign 2026-11-29).
  // Resolves { newHighest, highestUpdated }.
  async updateSurvivalStats(userId, wins) {
    const stats = await this.getPlayerStats(userId);
    const best = stats.highest_survival_run || 0;
    const newHighest = Math.max(best, wins);
    await this._run(
      'UPDATE player_stats SET highest_survival_run = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?',
      [newHighest, userId]);
    return { newHighest, highestUpdated: newHighest > best };
  }

  // Pays for a new Survival run in one guarded write: spends `cost` coins and marks the run paid, only if the
  // player has no paid run and can afford it. Resolves true when it applied.
  async payForSurvivalRun(userId, cost) {
    const result = await this._run(
      'UPDATE users SET victory_points = victory_points - ?, survival_paid = 1, survival_run = COALESCE(survival_run, 0) + 1 WHERE id = ? AND COALESCE(survival_paid, 0) = 0 AND victory_points >= ?',
      [cost, userId, cost]);
    return result.changes === 1;
  }

  // Marks a run from before paid runs (it has wins, losses or used heroes) as paid, as a new run id.
  // Resolves true when it applied.
  async markOlderSurvivalRunPaid(userId) {
    const result = await this._run(
      'UPDATE users SET survival_paid = 1, survival_run = COALESCE(survival_run, 0) + 1 WHERE id = ? AND COALESCE(survival_paid, 0) = 0',
      [userId]);
    return result.changes === 1;
  }

  // Claims a paid Survival run for its settlement, once: clears the paid flag and the run (wins, losses, used
  // heroes) and adds its coin prize in one guarded write, so a crash can never claim the run without paying it.
  // Resolves true only for the call that cleared it, so a run is never paid twice.
  async claimSurvivalRun(userId, prize = 0) {
    const result = await this._run(
      "UPDATE users SET survival_paid = 0, survival_wins = 0, survival_losses = 0, survival_used_heroes = '[]', victory_points = victory_points + ? WHERE id = ? AND survival_paid = 1",
      [prize, userId]);
    return result.changes === 1;
  }

  // Marks whether the player has paid for a Survival run they have not finished.
  async setSurvivalPaid(userId, paid) {
    await this._run('UPDATE users SET survival_paid = ? WHERE id = ?', [paid ? 1 : 0, userId]);
  }

  // Stores the pack openings (PackCard { name, kind, holo, hero }[]) the player has not watched yet.
  async setSurvivalPackReveal(userId, cards) {
    await this._run('UPDATE users SET survival_pack_reveal = ? WHERE id = ?',
      [JSON.stringify(cards || []), userId]);
  }

  // Adds pack openings after any the player has not watched yet. The write only lands if the stored value is
  // still the one read, so a take (or another add) in between is never undone; it then reads again.
  async addSurvivalPackReveal(userId, cards) {
    if (!cards || !cards.length) return;
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = await this._get('SELECT survival_pack_reveal FROM users WHERE id = ?', [userId]);
      if (!row) return;
      const next = JSON.stringify([...parsePackReveal(row.survival_pack_reveal), ...cards]);
      const result = await this._run(
        'UPDATE users SET survival_pack_reveal = ? WHERE id = ? AND survival_pack_reveal IS ?',
        [next, userId, row.survival_pack_reveal]);
      if (result.changes === 1) return;
    }
    const names = cards.map(card => card.name || card.kind).join(', ');
    throw new Error(`Could not store the Survival pack openings (${names}) for user ${userId}`);
  }

  // Resolves the unseen pack openings and clears them, so each is shown once: the clear only lands if the
  // stored value is still the one read, so two takes at the same time cannot both return the cards.
  async takeSurvivalPackReveal(userId) {
    const row = await this._get('SELECT survival_pack_reveal FROM users WHERE id = ?', [userId]);
    const cards = parsePackReveal(row && row.survival_pack_reveal);
    if (!cards.length) return [];
    const result = await this._run(
      "UPDATE users SET survival_pack_reveal = '[]' WHERE id = ? AND survival_pack_reveal = ?",
      [userId, row.survival_pack_reveal]);
    return result.changes === 1 ? cards : [];
  }

  // Saves an opened pack in one guarded statement: spends `cost` coins, adds `shards`, and adds the new
  // heroes and holographics. Every holographic hero is also an owned hero. Applies only if the player
  // can still afford `cost`, so two simultaneous packs can never spend the same coins twice.
  // Resolves { success: true, newVP, shards, available_heroes, holo_heroes } or { success: false, error }.
  async savePack(userId, { cost = 0, shards = 0, addHeroes = [], addHolo = [], addEnchanted = [] } = {}) {
    const user = await this.getUserById(userId);
    if (!user) return { success: false, error: 'User not found' };
    if (user.victory_points < cost) return { success: false, error: 'Not enough to buy this.' };

    const updatedHeroes = [...new Set([...user.available_heroes, ...addHeroes, ...addHolo, ...addEnchanted])];
    const updatedHolo = [...new Set([...user.holo_heroes, ...addHolo])];
    const updatedEnchanted = [...new Set([...user.enchanted_heroes, ...addEnchanted])];
    // A newly gained finish is equipped at once (Enchanted over holographic when a card gave both)
    const looks = equipLooks(user.hero_looks, [
      ...addHolo.filter(n => !user.holo_heroes.includes(n)).map(n => [n, { rarity: 'holo' }]),
      ...addEnchanted.filter(n => !user.enchanted_heroes.includes(n)).map(n => [n, { rarity: 'enchanted' }]),
    ]);
    return new Promise((resolve, reject) => {
      this.db.run(
        'UPDATE users SET victory_points = victory_points - ?, shards = shards + ?, available_heroes = ?, holo_heroes = ?, enchanted_heroes = ?, hero_looks = ? WHERE id = ? AND victory_points >= ?',
        [cost, shards, JSON.stringify(updatedHeroes), JSON.stringify(updatedHolo), JSON.stringify(updatedEnchanted), JSON.stringify(looks), userId, cost],
        function(err) {
          if (err) return reject(err);
          if (this.changes !== 1) return resolve({ success: false, error: 'Not enough to buy this.' });
          resolve({
            success: true, newVP: user.victory_points - cost, shards: user.shards + shards, available_heroes: updatedHeroes,
            holo_heroes: updatedHolo, enchanted_heroes: updatedEnchanted, hero_looks: looks,
          });
        }
      );
    });
  }

  // Crafts a hero in one guarded statement: spends `price` shards and adds the hero to the owned heroes
  // (never as a holographic). Applies only if the player still has `price` shards, so two simultaneous
  // crafts can never spend the same shards twice.
  // Resolves { success: true, shards, available_heroes } or { success: false, error }.
  async craftHero(userId, heroName, price) {
    const user = await this.getUserById(userId);
    if (!user) return { success: false, error: 'User not found' };
    if (user.shards < price) return { success: false, error: 'Not enough shards.' };

    const updatedHeroes = [...new Set([...user.available_heroes, heroName])];
    return new Promise((resolve, reject) => {
      this.db.run(
        'UPDATE users SET shards = shards - ?, available_heroes = ? WHERE id = ? AND shards >= ?',
        [price, JSON.stringify(updatedHeroes), userId, price],
        function(err) {
          if (err) return reject(err);
          if (this.changes !== 1) return resolve({ success: false, error: 'Not enough shards.' });
          resolve({ success: true, shards: user.shards - price, available_heroes: updatedHeroes });
        }
      );
    });
  }

  // Crafts a hero's holographic in one guarded statement: spends `price` shards and adds the hero to the
  // holographics only (the route checks the plain hero is owned). Applies only if the player still has `price`
  // shards, so two simultaneous crafts can never spend the same shards twice.
  // Resolves { success: true, shards, holo_heroes } or { success: false, error }.
  async craftHolo(userId, heroName, price) {
    const user = await this.getUserById(userId);
    if (!user) return { success: false, error: 'User not found' };
    if (user.shards < price) return { success: false, error: 'Not enough shards.' };

    const updatedHolo = [...new Set([...user.holo_heroes, heroName])];
    const looks = equipLooks(user.hero_looks, [[heroName, { rarity: 'holo' }]]);
    return new Promise((resolve, reject) => {
      this.db.run(
        'UPDATE users SET shards = shards - ?, holo_heroes = ?, hero_looks = ? WHERE id = ? AND shards >= ?',
        [price, JSON.stringify(updatedHolo), JSON.stringify(looks), userId, price],
        function(err) {
          if (err) return reject(err);
          if (this.changes !== 1) return resolve({ success: false, error: 'Not enough shards.' });
          resolve({ success: true, shards: user.shards - price, holo_heroes: updatedHolo, hero_looks: looks });
        }
      );
    });
  }

  // ---- Hero looks (2026-11-29) ----

  // Crafts a hero's Gilded border in one guarded statement, like craftHolo (the route checks the hero is owned),
  // and equips it. Resolves { success: true, shards, gilded_heroes, hero_looks } or { success: false, error }.
  async craftGilded(userId, heroName, price) {
    const user = await this.getUserById(userId);
    if (!user) return { success: false, error: 'User not found' };
    if (user.shards < price) return { success: false, error: 'Not enough shards.' };

    const updatedGilded = [...new Set([...user.gilded_heroes, heroName])];
    const looks = equipLooks(user.hero_looks, [[heroName, { border: 'gilded' }]]);
    const result = await this._run(
      'UPDATE users SET shards = shards - ?, gilded_heroes = ?, hero_looks = ? WHERE id = ? AND shards >= ?',
      [price, JSON.stringify(updatedGilded), JSON.stringify(looks), userId, price]);
    if (result.changes !== 1) return { success: false, error: 'Not enough shards.' };
    return { success: true, shards: user.shards - price, gilded_heroes: updatedGilded, hero_looks: looks };
  }

  // Saves one hero's chosen look ({ border, rarity, legacy }; the caller checks the player has each). Resolves
  // the account's hero_looks.
  async setHeroLook(userId, heroName, look) {
    const user = await this.getUserById(userId);
    const looks = { ...(user.hero_looks || {}), [heroName]: { border: look.border, rarity: look.rarity, legacy: look.legacy } };
    await this._run('UPDATE users SET hero_looks = ? WHERE id = ?', [JSON.stringify(looks), userId]);
    return looks;
  }

  // { [hero]: { [stat]: n } }
  async getHeroLegacy(userId) {
    const rows = await this._all('SELECT hero, stat, value FROM hero_legacy WHERE user_id = ?', [userId]);
    const out = {};
    for (const row of rows) (out[row.hero] = out[row.hero] || {})[row.stat] = row.value || 0;
    return out;
  }

  // Adds one battle's legacy counts: { [hero]: { [stat]: delta } }
  async addHeroLegacy(userId, deltas) {
    for (const [hero, stats] of Object.entries(deltas || {})) {
      for (const [stat, delta] of Object.entries(stats || {})) {
        if (!delta) continue;
        await this._run(
          `INSERT INTO hero_legacy (user_id, hero, stat, value) VALUES (?, ?, ?, ?)
           ON CONFLICT(user_id, hero, stat) DO UPDATE SET value = hero_legacy.value + excluded.value`,
          [userId, hero, stat, delta]);
      }
    }
  }

  async updateHeroUsage(userId, heroName) {
    return new Promise((resolve, reject) => {
      this.getPlayerStats(userId)
        .then(stats => {
          const usageCount = stats.hero_usage_count || {};
          usageCount[heroName] = (usageCount[heroName] || 0) + 1;

          // Find most used hero
          let favoriteHero = null;
          let maxCount = 0;
          for (const [hero, count] of Object.entries(usageCount)) {
            if (count > maxCount) {
              maxCount = count;
              favoriteHero = hero;
            }
          }

          const query = `
            UPDATE player_stats 
            SET hero_usage_count = ?, favorite_hero = ?, updated_at = CURRENT_TIMESTAMP 
            WHERE user_id = ?
          `;

          this.db.run(query, [JSON.stringify(usageCount), favoriteHero, userId], function(err) {
            if (err) {
              reject(err);
              return;
            }

            resolve({ favoriteHero, usageCount });
          });
        })
        .catch(reject);
    });
  }

  async updateProfileIcon(userId, heroName) {
    return new Promise((resolve, reject) => {
      const query = `
        UPDATE player_stats 
        SET profile_icon = ?, updated_at = CURRENT_TIMESTAMP 
        WHERE user_id = ?
      `;

      this.db.run(query, [heroName, userId], function(err) {
        if (err) {
          reject(err);
          return;
        }

        resolve({ success: true });
      });
    });
  }

  async toggleFavoriteHero(userId, heroName) {
    return new Promise((resolve, reject) => {
      // First get current favorite heroes
      const getQuery = `SELECT favorite_heroes FROM users WHERE id = ?`;
      
      this.db.get(getQuery, [userId], (err, row) => {
        if (err) {
          reject(err);
          return;
        }

        if (!row) {
          reject(new Error('User not found'));
          return;
        }

        let favoriteHeroes = [];
        try {
          favoriteHeroes = JSON.parse(row.favorite_heroes || '[]');
        } catch (e) {
          favoriteHeroes = [];
        }

        // Toggle hero in favorites
        const index = favoriteHeroes.indexOf(heroName);
        let isFavorited = false;
        
        if (index > -1) {
          // Remove from favorites
          favoriteHeroes.splice(index, 1);
          isFavorited = false;
        } else {
          // Add to favorites
          favoriteHeroes.push(heroName);
          isFavorited = true;
        }

        // Update database
        const updateQuery = `UPDATE users SET favorite_heroes = ? WHERE id = ?`;
        
        this.db.run(updateQuery, [JSON.stringify(favoriteHeroes), userId], function(err) {
          if (err) {
            reject(err);
            return;
          }

          resolve({ 
            success: true, 
            favoriteHeroes, 
            isFavorited,
            heroName 
          });
        });
      });
    });
  }

  async getFavoriteHeroes(userId) {
    return new Promise((resolve, reject) => {
      const query = `SELECT favorite_heroes FROM users WHERE id = ?`;
      
      this.db.get(query, [userId], (err, row) => {
        if (err) {
          reject(err);
          return;
        }

        if (!row) {
          resolve([]);
          return;
        }

        try {
          const favoriteHeroes = JSON.parse(row.favorite_heroes || '[]');
          resolve(favoriteHeroes);
        } catch (e) {
          resolve([]);
        }
      });
    });
  }

  // Gauntlet methods
  async updateBestGauntletTrial(userId, trialReached) {
    return new Promise((resolve, reject) => {
      // First get current best
      const getQuery = `SELECT best_gauntlet_trial FROM users WHERE id = ?`;
      
      this.db.get(getQuery, [userId], (err, row) => {
        if (err) {
          reject(err);
          return;
        }

        const currentBest = row?.best_gauntlet_trial || 0;
        const newBest = Math.max(currentBest, trialReached);

        // Only update if new best is higher
        if (newBest > currentBest) {
          const updateQuery = `UPDATE users SET best_gauntlet_trial = ? WHERE id = ?`;
          
          this.db.run(updateQuery, [newBest, userId], function(err) {
            if (err) {
              reject(err);
              return;
            }

            resolve({ 
              previousBest: currentBest,
              newBest: newBest,
              improved: true
            });
          });
        } else {
          resolve({
            previousBest: currentBest,
            newBest: currentBest,
            improved: false
          });
        }
      });
    });
  }

  async calculateGauntletRewards(trialReached) {
    // XP rewards based on trial reached
    const xpRewards = {
      1: 5, 2: 10, 3: 15, 4: 20, 5: 25,
      6: 30, 7: 40, 8: 50, 9: 65, 10: 80,
      11: 100, 12: 125, 13: 150
    };

    // Victory points rewards based on trial reached
    const vpRewards = {
      1: 1, 2: 1, 3: 2, 4: 2, 5: 3,
      6: 3, 7: 4, 8: 5, 9: 6, 10: 8,
      11: 10, 12: 12, 13: 15
    };

    return {
      xp: xpRewards[trialReached] || 0,
      victoryPoints: vpRewards[trialReached] || 0
    };
  }

  async saveGauntletState(userId, runState) {
    return new Promise((resolve, reject) => {
      const query = `
        INSERT OR REPLACE INTO gauntlet_save_states 
        (user_id, current_trial, rerolls_remaining, shop_actions_remaining, roster, updated_at)
        VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      `;
      
      // The roster column also carries the run's win count and dead heroes (older saves stored a bare roster array)
      const rosterJson = JSON.stringify({
        version: 2,
        roster: runState.roster,
        trials_won: runState.trials_won || 0,
        dead_hero_ids: runState.dead_hero_ids || []
      });
      
      this.db.run(query, [userId, runState.current_trial, runState.rerolls_remaining, runState.shop_actions_remaining, rosterJson], (err) => {
        if (err) {
          console.error('Error saving gauntlet state:', err.message);
          reject(err);
        } else {
          console.log(`✅ Saved gauntlet state for user ${userId}`);
          resolve({ success: true });
        }
      });
    });
  }

  async loadGauntletState(userId) {
    return new Promise((resolve, reject) => {
      const query = `SELECT * FROM gauntlet_save_states WHERE user_id = ?`;
      
      this.db.get(query, [userId], (err, row) => {
        if (err) {
          console.error('Error loading gauntlet state:', err.message);
          reject(err);
        } else if (row) {
          console.log(`✅ Loaded gauntlet state for user ${userId}`);
          const saved = JSON.parse(row.roster);
          const legacy = Array.isArray(saved);
          resolve({
            success: true,
            runState: {
              current_trial: row.current_trial,
              rerolls_remaining: row.rerolls_remaining,
              shop_actions_remaining: row.shop_actions_remaining,
              roster: legacy ? saved : saved.roster,
              trials_won: legacy ? 0 : (saved.trials_won || 0),
              dead_hero_ids: legacy ? [] : (saved.dead_hero_ids || [])
            }
          });
        } else {
          resolve({ success: false, message: 'No saved state found' });
        }
      });
    });
  }

  async clearGauntletState(userId) {
    return new Promise((resolve, reject) => {
      const query = `DELETE FROM gauntlet_save_states WHERE user_id = ?`;
      
      this.db.run(query, [userId], (err) => {
        if (err) {
          console.error('Error clearing gauntlet state:', err.message);
          reject(err);
        } else {
          console.log(`✅ Cleared gauntlet state for user ${userId}`);
          resolve({ success: true });
        }
      });
    });
  }

  // ---- Queue bot storage (2026-12-15) ----
  async getBotUserIds() {
    const rows = await this._all('SELECT user_id FROM bot_accounts ORDER BY user_id', []);
    return rows.map(row => row.user_id);
  }

  // Every bot with its name and owned heroes, in one read.
  async getBotAccounts() {
    const rows = await this._all(
      'SELECT u.id, u.username, u.available_heroes FROM bot_accounts b JOIN users u ON u.id = b.user_id ORDER BY u.id', []);
    return rows.map(row => ({ id: row.id, username: row.username, availableHeroes: parseJson(row.available_heroes, []) }));
  }

  // A bot account looks like any player's: a user row (with a password nobody knows), seeded stats, and a
  // bot_accounts row that no client can see or set. A name taken in any capitals is refused.
  // Made whole or not at all: the password is hashed first, then the three inserts are issued back to back with no
  // await between them (statements run as they are issued, sql/compat.js). The stats and bot rows find the new user
  // by its fresh random hash, so they can never attach to another account.
  async createBotAccount({ username, profileIcon, level, xp, wins, losses }) {
    username = capitalizeUsername(username);
    const hash = await randomPasswordHash();
    const newUser = 'SELECT id FROM users WHERE username = ? AND password_hash = ?';
    const [user] = await Promise.all([
      this._run(
        `INSERT INTO users (username, password_hash, available_heroes, tutorial_completed, hero_news_seen)
         SELECT ?, ?, ?, 1, ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE username = ? COLLATE NOCASE)`,
        [username, hash, JSON.stringify(GAUNTLET_STARTER_HEROES), latestReleaseId(), username]),
      this._run(
        `INSERT INTO player_stats (user_id, level, xp, total_wins, total_losses, hero_usage_count, highest_survival_run, profile_icon)
         SELECT id, ?, ?, ?, ?, '{}', 0, ? FROM (${newUser})`,
        [level, xp, wins, losses, profileIcon, username, hash]),
      this._run(`INSERT INTO bot_accounts (user_id) SELECT id FROM (${newUser})`, [username, hash]),
    ]);
    if (!user.changes) throw new Error('Username already exists');
    return user.lastID;
  }

  async setOwnedHeroes(userId, names) {
    await this._run('UPDATE users SET available_heroes = ? WHERE id = ?', [JSON.stringify(names), userId]);
  }

  async getBotLevel(playerUserId) {
    const row = await this._get('SELECT level FROM bot_levels WHERE user_id = ?', [playerUserId]);
    return row ? row.level : BOT_START_LEVEL;
  }

  async setBotLevel(playerUserId, level) {
    await this._run(
      'INSERT INTO bot_levels (user_id, level) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET level = excluded.level',
      [playerUserId, level]);
  }

  async logBotMatch({ gameId, botUserId, playerUserId, mode, level, playerWon, backupMoves }) {
    await this._run(
      `INSERT INTO bot_matches (game_id, bot_user_id, player_user_id, mode, level, player_won, backup_moves)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [gameId, botUserId, playerUserId, mode, level, playerWon ? 1 : 0, backupMoves]);
  }

  close() {
    if (this.db) {
      this.db.close((err) => {
        if (err) {
          console.error('Error closing database:', err.message);
        } else {
          console.log('Database connection closed');
        }
      });
    }
  }

  // The one place the admin password hash is decided: the configured
  // ADMIN_PASSWORD if there is one, otherwise an unguessable random hash.
  async adminPasswordHash(adminPassword) {
    return adminPassword ? hashPassword(adminPassword) : randomPasswordHash();
  }

  // When ADMIN_PASSWORD is set, every existing AdminN account takes it (hashed once).
  async syncAdminPasswords(adminPassword) {
    if (!adminPassword) return;
    const hash = await hashPassword(adminPassword);
    await new Promise((resolve, reject) => {
      this.db.run(
        "UPDATE users SET password_hash = ? WHERE player_id = username AND (username GLOB 'Admin[0-9]' OR username GLOB 'Admin[0-9][0-9]' OR username = 'Admin100')",
        [hash],
        (err) => (err ? reject(err) : resolve())
      );
    });
  }

  // Auto-create admin accounts for testing
  async createAdminAccounts(adminPassword) {
    const adminAccounts = ['Admin1', 'Admin2', 'Admin3'];
    
    try {
      await this.syncAdminPasswords(adminPassword);
      // Get all enabled heroes
      const allHeroes = require('./heros.json');
      const enabledHeroes = allHeroes.filter(hero => !hero.disabled).map(hero => hero.name);
      const heroesJson = JSON.stringify(enabledHeroes);
      
      for (const adminName of adminAccounts) {
        // Check if admin already exists
        const existingAdmin = await new Promise((resolve, reject) => {
          this.db.get('SELECT id FROM users WHERE username = ?', [adminName], (err, row) => {
            if (err) reject(err);
            else resolve(row);
          });
        });
        
        if (existingAdmin) {
          console.log(`ℹ️ Admin account ${adminName} already exists`);
          continue;
        }
        
        // Create admin account
        const hash = await this.adminPasswordHash(adminPassword);
        
        const userId = await new Promise((resolve, reject) => {
          this.db.run(
            'INSERT INTO users (username, password_hash, available_heroes, victory_points, favorite_heroes, best_gauntlet_trial, player_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [adminName, hash, heroesJson, 1000, '[]', 0, adminName], // Give 1000 VP to admins
            function(err) {
              if (err) reject(err);
              else resolve(this.lastID);
            }
          );
        });
        
        // Create player stats with level 10
        await new Promise((resolve, reject) => {
          this.db.run(
            'INSERT INTO player_stats (user_id, level, xp) VALUES (?, ?, ?)',
            [userId, 10, 0],
            (err) => {
              if (err) reject(err);
              else resolve();
            }
          );
        });
        
        console.log(`✅ Created admin account: ${adminName} (Level 10, all heroes unlocked)`);
      }
    } catch (error) {
      console.error('Error creating admin accounts:', error);
    }
  }
}

// Starter heroes for Gauntlet mode
const GAUNTLET_STARTER_HEROES = [
  'Assassin', 'Barbarian', 'Cleric', 'Druid', 'Fighter',
  'Monk', 'Paladin', 'Ranger', 'Sorcerer', 'Wizard'
];

module.exports = Database;
module.exports.GAUNTLET_STARTER_HEROES = GAUNTLET_STARTER_HEROES;
