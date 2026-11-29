// Enchanted cards: specks of light rising off the face. Drawn on a canvas in the card's aura colour (the
// --card-aura token the card sets: silver-white, or the equipped legacy's colour). Only mounted when motion is on.
import React, { useEffect, useRef } from 'react';

const COUNT = 30;

function parseColour(value: string): [number, number, number] {
  const hex = value.trim().match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map(i => parseInt(hex[1].slice(i, i + 2), 16)) as [number, number, number];
  const rgb = value.match(/(\d+(?:\.\d+)?)[ ,]+(\d+(?:\.\d+)?)[ ,]+(\d+(?:\.\d+)?)/);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return [230, 237, 245];
}

const CardMotes: React.FC<{ colourKey?: string }> = ({ colourKey }) => {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return undefined;
    // A fixed seed so the motes start in the same places on every card
    let seed = 7;
    const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const motes = Array.from({ length: COUNT }, () => ({
      x: rand(), y: rand(), r: 0.6 + rand() * 1.6, speed: 0.0006 + rand() * 0.0014, phase: rand() * 6.28,
    }));
    const [R, G, B] = parseColour(getComputedStyle(canvas).getPropertyValue('--card-aura'));
    let frame = 0;
    let width = 0;
    let height = 0;
    const draw = (t: number) => {
      const box = canvas.getBoundingClientRect();
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      if (Math.round(box.width * scale) !== width) {
        width = canvas.width = Math.round(box.width * scale);
        height = canvas.height = Math.round(box.height * scale);
      }
      ctx.clearRect(0, 0, width, height);
      const size = width / 240; // motes scale with the card
      for (const m of motes) {
        m.y -= m.speed;
        if (m.y < -0.02) { m.y = 1.02; m.x = rand(); }
        const x = (m.x + Math.sin(t / 1400 + m.phase) * 0.02) * width;
        const y = m.y * height;
        const a = 0.35 + 0.65 * Math.abs(Math.sin(t / 700 + m.phase));
        const radius = m.r * 6 * size * scale;
        const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);
        glow.addColorStop(0, `rgba(255,255,255,${a})`);
        glow.addColorStop(0.3, `rgba(${R},${G},${B},${a * 0.55})`);
        glow.addColorStop(1, `rgba(${R},${G},${B},0)`);
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [colourKey]);

  return <canvas ref={ref} className="card-motes" aria-hidden="true" />;
};

export default CardMotes;
