// Draws focus-heatmap.svg from the focus timer's gist (focus-timer-heatmap.json).
// The app writes daily focus minutes and the current theme colors there; this
// turns them into a year heatmap in those colors. Under it: coding hours from Hackatime
// (languages of all time, projects of the last 7 days). No dependencies, Node 20+.
import { readFileSync, writeFileSync } from "node:fs";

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

// ---------- Hackatime ----------
const HACKATIME = process.env.HACKATIME_USER || "54188";
const NOT_LANGUAGES = new Set(["Lapse", "Ignore List", "Other", "Unknown"]); // counted by Hackatime, but not languages ("Other" is added back below)
const LANGS = 5;

async function hackatime(query) {
  const url = `https://hackatime.hackclub.com/api/v1/users/${HACKATIME}/stats?features=languages,projects${query}`;
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": "focus-heatmap" }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error("hackatime: " + r.status);
      return (await r.json()).data;
    } catch (e) { if (i === 2) throw e; await new Promise((ok) => setTimeout(ok, 3000)); }
  }
}

async function loadCoding() {
  if (process.env.CODING_FILE) return JSON.parse(readFileSync(process.env.CODING_FILE, "utf8"));
  const [all, week] = await Promise.all([hackatime(""), hackatime("&start_date=" + new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 19) + "Z")]);
  const pick = (list) => list.map((x) => [x.name, x.total_seconds]).filter((x) => x[1] >= 60).sort((a, b) => b[1] - a[1]);
  // The languages add up to more than Hackatime's own total, so "Other" is the sum of the rest, not total minus the top ones.
  const known = pick(all.languages).filter(([n]) => !NOT_LANGUAGES.has(n));
  const rest = [...known.slice(LANGS), ...pick(all.languages).filter(([n]) => n === "Other")].reduce((a, x) => a + x[1], 0);
  const langs = known.slice(0, LANGS);
  if (rest >= 60) langs.push(["Other", rest]);
  return { total: all.total_seconds, langs, week: week.total_seconds, projects: pick(week.projects) };
}

// Hackatime down: keep showing the numbers from the last picture
function lastCoding() {
  try { return JSON.parse(readFileSync(OUT, "utf8").match(/<metadata id="coding">([\s\S]*?)<\/metadata>/)[1].replaceAll("&lt;", "<").replaceAll("&amp;", "&")); } catch { return null; }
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

const esc = (s) => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const fmtS = (s) => fmtH(Math.floor(s / 60));
const hours = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 60)}m`);
// rough width of a 12px label, to lay names out in a row
const wide = (t) => [...t].reduce((a, c) => a + (/[iljtfrI.,'| -]/.test(c) ? 4.2 : /[mwMW]/.test(c) ? 10 : /[A-Z]/.test(c) ? 8.2 : 6.9), 0);

// Languages and projects, drawn below the heatmap. Returns { svg, h }.
function codingLayer(c, top, W, PADX, accent) {
  if (!c?.langs?.length) return { svg: "", h: 0 };
  const R = W - PADX, IN = R - PADX, line = (y) => `<path d="M${PADX} ${y}H${R}" class="l"/>`;
  const head = (y, title, note, right) => `<text x="${PADX}" y="${y}" class="h">${title}<tspan class="d" dx="8">${note}</tspan></text><text x="${R}" y="${y}" class="s" text-anchor="end">${right}</text>`;
  const item = (x, y, name, time) => `<text x="${x.toFixed(1)}" y="${y}" class="n">${esc(name)}<tspan class="v" dx="6">${time}</tspan></text>`;
  let y = top, svg = line(y);

  y += 28;
  svg += head(y, "Languages", "what I code in, all time", `${hours(c.total)} coded`);
  y += 14;
  const sum = c.langs.reduce((a, x) => a + x[1], 0), GAP = 3, room = IN - GAP * (c.langs.length - 1);
  const shade = [1, 0.74, 0.55, 0.42, 0.32, 0.22];
  let x = PADX;
  c.langs.forEach(([, s], i) => { const w = Math.max(3, (s / sum) * room); svg += `<rect x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="9" rx="3" fill="${accent}" fill-opacity="${shade[i]}"/>`; x += w + GAP; });
  y += 30;
  x = PADX;
  c.langs.forEach(([n, s], i) => { svg += `<circle cx="${(x + 4).toFixed(1)}" cy="${y - 4}" r="4" fill="${accent}" fill-opacity="${shade[i]}"/>` + item(x + 14, y, n, hours(s)); x += 14 + wide(n) + 6 + wide(hours(s)) + 20; });

  // no hours this week: the languages stand on their own
  if (c.projects?.length) {
    y += 20; svg += line(y); y += 28;
    svg += head(y, "Projects", "what I worked on, last 7 days", fmtS(c.week));
    y += 23; x = PADX;
    for (const [i, [name, s]] of c.projects.entries()) {
      const n = name.length > 28 ? name.slice(0, 27).trimEnd() + "…" : name, w = wide(n) + 6 + wide(fmtS(s)), left = c.projects.length - i;
      if (x + w > R - (left > 1 ? 60 : 0)) { svg += `<text x="${x.toFixed(1)}" y="${y}" class="v">+${left} more</text>`; break; }
      svg += item(x, y, n, fmtS(s)); x += w + 24;
    }
  }
  return { svg, h: y + 20 - top };
}

function render(data, coding) {
  const th = data?.theme || {};
  const bg1 = col(th.bg1, DEF.bg1), bg2 = col(th.bg2, DEF.bg2), accent = col(th.accent, DEF.accent), text = col(th.text, DEF.text);
  const days = data?.days || {};
  // "today" where the user is, from the offset the app sent
  const off = Number.isFinite(data?.tzOffset) ? data.tzOffset : 0;
  let today = key(new Date(Date.now() + off * 60000));
  if (data?.today && data.today > today) today = data.today;
  const end = fromKey(today);

  const WEEKS = 53, C = 11, G = 3, S = C + G;
  const L = 0, PADX = 22, TOP = 66, W = PADX * 2 + L + WEEKS * S - G, HEAT = TOP + 7 * S - G + 46;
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
    ? `${fmtH(year)} this year`
    : "Turn on GitHub sync in the timer's settings";
  const ly = TOP + 7 * S - G + 28;
  let legend = "", lx = W - PADX - 5 * S + G - 26;
  // logo: the shape picked in the timer (outline + filled half), else the default circle
  const okPath = (d) => typeof d === "string" && d.length < 400 && /^[MmLlHhVvAaZzCcQqSsTt0-9 .,-]+$/.test(d);
  const logo = th.logo && okPath(th.logo.o) && okPath(th.logo.h) ? th.logo : { o: "M12 3a9 9 0 1 1 0 18a9 9 0 1 1 0-18z", h: "M12 3a9 9 0 0 1 0 18z" };
  const upd = data?.updated ? new Date(data.updated) : null;
  const updText = upd ? `updated ${MONTHS[upd.getUTCMonth()]} ${upd.getUTCDate()}` : "";
  for (let i = 0; i < 5; i++) legend += `<rect x="${lx + i * S}" y="${ly - 9}" width="${C}" height="${C}" rx="2.5" fill="${fill[i]}"${i ? ` fill-opacity="${op[i]}"` : ""}/>`;

  const code = codingLayer(coding, HEAT, W, PADX, accent), H = HEAT + code.h;
  // Moving backgrounds get the same calm gradient as the still themes, in their own colors: the drifting blobs were too busy behind the numbers.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Focus time: ${stats}${code.h ? `. Languages: ${esc(coding.langs.map(([n, s]) => `${n} ${hours(s)}`).join(", "))}` : ""}">
${coding ? `<metadata id="coding">${esc(JSON.stringify(coding)).replaceAll("&quot;", '"').replaceAll("&gt;", ">")}</metadata>` : ""}
<style>
  svg { --e: ${text}; }
  text { font-family: Geist, -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Helvetica, Arial, sans-serif; fill: ${text}; }
  .t { font-size: 15px; font-weight: 600; letter-spacing: -.02em; }
  .d { font-size: 11px; font-weight: 400; letter-spacing: 0; opacity: .4; }
  .s { font-size: 12px; opacity: .7; }
  .b { font-size: 10px; opacity: .38; letter-spacing: .01em; }
  .u { opacity: .6; }
  .m { font-size: 10px; opacity: .45; }
  .h { font-size: 13px; font-weight: 600; letter-spacing: -.01em; }
  .n { font-size: 12px; opacity: .9; }
  .v { font-size: 12px; fill-opacity: .55; }
  .l { stroke: ${text}; stroke-opacity: .1; }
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
<g transform="translate(${PADX} 17) scale(.8333)"><path d="${logo.o}" fill="none" stroke="${accent}" stroke-width="2.2" stroke-linejoin="round"/><path d="${logo.h}" fill="${accent}"/></g>
<text x="${PADX + 26}" y="33" class="t">Focus time<tspan class="d" dx="8">deep work sessions</tspan></text>
<text x="${W - PADX}" y="33" class="s" text-anchor="end">${stats}</text>
${months}
<g class="cells">${cells.replaceAll('fill="var(--e)"', `fill="${text}" class="e"`)}</g>
<text x="${PADX}" y="${ly}" class="b">kus001.github.io/focus-timer</text>
<text x="${lx - 6}" y="${ly}" class="m" text-anchor="end">0m</text>
${legend.replaceAll('fill="var(--e)"', `fill="${text}" class="e"`)}
<text x="${lx + 5 * S + 3}" y="${ly}" class="m">3h+</text>
${code.svg}
</svg>
`;
}

const data = await load().catch((e) => { console.error(e.message); process.exit(1); });
const coding = await loadCoding().catch((e) => { console.error(e.message); return lastCoding(); });
writeFileSync(OUT, render(data, coding));
console.log(data ? `Wrote ${OUT} (${Object.keys(data.days || {}).length} days)` : `No gist yet, wrote placeholder ${OUT}`);
