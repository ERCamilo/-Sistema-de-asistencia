import { motionValue, stillness } from "./motion.js";

/* ══ Stacked bars ═════════════════════════════════════════
   An alert-volume card: a stack of four sources for every day (or
   week), and under the baseline the few that were escalated.

   ── RUN ALONG IT ────────────────────────────────────────
   The column under the pointer gets a ring round its whole stack,
   the rest step back (their colour mixed toward the slab, never
   faded), and one tooltip glides beside it on a spring with the
   date, the total and what made it up.

   ── DAY / WEEK ──────────────────────────────────────────
   Swaps the dataset; every segment eases to its new height and
   offset a beat after its left neighbour. The same transition
   grows the bars out of the baseline the first time the card is
   seen. */

/* ── Port notes (vanilla JS) ──────────────────────────────
   Ported from Bencho's React block (MIT, © 2026 Lorenzo Cabra,
   https://bencho.dev/blocks/stacked-bars). framer-motion's
   `useMotionValue` + `animate(mv, v, SPRING)` became `motionValue`
   from ../_comun/motion.js, with the same spring. The data, the
   geometry and the numbers are the original's.

   Usage:
     import { createStackedBars } from "./stacked-bars.js";   // + stacked-bars.css
     const chart = createStackedBars(host, { colour: "Colour", bars: 20, gap: 6 });
     chart.destroy();
   Option `stroke` ("on" by default) draws the card's hairline; the
   original left that to a `data-stroke` attribute on the page. */

const W = 300;
const PAD = 16;
const CW = W - PAD * 2; // the plot's width
const CH = 104; // room above the baseline
const BH = 22; // room below it for the escalated bars
const SEG_GAP = 2;
const LIFT = 2; // air between the baseline and the bars either side of it
const TIP_W = 132;
const SPRING = { stiffness: 380, damping: 34 };

const fmt = (v) => Math.round(v).toLocaleString("en-US");
const sum = (a) => a.reduce((s, v) => s + v, 0);

export function createStackedBars(host, {
  colour = "Colour",
  data: rows,
  categories: CATS,
  width = 300,
  onSelect = null,
  gap = 6,
  stroke = "on",
  /* (SA) a hook so a host (or a test) can decide what "reduced" means */
  isReduced = stillness,
} = {}) {
  const W = Math.max(210,Math.min(560,width));
  const CW = W - PAD * 2;
  const n = rows.length;
  if(!n || !CATS.length) throw new Error("Datos requeridos");
  const still = isReduced();
  /* Week first (2026-11-19): the steadier, fuller view to open on */
  let mode = "Day";
  let at = null;
  let seen = false;

  const root = document.createElement("div");
  root.className = "stb";
  root.dataset.colour = colour === "Colour" ? "on" : "off";
  root.dataset.stroke = stroke;
  root.style.width = W + "px";
  root.innerHTML = `
    <div class="stb-head">
      <div class="stb-titles">
        <!-- the "Last 20 days" line is gone (2026-11-19): the axis dates
             and Day / Week already say the span -->
        <div class="stb-title">Evolución diaria</div>
      </div>
      <div class="stb-seg-ctl" hidden data-mode="Day" role="tablist">
        <span class="stb-thumb" aria-hidden="true"></span>
        <button type="button" role="tab" class="stb-tab" data-m="Day">Day</button>
        <button type="button" role="tab" class="stb-tab" data-m="Week">Week</button>
      </div>
    </div>
    <div class="stb-figure"><span class="stb-num"></span><span class="stb-unit">observadas</span></div>
    <div class="stb-plot" style="height:${CH + 1 + BH}px">
      <span class="stb-base" style="top:${CH}px"></span>
      <span class="stb-ring" aria-hidden="true"></span>
      <div class="stb-tip" aria-hidden="true" style="width:${TIP_W}px"></div>
    </div>
    <div class="stb-axis"><span></span><span></span></div>`;
  const seg = root.querySelector(".stb-seg-ctl");
  const tabs = [...root.querySelectorAll(".stb-tab")];
  const numEl = root.querySelector(".stb-num");
  const plot = root.querySelector(".stb-plot");
  const ring = root.querySelector(".stb-ring");
  const tip = root.querySelector(".stb-tip");
  const axis = root.querySelectorAll(".stb-axis span");

  /* geometry: the gap gives way before a bar gets thinner than 3px,
     so 30 bars at the widest gap still draw */
  const g = n===1?0:Math.max(1, Math.min(gap, (CW - 3 * n) / (n - 1)));
  const bw = (CW - g * (n - 1)) / n;
  const r = Math.min(2.5, bw / 2);
  root.style.setProperty("--stb-r", `${r}px`);
  root.style.setProperty("--stb-rr", `${r + 3}px`);
  ring.style.width = bw + 6 + "px";

  /* the columns: built once, restyled on every change so the CSS
     transition carries each segment to its new height */
  const cols = [];
  for (let i = 0; i < n; i++) {
    const col = document.createElement("div");
    col.className = "stb-col";
    col.style.left = i * (bw + g) + "px";
    col.style.width = bw + "px";
    col.style.setProperty("--i", String(i));
    const segs = [];
    for (let k = 0; k < CATS.length; k++) {
      const s = document.createElement("span");
      s.className = "stb-bar";
      s.style.setProperty("--c", `var(--stb-c${k + 1})`);
      col.appendChild(s);
      segs.push(s);
    }
    const esc = document.createElement("span");
    esc.className = "stb-esc";
    col.appendChild(esc);
    plot.insertBefore(col, ring);
    cols.push({ col, segs, esc });
  }

  let data, totals, layout, total;
  let gen = 0;
  let lastTotal = null;

  function compute() {
    data = rows;
    totals = data.map((b) => sum(b.vals));
    const maxT = Math.max(1,...totals);
    const maxE = Math.max(1,...data.map((b) => b.esc||0));
    const scale = (CH - LIFT - 2) / maxT;
    layout = data.map((b) => {
      let y = 0;
      const segs = b.vals.map((v) => {
        const h = Math.max(0, v * scale);
        const s = { bottom: y, h };
        y += h;
        return s;
      });
      return { segs, top: y, esc: (b.esc || 0) / maxE * (BH - LIFT - 2) };
    });
    total = sum(totals);
  }

  function paintBars() {
    layout.forEach((L, i) => {
      const c = cols[i];
      L.segs.forEach((s, k) => {
        c.segs[k].style.bottom = BH + 1 + LIFT + (seen ? s.bottom : 0) + "px";
        c.segs[k].style.height = (seen ? s.h : 0) + "px";
      });
      c.esc.style.top = CH + 1 + LIFT + "px";
      c.esc.style.height = (seen ? L.esc : 0) + "px";
    });
  }

  /* the headline pops in on a change, Price flow's way: every
     character is keyed by a generation, so a new total is new
     elements and each plays one short entrance, left to right.
     The first paint does not play it; only a change does. */
  function paintNum() {
    if (lastTotal !== null && lastTotal !== total) gen += 1;
    lastTotal = total;
    numEl.setAttribute("aria-label", fmt(total));
    numEl.innerHTML = fmt(total).split("").map((ch, i) =>
      `<span class="stb-digit"${gen > 0 ? " data-pop" : ""} style="--i:${i}" aria-hidden="true">${ch}</span>`).join("");
  }

  /* ring and tooltip: placed at once when they appear, glide after */
  const applyRing = () => { ring.style.transform = `translate(${ringX.value}px, ${ringY.value}px)`; ring.style.height = ringH.value + "px"; };
  const applyTip = () => { tip.style.transform = `translateX(${tipX.value}px)`; };
  const ringX = motionValue(0, applyRing);
  const ringY = motionValue(0, applyRing);
  const ringH = motionValue(0, applyRing);
  const tipX = motionValue(0, applyTip);
  let was = null;

  function placeRing() {
    if (at === null || at >= n) { was = null; return; }
    const L = layout[at];
    const left = at * (bw + g);
    const x = left - 3;
    const up = seen ? L.top : 0;
    const down = seen ? L.esc : 0;
    const y = CH - LIFT - up - 3;
    const h = up + LIFT + 1 + LIFT + down + 6;
    /* beside the column: right while it fits there, else left */
    const right = left + bw + 8;
    const tx = right + TIP_W <= CW || left - 8 - TIP_W < 0
      ? Math.min(CW - TIP_W, right)
      : left - 8 - TIP_W;
    const go = (mv, v) => {
      if (was === null || still) mv.set(v);
      else mv.spring(v, SPRING);
    };
    go(ringX, x); go(ringY, y); go(ringH, h); go(tipX, tx);
    was = at;
  }

  function paintTip() {
    const cur = at !== null && at < n ? data[at] : null;
    root.toggleAttribute("data-scrub", !!cur);
    cols.forEach((c, i) => c.col.toggleAttribute("data-on", at === i));
    tip.setAttribute("aria-hidden", String(!cur));
    tip.replaceChildren();
    if (!cur) return;
    const make = (tag,cls,value) => {
      const node=document.createElement(tag);
      if(cls)node.className=cls;
      if(value!=null)node.textContent=String(value);
      return node;
    };
    const head=make("div","stb-tip-head");
    head.append(make("span","",cur.label),make("b","",fmt(totals[at])));
    tip.append(head);
    const top2 = cur.vals.map((v, k) => ({ v, k })).sort((a, b) => b.v - a.v).filter(x=>x.v>0).slice(0, 2);
    for(const {v,k} of top2){
      const row=make("div","stb-tip-row"),dot=make("i");
      dot.style.setProperty("--c",`var(--stb-c${k+1})`);
      row.append(dot,make("span","",CATS[k]),make("b","",fmt(v)));
      tip.append(row);
    }
    const sample=make("div","stb-tip-row");
    sample.setAttribute("data-esc","");
    sample.append(make("i"),make("span","",cur.hasData?"Muestra local":"Sin muestra"));
    tip.append(sample);
  }

  function refresh() {
    compute();
    paintBars();
    paintNum();
    axis[0].textContent = data[0].short;
    axis[1].textContent = data[n - 1].short;
    seg.dataset.mode = mode;
    tabs.forEach((b) => {
      const on = b.dataset.m === mode;
      b.setAttribute("aria-selected", String(on));
      if (on) b.setAttribute("data-on", ""); else b.removeAttribute("data-on");
    });
    paintTip();
    placeRing();
  }

  function setAt(i,{silent=false}={}) {
    if (i === at) return;
    at = i;
    if(i!==null&&!silent) onSelect?.(i);
    paintTip();
    placeRing();
  }

  const pick = (e) => {
    const b = plot.getBoundingClientRect();
    if (!b || b.width === 0) return;
    const i = Math.floor(((e.clientX - b.left) / b.width) * n);
    setAt(Math.max(0, Math.min(n - 1, i)));
  };
  plot.addEventListener("pointerdown", (e) => {
    try { plot.setPointerCapture(e.pointerId); } catch { /* scripted */ }
    pick(e);
  });
  plot.addEventListener("pointermove", pick);
  plot.addEventListener("pointerup", (e) => {
    try { plot.releasePointerCapture(e.pointerId); } catch { /* scripted */ }
    if (e.pointerType !== "mouse") setAt(null);
  });
  plot.addEventListener("pointercancel", () => setAt(null));
  plot.addEventListener("pointerleave", () => setAt(null));
  tabs.forEach((b) => b.addEventListener("click", () => { mode = b.dataset.m; refresh(); }));

  refresh();
  host.appendChild(root);

  /* grow in once, the first time the card is on screen */
  let io = null;
  if (still || typeof IntersectionObserver === "undefined") { seen = true; refresh(); }
  else {
    io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) { seen = true; io.disconnect(); io = null; refresh(); }
    }, { threshold: 0.3 });
    io.observe(root);
  }

  return {
    el: root,
    select(index,options) { setAt(index,options); },
    destroy() {
      if (io) io.disconnect();
      [ringX, ringY, ringH, tipX].forEach((m) => m.stop());
      root.remove();
    },
  };
}
