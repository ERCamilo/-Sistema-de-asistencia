import { after, animate, caf, clamp, mix, motionValue, now, raf, springOf, stillness } from "./motion.js";
// Minimal geometric category mark; legend provides accessible text.
const icon = () => '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>';

/* ── Notes ────────────────────────────────────────────────
   ORIGINAL component (not a port from Bencho): written for this project from
   a screen recording of a spending dashboard, as asked. No code or artwork
   from the recording is used; only the behaviour it shows. Plain JS, no
   dependencies. Same convention as the ported blocks: ES module factory, its
   own stylesheet and `meta.json`, motion from `_comun/motion.js`, icons from
   `_comun/icons.js`.

   WHAT THE RECORDING SHOWS, AND WHAT THIS DOES ABOUT IT
   ─ A band split into categories, each an arc as long as its share, with
     rounded ends. A short one is simply a round dot with its icon.
     → `layout()`: lengths proportional to the values, each at least one
       thickness long (a floor), the rest rescaled so the band still fits.
   ─ With nothing under the pointer ("overview"): every arc is coloured, the
     amount sits at the start of the arc and the icon at its end, and the
     middle shows the total.
   ─ Point at one: THAT arc stays coloured and gets a little more presence
     (thicker, a touch brighter); every other arc KEEPS ITS SHAPE and simply
     loses its colour — it does not shrink into anything. The middle says which
     category it is and how much.
     → two springs per category: `dim` (0 coloured, 1 colourless) and `lift`
       (0 normal, 1 emphasised). Every other value (colour, thickness, label)
       is read off those two numbers, so nothing can arrive early.
   ─ The amount in the middle is the ROLLING COUNTER's number: every digit a
     strip of 0–9 behind a window, each column counting whole tens and moving on
     its own spring, a few ms after the one to its right, smearing while it
     spins; columns open and close as the number gets longer or shorter. See
     `makeRoller()` below, which is that component's mechanism.

   ── CORNERS ──────────────────────────────────────────────
   `roundness` is how round the ends of every arc are: 100 is the stadium of the recording,
   0 is flat, anything between is a rectangle with softened corners (`outline()` draws an arc
   as a shape, because a stroke's line cap can only be round or flat). Together with a `gap`
   of 0, flat corners make each arc start exactly where the one before it stops.

   ── CURVATURE ────────────────────────────────────────────
   The centreline of the band is a circular arc of constant curvature, and the
   curvature is the knob:  100 = the closed ring of the recording, 0 = a straight
   bar, anything between = an open arc of the same band. The band's length goes
   from the ring's circumference (at 100) to `FLAT` (at 0) and its sweep from a
   full turn to none, so the arcs never stretch; the box follows the shape (the
   ring is a square, the bar a wide strip). `update({ curvature })` morphs
   between the two on a spring. The text sits in the middle of a ring, under an
   open arc, and under a bar.

   ── THE POINTER IS HIT-TESTED AGAINST THE BAND, NOT THE SHAPES ───────────
   Which category is the pointer on? Asked of the band's own coordinate — the
   distance along the centreline — and its distance from it, so it does not
   depend on any shape that is moving, and the gaps belong to their nearest
   category: no dead ground where the overview could flicker. (With the
   categories now keeping their shapes this is a convenience, not a necessity,
   but it also gives the morph from ring to bar one hit-test that works at every
   curvature.)

   Touch has no hover: a tap pins a category, a tap on the same one or off the
   band lets go. The keyboard has focus: each category is a button, focus pins
   it, Escape lets go. Moving the mouse always wins over a pin.

   ── DECISIONS LEFT TO YOU ────────────────────────────────
   · The seven colours are the recording's, written in `DATA` (data
     visualisation, not UI chrome): SA has no categorical palette, so they are
     not mapped to tokens. Pick SA's own and pass them in `data`.
   · The recording tilts the whole card in perspective. That belongs to the
     card, not to the ring, and is not reproduced.
   · The band is 26 units thick (design.md §5 asks for 44 px: at the default size
     that is 26 px).

   Usage:
     import { createSpendingRing } from "./spending-ring.js";   // + spending-ring.css
     const r = createSpendingRing(host, { data, size: 200, curvature: 100, onSelect: (id) => … });
     r.update({ curvature: 0 });  r.active;  r.select("food");  r.destroy(); */

/* the recording's seven categories; `icon` is a name in `_comun/icons.js` */

const NS = "http://www.w3.org/2000/svg";
const TAU = Math.PI * 2;
/* the ring's radius, and so its circumference: the band's length at full curvature */
const R0 = 70;
const RING = TAU * R0;
/* the band's length when it is straight */
const FLAT = 360;
/* where the first arc starts on the ring (radians, clockwise from 3 o'clock) and how much of
   that is taken up as the band closes: an open arc is centred on top, the ring is rotated
   so the recording's first category sits at the upper left */
const RING_START = (-142 * Math.PI) / 180;
const SHIFT = RING_START - (-Math.PI / 2 - Math.PI);
/* an arc shorter than this has no room for its amount: icon only, in the middle */
const LABEL_MIN = 56;
/* how far outside the band still counts as the band */
const BAND = 10;
/* the chosen arc is this much thicker */
const LIFT = 0.16;
/* the type is centred this far from an open arc's apex */
const DEPTH = 70;
/* the middle's footprint, so the box leaves room for it */
const TEXT_W = 100, TEXT_H = 70;
const PLACES = 7;

const fmtNum = (v, prefix, suffix, sep) => prefix + Math.round(v).toLocaleString("en-US").replace(/,/g, sep) + suffix;

/* ── the band: lengths along it, and where any point of it is ─────────────
   `c` is the curvature, 0..1. The centreline has curvature κ = φ / L where φ = 2π·c is
   its sweep and L its length (mix(FLAT, ring circumference, c)). It lies on a circle of
   radius ρ = 1/κ centred on the origin — or, below c ≈ 0, on a line. */
function geometry(data, c, T, gap) {
  const n = data.length;
  const closed = c >= 0.999;
  const L = mix(FLAT, RING, c);
  const phi = TAU * c;
  const line = c < 0.002;
  const rho = line ? Infinity : L / phi;
  const kappa = line ? 0 : phi / L;
  /* open arcs are centred on top; the ring is rotated as it closes */
  const th0 = line ? 0 : -Math.PI / 2 - phi / 2 + SHIFT * c ** 6;

  /* lengths: proportional to the values, with a floor of one thickness, the rest rescaled */
  const gaps = closed ? n : n - 1;
  const avail = L - gaps * gap;
  const total = data.reduce((s, d) => s + d.value, 0);
  // Diagnostics uses true proportions; no minimum visible segment distortion.
  const len = data.map(d => total > 0 ? d.value / total * avail : 0);
  let s = 0;
  const slots = data.map((d, i) => {
    const s0 = s, s1 = s0 + len[i];
    s = s1 + gap;
    return { s0, s1, mid: (s0 + s1) / 2, s0p: s0 + T / 2, s1p: s1 - T / 2, len: len[i], span: len[i] + gap, long: len[i] >= LABEL_MIN };
  });

  /* a point on the centreline, at distance s along it */
  const P = line
    ? (u) => [u - L / 2, -DEPTH]
    : (u) => { const a = th0 + kappa * u; return [rho * Math.cos(a), rho * Math.sin(a)]; };

  /* the box: the whole band (sampled), a half thickness all round, and the type */
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const grow = (x, y, m) => { x0 = Math.min(x0, x - m); y0 = Math.min(y0, y - m); x1 = Math.max(x1, x + m); y1 = Math.max(y1, y + m); };
  const m = (T * (1 + LIFT)) / 2 + 2;
  for (let i = 0; i <= 160; i++) { const [x, y] = P((i / 160) * L); grow(x, y, m); }
  /* the type */
  const ax = 0;
  const ay = line ? 0 : rho <= DEPTH ? 0 : -rho + DEPTH;
  grow(ax - TEXT_W / 2, ay - TEXT_H / 2, 0); grow(ax + TEXT_W / 2, ay + TEXT_H / 2, 0);
  const pad = 6;
  return { closed, L, phi, line, rho, kappa, th0, slots, gap, P, ax, ay, vb: { x: x0 - pad, y: y0 - pad, w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 } };
}

/* ── the number in the middle: the rolling counter's mechanism ─────────────
   Taken from `rolling-counter.js` (same springs, same stagger, same smear, same columns that open and
   close), without its buttons and drag. A column's target is not its digit but the number of whole tens,
   hundreds… in the value, so 9 → 10 is the ones column moving FORWARD one more step and never a strip
   running back through eight digits; each column to the left starts `stagger` ms after the one to its
   right, so a change ripples up the number; a column far from home first jumps most of the way in whole
   turns, so a big change (2,436 → 612) does not leave the ones spinning for a second. */
export function makeRoller(box, { bounce = 45, stagger = 45, blur = 50, still = false, prefix = "$", suffix = "", sep = ",", start = 0 }) {
  // Exact values beyond the laboratory's seven-digit window use plain text.
  if(start>=10**PLACES) {
    let value=start;
    const label=document.createElement('span');label.className='rng-exact';box.append(label);
    const set=v=>{value=v;label.textContent=fmtNum(v,prefix,suffix,sep);};
    set(start);
    return {set,get value(){return value;},setCell(){},setKnobs(){},destroy(){label.remove();}};
  }
  const knobs = { bounce, stagger, blur };
  let cell = 34, value = start, rafId = 0;
  const cols = Array.from({ length: PLACES }, (_, p) => { const n = Math.floor(start / 10 ** p); return { pos: n, vel: 0, target: n, due: [], next: [] }; });
  const strips = [], colEls = [];
  const seps = [];
  const pre = document.createElement("span"); pre.className = "rng-aff"; pre.setAttribute("aria-hidden","true"); pre.textContent = prefix;
  const suf = document.createElement("span"); suf.className = "rng-aff"; suf.setAttribute("aria-hidden","true"); suf.textContent = suffix;
  box.appendChild(pre);
  for (let i = 0; i < PLACES; i++) {
    const p = PLACES - 1 - i;
    const pair = document.createElement("span");
    pair.className = "rng-pair";
    pair.setAttribute("aria-hidden","true");
    const col=document.createElement("span");col.className="rng-col";
    const strip=document.createElement("span");strip.className="rng-strip";
    for(const digit of [0,1,2,3,4,5,6,7,8,9,0]){
      const node=document.createElement("span");node.textContent=String(digit);strip.append(node);
    }
    col.append(strip);pair.append(col);
    if(p>0&&p%3===0){
      const separator=document.createElement("span");separator.className="rng-sep";separator.textContent=sep;
      pair.append(separator);seps[p]=separator;
    }
    box.appendChild(pair);colEls[p]=col;strips[p]=strip;
  }
  box.appendChild(suf);

  const paint = () => cols.forEach((c, p) => {
    const m = ((c.pos % 10) + 10) % 10;
    const smear = Math.min(3, Math.abs(c.vel) * 2.4) * (knobs.blur / 50);
    strips[p].style.transform = `translateY(${-m * cell}px)`;
    strips[p].style.filter = smear > 0.15 ? `blur(${smear.toFixed(2)}px)` : "";
  });
  const shownNow = () => {
    const shown = Math.max(1, String(value).length);
    colEls.forEach((c, p) => c.toggleAttribute("data-on", p < shown));
    seps.forEach((s, p) => s && s.toggleAttribute("data-on", shown > p));
  };
  const run = () => {
    if (rafId) return;
    let prev = 0;
    const tick = (t) => {
      const dt = prev ? clamp((t - prev) / 16.67, 0, 2.5) : 1;
      prev = t;
      const { k, d } = springOf(knobs.bounce);
      const nowT = now();
      let busy = false;
      for (const c of cols) {
        /* targets that have waited their turn */
        while (c.due.length && c.due[0] <= nowT) { c.due.shift(); c.target = c.next.shift(); }
        if (c.due.length) busy = true;
        /* a column far from home jumps most of the way in whole turns first */
        const gap = c.target - c.pos;
        if (Math.abs(gap) > 24) c.pos += Math.round((gap - Math.sign(gap) * 24) / 10) * 10;
        c.vel += (c.target - c.pos) * k * dt;
        c.vel *= Math.pow(d, dt);
        c.pos += c.vel * dt;
        if (Math.abs(c.target - c.pos) < 0.004 && Math.abs(c.vel) < 0.004) { c.pos = c.target; c.vel = 0; } else busy = true;
      }
      paint();
      rafId = busy ? raf(tick) : 0;
    };
    rafId = raf(tick);
  };
  const set = (v) => {
    v = clamp(Math.round(v), 0, 10 ** PLACES - 1);
    if (v === value) return;
    value = v;
    shownNow();
    const nowT = now();
    cols.forEach((c, p) => {
      const to = Math.floor(v / 10 ** p);
      if (still) { c.pos = c.target = to; c.vel = 0; c.due = []; c.next = []; return; }
      c.due.push(nowT + p * knobs.stagger);
      c.next.push(to);
    });
    if (still) paint(); else run();
  };
  shownNow(); paint();
  return {
    set,
    get value() { return value; },
    setCell(px) { cell = px; paint(); },
    setKnobs(k) { Object.assign(knobs, k); },
    destroy() { caf(rafId); rafId = 0; },
  };
}

export function createSpendingRing(host, {
  data,
  /* the box, px: the band and its type scale with it (200 is the ring as the recording draws it) */
  size = 200,
  /* the arcs' thickness and the air between two of them, in units */
  thickness = 26,
  gap = 4,
  /* the arcs' corners: 100 = fully round (a stadium), 0 = flat. With flat corners and gap 0 each
     arc starts exactly where the one before it stops */
  roundness = 100,
  /* 100 = the closed ring, 0 = a straight bar; in between, an open arc */
  curvature = 100,
  /* 0..100: how much the springs of the arcs overshoot (the colour and the thickness
     are read clamped, so the shapes themselves never pass their end) */
  bounce = 35,
  /* the rolling number: ms between one column and the next, and how much a spinning digit smears */
  stagger = 45,
  blur = 50,
  /* what the number looks like: a prefix, a suffix and the thousands separator */
  prefix = "$",
  suffix = "",
  separator = ",",
  /* the label on an arc and the accessible names; by default the same as the number */
  format = null,
  onSelect = null,
  isReduced = stillness,
} = {}) {
  if(!Array.isArray(data) || !data.length || !data.some(d=>d.value>0)) throw new Error("Datos positivos requeridos");
  const still = isReduced();
  const fmt = format || ((v) => fmtNum(v, prefix, suffix, separator));
  const total = data.reduce((s, d) => s + d.value, 0);
  const opts = { size, thickness, gap, bounce, stagger, blur };
  let hover = null;
  let pinned = null;
  let shown = undefined;
  let G = null;

  const root = document.createElement("div");
  root.className = "rng";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "Distribución por colección");

  /* ── the band ─────────────────────────────────────────── */
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "rng-svg");
  const segs = data.map((d, i) => {
    const g = document.createElementNS(NS, "g");
    g.setAttribute("class", "rng-seg");
    g.setAttribute("tabindex", "0");
    g.setAttribute("role", "button");
    g.setAttribute("aria-label", `${d.label}, ${fmt(d.value)}`);
    g.style.setProperty("--seg", d.color);
    g.style.setProperty("--k", "1");
    g.style.setProperty("--e", "0");
    const arc = document.createElementNS(NS, "path");
    arc.setAttribute("class", "rng-arc");
    const ico = document.createElementNS(NS, "g");
    ico.setAttribute("class", "rng-ico");
    ico.innerHTML = icon(d.icon, 14, 2);
    const iconEl = ico.firstElementChild;
    iconEl.setAttribute("width", 14); iconEl.setAttribute("height", 14);
    const lab = document.createElementNS(NS, "text");
    lab.setAttribute("class", "rng-lab");
    lab.textContent = fmt(d.value);
    g.append(arc, lab, ico);
    svg.appendChild(g);
    const seg = { d, g, arc, ico, iconEl, lab, dim: 0, lift: 0 };
    seg.dimMV = motionValue(0, (v) => { seg.dim = v; paintSeg(i); });
    seg.liftMV = motionValue(0, (v) => { seg.lift = v; paintSeg(i); });
    return seg;
  });

  /* ── an arc is a rounded rectangle drawn along the band ────────────────────
     In the band's own coordinates — s along the centreline, n across it — an arc is the
     rectangle [s0, s1] × [−w, +w] with a corner radius r; the band maps that onto the page
     (a circle of radius ρ+n at distance s, or a line). The long edges are true arcs (or lines)
     and the four corners are sampled, so the same code draws a stadium (r = w), a rectangle
     with softened corners, and a plain sector with FLAT ends (r = 0): where one arc stops
     and the next starts the two share the edge, and with no gap there is no gap. It used to be
     a stroke with a round line cap, which can only be round or flat, never in between.
     At gap 0 each arc is lengthened by a hair so the anti-aliasing of two shapes sharing an
     edge does not leave a seam of background in it. */
  function outline(sl, w, r, over) {
    const s0 = sl.s0, s1 = sl.s1 + over;
    const world = (u, n) => {
      if (G.line) return [u - G.L / 2, -DEPTH + n];
      const a = G.th0 + G.kappa * u, rr = G.rho + n;
      return [rr * Math.cos(a), rr * Math.sin(a)];
    };
    const f = (q) => `${q[0].toFixed(2)} ${q[1].toFixed(2)}`;
    const edge = (sa, sb, n, sweep) => {
      if (Math.abs(sb - sa) < 0.01) return "";
      return G.line ? `L${f(world(sb, n))}` : `A${(G.rho + n).toFixed(2)} ${(G.rho + n).toFixed(2)} 0 ${Math.abs(sb - sa) * G.kappa > Math.PI ? 1 : 0} ${sweep} ${f(world(sb, n))}`;
    };
    const corner = (cs, cn, a0, a1) => {
      if (r < 0.05) return "";
      let d = "";
      for (let k = 0; k <= 6; k++) { const a = a0 + ((a1 - a0) * k) / 6; d += `L${f(world(cs + r * Math.cos(a), cn + r * Math.sin(a)))}`; }
      return d;
    };
    const H = Math.PI / 2;
    /* clockwise round the rectangle: the outer edge, the end, the inner edge back, the start */
    let d = `M${f(world(s0 + r, w))}`;
    d += edge(s0 + r, s1 - r, w, 1);
    /* a flat corner is one vertex; a round one is its sampled quarter circle joined by the straight end */
    const sharp = r < 0.05;
    d += sharp ? `L${f(world(s1, w))}` : corner(s1 - r, w - r, H, 0);
    if (!sharp) d += `L${f(world(s1, -w + r))}`;
    d += sharp ? `L${f(world(s1, -w))}` : corner(s1 - r, -w + r, 0, -H);
    d += edge(s1 - r, s0 + r, -w, 0);
    d += sharp ? `L${f(world(s0, -w))}` : corner(s0 + r, -w + r, -H, -2 * H);
    if (!sharp) d += `L${f(world(s0, w - r))}`;
    d += sharp ? `L${f(world(s0, w))}` : corner(s0 + r, w - r, Math.PI, H);
    return d + "Z";
  }

  /* every number about an arc, read off its two springs and the band's geometry */
  function paintSeg(i) {
    if (!G) return;
    const s = segs[i], sl = G.slots[i];
    const h = clamp(s.dim, 0, 1), e = clamp(s.lift, 0, 1);
    const T = opts.thickness;
    const w = (T * (1 + LIFT * e)) / 2;
    /* the corner radius: 100 is as round as the arc allows (half its thickness, or half its
       length if that is smaller), 0 is flat */
    const r = clamp(rnd, 0, 1) * Math.min(w, sl.len / 2);
    const over = opts.gap < 0.01 && (G.closed || i < G.slots.length - 1) ? 0.35 : 0;
    s.arc.setAttribute("d", outline(sl, w, r, over));
    s.arc.setAttribute("data-w", (w * 2).toFixed(2));
    s.arc.setAttribute("data-len", sl.len.toFixed(2));
    s.g.style.setProperty("--k", (1 - h).toFixed(3));
    s.g.style.setProperty("--e", e.toFixed(3));
    /* the icon: at the end of a long arc, in the middle of a short one */
    const [ix, iy] = G.P(sl.long ? sl.s1 - T / 2 : sl.mid);
    s.ico.style.display = sl.len < 19 ? "none" : "";
    s.iconEl.setAttribute("x", (ix - 7).toFixed(2));
    s.iconEl.setAttribute("y", (iy - 7).toFixed(2));
    /* the amount sits near the start of the arc, and only where there is room — and only while it is coloured */
    if (sl.long) {
      const [lx, ly] = G.P(sl.s0 + T / 2 + 10);
      s.lab.setAttribute("x", lx.toFixed(2));
      s.lab.setAttribute("y", ly.toFixed(2));
      s.lab.style.opacity = String(clamp(1 - h * 1.6, 0, 1));
    } else s.lab.style.opacity = "0";
  }

  /* ── the middle: caption, the rolling amount, "spent" ────────── */
  const mid = document.createElement("div");
  mid.className = "rng-mid";
  mid.innerHTML = `<span class="rng-cap"><span class="rng-t" data-cur>&nbsp;</span></span><span class="rng-num" role="status"></span><span class="rng-sub">observadas</span>`;
  const capEl = mid.querySelector(".rng-cap");
  const numEl = mid.querySelector(".rng-num");
  const roller = makeRoller(numEl, { bounce: 45, stagger, blur, still, prefix, suffix, sep: separator, start: total });
  numEl.setAttribute("aria-label", fmt(total));

  /* the caption does not roll: it is a word, so it goes through a blur */
  function swap(box, text) {
    const cur = box.querySelector("[data-cur]");
    if (cur && cur.textContent === text) return;
    const next = document.createElement("span");
    next.className = "rng-t";
    next.setAttribute("data-cur", "");
    next.textContent = text;
    box.appendChild(next);
    if (!cur) return;
    cur.removeAttribute("data-cur");
    if (still) { cur.remove(); return; }
    animate(cur, [
      { opacity: 1, filter: "blur(0px)", transform: "translateY(0) scale(1)" },
      { opacity: 0, filter: "blur(8px)", transform: "translateY(-3px) scale(0.96)" },
    ], { duration: 150, easing: "ease-in", fill: "forwards" }).onfinish = () => cur.remove();
    animate(next, [
      { opacity: 0, filter: "blur(8px)", transform: "translateY(3px) scale(0.96)" },
      { opacity: 1, filter: "blur(0px)", transform: "none" },
    ], { duration: 260, delay: 70, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "backwards" });
  }

  /* ── the springs ──────────────────────────────────────────
     Bounce is a damping RATIO (0.9 arrives and stops, 0.5 rings once), so the same
     setting means the same thing at every stiffness. The colour and the thickness read the
     spring clamped to 0..1: a colour past "none" would be a colour nobody chose. */
  const cfg = () => { const z = 0.9 - 0.4 * (clamp(opts.bounce, 0, 100) / 100); return { stiffness: 300, damping: 2 * Math.sqrt(300) * z, mass: 1 }; };
  const active = () => (hover !== null ? hover : pinned);
  function apply() {
    const a = active();
    const id = a === null ? null : data[a].id;
    if (id !== shown) {
      shown = id;
      swap(capEl, a === null ? "Total" : data[a].label);
      const v = a === null ? total : data[a].value;
      roller.set(v);
      numEl.setAttribute("aria-label", fmt(v));
      if (onSelect) onSelect(id);
    }
    segs.forEach((s, i) => {
      /* the others lose their colour; the chosen one stands out */
      const dim = a === null || a === i ? 0 : 1;
      const lift = a === i ? 1 : 0;
      if (still) { s.dimMV.set(dim); s.liftMV.set(lift); }
      else { s.dimMV.spring(dim, cfg()); s.liftMV.spring(lift, cfg()); }
    });
  }

  /* ── the band's geometry, and the curvature that morphs it ──── */
  let curv = clamp(curvature, 0, 100) / 100;
  const curvMV = motionValue(curv, (v) => { curv = clamp(v, 0, 1); relayout(); });
  /* the corners morph too: a spring on how round they are */
  let rnd = clamp(roundness, 0, 100) / 100;
  const rndMV = motionValue(rnd, (v) => { rnd = clamp(v, 0, 1); segs.forEach((_, i) => paintSeg(i)); });
  function relayout() {
    const T = opts.thickness;
    G = geometry(data, curv, T, opts.gap);
    const u = opts.size / 200;
    const { vb } = G;
    root.style.setProperty("--u", `${u}px`);
    root.style.width = `${vb.w * u}px`;
    root.style.height = `${vb.h * u}px`;
    svg.setAttribute("viewBox", `${vb.x.toFixed(2)} ${vb.y.toFixed(2)} ${vb.w.toFixed(2)} ${vb.h.toFixed(2)}`);
    const cell = Math.round(33 * u);
    root.style.setProperty("--rng-cell", `${cell}px`);
    roller.setCell(cell);
    mid.style.left = `${(G.ax - vb.x) * u}px`;
    mid.style.top = `${(G.ay - vb.y) * u}px`;
    segs.forEach((_, i) => paintSeg(i));
  }

  /* ── which category is the pointer on? ───────────────────────
     In the band's own terms: how far along it, and how far from it. */
  function slotAt(clientX, clientY) {
    if (!G) return -1;
    const b = svg.getBoundingClientRect();
    const u = b.width / G.vb.w || 1;
    const x = (clientX - b.left) / u + G.vb.x, y = (clientY - b.top) / u + G.vb.y;
    const T = opts.thickness, reach = T / 2 + BAND;
    let s;
    if (G.line) {
      const [px, py] = G.P(0);
      if (Math.abs(y - py) > reach || x < px - reach || x > px + G.L + reach) return -1;
      s = x - px;
    } else {
      const r = Math.hypot(x, y);
      if (Math.abs(r - G.rho) > reach) return -1;
      s = ((((Math.atan2(y, x) - G.th0) % TAU) + TAU) % TAU) / G.kappa;
      /* an open arc: off its ends, only the caps count */
      if (!G.closed && s > G.L) {
        const [sx, sy] = G.P(0), [ex, ey] = G.P(G.L);
        const ds = Math.hypot(x - sx, y - sy), de = Math.hypot(x - ex, y - ey);
        if (Math.min(ds, de) > reach) return -1;
        s = de < ds ? G.L : 0;
      }
    }
    /* the gaps belong to the nearest category: half of each gap goes to each side */
    let rel = s + G.gap / 2;
    if (G.closed) rel = ((rel % G.L) + G.L) % G.L; else rel = clamp(rel, 0, G.L);
    for (let i = 0; i < G.slots.length; i++) { if (rel < G.slots[i].span) return i; rel -= G.slots[i].span; }
    return G.slots.length - 1;
  }

  root.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    const i = slotAt(e.clientX, e.clientY);
    svg.style.cursor = i >= 0 ? "pointer" : "default";
    const next = i >= 0 ? i : null;
    if (next !== hover) { hover = next; apply(); }
  });
  root.addEventListener("pointerleave", (e) => {
    if (e.pointerType === "touch") return;
    if (hover !== null) { hover = null; apply(); }
  });
  /* touch has no hover: a tap pins a category, a tap on the same one (or off the band) lets go */
  root.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch" && e.pointerType !== "pen") return;
    const i = slotAt(e.clientX, e.clientY);
    pinned = i >= 0 && i !== pinned ? i : null;
    apply();
  });
  segs.forEach((s, i) => {
    s.g.addEventListener("focus", () => { pinned = i; apply(); });
    s.g.addEventListener("blur", () => { if (pinned === i) { pinned = null; apply(); } });
    s.g.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); pinned=null; hover=null; s.g.blur(); apply(); } else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pinned = pinned === i ? null : i; apply(); } });
  });

  root.append(svg, mid);
  host.appendChild(root);
  relayout();
  apply();

  return {
    el: root,
    get active() { const a = active(); return a === null ? null : data[a].id; },
    get curvature() { return curv * 100; },
    get roundness() { return rnd * 100; },
    /* pin a category from code (null lets go) */
    select(id) { const i = data.findIndex((d) => d.id === id); pinned = i >= 0 ? i : null; apply(); },
    /* change the options without losing what is selected; the curvature MORPHS */
    update(next = {}) {
      for (const k of ["size", "thickness", "gap", "bounce", "stagger", "blur"]) if (next[k] !== undefined) opts[k] = next[k];
      roller.setKnobs({ stagger: opts.stagger, blur: opts.blur });
      if (next.curvature !== undefined) {
        const to = clamp(next.curvature, 0, 100) / 100;
        if (still) curvMV.set(to); else curvMV.spring(to, { stiffness: 170, damping: 24, mass: 1 });
      }
      if (next.roundness !== undefined) {
        const to = clamp(next.roundness, 0, 100) / 100;
        if (still) rndMV.set(to); else rndMV.spring(to, { stiffness: 220, damping: 28, mass: 1 });
      }
      relayout();
    },
    destroy() { segs.forEach((s) => { s.dimMV.stop(); s.liftMV.stop(); }); curvMV.stop(); rndMV.stop(); roller.destroy(); root.getAnimations?.({subtree:true}).forEach(a=>a.cancel()); root.remove(); },
  };
}
