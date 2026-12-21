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
  const L = 24, PADX = 22, TOP = 62, W = PADX * 2 + L + WEEKS * S - G, H = TOP + 7 * S - G + 44;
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
    ? [`${fmtH(year)} this year`, streak ? `${streak} day${streak > 1 ? "s" : ""} in a row` : "", best ? `best day ${fmtH(best)}` : ""].filter(Boolean).join("   ·   ")
    : "Turn on GitHub sync in the timer's settings";
  const ly = TOP + 7 * S - G + 26;
  let legend = "", lx = W - PADX - 5 * S + G - 32;
  for (let i = 0; i < 5; i++) legend += `<rect x="${lx + i * S}" y="${ly - 9}" width="${C}" height="${C}" rx="2.5" fill="${fill[i]}"${i ? ` fill-opacity="${op[i]}"` : ""}/>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Focus heatmap: ${stats}">
<style>
  svg { --e: ${text}; }
  text { font-family: Geist, -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Helvetica, Arial, sans-serif; fill: ${text}; }
  .t { font-size: 15px; font-weight: 600; letter-spacing: -.01em; }
  .s { font-size: 12px; opacity: .62; }
  .m { font-size: 10px; opacity: .45; }
  .e { fill-opacity: .07; }
  .cells g { animation: in .5s ease-out both; }
  @keyframes in { from { opacity: 0; } to { opacity: 1; } }
</style>
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient>
  <radialGradient id="glow" cx=".12" cy="0" r=".9"><stop offset="0" stop-color="${accent}" stop-opacity=".13"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient>
</defs>
<rect width="${W}" height="${H}" rx="14" fill="url(#bg)"/>
<rect width="${W}" height="${H}" rx="14" fill="url(#glow)"/>
<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="13.5" fill="none" stroke="${text}" stroke-opacity=".08"/>
<text x="${PADX}" y="31" class="t">Focus</text>
<text x="${W - PADX}" y="31" class="s" text-anchor="end">${stats}</text>
${months}${dayLabels}
<g class="cells">${cells.replaceAll('fill="var(--e)"', `fill="${text}" class="e"`)}</g>
<text x="${PADX + L}" y="${ly}" class="m">${data?.updated ? "Updated " + data.updated.slice(0, 10) : ""}</text>
<text x="${lx - 6}" y="${ly}" class="m" text-anchor="end">Less</text>
${legend.replaceAll('fill="var(--e)"', `fill="${text}" class="e"`)}
<text x="${lx + 5 * S + 3}" y="${ly}" class="m">More</text>
</svg>
`;
}

const data = await load().catch((e) => { console.error(e.message); process.exit(1); });
writeFileSync(OUT, render(data));
console.log(data ? `Wrote ${OUT} (${Object.keys(data.days || {}).length} days)` : `No gist yet, wrote placeholder ${OUT}`);
