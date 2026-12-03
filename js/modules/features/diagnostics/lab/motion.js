/* ══ motion ═══════════════════════════════════════════════
   What the ported Bencho components share, written once. Bencho's
   React blocks lean on two things this project does not carry:
   framer-motion's springs, and the hooks that run its own `lab/spring`
   loop. Both are here in plain JS, with no dependencies.

   Three kinds of motion, because the originals use three:

     · motionValue  — a PHYSICAL spring (stiffness, damping, mass),
       or a tween, that keeps its velocity when it is aimed somewhere
       new. This is what framer-motion's `animate()` / `transition:
       { type: "spring" }` did for Stacked bars and Toast stack.
     · frameSpring  — Bencho's own per-frame spring (`useSpring`),
       tuned by one 0..100 knob. Action node uses it.
     · clock        — a virtual clock, so a host can slow every
       JS-driven animation down for review (the motion lab does)
       without the components knowing. Everything here reads time
       from `now()` and schedules with `raf()` / `after()`; CSS
       transitions are slowed by the host through the Web Animations
       API instead.

   A page that never calls `setTimeScale` runs at 1 and pays nothing
   for any of it. */

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const mix = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, v) => {
  const u = clamp((v - a) / (b - a), 0, 1);
  return u * u * (3 - 2 * u);
};

/* Read once, the way the wheel and the pill nav do. A
   preference, not a live input. */
export const stillness = () =>
  typeof window !== "undefined" &&
  !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/* ── the clock ───────────────────────────────────────────── */
export const clock = { scale: 1 };
let rBase = typeof performance !== "undefined" ? performance.now() : 0;
let vBase = 0;
export const now = () => vBase + (performance.now() - rBase) / clock.scale;
export function setTimeScale(s) {
  vBase = now();
  rBase = performance.now();
  clock.scale = s;
}
export const raf = (fn) => requestAnimationFrame(() => fn(now()));
export const caf = (id) => cancelAnimationFrame(id);
export const after = (fn, ms) => setTimeout(fn, ms * clock.scale);
/* a Web Animations API call that obeys the clock: a host that slows
   time down for review slows these too */
export const animate = (el, keyframes, options) => {
  const a = el.animate(keyframes, options);
  a.playbackRate = 1 / clock.scale;
  return a;
};

/* ── a cubic-bezier, for tweens ──────────────────────────── */
export function cubicBezier(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const X = (t) => ((ax * t + bx) * t + cx) * t;
  const Y = (t) => ((ay * t + by) * t + cy) * t;
  const dX = (t) => (3 * ax * t + 2 * bx) * t + cx;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const e = X(t) - x;
      if (Math.abs(e) < 1e-5) break;
      const d = dX(t);
      if (Math.abs(d) < 1e-6) break;
      t -= e / d;
    }
    t = clamp(t, 0, 1);
    return Y(t);
  };
}

/* ══ motionValue ═══════════════════════════════════════════
   One number that is moved by a spring or a tween and tells you
   each frame. Aim it again mid-flight and the velocity carries over,
   which is the part that makes a following tooltip feel like a
   thing with weight rather than a restarted animation.

   All the live values share one loop that parks itself when the
   last one settles. */
const live = new Set();
let loop = 0;
let lastT = 0;
function frame(t) {
  const dt = Math.min(0.05, Math.max(0, (t - lastT) / 1000));
  lastT = t;
  for (const v of [...live]) v._step(dt);
  loop = live.size ? raf(frame) : 0;
}
function wakeLoop(v) {
  live.add(v);
  if (!loop) { lastT = now(); loop = raf(frame); }
}

export function motionValue(initial, onUpdate) {
  let x = initial, v = 0, target = initial, mode = null, cfg = null, from = initial, elapsed = 0;
  const api = {
    get value() { return x; },
    /* jump, no motion */
    set(n) { x = n; v = 0; target = n; mode = null; live.delete(api); onUpdate && onUpdate(x); },
    /* a physical spring; framer-motion's defaults for the numbers are Bencho's */
    spring(to, { stiffness = 380, damping = 34, mass = 1 } = {}) {
      target = to; cfg = { k: stiffness, c: damping, m: mass }; mode = "spring"; wakeLoop(api);
    },
    /* a tween on a cubic-bezier, seconds */
    tween(to, { duration = 0.22, ease = [0.4, 0, 1, 1] } = {}) {
      from = x; target = to; v = 0; elapsed = 0; cfg = { d: duration, e: cubicBezier(...ease) }; mode = "tween"; wakeLoop(api);
    },
    stop() { mode = null; live.delete(api); },
    _step(dt) {
      if (mode === "spring") {
        const { k, c, m } = cfg;
        const n = Math.max(1, Math.ceil(dt / (1 / 240)));
        const h = dt / n;
        for (let i = 0; i < n; i++) { const a = (-k * (x - target) - c * v) / m; v += a * h; x += v * h; }
        if (Math.abs(x - target) < 0.001 && Math.abs(v) < 0.001) { x = target; v = 0; mode = null; live.delete(api); }
      } else if (mode === "tween") {
        elapsed += dt;
        const p = Math.min(1, elapsed / cfg.d);
        x = from + (target - from) * cfg.e(p);
        if (p >= 1) { x = target; mode = null; live.delete(api); }
      } else { live.delete(api); return; }
      onUpdate && onUpdate(x);
    },
  };
  return api;
}

/* ══ frameSpring ═══════════════════════════════════════════
   ── one spring, for everything that settles ───────────────
   The maths was already on this bench twice, copied by hand:
   Humidity's wheel and Brightness's column both accumulate
   velocity toward a target, damp it, and snap when both the
   delta and the velocity fall under 0.02. Two copies is a
   coincidence; five would be a policy, so it comes out here
   before the elastic blocks are written against it.

   The two shipped copies are deliberately NOT refactored onto
   this. They work, they are tuned, and rewriting the innards
   of two live components to prove a point about duplication
   is how a good afternoon becomes a bad one. This is the one
   new code uses.

   Frames, not milliseconds. `dt` is expressed in sixtieths of
   a second and the damping is RAISED to it rather than
   multiplied by it, so a dropped frame decays the same amount
   of energy as the two frames it replaced. Multiplying is the
   version that makes a spring behave differently on a busy
   page, which is the hardest kind of bug to see.

   The loop parks itself the moment the value has settled.
   CLAUDE.md is not complimentary about the one permanent
   requestAnimationFrame already on this bench and there is no
   case for five more. */

/* 0..100 into the two numbers a spring actually has.

   50 is what Humidity and Brightness were tuned at, which is
   the rule every elastic knob on this bench follows — see
   lab/motion. Turn the panel to the middle and nothing has
   changed.

   Both ends have to be usable, which is what fixes the range:
   at 0 it is slow and heavy and still arrives, at 100 it is
   quick with a visible overshoot, and nowhere in between does
   it ring for longer than it takes to read. */
/* The pair is chosen by DAMPING RATIO and then written back
   as stiffness and decay, because the ratio is the thing a
   person is actually setting and the two numbers on their own
   do not say what they add up to.

     zeta = -ln(d) / (2 * sqrt(k))

   The first version of this ran 0.06..0.26 stiffness against
   0.93..0.74 decay, which reads as a sensible spread and is
   not one: it puts zeta between 0.15 and 0.16 across the
   WHOLE range, so every setting overshot by about sixty per
   cent and the knob only changed how fast it did it. Pull's
   return went 130px past its own resting position and lifted
   the content off the top of the card.

     0   → zeta ~0.85, heavy, arrives without a ring
     50  → zeta ~0.41, near where Humidity and Brightness sit
     100 → zeta ~0.20, lively, two visible rebounds

   Both ends shippable, which is the constraint that fixed the
   numbers rather than taste. */
export const springOf = (tune) => ({
  /* stiffness: how hard it is pulled toward the target */
  k: 0.08 + (tune / 100) * 0.16,
  /* decay, per frame: how much of the velocity survives */
  d: 0.62 + (tune / 100) * 0.2,
});

/* Units matter. The snap threshold is absolute, so a caller
   works in pixels or in 0..100 — a spring driven over 0..1
   would be "settled" before it had visibly moved.

   (port) Bencho's `useSpring(target, tune, instant)` hook becomes an
   object: `to(target, tune, instant)` aims it, `value` reads it,
   `onUpdate` is called every frame. Aiming it again continues from
   where it is, as the hook's effect restarting did. */
export function frameSpring(initial, onUpdate) {
  let cur = initial, vel = 0, id = 0;
  const api = {
    get value() { return cur; },
    to(target, tune = 50, instant = false) {
      caf(id); id = 0;
      if (instant) { cur = target; vel = 0; onUpdate && onUpdate(cur); return; }
      const { k, d } = springOf(tune);
      let prev = 0;
      const tick = (t) => {
        const dt = prev ? clamp((t - prev) / 16.67, 0, 2.5) : 1;
        prev = t;
        vel += (target - cur) * k * dt;
        vel *= Math.pow(d, dt);
        cur += vel * dt;
        if (Math.abs(target - cur) < 0.02 && Math.abs(vel) < 0.02) {
          cur = target; vel = 0; id = 0;
          onUpdate && onUpdate(cur);
          return;
        }
        onUpdate && onUpdate(cur);
        id = raf(tick);
      };
      id = raf(tick);
    },
    stop() { caf(id); id = 0; },
  };
  return api;
}
