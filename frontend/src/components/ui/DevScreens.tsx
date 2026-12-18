import GameLobby from '../GameLobby';
import React, { useEffect, useState } from 'react';
import RequirementModal from '../RequirementModal';
import SettingsModal from '../SettingsModal';
import HowToPlayModal from '../HowToPlayModal';
import ProfileModal from '../ProfileModal';
import BattleEnd from '../BattleEnd';
import PackOpening from '../packs/PackOpening';
import type { PackCardKind, PackResult } from '../packs/packTypes';
import TutorialOverlay from '../tutorial/TutorialOverlay';
import Shop from '../Shop';
import HeroCollection from '../HeroCollection';
import { DEFAULT_VIEW, FILTER_LABELS, type BinderFilter } from '../binder/binderRules';
import config from '../../config';
import BadgeSprite from '../badges/BadgeSprite';
import BadgeToken from '../badges/BadgeToken';
import type { Badge } from '../../battle/badges';
import type { AchievementStrength, AchievementView, AchievementsView, LegacyAchievementView, QuestView, Reveal, SummaryLine } from '../../types';
import type { AchievementsTab } from '../binder/AchievementsBook';
import SurvivalTable from '../survival/SurvivalTable';
import type { SurvivalResult, SurvivalRun } from '../../survival/useSurvivalRun';
import type { CoinLine, Hero, SurvivalBattleXP, SurvivalPackCard, SurvivalRunState, SurvivalSettlement } from '../../types';
import '../../styles/HeroCard.css';
import HeroNewsPopup from '../lobby/HeroNewsPopup';
import { newsPages, type NewsRelease, type OldCard } from '../../lobby/heroNews';
import { getAnimSpeed, setAnimSpeed, type AnimSpeed } from '../../battleAnimations';
import FriendsDrawerView from '../social/FriendsDrawerView';
import FriendsButton from '../social/FriendsButton';
import MessageToast from '../social/MessageToast';
import type { FriendRow } from '../../social/friendSections';
import type { Message } from '../../types';

// Loaded only when asked for, so the battle screen stays out of the main bundle
const DevHack = React.lazy(() => import('./DevHack'));
const DevNumbers = React.lazy(() => import('./DevNumbers'));
const DevArea = React.lazy(() => import('./DevArea'));
const DevTaunt = React.lazy(() => import('./DevTaunt'));
const DevPoison = React.lazy(() => import('./DevPoison'));
const DevSummons = React.lazy(() => import('./DevSummons'));
const DevDecree = React.lazy(() => import('./DevDecree'));
const DevChrono = React.lazy(() => import('./DevChrono'));
const DevSlash = React.lazy(() => import('./DevSlash'));
const DevHeal = React.lazy(() => import('./DevHeal'));

// The shop with canned replies, so it can be looked at without signing in: /#screens/shop?coins=12&owned=all
// coins: the balance (23). shards: the shard balance (60). owned: none, some (default) or all of the pack heroes.
// fail=1: packs are refused with a server error. A pack gives one random hero; a repeat pays 10 shards.
const DevShop: React.FC<{ query: string }> = ({ query }) => {
  const params = new URLSearchParams(query);
  const [coins, setCoins] = useState(Number(params.get('coins') ?? 23));
  const shards = Number(params.get('shards') ?? 60);
  const [heroes, setHeroes] = useState<any[] | null>(null);
  const [owned, setOwned] = useState<string[]>([]);
  const fail = params.get('fail') === '1';

  useEffect(() => {
    const realFetch = window.fetch;
    const reply = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } }));
    let balance = coins;
    let shardBalance = shards;
    realFetch(`${config.API_BASE_URL}/api/heroes`).then(r => r.json()).then((list: any[]) => {
      const names: string[] = list.map(h => h.name);
      const ownedMode = params.get('owned') ?? 'some';
      let ownedNow = ownedMode === 'all' ? names : ownedMode === 'none' ? [] : names.filter((_, i) => i % 3 === 0);
      window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes('/api/heroes')) return reply(list);
        if (url.includes('/api/shop/purchase-pack')) {
          if (fail) return reply({ success: false, message: 'D1_ERROR: no such table' });
          const hero = list[Math.floor(Math.random() * list.length)];
          const repeat = ownedNow.includes(hero.name);
          const shardsGained = repeat ? 10 : 0;
          balance -= 20;
          shardBalance += shardsGained;
          if (!repeat) ownedNow = [...ownedNow, hero.name];
          const card = { name: hero.name, kind: repeat ? 'repeat' : 'new', holo: false, hero };
          return reply({
            success: true, card, cards: [card], coinsSpent: 20, coinsBack: 0, shardsGained, shards: shardBalance,
            newVP: balance, holo_heroes: [], available_heroes: ownedNow, heroCount: ownedNow.length, heroesReceived: [hero.name],
          });
        }
        return realFetch(input, init);
      };
      setOwned(ownedNow);
      setHeroes(list);
    }).catch(() => undefined);
    return () => { window.fetch = realFetch; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!heroes) return null;
  return (
    <Shop
      onClose={() => undefined}
      userId={1}
      victoryPoints={coins}
      shards={shards}
      availableHeroes={owned}
      holoHeroes={owned.slice(0, 2)}
      onPurchaseComplete={() => undefined}
      onVictoryPointsChange={setCoins}
    />
  );
};

// The binder with canned replies: /#screens/binder?owned=all&holo=2&hero=Ninja
// signedin=0: signed out. owned: some (default: the mockup's 27 of 40), all or none. holo: how many owned heroes are
// holographic (5). hero: open on this hero. filter: the filter to open on (all, owned, favourites, holo, not-owned,
// disabled). fail=1: the heroes request fails. shards: the shard balance (140). craft: ok (default), refuse (the
// server says "Not enough shards."), old (an old server: 404) or slow (the reply takes 3 seconds); it answers the
// holographic craft the same way. achievements=old: an old server with no achievements (404). craft-holo: open on an
// owned hero without its holographic (Monk, unless hero says otherwise) with enough shards for it (yes: 260) or too
// few (short: 150), unless shards says otherwise.
const BINDER_NOT_OWNED = ['Assassin', 'Bomber', 'Champion', 'Cleric', 'Diplomat', 'Elementalist', 'Hoarder', 'Mech',
  'Plague Spreader', 'Shaman', 'Silencer', 'Timekeeper', 'Warden'];
const BINDER_HOLO = ['Angel', 'Blood Hunter', 'Paladin', 'Ninja', 'Dragon Rider'];
const BINDER_FAVOURITES = ['Arcane Archer', 'Barbarian', 'Blood Hunter', 'Monk', 'Wizard', 'Reaper'];
// The achievements book: /#screens/achievements?tab=general (default), heroes or rare (the mockup's book-* states)
const DEV_CAREER_PAY = [10, 20, 40, 80, 150];
const DEV_FEAT_PAY = { hard: 60, very_hard: 120 };
const devOwned = (hero?: string) => (hero ? { hero, owned: !BINDER_NOT_OWNED.includes(hero) } : {});
const devCareer = (id: string, text: string, steps: number[], value: number, hero?: string,
  pay: number[] = DEV_CAREER_PAY): AchievementView => {
  const paid = steps.filter(s => value >= s).length;
  const done = paid >= steps.length;
  return { id, text, kind: 'career', steps, value, done, shards: done ? 0 : pay[paid], ...devOwned(hero) };
};
const devFeat = (id: string, text: string, kind: 'hard' | 'very_hard', done: boolean, hero?: string): AchievementView =>
  ({ id, text, kind, done, shards: DEV_FEAT_PAY[kind], ...devOwned(hero) });
const devHeroId = (hero: string) => `h_${hero.toLowerCase().replace(/ /g, '_')}`;
const DEV_HERO_VALUES = [0, 2, 7, 0, 31, 4, 0, 11, 26, 1, 0, 5];
const devHero = (hero: string, text: string, steps: number[] | 'hard' | 'very_hard', i: number): AchievementView =>
  (Array.isArray(steps)
    ? devCareer(devHeroId(hero), text, steps, DEV_HERO_VALUES[i % DEV_HERO_VALUES.length] * Math.ceil(steps[0] / 5), hero)
    : devFeat(devHeroId(hero), text, steps, hero === 'Monk', hero));
function devAchievementBook(): AchievementsView {
  const general = [
    devCareer('g_wins', 'Win battles', [10, 50, 200, 1000], 63),
    devCareer('g_draft_wins', 'Win Draft battles', [10, 50, 200], 3),
    devCareer('g_survival_wins', 'Win Survival matches', [10, 50, 200], 12),
    devCareer('g_best_survival', 'Best Survival run', [3, 5, 7], 7),
    devCareer('g_seven_wins', 'Win 7 in a Survival run', [1, 5, 10], 2, undefined, [300, 600, 1000]),
    devCareer('g_one_left', 'Win with one hero left', [5, 25, 100], 9),
    devCareer('g_second', 'Win going second', [10, 50], 28),
    devCareer('g_streak', 'Wins in a row', [3, 5, 10], 4),
    devCareer('g_won_heroes', 'Win with different heroes on your team', [10, 20, 40], 22),
    devCareer('g_damage', 'Deal damage', [500, 5000, 25000], 6240),
    devCareer('g_defeats', 'Defeat enemy heroes', [50, 500, 2500], 188),
    devCareer('g_crits', 'Land critical hits', [25, 250, 1000], 71),
    devCareer('g_heals', 'Heal HP', [100, 1000, 5000], 940),
    devCareer('g_heroes', 'Own heroes', [20, 30, 40], 27),
    devCareer('g_holo', 'Own holographics', [1, 5, 10, 20, 40], 6),
    devCareer('g_packs', 'Open packs', [10, 50, 200], 31),
    devCareer('g_crafts', 'Craft cards', [1, 5, 20], 0),
    devCareer('g_dailies', 'Complete daily quests', [10, 50, 200], 38),
    devCareer('g_weeklies', 'Complete weekly quests', [5, 20, 50], 3),
    devCareer('g_level', 'Reach level', [5, 10, 20, 30, 50], 7),
  ];
  const heroes = ([
    ['Ace', 'Turn a roll of 1 into a crit with Ace Up The Sleeve', [3, 10, 30]],
    ['Angel', 'Resurrect an ally that then defeats an enemy', 'hard'],
    ['Arcane Archer', 'Hit enemies with Volley', [10, 50, 200]],
    ['Assassin', 'Give Poison with Poison Strike', [15, 75, 300]],
    ['Barbarian', 'Defeat heroes with Reckless Swing', [3, 15, 60]],
    ['Beast Tamer', 'Deal damage with Command Attack', [40, 200, 800]],
    ['Berserker', 'Deal 10 damage in one hit', 'hard'],
    ['Blood Hunter', 'Deal damage with Crimson Rite', [40, 200, 800]],
    ['Bomber', 'Defeat the hero that defeated Bomber, with Explosion', 'hard'],
    ['Brawler', 'Hit with both attacks in one turn', [10, 40, 150]],
    ['Cavalier', 'Allies hit Ridden Down enemies', [5, 25, 100]],
    ['Champion', 'Win with Champion as your last hero standing', 'hard'],
    ['Cleric', 'Allies hit thanks to Bless', [5, 25, 100]],
    ['Diplomat', 'Allies deal damage with Declare War', [30, 150, 600]],
    ['Dragon Rider', 'Defeat heroes with Fire Breath', [3, 15, 60]],
    ['Druid', 'Heal HP', [30, 150, 600]],
    ['Dual Defender', 'Disarm enemies', [10, 40, 150]],
    ['Elementalist', 'Hit 2 enemies with one Thunderclap', [10, 40, 150]],
    ['Engineer', 'Turrets deal 10 damage in one battle', 'hard'],
    ['Fighter', 'Defeat 2 heroes with one Cleave', 'hard'],
    ['Hoarder', 'Collect Weapons', [10, 40, 150]],
    ['Mech', 'Defeat 2 enemies with Self Destruct', 'hard'],
    ['Medic', 'Heal HP with Triage', [30, 150, 600]],
    ['Monk', 'Deflect 2 attacks in one battle', 'hard'],
    ['Ninja', 'Vanish', [10, 40, 150]],
    ['Paladin', 'Taunt enemies with Shield of Faith', [5, 25, 100]],
    ['Crusher', "Land Pummel's extra 1D6", [5, 25, 100]],
    ['Piercer', "Deal Piercing Strike's extra 1D6", [5, 25, 100]],
    ['Planar', 'Silence enemies with Plane of Silence', [10, 40, 150]],
    ['Plague Spreader', 'Give 8 Poison in one battle', 'hard'],
    ['Pyromancer', 'Defeat 2 heroes with one Incinerate', 'very_hard'],
    ['Ranger', 'Deal damage with Ranger', [50, 250, 1000]],
    ['Reaper', 'Heal to full with Soul Harvest', [3, 15, 60]],
    ['Shaman', 'Hit with Elemental Strike at 3 Totems', [5, 25, 100]],
    ['Shroomguard', 'Remove Poison from allies with Cleansing Spores', [5, 25, 100]],
    ['Silencer', 'Silence enemies', [10, 40, 150]],
    ['Sorcerer', 'Cast again with Twin Spell', [5, 25, 100]],
    ['Swordsman', 'Land critical hits', [5, 25, 100]],
    ['Timekeeper', 'Defeat heroes with Chrono Shift', [3, 15, 60]],
    ['Warden', 'Retaliate against attackers', [10, 40, 150]],
    ['Warlock', 'Heal HP with Vitality Drain', [25, 120, 500]],
    ['Wizard', 'Defeat 2 heroes with one Fireball', 'hard'],
  ] as [string, string, number[] | 'hard' | 'very_hard'][]).map(([hero, text, steps], i) => devHero(hero, text, steps, i));
  const rare = [
    devFeat('r_all_alive', 'Win with all three heroes alive', 'hard', true),
    devFeat('r_one_hp', 'Win with a hero at exactly 1 HP', 'hard', false),
    devFeat('r_two_one_action', 'Defeat 2 enemies with one action', 'hard', false),
    devFeat('r_eight_turns', 'Win within 8 of your turns', 'hard', false),
    devFeat('r_three_one_action', 'Defeat all 3 enemies with one action', 'very_hard', false),
    devFeat('r_last_vs_three', 'Win with your last hero after the enemy still had all three', 'very_hard', false),
    devFeat('r_full_hp_crit', 'Land a crit that defeats a hero at full HP', 'very_hard', false),
  ];
  let stepsDone = 0;
  let stepsTotal = 0;
  let shardsEarned = 0;
  for (const a of [...general, ...heroes, ...rare]) {
    if (a.steps) {
      const paid = a.steps.filter(s => (a.value ?? 0) >= s).length;
      stepsDone += paid;
      stepsTotal += a.steps.length;
      for (let i = 0; i < paid; i++) shardsEarned += DEV_CAREER_PAY[i];
    } else {
      stepsTotal += 1;
      if (a.done) { stepsDone += 1; shardsEarned += a.shards; }
    }
  }
  // Legacies, each with its heroes' progress (unlocked first)
  const legacy = (key: LegacyAchievementView['legacy'], name: string, text: string, target: number, rows: [string, number][],
    heroes: string[] | null = null): LegacyAchievementView => {
    const progress = rows.map(([hero, value]) => ({ hero, value, done: value >= target }));
    return { id: `l_${key}`, kind: 'legacy', legacy: key, name, text, target, heroes, progress, unlocked: progress.filter(p => p.done).length, done: progress.some(p => p.done) };
  };
  const legacies = [
    legacy('veteran', 'Veteran', 'Win 20 battles with one hero', 20, [['Paladin', 112], ['Ninja', 47], ['Monk', 23], ['Barbarian', 7], ['Wizard', 4], ['Druid', 2], ['Ace', 1]]),
    legacy('venomous', 'Venomous', 'Give 50 Poison with one hero', 50, [['Plague Spreader', 1284], ['Shroomguard', 12]], ['Assassin', 'Plague Spreader', 'Shroomguard']),
    legacy('executioner', 'Executioner', 'Defeat 20 enemy heroes with one hero', 20, [['Ninja', 64], ['Ranger', 18], ['Fighter', 9]]),
    legacy('tank', 'Tank', 'Take 100 damage from enemies your hero taunted', 100, [['Paladin', 140], ['Warden', 64]], ['Paladin', 'Warden', 'Mech']),
    legacy('laststand', 'Last Stand', 'Win 10 battles with one hero as your last hero standing', 10, [['Monk', 11], ['Champion', 2]]),
  ];
  return { tabs: { general, heroes, rare, legacies }, stepsDone, stepsTotal, shardsEarned };
}

const DEV_HOLO_SHARDS: Record<string, number> = { yes: 260, short: 150 };

const DevBinder: React.FC<{ query: string; side?: 'achievements' }> = ({ query, side }) => {
  const params = new URLSearchParams(query);
  const craftHolo = params.get('craft-holo') ?? '';
  const holoShards = DEV_HOLO_SHARDS[craftHolo];
  const signedIn = params.get('signedin') !== '0';
  const filterParam = params.get('filter');
  const filter = filterParam && filterParam in FILTER_LABELS ? filterParam as BinderFilter : DEFAULT_VIEW.filter;
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const realFetch = window.fetch;
    const reply = (body: unknown, status = 200) =>
      Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
    let favourites = [...BINDER_FAVOURITES];
    realFetch(`${config.API_BASE_URL}/api/heroes?showAll=true`).then(r => r.json()).then((list: any[]) => {
      const enabled: string[] = list.filter(h => !h.disabled).map(h => h.name);
      const ownedMode = params.get('owned') ?? 'some';
      let owned = ownedMode === 'all' ? enabled : ownedMode === 'none' ? [] : enabled.filter(n => !BINDER_NOT_OWNED.includes(n));
      let shards = Number(params.get('shards') ?? holoShards ?? 140);
      const craftMode = params.get('craft') ?? 'ok';
      const holoCount = Number(params.get('holo') ?? BINDER_HOLO.length);
      let holo = [...BINDER_HOLO.filter(n => owned.includes(n)), ...owned.filter(n => !BINDER_HOLO.includes(n))].slice(0, holoCount);
      // Hero looks (looks=0: none): some Enchanted and Gilded heroes and legacy stats, so the window has things to show
      const withLooks = params.get('looks') !== '0';
      let gilded = withLooks ? ['Paladin'].filter(n => owned.includes(n)) : [];
      const enchanted = withLooks ? ['Ninja', 'Monk', 'Plague Spreader'].filter(n => owned.includes(n)) : [];
      let heroLooks: Record<string, Record<string, string>> = withLooks
        ? { Ninja: { border: 'none', rarity: 'enchanted', legacy: 'executioner' }, Paladin: { border: 'gilded', rarity: 'holo', legacy: 'tank' } }
        : {};
      const heroLegacy = withLooks ? {
        Ninja: { wins: 47, defeats: 64 }, Monk: { wins: 23, lone_wins: 11 }, Paladin: { wins: 112, taunt_taken: 140 },
        'Plague Spreader': { wins: 12, poison: 1284 }, Barbarian: { wins: 7 },
      } : {};
      window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes('/api/heroes')) {
          if (params.get('fail') === '1') return reply({ error: 'canned failure' }, 500);
          // As the server: disabled heroes only come with showAll (the signed-in request)
          return reply(url.includes('showAll=true') ? list : list.filter(h => !h.disabled));
        }
        if (url.includes('/api/favorite-heroes/')) return reply({ favoriteHeroes: favourites });
        if (url.includes('/api/achievements')) {
          return params.get('achievements') === 'old' ? reply({ error: 'Not found' }, 404) : reply({ success: true, ...devAchievementBook() });
        }
        if (url.includes('/api/user/')) {
          return reply({ success: true, user: {
            available_heroes: owned, holo_heroes: holo, shards,
            enchanted_heroes: enchanted, gilded_heroes: gilded, hero_looks: heroLooks, hero_legacy: heroLegacy,
          } });
        }
        if (url.includes('/api/shop/craft-gilded')) {
          if (craftMode === 'old') return reply({ error: 'Not found' }, 404);
          if (craftMode === 'refuse') return reply({ success: false, message: 'Not enough shards.' }, 400);
          const { heroName } = JSON.parse(String(init?.body)) as { heroName: string };
          gilded = [...gilded, heroName];
          heroLooks = { ...heroLooks, [heroName]: { ...heroLooks[heroName], border: 'gilded' } };
          shards -= 300;
          return reply({ success: true, heroName, shards, gilded_heroes: gilded, hero_looks: heroLooks });
        }
        if (url.includes('/api/shop/look')) {
          const { heroName, ...look } = JSON.parse(String(init?.body)) as Record<string, string>;
          heroLooks = { ...heroLooks, [heroName]: look };
          return reply({ success: true, heroName, hero_looks: heroLooks });
        }
        if (url.includes('/api/shop/craft-holo')) {
          if (craftMode === 'old') return reply({ error: 'Not found' }, 404);
          if (craftMode === 'refuse') return reply({ success: false, message: 'Not enough shards.' }, 400);
          const { heroName } = JSON.parse(String(init?.body)) as { heroName: string };
          holo = [...holo, heroName];
          shards -= 200;
          const body = { success: true, heroName, hero: list.find(h => h.name === heroName), shards, holo_heroes: holo, available_heroes: owned };
          if (craftMode !== 'slow') return reply(body);
          return new Promise<Response>(resolve => { window.setTimeout(() => { void reply(body).then(resolve); }, 3000); });
        }
        if (url.includes('/api/shop/craft')) {
          if (craftMode === 'old') return reply({ error: 'Not found' }, 404);
          if (craftMode === 'refuse') return reply({ success: false, message: 'Not enough shards.' }, 400);
          const { heroName } = JSON.parse(String(init?.body)) as { heroName: string };
          owned = [...owned, heroName];
          shards -= 100;
          const body = { success: true, heroName, hero: list.find(h => h.name === heroName), shards, available_heroes: owned, heroCount: owned.length };
          if (craftMode !== 'slow') return reply(body);
          return new Promise<Response>(resolve => { window.setTimeout(() => { void reply(body).then(resolve); }, 3000); });
        }
        if (url.includes('/api/toggle-favorite-hero')) {
          const { heroName } = JSON.parse(String(init?.body)) as { heroName: string };
          favourites = favourites.includes(heroName) ? favourites.filter(n => n !== heroName) : [...favourites, heroName];
          return reply({ success: true, favoriteHeroes: favourites });
        }
        return realFetch(input, init);
      };
      setReady(true);
    }).catch(() => undefined);
    return () => { window.fetch = realFetch; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!ready) return null;
  return (
    <HeroCollection
      onClose={() => undefined}
      userId={signedIn ? 1 : undefined}
      initialHero={params.get('hero') ?? (holoShards !== undefined ? 'Monk' : undefined)}
      initialView={{ ...DEFAULT_VIEW, filter }}
      initialSide={side}
      initialTab={(['general', 'heroes', 'rare'] as AchievementsTab[]).find(t => t === params.get('tab'))}
    />
  );
};

// Every battle badge on bare card faces at 260, 180 and 129px: /#screens/badges?open=260-turrets
// A tap toggles a bubble and a mouse hover opens one, one at a time. open: the bubble to start with, "<width>-<badge key>".
const b = (key: Badge['key'], symbol: string, rim: Badge['rim'], short: string, full: string, count?: string): Badge =>
  ({ key, symbol, rim, short, full, ...(count ? { count } : {}) });
const BADGE_CARDS: Badge[][] = [
  [
    b('turrets', 'i-golem', 'buff', 'Turrets 2/3', "2 of 3 Turrets. At the end of Engineer's turn each deals 1D4 damage to a random enemy. One is given up to block damage.", '2'),
    b('hidden', 'i-hidden', 'buff', 'Hidden', "Can't be Focused until Ninja's next turn."),
    b('poison', 'i-poison', 'poison', 'Poison 3', 'Takes 3 damage at the end of its turn.', '3'),
    b('taunted', 'i-taunt', 'debuff', 'Taunted: Warden', 'Must Focus Warden with attacks and abilities on its next turn.'),
    { ...b('tauntComing', 'i-taunt', 'debuff', 'Taunt coming', 'Will be taunted by Paladin at the end of this turn.'), dashed: true },
    b('defenseDown', 'i-defdown', 'debuff', 'Defense -1', "Piercing Shot: -1 Defense until Ranger's next turn.", '-1'),
  ],
  [
    b('totems', 'i-totem2', 'buff', 'Totems 2/3', '2 of 3 Totems. Elemental Strike adds a Totem, even on a miss. It deals 1D4 damage per Totem.'),
    b('beast', 'i-paw', 'buff', 'Beast out', "The Beast is out. Beast Tamer's attacks have advantage."),
    b('bloodbath', 'i-blood', 'buff', 'Bloodbath +2', '+2 damage to attacks (max 3).', '+2'),
    b('frenzy', 'i-flame', 'buff', 'Frenzy', 'Below 10 HP: Berserker can attack twice per turn.'),
    b('desperateBlows', 'i-blows', 'buff', 'Desperate Blows', "Below 10 HP: Fighter's attacks have advantage."),
  ],
  [
    b('arcaneShield', 'i-ashield', 'buff', 'Arcane Shield', 'The first hit of more than 7 damage is reduced to 0.'),
    b('windWall', 'i-wind', 'buff', 'Wind Wall +1', "+1 Defense until Elementalist's next turn.", '+1'),
    b('silenced', 'i-silence', 'debuff', 'Silenced 1', "Can't use abilities for 1 more turn.", '1'),
    b('disarmed', 'i-stun', 'debuff', 'Disarmed 1', "Can't make basic attacks for 1 more turn.", '1'),
    b('stunned', 'i-stun', 'debuff', 'Stunned 1', "Can't attack or use abilities for 1 more turn.", '1'),
    b('bribed', 'i-bribe', 'debuff', 'Bribed', "Can't use its ability on Hoarder until Hoarder's next turn."),
  ],
  [
    b('guidingBolt', 'i-exposed', 'debuff', 'Guiding Bolt', 'The next attack or ability roll against this hero has advantage.'),
    b('rideDown', 'i-shoe', 'debuff', 'Ride Down', 'Attacks against this hero have advantage.'),
    b('healthLink', 'i-link', 'debuff', 'Health Link', 'The next time Angel takes damage, this hero takes it too.'),
    b('arcaneMark', 'i-mark', 'debuff', 'Arcane mark', 'Arcane Archer deals +1D4 to this hero.'),
    b('hacked', 'i-hack', 'debuff', 'Hacked', 'Controlled by Hacker until it has used its actions.'),
    b('specialLost', 'i-nospecial', 'debuff', 'No special', 'System Failure: this hero lost its special for the rest of the battle.'),
  ],
];
const TOTEM_STEPS: Badge[] = [1, 2, 3].map(n =>
  b('totems', `i-totem${n}`, 'buff', `Totems ${n}/3`, `${n} of 3 Totems. Elemental Strike adds a Totem, even on a miss. It deals 1D4 damage per Totem.`));
const DevBadges: React.FC<{ query: string }> = ({ query }) => {
  const [open, setOpen] = useState<string | null>(new URLSearchParams(query).get('open'));
  const [pinned, setPinned] = useState(open !== null);
  const token = (badge: Badge, id: string) => (
    <BadgeToken
      key={id}
      badge={badge}
      open={open === id}
      onToggle={() => { setOpen(open === id && pinned ? null : id); setPinned(!(open === id && pinned)); }}
      onHoverChange={hovering => { if (!pinned) setOpen(hovering ? id : null); }}
    />
  );
  return (
    <div style={{ minHeight: '100vh', padding: 'var(--space-5)', background: 'var(--felt-surface)', display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
      <BadgeSprite />
      {/* The drawings, large, to judge them against the mockup. Off a card the bubble is centred on its token. */}
      <div className="dev-badges-big" style={{ display: 'flex', gap: '0.6em', flexWrap: 'wrap', fontSize: 26, paddingLeft: '14em' }}>
        {[...TOTEM_STEPS.map((badge, i) => [badge, `big-totem${i + 1}`] as const),
          ...BADGE_CARDS.flat().filter(badge => badge.key !== 'totems').map(badge => [badge, `big-${badge.key}`] as const),
        ].map(([badge, id]) => token(badge, id))}
      </div>
      {[260, 180, 129].map(width => (
        <div key={width} style={{ display: 'flex', gap: 'var(--space-5)', alignItems: 'flex-start', flexWrap: 'wrap' }}>
          {BADGE_CARDS.map((badges, card) => (
            <div
              key={card}
              className="hero-card hero-layout-card"
              style={{
                '--hero-card-scale': width / 260,
                border: 'max(2px, 0.2em) solid var(--brass)',
                background: 'linear-gradient(160deg, var(--verdigris), var(--stat-defense) 45%, var(--leather-hi))',
              } as React.CSSProperties}
            >
              <div className="card-status">{badges.map(badge => token(badge, `${width}-${badge.key}`))}</div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
};

// The lobby coming back from a battle, with sample reveals that play once (reload to see them again).
// The player is at level 5 with 5 XP and 120 coins after the reveals; the top bar starts from before them.
const DEV_LIVE = { level: 5, xp: 5, coins: 120 };
const devQuest = (id: number, questId: string, text: string, target: number, before: number, after: number,
  reward = { coins: 10, xp: 15 }, scope: 'daily' | 'weekly' = 'daily', totalsBefore = { coins: 110, level: 5, xp: 45 }): Reveal => ({
  id, kind: 'quest', questId, scope, text, target, before, after, done: after >= target, reward, totalsBefore,
});
const DEV_ACHIEVEMENTS: Record<AchievementStrength, Reveal> = {
  normal: { id: 11, kind: 'achievement', achievementId: 'h_swordsman', tab: 'heroes', text: 'Land critical hits', strength: 'normal',
    step: 1, stepTarget: 5, shards: 10, totalsBefore: { shards: 60 }, hero: 'Swordsman' },
  hard: { id: 12, kind: 'achievement', achievementId: 'h_monk', tab: 'heroes', text: 'Deflect 2 attacks in one battle', strength: 'hard',
    step: null, stepTarget: null, shards: 60, totalsBefore: { shards: 70 }, hero: 'Monk' },
  very_hard: { id: 13, kind: 'achievement', achievementId: 'r_three_one_action', tab: 'rare', text: 'Defeat all 3 enemies with one action',
    strength: 'very_hard', step: null, stepTarget: null, shards: 120, totalsBefore: { shards: 130 } },
};
// The quest box behind those reveals: three dailies and the weekly, as they stood before the battle. `texts=long`
// in the address swaps in the longest quest texts (a Survival player's), to check that the rows still fit.
type DevQuestSlot = { id: string; text: string; target: number; at: number };
const DEV_QUESTS: Record<'short' | 'long', DevQuestSlot[]> = {
  short: [
    { id: 'd_play3', text: 'Play 3 battles', target: 3, at: 1 },
    { id: 'd_win2', text: 'Win 2 battles', target: 2, at: 1 },
    { id: 'd_damage40', text: 'Deal 40 damage', target: 40, at: 26 },
    { id: 'w_win10', text: 'Win 10 battles', target: 10, at: 4 },
  ],
  long: [
    { id: 'd_survival2', text: 'Play 2 Survival matches', target: 2, at: 0 },
    { id: 'd_defeat4', text: 'Defeat 4 enemy heroes', target: 4, at: 3 },
    { id: 'd_crit2', text: 'Land 2 critical hits', target: 2, at: 1 },
    { id: 'w_survival5', text: 'Finish a Survival run with 5 or more wins', target: 1, at: 0 },
  ],
};
const devQuestSet = (query: string) => DEV_QUESTS[new URLSearchParams(query).get('texts') === 'long' ? 'long' : 'short'];
// The day-one plaque's lines: the first `count` steps of each carried-over achievement, in the server's order
const DEV_STEP_SHARDS = [10, 20, 40, 80, 150];
const devDayOneLines = (counts: [string, string, number[], number][]): SummaryLine[] =>
  counts.flatMap(([id, text, targets, count]) => targets.slice(0, count).map((target, i) => ({
    id: `${id}:${i + 1}`, label: `${text}: ${target.toLocaleString('en-US')}${id === 'g_best_survival' ? ' wins' : ''}`,
    shards: DEV_STEP_SHARDS[i],
  })));
// ?n=2 a little (30 shards), 12 a lot (480), 20 the most there can be (890)
const devDayOne = (n: string | null): SummaryLine[] => {
  const [wins, run, heroes, holo, level] = n === '20' ? [4, 3, 3, 5, 5] : n === '12' ? [4, 1, 1, 1, 5] : [2, 0, 0, 0, 0];
  return devDayOneLines([
    ['g_wins', 'Win battles', [10, 50, 200, 1000], wins],
    ['g_best_survival', 'Best Survival run', [3, 5, 7], run],
    ['g_heroes', 'Own heroes', [20, 30, 40], heroes],
    ['g_holo', 'Own holographics', [1, 5, 10, 20, 40], holo],
    ['g_level', 'Reach level', [5, 10, 20, 30, 50], level],
  ]);
};
// The reveal that takes the quest in a slot (0 to 2 the dailies, 3 the weekly) from `from` to `to`
const devSlotReveal = (id: number, slots: DevQuestSlot[], slot: number, from: number, to: number,
  totalsBefore?: { coins: number; level: number; xp: number }): Reveal => {
  const quest = slots[slot];
  return slot === 3
    ? devQuest(id, quest.id, quest.text, quest.target, from, to, { coins: 50, xp: 50 }, 'weekly', totalsBefore)
    : devQuest(id, quest.id, quest.text, quest.target, from, to, undefined, 'daily', totalsBefore);
};
const devQuestReveal = (kind: string | null, slots: DevQuestSlot[]): Reveal[] => {
  switch (kind) {
    case 'done': return [devSlotReveal(1, slots, 1, slots[1].at, slots[1].target)];
    case 'level': return [devSlotReveal(1, slots, 2, slots[2].at, slots[2].target, { coins: 90, level: 4, xp: 90 })];
    case 'weekly': return [devSlotReveal(1, slots, 3, slots[3].target - 1, slots[3].target, { coins: 70, level: 5, xp: 10 })];
    default: return [devSlotReveal(1, slots, 0, slots[0].at, slots[0].at + 1)];
  }
};
// The quest lists as the server has them now: each slot's progress, or where its reveal took it
const devQuestViews = (slots: DevQuestSlot[], reveals: Reveal[]): QuestView[] => slots.map((quest, slot) => {
  const reveal = reveals.find(r => r.kind === 'quest' && r.questId === quest.id);
  const progress = reveal && reveal.kind === 'quest' ? reveal.after : quest.at;
  return {
    id: quest.id, scope: slot === 3 ? 'weekly' : 'daily', text: quest.text, progress, target: quest.target,
    completed: progress >= quest.target, reward: slot === 3 ? { coins: 50, xp: 50 } : { coins: 10, xp: 15 },
  };
});
const DevRevealLobby: React.FC<{ reveals: Reveal[]; slots?: DevQuestSlot[]; live?: { level: number; xp: number; coins: number } }> = ({ reveals: initial, slots = DEV_QUESTS.short, live = DEV_LIVE }) => {
  const [reveals, setReveals] = useState(initial);
  const [quests] = useState(() => devQuestViews(slots, initial));
  // Five and a half days on, so the label reads "6 days left"
  const [weeklyResetAt] = useState(() => new Date(Date.now() + 5.5 * 24 * 60 * 60 * 1000).toISOString());
  const noop = () => undefined;
  return (
    <GameLobby
      onStartGame={noop} onStartSurvival={noop} onStartGauntlet={noop} onLogout={noop}
      victoryPoints={live.coins}
      user={{ id: 1, username: 'Dev', level: live.level, xp: live.xp, victory_points: live.coins, owned_heroes: [], favorite_heroes: [], shards: 190 } as any}
      daily={quests.slice(0, 3)} weekly={quests[3]} weeklyResetAt={weeklyResetAt}
      reveals={reveals}
      onRevealsSeen={ids => setReveals(prev => prev.filter(r => !ids.includes(r.id)))}
    />
  );
};

// The end-of-battle box in its dialog, with sample rewards
const DEV_WIN_LINES = [
  { label: 'Win, 2 heroes alive', coins: 4, bonus: false },
  { label: 'First win of the day', coins: 5, bonus: true },
  { label: '3 wins in a row', coins: 2, bonus: true },
];
// The cases the end of a battle can be in. The amounts are sample server messages (backend/economy.js: a Random win
// pays 2 and a Draft win 3, plus 1 for each hero alive; a loss or a tie 2; a win by surrender 3).
const DEV_END_CASES = ['win', 'level', 'loss', 'draft', 'tie', 'sudden', 'disconnect', 'surrender', 'friend-left', 'tutorial', 'spectator', 'spectator-tie', 'old', 'late', 'none'];
const DevBattleEnd: React.FC<{ query: string }> = ({ query }) => {
  const params = new URLSearchParams(query);
  const kind = params.get('case') ?? 'win';
  // late: the XP shows first, and the coin lines join 3.5 s in (while the first rewards are playing)
  const [late, setLate] = useState(kind === 'late');
  useEffect(() => {
    if (kind !== 'late') return;
    const timer = setTimeout(() => setLate(false), 3500);
    return () => clearTimeout(timer);
  }, [kind]);
  const noop = () => undefined;
  const names = ['Swordsman', 'Angel', 'Dragon Rider'];
  // ?alive=101: which of the three heroes still stand
  const aliveParam = params.get('alive');
  const team = (alive: string) => names.map((name, i) => ({ name, alive: (aliveParam ?? alive)[i] === '1' }));
  const living = (aliveParam ?? '101').split('').filter(c => c === '1').length;
  const xp = { oldXP: 95, newXP: 105, xpGained: 10, oldLevel: 7, newLevel: 7, leveledUp: false };
  const levelUp = { oldXP: 168, newXP: 3, xpGained: 10, oldLevel: 7, newLevel: 8, leveledUp: true };
  const pay = (base: typeof xp, lines: CoinLine[] | undefined, extra = 0) => {
    const gained = (lines ?? []).reduce((sum, line) => sum + line.coins, 0) + extra;
    return { ...base, oldVictoryPoints: 135, newVictoryPoints: 135 + gained, victoryPointsGained: gained, coinLines: lines };
  };
  const winLine = (base: number): CoinLine => ({ label: `Win, ${living} ${living === 1 ? 'hero' : 'heroes'} alive`, coins: base + living, bonus: false });
  const bonuses = DEV_WIN_LINES.slice(1);
  let end: React.ComponentProps<typeof BattleEnd>;
  switch (kind) {
    case 'loss':
      end = { tone: 'loss', title: 'Defeat', team: team('000'), rewards: pay({ ...xp, newXP: 100, xpGained: 5 }, [{ label: 'Good fight', coins: 2, bonus: false }]) };
      break;
    case 'level':
      end = { tone: 'win', title: 'Victory', team: team('101'), rewards: pay(levelUp, [winLine(2), ...bonuses], 20) };
      break;
    case 'draft':
      end = { tone: 'win', title: 'Victory', team: team('101'), mode: 'draft', rewards: pay(xp, [winLine(3), bonuses[1]]) };
      break;
    case 'tie':
      end = { tone: 'tie', title: 'Tie', message: 'Both teams fell at the same time. Nobody wins this one.', team: team('000'),
        rewards: pay(xp, [{ label: 'Tie', coins: 2, bonus: false }]) };
      break;
    case 'sudden':
      end = { tone: 'win', title: 'Victory', message: 'Both teams fell. You had more health (12 to 9) and win.', team: team('000'),
        rewards: pay(xp, [{ label: 'Win, 0 heroes alive', coins: 2, bonus: false }]) };
      break;
    case 'disconnect':
      end = { tone: 'win', title: 'Victory', message: 'Your opponent disconnected and did not come back in time.', team: team('111'),
        rewards: pay(xp, [{ label: 'Win by surrender', coins: 3, bonus: false }, bonuses[0]]) };
      break;
    case 'surrender':
      end = { tone: 'win', title: 'Victory', team: team('110'), rewards: pay(xp, [{ label: 'Win by surrender', coins: 3, bonus: false }]) };
      break;
    // A friendly room whose friend left before any hero fell: no coins, no XP
    case 'friend-left':
      end = { tone: 'win', title: 'Victory', team: team('111'), mode: 'friendly', rewards: pay({ ...xp, newXP: 95, xpGained: 0 }, []) };
      break;
    case 'tutorial':
      end = { tone: 'win', title: 'Tutorial complete', message: 'You defeated the skeleton scout and completed the tutorial!', team: team('111'),
        mode: 'tutorial', rewards: { oldXP: 0, newXP: 5, xpGained: 30, oldLevel: 1, newLevel: 2, leveledUp: true, oldVictoryPoints: 0, newVictoryPoints: 100, victoryPointsGained: 100 } };
      break;
    case 'spectator':
      end = { tone: 'plain', title: 'Ana wins', team: team('101') };
      break;
    case 'spectator-tie':
      end = { tone: 'tie', title: 'Tie', message: 'Both teams fell with the same health (3 to 3).', team: team('000') };
      break;
    // An old server's single amount, with no lines
    case 'old':
      end = { tone: 'win', title: 'Victory', team: team('101'), rewards: pay(xp, undefined, 11) };
      break;
    case 'late':
      end = { tone: 'win', title: 'Victory', team: team('101'), rewards: late ? pay(levelUp, undefined, 20) : pay(levelUp, [winLine(2), ...bonuses], 20) };
      break;
    // The rewards never arrive
    case 'none':
      end = { tone: 'win', title: 'Victory', team: team('101') };
      break;
    default:
      end = { tone: 'win', title: 'Victory', team: team('101'), rewards: pay(xp, [winLine(2), ...bonuses]) };
  }
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'var(--felt-surface)' }}>
      <BattleEnd key={kind} {...end} onReturn={noop} />
      <nav style={{ position: 'fixed', left: 0, bottom: 0, zIndex: 3000, display: 'flex', flexWrap: 'wrap', gap: 'var(--space-1)', padding: 'var(--space-1)', opacity: params.get('bare') ? 0 : 0.7 }}>
        {DEV_END_CASES.map(name => (
          <a key={name} href={`#screens/battle-end?case=${name}`} onClick={() => setTimeout(() => window.location.reload(), 0)}
            style={{ color: name === kind ? 'var(--brass-hi)' : 'var(--bone-dim)', font: '700 12px/1 var(--font-ui)' }}>{name}</a>
        ))}
      </nav>
    </div>
  );
};

// The Survival table with a canned run, so it can be looked at without a server run or a socket:
// /#screens/survival?state=pick&vp=ph
// state: start (no run yet: the prize ladder), pick (one hero picked, the default), ready (three picked), search
// (looking for a battle), won / lost / tie (a battle result playing over the table), abandon (the Abandon pop-up),
// runwin (Run complete after the 7th win), run6 (Run over at 6 wins) or runlost (Run over at 3 wins). The run is at
// 3 wins and 1 loss, as in the mockup. vp: pc (a 1280x720 frame) or ph (640x360); without it the table fills the
// window. coins: the balance (120; under 20 shows "Need 20 coins"). The heroes come from backend/heros.json (no server needed).
const DEV_SURVIVAL_TEAM = ['Barbarian', 'Ace', 'Berserker'];
const DEV_SURVIVAL_VP: Record<string, { w: number; h: number }> = { pc: { w: 1280, h: 720 }, ph: { w: 640, h: 360 } };

const DevSurvival: React.FC<{ query: string }> = ({ query }) => {
  const params = new URLSearchParams(query);
  const kind = params.get('state') ?? 'pick';
  const frame = DEV_SURVIVAL_VP[params.get('vp') ?? ''];
  const coins = Number(params.get('coins') ?? 120);
  const [list, setList] = useState<Hero[] | null>(null);
  const [runState, setRunState] = useState<SurvivalRunState | null>(null);
  const [pending, setPending] = useState<SurvivalResult | null>(null);
  const [packReveal, setPackReveal] = useState<SurvivalPackCard[]>([]);
  const [searching, setSearching] = useState(kind === 'search');

  useEffect(() => {
    const realFetch = window.fetch;
    const reply = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } }));
    // The canned list: the server's own hero file (loaded only here, so it stays out of the site's bundle)
    import('../../../../backend/heros.json').then(file => {
      const heroes = (file.default as unknown as Hero[]).filter(h => !h.disabled);
      window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes('/api/heroes')) return reply(heroes);
        return realFetch(input, init);
      };
      // Used heroes: three a win, never the sample team
      const others = heroes.map(h => h.name).filter(n => !DEV_SURVIVAL_TEAM.includes(n));
      const run = (wins: number, losses: number, used = wins * 3, paid = true): SurvivalRunState =>
        ({ wins, losses, usedHeroes: others.slice(0, used), isActive: paid, paid, run: 4 });
      const holo = (name: string): SurvivalPackCard =>
        ({ name, kind: 'holo_upgrade', holo: true, hero: heroes.find(h => h.name === name) ?? null });
      const settled = (wins: number, won: number, packs: SurvivalPackCard[], newBest: boolean): SurvivalSettlement =>
        ({ wins, coins: won, packs, shards: 0, newBalance: coins + won, bestRun: Math.max(wins, 5), newBest });
      const xp = (xpGained: number, leveledUp = false): SurvivalBattleXP =>
        leveledUp ? { xpGained, newXP: 5, newLevel: 6, leveledUp } : { xpGained, newXP: 40 + xpGained, newLevel: 5, leveledUp };
      const now = run(3, 1);
      let result: SurvivalResult | null = null;
      let packs: SurvivalPackCard[] = [];
      if (kind === 'won') {
        result = { type: 'win', before: now, after: { ...now, wins: 4, usedHeroes: [...now.usedHeroes, ...DEV_SURVIVAL_TEAM] }, xp: xp(10), runEnded: false };
      } else if (kind === 'lost') {
        result = { type: 'loss', before: now, after: { ...now, losses: 2 }, xp: xp(5), runEnded: false };
      } else if (kind === 'tie') {
        result = { type: 'tie', before: now, after: now, xp: xp(10, true), runEnded: false };
      } else if (kind === 'runwin') {
        packs = [holo('Druid'), holo('Monk')];
        const before = run(6, 1);
        const after = { ...before, wins: 7, paid: false, isActive: false, usedHeroes: [...before.usedHeroes, ...DEV_SURVIVAL_TEAM] };
        result = { type: 'win', before, after, xp: xp(10), runEnded: true, settlement: settled(7, 80, packs, true) };
      } else if (kind === 'run6') {
        packs = [holo('Druid')];
        result = { type: 'loss', before: run(6, 2), after: run(6, 3, 18, false), xp: xp(5), runEnded: true, settlement: settled(6, 60, packs, true) };
      } else if (kind === 'runlost') {
        result = { type: 'loss', before: run(3, 2), after: run(3, 3, 9, false), xp: xp(5), runEnded: true, settlement: settled(3, 20, [], false) };
      }
      setRunState(kind === 'start' ? run(0, 0, 0, false) : result ? result.after : now);
      setPending(result);
      setPackReveal(packs);
      setList(heroes);
    }).catch(() => undefined);
    return () => { window.fetch = realFetch; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // abandon: the Abandon pop-up opens as if the button had been pressed, once the table is up
  useEffect(() => {
    if (kind !== 'abandon' || !list) return;
    let frameId = 0;
    const press = () => {
      const button = document.querySelector<HTMLButtonElement>('.sv-abandon');
      if (button) button.click();
      else frameId = requestAnimationFrame(press);
    };
    frameId = requestAnimationFrame(press);
    return () => cancelAnimationFrame(frameId);
  }, [kind, list]);

  if (!list) return null;
  const run: SurvivalRun = {
    state: runState,
    pending,
    packReveal,
    startError: null,
    start: () => setRunState(s => ({ wins: 0, losses: 0, usedHeroes: [], isActive: true, paid: true, run: (s?.run ?? 0) + 1 })),
    abandon: () => setRunState(s => (s ? { ...s, paid: false, isActive: false } : s)),
    ackResult: () => {
      if (pending) setRunState(pending.after);
      setPending(null);
    },
    ackPacks: () => setPackReveal([]),
  };
  const team = kind === 'pick' || kind === 'abandon' ? DEV_SURVIVAL_TEAM.slice(0, 1) : DEV_SURVIVAL_TEAM;
  const table = (
    <SurvivalTable
      user={{ id: 1, victory_points: coins, favorite_heroes: ['Barbarian', 'Monk'], holo_heroes: ['Ace', 'Druid'] }}
      run={run}
      searching={searching}
      onFindBattle={() => setSearching(true)}
      onCancelSearch={() => setSearching(false)}
      onReturnToLobby={() => undefined}
      initialTeam={kind === 'start' ? [] : team}
    />
  );
  if (!frame) return table;
  return (
    <div style={{ width: frame.w, height: frame.h, overflow: 'hidden', position: 'relative', '--app-height': `${frame.h}px` } as React.CSSProperties}>
      {table}
    </div>
  );
};

// A window in a fixed 1280x720 (vp=pc) or 640x360 (vp=ph) box, as the Survival table's; without vp it fills the
// browser. The transform makes the box hold the window's fixed overlay, so the overlay fills the box, not the page.
const DevFrame: React.FC<{ vp: string | null; children: React.ReactNode }> = ({ vp, children }) => {
  const frame = DEV_SURVIVAL_VP[vp ?? ''];
  if (!frame) return <>{children}</>;
  return (
    <div style={{ width: frame.w, height: frame.h, overflow: 'hidden', position: 'relative', transform: 'translateZ(0)', '--app-height': `${frame.h}px` } as React.CSSProperties}>
      {children}
    </div>
  );
};

// The profile window with canned replies, so it can be looked at without signing in:
// /#screens/profile?case=full&name=long&vp=ph and /#screens/picture?owned=12&vp=pc (the picture chooser open)
// case: full (128 wins, level 14, the default), new (all zero, nothing played), one (one win, with Monk) or offline
// (the achievements book answers 404, so the Collection counts are unknown). name=long: a 20-character username.
// owned: 12, 33 (the default), 40 or all of the enabled heroes (43). The book's Own heroes count is that number, with
// 12 holographics and 3 Enchanted (fewer if fewer are owned). The picture is Sorcerer. vp: pc or ph, as above.
const DEV_PROFILE_USAGE: Record<string, Record<string, number>> = {
  full: { Monk: 86, Reaper: 71, Ranger: 64, Paladin: 48, Ninja: 37, Druid: 25, Wizard: 14, Ace: 6 },
  new: {},
  one: { Monk: 1 },
};
// Owned first: the picture and the most played heroes, then the rest in the file's order
const DEV_PROFILE_FIRST = ['Sorcerer', 'Monk', 'Reaper', 'Ranger', 'Paladin', 'Ninja', 'Druid', 'Wizard', 'Ace'];

const DevProfile: React.FC<{ query: string; chooser?: boolean }> = ({ query, chooser = false }) => {
  const params = new URLSearchParams(query);
  const kind = params.get('case') ?? 'full';
  const ownedMode = params.get('owned') ?? '33';
  const [heroes, setHeroes] = useState<Hero[] | null>(null);
  const [owned, setOwned] = useState<string[]>([]);

  useEffect(() => {
    const realFetch = window.fetch;
    const reply = (body: unknown, status = 200) =>
      Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
    const full = kind !== 'new' && kind !== 'one';
    const stats = {
      id: 1, user_id: 1,
      level: full ? 14 : 1,
      xp: full ? 340 : 0,
      total_wins: full ? 128 : kind === 'one' ? 1 : 0,
      total_losses: full ? 97 : 0,
      favorite_hero: full || kind === 'one' ? 'Monk' : null,
      hero_usage_count: DEV_PROFILE_USAGE[full ? 'full' : kind],
      highest_survival_run: full ? 5 : 0,
      profile_icon: 'Sorcerer',
    };
    import('../../../../backend/heros.json').then(file => {
      const list = (file.default as unknown as Hero[]).filter(h => !h.disabled);
      const names = list.map(h => h.name);
      const ordered = [...DEV_PROFILE_FIRST.filter(n => names.includes(n)), ...names.filter(n => !DEV_PROFILE_FIRST.includes(n))];
      const count = ownedMode === 'all' ? names.length : Number(ownedMode) || 33;
      const ownedNames = ordered.slice(0, count);
      // The book as the binder's dev screen has it, with Collection counts that agree with the owned list
      const counts: Record<string, number> = {
        g_heroes: ownedNames.length, g_holo: Math.min(12, ownedNames.length), g_enchanted: Math.min(3, ownedNames.length),
      };
      const book = devAchievementBook();
      const general = book.tabs.general.map(a => (a.id in counts && a.steps
        ? devCareer(a.id, a.text, a.steps, counts[a.id]) : a));
      if (!general.some(a => a.id === 'g_enchanted')) general.push(devCareer('g_enchanted', 'Own Enchanted cards', [1, 3, 10], counts.g_enchanted));
      window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes('/api/heroes')) return reply(list);
        if (url.includes('/api/player-stats/1')) return reply({ success: true, stats });
        if (url.includes('/api/achievements')) {
          return kind === 'offline' ? reply({ error: 'Not found' }, 404) : reply({ success: true, ...book, tabs: { ...book.tabs, general } });
        }
        if (url.includes('/api/update-profile-icon')) return reply({ success: true });
        return realFetch(input, init);
      };
      setOwned(ownedNames);
      setHeroes(list);
    }).catch(() => undefined);
    return () => { window.fetch = realFetch; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!heroes) return null;
  const user = {
    id: 1,
    username: params.get('name') === 'long' ? 'Thunderclapperoo1234' : 'Dev',
    victory_points: 120, survival_wins: 0, survival_losses: 0, survival_used_heroes: [],
    available_heroes: owned,
  };
  return (
    <DevFrame vp={params.get('vp')}>
      <ProfileModal
        user={user} allHeroes={heroes} isOpen onClose={() => undefined}
        onIconChange={() => undefined} onOpenHowToPlay={() => undefined} onOpenSettings={() => undefined}
        startWithChooser={chooser}
      />
    </DevFrame>
  );
};

// The hero news pop-up with made-up news: /#screens/hero-news?case=all&speed=normal|fast|off
// case: all (the default: five stand-in "new" heroes on two screens, then Planar made stronger and Berserker made
// weaker), new (the real release: Crusher and Planar), buff, nerf or attack (one change screen; attack shows a
// changed basic attack). The "before" cards are made up. Got it plays it again. The heroes come from
// backend/heros.json (no server needed).
const DevHeroNews: React.FC<{ query: string }> = ({ query }) => {
  const params = new URLSearchParams(query);
  const which = params.get('case') ?? 'all';
  const speed = params.get('speed') as AnimSpeed | null;
  const [list, setList] = useState<Hero[]>([]);
  const [round, setRound] = useState(0);
  useEffect(() => {
    import('../../../../backend/heros.json').then(file => setList(file.default as unknown as Hero[])).catch(() => undefined);
  }, []);
  // The setting this screen asks for, put back on leaving
  useEffect(() => {
    if (!speed || !['normal', 'fast', 'off'].includes(speed)) return undefined;
    const before = getAnimSpeed();
    setAnimSpeed(speed);
    return () => setAnimSpeed(before);
  }, [speed]);
  if (list.length === 0) return null;

  const before = (name: string, change: (card: OldCard) => OldCard): OldCard => {
    const hero = list.find(h => h.name === name)!;
    return change({ HP: hero.HP, Defense: hero.Defense, Accuracy: hero.Accuracy, BasicAttack: hero.BasicAttack, Ability: hero.Ability, Special: hero.Special });
  };
  const reword = (line: { name: string; description: string }, from: string, to: string) => ({ ...line, description: line.description.split(from).join(to) });
  const buff: NewsRelease['changes'][number] = {
    hero: 'Planar', text: 'buff',
    before: before('Planar', card => ({ ...card, HP: 14, Defense: 5, Accuracy: '+0', Ability: card.Ability.map(a => reword(a, '1D6', '1D4')) })),
  };
  const nerf: NewsRelease['changes'][number] = {
    hero: 'Berserker', text: 'nerf',
    before: before('Berserker', card => ({ ...card, HP: 21, Special: [card.Special ?? []].flat().map(s => reword(s, '10 HP', '12 HP')) })),
  };
  const attack: NewsRelease['changes'][number] = { hero: 'Ranger', text: null, before: before('Ranger', card => ({ ...card, BasicAttack: '1D6' })) };
  const releases: NewsRelease[] = which === 'new' ? [{ id: 'dev', newHeroes: ['Crusher', 'Planar'], changes: [] }]
    : which === 'buff' ? [{ id: 'dev', newHeroes: [], changes: [buff] }]
      : which === 'nerf' ? [{ id: 'dev', newHeroes: [], changes: [nerf] }]
        : which === 'attack' ? [{ id: 'dev', newHeroes: [], changes: [attack] }]
          : [{ id: 'dev', newHeroes: ['Ranger', 'Pyromancer', 'Hoarder', 'Angel', 'Paladin'], changes: [buff, nerf] }];
  return <HeroNewsPopup key={round} pages={newsPages(releases, list)} onClose={() => setRound(r => r + 1)} />;
};

// The Friends drawer with made-up friends (no server): /#screens/friends?case=list (default), open (Thorn's row
// opened), chat (the conversation with Mira), empty (no friends yet), error (a failed action's line) or closed
// (the round Friends button and a message toast; a tap on either opens the drawer). The buttons work on the sample.
const DEV_ME = 1;
const DEV_ICONS = ['Druid', 'Wizard', 'Beast Tamer', 'Sorcerer'];
const devFriend = (id: number, username: string, online: boolean, inBattle = false, unread = 0): FriendRow => ({ id, username, icon: DEV_ICONS[id % DEV_ICONS.length], online, inBattle, unread });
const devMessage = (id: number, mine: boolean, message: string, daysAgo: number, hour: number, minute: number): Message => {
  const at = new Date();
  at.setDate(at.getDate() - daysAgo);
  at.setHours(hour, minute, 0, 0);
  return { id, sender_id: mine ? DEV_ME : 2, receiver_id: mine ? 2 : DEV_ME, sender_username: mine ? 'Wren' : 'Mira', receiver_username: mine ? 'Mira' : 'Wren', message, created_at: at.toISOString() };
};
const DevFriends: React.FC<{ query: string }> = ({ query }) => {
  const which = new URLSearchParams(query).get('case') ?? 'list';
  const empty = which === 'empty';
  const [open, setOpen] = useState(which !== 'closed');
  const [chatting, setChatting] = useState<FriendRow | null>(which === 'chat' ? devFriend(2, 'Mira', true) : null);
  const [requests, setRequests] = useState(empty ? [] : [{ id: 9, username: 'Juno', created_at: '' }]);
  const [online, setOnline] = useState<FriendRow[]>(empty ? [] : [devFriend(2, 'Mira', true, false, 2), devFriend(3, 'Thorn', true, true), devFriend(4, 'Kael', true)]);
  const [offline, setOffline] = useState<FriendRow[]>(empty ? [] : [devFriend(5, 'Bex', false), devFriend(6, 'Rook', false), devFriend(7, 'Pip', false)]);
  const [messages, setMessages] = useState<Message[]>([
    devMessage(1, false, 'That last roll was wild', 1, 19, 42),
    devMessage(2, true, "Double sixes. I'll take it", 1, 19, 42),
    devMessage(3, false, 'Rematch tomorrow?', 1, 19, 43),
    devMessage(4, true, 'Ready when you are', 0, 0, 10),
    devMessage(5, false, 'Just finished a Gauntlet run', 0, 0, 15),
    devMessage(6, false, 'One more?', 0, 0, 15),
  ]);
  const [addSent, setAddSent] = useState(false);
  const drop = (friend: FriendRow) => {
    setOnline(list => list.filter(f => f.id !== friend.id));
    setOffline(list => list.filter(f => f.id !== friend.id));
  };
  const openChat = (friend: FriendRow) => {
    setOnline(list => list.map(f => (f.id === friend.id ? { ...f, unread: 0 } : f)));
    setChatting(friend);
    setOpen(true);
  };
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'var(--felt-surface)' }}>
      <FriendsButton onClick={() => setOpen(o => !o)} isOpen={open} count={which === 'closed' ? 1 : 0} />
      {which === 'closed' && !open && <MessageToast username="Mira" icon="Wizard" text="gg!" onOpen={() => openChat(devFriend(2, 'Mira', true))} />}
      {open && (
        <FriendsDrawerView
          currentUserId={DEV_ME}
          requests={requests}
          online={online}
          offline={offline}
          error={which === 'error' ? 'User not found' : null}
          addSent={addSent}
          initialOpenRow={which === 'open' ? 3 : null}
          chat={chatting && { friend: chatting, status: !chatting.online ? 'offline' : chatting.inBattle ? 'battle' : 'lobby', messages: chatting.id === 2 ? messages : [] }}
          onClose={() => { setOpen(false); setChatting(null); }}
          onRespond={id => setRequests(list => list.filter(r => r.id !== id))}
          onAddFriend={() => { setAddSent(true); window.setTimeout(() => setAddSent(false), 3000); }}
          onChallenge={() => setOpen(false)}
          onMessage={openChat}
          onWatch={() => setOpen(false)}
          onRemove={drop}
          onBack={() => setChatting(null)}
          onSend={text => setMessages(list => [...list, devMessage(list.length + 1, true, text, 0, new Date().getHours(), new Date().getMinutes())])}
        />
      )}
    </div>
  );
};

// Dev only: shows one rarely reached screen with sample data, e.g. /#screens/requirement
const DevScreens: React.FC = () => {
  const [name, query = ''] = window.location.hash.replace('#screens/', '').split('?');
  const [heroes, setHeroes] = useState<any[]>([]);
  useEffect(() => {
    fetch(`${config.API_BASE_URL}/api/heroes`)
      .then(r => r.json())
      .then(list => setHeroes(list.slice(0, 4)))
      .catch(() => undefined);
  }, []);
  const noop = () => undefined;
  // Sample packs: /#screens/pack-opening (3 cards) and /#screens/pack-opening-holo (a bonus holographic fourth)
  const samplePack = (kinds: PackCardKind[]): PackResult => ({
    cards: kinds.map((kind, i) => ({ name: heroes[i].name, kind, hero: heroes[i] })),
    coinsBack: kinds.filter(k => k === 'repeat').length * 2,
    newVP: 30,
    shardsGained: 0,
  });
  // Today's one-card pack, forced to an outcome: /#screens/pack-one?outcome=repeat
  // outcome: new (default), repeat, holo, upgrade or holo-repeat (the mockup's five). hero: which sample hero (0 to 3).
  const onePack = (): PackResult | null => {
    const params = new URLSearchParams(query);
    const sample = heroes[Number(params.get('hero') ?? 0)];
    if (!sample) return null;
    const outcome = params.get('outcome') ?? 'new';
    const kind: PackCardKind = outcome === 'holo' ? 'holo' : outcome === 'upgrade' ? 'holo_upgrade' : outcome === 'new' ? 'new' : 'repeat';
    const paid = kind === 'repeat';
    return {
      cards: [{ name: sample.name, kind, hero: sample, holo: kind !== 'new' && outcome !== 'repeat' }],
      coinsBack: 0,
      newVP: 30,
      shardsGained: paid ? 10 : 0,
      shards: paid ? 70 : 60,
    };
  };
  const packScreen = (kinds: PackCardKind[]) =>
    heroes.length >= kinds.length
      ? <PackOpening result={samplePack(kinds)} price={12} canBuyAnother buying={false} onBuyAnother={noop} onDone={noop} />
      : null;

  switch (name) {
    // One quest reveal in the lobby: /#screens/quest-reveal?kind=progress (default), done, level or weekly;
    // add &texts=long for the longest quest texts
    case 'quest-reveal': {
      const kind = new URLSearchParams(query).get('kind');
      const slots = devQuestSet(query);
      // A level up: the quest's 15 XP took the player from level 4 (90 of 100 XP) to level 5 with 5 XP
      return <DevRevealLobby reveals={devQuestReveal(kind, slots)} slots={slots} live={kind === 'level' ? DEV_LIVE : { ...DEV_LIVE, xp: 60 }} />;
    }
    // One achievement plaque: /#screens/achievement-reveal?strength=normal (default), hard or very_hard;
    // strength=queue plays the three in a row (the mockup's a-queue)
    case 'achievement-reveal': {
      const strength = new URLSearchParams(query).get('strength') as AchievementStrength | 'queue' | null;
      if (strength === 'queue') return <DevRevealLobby reveals={Object.values(DEV_ACHIEVEMENTS)} live={{ ...DEV_LIVE, xp: 60 }} />;
      return <DevRevealLobby reveals={[DEV_ACHIEVEMENTS[strength && strength in DEV_ACHIEVEMENTS ? strength : 'normal']]} live={{ ...DEV_LIVE, xp: 60 }} />;
    }
    // A whole return to the lobby (the mockup's "all"): three quests move, one is finished, then a normal step and
    // a hard feat (?texts=long: the longest quest texts, and the weekly, a single run, stays where it is)
    case 'reveals': {
      const slots = devQuestSet(query);
      return (
        <DevRevealLobby
          live={{ ...DEV_LIVE, xp: 60 }}
          slots={slots}
          reveals={[
            DEV_ACHIEVEMENTS.hard,
            devSlotReveal(1, slots, 0, slots[0].at, slots[0].at + 1),
            devSlotReveal(2, slots, 1, slots[1].at, slots[1].target),
            ...(slots[3].target > 1 ? [devSlotReveal(3, slots, 3, slots[3].at, slots[3].at + 1)] : []),
            DEV_ACHIEVEMENTS.normal,
          ]}
        />
      );
    }
    // The day-one summary plaque: what past play had already earned (?n=2|12|20 lines; ?n=none an older reveal with no lines)
    case 'day-one': {
      const n = new URLSearchParams(query).get('n');
      const lines = devDayOne(n);
      const shards = lines.reduce((sum, line) => sum + line.shards, 0);
      const reveal: Reveal = n === 'none'
        ? { id: 21, kind: 'summary', steps: 6, shards: 150, totalsBefore: { shards: 40 } }
        : { id: 21, kind: 'summary', steps: lines.length, shards, lines, totalsBefore: { shards: 40 } };
      return <DevRevealLobby reveals={[reveal]} live={{ ...DEV_LIVE, xp: 60 }} />;
    }
    // The end of a battle: /#screens/battle-end?case=win|level|loss|draft|tie|sudden|disconnect|surrender|
    // friend-left|tutorial|spectator|spectator-tie|old|late|none (the links along the bottom switch; &bare=1 hides
    // them), &alive=101 for which heroes stand. "Battle animations: off" or reduced motion shows the still version.
    case 'battle-end':
      return <DevBattleEnd query={query} />;
    case 'requirement':
      return <RequirementModal isOpen onClose={noop} message="You need at least 21 heroes to play Survival Mode." currentCount={12} requiredCount={21} type="heroes" />;
    // The profile window and its picture chooser: /#screens/profile?case=full|new|one|offline&name=long&vp=pc|ph
    // and /#screens/picture?owned=12|33|40|all&vp=pc|ph (see DevProfile)
    case 'profile':
      return <DevProfile query={query} />;
    case 'picture':
      return <DevProfile query={query} chooser />;
    // /#screens/settings?vp=pc|ph
    case 'settings':
      return <DevFrame vp={new URLSearchParams(query).get('vp')}><SettingsModal onClose={noop} /></DevFrame>;
    // /#screens/how-to-play?vp=pc|ph&page=1|2 (page: the phone page to open on)
    case 'how-to-play': {
      const params = new URLSearchParams(query);
      return (
        <DevFrame vp={params.get('vp')}>
          <HowToPlayModal onClose={noop} initialPage={Number(params.get('page') ?? 1)} />
        </DevFrame>
      );
    }
    case 'pack-opening':
      return packScreen(['new', 'repeat', 'new']);
    case 'pack-opening-holo':
      return packScreen(['new', 'repeat', 'new', 'holo']);
    case 'pack-one': {
      const pack = onePack();
      return pack && <PackOpening result={pack} price={20} canBuyAnother buying={false} onBuyAnother={noop} onDone={noop} />;
    }
    // The lobby with a sample player: /#screens/lobby or /#screens/lobby?searching=draft
    case 'lobby': {
      const searching = new URLSearchParams(query).get('searching') as 'draft' | 'random' | null;
      return (
        <GameLobby
          onStartGame={noop} onStartSurvival={noop} onStartGauntlet={noop} onLogout={noop}
          victoryPoints={120}
          user={{ id: 1, username: 'Dev', level: 4, xp: 30, victory_points: 120, owned_heroes: [], favorite_heroes: [] } as any}
          isSearching={!!searching} searchMode={searching}
        />
      );
    }
    case 'shop':
      return <DevShop query={query} />;
    case 'binder':
      return <DevBinder query={query} />;
    case 'achievements':
      return <DevBinder query={query} side="achievements" />;
    case 'badges':
      return <DevBadges query={query} />;
    // The Survival table: /#screens/survival?state=start|pick|ready|search|won|lost|tie|abandon|runwin|run6|runlost&vp=pc|ph
    case 'survival':
      return <DevSurvival query={query} />;
    // Hacker's animations on a battle board with made-up events: /#screens/hack (see DevHack.tsx for the options)
    case 'hack':
      return <React.Suspense fallback={null}><DevHack query={query} /></React.Suspense>;
    // Aura of Death, Endless Burn and Fireball on a battle board with made-up events: /#screens/area (see DevArea.tsx)
    case 'area':
      return <React.Suspense fallback={null}><DevArea query={query} /></React.Suspense>;
    // Taunt landing, the taunted turn's line and lock (one taunter or two): /#screens/taunt (see DevTaunt.tsx)
    case 'taunt':
      return <React.Suspense fallback={null}><DevTaunt query={query} /></React.Suspense>;
    // Poison landing, an immune hero, and its damage at the turn's end: /#screens/poison (see DevPoison.tsx)
    case 'poison':
      return <React.Suspense fallback={null}><DevPoison /></React.Suspense>;
    // Turrets, Totems, the Beast and the start-of-battle specials: /#screens/summons (see DevSummons.tsx)
    case 'summons':
      return <React.Suspense fallback={null}><DevSummons /></React.Suspense>;
    // Declare War, Peace Treaty and Self Destruct: /#screens/decree (see DevDecree.tsx)
    case 'decree':
      return <React.Suspense fallback={null}><DevDecree /></React.Suspense>;
    // Timekeeper's Chrono Shift: /#screens/chrono (see DevChrono.tsx)
    case 'chrono':
      return <React.Suspense fallback={null}><DevChrono /></React.Suspense>;
    // Swordsman's Colossal Strike, a hit, a critical and a miss: /#screens/slash (see DevSlash.tsx)
    case 'slash':
      return <React.Suspense fallback={null}><DevSlash query={query} /></React.Suspense>;
    // A heal and a critical heal, on one card and on several: /#screens/heal (see DevHeal.tsx)
    case 'heal':
      return <React.Suspense fallback={null}><DevHeal /></React.Suspense>;
    // The battle numbers with made-up replies through the real dice gate:
    // /#screens/numbers?case=hit|crit|miss|heal|poison|two|final|revive|rush&speed=normal|fast|off&vp=pc|ph&t=<ms>
    // (see DevNumbers.tsx for the options)
    case 'numbers':
      return (
        <DevFrame vp={new URLSearchParams(query).get('vp')}>
          <React.Suspense fallback={null}><DevNumbers query={query} /></React.Suspense>
        </DevFrame>
      );
    case 'hero-news':
      return <DevHeroNews query={query} />;
    case 'friends':
      return <DevFriends query={query} />;
    case 'tutorial':
      return <TutorialOverlay step={{ key: 'dev', text: 'This is your Binder. Every hero you own lives here.', showNext: true, nextLabel: 'Got it', anchor: 'center' }} onNext={noop} />;
    default:
      return <div style={{ padding: 'var(--space-7)', color: 'var(--bone)' }}>Screens: quest-reveal, achievement-reveal, reveals, day-one, battle-end, requirement, profile, picture, settings, how-to-play, pack-opening, pack-opening-holo, pack-one, shop, binder, achievements, badges, survival, hack, area, slash, heal, numbers, hero-news, friends, tutorial</div>;
  }
};

export default DevScreens;
