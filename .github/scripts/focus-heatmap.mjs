// Draws focus-heatmap.svg from the focus timer's gist (focus-timer-heatmap.json).
// The app writes daily focus minutes and the current theme colors there; this
// turns them into a year heatmap in those colors, together with the coding hours from Hackatime.
// Under it: languages of all time and projects of the last 7 days. No dependencies, Node 20+.
import { readFileSync, writeFileSync } from "node:fs";

const USER = process.env.GH_USER || "kus001";
const FILE = "focus-timer-heatmap.json";
const OUT = process.env.OUT || "focus-heatmap.svg";
const headers = { Accept: "application/vnd.github+json", "User-Agent": "focus-heatmap" };
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// GitHub allows few requests without a key, and every action on the same machine shares them, so those often end in a 403.
// The action's own key has a limit of its own. If it's refused, try without it, then wait a bit and go again.
async function github(path) {
  const key = process.env.GITHUB_TOKEN, ways = key ? [{ ...headers, Authorization: "Bearer " + key }, headers] : [headers];
  let last;
  for (let i = 0; i < 3; i++) {
    if (i) await sleep(4000 * i);
    for (const h of ways) {
      try {
        const r = await fetch("https://api.github.com" + path, { headers: h, signal: AbortSignal.timeout(20000) });
        if (r.ok) return await r.json();
        last = new Error(`${path}: ${r.status}`);
      } catch (e) { last = e; }
    }
  }
  throw last;
}

let gistId = process.env.GIST_ID || "";
async function load() {
  if (process.env.DATA_FILE) return JSON.parse(readFileSync(process.env.DATA_FILE, "utf8"));
  try {
    for (let page = 1; page <= 5 && !gistId; page++) {
      const list = await github(`/users/${USER}/gists?per_page=100&page=${page}`);
      gistId = list.find((g) => g.files && g.files[FILE])?.id || "";
      if (list.length < 100) break;
    }
    if (!gistId) return null;
    const f = (await github("/gists/" + gistId)).files[FILE];
    return JSON.parse(f.truncated ? await (await fetch(f.raw_url)).text() : f.content);
  } catch (e) {
    gistId ||= saved("gist") || "";
    if (!gistId) throw e;
    // the plain file has no request limit, but can be a few minutes old
    console.log(`${e.message}, reading the plain file instead`);
    const r = await fetch(`https://gist.githubusercontent.com/${USER}/${gistId}/raw/${FILE}`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error("plain file: " + r.status);
    return r.json();
  }
}

// notes the last picture carries along: the gist's id, and the coding hours
function saved(id) {
  try { return readFileSync(OUT, "utf8").match(new RegExp(`<metadata id="${id}">([\\s\\S]*?)</metadata>`))[1].replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&"); } catch { return null; }
}

// ---------- Hackatime ----------
const HACKATIME = process.env.HACKATIME_USER || "54188";
const NOT_LANGUAGES = new Set(["Lapse", "Ignore List", "Other", "Unknown"]); // counted by Hackatime, but not languages ("Other" is added back below)
const LANGS = 5;

async function hackatime(path) {
  const url = `https://hackatime.hackclub.com/api/v1/users/${HACKATIME}/${path}`;
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": "focus-heatmap" }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error("hackatime: " + r.status);
      return await r.json();
    } catch (e) { if (i === 2) throw e; await new Promise((ok) => setTimeout(ok, 3000)); }
  }
}

// Coding minutes for each day of the past year. off = minutes from UTC, so a day starts at midnight at home.
async function codingDays(off) {
  const now = Date.now(), { spans } = await hackatime(`heartbeats/spans?start_date=${key(new Date(now - 380 * 864e5))}&end_date=${key(new Date(now + 2 * 864e5))}`);
  const secs = {};
  for (const x of spans) {
    // coding past midnight belongs to both days
    for (let a = x.start_time + off * 60, end = a + x.duration; a < end;) {
      const next = Math.min(end, (Math.floor(a / 86400) + 1) * 86400), k = key(new Date(a * 1000));
      secs[k] = (secs[k] || 0) + next - a;
      a = next;
    }
  }
  return Object.fromEntries(Object.entries(secs).map(([k, v]) => [k, Math.floor(v / 60)]).filter((x) => x[1]).sort());
}

async function loadCoding(off) {
  if (process.env.CODING_FILE) return JSON.parse(readFileSync(process.env.CODING_FILE, "utf8"));
  const stats = async (query) => (await hackatime("stats?features=languages,projects" + query)).data;
  const [all, week, days] = await Promise.all([stats(""), stats("&start_date=" + new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 19) + "Z"), codingDays(off)]);
  const pick = (list) => list.map((x) => [x.name, x.total_seconds]).filter((x) => x[1] >= 60).sort((a, b) => b[1] - a[1]);
  // The languages add up to more than Hackatime's own total, so "Other" is the sum of the rest, not total minus the top ones.
  const known = pick(all.languages).filter(([n]) => !NOT_LANGUAGES.has(n));
  const rest = [...known.slice(LANGS), ...pick(all.languages).filter(([n]) => n === "Other")].reduce((a, x) => a + x[1], 0);
  const langs = known.slice(0, LANGS);
  if (rest >= 60) langs.push(["Other", rest]);
  return { langs, week: week.total_seconds, projects: pick(week.projects), days };
}

// Hackatime down: keep showing the numbers from the last picture
function lastCoding() {
  try { return JSON.parse(saved("coding")); } catch { return null; }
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

// Languages and projects, drawn below the heatmap. Returns { svg, bottom } (the last text line).
function codingLayer(c, top, W, PADX, accent) {
  if (!c?.langs?.length) return { svg: "", bottom: top - 26 };
  const R = W - PADX, GAP = 3, shade = [1, 0.74, 0.55, 0.42, 0.32, 0.22];
  const sum = c.langs.reduce((a, x) => a + x[1], 0);
  // Each name sits under its own part of the bar. If one doesn't fit there, the smallest languages move into "Other".
  const named = c.langs.filter(([n]) => n !== "Other");
  let parts = [];
  for (let n = named.length; n > 0; n--) {
    const kept = named.slice(0, n), rest = sum - kept.reduce((a, x) => a + x[1], 0);
    const all = rest >= 60 ? [...kept, ["Other", rest]] : kept, room = R - PADX - GAP * (all.length - 1);
    parts = all.map(([name, s]) => ({ name, s, w: (s / sum) * room }));
    if (parts.every((q) => Math.max(wide(q.name), wide(hours(q.s))) <= q.w)) break;
  }
  let svg = "", x = PADX;
  parts.forEach((q, i) => {
    svg += `<rect x="${x.toFixed(1)}" y="${top}" width="${q.w.toFixed(1)}" height="9" rx="3" fill="${accent}" fill-opacity="${shade[i]}"/><text x="${x.toFixed(1)}" y="${top + 27}" class="n">${esc(q.name)}</text><text x="${x.toFixed(1)}" y="${top + 45}" class="v">${hours(q.s)}</text>`;
    x += q.w + GAP;
  });
  let y = top + 45;

  // no hours this week: the languages stand on their own
  if (c.projects?.length) {
    y += 34; x = PADX;
    svg += `<text x="${x}" y="${y}" class="v">This week</text>`;
    x += wide("This week") + 24;
    for (const [i, [name, s]] of c.projects.entries()) {
      const n = name.length > 28 ? name.slice(0, 27).trimEnd() + "…" : name, w = wide(n) + 7 + wide(fmtS(s)), left = c.projects.length - i;
      if (x + w > R - (left > 1 ? 76 : 0)) { svg += `<text x="${x.toFixed(1)}" y="${y}" class="v">+${left} more</text>`; break; }
      svg += `<text x="${x.toFixed(1)}" y="${y}" class="n">${esc(n)}<tspan class="v" dx="7">${fmtS(s)}</tspan></text>`; x += w + 24;
    }
  }
  return { svg, bottom: y };
}

function render(data, coding) {
  const th = data?.theme || {};
  const bg1 = col(th.bg1, DEF.bg1), bg2 = col(th.bg2, DEF.bg2), accent = col(th.accent, DEF.accent), text = col(th.text, DEF.text);
  // Focus and coding share the squares. The timer often runs while coding, so a day counts the longer of the two: adding them up would count that time twice.
  const focus = data?.days || {}, coded = coding?.days || {}, days = {};
  for (const d of Object.keys({ ...focus, ...coded })) days[d] = Math.max(focus[d] || 0, coded[d] || 0);
  // "today" where the user is, from the offset the app sent
  const off = Number.isFinite(data?.tzOffset) ? data.tzOffset : 0;
  let today = key(new Date(Date.now() + off * 60000));
  if (data?.today && data.today > today) today = data.today;
  const end = fromKey(today);

  const WEEKS = 53, C = 11, G = 3, S = C + G;
  const PADX = 22, TOP = 66, W = PADX * 2 + WEEKS * S - G;
  const dow = (end.getUTCDay() + 6) % 7; // Monday = 0
  const start = addDays(end, -(dow + (WEEKS - 1) * 7));

  // totals
  let year = 0;
  const y0 = today.slice(0, 4);
  for (const [d, m] of Object.entries(days)) if (d.startsWith(y0) && d <= today) year += m;

  const level = (m) => (!m ? 0 : m < 30 ? 1 : m < 90 ? 2 : m < 180 ? 3 : 4);
  const fill = ["var(--e)", accent, accent, accent, accent], op = [1, 0.32, 0.55, 0.8, 1];

  let cells = "", months = "", lastMonth = -1;
  for (let w = 0; w < WEEKS; w++) {
    const x = PADX + w * S;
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
  const code = codingLayer(coding, TOP + 7 * S - G + 26, W, PADX, accent), H = code.bottom + 23;
  const what = coding?.days ? "focused or coding this year" : "focused this year";
  const label = [data && `${fmtH(year)} ${what}`, code.svg && "Languages: " + coding.langs.map(([n, s]) => `${n} ${hours(s)}`).join(", ")].filter(Boolean).join(". ");
  // Moving backgrounds get the same calm gradient as the still themes, in their own colors: the drifting blobs were too busy behind the numbers.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">
${coding ? `<metadata id="coding">${esc(JSON.stringify(coding)).replaceAll("&quot;", '"').replaceAll("&gt;", ">")}</metadata>` : ""}${gistId ? `<metadata id="gist">${esc(gistId)}</metadata>` : ""}
<style>
  svg { --e: ${text}; }
  text { font-family: Geist, -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Helvetica, Arial, sans-serif; fill: ${text}; }
  .t { font-size: 14.5px; font-weight: 600; letter-spacing: -.02em; }
  .d { font-size: 12px; font-weight: 400; letter-spacing: 0; fill-opacity: .55; }
  .m { font-size: 10px; opacity: .45; }
  .n { font-size: 12px; opacity: .9; }
  .v { font-size: 12px; fill-opacity: .55; }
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
${data
    ? `<text x="${PADX}" y="33" class="t">${fmtH(year)}<tspan class="d" dx="7">${what}</tspan></text>`
    : `<text x="${PADX}" y="33" class="d">Turn on GitHub sync in the timer's settings</text>`}
${months}
<g class="cells">${cells.replaceAll('fill="var(--e)"', `fill="${text}" class="e"`)}</g>
${code.svg}
</svg>
`;
}

const data = await load().catch((e) => { console.error(e.message); process.exit(1); });
const coding = await loadCoding(Number.isFinite(data?.tzOffset) ? data.tzOffset : 0).catch((e) => { console.error(e.message); return lastCoding(); });
writeFileSync(OUT, render(data, coding));
console.log(data ? `Wrote ${OUT} (${Object.keys(data.days || {}).length} days, saved by the timer ${data.updated || "?"})` : `No gist yet, wrote placeholder ${OUT}`);
