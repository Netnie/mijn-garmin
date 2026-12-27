"use strict";
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const nf = (v, d = 0) => v == null ? "–" : Number(v).toLocaleString("nl-BE", { minimumFractionDigits: d, maximumFractionDigits: d });
const hm = (s) => s == null ? "–" : `${Math.floor(Math.round(s / 60) / 60)}u${String(Math.round(s / 60) % 60).padStart(2, "0")}`;
const pace = (s) => { s = Math.round(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const day = (iso) => new Date(iso + "T12:00:00");
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const short = (i) => day(i).toLocaleDateString("nl-BE", { day: "numeric", month: "short" });
const clock = (t) => new Date(t).toLocaleTimeString("nl-BE", { hour: "2-digit", minute: "2-digit" });
let S, tab = "vandaag", range = 30, shown = 20;

/* ---------- ontgrendelen: alles gebeurt op dit toestel ---------- */
const bytes = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
const store = (mode, fn) => new Promise((ok, no) => {
  const o = indexedDB.open("mijn-garmin", 1);
  o.onupgradeneeded = () => o.result.createObjectStore("k");
  o.onerror = () => no(o.error);
  o.onsuccess = () => { const r = fn(o.result.transaction("k", mode).objectStore("k")); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); };
});
async function derive(pw, box) {
  const m = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw.trim()), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: bytes(box.salt), iterations: box.iter }, m, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
}
const open_ = async (key, box) => JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(box.iv) }, key, bytes(box.data))));
const load = async () => { const r = await fetch(`data.json?t=${Date.now()}`, { cache: "no-store" }); if (!r.ok) throw Error("net"); return r.json(); };

async function start() {
  let box, key;
  try { box = await load(); } catch { $("#lock").hidden = false; $("#err").textContent = "Geen verbinding. Controleer je internet en open opnieuw."; return; }
  try { const k = await store("readonly", (s) => s.get("key")); if (k && k.salt === box.salt) key = k.key; } catch { /* geen opslag */ }
  if (key) { try { return show(await open_(key, box)); } catch { /* wachtwoord gewijzigd */ } }
  $("#lock").hidden = false;
  $("#unlock").onsubmit = async (e) => {
    e.preventDefault(); $("#go").disabled = true; $("#err").textContent = "Bezig met ontgrendelen…";
    try {
      const k = await derive($("#pw").value, box), data = await open_(k, box);
      if ($("#keep").checked) { try { await store("readwrite", (s) => s.put({ salt: box.salt, key: k }, "key")); } catch { /* niet bewaard */ } }
      $("#pw").value = ""; show(data);
    } catch { $("#err").textContent = "Wachtwoord klopt niet. Probeer opnieuw."; }
    $("#go").disabled = false;
  };
}
async function lock() { try { await store("readwrite", (s) => s.delete("key")); } catch { /* niets bewaard */ } location.reload(); }

/* ---------- berekeningen ---------- */
function last(k, n = 3) { // recentste waarde, hoogstens n dagen oud
  for (let i = 0; i < n; i++) { const d = new Date(); d.setDate(d.getDate() - i); const v = S.days[iso(d)]?.[k]; if (v != null) return { v, d: iso(d), i }; }
  return null;
}
function series(k, n, scale = 1) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); const v = S.days[iso(d)]?.[k]; out.push({ x: iso(d), y: v == null ? null : v * scale }); }
  return out;
}
function baseline(k, before) {
  const v = Object.entries(S.days).filter(([d, r]) => d < before && r[k] != null).slice(-28).map(([, r]) => r[k]);
  if (v.length < 7) return { n: v.length };
  const m = mean(v); return { n: v.length, m, sd: Math.max(Math.sqrt(mean(v.map((x) => (x - m) ** 2))), m * .03) };
}
function recovery() {
  const s = last("score", 2), h = last("hrv", 2), r = last("rhr", 2);
  const bh = baseline("hrv", h?.d ?? "9999"), br = baseline("rhr", r?.d ?? "9999");
  const nights = Math.min(baseline("hrv", "9999").n, baseline("rhr", "9999").n);
  if (!s || !h || !r || bh.m == null || br.m == null) return { nights };
  const c = (x) => Math.max(0, Math.min(100, x));
  return { score: Math.round(.4 * s.v + .35 * c(70 + 15 * (h.v - bh.m) / bh.sd) + .25 * c(70 - 15 * (r.v - br.m) / br.sd)), dh: h.v - bh.m, dr: r.v - br.m, s: s.v };
}
const isRun = (a) => /running/.test(a.type);
const NAMES = { running: "Lopen", trail_running: "Trail", treadmill_running: "Loopband", track_running: "Piste", cycling: "Fietsen", road_biking: "Fietsen", mountain_biking: "Mountainbike", indoor_cycling: "Binnen fietsen", walking: "Wandelen", hiking: "Wandeltocht", strength_training: "Kracht", soccer: "Voetbal", yoga: "Yoga", swimming: "Zwemmen", lap_swimming: "Zwemmen", volleyball: "Volleybal" };
const sport = (t) => NAMES[t] || (t.charAt(0).toUpperCase() + t.slice(1)).replace(/_/g, " ");
const monday = (d) => { d = new Date(d); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return d; };
function weeks(n, pick) {
  const m0 = monday(new Date()), out = [];
  for (let i = n - 1; i >= 0; i--) { const d = new Date(m0); d.setDate(d.getDate() - 7 * i); out.push({ x: iso(d), y: 0 }); }
  const by = Object.fromEntries(out.map((o) => [o.x, o]));
  for (const a of S.acts) { const w = by[iso(monday(a.t))]; if (w) w.y += pick(a) || 0; }
  return out;
}

/* ---------- grafieken ---------- */
const plots = new Map(); let pid = 0;
function plot(o) { const id = `p${pid++}`; plots.set(id, o); return `<div class="plot" id="${id}" role="img" aria-label="${esc(o.label)}"></div>`; }
function ticks(lo, hi) {
  const raw = (hi - lo) / 3 || 1, p = 10 ** Math.floor(Math.log10(raw)), st = [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= raw);
  const a = Math.floor(lo / st) * st, out = []; for (let v = a; v < hi + st * .999; v += st) out.push(+v.toFixed(6)); return out;
}
function draw(el, o) {
  const W = el.clientWidth, H = o.h || 170, L = 34, R = 8, T = 8, B = 22, pts = o.data, ok = pts.filter((p) => p.y != null);
  if (!ok.length || !W) return;
  const ys = ok.map((p) => p.y), bars = o.kind === "bar", tk = ticks(bars ? 0 : o.min ?? Math.min(...ys), Math.max(o.max ?? 0, ...ys, bars ? 1 : -1e9));
  const lo = tk[0], hi = tk[tk.length - 1], time = typeof pts[0].x === "number";
  const x0 = time ? pts[0].x : 0, x1 = time ? pts[pts.length - 1].x : pts.length - 1;
  const bw = (W - L - R) / pts.length;
  const X = (p, i) => bars ? L + bw * (i + .5) : L + 4 + (W - L - R - 8) * ((time ? p.x : i) - x0) / ((x1 - x0) || 1);
  const Y = (v) => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const lab = (p) => time ? clock(p.x) : short(p.x);
  let s = tk.map((v) => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${nf(v, v % 1 ? 1 : 0)}</text>`).join("");
  const every = Math.max(1, Math.ceil(pts.length / Math.max(2, Math.floor((W - L) / 80)))); let lastX = 1e9;
  for (let i = pts.length - 1; i >= 0; i -= every) { const x = X(pts[i], i); if (lastX - x < 56 || x < L + 14) continue; lastX = x; s += `<text x="${Math.min(x, W - 22)}" y="${H - 5}" text-anchor="middle">${lab(pts[i])}</text>`; }
  if (bars) {
    const w = Math.max(2, Math.min(24, bw - 2));
    pts.forEach((p, i) => { if (!p.y) return; const h = Y(lo) - Y(p.y), r = Math.min(4, h, w / 2), x = X(p, i) - w / 2, y = Y(p.y); s += `<path fill="${o.color}" d="M${x} ${y + h}V${y + r}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}V${y + h}z"/>`; });
  } else {
    let d = "", prev = null;
    pts.forEach((p, i) => { if (p.y == null) { prev = null; return; } const gap = prev == null || (time && p.x - prev > 2.4e6); d += `${gap ? "M" : "L"}${X(p, i).toFixed(1)} ${Y(p.y).toFixed(1)}`; prev = time ? p.x : i; });
    s += `<path d="${d}" fill="none" stroke="${o.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (ok.length < 32 && !time) pts.forEach((p, i) => { if (p.y != null) s += `<circle cx="${X(p, i)}" cy="${Y(p.y)}" r="4" fill="${o.color}" stroke="var(--card)" stroke-width="1.5"/>`; });
  }
  el.innerHTML = `<svg width="${W}" height="${H}">${s}<line class="cur" y1="${T}" y2="${H - B}" stroke="var(--mut)" visibility="hidden"/></svg>`;
  const cur = el.querySelector(".cur"), tip = $("#tip");
  const hide = () => { tip.hidden = true; cur.setAttribute("visibility", "hidden"); };
  el.onpointermove = el.onpointerdown = (e) => {
    const b = el.getBoundingClientRect(), mx = e.clientX - b.left; let best = -1, bd = 1e9;
    pts.forEach((p, i) => { if (p.y == null) return; const q = Math.abs(X(p, i) - mx); if (q < bd) { bd = q; best = i; } });
    const p = pts[best], x = X(p, best); cur.setAttribute("x1", x); cur.setAttribute("x2", x); cur.setAttribute("visibility", "visible");
    tip.textContent = `${o.week ? "week van " : ""}${lab(p)}: ${o.fmt ? o.fmt(p.y) : nf(p.y, o.dec || 0)}${o.unit ? " " + o.unit : ""}`; tip.hidden = false;
    tip.style.left = `${Math.max(8, Math.min(innerWidth - tip.offsetWidth - 8, b.left + x - tip.offsetWidth / 2))}px`; tip.style.top = `${Math.max(8, b.top - 14)}px`;
  };
  el.onpointerleave = el.onpointercancel = hide;
}
const paint = () => plots.forEach((o, id) => { const el = document.getElementById(id); if (el) draw(el, o); });
function chart(title, sub, o, cls = "half") {
  const n = o.data.filter((p) => p.y != null).length, need = o.kind === "bar" || typeof o.data[0]?.x === "number" ? 1 : 2;
  const some = o.kind === "bar" ? o.data.some((p) => p.y) : n >= need;
  const f = (p) => (o.fmt ? o.fmt(p.y) : nf(p.y, o.dec || 0)) + (o.unit ? " " + o.unit : "");
  const table = some && typeof o.data[0].x !== "number" ? `<details><summary>Toon als tabel</summary><table><tr><th>${o.week ? "Week van" : "Datum"}</th><th>Waarde</th></tr>${o.data.filter((p) => p.y != null).reverse().map((p) => `<tr><td>${short(p.x)}</td><td>${f(p)}</td></tr>`).join("")}</table></details>` : "";
  return `<section class="card ${cls}"><h2>${title}</h2><p class="mut">${sub}</p>${some ? plot({ ...o, label: title }) + table : `<p class="mut" style="margin-top:14px">${n ? "Nog één dag meer en hier staat een grafiek." : "Nog geen metingen. Draag je horloge en synchroniseer het met je gsm."}</p>`}</section>`;
}
const tile = (h, v, u, sub) => `<section class="card"><h2>${h}</h2><p class="num">${v}${u && v !== "–" ? ` <small>${u}</small>` : ""}</p><p class="mut">${sub || "&nbsp;"}</p></section>`;
const when = (l) => !l ? "nog geen meting" : l.i === 0 ? "vandaag" : l.i === 1 ? "gisteren" : short(l.d);
function versus(k, l, unit, goodDown) {
  if (!l) return "nog geen meting"; const b = baseline(k, l.d);
  if (b.m == null) return when(l); const d = l.v - b.m;
  return Math.abs(d) < b.sd * .5 ? "zoals gewoonlijk" : `${nf(Math.abs(d))} ${unit} ${d > 0 ? "hoger" : "lager"} dan normaal${(d < 0) === goodDown ? "" : ", let op"}`;
}
function ring(v, color, txt) {
  const r = 46, c = 2 * Math.PI * r;
  return `<svg width="112" height="112" viewBox="0 0 112 112" aria-hidden="true"><circle cx="56" cy="56" r="${r}" fill="none" stroke="var(--line)" stroke-width="10"/><circle cx="56" cy="56" r="${r}" fill="none" stroke="${color}" stroke-width="10" stroke-linecap="round" stroke-dasharray="${c * v / 100} ${c}"${v ? "" : ' visibility="hidden"'} transform="rotate(-90 56 56)"/><text x="56" y="66" text-anchor="middle" style="font-size:30px;font-weight:650;fill:var(--ink)">${txt}</text></svg>`;
}
const seg = () => `<div class="seg" role="group" aria-label="Periode">${[[7, "7 dagen"], [30, "30 dagen"], [90, "90 dagen"], [365, "1 jaar"]].map(([n, t]) => `<button data-range="${n}" aria-pressed="${n === range}">${t}</button>`).join("")}</div>`;

/* ---------- schermen ---------- */
function stages(l) {
  if (!l) return ""; const r = S.days[l.d], p = [["Diep", r.deep, "var(--c1)"], ["REM", r.rem, "var(--c7)"], ["Licht", r.light, "var(--c3)"], ["Wakker", r.awake, "var(--grey)"]].filter((x) => x[1]);
  if (p.length < 2) return "";
  return `<div class="stages">${p.map(([, v, c]) => `<span style="flex:${v};background:${c}"></span>`).join("")}</div><div class="legend">${p.map(([n, v, c]) => `<span><i style="background:${c}"></i>${n} ${hm(v)}</span>`).join("")}</div>`;
}
const views = {
  vandaag() {
    const r = recovery(), sl = last("sleep", 2), sc = last("score", 2), cd = Object.keys(S.curves || {}).pop(), cv = cd ? S.curves[cd] : {};
    const txt = r.score == null ? ["Herstelscore in opbouw", `${Math.min(r.nights, 7)} van 7 nachten gemeten. Daarna ken ik jouw normale waarden.`]
      : [r.score >= 70 ? "Goed hersteld" : r.score >= 50 ? "Redelijk hersteld" : "Weinig hersteld", r.score >= 70 ? "Een stevige training past vandaag." : r.score >= 50 ? "Hou het bij een rustige training." : "Kies vandaag voor rust of een wandeling."];
    const bbNow = cv.bb?.length ? cv.bb[cv.bb.length - 1][1] : null, bbh = last("bbHi", 2), whenC = cd === iso(new Date()) ? "vandaag" : cd ? short(cd) : "";
    return `<div class="grid">
      <section class="card wide hero">${ring(r.score ?? Math.min(r.nights, 7) / 7 * 100, "var(--c3)", r.score ?? `${Math.min(r.nights, 7)}/7`)}<div class="txt"><b>${txt[0]}</b><p>${txt[1]}</p>${r.score != null ? `<p class="mut">Slaap ${r.s}, HRV ${r.dh >= 0 ? "+" : ""}${nf(r.dh)} ms, rusthartslag ${r.dr >= 0 ? "+" : ""}${nf(r.dr)} tegenover normaal</p>` : ""}</div></section>
      ${tile("Rusthartslag", nf(last("rhr")?.v), "bpm", versus("rhr", last("rhr"), "bpm", true))}
      ${tile("HRV", nf(last("hrv")?.v), "ms", versus("hrv", last("hrv"), "ms", false))}
      ${tile("Body Battery", nf(bbNow ?? bbh?.v), "", bbNow != null ? `hoogste ${nf(bbh?.v)}` : when(bbh))}
      ${tile("VO₂max", nf(last("vo2", 365)?.v, 1), "", last("vo2", 365) ? when(last("vo2", 365)) : "loop buiten met gps")}
      ${tile("Stappen", nf(last("steps")?.v), "", when(last("steps")))}
      ${tile("Stress", nf(last("stress")?.v), "", when(last("stress")))}
      <section class="card half"><h2>Slaap</h2><p class="num">${hm(sl?.v)}${sc ? ` <small>score ${sc.v}</small>` : ""}</p><p class="mut">${when(sl)}</p>${stages(sl)}</section>
      ${chart("Hartslag", `${whenC || "nog geen meting"}, slagen per minuut`, { data: (cv.hr || []).map(([x, y]) => ({ x, y })), color: "var(--c2)", unit: "bpm", min: 40 })}
      ${chart("Body Battery", `${whenC || "nog geen meting"}, van 0 tot 100`, { data: (cv.bb || []).map(([x, y]) => ({ x, y })), color: "var(--c3)", min: 0, max: 100 })}
    </div>`;
  },
  slaap() {
    const l = last("sleep", 3);
    return `${seg()}<div class="grid"><section class="card wide"><h2>Laatste nacht</h2><p class="num">${hm(l?.v)}${l && S.days[l.d].score ? ` <small>score ${S.days[l.d].score}</small>` : ""}</p>${stages(l)}</section>
      ${chart("Slaapduur", "uren per nacht", { kind: "bar", data: series("sleep", range, 1 / 3600), color: "var(--c7)", fmt: (v) => hm(v * 3600) })}
      ${chart("Slaapscore", "hoger is beter", { data: series("score", range), color: "var(--c1)" })}</div>`;
  },
  herstel() {
    return `${seg()}<div class="grid">
      ${chart("Rusthartslag", "bpm, lager is meestal beter", { data: series("rhr", range), color: "var(--c2)", unit: "bpm" })}
      ${chart("HRV", "ms, vergelijk enkel met jezelf", { data: series("hrv", range), color: "var(--c1)", unit: "ms" })}
      ${chart("Body Battery", "hoogste waarde per dag", { data: series("bbHi", range), color: "var(--c3)" })}
      ${chart("Stress", "gemiddelde per dag, lager is rustiger", { data: series("stress", range), color: "var(--c7)" })}</div>`;
  },
  training() {
    const runs = S.acts.filter((a) => isRun(a) && a.m > 2000 && a.s), best = (lo) => runs.filter((a) => a.m >= lo * 1000).sort((a, b) => a.s / a.m - b.s / b.m)[0];
    const row = (n, a, v) => a ? `<tr><td>${n}<small>${esc(a.name)}</small></td><td>${v}</td><td>${short(a.t.slice(0, 10))} ${a.t.slice(0, 4)}</td></tr>` : "";
    const long = [...runs].sort((a, b) => b.m - a.m)[0], p = (a) => a && `${pace(a.s / a.m * 1000)} /km`;
    const z = [0, 0, 0, 0, 0]; const since = iso(new Date(Date.now() - 28 * 864e5));
    S.acts.filter((a) => a.t >= since).forEach((a) => a.z.forEach((v, i) => { z[i] += v || 0; })); const zt = z.reduce((a, b) => a + b, 0);
    const recent = runs.slice(0, 40).reverse().map((a) => ({ x: a.t.slice(0, 10), y: a.s / a.m * 1000 / 60 }));
    return `<div class="grid">
      ${chart("Gelopen per week", "km, laatste 16 weken", { kind: "bar", week: true, data: weeks(16, (a) => isRun(a) ? a.m / 1000 : 0), color: "var(--c1)", unit: "km", dec: 1 })}
      ${chart("Trainingstijd per week", "uren, alle sporten", { kind: "bar", week: true, data: weeks(16, (a) => a.s / 3600), color: "var(--c3)", fmt: (v) => hm(v * 3600) })}
      ${chart("Tempo per loopje", "min per km, lager is sneller", { data: recent, color: "var(--c2)", fmt: (v) => pace(v * 60), unit: "/km" })}
      ${chart("VO₂max", "schatting van Garmin, laatste jaar", { data: series("vo2", 365).filter((q) => q.y != null), color: "var(--c7)", dec: 1 })}
      <section class="card half"><h2>Hartslagzones</h2><p class="mut">tijd per zone, laatste 4 weken</p>${zt ? `<table>${z.map((v, i) => `<tr><td>Zone ${i + 1}</td><td>${hm(v)}</td><td>${nf(v / zt * 100)}%</td></tr>`).join("")}</table>` : `<p class="mut" style="margin-top:14px">Nog geen training met hartslag. Je oude Strava-loopjes hebben er geen.</p>`}</section>
      <section class="card half"><h2>Records</h2><p class="mut">gemiddeld tempo over een heel loopje</p><table>${row("Snelste vanaf 5 km", best(5), p(best(5)))}${row("Snelste vanaf 10 km", best(10), p(best(10)))}${row("Langste loop", long, long && `${nf(long.m / 1000, 1)} km`)}</table></section></div>`;
  },
  log() {
    return `<section class="card"><table><tr><th>${S.acts.length} activiteiten</th><th>Afstand</th><th>Tijd</th></tr>${S.acts.slice(0, shown).map((a) => `<tr><td>${esc(a.name || sport(a.type))}<small>${short(a.t.slice(0, 10))} ${a.t.slice(0, 4)}, ${esc(sport(a.type))}${a.hr ? `, ${nf(a.hr)} bpm` : ""}</small></td><td>${a.m ? `${nf(a.m / 1000, 1)} km` : "–"}${isRun(a) && a.m ? `<small>${pace(a.s / a.m * 1000)} /km</small>` : ""}</td><td>${hm(a.s)}</td></tr>`).join("")}</table>${S.acts.length > shown ? `<button class="more" data-more>Toon meer</button>` : ""}</section><button class="more" data-lock>Vergrendel dit toestel</button>`;
  },
};
const TABS = [["vandaag", "Vandaag", '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4"/>'], ["slaap", "Slaap", '<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z"/>'], ["herstel", "Herstel", '<path d="M3 12h4l2-6 4 12 2.5-6H21"/>'], ["training", "Training", '<path d="M5 20V11M12 20V4M19 20v-6"/>'], ["log", "Activiteiten", '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>']];
function render() {
  plots.clear(); $("#tip").hidden = true;
  $("#title").textContent = TABS.find((t) => t[0] === tab)[1];
  $("#view").innerHTML = views[tab]();
  $("#tabs").innerHTML = TABS.map(([k, n, p]) => `<button data-tab="${k}" ${k === tab ? 'aria-current="page"' : ""}><svg viewBox="0 0 24 24" aria-hidden="true">${p}</svg>${n}</button>`).join("");
  paint();
}
function show(data) {
  S = data; S.days ||= {}; S.acts ||= [];
  const u = new Date(S.updated), old = (Date.now() - u) / 36e5;
  $("#stamp").textContent = `Bijgewerkt ${u.toLocaleDateString("nl-BE", { weekday: "short", day: "numeric", month: "short" })} om ${clock(u)}`;
  const n = []; if (old > 24) n.push("Al meer dan een dag niet bijgewerkt. Kijk op GitHub onder Actions, of je Garmin-sleutel is verlopen.");
  if (S.missing?.length) n.push(`Garmin gaf deze keer niet alles door: ${S.missing.map(esc).join(", ")}.`);
  $("#notice").innerHTML = n.map((t) => `<p class="card">${t}</p>`).join("");
  $("#lock").hidden = true; $("#app").hidden = false; render();
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.tab) { tab = b.dataset.tab; shown = 20; render(); scrollTo(0, 0); }
  else if (b.dataset.range) { range = +b.dataset.range; render(); }
  else if ("more" in b.dataset) { shown += 40; render(); }
  else if ("lock" in b.dataset) lock();
});
let rw = innerWidth; addEventListener("resize", () => { if (innerWidth !== rw) { rw = innerWidth; paint(); } });
document.addEventListener("visibilitychange", () => { if (!document.hidden && S && Date.now() - new Date(S.updated) > 36e5 * 3) start(); });
start();
