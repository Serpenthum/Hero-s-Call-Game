// The pack rule: one fully random hero, a 1 in 10 roll makes it holographic, a 1 in 15 roll Enchanted, repeats
// give 10 shards.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const packs = require('../packs');
const { rollPack, rollSpecialPack, PACK_PRICE, REPEAT_SHARDS, HOLO_CHANCE, ENCHANTED_CHANCE, CRAFT_PRICE } = packs;

// 40 enabled heroes H0..H39, plus one disabled hero
const enabled = Array.from({ length: 40 }, (_, i) => `H${i}`);
const heroes = [...enabled.map(name => ({ name })), { name: 'X', disabled: true }];

// Returns the given values in turn, then keeps repeating the last one.
function seq(...values) {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)];
}

// Both pick hero H20 (index 20 of 40); the second value decides the holographic roll, the third the Enchanted
// roll (missed here).
const normal = () => seq(0.5, 0.5, 0.9);
const holo = () => seq(0.5, 0.05, 0.9);

describe('rollPack', () => {
  test('exports the pack constants', () => {
    assert.equal(PACK_PRICE, 20);
    assert.equal(REPEAT_SHARDS, 10);
    assert.equal(HOLO_CHANCE, 0.1);
    assert.equal(CRAFT_PRICE, 100);
    assert.equal(packs.PACK_SIZE, undefined);
    assert.equal(packs.REPEAT_REFUND, undefined);
  });

  test('normal, not owned → new, 0 shards', () => {
    const result = rollPack({ heroes, owned: [], holo: [], random: normal() });
    assert.deepEqual(result, { card: { name: 'H20', kind: 'new', holo: false, enchanted: false }, shards: 0 });
  });

  test('normal, owned → repeat, 10 shards, holo false', () => {
    const result = rollPack({ heroes, owned: ['H20'], holo: [], random: normal() });
    assert.deepEqual(result, { card: { name: 'H20', kind: 'repeat', holo: false, enchanted: false }, shards: 10 });
  });

  test('holo, not owned → holo, 0 shards', () => {
    const result = rollPack({ heroes, owned: [], holo: [], random: holo() });
    assert.deepEqual(result, { card: { name: 'H20', kind: 'holo', holo: true, enchanted: false }, shards: 0 });
  });

  test('holo, owned plain → holo_upgrade, 0 shards', () => {
    const result = rollPack({ heroes, owned: ['H20'], holo: [], random: holo() });
    assert.deepEqual(result, { card: { name: 'H20', kind: 'holo_upgrade', holo: true, enchanted: false }, shards: 0 });
  });

  test('holo, already holo → repeat, 10 shards, holo true', () => {
    const result = rollPack({ heroes, owned: ['H20'], holo: ['H20'], random: holo() });
    assert.deepEqual(result, { card: { name: 'H20', kind: 'repeat', holo: true, enchanted: false }, shards: 10 });
  });

  test('a roll of exactly 0.1 is not holographic', () => {
    const { card } = rollPack({ heroes, owned: [], holo: [], random: seq(0.5, 0.1) });
    assert.equal(card.holo, false);
    assert.equal(card.kind, 'new');
  });

  test('random is called exactly three times: hero, holographic, Enchanted', () => {
    const values = [0.5, 0.05, 0.9];
    let calls = 0;
    const random = () => values[calls++];
    const { card } = rollPack({ heroes, owned: [], holo: [], random });
    assert.equal(calls, 3);
    assert.equal(card.name, 'H20');
    assert.equal(card.holo, true);
  });

  test('Enchanted is its own 1 in 15 roll', () => {
    assert.equal(ENCHANTED_CHANCE, 1 / 15);
    const below = rollPack({ heroes, owned: [], holo: [], random: seq(0.5, 0.5, 0.06) });
    assert.deepEqual(below, { card: { name: 'H20', kind: 'enchanted', holo: false, enchanted: true }, shards: 0 });
    const edge = rollPack({ heroes, owned: [], holo: [], random: seq(0.5, 0.5, 1 / 15) });
    assert.equal(edge.card.enchanted, false);
  });

  test('Enchanted on an owned hero is an upgrade; on an Enchanted hero it is a repeat', () => {
    const up = rollPack({ heroes, owned: ['H20'], holo: [], enchanted: [], random: seq(0.5, 0.5, 0.01) });
    assert.deepEqual(up, { card: { name: 'H20', kind: 'enchanted_upgrade', holo: false, enchanted: true }, shards: 0 });
    const again = rollPack({ heroes, owned: ['H20'], holo: [], enchanted: ['H20'], random: seq(0.5, 0.5, 0.01) });
    assert.equal(again.card.kind, 'repeat');
    assert.equal(again.shards, 10);
  });

  test('both rolls can hit: the kind is Enchanted and the card is holographic too', () => {
    const both = rollPack({ heroes, owned: [], holo: [], enchanted: [], random: seq(0.5, 0.01, 0.01) });
    assert.deepEqual(both, { card: { name: 'H20', kind: 'enchanted', holo: true, enchanted: true }, shards: 0 });
    // Already Enchanted: the new holographic still counts
    const holoOnly = rollPack({ heroes, owned: ['H20'], holo: [], enchanted: ['H20'], random: seq(0.5, 0.01, 0.01) });
    assert.equal(holoOnly.card.kind, 'holo_upgrade');
  });

  test('owned heroes can be drawn', () => {
    for (let i = 0; i < 40; i++) {
      const { card, shards } = rollPack({ heroes, owned: enabled, holo: [], random: seq(i / 40, 0.5, 0.5) });
      assert.equal(card.name, `H${i}`);
      assert.equal(card.kind, 'repeat');
      assert.equal(shards, 10);
    }
  });

  test('disabled heroes never appear', () => {
    for (let i = 0; i < 1000; i++) {
      const { card } = rollPack({ heroes, owned: [], holo: [], random: Math.random });
      assert.ok(enabled.includes(card.name));
    }
  });
});

describe('rollSpecialPack (Survival special pack)', () => {
  test('special pack gives a holographic the player lacks', () => {
    const heroes = [{ name: 'A' }, { name: 'B' }, { name: 'C', disabled: true }];
    const r = rollSpecialPack({ heroes, owned: ['A'], holo: ['A'], random: () => 0 });
    assert.deepEqual(r, { card: { name: 'B', kind: 'holo', holo: true }, shards: 0 });
  });
  test('special pack upgrades an owned hero', () => {
    const r = rollSpecialPack({ heroes: [{ name: 'A' }], owned: ['A'], holo: [], random: () => 0 });
    assert.equal(r.card.kind, 'holo_upgrade');
  });
  test('second pack skips the first pick; none left pays 200 shards', () => {
    const heroes = [{ name: 'A' }, { name: 'B' }];
    assert.equal(rollSpecialPack({ heroes, owned: [], holo: ['A'], exclude: ['B'], random: () => 0 }).card, null);
    assert.equal(rollSpecialPack({ heroes, owned: [], holo: ['A'], exclude: ['B'], random: () => 0 }).shards, 200);
  });
});
