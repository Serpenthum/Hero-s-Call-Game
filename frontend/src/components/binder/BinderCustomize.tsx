// An owned hero opened from the binder: the card as equipped, and its three slots (Border, Rarity, Legacy), each
// listing only what the player has for this hero. Tapping a tile equips it at once.
// Spec: docs/superpowers/specs/2026-11-29-hero-looks-design.md; mockup 2026-11-29-hero-looks-mockup.html.
//
// Two crafts open a pop-up over the window: "Craft Gilded · 300" next to Border (then the Gilded animation plays
// here: shards fly in, gold traces the frame, a flash) and "Craft Holographic · 200" next to Rarity (the existing
// holographic craft and its forge, which craftForge.ts plays on the same .binder-large / .binder-forge-card pieces).
import React, { useEffect, useRef, useState } from 'react';
import HeroCard, { type HeroCardData } from '../HeroCard';
import CloseButton from '../CloseButton';
import Shard from '../ui/Shard';
import { getHoloEffects } from '../../holoSetting';
import { cardMotionOff } from '../../cards/cardMotion';
import { READ_TEXT_MIN_PX } from '../../draft/draftRules';
import {
  GILDED_CRAFT_PRICE, availableLooks, legacyInfo, lookProps, resolveLook,
  type Border, type LegacyChoice, type Look, type Rarity,
} from '../../cards/looks';
import { collectionAccount, type BinderHero, type Collection } from './binderRules';
import { HOLO_CRAFT_PRICE, holoCraftState } from './craftRules';
import { SHELL_H, SHELL_W, forgeShell, type ForgePhase } from './craftForge';
import { CRAFT_UNAVAILABLE, type CraftResult } from './useBinderData';
import { StarIcon } from './BinderIcons';
import '../../styles/BinderCustomize.css';

export interface BinderCustomizeProps {
  hero: BinderHero;
  collection: Collection;
  shards: number;
  onToggleFavourite: (name: string) => void;
  onClose: () => void;
  onCraftHolo: (name: string) => Promise<CraftResult>;
  onCraftGilded: (name: string) => Promise<CraftResult>;
  onSaveLook: (name: string, look: Look) => Promise<CraftResult>;
  crafting: boolean; // a holographic craft request is on its way
  forge?: Exclude<ForgePhase, 'landed'>; // the holographic forge is playing on this card
}

const NOT_ENOUGH = 'Not enough shards.';
const BORDER_NAMES: Record<Border, string> = { none: 'Standard', gilded: 'Gilded' };
const RARITY_NAMES: Record<Rarity, string> = { plain: 'Plain', holo: 'Holographic', enchanted: 'Enchanted' };

// The holographic forge's layers, as the binder's large view draws them (craftForge.ts animates them)
const ForgeLayers: React.FC<{ loose: boolean; foil?: boolean }> = ({ loose, foil }) => (
  <div className="binder-forge" aria-hidden="true">
    <svg className={`binder-forge-shell${loose ? ' is-loose' : ''}`} viewBox={`0 0 ${SHELL_W} ${SHELL_H}`} preserveAspectRatio="none">
      {forgeShell().map((facet, i) => <polygon key={i} className={`f${facet.tone}`} points={facet.points} />)}
    </svg>
    <div className="binder-forge-gloss" />
    <div className="binder-forge-heat" />
    <div className="binder-forge-white" />
    <div className="binder-forge-glint" />
    {foil && <div className="binder-forge-foil"><i /></div>}
  </div>
);

const Check = () => (
  <svg className="custom-ok" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M5 12.5l4.5 4.5L19 7" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

type Popup = null | 'gilded' | 'holo';
// The Gilded animation: shards fly in, then the gold traces the frame, then the flash; null when not playing
type Gilding = null | 'shards' | 'trace' | 'flash';
const GILD_MS = { shards: 650, trace: 1250, flash: 1300 };

export const BinderCustomize: React.FC<BinderCustomizeProps> = ({
  hero, collection, shards, onToggleFavourite, onClose, onCraftHolo, onCraftGilded, onSaveLook, crafting, forge,
}) => {
  const account = collectionAccount(collection);
  const has = availableLooks(account, hero.name);
  const look = resolveLook(account, hero.name);
  const favourite = collection.favourites.includes(hero.name);
  const hasGilded = has.borders.includes('gilded');
  const holoCraft = holoCraftState(shards, !hero.disabled, has.rarities.includes('holo'));
  const [popup, setPopup] = useState<Popup>(null);
  const [asking, setAsking] = useState(false); // the holographic pop-up has asked "Craft ... ?"
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false); // a Gilded craft request is on its way
  const [gilding, setGilding] = useState<Gilding>(null);
  const sent = useRef(false);
  const rootEl = useRef<HTMLDivElement>(null);
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach(t => window.clearTimeout(t)), []);

  // The holographic forge darkens the table and plays on the card: the pop-up steps aside for it
  useEffect(() => {
    if (forge) setPopup(null);
  }, [forge]);

  const playing = !!forge || !!gilding;
  // Gilded shows on the card while its pop-up asks (a preview), and again once the traced frame closes in the flash
  const shownBorder: Border = popup === 'gilded' ? 'gilded' : gilding === 'shards' || gilding === 'trace' ? 'none' : look.border;
  // The holographic forge ends on the finish: the foil from the strike, before the account lists it
  const struck = forge === 'struck' || forge === 'done';
  const shownLook: Look = { ...look, border: shownBorder, rarity: popup === 'holo' || struck ? 'holo' : look.rarity };
  const card = lookProps(account, hero.name, shownLook);

  const equip = async (change: Partial<Look>) => {
    if (playing) return;
    setMessage(null);
    const result = await onSaveLook(hero.name, { ...look, ...change });
    if (!result.ok) setMessage(result.message);
  };

  const openPopup = (which: Popup) => {
    setMessage(null);
    setAsking(false);
    setPopup(which);
  };
  const closePopup = () => {
    if (busy || crafting) return;
    setPopup(null);
    setAsking(false);
    setMessage(null);
  };

  const flyShards = () => {
    const root = rootEl.current;
    const from = root?.querySelector('.custom-wallet')?.getBoundingClientRect();
    const to = root?.querySelector('.binder-large-card')?.getBoundingClientRect();
    if (!root || !from || !to || typeof document.body.animate !== 'function') return;
    const sx = from.left + 14, sy = from.top + from.height / 2;
    const tx = to.left + to.width / 2, ty = to.top + to.height / 2;
    for (let i = 0; i < 9; i++) {
      const el = document.createElement('div');
      el.className = 'custom-fly-shard';
      el.style.left = `${sx}px`;
      el.style.top = `${sy}px`;
      root.appendChild(el);
      const mx = (sx + tx) / 2 + (Math.random() - 0.5) * 160;
      const my = Math.min(sy, ty) - 40 - Math.random() * 80;
      const flight = el.animate([
        { transform: 'translate(0,0) scale(.6) rotate(0deg)', opacity: 0 },
        { transform: `translate(${mx - sx}px, ${my - sy}px) scale(1.15) rotate(180deg)`, opacity: 1, offset: 0.45 },
        { transform: `translate(${tx - sx}px, ${ty - sy}px) scale(.3) rotate(360deg)`, opacity: 0.2 },
      ], { duration: 620, delay: i * 45, easing: 'cubic-bezier(.4,0,.6,1)', fill: 'backwards' });
      flight.onfinish = () => el.remove();
    }
  };

  const craftGilded = async () => {
    if (sent.current || busy) return;
    if (shards < GILDED_CRAFT_PRICE) { setMessage(NOT_ENOUGH); return; }
    sent.current = true;
    setBusy(true);
    let result: CraftResult;
    try {
      result = await onCraftGilded(hero.name);
    } catch (err) {
      console.error('Error crafting border:', err);
      result = { ok: false, message: CRAFT_UNAVAILABLE };
    } finally {
      sent.current = false;
      setBusy(false);
    }
    if (!result.ok) { setMessage(result.message); return; }
    setPopup(null);
    if (cardMotionOff()) return;
    setGilding('shards');
    flyShards();
    const at = (ms: number, step: () => void) => timers.current.push(window.setTimeout(step, ms));
    at(GILD_MS.shards, () => setGilding('trace'));
    at(GILD_MS.shards + GILD_MS.trace, () => setGilding('flash'));
    at(GILD_MS.shards + GILD_MS.trace + GILD_MS.flash, () => setGilding(null));
  };

  const confirmHolo = async () => {
    if (sent.current || crafting) return;
    if (!holoCraft.canCraft) { setMessage(NOT_ENOUGH); return; }
    sent.current = true;
    let result: CraftResult;
    try {
      result = await onCraftHolo(hero.name);
    } catch (err) {
      console.error('Error crafting hero:', err);
      result = { ok: false, message: CRAFT_UNAVAILABLE };
    } finally {
      sent.current = false;
    }
    if (result.ok) return; // the forge takes it from here (or, with animations off, the finish is simply there)
    setAsking(false);
    setMessage(result.message);
  };

  const tile = (slot: keyof Look, id: string, name: string, swatch: React.ReactNode, sub?: string) => {
    const on = look[slot] === id;
    return (
      <button key={id} type="button" role="radio" aria-checked={on} className="custom-opt" disabled={playing}
        onClick={() => { void equip({ [slot]: id } as Partial<Look>); }}>
        {swatch}
        {on && <Check />}
        <b>{name}</b>
        {sub && <small>{sub}</small>}
      </button>
    );
  };

  const legacySub = (key: LegacyChoice) => {
    if (key === 'none') return undefined;
    const info = legacyInfo(key);
    return info.unit(account.hero_legacy?.[hero.name]?.[info.stat] ?? 0);
  };

  const pop = popup && (
    <div className="custom-scrim" onClick={e => { if (e.target === e.currentTarget) closePopup(); }}>
      {popup === 'gilded' ? (
        <div className="custom-pop" role="alertdialog" aria-modal="true" aria-labelledby="custom-pop-title">
          <h4 id="custom-pop-title">Craft Gilded</h4>
          <p>
            Give {hero.name} the gold-leaf <b>Gilded</b> border for <span className="custom-nw"><Shard /><b>{GILDED_CRAFT_PRICE}</b> shards</span>?
            {' '}{shards >= GILDED_CRAFT_PRICE
              ? <>You will have <b>{shards - GILDED_CRAFT_PRICE}</b> left.</>
              : <>You have <b>{shards}</b>: <b>{GILDED_CRAFT_PRICE - shards}</b> more needed.</>}
          </p>
          {busy && <p className="custom-wait" role="status">Crafting…</p>}
          {message && <p className="custom-message" role="alert">{message}</p>}
          <div className="custom-row">
            <button type="button" className="ui-btn" onClick={closePopup} disabled={busy}>Cancel</button>
            <button type="button" className="binder-craft-btn" onClick={() => { void craftGilded(); }}
              disabled={busy || shards < GILDED_CRAFT_PRICE} aria-busy={busy || undefined}>Yes, craft</button>
          </div>
        </div>
      ) : (
        <div className={`custom-pop binder-craft binder-craft--owned${asking ? ' is-asking' : ''}`} role="alertdialog" aria-modal="true" aria-labelledby="custom-pop-title">
          <h4 id="custom-pop-title">Craft Holographic</h4>
          <p>
            Add the holographic finish to {hero.name} for <span className="custom-nw"><Shard /><b>{HOLO_CRAFT_PRICE}</b> shards</span>?
            {' '}{holoCraft.canCraft
              ? <>You will have <b>{shards - HOLO_CRAFT_PRICE}</b> left.</>
              : <>You have <b>{shards}</b>: <b>{holoCraft.shortfall}</b> more needed.</>}
          </p>
          {crafting && <p className="custom-wait binder-craft-wait" role="status">Crafting…</p>}
          {message && <p className="custom-message binder-craft-message" role="alert">{message}</p>}
          {!holoCraft.canCraft && <p className="custom-fine">A hero you already own, pulled from a pack, gives 10 shards.</p>}
          <div className="custom-row">
            <button type="button" className="ui-btn" onClick={closePopup} disabled={crafting}>Cancel</button>
            <button type="button" className="binder-craft-btn" onClick={() => { void confirmHolo(); }}
              disabled={crafting || !holoCraft.canCraft} aria-busy={crafting || undefined}>Yes, craft</button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div
      ref={rootEl}
      className={`binder-large binder-custom${gilding ? ` is-gilding gild-${gilding}` : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={hero.name}
      data-forge={forge}
      onClick={e => { if (e.target === e.currentTarget && !playing && !popup) onClose(); }}
    >
      {forge && <div className="binder-forge-dark" aria-hidden="true" />}
      <div className="custom-win">
        <div className="custom-head">
          <h3>{hero.name}<small>Owned</small></h3>
          <button type="button" className="custom-fav" aria-pressed={favourite} onClick={() => onToggleFavourite(hero.name)}
            aria-label={favourite ? 'Remove from favourites' : 'Add to favourites'} disabled={playing}>
            <StarIcon /><span>{favourite ? 'Favourite' : 'Add to favourites'}</span>
          </button>
          <span className="custom-wallet" aria-label={`${shards} shards`}><Shard />{shards}</span>
          <CloseButton className="binder-large-close custom-close" onClick={() => { if (!playing) onClose(); }} />
        </div>
        <div className="custom-body">
          <div className="binder-large-cardwrap custom-cardwrap">
            <div className="binder-forge-card">
              <HeroCard
                eagerArt
                hero={hero as unknown as HeroCardData}
                readable="none"
                showFullInfo={false}
                disableHPAnimations
                minTextPx={READ_TEXT_MIN_PX}
                holo={card.holo}
                enchanted={card.enchanted}
                gilded={card.gilded}
                legacy={card.legacy ?? null}
                favorite={favourite}
                className={`binder-large-card${popup ? ' is-preview' : ''}${gilding === 'flash' ? ' is-just-gilded' : ''}`}
              />
              {popup && <span className="custom-preview-tag" aria-hidden="true">Preview</span>}
              {forge && <ForgeLayers loose={struck} foil={getHoloEffects()} />}
              {gilding === 'trace' && (
                <div className="custom-gild-trace" aria-hidden="true">
                  <div className="custom-gild-ring"><i /></div>
                  <div className="custom-gild-head"><i /></div>
                </div>
              )}
              {gilding === 'flash' && (
                <div className="custom-gild-burst" aria-hidden="true">
                  <div className="custom-gild-flash" />
                  {Array.from({ length: 28 }, (_, i) => {
                    const a = (i / 28) * Math.PI * 2;
                    const d = 7 + (i % 5) * 1.4;
                    return <i key={i} style={{ '--dx': `${(Math.cos(a) * d).toFixed(2)}em`, '--dy': `${(Math.sin(a) * d * 1.3).toFixed(2)}em` } as React.CSSProperties} />;
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="custom-groups">
            <section className="custom-group">
              <div className="custom-group-head">
                <h4>Border</h4>
                {!hasGilded && !hero.disabled && (
                  <button type="button" className="custom-craft" onClick={() => openPopup('gilded')} disabled={playing}>
                    <Shard /> Craft Gilded · {GILDED_CRAFT_PRICE}
                  </button>
                )}
              </div>
              <div className="custom-opts" role="radiogroup" aria-label="Border">
                {has.borders.map(id => tile('border', id, BORDER_NAMES[id], <span className={`custom-sw sw-${id}`} />))}
              </div>
            </section>

            <section className="custom-group">
              <div className="custom-group-head">
                <h4>Rarity</h4>
                {holoCraft.show && (
                  <button type="button" className="custom-craft" onClick={() => openPopup('holo')} disabled={playing}>
                    <Shard /> Craft Holographic · {HOLO_CRAFT_PRICE}
                  </button>
                )}
              </div>
              <div className="custom-opts" role="radiogroup" aria-label="Rarity">
                {has.rarities.map(id => tile('rarity', id, RARITY_NAMES[id], <span className={`custom-sw sw-${id}${id === 'enchanted' ? ` aura-${look.legacy}` : ''}`} />))}
              </div>
            </section>

            <section className="custom-group">
              <div className="custom-group-head"><h4>Legacy</h4></div>
              <div className="custom-opts" role="radiogroup" aria-label="Legacy">
                {has.legacies.map(id => tile('legacy', id, id === 'none' ? 'None' : legacyInfo(id).name,
                  <span className={`custom-sw sw-legacy sw-legacy-${id}`}><i /></span>, legacySub(id)))}
              </div>
            </section>
            {message && !popup && <p className="custom-message" role="alert">{message}</p>}
            {/* The holographic forge plays on the card; this says how it went (craftForge.ts fades it at the end) */}
            {forge && (
              <div className="custom-forge-note binder-craft binder-craft--owned" role="status">
                {forge === 'done'
                  ? <div className="binder-craft-done"><h3>Crafted!</h3><p>{hero.name} is now holographic.</p></div>
                  : <p className="binder-craft-wait">Crafting…</p>}
              </div>
            )}
          </div>
        </div>
      </div>
      {pop}
    </div>
  );
};

export default BinderCustomize;
