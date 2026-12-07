// WhenHuddle: find a time that works for everyone. Cloudflare Worker.
// Binding: DB (D1 database). Tables are created on first use, so no setup step is needed.
// Anyone can create a group and get a 4 character code. Anyone with the code can join.

const BRAND = "WhenHuddle";
const HOME = "whenhuddle.com"; // other domains (like huddlewhen.com) redirect here
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // 31 characters: no 0, 1, I, L or O, so nothing looks alike
const CODE_RE = /^[2-9A-HJKMNP-Z]{4}$/;
const MAX_DAYS = 62;
const MAX_MEMBERS = 60;
const KEEP_DAYS = 60; // a group is deleted this many days after its last date

const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const page = (s, status = 200) => new Response(s, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin" } });
const bad = (m, s = 400) => json({ error: m }, s);

export const normCode = (s) => String(s || "").toUpperCase().replace(/[^0-9A-Z]/g, "");

function newCode() {
  let out = "";
  while (out.length < 4) {
    const b = new Uint8Array(8);
    crypto.getRandomValues(b);
    for (const x of b) if (x < 248 && out.length < 4) out += ALPHABET[x % 31]; // 248 = 8 x 31, so every character is equally likely
  }
  return out;
}
function newId(n = 10) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const clean = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + "T00:00:00Z"));
const dayDiff = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
function validTz(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

let ready = false;
async function init(db) {
  if (ready) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS groups (code TEXT PRIMARY KEY, title TEXT, start TEXT, end TEXT, from_h INTEGER, to_h INTEGER, tz TEXT, admin TEXT, created INTEGER, expires INTEGER)"),
    db.prepare("CREATE TABLE IF NOT EXISTS members (code TEXT, id TEXT, name TEXT, created INTEGER, PRIMARY KEY (code, id))"),
    db.prepare("CREATE TABLE IF NOT EXISTS busy (code TEXT, member TEXT, slot TEXT, PRIMARY KEY (code, member, slot))"),
  ]);
  try { await db.prepare("ALTER TABLE members ADD COLUMN tz TEXT").run(); } catch {} // added later, ignore if it exists
  ready = true;
}

function checkSettings(o) {
  const title = clean(o.title, 80);
  if (!title) return { error: "Give your group a name" };
  if (!isDate(o.start) || !isDate(o.end)) return { error: "Pick a first and last date" };
  const n = dayDiff(o.start, o.end);
  if (n < 0) return { error: "The last date must be on or after the first date" };
  if (n >= MAX_DAYS) return { error: "Pick a range of " + MAX_DAYS + " days or fewer" };
  const from = Math.floor(+o.from), to = Math.floor(+o.to);
  if (!(from >= 0 && from <= 23 && to >= 1 && to <= 24 && to > from)) return { error: "The day must end after it starts" };
  const tz = validTz(o.tz) ? o.tz : "America/New_York";
  return { title, start: o.start, end: o.end, from, to, tz };
}
const expiresFor = (end) => Math.floor(Date.parse(end + "T00:00:00Z") / 1000) + KEEP_DAYS * 86400;

async function loadGroup(db, code) {
  const g = await db.prepare("SELECT code,title,start,end,from_h,to_h,tz,created FROM groups WHERE code=?").bind(code).first();
  if (!g) return null;
  const [m, b] = await db.batch([
    db.prepare("SELECT id,name,tz FROM members WHERE code=? ORDER BY created").bind(code),
    db.prepare("SELECT member,slot FROM busy WHERE code=?").bind(code),
  ]);
  const busy = {};
  for (const r of b.results) (busy[r.member] = busy[r.member] || []).push(r.slot);
  return { code: g.code, title: g.title, start: g.start, end: g.end, from: g.from_h, to: g.to_h, tz: g.tz, created: g.created, members: m.results, busy };
}

async function api(req, env, p) {
  const db = env.DB;
  await init(db);
  const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};

  if (p === "/api/groups" && req.method === "POST") {
    const s = checkSettings(body);
    if (s.error) return bad(s.error);
    const name = clean(body.name, 30);
    if (!name) return bad("Type your name");
    let code;
    for (let i = 0; i < 8 && !code; i++) {
      const c = newCode();
      if (!(await db.prepare("SELECT 1 FROM groups WHERE code=?").bind(c).first())) code = c;
    }
    if (!code) return bad("Busy right now, try again", 503);
    const admin = newId(16), id = newId(), now = Date.now();
    await db.batch([
      db.prepare("INSERT INTO groups VALUES (?,?,?,?,?,?,?,?,?,?)").bind(code, s.title, s.start, s.end, s.from, s.to, s.tz, admin, now, expiresFor(s.end)),
      db.prepare("INSERT INTO members (code,id,name,created,tz) VALUES (?,?,?,?,?)").bind(code, id, name, now, validTz(body.myTz) ? body.myTz : s.tz),
    ]);
    // tidy up groups that ended long ago
    const old = Math.floor(now / 1000);
    await db.batch([
      db.prepare("DELETE FROM busy WHERE code IN (SELECT code FROM groups WHERE expires < ?)").bind(old),
      db.prepare("DELETE FROM members WHERE code IN (SELECT code FROM groups WHERE expires < ?)").bind(old),
      db.prepare("DELETE FROM groups WHERE expires < ?").bind(old),
    ]);
    return json({ code, admin, id, group: await loadGroup(db, code) });
  }

  const m = p.match(/^\/api\/groups\/([^/]+)(\/[a-z]+)?$/);
  if (!m) return bad("Not found", 404);
  const code = normCode(m[1]);
  if (!CODE_RE.test(code)) return bad("That is not a valid code", 404);
  const g = await db.prepare("SELECT code,admin FROM groups WHERE code=?").bind(code).first();
  if (!g) return bad("No group has that code", 404);
  const act = m[2] || "";

  if (act === "" && req.method === "GET") return json(await loadGroup(db, code));

  if (act === "/join" && req.method === "POST") {
    const name = clean(body.name, 30);
    if (!name) return bad("Type your name");
    const same = await db.prepare("SELECT id FROM members WHERE code=? AND lower(name)=lower(?)").bind(code, name).first();
    const mtz = validTz(body.tz) ? body.tz : null;
    if (same) {
      if (mtz) await db.prepare("UPDATE members SET tz=? WHERE code=? AND id=?").bind(mtz, code, same.id).run();
      return json({ id: same.id, group: await loadGroup(db, code) });
    }
    const n = await db.prepare("SELECT count(*) AS n FROM members WHERE code=?").bind(code).first();
    if (n.n >= MAX_MEMBERS) return bad("This group is full");
    const id = newId();
    await db.prepare("INSERT INTO members (code,id,name,created,tz) VALUES (?,?,?,?,?)").bind(code, id, name, Date.now(), mtz).run();
    return json({ id, group: await loadGroup(db, code) });
  }

  if (act === "/busy" && req.method === "POST") {
    const mem = await db.prepare("SELECT id FROM members WHERE code=? AND id=?").bind(code, String(body.id || "")).first();
    if (!mem) return bad("Join the group first", 403);
    const ok = (k) => typeof k === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}$/.test(k);
    const add = (body.add || []).filter(ok).slice(0, 2000), rem = (body.remove || []).filter(ok).slice(0, 2000);
    const q = [];
    if (body.clear) q.push(db.prepare("DELETE FROM busy WHERE code=? AND member=?").bind(code, mem.id));
    for (const k of add) q.push(db.prepare("INSERT OR IGNORE INTO busy VALUES (?,?,?)").bind(code, mem.id, k));
    for (const k of rem) q.push(db.prepare("DELETE FROM busy WHERE code=? AND member=? AND slot=?").bind(code, mem.id, k));
    if (q.length) await db.batch(q);
    return json(await loadGroup(db, code));
  }

  if (act === "/rename" && req.method === "POST") {
    const name = clean(body.name, 30);
    if (!name) return bad("Type a name");
    const r = await db.prepare("UPDATE members SET name=? WHERE code=? AND id=?").bind(name, code, String(body.id || "")).run();
    if (!r.meta.changes) return bad("Join the group first", 403);
    return json(await loadGroup(db, code));
  }

  if (act === "/leave" && req.method === "POST") {
    // a member can remove themselves; the group creator can remove anyone
    const target = String(body.target || body.id || "");
    const allowed = body.admin === g.admin || body.id === target;
    if (!allowed) return bad("Only the person who made the group can remove others", 403);
    await db.batch([
      db.prepare("DELETE FROM busy WHERE code=? AND member=?").bind(code, target),
      db.prepare("DELETE FROM members WHERE code=? AND id=?").bind(code, target),
    ]);
    return json(await loadGroup(db, code));
  }

  if (act === "/settings" && req.method === "POST") {
    if (body.admin !== g.admin) return bad("Only the person who made the group can change it", 403);
    const s = checkSettings(body);
    if (s.error) return bad(s.error);
    await db.prepare("UPDATE groups SET title=?,start=?,end=?,from_h=?,to_h=?,tz=?,expires=? WHERE code=?").bind(s.title, s.start, s.end, s.from, s.to, s.tz, expiresFor(s.end), code).run();
    return json(await loadGroup(db, code));
  }

  if (act === "/delete" && req.method === "POST") {
    if (body.admin !== g.admin) return bad("Only the person who made the group can delete it", 403);
    await db.batch([
      db.prepare("DELETE FROM busy WHERE code=?").bind(code),
      db.prepare("DELETE FROM members WHERE code=?").bind(code),
      db.prepare("DELETE FROM groups WHERE code=?").bind(code),
    ]);
    return json({ ok: true });
  }
  return bad("Not found", 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    const host = url.hostname.replace(/^www\./, "");
    if (host !== url.hostname || (host.endsWith(".com") && host !== HOME)) {
      return Response.redirect("https://" + (host.endsWith(".com") ? HOME : host) + p + url.search, 301);
    }
    if (p.startsWith("/api/")) {
      try { return await api(req, env, p); } catch (e) { return bad("Something went wrong: " + e.message, 500); }
    }
    if (p === "/robots.txt") return new Response("User-agent: *\nAllow: /$\nDisallow: /\n");
    if (p === "/apple-touch-icon.png" || p === "/icon-180.png") return new Response(Uint8Array.from(atob(ICON_PNG), (c) => c.charCodeAt(0)), { headers: { "Content-Type": "image/png", "Cache-Control": "max-age=86400" } });
    if (p === "/manifest.webmanifest") return new Response(JSON.stringify({ name: BRAND, short_name: BRAND, start_url: "/", display: "standalone", background_color: "#0f1720", theme_color: "#0f1720", icons: [{ src: "/icon-180.png", sizes: "180x180", type: "image/png" }, { src: "/favicon.svg", sizes: "any", type: "image/svg+xml" }] }), { headers: { "Content-Type": "application/manifest+json" } });
    if (p === "/favicon.svg" || p === "/favicon.ico") return new Response(ICON, { headers: { "Content-Type": "image/svg+xml", "Cache-Control": "max-age=86400" } });
    if (p === "/" || p === "/new") return page(HTML);
    const c = normCode(p.slice(1));
    if (CODE_RE.test(c)) {
      if (p.slice(1) !== c) return Response.redirect(url.origin + "/" + c, 302);
      return page(HTML);
    }
    return Response.redirect(url.origin + "/", 302);
  },
};

const ICON_PNG = "iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAIAAACyr5FlAAACrklEQVR42u3cvU0DQRCG4QPRBQltUAMBJVAbJSBEDbRBQh0QIBFYJ//ArT/PzvPEaK2xXu35Aubq8fVrgTXXvgLEgTgQB+JAHIgDcSAOxIE4QByIA3EgDsSBOBAH4kAciAPEgTgQB+JAHIgDcSAOxIE4QByIA3EgDsSBOBAHxdykPvjt6e7/hzw8f5z095/vL///0Nv7x8ufdBNX599DusmXdeoXt0kWpyYSmbTwY2Xz7+uYMzcv45gzI5MWjmPcbHtOHlHGwZMjkxaOY/RUq+ePK2PP+ZFJva0w46vseWLf+ZTR18bqp0QmdXMw6c2BOBAH4kAcIA7EgTgQB+JAHIgDcSAOxAHiQByIA3EgDsSBOH6d5588dz7l1P94/pudT4lM6uZg3sfK6NhXzx99eayeH5m0/M0xbqo9J4/rY8/JkUnLP1ZGzHbwzBF9HDwzMum2Astbftjsc8lZhOPAD1LEgTgQByxLcA9pnxeHyKRV31b6rASNTFr4sdJnJWhk0sJx9FkJGpm0cBx9VoJGJvW2woyvsn1WgkYmdXMw6c2BOBAH4kAcIA7EgTgQB+JAHIgDcSAOxAHiQByIA3EgDvrF0WfrY2RSNwfzPlb6bH2MTFr+5uiz9TEyafnHSp+tj5FJtxXbJmh5yyVnEY4DP0gRB+JAHLAswVWTFuMPnbTq20qfrY+RSQs/VvpsfYxMWjiOPlsfI5MWjqPP1sfIpN5WmPFVts/Wx8ikbg4mvTkQB+JAHIgDxIE4EAfiQByIA3EgDsSBOEAciANxIA7EgTgQx68+K0Ejk7o5mPex0mclaGTS8jdHn5WgkUnLP1b6rASNTLqt2KpJm30uOYtwHPhBijgQB+IAcSAOxIE4EAfiQByIA3EgDsQB4kAciANxIA7EgTgQB+JAHCAOjvMN2FQ+fsFIfQMAAAAASUVORK5CYII=";

const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#4fb3ff"/><g fill="#04121f"><rect x="12" y="14" width="12" height="12" rx="3"/><rect x="26" y="14" width="12" height="12" rx="3" opacity=".35"/><rect x="40" y="14" width="12" height="12" rx="3"/><rect x="12" y="28" width="12" height="12" rx="3" opacity=".35"/><rect x="26" y="28" width="12" height="12" rx="3"/><rect x="40" y="28" width="12" height="12" rx="3" opacity=".35"/><rect x="12" y="42" width="12" height="12" rx="3"/><rect x="26" y="42" width="12" height="12" rx="3" opacity=".35"/><rect x="40" y="42" width="12" height="12" rx="3"/></g></svg>`;

const CSS = `
:root{--bg:#0f1720;--card:#16212d;--line:#24364a;--ink:#e8eef5;--mut:#93a4b8;--acc:#4fb3ff;--ok:#3ecf8e;--bad:#f4a3a3;--badl:#e57373;--free:#13301f;--freel:#1d4a31}
*{box-sizing:border-box}html,body{margin:0}body{font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--ink);min-height:100vh}
a{color:var(--acc)}.wrap{max-width:1100px;margin:0 auto;padding:0 16px}
header{padding-top:env(safe-area-inset-top);border-bottom:1px solid var(--line);background:linear-gradient(180deg,#132232,#0f1720)}
.bar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 0}
.logo{display:flex;align-items:center;gap:9px;font-weight:800;font-size:19px;color:var(--ink);text-decoration:none}.logo img{width:30px;height:30px}
h1{font-size:30px;line-height:1.15;margin:0 0 8px}h2{font-size:18px;margin:0 0 10px}
.mut{color:var(--mut)}.small{font-size:13px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px}
.hero{padding:34px 0 10px;text-align:center}.hero p{max-width:560px;margin:0 auto}
.two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px;margin:22px 0}
@media(max-width:760px){.two{grid-template-columns:minmax(0,1fr)}h1{font-size:25px}}
label{display:block;font-size:13px;color:var(--mut);margin:12px 0 4px}
input,select,button{min-width:0;max-width:100%;font:inherit;color:var(--ink);background:#0b131b;border:1px solid var(--line);border-radius:10px;padding:10px 12px;width:100%}
input:focus,select:focus{outline:2px solid var(--acc);outline-offset:-1px}
button{background:var(--acc);color:#04121f;border:0;font-weight:700;cursor:pointer;margin-top:14px}button:disabled{opacity:.5;cursor:default}
button.ghost{background:transparent;color:var(--ink);border:1px solid var(--line);font-weight:500}
button.mini{width:auto;margin:0;padding:6px 12px;font-size:14px}
.row{display:flex;gap:10px}.row>*{flex:1;min-width:0}
.codein{font:700 30px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.35em;text-align:center;text-transform:uppercase;padding:14px 8px 14px calc(8px + .35em)}
.err{color:#ff9b9b;font-size:14px;min-height:20px;margin-top:8px}
.steps{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:8px 0 30px}.steps div{background:#0b131b;border:1px solid var(--line);border-radius:12px;padding:14px}.steps b{display:block;margin-bottom:3px}
@media(max-width:760px){.steps{grid-template-columns:1fr}}
@media(max-width:560px){.ghead .codebox{width:100%;justify-content:space-between}#hdr a{font-size:13px}}
.chips{display:flex;gap:6px;flex-wrap:wrap}.chips button{width:auto;margin:0;padding:5px 11px;font-size:13px;background:#0b131b;color:var(--ink);border:1px solid var(--line);font-weight:500}
.ghead{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;padding:18px 0 6px}
.codebox{display:flex;align-items:center;gap:8px;background:#0b131b;border:1px solid var(--line);border-radius:12px;padding:6px 6px 6px 14px}
.codebox code{font:700 22px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.2em}
.people{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0}.people span{display:inline-flex;align-items:center;gap:6px;background:#0b131b;border:1px solid var(--line);border-radius:20px;padding:3px 10px 3px 4px;font-size:14px}
.people em{font-style:normal;font-weight:800;font-size:11px;background:var(--bad);color:#5a1018;border-radius:12px;padding:1px 6px;min-width:22px;text-align:center}.people .no{color:#6b7a8c}.people .no em{background:#2a3a4c;color:#93a4b8}.people .me{border-color:var(--acc)}
.calnav{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:12px 0 6px}.calnav b{font-size:15px;text-align:center;flex:1}
.cal{display:grid;gap:2px;user-select:none;-webkit-user-select:none}
.cal .dh{text-align:center;font-size:12px;line-height:1.2;padding:4px 0;color:var(--mut);cursor:pointer;border-radius:6px}.cal .dh b{display:block;color:var(--ink);font-size:15px}.cal .dh:hover{background:#10273b}.cal .dh.past{opacity:.35;cursor:default}
.cal .hl{font-size:11px;color:var(--mut);text-align:right;padding-right:6px;line-height:30px;white-space:nowrap}
.cal .c{min-height:30px;border-radius:5px;background:var(--free);border:1px solid var(--freel);cursor:pointer;touch-action:none;display:flex;gap:1px;padding:2px;overflow:hidden;align-items:center;justify-content:center;flex-wrap:wrap}
.cal .c.some{background:var(--bad);border-color:var(--badl)}.cal .c.mine{outline:3px solid #fff;outline-offset:-3px}.cal .c.past{opacity:.25;cursor:default}
.cal .c{flex-direction:column;flex-wrap:nowrap;gap:0}.cal .c i{font-style:normal;font-weight:700;font-size:10px;line-height:1.1;color:#5a1018;max-width:100%;overflow:hidden;text-align:center;overflow-wrap:anywhere}.cal .c i.more{font-weight:800;opacity:.8}
.cal .hl.dual{line-height:1.05;display:flex;flex-direction:column;justify-content:center;align-items:flex-end;padding-right:5px}.cal .hl.dual b{color:var(--ink);font-size:11px}.cal .hl.dual small{font-size:9px}.cal .hl.dual .sh{color:#f5b84a}
.tzbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13px;color:var(--mut);margin-top:10px}.tzbar button{width:auto;margin:0;padding:4px 10px;font-size:13px;background:#0b131b;color:var(--ink);border:1px solid var(--line);font-weight:500}.tzbar button.on{border-color:var(--acc);background:#10273b;font-weight:700}
.cal .gap{grid-column:1/-1;height:0}
.best{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.best span{background:var(--free);border:1px solid var(--freel);border-radius:20px;padding:3px 11px;font-size:14px}.best span.part{background:#2c2a14;border-color:#5a5322}
.none{background:#3a1d1d!important;border-color:#5a2a2a!important}
.mcal{background:#0b131b;border:1px solid var(--line);border-radius:12px;padding:10px}.mhead{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}.mhead button{padding:4px 12px;font-size:18px;line-height:1}
.mgrid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:3px;user-select:none;-webkit-user-select:none;touch-action:none}.mgrid div{text-align:center;padding:9px 0;border-radius:8px;font-size:15px;cursor:pointer}
.mgrid .wd{color:var(--mut);font-size:11px;padding:2px 0;cursor:default}.mgrid .past{opacity:.28;cursor:default}.mgrid .sel{background:#10273b;border-radius:0}.mgrid .edge{background:var(--acc);color:#04121f;font-weight:700}.mgrid .today{box-shadow:inset 0 0 0 1px var(--mut)}
.toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);background:#0b131b;border:1px solid var(--acc);border-radius:12px;padding:10px 16px;font-size:14px;opacity:0;transition:opacity .2s;pointer-events:none;z-index:9}.toast.on{opacity:1}
dialog{background:var(--card);color:var(--ink);border:1px solid var(--line);border-radius:14px;padding:20px;width:min(440px,92vw)}dialog::backdrop{background:#000a}
.hide{display:none!important}
footer{color:#5d6b7c;font-size:13px;text-align:center;padding:30px 0}
`;

const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${BRAND}: find a time that works for everyone</title>
<meta name="description" content="Make a group, share a 4 character code, and everyone marks when they are busy. See the times that work for the whole group.">
<meta name="theme-color" content="#0f1720"><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="manifest" href="/manifest.webmanifest"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="${BRAND}"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<style>${CSS}</style></head><body>
<header><div class="wrap bar"><a class="logo" href="/"><img src="/favicon.svg" alt="">${BRAND}</a><span id="hdr"></span></div></header>
<main class="wrap">

<section id="home" class="hide">
<div class="hero"><h1>Find a time that works for everyone</h1>
<p class="mut">Make a group, share the code, and everyone taps the hours they are busy. Green shows when the whole group is free. No accounts, no app.</p></div>
<div class="two">
<div class="card"><h2>Join a group</h2><p class="mut small" style="margin:0">Type the 4 character code you were given. Capital or lowercase both work.</p>
<form id="joinform" autocomplete="off"><input id="jcode" class="codein" maxlength="5" inputmode="text" autocapitalize="characters" spellcheck="false" placeholder="A7C3" aria-label="Group code">
<button id="jbtn">Join</button><div class="err" id="jerr"></div></form>
<div id="recent" class="hide"><label>Your groups on this device</label><div class="chips" id="recentlist"></div></div></div>
<div class="card"><h2>Make a group</h2>
<form id="newform" autocomplete="off">
<label for="ntitle">What is it for?</label><input id="ntitle" maxlength="80" placeholder="Biology project, Sam's birthday, team meeting">
<label for="nname">Your name</label><input id="nname" maxlength="30" placeholder="First name is fine">
<label>Dates <span class="mut" id="rlabel"></span></label>
<div class="mcal"><div class="mhead"><button type="button" class="mini ghost" id="mprev" aria-label="Previous month">&#8249;</button><b id="mtitle"></b><button type="button" class="mini ghost" id="mnext" aria-label="Next month">&#8250;</button></div><div class="mgrid" id="mgrid"></div>
<div class="mut" style="font-size:12px;margin-top:6px">Tap a first and last day, or drag across the days.</div></div>
<input type="hidden" id="nstart"><input type="hidden" id="nend">
<div class="chips" style="margin-top:8px" id="quick"><button type="button" data-d="7">Next 7 days</button><button type="button" data-d="14">2 weeks</button><button type="button" data-d="30">30 days</button></div>
<div class="row"><div><label for="nfrom">Earliest time</label><select id="nfrom"></select></div><div><label for="nto">Latest time</label><select id="nto"></select></div></div>
<label for="ntz">Time zone</label><select id="ntz"></select>
<button id="nbtn">Make my group</button><div class="err" id="nerr"></div></form></div>
</div>
<div id="iostip" class="card hide" style="margin:0 0 16px;display:flex;gap:12px;align-items:center"><img src="/icon-180.png" alt="" style="width:40px;height:40px;border-radius:10px"><div style="flex:1" class="small">Use ${BRAND} like an app: tap the <b>Share</b> button in Safari, then <b>Add to Home Screen</b>.</div><button class="mini ghost" id="iostipx" aria-label="Hide tip">&#10005;</button></div>
<div class="steps"><div><b>1. Make a group</b><span class="mut small">Pick the dates and hours you are planning around. You get a code like <strong>7FC3</strong>.</span></div>
<div><b>2. Share the code</b><span class="mut small">Text it, post it, or send the link. Friends type the code on the front page and add their name.</span></div>
<div><b>3. Mark busy times</b><span class="mut small">Everyone taps or drags across the hours they cannot make. The best times show up right away.</span></div></div>
</section>

<section id="group" class="hide">
<div class="ghead"><div style="min-width:0;flex:1"><h1 id="gtitle" style="margin:0;font-size:24px;overflow-wrap:anywhere"></h1><div class="mut small" id="gsub"></div></div>
<div class="codebox"><div><div class="mut" style="font-size:11px;line-height:1">Group code</div><code id="gcode"></code></div><button class="mini" id="share">Share</button></div></div>

<div id="joinbox" class="card hide" style="margin:12px 0"><h2>Who are you?</h2>
<p class="mut small" style="margin:0">Pick your name if you are already in the group, or type a new one to join.</p>
<div class="chips" id="pickme" style="margin-top:10px"></div>
<form id="meform" class="row" style="align-items:flex-end" autocomplete="off"><div><label for="mename">Your name</label><input id="mename" maxlength="30" placeholder="First name is fine"></div><div style="flex:0 0 auto"><button style="width:auto">Join</button></div></form>
<div class="err" id="meerr"></div></div>

<div class="card" style="margin:12px 0">
<div class="ghead" style="padding:0"><h2 style="margin:0">When are you busy?</h2><span class="mut small" id="msg"></span></div>
<p class="mut small" style="margin:4px 0 0" id="howto">Tap or drag across the hours you <b>cannot</b> make. Tap a busy hour again to clear it. Tap a date to block the whole day. Red shows who is busy, with their names in the box. Green means everyone is free.</p>
<div class="people" id="people"></div>
<div class="tzbar hide" id="tzbar">Hours in <button type="button" data-v="mine" id="tzmine"></button><button type="button" data-v="group" id="tzgroup"></button></div>
<div class="calnav"><button class="mini ghost" id="prev" aria-label="Earlier dates">&#8249; Earlier</button><b id="range"></b><button class="mini ghost" id="next" aria-label="Later dates">Later &#8250;</button></div>
<div class="cal" id="cal"></div>
<div style="margin-top:16px"><b>Best times</b> <span class="mut small" id="bestnote"></span><div class="best" id="best"></div></div>
<div class="row" style="margin-top:14px;flex-wrap:wrap"><button class="ghost mini" id="clearme" style="flex:0 0 auto">Clear my busy times</button><button class="ghost mini" id="switchme" style="flex:0 0 auto">Not you?</button><button class="ghost mini" id="settingsbtn" style="flex:0 0 auto">Group settings</button></div>
</div>
</section>
</main>
<footer>${BRAND}. Groups are deleted ${KEEP_DAYS} days after their last date. Anyone with a code can see that group, so do not put private details here.</footer>

<dialog id="settings"><form method="dialog" id="sform" autocomplete="off"><h2>Group settings</h2>
<label for="stitle">Name</label><input id="stitle" maxlength="80">
<div class="row"><div><label for="sstart">First date</label><input id="sstart" type="date"></div><div><label for="send">Last date</label><input id="send" type="date"></div></div>
<div class="row"><div><label for="sfrom">Earliest time</label><select id="sfrom"></select></div><div><label for="sto">Latest time</label><select id="sto"></select></div></div>
<label for="stz">Time zone</label><select id="stz"></select>
<label>People</label><div id="smembers" class="chips"></div>
<div class="err" id="serr"></div>
<div class="row"><button type="button" class="ghost" id="sclose">Cancel</button><button type="button" id="ssave">Save</button></div>
<button type="button" class="ghost" id="sdelete" style="color:#ff9b9b;border-color:#5a2a2a">Delete this group</button></form></dialog>
<div class="toast" id="toast"></div>

<script>
const ALPHA=${JSON.stringify(ALPHABET)};
const $=s=>document.querySelector(s);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const norm=s=>String(s||"").toUpperCase().replace(/[^0-9A-Z]/g,"");
const pretty=c=>c;
const hl=h=>h===24?"Midnight":h===12?"Noon":(h%12||12)+(h<12?" AM":" PM");
function zoneOff(ms,tz){const p={};new Intl.DateTimeFormat("en-US",{timeZone:tz,hourCycle:"h23",year:"numeric",month:"numeric",day:"numeric",hour:"numeric",minute:"numeric"}).formatToParts(new Date(ms)).forEach(x=>p[x.type]=x.value);return Date.UTC(+p.year,p.month-1,+p.day,+p.hour%24,+p.minute)-Math.floor(ms/6e4)*6e4}
function inZone(ms,tz){const p={};new Intl.DateTimeFormat("en-US",{timeZone:tz,hourCycle:"h23",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"}).formatToParts(new Date(ms)).forEach(x=>p[x.type]=x.value);return{day:p.year+"-"+p.month+"-"+p.day,h:+p.hour%24,m:+p.minute}}
const tzShort=tz=>{try{return new Intl.DateTimeFormat("en-US",{timeZone:tz,timeZoneName:"short"}).formatToParts(new Date()).find(x=>x.type==="timeZoneName").value}catch{return tz}};
const sameZone=(a,b)=>!a||!b||a===b||zoneOff(Date.now(),a)===zoneOff(Date.now(),b);
const hm=(h,m,short)=>short?(h%12||12)+(m?":"+String(m).padStart(2,"0"):"")+(h<12?"a":"p"):h===12&&!m?"Noon":(h%12||12)+(m?":"+String(m).padStart(2,"0"):"")+(h<12?" AM":" PM");
function slotMs(d,h){const g=Date.UTC(+d.slice(0,4),d.slice(5,7)-1,+d.slice(8,10),h);let t=g-zoneOff(g,G.tz);return g-zoneOff(t,G.tz)}
function mine_(d,h){const z=inZone(slotMs(d,h),myTz);return{day:z.day,h:z.h,m:z.m,shift:z.day>d?1:z.day<d?-1:0}}
function myLong(d,h){const z=mine_(d,h);return fmt(z.day,{weekday:"short"})+" "+hm(z.h,z.m)}
let DIFF=false;const tzView=()=>localStorage.tzView||"mine";
const hs=h=>h===24?"12a":(h%12||12)+(h<12?"a":"p");
function toast(t){const e=$("#toast");e.textContent=t;e.classList.add("on");clearTimeout(e._t);e._t=setTimeout(()=>e.classList.remove("on"),2200)}
async function call(path,body){const r=await fetch(path,body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{cache:"no-store"});const j=await r.json().catch(()=>({error:"Server error "+r.status}));if(!r.ok)throw new Error(j.error||r.status);return j}
const store={get(){try{return JSON.parse(localStorage.huddle||"{}")}catch{return{}}},set(v){localStorage.huddle=JSON.stringify(v)}};
function mine(code){return store.get()[code]||{}}
function remember(code,patch){const s=store.get();s[code]=Object.assign(s[code]||{},patch,{seen:Date.now()});store.set(s)}
function forget(code){const s=store.get();delete s[code];store.set(s)}

// dates are plain YYYY-MM-DD strings handled in UTC so they never shift
const D=s=>new Date(s+"T00:00:00Z");const iso=d=>d.toISOString().slice(0,10);
const addDays=(s,n)=>{const d=D(s);d.setUTCDate(d.getUTCDate()+n);return iso(d)};
const fmt=(s,o)=>D(s).toLocaleDateString("en-US",Object.assign({timeZone:"UTC"},o));
function todayIn(tz){const p={};new Intl.DateTimeFormat("en-US",{timeZone:tz,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",hour12:false}).formatToParts(new Date()).forEach(x=>p[x.type]=x.value);return{day:p.year+"-"+p.month+"-"+p.day,key:p.year+"-"+p.month+"-"+p.day+"T"+String(+p.hour%24).padStart(2,"0")}}
const myTz=Intl.DateTimeFormat().resolvedOptions().timeZone||"America/New_York";
function tzName(tz){try{return new Intl.DateTimeFormat("en-US",{timeZone:tz,timeZoneName:"long"}).formatToParts(new Date()).find(x=>x.type==="timeZoneName").value}catch{return tz}}
const ZONES=["America/New_York","America/Chicago","America/Denver","America/Phoenix","America/Los_Angeles","America/Anchorage","Pacific/Honolulu","America/Puerto_Rico","America/Halifax","Europe/London","Europe/Paris","Europe/Berlin","Asia/Kolkata","Asia/Tokyo","Australia/Sydney","UTC"];
function fillTimes(f,t,z,tz,a,b){$(f).innerHTML=[...Array(24).keys()].map(h=>'<option value="'+h+'"'+(h===a?" selected":"")+">"+hl(h)+"</option>").join("");
$(t).innerHTML=[...Array(24).keys()].map(h=>h+1).map(h=>'<option value="'+h+'"'+(h===b?" selected":"")+">"+hl(h)+"</option>").join("");
$(z).innerHTML=[...new Set([tz,...ZONES])].map(x=>'<option value="'+esc(x)+'"'+(x===tz?" selected":"")+">"+esc(tzName(x)+" ("+x.replace(/_/g," ")+")")+"</option>").join("")}

/* ---------- front page ---------- */
function showHome(err){document.title="${BRAND}: find a time that works for everyone";$("#home").classList.remove("hide");$("#group").classList.add("hide");$("#hdr").innerHTML="";
const t=todayIn(myTz).day;$("#nstart").value=t;$("#nend").value=addDays(t,6);MON="";mtapped=false;drawMonth();fillTimes("#nfrom","#nto","#ntz",myTz,8,22);
if(err)$("#jerr").textContent=err;
const s=store.get(),codes=Object.keys(s).sort((a,b)=>(s[b].seen||0)-(s[a].seen||0)).slice(0,8);
$("#recent").classList.toggle("hide",!codes.length);$("#recentlist").innerHTML=codes.map(c=>'<button type="button" data-c="'+c+'">'+esc(s[c].title||pretty(c))+' <span class="mut">'+pretty(c)+"</span></button>").join("")}
$("#recentlist").onclick=e=>{const b=e.target.closest("button");if(b)go(b.dataset.c)};
$("#jcode").addEventListener("input",e=>{const v=norm(e.target.value);const badc=v.split("").filter(c=>!ALPHA.includes(c));
$("#jerr").textContent=badc.length?(badc.some(c=>"O0IL1".includes(c))?"Codes never use O, 0, I, 1 or L. Check the letter or number again.":"Codes only use letters and the numbers 2 to 9."):"";e.target.value=v.slice(0,4)});
$("#joinform").onsubmit=async e=>{e.preventDefault();const c=norm($("#jcode").value);if(!/^[2-9A-HJKMNP-Z]{4}$/.test(c)){$("#jerr").textContent="Codes are 4 characters: letters and the numbers 2 to 9.";return}
$("#jbtn").disabled=true;try{await call("/api/groups/"+c);go(c)}catch(x){$("#jerr").textContent=x.message}$("#jbtn").disabled=false};
$("#quick").onclick=e=>{const b=e.target.closest("button");if(!b)return;const s=$("#nstart").value||todayIn(myTz).day;$("#nstart").value=s;$("#nend").value=addDays(s,+b.dataset.d-1);mtapped=false;MON=s.slice(0,7)+"-01";drawMonth()};
/* month calendar for picking the date range */
let MON="",mdrag=null,mtapped=false;
function setRange(a,b){if(b<a)[a,b]=[b,a];const max=addDays(a,${MAX_DAYS}-1);if(b>max)b=max;$("#nstart").value=a;$("#nend").value=b;drawMonth()}
function drawMonth(){const s=$("#nstart").value,e=$("#nend").value,today=todayIn(myTz).day;if(!MON)MON=(s||today).slice(0,7)+"-01";
$("#mtitle").textContent=fmt(MON,{month:"long",year:"numeric"});$("#mprev").disabled=MON<=today.slice(0,7)+"-01";
let h=["S","M","T","W","T","F","S"].map(x=>'<div class="wd">'+x+"</div>").join("");const first=D(MON).getUTCDay();for(let i=0;i<first;i++)h+="<div></div>";
for(let d=MON;d.slice(0,7)===MON.slice(0,7);d=addDays(d,1)){const c=(d<today?"past":"")+(s&&d>=s&&d<=e?" sel":"")+(d===s||d===e?" edge":"")+(d===today?" today":"");h+='<div class="'+c+'" data-d="'+d+'">'+(+d.slice(8))+"</div>"}
$("#mgrid").innerHTML=h;const n=s&&e?Math.round((D(e)-D(s))/864e5)+1:0;$("#rlabel").textContent=n?(n===1?fmt(s,{weekday:"short",month:"short",day:"numeric"}):fmt(s,{month:"short",day:"numeric"})+" to "+fmt(e,{month:"short",day:"numeric"})+" ("+n+" days)"):""}
const mday=el=>{const c=el&&el.closest&&el.closest("#mgrid [data-d]");return c&&!c.classList.contains("past")?c.dataset.d:null};
$("#mgrid").addEventListener("pointerdown",ev=>{const d=mday(ev.target);if(!d)return;ev.preventDefault();const s=$("#nstart").value;
if(mtapped&&s&&d>s){mtapped=false;setRange(s,d);return}mdrag={a:d,moved:false};setRange(d,d)});
addEventListener("pointermove",ev=>{if(!mdrag)return;const d=mday(document.elementFromPoint(ev.clientX,ev.clientY));if(d&&d!==$("#nend").value){mdrag.moved=d!==mdrag.a;setRange(mdrag.a,d)}});
addEventListener("pointerup",()=>{if(!mdrag)return;mtapped=!mdrag.moved;mdrag=null});
$("#mprev").onclick=()=>{const d=D(MON);d.setUTCMonth(d.getUTCMonth()-1);MON=iso(d);drawMonth()};
$("#mnext").onclick=()=>{const d=D(MON);d.setUTCMonth(d.getUTCMonth()+1);MON=iso(d);drawMonth()};
$("#newform").onsubmit=async e=>{e.preventDefault();$("#nerr").textContent="";$("#nbtn").disabled=true;
try{const j=await call("/api/groups",{title:$("#ntitle").value,name:$("#nname").value,start:$("#nstart").value,end:$("#nend").value,from:+$("#nfrom").value,to:+$("#nto").value,tz:$("#ntz").value,myTz});
remember(j.code,{id:j.id,admin:j.admin,title:j.group.title});localStorage.lastName=$("#nname").value;G=j.group;go(j.code,true)}catch(x){$("#nerr").textContent=x.message}$("#nbtn").disabled=false};

/* ---------- group page ---------- */
let G=null,CODE="",ME="",page0=0,drag=null,poll=null,fresh=false;
const PER=()=>innerWidth<420?5:7;
function go(code,isNew){history.pushState({},"","/"+code);fresh=!!isNew;route()}
window.onpopstate=route;
function days(){const n=Math.round((D(G.end)-D(G.start))/864e5)+1;return[...Array(n).keys()].map(i=>addDays(G.start,i))}
const key=(d,h)=>d+"T"+String(h).padStart(2,"0");
function initials(){const m={},used={};G.members.forEach(x=>{const w=x.name.trim().split(/\\s+/);let i=(w[0][0]+(w[1]?w[1][0]:"")).toUpperCase();if(!w[1])i=w[0][0].toUpperCase();if(used[i])i=(x.name.replace(/\\s/g,"").slice(0,2)).toUpperCase();if(used[i])i=i[0]+(Object.keys(used).length+1);used[i]=1;m[x.id]=i});return m}
let INI={};
const short=n=>{const w=String(n).trim().split(/\s+/);return w[0]+(w[1]?" "+w[1][0].toUpperCase()+".":"")};
const cellNames=b=>(b.length>3?b.slice(0,2):b).map(m=>"<i>"+esc(short(m.name))+"</i>").join("")+(b.length>3?'<i class="more">+'+(b.length-2)+" more</i>":"");
function busyAt(k){return G.members.filter(m=>(G.busy[m.id]||[]).includes(k))}
async function route(){clearInterval(poll);const c=norm(location.pathname.slice(1));
if(!/^[2-9A-HJKMNP-Z]{4}$/.test(c)){showHome();return}
CODE=c;ME=mine(c).id||"";$("#home").classList.add("hide");$("#group").classList.remove("hide");$("#hdr").innerHTML='<a href="/" class="small">Home</a>';
try{G=await call("/api/groups/"+c)}catch(x){history.replaceState({},"","/");showHome(x.message);return}
if(ME&&!G.members.some(m=>m.id===ME)){ME="";remember(c,{id:""})}
remember(c,{title:G.title});const t=todayIn(G.tz).day,ds=days(),i=Math.max(0,ds.indexOf(t));page0=t>G.end?Math.max(0,ds.length-PER()):i-(i%PER());
draw();if(fresh){fresh=false;toast("Group made. Share the code "+pretty(c))}
poll=setInterval(refresh,20000)}
async function refresh(){if(drag||document.hidden)return;try{G=await call("/api/groups/"+CODE);draw()}catch(e){}}
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&G)refresh()});
function draw(){INI=initials();DIFF=!sameZone(myTz,G.tz);$("#tzbar").classList.toggle("hide",!DIFF);$("#tzmine").textContent="Your time ("+tzShort(myTz)+")";$("#tzgroup").textContent="Group time ("+tzShort(G.tz)+")";$("#tzmine").classList.toggle("on",tzView()==="mine");$("#tzgroup").classList.toggle("on",tzView()!=="mine");document.title=G.title+" · ${BRAND}";$("#gtitle").textContent=G.title;$("#gcode").textContent=pretty(G.code);
const span=G.start===G.end?fmt(G.start,{weekday:"short",month:"short",day:"numeric"}):fmt(G.start,{month:"short",day:"numeric"})+" to "+fmt(G.end,{month:"short",day:"numeric",year:"numeric"});
$("#gsub").textContent=span+", "+hl(G.from)+" to "+hl(G.to)+", "+tzName(G.tz)+(DIFF?". You are on "+tzName(myTz)+".":"");
$("#joinbox").classList.toggle("hide",!!ME);$("#mename").value=ME?"":(localStorage.lastName||"");
$("#pickme").innerHTML=G.members.map(m=>'<button type="button" data-id="'+m.id+'">'+esc(m.name)+"</button>").join("");
$("#settingsbtn").classList.toggle("hide",!mine(CODE).admin);$("#clearme").classList.toggle("hide",!ME);$("#switchme").classList.toggle("hide",!ME);
$("#people").innerHTML=G.members.map(m=>{const n=(G.busy[m.id]||[]).length;return'<span class="'+(n?"":"no ")+(m.id===ME?"me":"")+'" title="'+(n?"Has marked busy times":"Has not marked any busy times yet")+'"><em>'+esc(INI[m.id])+"</em>"+esc(m.name)+(m.id===ME?" (you)":"")+(m.tz&&!sameZone(m.tz,G.tz)?' <span class="mut">'+esc(tzShort(m.tz))+"</span>":"")+(n?"":" · not filled in")+"</span>"}).join("")||'<span class="mut small">Nobody yet</span>';
drawCal();drawBest()}
function drawCal(){const ds=days(),per=PER(),now=todayIn(G.tz),show=ds.slice(page0,page0+per),mineS=new Set(G.busy[ME]||[]);
$("#prev").disabled=page0<=0;$("#next").disabled=page0+per>=ds.length;$("#prev").style.visibility=$("#next").style.visibility=ds.length>per?"visible":"hidden";
$("#range").textContent=show.length>1?fmt(show[0],{month:"short",day:"numeric"})+" to "+fmt(show[show.length-1],{month:"short",day:"numeric"}):fmt(show[0],{weekday:"long",month:"short",day:"numeric"});
const cal=$("#cal");cal.style.gridTemplateColumns=(DIFF?"54px":"44px")+" repeat("+show.length+",minmax(0,1fr))";
let h="<div></div>";show.forEach(d=>{h+='<div class="dh'+(d<now.day?" past":"")+'" data-day="'+d+'" title="Block or clear the whole day">'+fmt(d,{weekday:"short"})+"<b>"+fmt(d,{day:"numeric"})+"</b></div>"});
for(let hr=G.from;hr<G.to;hr++){if(DIFF){const L=mine_(show[0],hr),mine=hm(L.h,L.m,1),grp=hs(hr),sh=L.shift?'<small class="sh">'+(L.shift>0?"next day":"day before")+"</small>":"";h+='<div class="hl dual" title="Your time '+hm(L.h,L.m)+", group time "+hl(hr)+'">'+(tzView()==="mine"?"<b>"+mine+"</b><small>"+grp+"</small>"+sh:"<b>"+grp+"</b><small>"+mine+"</small>"+sh)+"</div>"}else h+='<div class="hl">'+hs(hr)+"</div>";show.forEach(d=>{const k=key(d,hr),b=busyAt(k),past=k<now.key;
h+='<div class="c'+(b.length?" some":"")+(b.length>3?" many":"")+(mineS.has(k)?" mine":"")+(past?" past":"")+'" data-k="'+k+'" data-n="'+b.length+'" title="'+esc(fmt(d,{weekday:"long",month:"short",day:"numeric"})+", "+hl(hr)+(DIFF?" (your time "+myLong(d,hr)+")":"")+": "+(b.length?"busy: "+b.map(m=>m.name).join(", "):"everyone free"))+'">'+cellNames(b)+"</div>"})}
cal.innerHTML=h}
function drawBest(){const now=todayIn(G.tz),ms=G.members,filled=ms.filter(m=>(G.busy[m.id]||[]).length),wait=ms.filter(m=>!(G.busy[m.id]||[]).length);
$("#bestnote").textContent=!ms.length?"":wait.length?"(waiting on "+wait.map(m=>m.name).join(", ")+")":"";
if(!filled.length){$("#best").innerHTML='<span class="mut small" style="background:none;border:0;padding:0">These show up once people start marking busy times.</span>';return}
const slots=[];days().forEach(d=>{for(let hr=G.from;hr<G.to;hr++){const k=key(d,hr);if(k>=now.key)slots.push({d,hr,n:busyAt(k).length})}});
const runs=n=>{const r=[];slots.filter(s=>s.n===n).forEach(s=>{const l=r[r.length-1];if(l&&l.d===s.d&&l.e===s.hr)l.e++;else r.push({d:s.d,s:s.hr,e:s.hr+1,n})});return r};
let out=runs(0),part=false;if(!out.length&&ms.length>2){const lo=Math.min(...slots.map(s=>s.n));out=runs(lo);part=true}
const top=out.sort((a,b)=>(b.e-b.s)-(a.e-a.s)||a.d.localeCompare(b.d)||a.s-b.s).slice(0,6).sort((a,b)=>a.d.localeCompare(b.d)||a.s-b.s);
const lab=r=>{const g=fmt(r.d,{weekday:"short",month:"short",day:"numeric"})+", "+hl(r.s)+" to "+hl(r.e);if(!DIFF)return g;const a=mine_(r.d,r.s),z=mine_(r.d,r.e-1),y=fmt(a.day,{weekday:"short",month:"short",day:"numeric"})+", "+hm(a.h,a.m)+" to "+hm((z.h+1)%24,z.m)+" "+tzShort(myTz);return tzView()==="mine"?y+'<small class="mut"> · '+hl(r.s)+" to "+hl(r.e)+" "+tzShort(G.tz)+"</small>":g+" "+tzShort(G.tz)+'<small class="mut"> · '+y+"</small>"};
$("#best").innerHTML=top.length?(part?'<span class="mut small" style="background:none;border:0;padding:0;width:100%">No time works for everyone. These have the fewest people busy ('+top[0].n+"):</span>":"")+top.map(r=>'<span class="'+(part?"part":"")+'">'+lab(r)+"</span>").join(""):'<span class="none">No shared free time yet</span>'}

function paint(el){const k=el.dataset.k;if(!k||el.classList.contains("past")||drag.seen.has(k))return;drag.seen.add(k);const L=G.busy[ME]=G.busy[ME]||[];const i=L.indexOf(k);
if(drag.add&&i<0)L.push(k);if(!drag.add&&i>=0)L.splice(i,1);el.classList.toggle("mine",drag.add);const b=busyAt(k);el.classList.toggle("some",b.length>0);el.classList.toggle("many",b.length>3);el.dataset.n=b.length;el.innerHTML=cellNames(b)}
function needMe(){if(ME)return true;$("#joinbox").classList.remove("hide");$("#joinbox").scrollIntoView({behavior:"smooth",block:"center"});$("#mename").focus();toast("Add your name first");return false}
let saving=Promise.resolve();
function save(add,remove,clear){$("#msg").textContent="Saving...";saving=saving.then(async()=>{try{G=await call("/api/groups/"+CODE+"/busy",{id:ME,add,remove,clear});$("#msg").textContent="Saved"}catch(e){$("#msg").textContent="Not saved: "+e.message}if(!drag)draw()})}
const calEl=$("#cal");
calEl.addEventListener("pointerdown",e=>{const day=e.target.closest(".dh");if(day){if(day.classList.contains("past")||!needMe())return;const now=todayIn(G.tz).key,ks=[];for(let hr=G.from;hr<G.to;hr++){const k=key(day.dataset.day,hr);if(k>=now)ks.push(k)}
const L=G.busy[ME]||[],all=ks.every(k=>L.includes(k));G.busy[ME]=all?L.filter(k=>!ks.includes(k)):[...new Set(L.concat(ks))];draw();save(all?[]:ks,all?ks:[]);return}
const c=e.target.closest(".c");if(!c||c.classList.contains("past"))return;if(!needMe())return;e.preventDefault();drag={add:!(G.busy[ME]||[]).includes(c.dataset.k),seen:new Set()};paint(c)});
addEventListener("pointermove",e=>{if(!drag)return;const el=document.elementFromPoint(e.clientX,e.clientY);const c=el&&el.closest&&el.closest(".c");if(c&&calEl.contains(c))paint(c)});
addEventListener("pointerup",()=>{if(!drag)return;const ks=[...drag.seen],add=drag.add;drag=null;if(ks.length)save(add?ks:[],add?[]:ks);else draw()});
addEventListener("pointercancel",()=>{if(drag){const ks=[...drag.seen],add=drag.add;drag=null;if(ks.length)save(add?ks:[],add?[]:ks)}});
$("#prev").onclick=()=>{page0=Math.max(0,page0-PER());drawCal()};$("#next").onclick=()=>{page0=Math.min(days().length-1,page0+PER());drawCal()};
let lastPer=PER();addEventListener("resize",()=>{if(G&&PER()!==lastPer){lastPer=PER();page0=page0-(page0%lastPer);drawCal()}});
$("#pickme").onclick=e=>{const b=e.target.closest("button");if(!b)return;ME=b.dataset.id;remember(CODE,{id:ME});draw();toast("Welcome back, "+G.members.find(m=>m.id===ME).name)};
$("#meform").onsubmit=async e=>{e.preventDefault();$("#meerr").textContent="";try{const j=await call("/api/groups/"+CODE+"/join",{name:$("#mename").value,tz:myTz});ME=j.id;G=j.group;remember(CODE,{id:ME});localStorage.lastName=$("#mename").value;draw();toast("You are in. Now tap the hours you are busy.")}catch(x){$("#meerr").textContent=x.message}};
$("#switchme").onclick=()=>{ME="";remember(CODE,{id:""});draw();$("#joinbox").scrollIntoView({behavior:"smooth",block:"center"})};
$("#clearme").onclick=()=>{if(!confirm("Clear all of your busy times in this group?"))return;G.busy[ME]=[];draw();save([],[],true)};
$("#share").onclick=async()=>{const url=location.origin+"/"+CODE,text="Mark when you are busy for "+G.title+". Go to "+location.host+" and use code "+pretty(CODE)+", or open "+url;
if(navigator.share){try{await navigator.share({title:G.title,text,url});return}catch(e){if(e.name==="AbortError")return}}
try{await navigator.clipboard.writeText(text);toast("Invite copied. Paste it in a text or chat.")}catch{prompt("Copy this invite",text)}};

/* ---------- settings (only for the person who made the group) ---------- */
$("#settingsbtn").onclick=()=>{$("#stitle").value=G.title;$("#sstart").value=G.start;$("#send").value=G.end;fillTimes("#sfrom","#sto","#stz",G.tz,G.from,G.to);$("#serr").textContent="";drawSMembers();$("#settings").showModal()};
function drawSMembers(){$("#smembers").innerHTML=G.members.map(m=>'<button type="button" data-id="'+m.id+'" title="Remove from the group">'+esc(m.name)+" &#10005;</button>").join("")||'<span class="mut small">Nobody yet</span>'}
$("#smembers").onclick=async e=>{const b=e.target.closest("button");if(!b)return;const m=G.members.find(x=>x.id===b.dataset.id);if(!confirm("Remove "+m.name+" and their busy times?"))return;
try{G=await call("/api/groups/"+CODE+"/leave",{admin:mine(CODE).admin,target:m.id});if(m.id===ME){ME="";remember(CODE,{id:""})}drawSMembers();draw()}catch(x){$("#serr").textContent=x.message}};
$("#sclose").onclick=()=>$("#settings").close();
$("#ssave").onclick=async()=>{try{G=await call("/api/groups/"+CODE+"/settings",{admin:mine(CODE).admin,title:$("#stitle").value,start:$("#sstart").value,end:$("#send").value,from:+$("#sfrom").value,to:+$("#sto").value,tz:$("#stz").value});remember(CODE,{title:G.title});page0=0;$("#settings").close();draw();toast("Saved")}catch(x){$("#serr").textContent=x.message}};
$("#sdelete").onclick=async()=>{if(!confirm("Delete "+G.title+" for everyone? This cannot be undone."))return;try{await call("/api/groups/"+CODE+"/delete",{admin:mine(CODE).admin});forget(CODE);history.pushState({},"","/");$("#settings").close();route();toast("Group deleted")}catch(x){$("#serr").textContent=x.message}};
if(/iPhone|iPad|iPod/.test(navigator.userAgent)&&!navigator.standalone&&!localStorage.tipHidden)$("#iostip").classList.remove("hide");
$("#iostipx").onclick=()=>{localStorage.tipHidden=1;$("#iostip").classList.add("hide")};
$("#tzbar").onclick=e=>{const b=e.target.closest("button");if(!b)return;localStorage.tzView=b.dataset.v;draw()};
route();
</script></body></html>`;
