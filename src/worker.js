// Group 1 hub for IT100-46 final project. Cloudflare Worker.
// Binding: HUB (KV namespace). Everything is served at the root, no sign in.

const MEMBERS = ["Brad", "Zekeo", "Corey", "Semone", "Vishnu"];
const DUE = "2026-12-11T17:00:00-05:00";
const MB = 1024 * 1024;
const CHUNK = 20 * MB; // each KV value must stay under 25 MB
const MAX_FILE = 900 * MB; // free KV plan holds 1 GB in total
const QUOTA = 950 * MB;

const DEFAULT_TASKS = [
  ["Agree on the business at the first meeting", "Brad"],
  ["Coordinate the group in Blackboard (save message screenshots)", "Brad"],
  ["Write the business overview: services, locations, staff roles", "Brad"],
  ["Research desktops, laptops and operating systems", "Zekeo"],
  ["Research productivity tools and business specific software", "Corey"],
  ["Research security software and internet service per location", "Semone"],
  ["Compare tablets and smartphones", "Vishnu"],
  ["Share research with the group (by Dec 4)", ""],
  ["Assemble the Excel workbook with cost charts", "Zekeo"],
  ["Assemble the Word report with title and citations pages", "Brad"],
  ["Assemble the PowerPoint with final recommendations", "Vishnu"],
  ["Combine drafts (by Dec 7)", ""],
  ["Schedule and host the recording (by Dec 9)", "Semone"],
  ["Submit Word, Excel, PowerPoint and recording to the Dropbox (Dec 11, 5 PM ET)", "Brad"],
  ["Everyone sends the contribution spreadsheet in Blackboard Messages", ""],
].map(([t, o], i) => ({ id: "t" + i, text: t, owner: o, done: false }));

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    if (url.hostname.startsWith("www.")) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.toString(), 301);
    }
    if (p === "/team") return Response.redirect(url.origin + "/", 301);
    if (p === "/") return html(hubPage());
    if (p === "/api/files" && req.method === "GET") return listFiles(env);
    if (p === "/api/files" && req.method === "POST") return upload(req, env);
    let m = p.match(/^\/files\/([a-z0-9]+)$/);
    if (m && req.method === "GET") return download(env, m[1], url.searchParams.has("view"));
    if (m && req.method === "DELETE") return removeFile(env, m[1]);
    if (p === "/api/up/start" && req.method === "POST") return upStart(req, env);
    let u = p.match(/^\/api\/up\/([a-z0-9]+)\/(\d{1,3})$/);
    if (u && req.method === "PUT") { await env.HUB.put(`chunk:${u[1]}:${u[2]}`, req.body); return json({ ok: true }); }
    u = p.match(/^\/api\/up\/([a-z0-9]+)\/done$/);
    if (u && req.method === "POST") return upDone(req, env, u[1]);
    if (p === "/api/board" && req.method === "GET") return json(await board(env));
    if (p === "/api/signal" && req.method === "GET") return json((await env.HUB.get("signal", { type: "json" })) || { text: "", updated: 0 });
    if (p === "/api/signal" && req.method === "POST") {
      const o = await req.json();
      if (o.by !== "Brad") return json({ error: "Only Brad updates the archive" }, 403);
      const v = { text: String(o.text || "").slice(0, 2000000), updated: Date.now(), by: "Brad" };
      await env.HUB.put("signal", JSON.stringify(v));
      return json(v);
    }
    if (p === "/api/zoom" && req.method === "GET") return json((await env.HUB.get("zoom", { type: "json" })) || { url: "" });
    if (p === "/api/zoom" && req.method === "POST") {
      const o = await req.json();
      if (!MEMBERS.includes(o.by)) return json({ error: "Pick your name first" }, 400);
      const url = String(o.url || "").trim();
      if (url && !/^https:\/\/([a-z0-9-]+\.)*zoom\.(us|com)\//i.test(url)) return json({ error: "That does not look like a Zoom link" }, 400);
      const v = { url: url.slice(0, 500), by: o.by, at: Date.now() };
      await env.HUB.put("zoom", JSON.stringify(v));
      return json(v);
    }
    if (p === "/api/cal" && req.method === "GET") return json((await env.HUB.get("cal", { type: "json" })) || {});
    if (p === "/api/cal" && req.method === "POST") {
      const o = await req.json();
      if (!MEMBERS.includes(o.by)) return json({ error: "Pick your name first" }, 400);
      const ok = (k) => typeof k === "string" && /^2026-12-(0[3-9]|1[01])T([01][0-9]|2[0-3])$/.test(k);
      const c = (await env.HUB.get("cal", { type: "json" })) || {};
      const set = new Set(c[o.by] || []);
      for (const k of (o.add || []).filter(ok)) set.add(k);
      for (const k of (o.remove || []).filter(ok)) set.delete(k);
      if (o.clear) set.clear();
      c[o.by] = [...set].sort();
      await env.HUB.put("cal", JSON.stringify(c));
      return json(c);
    }
    if (p === "/api/board" && req.method === "POST") return saveBoard(req, env);
    return new Response("Not found", { status: 404 });
  },
};

async function allFiles(env) {
  const out = [];
  let cursor;
  do {
    const r = await env.HUB.list({ prefix: "file:", cursor });
    for (const k of r.keys) out.push({ id: k.name.slice(5), ...(k.metadata || {}) });
    cursor = r.list_complete ? null : r.cursor;
  } while (cursor);
  out.sort((a, b) => (b.at || 0) - (a.at || 0));
  return out;
}
async function listFiles(env) {
  const f = await allFiles(env);
  return json({ files: f, used: f.reduce((t, x) => t + (x.size || 0), 0), quota: QUOTA, max: MAX_FILE });
}
function cleanMeta(o) {
  return {
    name: String(o.name || "file").slice(0, 180),
    size: Math.max(0, Number(o.size) || 0),
    type: String(o.type || "application/octet-stream").slice(0, 100),
    by: String(o.by || "").slice(0, 60),
    tag: String(o.tag || "").slice(0, 40),
    note: String(o.note || "").slice(0, 200),
  };
}
async function upStart(req, env) {
  const meta = cleanMeta(await req.json());
  if (meta.size > MAX_FILE) return json({ error: "Files must be under 900 MB" }, 413);
  const used = (await allFiles(env)).reduce((t, x) => t + (x.size || 0), 0);
  if (used + meta.size > QUOTA) return json({ error: "Not enough space left. Delete old files first." }, 413);
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  return json({ id, chunk: CHUNK });
}
async function upDone(req, env, id) {
  const o = await req.json();
  const meta = { ...cleanMeta(o), chunks: Math.min(999, Math.max(1, Number(o.chunks) || 1)), at: Date.now() };
  await env.HUB.put("file:" + id, "", { metadata: meta });
  return json({ ok: true, id, ...meta });
}
async function removeFile(env, id) {
  const r = await env.HUB.getWithMetadata("file:" + id);
  const n = (r.metadata && r.metadata.chunks) || 0;
  for (let i = 0; i < n; i++) await env.HUB.delete(`chunk:${id}:${i}`);
  await env.HUB.delete("file:" + id);
  return json({ ok: true });
}
async function upload(req, env) {
  const f = await req.formData();
  const file = f.get("file");
  if (!file || typeof file === "string") return json({ error: "No file" }, 400);
  if (file.size > 24 * MB) return json({ error: "Files must be under 24 MB" }, 413);
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const meta = {
    name: String(file.name).slice(0, 180),
    size: file.size,
    type: file.type || "application/octet-stream",
    by: String(f.get("by") || "").slice(0, 60),
    tag: String(f.get("tag") || "").slice(0, 40),
    note: String(f.get("note") || "").slice(0, 200),
    at: Date.now(),
  };
  await env.HUB.put("file:" + id, await file.arrayBuffer(), { metadata: meta });
  return json({ ok: true, id, ...meta });
}
async function download(env, id, view) {
  const r = await env.HUB.getWithMetadata("file:" + id, { type: "stream" });
  if (r.value === null) return new Response("Not found", { status: 404 });
  const m = r.metadata || {};
  let body = r.value;
  if (m.chunks) {
    let i = 0, reader = null;
    body = new ReadableStream({
      async pull(c) {
        for (;;) {
          if (!reader) {
            if (i >= m.chunks) return c.close();
            const s = await env.HUB.get(`chunk:${id}:${i++}`, { type: "stream" });
            if (!s) return c.error(new Error("missing part"));
            reader = s.getReader();
          }
          const x = await reader.read();
          if (x.done) { reader = null; continue; }
          return c.enqueue(x.value);
        }
      },
    });
  }
  const safe = (m.name || "file").replace(/[^\w.\- ()]/g, "_");
  const inline = view && /^(application\/pdf|image\/|text\/plain)/.test(m.type || "");
  return new Response(body, {
    headers: {
      ...(m.size ? { "Content-Length": String(m.size) } : {}),
      "Content-Type": m.type || "application/octet-stream",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${safe}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
async function board(env) {
  const b = await env.HUB.get("board", { type: "json" });
  const out = b || { business: "", tasks: DEFAULT_TASKS, posts: [] };
  if (!out.poll) out.poll = { options: [{ id: "o1", text: "1 location dry cleaner" }, { id: "o2", text: "3 location dry cleaner" }], votes: {} };
  return out;
}
async function saveBoard(req, env) {
  const op = await req.json();
  const b = await board(env);
  if (op.kind === "business") b.business = String(op.value || "").slice(0, 2000);
  const voter = String(op.by || "").slice(0, 60);
  if (op.kind === "addOption" && voter && op.text) {
    const text = String(op.text).trim().slice(0, 120);
    let o = b.poll.options.find((x) => x.text.toLowerCase() === text.toLowerCase());
    if (!o && b.poll.options.length < 20) { o = { id: "o" + Date.now().toString(36), text, by: voter }; b.poll.options.push(o); }
    if (o) b.poll.votes[voter] = o.id;
  }
  if (op.kind === "vote" && voter && b.poll.options.some((x) => x.id === op.option)) b.poll.votes[voter] = op.option;
  if (op.kind === "unvote" && voter) delete b.poll.votes[voter];
  if (op.kind === "delOption") { b.poll.options = b.poll.options.filter((x) => x.id !== op.id); for (const k in b.poll.votes) if (b.poll.votes[k] === op.id) delete b.poll.votes[k]; }
  if (op.kind === "review" && voter && MEMBERS.includes(voter) && (op.field === "r" || op.field === "a") && /^[a-z0-9]+$/.test(String(op.id || ""))) {
    b.reviews = b.reviews || {};
    const f = (b.reviews[op.id] = b.reviews[op.id] || {});
    const m = (f[voter] = f[voter] || {});
    m[op.field] = !!op.value;
  }
  if (op.kind === "task") {
    const t = b.tasks.find((x) => x.id === op.id);
    if (t) { if ("owner" in op) t.owner = String(op.owner).slice(0, 60); if ("done" in op) t.done = !!op.done; }
  }
  if (op.kind === "addTask" && op.text) b.tasks.push({ id: "t" + Date.now().toString(36), text: String(op.text).slice(0, 200), owner: "", done: false });
  if (op.kind === "delTask") b.tasks = b.tasks.filter((x) => x.id !== op.id);
  if (op.kind === "post" && op.text) {
    b.posts.unshift({ by: String(op.by || "").slice(0, 60), text: String(op.text).slice(0, 1500), at: Date.now() });
    b.posts = b.posts.slice(0, 100);
  }
  if (op.kind === "react" && voter && MEMBERS.includes(voter) && ["up", "down", "smile", "bang", "q"].includes(op.emoji)) {
    const p = b.posts.find((x) => x.at === op.at);
    if (p) {
      p.reacts = p.reacts || {};
      const list = (p.reacts[op.emoji] = p.reacts[op.emoji] || []);
      const i = list.indexOf(voter);
      if (i >= 0) list.splice(i, 1); else list.push(voter);
    }
  }
  await env.HUB.put("board", JSON.stringify(b));
  return json(b);
}

const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const html = (s) => new Response(s, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin" } });

const CSS = `
/* Hallmark · shape: app screen · genre: modern-minimal · theme: Cobalt (deal 1/3, seed class-group-project-hub-5855·851966c9·2026-12-04·r0) · redesign: restyle
 * nav: kept (title bar with name picker) · signature: kept (the availability calendar) · states: empty, loading, uploading, busy, past, voted, reviewed
 * axes: light/grotesk-sans/cool · posture: restrained · contrast: pass · v2.0.0 */
/* Hallmark · pre-emit critique: P2 H2 E2 S2 R2 V2 · weakest: R, the layout is kept, so only the system changed; the Signal panel and calendar keep their places */
:root{color-scheme:light;
--space-3xs:2px;--space-2xs:4px;--space-xs:8px;--space-sm:12px;--space-md:16px;--space-lg:24px;--space-xl:40px;
--text-xs:.75rem;--text-sm:.875rem;--text-md:1rem;--text-lg:1.2rem;--text-xl:1.44rem;--text-2xl:1.728rem;
--ease-out:cubic-bezier(.16,1,.3,1);--dur-micro:120ms;
--color-paper:oklch(98.6% .005 250);--color-paper-2:oklch(96.2% .008 252);--color-paper-3:oklch(93% .011 252);
--color-ink:oklch(21% .028 262);--color-ink-2:oklch(36% .022 260);--color-muted:oklch(50% .018 258);--color-faint:oklch(68% .014 256);
--color-rule:oklch(90% .009 252);--color-rule-2:oklch(83% .012 252);
--color-graphite:oklch(21% .024 262);--color-graphite-ink:oklch(93% .010 250);
--color-accent:oklch(52% .19 258);--color-accent-wash:oklch(95% .028 256);--color-accent-ink:oklch(98.6% .005 250);--color-accent-edge:oklch(39% .16 260);--color-focus:oklch(52% .19 258);
--color-key-face:oklch(99.4% .003 250);--color-key-edge:oklch(80% .016 254);
--color-success:oklch(50% .12 150);--color-free:oklch(93% .05 150);--color-free-edge:oklch(80% .08 150);
--color-busy:oklch(86% .07 22);--color-busy-edge:oklch(70% .13 22);--color-busy-ink:oklch(35% .12 22);
--color-warn:oklch(62% .14 70);--color-error:oklch(52% .19 27);--color-white:oklch(100% 0 0);
--m-brad:oklch(52% .19 258);--m-zekeo:oklch(62% .14 70);--m-corey:oklch(50% .12 150);--m-semone:oklch(58% .17 0);--m-vishnu:oklch(52% .16 300);
--font-display:"Familjen Grotesk",system-ui,sans-serif;--font-body:"IBM Plex Sans",system-ui,sans-serif;--font-mono:"JetBrains Mono",ui-monospace,monospace;
--radius-card:8px;--radius-input:6px;--cut-l:16px;
--shadow-card:0 1px 2px oklch(21% .028 262 / .06);
--shadow-key:0 3px 0 0 var(--color-key-edge),0 6px 8px -4px oklch(21% .028 262 / .28),inset 0 1px 0 oklch(100% 0 0 / .9);
--shadow-key-accent:0 3px 0 0 var(--color-accent-edge),0 6px 8px -4px oklch(30% .12 260 / .45),inset 0 1px 0 oklch(100% 0 0 / .22);
--shadow-key-press:inset 0 1px 2px oklch(21% .028 262 / .14);
--tracking-display:-.028em;
--bg:var(--color-paper-2);--card:var(--color-paper);--line:var(--color-rule);--ink:var(--color-ink);--mut:var(--color-muted);--acc:var(--color-accent);--ok:var(--color-success);--warn:var(--color-warn)}
*,*::before,*::after{box-sizing:border-box}
html,body{overflow-x:clip}
html{scrollbar-color:var(--color-muted) var(--color-paper-2)}body{caret-color:var(--color-accent);margin:0;font:400 var(--text-md)/1.55 var(--font-body);background:var(--color-paper-2);color:var(--color-ink);-webkit-font-smoothing:antialiased}
:focus-visible{outline:2px solid var(--color-focus);outline-offset:2px}
::selection{background:var(--color-accent-wash)}
a{color:var(--color-accent);text-decoration-color:var(--color-rule-2);text-underline-offset:.2em}a:hover{text-decoration-color:var(--color-accent)}
h1,h2,h3{font-family:var(--font-display);font-weight:600;letter-spacing:var(--tracking-display);line-height:1.1;text-wrap:balance;overflow-wrap:break-word;min-width:0;color:var(--color-ink)}
header{padding:var(--space-lg) 0 var(--space-md);border-bottom:1px solid var(--color-rule);background:var(--color-paper)}
.wrap{max-width:1500px;margin:0 auto;padding:0 var(--space-md)}h1{margin:0;font-size:var(--text-2xl)}h2{font-size:var(--text-lg);margin:0 0 var(--space-sm)}
.sub{color:var(--color-muted);margin-top:var(--space-2xs);max-width:70ch}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(380px,100%),1fr));gap:var(--space-md);margin:var(--space-lg) 0}
.card{background:var(--color-paper);border:1px solid var(--color-rule);border-radius:var(--radius-card);padding:var(--space-md) var(--space-md);box-shadow:var(--shadow-card);min-width:0}.wide{grid-column:1/-1}
@supports (corner-shape:bevel){.card{border-radius:var(--cut-l) 4px var(--cut-l) 4px;corner-shape:bevel round bevel round}}
.count{display:flex;gap:var(--space-sm);margin-top:var(--space-md);flex-wrap:wrap}.count div{background:var(--color-paper-2);border:1px solid var(--color-rule);border-radius:var(--radius-input);padding:var(--space-2xs) var(--space-sm);text-align:center}
.count b{display:block;font:600 var(--text-xl)/1.1 var(--font-display);font-variant-numeric:tabular-nums}.count span{font-variant-numeric:tabular-nums;color:var(--color-muted);font-size:var(--text-xs)}
ul.clean{list-style:none;margin:0;padding:0}ul.clean li{padding:var(--space-xs) 0;border-bottom:1px solid var(--color-rule);display:flex;gap:var(--space-xs);align-items:center}
ul.clean li:last-child{border:0}.done .tx{color:var(--color-muted);text-decoration:line-through}.tx{flex:1;min-width:0}
select,input,textarea,button{font:inherit;color:var(--color-ink);background:var(--color-white);border:1px solid var(--color-rule-2);border-radius:var(--radius-input);padding:var(--space-xs) var(--space-xs);min-height:40px}
input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--color-focus);outline-offset:1px}
input::placeholder,textarea::placeholder{color:var(--color-muted)}
input[type=checkbox]{min-height:0;accent-color:var(--color-accent)}
button{background:var(--color-accent);color:var(--color-accent-ink);border:1px solid var(--color-accent-edge);font:500 var(--text-sm)/1 var(--font-display);cursor:pointer;box-shadow:var(--shadow-key-accent);transition:transform var(--dur-micro) var(--ease-out),box-shadow var(--dur-micro) var(--ease-out);padding:0 var(--space-sm)}
button:hover{transform:translateY(-1px)}button:active{transform:translateY(3px);box-shadow:var(--shadow-key-press)}button:disabled{opacity:.5;cursor:not-allowed;transform:none}
button.ghost{background:var(--color-key-face);color:var(--color-ink);border:1px solid var(--color-rule-2);box-shadow:var(--shadow-key)}
textarea{width:100%;min-height:70px}.row{display:flex;gap:var(--space-xs);flex-wrap:wrap;margin-top:var(--space-xs)}.row>*{flex:1}
.drop{border:1px dashed var(--color-rule-2);border-radius:var(--radius-card);padding:var(--space-lg);text-align:center;color:var(--color-muted);cursor:pointer;background:var(--color-paper-2)}.drop.on{border-color:var(--color-accent);color:var(--color-ink);background:var(--color-accent-wash)}
table{width:100%;border-collapse:collapse}td,th{padding:var(--space-xs) var(--space-2xs);border-bottom:1px solid var(--color-rule);text-align:left;font-size:var(--text-sm)}th{color:var(--color-muted);font:500 var(--text-sm) var(--font-display)}
.tag{font-size:var(--text-xs);background:var(--color-paper-2);border:1px solid var(--color-rule);border-radius:var(--radius-input);padding:1px var(--space-xs);color:var(--color-muted)}
.bar{height:8px;background:var(--color-paper-3);border-radius:2px;overflow:hidden;margin:var(--space-2xs) 0 var(--space-sm)}.bar i{display:block;height:100%;background:var(--color-accent)}
.post{padding:var(--space-xs) 0;border-bottom:1px solid var(--color-rule)}.post small{color:var(--color-muted)}.mut{color:var(--color-muted)}
.rv{display:flex;gap:var(--space-sm);flex-wrap:wrap;margin-top:var(--space-2xs);font-size:var(--text-xs);color:var(--color-muted)}.rv label{display:inline-flex;align-items:center;gap:var(--space-3xs);margin-left:var(--space-2xs)}.rv input{margin:0}.rv .me{color:var(--color-ink);font-weight:600}
.rx{display:flex;gap:var(--space-2xs);flex-wrap:wrap;margin-top:var(--space-2xs)}.rx button{background:var(--color-key-face);border:1px solid var(--color-rule-2);color:var(--color-ink);font:400 var(--text-sm)/1 var(--font-body);padding:var(--space-2xs) var(--space-xs);min-height:32px;box-shadow:none}.rx button.on{border-color:var(--color-accent);background:var(--color-accent-wash)}.rx b{font-size:var(--text-xs);margin-left:var(--space-3xs);color:var(--color-muted)}.rxwho{display:flex;gap:var(--space-sm);flex-wrap:wrap;font-size:var(--text-xs);margin-top:var(--space-2xs)}.rxwho .mut{color:var(--color-faint)}
.layout{display:grid;grid-template-columns:minmax(0,1fr) 400px;gap:var(--space-md);max-width:1500px;margin:0 auto;padding:0 var(--space-md)}
aside{position:sticky;top:0;height:100vh;padding:var(--space-lg) 0;display:flex;flex-direction:column}
.sigcard{flex:1;display:flex;flex-direction:column;min-height:0}.sigcard #sig{flex:1;min-height:200px}
#sig{background:var(--color-paper-2)!important;border-radius:var(--radius-input)!important}
@media(max-width:1000px){.layout{grid-template-columns:minmax(0,1fr)}aside{position:static;height:auto;padding:0 0 var(--space-lg)}.sigcard #sig{max-height:420px}}
.zoombox{border:3px solid var(--color-accent);background:var(--color-accent-wash);padding:28px 28px 22px}
.zoombox .zk{margin:0;text-transform:uppercase;letter-spacing:.08em;font-weight:700;font-size:var(--text-sm);color:var(--color-error)}
.zoombox h2{font-size:clamp(1.8rem,4vw,2.8rem);margin:4px 0 6px}.zoombox .zt{font-size:clamp(1.3rem,3vw,2rem);font-weight:700;margin:0 0 6px;color:var(--color-accent-edge)}
.zoombox .zs{margin:0 0 14px;color:var(--color-ink-2)}.zoombox .zl{font-size:var(--text-lg);font-weight:600;padding:14px 16px;border:2px dashed var(--color-accent);border-radius:var(--radius-input);background:var(--color-white);margin-bottom:10px;word-break:break-all}
.zoombox .zl a{font-size:var(--text-xl)}.zoombox .zp{color:var(--color-muted)}
.cal{display:grid;grid-template-columns:46px repeat(9,minmax(30px,1fr));gap:var(--space-3xs);user-select:none;-webkit-user-select:none;margin-top:var(--space-xs);overflow-x:auto}
.cal .dh{text-align:center;font-size:var(--text-xs);line-height:1.2;padding:var(--space-2xs) 0;color:var(--color-muted);cursor:pointer;border-radius:4px}.cal .dh b{display:block;color:var(--color-ink);font:600 var(--text-sm) var(--font-display)}.cal .dh:hover{background:var(--color-accent-wash)}
.cal .hl{font-size:11px;color:var(--color-muted);text-align:right;padding-right:var(--space-2xs);line-height:26px;font-variant-numeric:tabular-nums}
.cal .c{height:26px;border-radius:3px;background:var(--color-free);border:1px solid var(--color-free-edge);cursor:pointer;touch-action:none;display:flex;gap:1px;padding:var(--space-3xs);overflow:hidden}
.cal .c.some{background:var(--color-busy);border-color:var(--color-busy-edge)}.cal .c.mine{outline:2px solid var(--color-ink);outline-offset:-2px}.cal .c.past{opacity:.3;cursor:default}
.cal .c{align-items:center;justify-content:center}.cal .c i{font-style:normal;font-weight:700;font-size:10px;line-height:1;color:var(--color-busy-ink)}.calkey{display:flex;gap:var(--space-sm);flex-wrap:wrap;font-size:var(--text-sm);margin-top:var(--space-xs)}.calkey span{display:inline-flex;align-items:center;gap:var(--space-2xs)}.calkey em{width:12px;height:12px;border-radius:3px;display:inline-block}
.calkey .none{color:var(--color-faint)}.calkey em.on{background:var(--color-busy);border:1px solid var(--color-busy-edge);color:var(--color-busy-ink)}.calkey em.off{background:var(--color-paper-3);border:1px solid var(--color-rule-2);color:var(--color-muted)}
.best{display:flex;gap:var(--space-2xs);flex-wrap:wrap;margin-top:var(--space-2xs)}.best span{background:var(--color-free);border:1px solid var(--color-free-edge);border-radius:var(--radius-input);padding:var(--space-3xs) var(--space-xs);font-size:var(--text-sm)}.best span.nofree{background:var(--color-busy);border-color:var(--color-busy-edge);color:var(--color-busy-ink)}
.top{display:flex;justify-content:space-between;align-items:flex-start;gap:var(--space-sm);flex-wrap:wrap}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}
`;

const DUTIES = [
  ["Brad", "Coordinate the group in Blackboard and lead the business selection. Write the overview of the business, its services, locations, and staff roles. Assemble the <b>Word report</b> with a title page, at least three double spaced report pages in Calibri 11 or 12, and a separate citations page. Submit the Word, Excel, PowerPoint, and recording through the final Dropbox."],
  ["Zekeo", "Research <b>desktops, laptops, and operating systems</b>. Recommend which employees need each device and how many to buy. Assemble the <b>Excel workbook</b> using everyone's data, with itemized costs and a comparison chart for each category."],
  ["Corey", "Research <b>productivity tools and business specific software</b>. Recommend what the business should use, which staff need access, how many licenses or installations are needed, and whether the software works on the proposed devices."],
  ["Semone", "Research <b>security software and internet service</b>. Check provider availability and cost for each location. Pick a group member to host the recording right away (recording by Dec 9)."],
  ["Vishnu", "Evaluate whether staff need <b>tablets or smartphones</b> and compare options for each device type the business needs. Assemble the <b>PowerPoint</b> using everyone's slides and close with the group's final recommendations."],
];
const STEPS = [["First meeting", "Agree on the business"], ["December 4", "Share research"], ["December 7", "Combine drafts"], ["December 9", "Record"], ["December 11, 5 PM ET", "Official deadline"]];

function hubPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><meta name="description" content="Group 1 planning hub for the IT100 final project: deadlines, tasks, files and meeting times."><title>Group 1 | IT100 Final Project</title><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Familjen+Grotesk:wght@500;600&family=IBM+Plex+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400&display=swap" rel="stylesheet"><style>${CSS}
.duty td:first-child{font-weight:700;white-space:nowrap;width:110px;vertical-align:top}.duty td{vertical-align:top;font-size:15px}
.time{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:var(--space-sm)}.time div{background:var(--color-paper-2);border:1px solid var(--line);border-radius:var(--radius-input);padding:var(--space-sm)}
.time b{display:block;font-family:var(--font-display);font-weight:600}.time span{color:var(--mut);font-size:13px}.time .last{border-color:var(--warn)}</style></head><body>
<header><div class="wrap top"><div><h1>IT100 Final Project: Group 1</h1>
<div class="sub">Monroe University IT100 46. We recommend the technology a small business needs and explain our choices in Word, Excel, and a recorded PowerPoint.</div>
<div class="count" id="count"></div></div>
<div class="row" style="flex:0 0 auto;margin:0"><select id="me"><option value="">Pick your name</option>${MEMBERS.map((m) => `<option>${m}</option>`).join("")}</select>
<a href="https://github.com/Javioul/group-final" target="_blank" rel="noopener"><button class="ghost">Code on GitHub</button></a>
</div></div></header>
<div class="layout"><main><div class="grid">
<section class="card wide zoombox" aria-labelledby="zoomh"><p class="zk">Required for everyone</p>
<h2 id="zoomh">Group Zoom recording</h2>
<p class="zt">Tuesday, December 8 at 5 PM Eastern</p>
<p class="zs">4 PM Central · 6 PM St. Vincent · Hosted by Vishnu, who shares the slides. Each person presents their own slides.</p>
<div class="zl" id="zoomlink"><span class="zp">Zoom link: pending. Vishnu posts it by Monday, December 7 at 8 PM Eastern.</span></div>
<div class="row" id="zoomedit"><input id="zoomurl" placeholder="Paste the Zoom link here (https://...zoom.us/...)"><button style="flex:0 0 auto" onclick="saveZoom()">Save link</button></div>
<p class="zs" id="zoommsg" style="margin:0"></p></section>
<section class="card wide"><h2>Official deadline: Friday, December 11, 2026, at 5 PM Eastern</h2>
<div class="time">${STEPS.map((x, i) => `<div class="${i === STEPS.length - 1 ? "last" : ""}"><b>${x[0]}</b><span>${x[1]}</span></div>`).join("")}</div>
<p class="mut" style="margin-bottom:0">The first four dates are suggested group deadlines. The last one is the course deadline.</p></section>

<section class="card wide"><div class="top"><h2>When are you busy?</h2><span class="mut" id="calmsg" style="font-size:13px"></span></div>
<p class="mut" style="margin:0">Pick your name at the top, then tap or drag across the hours you <b>cannot</b> meet. Tap a busy block again to clear it. Tap a day to block the whole day. Red means someone is busy (their first initial shows in the box), and green means everyone is free. All times are Eastern.</p>
<div class="calkey" id="calkey"></div>
<div class="cal" id="cal"></div>
<div style="margin-top:12px"><b style="font-size:14px">Times everyone is free</b> <span class="mut" style="font-size:13px" id="bestnote"></span><div class="best" id="best"></div></div>
<div class="row"><button class="ghost" style="flex:0 0 auto" onclick="calClear()">Clear all my busy times</button></div></section>

<section class="card"><h2>Our business</h2>
<p style="font-size:22px;font-weight:700;margin:4px 0 2px">Fresh Press Dry Cleaners</p>
<p style="margin:0 0 8px">A dry cleaner with one location</p>
<p class="mut" style="margin:0">The group voted and this is final. Research every device, software and service for one dry cleaning shop and its staff.</p></section>

<section class="card"><h2>Team</h2><ul class="clean" id="team"></ul>
<p class="mut" style="font-size:13px">Instructor: Dr. Sayyid Cato. If someone does not answer, message them again and copy Dr. Cato.</p></section>

<section class="card wide"><h2>Who does what</h2><table class="duty"><thead><tr><th>Member</th><th>Duties</th></tr></thead><tbody>
${DUTIES.map((d) => `<tr><td>${d[0]}</td><td>${d[1]}</td></tr>`).join("")}</tbody></table></section>
<section class="card wide"><h2>Everyone</h2>
<p>Compare three options for each relevant category. Send the group your findings as a short Word section, Excel ready comparison rows, and slides. Include features or specs, benefits, risks, compatibility, costs, source links, and why your choice fits the business.</p>
<p>Present your part on camera and dress professionally.</p>
<p style="margin-bottom:0">Each person must separately send the contribution spreadsheet from the final Dropbox through Blackboard Messages, listing who worked on the project and what they did.</p></section>

<section class="card wide"><div class="top"><h2>Task board</h2><span class="mut" id="prog"></span></div>
<div class="bar"><i id="barfill" style="width:0"></i></div><ul class="clean" id="tasks"></ul>
<div class="row"><input id="newtask" placeholder="Add a task"><button style="flex:0 0 auto" onclick="addTask()">Add</button></div></section>

<section class="card wide"><h2>Shared documents</h2>
<div class="drop" id="drop">Drop files here or click to choose (up to 900 MB each)<input type="file" id="pick" multiple hidden></div>
<div class="row"><select id="tag"><option value="">Type</option><option>Research</option><option>Excel</option><option>Word</option><option>PowerPoint</option><option>Recording</option><option>Screenshots</option><option>Signal</option><option>Other</option></select>
<input id="note" placeholder="Short note (optional)"></div><p id="upmsg" class="mut"></p><p id="space" class="mut" style="font-size:12px;margin:0 0 6px"></p>
<p class="mut" style="font-size:13px;margin:4px 0 8px">Under each file, check Reviewed and Approved for your name. Pick your name at the top first.</p>
<table><thead><tr><th>File</th><th>Type</th><th>From</th><th>Added</th><th></th></tr></thead><tbody id="files"><tr><td colspan="5" class="mut">Loading</td></tr></tbody></table></section>

<section class="card"><h2>What we turn in</h2><ul class="clean">
<li><span class="tx"><b>Word report.</b> Title page, at least 3 pages double spaced, Calibri 11 or 12, compare 3 options per device or service and justify the pick, separate citations page.</span></li>
<li><span class="tx"><b>Excel.</b> Itemized cost for the 3 options in each area, with a comparison chart for each.</span></li>
<li><span class="tx"><b>PowerPoint.</b> The business, the research, the comparisons and our recommendations.</span></li>
<li><span class="tx"><b>Recording.</b> Zoom, Meet, Loom or OBS. Dr. Cato must see and hear every member while viewing the screen.</span></li>
<li><span class="tx"><b>Contribution sheet.</b> Each member sends it separately in Blackboard Messages.</span></li></ul></section>

<section class="card"><h2>Compare 3 of each</h2><ul class="clean">
${["Desktops", "Laptops", "Tablets", "Smartphones", "Operating system", "Productivity tools", "Dry cleaning software", "Security software", "Internet provider"].map((x) => `<li><span class="tx">${x}</span></li>`).join("")}
</ul><p class="mut" style="font-size:13px">For each: benefits, risks, specs, OS and apps, cost, and why it fits the business.</p></section>

<section class="card wide"><h2>Message board</h2><textarea id="post" placeholder="Updates, questions, meeting times"></textarea>
<div class="row"><button style="flex:0 0 auto" onclick="addPost()">Post</button></div><div id="posts"></div></section>


</div></main>
<aside><section class="card sigcard"><div class="top"><h2>Signal conversation</h2><span class="mut" id="sigup"></span></div>
<p class="mut" style="margin-top:0;font-size:13px">An archive of our Signal group chat. Brad updates it from time to time, so it is not live. Screenshots uploaded with the type Signal show here too.</p>
<input id="sigq" placeholder="Search the archive" style="width:100%;margin-bottom:8px" oninput="drawSig()">
<div id="sig" style="white-space:pre-wrap;overflow:auto;background:var(--color-paper-2);border:1px solid var(--line);border-radius:6px;padding:12px;font-size:14px"></div>
<div id="sigshots" style="display:flex;gap:10px;flex-wrap:wrap;margin-top:10px"></div>
<div id="sigedit" style="display:none;margin-top:10px"><textarea id="sigtext" style="min-height:160px" placeholder="Paste the whole Signal conversation here. This replaces the archive."></textarea>
<div class="row"><button style="flex:0 0 auto" onclick="saveSig()">Save archive</button><span class="mut" id="sigmsg" style="align-self:center"></span></div></div>
<div class="row" id="sigbtn" style="display:none"><button class="ghost" style="flex:0 0 auto" onclick="openSig()">Update archive</button></div></section></aside></div>
<script>
const MEMBERS=${JSON.stringify(MEMBERS)},DUE=new Date(${JSON.stringify(DUE)});
const $=s=>document.querySelector(s),esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const me=$("#me");me.value=localStorage.me||"";me.onchange=()=>{localStorage.me=me.value;if(B)draw()};
function who(){if(!me.value){alertBox("Pick your name at the top first.");return null}return me.value}
function alertBox(t){$("#upmsg").textContent=t;if(t.startsWith("Pick")){me.focus();me.scrollIntoView({block:"center"})}else $("#upmsg").scrollIntoView({block:"center"})}
function tick(){let ms=DUE-Date.now();if(ms<0){$("#count").innerHTML="<div><b>Due date passed</b></div>";return}
const d=Math.floor(ms/864e5),h=Math.floor(ms/36e5)%24,m=Math.floor(ms/6e4)%60;
$("#count").innerHTML=\`<div><b>\${d}</b><span>days</span></div><div><b>\${h}</b><span>hours</span></div><div><b>\${m}</b><span>minutes</span></div>\`}
tick();setInterval(tick,30000);
let B=null;
async function op(o){const r=await fetch("/api/board",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(o)});B=await r.json();draw()}
async function load(){B=await (await fetch("/api/board")).json();draw();files()}
function draw(){const P=B.poll,tot=Object.keys(P.votes).length,mine=P.votes[me.value];
if($("#poll"))$("#poll").innerHTML=P.options.map(o=>{const v=Object.keys(P.votes).filter(k=>P.votes[k]===o.id);const pct=tot?Math.round(100*v.length/tot):0;
return \`<div style="margin:10px 0"><div class="top" style="align-items:center"><b>\${esc(o.text)}</b><span>\${mine===o.id?'<span class="tag" style="color:var(--ok)">your vote</span> ':''}<button class="\${mine===o.id?"ghost":""}" onclick="vote('\${o.id}')">\${mine===o.id?"Voted":"Vote"}</button>\${o.by?\` <button class="ghost" title="Remove option" onclick="if(confirm('Remove this option?'))op({kind:'delOption',id:'\${o.id}'})">x</button>\`:""}</span></div>
<div class="bar" style="margin:6px 0 2px"><i style="width:\${pct}%;background:var(--acc)"></i></div><small class="mut">\${v.length} vote\${v.length===1?"":"s"}\${v.length?": "+v.map(esc).join(", "):""}</small></div>\`}).join("")+\`<p class="mut" style="font-size:13px;margin:6px 0 0">\${tot} of \${MEMBERS.length} voted\${tot<MEMBERS.length?". Waiting on "+MEMBERS.filter(m=>!P.votes[m]).join(", "):""}</p>\`;
const n=B.tasks.filter(t=>t.done).length;$("#prog").textContent=n+" of "+B.tasks.length+" done";$("#barfill").style.width=(B.tasks.length?100*n/B.tasks.length:0)+"%";
$("#tasks").innerHTML=B.tasks.map(t=>\`<li class="\${t.done?"done":""}"><input type="checkbox" \${t.done?"checked":""} onchange="op({kind:'task',id:'\${t.id}',done:this.checked})">
<span class="tx">\${esc(t.text)}</span><select onchange="op({kind:'task',id:'\${t.id}',owner:this.value})"><option value="">Unassigned</option>\${MEMBERS.map(m=>\`<option \${t.owner===m?"selected":""}>\${m}</option>\`).join("")}</select>
<button class="ghost" title="Remove" onclick="if(confirm('Remove this task?'))op({kind:'delTask',id:'\${t.id}'})">x</button></li>\`).join("");
$("#team").innerHTML=MEMBERS.map(m=>{const c=B.tasks.filter(t=>t.owner===m),d=c.filter(t=>t.done).length;return \`<li><span class="tx">\${m}</span><span class="tag">\${c.length?d+" of "+c.length+" tasks done":"no tasks yet"}</span></li>\`}).join("");
drawFiles();
$("#posts").innerHTML=B.posts.map(p=>\`<div class="post"><small>\${esc(p.by||"Someone")}, \${new Date(p.at).toLocaleString()}</small><div>\${esc(p.text).replace(/\\n/g,"<br>")}</div>\${rxRow(p)}</div>\`).join("")||'<p class="mut">No posts yet.</p>'}
const RX=[["up","Agree"],["down","Disagree"],["smile","Nice"],["bang","Important"],["q","Question"]];
function rxRow(p){const r=p.reacts||{};return '<div class="rx">'+RX.map(([k,e])=>{const l=r[k]||[];return \`<button class="\${l.includes(me.value)?"on":""}" title="\${l.length?esc(l.join(", ")):"React"}" onclick="react(\${p.at},'\${k}')">\${e}\${l.length?"<b>"+l.length+"</b>":""}</button>\`}).join("")+"</div>"+'<div class="rxwho">'+MEMBERS.filter(m=>m!==p.by).map(m=>{const em=RX.filter(([k])=>(r[k]||[]).includes(m)).map(([,e])=>e).join(", ");return em?\`<span>\${m} \${em}</span>\`:\`<span class="mut">\${m}</span>\`}).join("")+"</div>"}
function react(at,k){const w=who();if(w)op({kind:"react",at,emoji:k,by:w})}
function vote(id){const w=who();if(w)op({kind:"vote",by:w,option:id})}
function addOpt(){const w=who();const v=$("#newopt").value.trim();if(w&&v){op({kind:"addOption",by:w,text:v});$("#newopt").value=""}}
function addTask(){const v=$("#newtask").value.trim();if(v){op({kind:"addTask",text:v});$("#newtask").value=""}}
function addPost(){const w=who();const v=$("#post").value.trim();if(w&&v){op({kind:"post",by:w,text:v});$("#post").value=""}}
const fmt=b=>b>1073741824?(b/1073741824).toFixed(2)+" GB":b>1048576?(b/1048576).toFixed(1)+" MB":Math.max(1,Math.round(b/1024))+" KB";
let F=[];
function rvRow(x){const R=(B&&B.reviews&&B.reviews[x.id])||{};const box=(m,k)=>\`<label class="\${m===me.value?"me":""}" title="\${m}"><input type="checkbox" \${R[m]&&R[m][k]?"checked":""} \${m===me.value?"":"disabled"} onchange="review('\${x.id}','\${k}',this.checked)">\${m}</label>\`;
const cnt=k=>MEMBERS.filter(m=>R[m]&&R[m][k]).length;
return \`<div class="rv"><span><b>Reviewed \${cnt("r")}/\${MEMBERS.length}</b>\${MEMBERS.map(m=>box(m,"r")).join("")}</span><span><b>Approved \${cnt("a")}/\${MEMBERS.length}</b>\${MEMBERS.map(m=>box(m,"a")).join("")}</span></div>\`}
function review(id,k,v){const w=who();if(!w){drawFiles();return}op({kind:"review",id,field:k,value:v,by:w})}
let SP={used:0,quota:1,max:1};
async function files(){const j=await (await fetch("/api/files")).json();F=j.files;SP=j;drawFiles();if(typeof drawSig==="function"&&$("#sig"))drawSig();$("#space").textContent="Storage used: "+fmt(j.used)+" of "+fmt(j.quota)+" shared by everyone."}
function drawFiles(){const f=F;
$("#files").innerHTML=f.map(x=>\`<tr><td><a href="/files/\${x.id}?view" target="_blank">\${esc(x.name)}</a><div class="mut" style="font-size:12px">\${fmt(x.size)}\${x.note?", "+esc(x.note):""}</div>\${rvRow(x)}</td>
<td>\${x.tag?'<span class="tag">'+esc(x.tag)+"</span>":""}</td><td>\${esc(x.by)}</td><td>\${new Date(x.at).toLocaleDateString()}</td>
<td><a href="/files/\${x.id}">Download</a> <button class="ghost" onclick="del('\${x.id}')">Delete</button></td></tr>\`).join("")||'<tr><td colspan="5" class="mut">No files yet. Drop the first one above.</td></tr>'}
async function del(id){if(!confirm("Delete this file for everyone?"))return;await fetch("/files/"+id,{method:"DELETE"});setTimeout(files,800)}
async function send(list){const w=who();if(!w)return;for(const f of list){if(f.size>SP.max){alertBox(f.name+" is over 900 MB. Share it as a link in the message board instead.");continue}
const meta={name:f.name,size:f.size,type:f.type,by:w,tag:$("#tag").value,note:$("#note").value};
try{alertBox("Starting "+f.name);let r=await fetch("/api/up/start",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(meta)});let j=await r.json();if(!r.ok)throw new Error(j.error||r.status);
const n=Math.max(1,Math.ceil(f.size/j.chunk));for(let i=0;i<n;i++){alertBox("Uploading "+f.name+": "+Math.round(100*i/n)+"%");
let ok=false;for(let t=0;t<3&&!ok;t++){const pr=await fetch("/api/up/"+j.id+"/"+i,{method:"PUT",body:f.slice(i*j.chunk,(i+1)*j.chunk)});ok=pr.ok}if(!ok)throw new Error("part "+(i+1)+" of "+n+" failed")}
r=await fetch("/api/up/"+j.id+"/done",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...meta,chunks:n})});if(!r.ok)throw new Error(r.status);
alertBox("Uploaded "+f.name+". It can take up to a minute to show for everyone.")}catch(e){alertBox("Upload failed: "+e.message)}}
$("#note").value="";setTimeout(files,1500)}
const dz=$("#drop"),pk=$("#pick");dz.onclick=()=>pk.click();pk.onchange=()=>send(pk.files);
dz.ondragover=e=>{e.preventDefault();dz.classList.add("on")};dz.ondragleave=()=>dz.classList.remove("on");
dz.ondrop=e=>{e.preventDefault();dz.classList.remove("on");send(e.dataTransfer.files)};
let SIG={text:"",updated:0};
async function loadSig(){SIG=await (await fetch("/api/signal")).json();drawSig()}
function drawSig(){$("#sigbtn").style.display=me.value==="Brad"?"flex":"none";
$("#sigup").textContent=SIG.updated?"Last updated "+new Date(SIG.updated).toLocaleString():"Not added yet";
const q=$("#sigq").value.trim().toLowerCase();let lines=(SIG.text||"").split("\\n").map(l=>l.replace(/^\\s*\\[[^\\]]*\\d[^\\]]*\\]\\s*/,"")).filter(l=>!/^[\\d\\/ ,.:APMapm-]*\\d:\\d\\d[\\d\\/ ,.:APMapm-]*$/.test(l));if(q)lines=lines.filter(l=>l.toLowerCase().includes(q));
$("#sig").innerHTML=SIG.text?(lines.length?lines.map(esc).join("\\n"):'<span class="mut">No lines match.</span>'):'<span class="mut">Nothing archived yet.</span>';
$("#sigshots").innerHTML=(F||[]).filter(x=>x.tag==="Signal").map(x=>/^image\\//.test(x.type||"")?\`<a href="/files/\${x.id}?view" target="_blank"><img src="/files/\${x.id}?view" alt="\${esc(x.name)}" style="height:120px;border-radius:8px;border:1px solid var(--line)"></a>\`:\`<a href="/files/\${x.id}?view" target="_blank">\${esc(x.name)}</a>\`).join("")}
function openSig(){$("#sigedit").style.display="block";$("#sigtext").value=SIG.text||"";$("#sigtext").focus()}
async function saveSig(){const r=await fetch("/api/signal",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({by:me.value,text:$("#sigtext").value})});const j=await r.json();
if(r.ok){SIG=j;$("#sigedit").style.display="none";drawSig()}else $("#sigmsg").textContent=j.error||"Save failed"}
loadSig();me.addEventListener("change",drawSig);
async function loadZoom(){try{const z=await (await fetch("/api/zoom",{cache:"no-store"})).json();$("#zoomlink").innerHTML=z.url?'<a href="'+esc(z.url)+'" target="_blank" rel="noopener">Join the Zoom meeting</a><div class="zs" style="margin:6px 0 0;font-size:13px">'+esc(z.url)+(z.by?" · added by "+esc(z.by):"")+'</div>':'<span class="zp">Zoom link: pending. Vishnu posts it by Monday, December 7 at 8 PM Eastern.</span>'}catch(e){}}
async function saveZoom(){const w=who();if(!w)return;const r=await fetch("/api/zoom",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({by:w,url:$("#zoomurl").value})});const j=await r.json();$("#zoommsg").textContent=r.ok?"Saved.":(j.error||"Not saved");if(r.ok){$("#zoomurl").value="";loadZoom()}}
loadZoom();setInterval(loadZoom,60000);
const CALC={Brad:"var(--m-brad)",Zekeo:"var(--m-zekeo)",Corey:"var(--m-corey)",Semone:"var(--m-semone)",Vishnu:"var(--m-vishnu)"};
const CDAYS=[3,4,5,6,7,8,9,10,11],CHRS=[];for(let h=8;h<24;h++)CHRS.push(h);
let CAL={},drag=null;
const ck=(d,h)=>"2026-12-"+String(d).padStart(2,"0")+"T"+String(h).padStart(2,"0");
const hl=h=>(h%12||12)+(h<12?" AM":" PM");
function etNow(){const p={};new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",hour12:false}).formatToParts(new Date()).forEach(x=>p[x.type]=x.value);return p.year+"-"+p.month+"-"+p.day+"T"+String(+p.hour%24).padStart(2,"0")}
function busyAt(k){return MEMBERS.filter(n=>(CAL[n]||[]).includes(k))}
function drawCal(){const now=etNow(),mine=new Set(CAL[me.value]||[]);let h='<div></div>';
CDAYS.forEach(d=>{const dt=new Date(2026,11,d);h+='<div class="dh" data-day="'+d+'" title="Block or clear the whole day">'+dt.toLocaleDateString("en-US",{weekday:"short"})+'<b>'+d+'</b></div>'});
CHRS.forEach(hr=>{h+='<div class="hl">'+hl(hr)+'</div>';CDAYS.forEach(d=>{const k=ck(d,hr),b=busyAt(k),past=k<now;
h+='<div class="c'+(b.length?" some":"")+(mine.has(k)?" mine":"")+(past?" past":"")+'" data-k="'+k+'" title="'+esc(new Date(2026,11,d).toLocaleDateString("en-US",{weekday:"long",month:"short",day:"numeric"})+", "+hl(hr)+": "+(b.length?"busy: "+b.join(", "):"everyone free"))+'">'+b.map(n=>'<i>'+n[0]+'</i>').join("")+'</div>'})});
$("#cal").innerHTML=h;
$("#calkey").innerHTML=MEMBERS.map(n=>{const c=(CAL[n]||[]).length;return '<span class="'+(c?"":"none")+'"><em class="'+(c?"on":"off")+'" style="width:auto;height:auto;padding:0 4px;font-style:normal;font-size:11px;font-weight:700">'+n[0]+'</em>'+n+(c?"":" (not filled in yet)")+'</span>'}).join("");
const filled=MEMBERS.filter(n=>(CAL[n]||[]).length);const free=[];CDAYS.forEach(d=>CHRS.forEach(hr=>{const k=ck(d,hr);if(k>=now&&!busyAt(k).length)free.push([d,hr])}));
const runs=[];free.forEach(([d,hr])=>{const r=runs[runs.length-1];if(r&&r.d===d&&r.e===hr)r.e=hr+1;else runs.push({d,s:hr,e:hr+1})});
const good=runs.filter(r=>r.e-r.s>=1).sort((a,b)=>(b.e-b.s)-(a.e-a.s)||a.d-b.d||a.s-b.s).slice(0,8).sort((a,b)=>a.d-b.d||a.s-b.s);
$("#bestnote").textContent=filled.length<MEMBERS.length?"(waiting on "+MEMBERS.filter(n=>!filled.includes(n)).join(", ")+")":"";
$("#best").innerHTML=filled.length?good.map(r=>'<span>'+new Date(2026,11,r.d).toLocaleDateString("en-US",{weekday:"short",month:"short",day:"numeric"})+", "+hl(r.s)+" to "+(r.e===24?"midnight":hl(r.e))+'</span>').join("")||'<span class="nofree">No shared free time yet</span>':""}
function paint(el){const k=el.dataset.k;if(!k||el.classList.contains("past")||drag.seen.has(k))return;drag.seen.add(k);const L=CAL[me.value]=CAL[me.value]||[];const i=L.indexOf(k);
if(drag.add&&i<0)L.push(k);if(!drag.add&&i>=0)L.splice(i,1);el.classList.toggle("mine",drag.add);const b=busyAt(k);el.classList.toggle("some",b.length>0);el.innerHTML=b.map(n=>'<i>'+n[0]+'</i>').join("")}
async function calSave(add,remove,clear){$("#calmsg").textContent="Saving...";try{const r=await fetch("/api/cal",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({by:me.value,add,remove,clear})});const j=await r.json();if(!r.ok)throw new Error(j.error||r.status);CAL=j;$("#calmsg").textContent="Saved";}catch(e){$("#calmsg").textContent="Not saved: "+e.message}drawCal()}
const calEl=$("#cal");
calEl.addEventListener("pointerdown",e=>{const day=e.target.closest(".dh");if(day){const w=who();if(!w)return;const now=etNow(),ks=CHRS.map(h=>ck(+day.dataset.day,h)).filter(k=>k>=now),L=CAL[w]||[];const all=ks.every(k=>L.includes(k));CAL[w]=all?L.filter(k=>!ks.includes(k)):[...new Set(L.concat(ks))];drawCal();calSave(all?[]:ks,all?ks:[]);return}
const c=e.target.closest(".c");if(!c||c.classList.contains("past"))return;const w=who();if(!w)return;e.preventDefault();drag={add:!(CAL[w]||[]).includes(c.dataset.k),seen:new Set()};paint(c)});
window.addEventListener("pointermove",e=>{if(!drag)return;const el=document.elementFromPoint(e.clientX,e.clientY);const c=el&&el.closest&&el.closest(".c");if(c&&calEl.contains(c))paint(c)});
window.addEventListener("pointerup",()=>{if(!drag)return;const ks=[...drag.seen],add=drag.add;drag=null;if(ks.length)calSave(add?ks:[],add?[]:ks);else drawCal()});
function calClear(){const w=who();if(!w)return;if(!confirm("Clear all of your busy times?"))return;CAL[w]=[];drawCal();calSave([],[],true)}
async function loadCal(){if(drag)return;try{CAL=await (await fetch("/api/cal",{cache:"no-store"})).json()}catch(e){}drawCal()}
loadCal();setInterval(loadCal,30000);me.addEventListener("change",drawCal);
load();setInterval(()=>fetch("/api/board").then(r=>r.json()).then(b=>{B=b;draw()}),60000);
</script></body></html>`;
}
