// Seeded random numbers for the bot (brain module: no Node-only features).
// sfc32, its four words seeded through splitmix32. Output in [0, 1).

function splitmix32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
    return (z ^ (z >>> 16)) >>> 0;
  };
}

// createRng(seed: uint32) -> () => number in [0, 1)
function createRng(seed) {
  const mix = splitmix32(seed);
  let a = mix();
  let b = mix();
  let c = mix();
  let d = mix();
  return () => {
    const t = (((a + b) >>> 0) + d) >>> 0;
    d = (d + 1) >>> 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) >>> 0;
    c = ((c << 21) | (c >>> 11)) >>> 0;
    c = (c + t) >>> 0;
    return t / 4294967296;
  };
}

// mix32(x: uint32) -> uint32: a splitmix32-style integer hash (a bijection on uint32), for deriving one seed from
// another so the two never share or shadow a stream (the arena's deal seeds)
function mix32(x) {
  let z = (x + 0x9e3779b9) >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  return (z ^ (z >>> 16)) >>> 0;
}

// nextSeed(rng) -> uint32: a fresh seed drawn from a stream.
function nextSeed(rng) {
  return Math.floor(rng() * 2 ** 32) >>> 0;
}

module.exports = { createRng, nextSeed, mix32 };
