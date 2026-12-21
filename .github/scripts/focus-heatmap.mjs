// Draws focus-heatmap.svg from the focus timer's gist (focus-timer-heatmap.json).
// The app writes daily focus minutes and the current theme colors there; this
// turns them into a year heatmap in those colors. No dependencies, Node 20+.
import { writeFileSync } from "node:fs";

const USER = process.env.GH_USER || "kus001";
const FILE = "focus-timer-heatmap.json";
const OUT = process.env.OUT || "focus-heatmap.svg";
const headers = { Accept: "application/vnd.github+json", "User-Agent": "focus-heatmap" };
if (process.env.GITHUB_TOKEN) headers.Authorization = "Bearer " + process.env.GITHUB_TOKEN;

async function load() {
  if (process.env.DATA_FILE) return JSON.parse((await import("node:fs")).readFileSync(process.env.DATA_FILE, "utf8"));
  let id = process.env.GIST_ID;
  if (!id) {
    for (let page = 1; page <= 5 && !id; page++) {
      const r = await fetch(`https://api.github.com/users/${USER}/gists?per_page=100&page=${page}`, { headers });
      if (!r.ok) throw new Error("gist list: " + r.status);
      const list = await r.json();
      id = list.find((g) => g.files && g.files[FILE])?.id;
      if (list.length < 100) break;
    }
  }
  if (!id) return null;
  const r = await fetch("https://api.github.com/gists/" + id, { headers });
  if (!r.ok) throw new Error("gist: " + r.status);
  const f = (await r.json()).files[FILE];
  const text = f.truncated ? await (await fetch(f.raw_url)).text() : f.content;
  return JSON.parse(text);
}

// ---------- colors ----------
const DEF = { bg1: "#16161a", bg2: "#101012", accent: "#e8a87c", text: "#ececec" };
function parse(c) {
  c = String(c || "").trim();
  let m = c.match(/^#([0-9a-f]{3,8})$/i);
  if (m) {
    let h = m[1];
    if (h.length <= 4) h = [...h].map((x) => x + x).join("");
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  m = c.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  return m ? [m[1], m[2], m[3]].map((x) => Math.round(+x)) : null;
}
const hex = (rgb) => "#" + rgb.map((x) => Math.max(0, Math.min(255, x)).toString(16).padStart(2, "0")).join("");
const col = (c, d) => { const p = parse(c); return p ? hex(p) : d; };

// ---------- dates ----------
const pad = (n) => String(n).padStart(2, "0");
const key = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const fromKey = (s) => new Date(s + "T00:00:00Z");
const addDays = (d, n) => new Date(d.getTime() + n * 864e5);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmtH = (m) => (m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? " " + (m % 60) + "m" : ""}` : `${m}m`);

// Live gradients: the same five blobs, spots and drift paths as the app (LIVE_SPOTS / BLOB_KF in app.js),
// scaled to the card and played back and forth slowly.
const SPOTS = [[18, 22, 78], [82, 18, 70], [70, 80, 84], [22, 84, 66], [50, 50, 58]];
const KF = [
  [26, [0, 0, 1, 1], [14, 9, 1.2, .9], [22, -6, .9, 1.15]],
  [31, [0, 0, 1, 1], [-18, 12, .85, 1.1], [-8, 24, 1.2, 1.2]],
  [23, [0, 0, 1.1, 1.1], [-12, -16, .9, 1.2], [10, -20, 1.25, .95]],
  [35, [0, 0, .95, .95], [20, -10, 1.15, .9], [6, -22, 1.05, 1.05]],
  [19, [0, 0, 1, 1], [10, 14, 1.3, 1], [-14, 6, .8, 1.1]],
];
function liveLayer(live, W, H) {
  const blobs = (live.blobs || []).slice(0, 5).map((c) => col(c, null));
  if (blobs.length < 5 || blobs.includes(null)) return null;
  const speed = Math.min(3, Math.max(0.25, Number(live.speed) || 1));
  const u = W / 100; // "vmax" on the card
  let defs = "", css = "", shapes = "";
  blobs.forEach((c, i) => {
    const [px, py, ps] = SPOTS[i], [dur, a, b, e] = KF[i];
    const r = (ps / 2) * u * 0.62;
    defs += `<radialGradient id="lb${i}"><stop offset="0" stop-color="${c}" stop-opacity=".95"/><stop offset=".55" stop-color="${c}" stop-opacity=".45"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></radialGradient>`;
    const tf = (k) => `transform: translate(${(k[0] * u * 0.6).toFixed(1)}px, ${(k[1] * u * 0.35).toFixed(1)}px) scale(${k[2]}, ${k[3]});`;
    css += `.lb${i} { animation: lb${i} ${(dur / speed).toFixed(1)}s ease-in-out infinite alternate; transform-box: fill-box; transform-origin: center; }
  @keyframes lb${i} { 0% { ${tf(a)} } 50% { ${tf(b)} } 100% { ${tf(e)} } }\n  `;
    shapes += `<ellipse class="lb${i}" cx="${(px / 100 * W).toFixed(1)}" cy="${(py / 100 * H).toFixed(1)}" rx="${r.toFixed(1)}" ry="${(r * 0.62).toFixed(1)}" fill="url(#lb${i})"/>`;
  });
  return { defs, css, shapes, base: col(live.base, "#000000") };
}

function render(data) {
  const th = data?.theme || {};
  const bg1 = col(th.bg1, DEF.bg1), bg2 = col(th.bg2, DEF.bg2), accent = col(th.accent, DEF.accent), text = col(th.text, DEF.text);
  const days = data?.days || {};
  // "today" where the user is, from the offset the app sent
  const off = Number.isFinite(data?.tzOffset) ? data.tzOffset : 0;
  let today = key(new Date(Date.now() + off * 60000));
  if (data?.today && data.today > today) today = data.today;
  const end = fromKey(today);

  const WEEKS = 53, C = 11, G = 3, S = C + G;
  const L = 24, PADX = 22, TOP = 84, W = PADX * 2 + L + WEEKS * S - G, H = TOP + 7 * S - G + 46;
  const dow = (end.getUTCDay() + 6) % 7; // Monday = 0
  const start = addDays(end, -(dow + (WEEKS - 1) * 7));

  // totals
  let year = 0, streak = 0, best = 0;
  const y0 = today.slice(0, 4);
  for (const [d, m] of Object.entries(days)) if (d.startsWith(y0) && d <= today) year += m;
  let d = end;
  if (!(days[key(d)] > 0)) d = addDays(d, -1);
  while (days[key(d)] > 0) { streak++; d = addDays(d, -1); }
  for (let i = 0; i < WEEKS * 7; i++) best = Math.max(best, days[key(addDays(start, i))] || 0);

  const level = (m) => (!m ? 0 : m < 30 ? 1 : m < 90 ? 2 : m < 180 ? 3 : 4);
  const fill = ["var(--e)", accent, accent, accent, accent], op = [1, 0.32, 0.55, 0.8, 1];

  let cells = "", months = "", lastMonth = -1;
  for (let w = 0; w < WEEKS; w++) {
    const x = PADX + L + w * S;
    const first = addDays(start, w * 7);
    const mo = first.getUTCMonth();
    if (mo !== lastMonth && w < WEEKS - 2) {
      if (lastMonth !== -1 || first.getUTCDate() <= 7) months += `<text x="${x}" y="${TOP - 8}" class="m">${MONTHS[mo]}</text>`;
      lastMonth = mo;
    }
    let col = "";
    for (let r = 0; r < 7; r++) {
      const day = addDays(start, w * 7 + r), k = key(day);
      if (k > today) continue;
      const lv = level(days[k] || 0);
      col += `<rect x="${x}" y="${TOP + r * S}" width="${C}" height="${C}" rx="2.5" fill="${fill[lv]}"${lv ? ` fill-opacity="${op[lv]}"` : ""}/>`;
    }
    cells += `<g style="animation-delay:${(w * 14)}ms">${col}</g>`;
  }
  const dayLabels = [["Mon", 0], ["Wed", 2], ["Fri", 4]].map(([t, r]) => `<text x="${PADX}" y="${TOP + r * S + 9}" class="m">${t}</text>`).join("");

  const stats = data
    ? [`${fmtH(year)} focused this year`, streak ? `${streak}-day streak` : "", best ? `best day ${fmtH(best)}` : ""].filter(Boolean).join("   ·   ")
    : "Turn on GitHub sync in the timer's settings";
  const ly = TOP + 7 * S - G + 28;
  let legend = "", lx = W - PADX - 5 * S + G - 26;
  // logo: the shape picked in the timer (outline + filled half), else the default circle
  const okPath = (d) => typeof d === "string" && d.length < 400 && /^[MmLlHhVvAaZzCcQqSsTt0-9 .,-]+$/.test(d);
  const logo = th.logo && okPath(th.logo.o) && okPath(th.logo.h) ? th.logo : { o: "M12 3a9 9 0 1 1 0 18a9 9 0 1 1 0-18z", h: "M12 3a9 9 0 0 1 0 18z" };
  const upd = data?.updated ? new Date(data.updated) : null;
  const updText = upd ? `updated ${MONTHS[upd.getUTCMonth()]} ${upd.getUTCDate()}` : "";
  for (let i = 0; i < 5; i++) legend += `<rect x="${lx + i * S}" y="${ly - 9}" width="${C}" height="${C}" rx="2.5" fill="${fill[i]}"${i ? ` fill-opacity="${op[i]}"` : ""}/>`;

  const live = th.live ? liveLayer(th.live, W, H) : null;
  // keep the grid readable over bright blobs: a scrim in the theme's base color (stronger when the app dims more)
  const scrim = live ? Math.min(0.7, 0.38 + (Number(th.live.dim) || 0) / 200) : 0;
  const bgLayers = live
    ? `<g clip-path="url(#card)"><rect width="${W}" height="${H}" fill="${live.base}"/>${live.shapes}<rect width="${W}" height="${H}" fill="${live.base}" fill-opacity="${scrim.toFixed(2)}"/></g>`
    : `<rect width="${W}" height="${H}" rx="14" fill="url(#bg)"/>
<rect width="${W}" height="${H}" rx="14" fill="url(#glow)"/>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Focus heatmap: ${stats}">
<style>
  svg { --e: ${text}; }
  text { font-family: Geist, -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Helvetica, Arial, sans-serif; fill: ${text}; }
  .t { font-size: 17px; font-weight: 600; letter-spacing: -.02em; }
  .d { font-size: 12px; opacity: .55; }
  .s { font-size: 12px; opacity: .7; }
  .b { font-size: 10.5px; opacity: .5; letter-spacing: .01em; }
  .u { font-size: 9.5px; opacity: .28; }
  .m { font-size: 10px; opacity: .45; }
  .e { fill-opacity: .07; }
  .cells g { animation: in .5s ease-out both; }
  @keyframes in { from { opacity: 0; } to { opacity: 1; } }
  ${live ? live.css : ""}
</style>
<defs>
  <clipPath id="card"><rect width="${W}" height="${H}" rx="14"/></clipPath>
  ${live ? live.defs : ""}
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient>
  <radialGradient id="glow" cx=".12" cy="0" r=".9"><stop offset="0" stop-color="${accent}" stop-opacity=".13"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient>
</defs>
${bgLayers}
<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="13.5" fill="none" stroke="${text}" stroke-opacity=".08"/>
<g transform="translate(${PADX} 17) scale(.8333)"><path d="${logo.o}" fill="none" stroke="${accent}" stroke-width="2.2" stroke-linejoin="round"/><path d="${logo.h}" fill="${accent}"/></g>
<text x="${PADX + 28}" y="34" class="t">Focus time</text>
<text x="${PADX}" y="55" class="d">Hours I spend in timed deep-work sessions, tracked with my own focus timer app</text>
<text x="${W - PADX}" y="34" class="s" text-anchor="end">${stats}</text>
${months}${dayLabels}
<g class="cells">${cells.replaceAll('fill="var(--e)"', `fill="${text}" class="e"`)}</g>
<text x="${PADX}" y="${ly}" class="b"><tspan font-weight="600">focus</tspan> · kus001.github.io/focus-timer<tspan class="u" dx="10">${updText}</tspan></text>
<text x="${lx - 6}" y="${ly}" class="m" text-anchor="end">0m</text>
${legend.replaceAll('fill="var(--e)"', `fill="${text}" class="e"`)}
<text x="${lx + 5 * S + 3}" y="${ly}" class="m">3h+</text>
</svg>
`;
}

const data = await load().catch((e) => { console.error(e.message); process.exit(1); });
writeFileSync(OUT, render(data));
console.log(data ? `Wrote ${OUT} (${Object.keys(data.days || {}).length} days)` : `No gist yet, wrote placeholder ${OUT}`);
