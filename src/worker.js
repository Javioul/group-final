// Veteran benefits checklist. Cloudflare Worker for cooksdigital.com/scuba and /brad.
//
// Bindings:
//   HUB         KV namespace. /brad keeps its list and saved checks here.
//   DB          D1 database. /scuba keeps its locked data here, see schema.sql.
//   BRAD_HASH   Secret for /brad. SHA-256 of its password, as lowercase hex.
//   SCUBA_HASH  Secret for /scuba, made the same way from the starting password.
//               It stops working once the owner of that page picks their own.
//               The passwords themselves are never stored here or in this repo.
//
// /scuba is end to end encrypted. The browser turns the password into two keys.
// One proves who is signing in, and the server keeps only a hash of it. The other
// unlocks the checks and never leaves the browser. Whoever runs this Worker can
// delete the data but cannot read it.
//
// Nothing about the list is sent until the password checks out on the server.

const HOST = "cooksdigital.com";

// Each page has its own password, cookie, saved checks and list.
// A "vault" page makes its owner pick a new password first, then encrypts their checks.
// A page with a "content" key keeps its list in KV instead of this public repo:
//   { lead, dateLabel, date, sections } where sections has the same shape as LIST.
const PAGES = {
  "/scuba": { cookie: "scuba", secret: "SCUBA_HASH", vault: true },
  "/brad": { cookie: "brad", secret: "BRAD_HASH", key: "brad:state", content: "brad:content" },
};
const OLD_HOME = "/scuba"; // where cooksdigital.net sends people
const DAYS = 90; // how long a sign in lasts
const CHECKED = "December 27, 2026";

// tag: short condition or time limit shown on the row
// days: time limit counted from the separation date, so the page can show a real date
// links: [label, url]
const SCUBA = {
  lead: "For a veteran in Nevada rated 100 percent, permanent and total. Check things off as you go. It saves on every device.",
  dateLabel: "Date you separated",
  date: "",
};
const LIST = [
  {
    id: "first", title: "Start here", note: "These make everything after them easier.",
    items: [
      { id: "letters", t: "Download your VA letters", d: "Save your decision letter and benefit summary letter. Check that they show 100 percent, permanent and total, because almost every office below asks for that proof.", links: [["VA letters", "https://www.va.gov/records/download-va-letters/"]] },
      { id: "dd214", t: "Save copies of your DD214", d: "Keep a digital copy and a few printed ones. If yours is missing, request it from the National Archives.", links: [["Request service records", "https://www.va.gov/records/get-military-service-records/"]] },
      { id: "vso", t: "Book a free veterans service officer", d: "Nevada officers file claims with you at no charge. Intake can take 30 to 90 days, so ask now. Las Vegas (702) 224 6025 ext. 46025. Reno, Elko and Fallon (775) 321 4880.", links: [["Find an office", "https://veterans.nv.gov/claims-and-assistance/veterans-service-officers/"]] },
      { id: "pay", t: "Check your monthly VA pay", d: "At 100 percent the 2027 rate is $4,080.37 a month alone, or $4,307.87 with a spouse. Make sure the amount and your direct deposit are right.", links: [["Current rates", "https://www.va.gov/disability/compensation-rates/veteran-rates/"]] },
      { id: "smc", t: "Ask about Special Monthly Compensation", d: "This is extra pay above 100 percent, for example with a second rating of 60 percent, loss of use of a limb, or a need for daily help. Have your service officer check your ratings.", tag: "If it applies", links: [["SMC rates", "https://www.va.gov/disability/compensation-rates/special-monthly-compensation-rates/"]] },
    ],
  },
  {
    id: "clock", title: "The clock is running", note: "These have time limits. Most count from the day you separated.",
    items: [
      { id: "sgli", t: "Apply to keep SGLI free for up to 2 years", d: "The SGLI Disability Extension is for people who were totally disabled and unable to work at discharge, or who have certain severe conditions. You have to apply with form SGLV 8715.", tag: "Within 2 years", days: 730, links: [["How it works", "https://www.va.gov/life-insurance/options-eligibility/sgli/"], ["Form SGLV 8715", "https://www.benefits.va.gov/INSURANCE/forms/sglv-8715.pdf"]] },
      { id: "vgli", t: "Decide on VGLI life insurance", d: "Apply within 240 days and there are no health questions, which matters with a high rating. The final cutoff is 1 year and 120 days, but after day 240 you must prove good health.", tag: "Within 240 days", days: 240, links: [["VGLI", "https://www.va.gov/life-insurance/options-eligibility/vgli/"]] },
      { id: "dependents", t: "Add your spouse and children to your VA pay", d: "Your payment goes up for each one. File within 1 year of a marriage, birth or adoption to protect back pay, and do it right away if your rating is new.", tag: "If you have family", links: [["Add dependents", "https://www.va.gov/manage-dependents/"]] },
      { id: "move", t: "Use your final military move", d: "The government may still ship your household goods. The limit is 180 days or 1 year depending on how you separated, so call the base traffic office with your orders.", tag: "As early as 180 days", days: 180, links: [["Luke AFB moving FAQ", "https://www.luke.af.mil/Portals/58/Household%20Goods%20Frequently%20Asked%20Questions.pdf"]] },
      { id: "tricare", t: "Check what TRICARE you have left", d: "Some people get 180 more days free, depending on how they separated. If you need to buy bridge coverage, the Continued Health Care Benefit Program must be started within 60 days of losing TRICARE.", tag: "Within 60 days", days: 60, links: [["180 day coverage", "https://www.tricare.mil/TAMP"], ["Bridge coverage", "https://tricare.mil/CHCBP"]] },
      { id: "unemployment", t: "File for unemployment if you are job hunting", d: "Military service can count as wages. File with Nevada, have your DD214 ready, and report your VA pay when asked. You generally must be able to work and looking for it.", tag: "If you are job hunting", links: [["Nevada claims", "https://nui.nv.gov"], ["How it works for veterans", "https://oui.doleta.gov/unemploy/ucx.asp"]] },
    ],
  },
  {
    id: "health", title: "Health care", note: "At 100 percent, VA care and prescriptions come at no cost.",
    items: [
      { id: "enroll", t: "Enroll in VA health care", d: "The rating does not enroll you by itself. Apply online, by phone, or at a VA clinic, then book a first primary care visit. Ask there about hearing aids, glasses and a toxic exposure screening.", links: [["Apply", "https://www.va.gov/health-care/how-to-apply/"]] },
      { id: "dental", t: "Sign up for full VA dental care", d: "A permanent 100 percent rating qualifies you for any dental care you need. Tell the clinic you are Class IV.", links: [["VA dental care", "https://www.va.gov/health-care/about-va-health-benefits/dental-care/"]] },
      { id: "vhic", t: "Get your Veteran Health ID Card", d: "You use it to check in at appointments, and stores accept it for discounts. Request it once you are enrolled.", links: [["Veteran ID cards", "https://www.va.gov/records/get-veteran-id-cards/"]] },
      { id: "travelpay", t: "Set up VA travel pay", d: "VA pays mileage to your appointments. Set up direct deposit for it separately, then file within 30 days of every visit.", tag: "30 days per visit", links: [["File a claim", "https://www.va.gov/health-care/file-travel-pay-reimbursement/"]] },
      { id: "caregiver", t: "Apply for caregiver support", d: "If someone helps you with daily care, they may get a monthly payment, training and health coverage.", tag: "If someone cares for you", links: [["Family caregiver program", "https://www.va.gov/family-and-caregiver-benefits/health-and-disability/comprehensive-assistance-for-family-caregivers/"]] },
    ],
  },
  {
    id: "nevada", title: "Nevada", note: "State benefits. Bring your DD214, your VA letter and a Nevada ID to each one.",
    items: [
      { id: "tax", t: "Claim the disabled veteran tax exemption", d: "It takes $36,400 off your assessed value for 2026 to 2027, about $1,274 a year at a 3.50 tax rate. If you rent, put it toward your vehicle registration tax. Apply with your county assessor and return the renewal card every year.", tag: "By June 15 for a home", links: [["Clark County", "https://www.clarkcountynv.gov/government/assessor/exemption"], ["All county assessors", "https://dmv.nv.gov/assessor.htm"]] },
      { id: "plates", t: "Get Disabled Veteran license plates", d: "$8.50 once and $0 to renew. They allow accessible parking and free state and local public parking in Nevada. Go to a DMV office in person with your 100 percent letter.", links: [["Plate details", "https://dmv.nv.gov/plate-disabledvet.htm"]] },
      { id: "license", t: "Add Veteran to your driver license", d: "It proves your service without carrying your DD214. It is free with a renewal or another license change, or $8.25 by itself.", links: [["DMV veterans page", "https://dmv.nv.gov/platesveterans.htm"]] },
      { id: "parks", t: "Get the state parks permit", d: "$30 a year covers entry, camping and boat launches at every Nevada state park. It does not renew, so apply again each year.", links: [["Annual permits", "https://parks.nv.gov/fees/annual-permits"]] },
      { id: "hunt", t: "Get the $15 hunting and fishing license", d: "The disabled veteran combination license covers both, plus a $1 technology fee. Nevada residents rated 50 percent or more qualify.", tag: "If you hunt or fish", links: [["Application", "https://www.ndow.org/wp-content/uploads/2025/03/Veteran-Disability-License-Application-ADA-revised-March-2025.pdf"]] },
    ],
  },
  {
    id: "money", title: "Money and housing", note: "",
    items: [
      { id: "loans", t: "Wipe out federal student loans", d: "A 100 percent rating qualifies you for a full discharge. Matching with VA is done every few months, so apply yourself if no letter has come. Ask a tax preparer how to report it.", tag: "If you have loans", links: [["Apply for discharge", "https://studentaid.gov/manage-loans/forgiveness-cancellation/disability-discharge"]] },
      { id: "ssdi", t: "Apply for Social Security disability", d: "This is separate from VA pay and you can get both. It is for people who cannot do substantial work. Say you are a veteran rated 100 percent P&T and your claim is moved ahead. Online, put it in the Remarks box.", tag: "If you cannot work", links: [["Faster claims for veterans", "https://www.ssa.gov/pubs/EN-05-10565.pdf"], ["Apply", "https://www.ssa.gov/disability"]] },
      { id: "homeloan", t: "Get your VA home loan certificate", d: "You pay no VA funding fee, which saves thousands on a purchase or refinance. If you already paid the fee on a loan, ask about a refund.", links: [["Request a certificate", "https://www.va.gov/housing-assistance/home-loans/how-to-request-coe/"], ["Funding fee rules", "https://www.va.gov/housing-assistance/home-loans/funding-fee-and-closing-costs/"]] },
      { id: "valife", t: "Consider VALife insurance", d: "Up to $40,000 of whole life coverage with no health questions. Full coverage starts 2 years after you apply, so starting sooner helps.", links: [["VALife", "https://www.va.gov/life-insurance/options-eligibility/valife/"]] },
      { id: "grants", t: "Ask about home, car and clothing grants", d: "These cover changing a home, buying or adapting a vehicle, and clothes worn out by a brace, prosthetic or skin medicine.", tag: "If it applies", links: [["Housing grants", "https://www.va.gov/housing-assistance/disability-housing-grants/"], ["Car and clothing", "https://www.va.gov/disability/eligibility/special-claims/"]] },
    ],
  },
  {
    id: "work", title: "School and work", note: "Talk to a VA counselor before you use either school program. The order you use them in can matter.",
    items: [
      { id: "vre", t: "Apply for Veteran Readiness and Employment", d: "It can pay for school, training, supplies and a monthly allowance tied to a job goal. There is no time limit for anyone discharged since 2013.", links: [["VR&E", "https://www.va.gov/careers-employment/vre/"]] },
      { id: "gibill", t: "Get your GI Bill approved", d: "Post 9/11 GI Bill benefits do not expire if you left service in 2013 or later. Having the certificate ready speeds up enrollment.", links: [["Post 9/11 GI Bill", "https://www.va.gov/education/about-gi-bill-benefits/post-9-11/"]] },
      { id: "fedjobs", t: "Claim your hiring preference", d: "You get 10 points on federal jobs with form SF 15, and agencies can hire you directly under the 30 percent or more disabled veteran rule. Nevada state jobs also give preference.", tag: "If you want a job", links: [["Federal jobs", "https://www.opm.gov/fedshirevets/veteran-job-seekers/vets/index.html"], ["Nevada job help", "https://veterans.nv.gov/veteran-resources/employment/"]] },
      { id: "business", t: "Certify a veteran owned business", d: "Certification as a service disabled veteran owned business opens federal contracts set aside for you.", tag: "If you own a business", links: [["SBA certification", "https://veterans.certify.sba.gov/"]] },
    ],
  },
  {
    id: "family", title: "Family", note: "Your permanent and total rating also covers a spouse and children.",
    items: [
      { id: "champva", t: "Enroll family in CHAMPVA", d: "Health coverage for a spouse and children who do not qualify for TRICARE. Children are usually covered to 18, or to 23 in school.", tag: "If you have family", links: [["CHAMPVA", "https://www.va.gov/family-and-caregiver-benefits/health-and-disability/champva/"]] },
      { id: "dea", t: "Apply for family education benefits", d: "Chapter 35 pays a spouse or child monthly for up to 36 months of school or training. There is no deadline to use it if eligibility began in August 2023 or later.", tag: "If you have family", links: [["Chapter 35", "https://www.va.gov/family-and-caregiver-benefits/education-and-careers/dependents-education-assistance/"]] },
    ],
  },
  {
    id: "base", title: "Base access, travel and parks", note: "",
    items: [
      { id: "dodid", t: "Get a DoD ID card on base", d: "Your rating qualifies you for a military ID that opens the commissary, exchange and recreation facilities. Book an ID card office and ask which papers to bring. Expect to need your VA letter, DD214 and two forms of ID.", links: [["Book an ID office", "https://idco.dmdc.osd.mil/idco/"]] },
      { id: "spacea", t: "Learn Space A flights", d: "With that ID you can fly on military planes with open seats, within the US and its territories. Family can ride along with you, in the lowest priority group.", links: [["AMC travel", "https://www.amc.af.mil/Home/AMC-Travel-Site/"]] },
      { id: "access", t: "Get the free lifetime Access Pass", d: "It covers entry to national parks and other federal land, and takes money off many campsites. Your VA letter works as proof. Ordering online adds small fees.", links: [["Access Pass", "https://store.usgs.gov/access-pass"]] },
      { id: "tsa", t: "Check for free TSA PreCheck", d: "The fee is waived for veterans with a VA issued wheelchair or prosthetic limb, paralysis, loss of use of a limb, or permanent blindness. VA posts a waiver letter with your other letters.", links: [["VA announcement", "https://news.va.gov/147414/veterans-may-be-eligible-tsa-precheck/"]], tag: "If it applies" },
    ],
  },
  {
    id: "retired", title: "Only if you were retired", note: "Skip this part if your DD214 says separated. It is for medical or 20 year retirement.",
    items: [
      { id: "tricareret", t: "Enroll in TRICARE as a retiree", d: "Enroll within 90 days of your retirement date so coverage has no gap. This would also replace CHAMPVA for your family.", tag: "Within 90 days", days: 90, links: [["TRICARE when you retire", "https://tricare.mil/LifeEvents/Retiring"]] },
      { id: "crsc", t: "File for combat related pay", d: "CRSC can restore retired pay that was cut because of your VA pay, if the injury is combat related. Apply with DD Form 2860 within 6 years.", tag: "Within 6 years", links: [["CRSC", "https://www.va.gov/resources/combat-related-special-compensation-crsc/"]] },
      { id: "crdp", t: "Check concurrent retired pay", d: "With 20 years of service you should receive both full payments. It is usually automatic, so confirm it with DFAS.", tag: "With 20 years", links: [["CRDP", "https://www.dfas.mil/RetiredMilitary/disability/crdp/"]] },
    ],
  },
  {
    id: "later", title: "When you have a quiet day", note: "",
    items: [
      { id: "burial", t: "Lock in burial eligibility", d: "A short form settles it now so family does not have to later. The Nevada veterans cemeteries in Fernley and Boulder City handle their own, so call them for those.", links: [["Apply ahead", "https://www.va.gov/burials-memorials/pre-need-eligibility/"]] },
    ],
  },
];

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname.replace(/\/+$/, "") || "/";
    // The pages live on cooksdigital.com. The old .net address and www only point there.
    const old = /(^|\.)cooksdigital\.net$/.test(url.hostname);
    if (old || url.hostname === "www." + HOST) {
      const to = PAGES[p] ? p : p === "/" && old ? OLD_HOME : "";
      if (!to) return text("Not found", 404);
      return new Response(null, { status: 302, headers: { Location: `https://${HOST}${to}`, ...HEADERS } });
    }

    const [, base, rest] = p.match(/^(\/[^/]+)(\/.*)?$/) || [];
    if (!Object.hasOwn(PAGES, base || "")) return text("Not found", 404);
    const who = { ...PAGES[base], base, hash: env[PAGES[base].secret] || "" };

    if (rest === "/font.woff2" && req.method === "GET") {
      return new Response(Uint8Array.from(atob(FONT), (c) => c.charCodeAt(0)), {
        headers: { "Content-Type": "font/woff2", "Cache-Control": "public, max-age=31536000, immutable" },
      });
    }
    if (!/^[0-9a-f]{64}$/.test(who.hash)) return text("This page is not set up yet.", 503);
    if (!isRead(req) && req.headers.get("Origin") !== url.origin) return text("Not allowed", 403);

    if (who.vault) return vault(req, env, who, rest || "");

    if (rest === "/login" && req.method === "POST") return login(req, who);
    if (rest === "/logout" && req.method === "POST") return go(who, "", 0);

    const ok = await signedIn(req, who);
    if (ok) {
      const c = await env.HUB.get(who.content, { type: "json" });
      if (!c) return text("This page is not set up yet.", 503);
      Object.assign(who, c, { ids: new Set(c.sections.flatMap((x) => x.items.map((i) => i.id))) });
    }
    if (!rest && isRead(req)) return ok ? page(listPage(await readState(env, who), who)) : page(loginPage(who, false));
    if (rest === "/state") {
      if (!ok) return json({ error: "Sign in again" }, 401);
      if (req.method === "GET") return json(await readState(env, who));
      if (req.method === "POST") return saveState(req, env, who);
    }
    return text("Not found", 404);
  },
};

const isRead = (req) => req.method === "GET" || req.method === "HEAD";

/* ---------- sign in ---------- */

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));

function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Cookies are signed with the password hash, so a new password signs everyone out.
async function sign(value, who) {
  const key = await crypto.subtle.importKey("raw", enc.encode("cookie:" + who.hash), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(value)));
}

async function login(req, who) {
  let given = "";
  try { given = String((await req.formData()).get("password") || "").trim(); } catch {}
  if (given.length > 500 || !same(await sha256(given), who.hash)) return page(loginPage(who, true), 401);
  const exp = String(Date.now() + DAYS * 864e5);
  return go(who, `${exp}.${await sign(exp, who)}`, DAYS * 86400);
}

async function signedIn(req, who) {
  const m = (req.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${who.cookie}=(\\d{13})\\.([0-9a-f]{64})`));
  return !!m && Number(m[1]) > Date.now() && same(await sign(m[1], who), m[2]);
}

/* ---------- the locked page ---------- */

// The server sees a proof made from the password, sealed text it cannot open, and nothing else.
// Until a row exists the starting password works, and only to reach the change password page.
async function vault(req, env, who, rest) {
  const row = await env.DB.prepare("SELECT * FROM vault WHERE page = ?1").bind(who.cookie).first();
  const door = (r) => ({ ...who, hash: r ? "own:" + r.auth : "first:" + who.hash });
  const ok = await signedIn(req, door(row));
  const welcome = async (body, r) => {
    const days = r ? DAYS : 1, exp = String(Date.now() + days * 864e5);
    const res = json(body);
    res.headers.set("Set-Cookie", cookie(who, `${exp}.${await sign(exp, door(r))}`, days * 86400));
    return res;
  };

  if (isRead(req)) {
    if (rest === "") {
      if (!ok) return page(gatePage(who));
      if (!row) return page(changePage(who, false));
      return page(listPage({ rev: row.rev, data: row.data }, { ...who, ...SCUBA, sections: LIST }));
    }
    if (rest === "/recover") return row ? page(changePage(who, true)) : go(who, "", 0);
    if (rest === "/door") return json({ salt: row ? row.salt : null });
    if (rest === "/state") return ok && row ? json({ rev: row.rev, data: row.data }) : json({ error: "Sign in again" }, 401);
    return text("Not found", 404);
  }
  if (req.method !== "POST") return text("Not found", 404);
  if (rest === "/logout") return go(who, "", 0);

  let b;
  try { b = (await req.json()) || {}; } catch { return json({ error: "Bad request" }, 400); }
  const proof = (x) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
  const sealed = (x, max) => typeof x === "string" && x.length <= max && /^[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/.test(x);

  if (rest === "/enter") {
    if (!proof(b.proof)) return json({ error: "Wrong password" }, 401);
    if (!row) return same(b.proof, who.hash) ? welcome({ first: true }, null) : json({ error: "Wrong password" }, 401);
    return same(await sha256(b.proof), row.auth) ? welcome({ key: row.key }, row) : json({ error: "Wrong password" }, 401);
  }
  if (rest === "/recover") {
    if (!row || !proof(b.proof) || !same(await sha256(b.proof), row.rauth)) return json({ error: "Wrong code" }, 401);
    return json({ key: row.rkey, data: row.data });
  }
  if (rest === "/change") {
    if (!proof(b.proof) || !proof(b.rproof) || !/^[0-9a-f]{32}$/.test(b.salt) || !sealed(b.key, 200) || !sealed(b.rkey, 200) || !sealed(b.data, 1e5)) return json({ error: "Bad request" }, 400);
    const next = { auth: await sha256(b.proof) };
    const v = [who.cookie, b.salt, next.auth, b.key, await sha256(b.rproof), b.rkey, b.data];
    let r;
    if (!row) {
      if (!ok) return json({ error: "Sign in again" }, 401);
      r = await env.DB.prepare("INSERT INTO vault (page, salt, auth, key, rauth, rkey, data, rev) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1) ON CONFLICT (page) DO NOTHING").bind(...v).run();
    } else {
      if (!proof(b.old) || !same(await sha256(b.old), row.rauth)) return json({ error: "Wrong code" }, 401);
      r = await env.DB.prepare("UPDATE vault SET salt = ?2, auth = ?3, key = ?4, rauth = ?5, rkey = ?6, data = ?7, rev = rev + 1 WHERE page = ?1 AND rev = ?8").bind(...v, row.rev).run();
    }
    return r.meta.changes === 1 ? welcome({ ok: true }, next) : json({ error: "Changed somewhere else" }, 409);
  }
  if (rest === "/state") {
    if (!ok || !row) return json({ error: "Sign in again" }, 401);
    if (!Number.isInteger(b.rev) || !sealed(b.data, 1e5)) return json({ error: "Bad request" }, 400);
    const r = await env.DB.prepare("UPDATE vault SET data = ?2, rev = rev + 1 WHERE page = ?1 AND rev = ?3 AND auth = ?4").bind(who.cookie, b.data, b.rev, row.auth).run();
    if (r.meta.changes === 1) return json({ rev: b.rev + 1 });
    const now = await env.DB.prepare("SELECT rev, data FROM vault WHERE page = ?1 AND auth = ?2").bind(who.cookie, row.auth).first();
    return now ? json(now, 409) : json({ error: "Sign in again" }, 401);
  }
  return text("Not found", 404);
}

/* ---------- saved checks ---------- */
// Shape: { items: { id: ["done" | "skip" | "", time] }, sep: ["YYYY-MM-DD" | "", time] }
// Newest time wins for each entry, so a phone and a computer can both be open.

function clean(x, who) {
  const cap = Date.now() + 6e4;
  const time = (t) => (Number.isFinite(t) && t > 0 ? Math.min(t, cap) : 0);
  const out = { items: {}, sep: ["", 0] };
  for (const [id, v] of Object.entries((x && x.items) || {})) {
    if (who.ids.has(id) && Array.isArray(v) && ["done", "skip", ""].includes(v[0])) out.items[id] = [v[0], time(v[1])];
  }
  if (x && Array.isArray(x.sep) && /^(\d{4}-\d\d-\d\d)?$/.test(x.sep[0])) out.sep = [x.sep[0], time(x.sep[1])];
  return out;
}

function merge(a, b) {
  const out = { items: { ...a.items }, sep: b.sep[1] > a.sep[1] ? b.sep : a.sep };
  for (const [id, v] of Object.entries(b.items)) if (!out.items[id] || v[1] > out.items[id][1]) out.items[id] = v;
  return out;
}

async function readState(env, who) {
  const s = clean(await env.HUB.get(who.key, { type: "json" }), who);
  if (!s.sep[1]) s.sep = [who.date, 0]; // the page's own date, until someone changes it
  return s;
}

async function saveState(req, env, who) {
  let sent;
  try { sent = await req.json(); } catch { return json({ error: "Bad request" }, 400); }
  const next = merge(await readState(env, who), clean(sent, who));
  await env.HUB.put(who.key, JSON.stringify(next));
  return json(next);
}

/* ---------- responses ---------- */

const HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};
const text = (s, status = 200) => new Response(s, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...HEADERS } });
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", ...HEADERS } });
const cookie = (who, value, age) => `${who.cookie}=${value}; Path=${who.base}; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
const go = (who, value, age) => new Response(null, { status: 303, headers: { Location: who.base, "Set-Cookie": cookie(who, value, age), ...HEADERS } });

function page(make, status = 200) {
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  return new Response(make(nonce), {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      ...HEADERS,
    },
  });
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const shell = (who, title, body, script) => (nonce) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title}</title>
<style nonce="${nonce}">@font-face { font-family: "Epilogue"; src: url("${who.base}/font.woff2") format("woff2"); font-weight: 400 700; font-display: swap; }
${CSS}</style>
</head>
<body>
${body}
${script ? `<script nonce="${nonce}">${script}</script>` : ""}
</body>
</html>`;

function loginPage(who, wrong) {
  return shell(who, "Sign in", `<main class="gate">
  <form class="gate-form" method="post" action="${who.base}/login">
    <h1>Private page</h1>
    <p>Paste the password you were given.</p>
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false" required autofocus${wrong ? ' aria-invalid="true" aria-describedby="wrong"' : ""}>
    ${wrong ? '<p class="error" id="wrong" role="alert">That password did not match. Copy the whole thing and try again.</p>' : ""}
    <button class="btn btn--primary" type="submit">Open</button>
  </form>
</main>`);
}

// The inputs below have no name on purpose, so a browser can never send them by itself.
const NOSCRIPT = '<noscript><p class="error">This page needs JavaScript to unlock your list on this device.</p></noscript>';

function gatePage(who) {
  return shell(who, "Sign in", `<main class="gate">
  <form class="gate-form" id="gate">
    <h1>Private page</h1>
    <p id="ask">Paste your password.</p>
    ${NOSCRIPT}
    <input type="text" autocomplete="username" value="${who.cookie}" hidden>
    <label for="password">Password</label>
    <input id="password" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false" aria-describedby="error" required autofocus>
    <p class="error" id="error" role="alert" hidden></p>
    <button class="btn btn--primary" type="submit">Open</button>
    <a id="lost" href="${who.base}/recover" hidden>Lost your password?</a>
  </form>
</main>`, `const kit=(${kit})(${JSON.stringify(who.base)});(${gate})(${JSON.stringify(who.base)},kit)`);
}

function changePage(who, recover) {
  return shell(who, recover ? "Reset your password" : "Choose your password", `<main class="gate gate--wide">
  <form class="gate-form" id="change">
    <h1>${recover ? "Reset your password" : "Make this page yours"}</h1>
    <p>${recover ? "Enter your recovery code and choose a new password. Your checks and dates come with you." : "Before you see your list, replace the password you were given with one only you know."}</p>
    ${NOSCRIPT}
    <div class="well">
      <h2>Once you save, the person who gave you this page has zero access to your password or your checks</h2>
      <ul>
        <li>They cannot see your new password. It never leaves this device, so there is nothing for them to look up.</li>
        <li>They cannot see what you check off, the dates you enter, or anything you change. It is all locked with your password first.</li>
        <li>${recover ? "Your old password and old recovery code stop working right away." : "The password they gave you stops working right away."}</li>
        <li>They cannot reset it or let you back in. If you lose both your password and your recovery code, your checks are gone for good.</li>
      </ul>
      <p>What they can still do: see that the page was visited and when, and delete everything in it. They also run the website, so they could change its code later. That is the one thing this lock cannot prevent.</p>
    </div>
    ${recover ? `<label for="code">Recovery code</label>
    <input id="code" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" required>` : ""}
    <input type="text" autocomplete="username" value="${who.cookie}" hidden>
    <label for="new">New password</label>
    <input id="new" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" passwordrules="minlength: 64; required: lower; required: upper; required: digit; allowed: special;" aria-describedby="rules" required>
    <ul class="rules" id="rules">
      <li data-rule="long">64 characters or more <span id="so-far"></span></li>
      <li data-rule="upper">An uppercase letter</li>
      <li data-rule="lower">A lowercase letter</li>
      <li data-rule="digit">A number</li>
      <li>Special characters are welcome</li>
    </ul>
    <div class="pair">
      <button class="btn" type="button" id="make">Make one for me</button>
      <button class="btn" type="button" id="copy-new">Copy it</button>
      <label class="tick"><input type="checkbox" id="show"> Show password</label>
    </div>
    <p class="hint">Save it in your password manager or notes before you go on.</p>
    <label for="again">New password again</label>
    <input id="again" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" required>
    <label for="email">Your email address (optional)</label>
    <input id="email" type="email" autocomplete="email" aria-describedby="email-why">
    <p class="hint" id="email-why">In case you lose your password. The next screen gives you a recovery code, and this lets you email it to yourself from your own email app. The address and the code are never sent to this website, so the person who gave you this page cannot see either one.</p>
    <label class="tick"><input type="checkbox" id="agree" required> <span>I understand that nobody can get my password back for me.</span></label>
    <p class="error" id="error" role="alert" hidden></p>
    <button class="btn btn--primary" type="submit" id="go">Save my password</button>
  </form>
  <section class="gate-form" id="done" hidden>
    <h1 tabindex="-1" id="done-title">Your password is set</h1>
    <p>Only you can open this page now. Keep this recovery code somewhere safe. It is the only way back in if you lose your password, and it is shown only once.</p>
    <p class="code" id="shown"></p>
    <a class="btn btn--primary" id="mail" hidden>Email it to myself</a>
    <p class="hint" id="mail-why" hidden>This opens your email app with the message written. You still have to press send.</p>
    <div class="pair">
      <button class="btn" type="button" id="copy-code">Copy the code</button>
      <a class="btn" id="file" download="recovery code.txt">Save as a file</a>
    </div>
    <label class="tick"><input type="checkbox" id="kept"> <span>I saved my recovery code.</span></label>
    <button class="btn btn--primary" type="button" id="open" disabled>Open my checklist</button>
  </section>
</main>`, `const kit=(${kit})(${JSON.stringify(who.base)});(${change})(${JSON.stringify(who.base)},kit,${recover})`);
}

function listPage(state, who) {
  const shown = who.vault ? { items: {}, sep: ["", 0] } : state; // locked checks can only be drawn in the browser
  const row = (i) => {
    const s = (shown.items[i.id] || [""])[0];
    return `<li class="row" data-id="${i.id}" data-state="${s}">
      <input class="check" type="checkbox" id="c-${i.id}"${s === "done" ? " checked" : ""}>
      <div class="what">
        <label for="c-${i.id}">${esc(i.t)}</label>
        <p>${esc(i.d)}</p>
        <p class="links">${i.links.map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(n)}</a>`).join("")}</p>
      </div>
      <div class="side">
        ${i.tag ? `<span class="tag${i.days || /^(Within|By|30 days)/.test(i.tag) ? " tag--on" : " tag--out"}">${esc(i.tag)}</span>` : ""}
        ${i.days ? `<span class="due" data-days="${i.days}"></span>` : ""}
        <button class="skip" type="button" aria-pressed="${s === "skip"}" aria-label="Not for me: ${esc(i.t)}">Not for me</button>
      </div>
    </li>`;
  };
  const body = `<header class="bar"><div class="container bar-in">
    <strong>Benefits checklist</strong>
    <span class="count" id="count" role="status"></span>
    <form method="post" action="${who.base}/logout" id="out"><button class="btn" type="submit">Sign out</button></form>
  </div></header>
<main class="container"${who.vault ? " hidden" : ""}>
  <div class="top">
    <div>
      <h1>What to sign up for</h1>
      <p class="lead">${esc(who.lead)}</p>
    </div>
    <div class="well">
      <label for="sep">${esc(who.dateLabel)}</label>
      <input id="sep" type="date" value="${shown.sep[0]}">
      <p class="hint">Add it to see your real deadlines below.</p>
    </div>
  </div>
  <div class="tools">
    <div class="filters" role="group" aria-label="Show">
      <button type="button" data-show="all" aria-pressed="true">All</button>
      <button type="button" data-show="todo" aria-pressed="false">To do</button>
      <button type="button" data-show="done" aria-pressed="false">Done</button>
      <button type="button" data-show="skip" aria-pressed="false">Not for me</button>
    </div>
    <p id="saved" role="status"></p>
  </div>
  <p id="empty" class="empty" hidden>Nothing here yet.</p>
  ${who.sections.map((s) => `<section class="group" id="${s.id}" aria-labelledby="h-${s.id}">
    <div class="group-head"><h2 id="h-${s.id}">${esc(s.title)}</h2>${s.note ? `<p>${esc(s.note)}</p>` : ""}</div>
    <ul class="ruled">${s.items.map(row).join("")}</ul>
  </section>`).join("\n")}
  <footer class="foot">
    ${who.vault ? "<p>Your checks and dates are locked with your password before they leave this device. The person who gave you this page cannot read them.</p>" : ""}
    <p>Having a hard time? The Veterans Crisis Line is open day and night. Dial <a href="tel:988">988</a> and press 1, or text 838255.</p>
    <p>Amounts and deadlines were checked on ${CHECKED} and can change. Confirm with the office before you count on them. VA benefits help is at <a href="tel:+18008271000">(800) 827 1000</a>.</p>
  </footer>
</main>`;
  if (who.vault) return shell(who, "Benefits checklist", body, `const kit=(${kit})(${JSON.stringify(who.base)});(${openVault})(${JSON.stringify(state)},${JSON.stringify(who.base)},kit,${client})`);
  return shell(who, "Benefits checklist", body, `const START=${JSON.stringify(state)};(${client.toString()})(START,${JSON.stringify(who.base)})`);
}

/* ---------- runs in the browser ---------- */

// locked: only on a vault page. Encrypts what is sent and what is kept on this device.
function client(state, base, locked) {
  const $ = (q) => document.querySelector(q);
  const rows = [...document.querySelectorAll(".row")];
  const KEY = base.slice(1);
  let show = "all", timer = 0, dirty = false;

  const merge = (a, b) => {
    const out = { items: { ...a.items }, sep: b.sep[1] > a.sep[1] ? b.sep : a.sep };
    for (const id in b.items) if (!out.items[id] || b.items[id][1] > out.items[id][1]) out.items[id] = b.items[id];
    return out;
  };
  const keep = () => { if (locked) return locked.keep(state); try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {} };
  const status = (id) => (state.items[id] || [""])[0];

  function draw() {
    let done = 0, skip = 0, seen = 0;
    for (const r of rows) {
      const s = status(r.dataset.id);
      r.dataset.state = s;
      r.querySelector(".check").checked = s === "done";
      r.querySelector(".skip").setAttribute("aria-pressed", s === "skip");
      if (s === "done") done++;
      if (s === "skip") skip++;
      r.hidden = !(show === "all" || (show === "todo" ? s === "" : s === show));
      if (!r.hidden) seen++;
      const due = r.querySelector(".due");
      if (due) due.textContent = deadline(Number(due.dataset.days), s);
    }
    for (const g of document.querySelectorAll(".group")) g.hidden = !g.querySelector(".row:not([hidden])");
    $("#empty").hidden = seen > 0;
    $("#count").textContent = done + " of " + (rows.length - skip) + " done";
    if ($("#sep") !== document.activeElement) $("#sep").value = state.sep[0];
  }

  function deadline(days, s) {
    if (!state.sep[0] || s) return "";
    const [y, m, d] = state.sep[0].split("-").map(Number);
    const end = new Date(y, m - 1, d + days), now = new Date();
    const left = Math.round((end - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
    const on = end.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    if (left < 0) return on + " has passed. Call and ask anyway.";
    return on + (left === 0 ? ", today" : ", " + left + (left === 1 ? " day left" : " days left"));
  }

  async function save() {
    timer = 0;
    dirty = false;
    try {
      if (locked) {
        state = merge(state, await locked.save(() => state, merge));
        keep();
        $("#saved").textContent = "Saved";
        return draw();
      }
      const r = await fetch(base + "/state", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(state), keepalive: true });
      if (r.status === 401) { dirty = true; $("#saved").textContent = "Signed out. Reload the page to sign in, and your checks will be kept."; return; }
      if (!r.ok) throw 0;
      state = merge(state, await r.json());
      keep();
      $("#saved").textContent = "Saved";
      draw();
    } catch (e) {
      dirty = true;
      if (e === 401) { $("#saved").textContent = "Signed out. Reload the page to sign in, and your checks will be kept."; return; }
      $("#saved").textContent = "Not saved online yet. Trying again soon.";
      if (!timer) timer = setTimeout(save, 15000);
    }
  }
  function change() {
    keep();
    draw();
    dirty = true;
    $("#saved").textContent = "Saving";
    clearTimeout(timer);
    timer = setTimeout(save, 1200);
  }
  function set(id, s) { state.items[id] = [s, Date.now()]; change(); }

  for (const r of rows) {
    const id = r.dataset.id;
    r.querySelector(".check").addEventListener("change", (e) => set(id, e.target.checked ? "done" : ""));
    r.querySelector(".skip").addEventListener("click", () => set(id, status(id) === "skip" ? "" : "skip"));
  }
  $("#sep").addEventListener("change", (e) => { state.sep = [e.target.value, Date.now()]; change(); });
  $(".filters").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    show = b.dataset.show;
    for (const x of e.currentTarget.children) x.setAttribute("aria-pressed", x === b);
    draw();
  });
  $("#out").addEventListener("submit", () => { if (locked) locked.forget(); try { localStorage.removeItem(KEY); } catch {} });
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState === "hidden") { if (dirty) { clearTimeout(timer); save(); } return; }
    if (dirty) return;
    if (locked) { try { state = merge(state, await locked.load()); keep(); draw(); } catch {} return; }
    try { const r = await fetch(base + "/state"); if (r.ok) { state = merge(state, await r.json()); keep(); draw(); } } catch {}
  });

  // Checks made while offline or signed out are still on this device. Send them up.
  try {
    const mine = locked ? locked.mine : JSON.parse(localStorage.getItem(KEY));
    if (mine && mine.items && mine.sep) {
      const both = merge(state, mine);
      if (JSON.stringify(merge(both, state)) !== JSON.stringify(state)) { state = both; change(); }
    }
  } catch {}
  keep();
  draw();
}

/* ---------- runs in the browser, locked page only ---------- */

function kit(base) {
  const te = new TextEncoder(), td = new TextDecoder();
  const hex = (u) => [...u].map((b) => b.toString(16).padStart(2, "0")).join("");
  const unhex = (s) => Uint8Array.from(s.match(/../g), (x) => parseInt(x, 16));
  const b64 = (u) => { let s = ""; for (const b of u) s += String.fromCharCode(b); return btoa(s); };
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const random = (n) => crypto.getRandomValues(new Uint8Array(n));
  const aes = (raw) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  const seal = async (key, bytes) => { const iv = random(12); return b64(iv) + "." + b64(new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes))); };
  const open = async (key, s) => { const [iv, ct] = s.split(".").map(unb64); return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct)); };

  // The unlocked key stays on this device so the password is not needed on every visit.
  // The browser will use it but will not show it to anyone.
  const store = (mode, run) => new Promise((yes, no) => {
    const o = indexedDB.open("checklist" + base, 1);
    o.onupgradeneeded = () => o.result.createObjectStore("k");
    o.onerror = () => no(o.error);
    o.onsuccess = () => {
      const tx = o.result.transaction("k", mode), q = run(tx.objectStore("k"));
      tx.oncomplete = () => { o.result.close(); yes(q.result); };
      tx.onabort = () => { o.result.close(); no(tx.error); };
    };
  });

  return {
    hex, unhex, random, aes, seal, open,
    tidy: (s) => s.trim().normalize("NFC"),
    sha: async (s) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(s)))),
    // One slow hash, split in two: half proves who you are, half unlocks the data.
    async derive(secret, salt) {
      const k = await crypto.subtle.importKey("raw", te.encode(secret), "PBKDF2", false, ["deriveBits"]);
      const u = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-512", salt: unhex(salt), iterations: 300000 }, k, 512));
      return { proof: hex(u.slice(0, 32)), key: await aes(u.slice(32)) };
    },
    // Padded, so the size does not hint at how much is checked off.
    sealState(key, o) { const s = JSON.stringify(o); return seal(key, te.encode(s.padEnd(Math.ceil(s.length / 8192) * 8192))); },
    async openState(key, s) { return JSON.parse(td.decode(await open(key, s))); },
    getKey: () => store("readonly", (s) => s.get("key")),
    putKey: (k) => store("readwrite", (s) => s.put(k, "key")),
    dropKey: () => store("readwrite", (s) => s.delete("key")),
    post: (path, body) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  };
}

async function gate(base, kit) {
  const $ = (q) => document.querySelector(q);
  const door = () => fetch(base + "/door").then((r) => r.json());
  const say = (s) => { $("#error").textContent = s; $("#error").hidden = !s; $("#password").setAttribute("aria-invalid", !!s); };
  door().then((d) => {
    $("#lost").hidden = !d.salt;
    if (!d.salt) $("#ask").textContent = "Paste the password you were given. You will choose your own next.";
  }).catch(() => {});
  $("#gate").addEventListener("submit", async (e) => {
    e.preventDefault();
    const b = $("#gate button"), pw = kit.tidy($("#password").value);
    say("");
    b.disabled = true;
    try {
      const { salt } = await door();
      const d = salt ? await kit.derive(pw, salt) : { proof: await kit.sha(pw) };
      const r = await kit.post("/enter", { proof: d.proof });
      if (r.status === 401) say("That password did not match. Copy the whole thing and try again.");
      else if (!r.ok) throw 0;
      else {
        const { key } = await r.json();
        if (key) await kit.putKey(await kit.aes(await kit.open(d.key, key)));
        return location.replace(base);
      }
    } catch { say("That did not go through. Check your connection and try again."); }
    b.disabled = false;
  });
}

function change(base, kit, recover) {
  const $ = (q) => document.querySelector(q);
  const say = (s, el) => { $("#error").textContent = s; $("#error").hidden = !s; if (el) el.focus(); };
  const pick = (set, n) => { let s = ""; while (s.length < n) for (const b of kit.random(n * 2)) if (b < 256 - (256 % set.length) && s.length < n) s += set[b % set.length]; return s; };
  const copy = async (b, s) => {
    const was = b.textContent;
    try { await navigator.clipboard.writeText(s); b.textContent = "Copied"; } catch { b.textContent = "Select and copy it by hand"; }
    setTimeout(() => { b.textContent = was; }, 2000);
  };
  const rules = { long: (s) => [...s].length >= 64, upper: (s) => /\p{Lu}/u.test(s), lower: (s) => /\p{Ll}/u.test(s), digit: (s) => /\d/.test(s) };
  const check = () => {
    const s = kit.tidy($("#new").value);
    for (const k in rules) $(`[data-rule=${k}]`).dataset.ok = rules[k](s);
    $("#so-far").textContent = s ? `(${[...s].length} so far)` : "";
    return Object.values(rules).every((f) => f(s));
  };
  const reveal = (on) => { $("#show").checked = on; for (const q of ["#new", "#again"]) $(q).type = on ? "text" : "password"; };

  $("#new").addEventListener("input", check);
  $("#show").addEventListener("change", (e) => reveal(e.target.checked));
  $("#copy-new").addEventListener("click", (e) => copy(e.target, $("#new").value));
  $("#make").addEventListener("click", () => {
    let s;
    do s = pick("ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%*+=?", 64); while (!Object.values(rules).every((f) => f(s)));
    $("#new").value = $("#again").value = s;
    reveal(true);
    check();
  });

  $("#change").addEventListener("submit", async (e) => {
    e.preventDefault();
    const pw = kit.tidy($("#new").value);
    say("");
    if (!check()) return say("Your new password needs at least 64 characters, with uppercase, lowercase and a number.", $("#new"));
    if (pw !== kit.tidy($("#again").value)) return say("The two passwords do not match.", $("#again"));
    const b = $("#go");
    b.disabled = true;
    b.textContent = "Locking it";
    try {
      const plain = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
      let state = { items: {}, sep: ["", 0] }, old;
      if (recover) {
        const { salt } = await fetch(base + "/door").then((r) => r.json());
        const d = await kit.derive(plain($("#code").value), salt);
        const r = await kit.post("/recover", { proof: d.proof });
        if (r.status === 401) { say("That recovery code did not match.", $("#code")); throw null; }
        if (!r.ok) throw 0;
        const got = await r.json();
        state = await kit.openState(await kit.aes(await kit.open(d.key, got.key)), got.data);
        old = d.proof;
      }
      const code = pick("ABCDEFGHJKMNPQRSTUVWXYZ23456789", 32), salt = kit.hex(kit.random(16)), raw = kit.random(32);
      const [mine, spare, key] = await Promise.all([kit.derive(pw, salt), kit.derive(code, salt), kit.aes(raw)]);
      const r = await kit.post("/change", { salt, old, proof: mine.proof, rproof: spare.proof, key: await kit.seal(mine.key, raw), rkey: await kit.seal(spare.key, raw), data: await kit.sealState(key, state) });
      if (r.status === 401 || r.status === 409) { say("This page changed since you opened it. Reload and sign in again."); throw null; }
      if (!r.ok) throw 0;
      try { await kit.putKey(key); } catch {}
      done(code.match(/.{4}/g).join(" "), $("#email").value.trim());
    } catch (x) {
      if (x !== null) say("That did not go through, so nothing was changed. Check your connection and try again.");
      b.disabled = false;
      b.textContent = "Save my password";
    }
  });

  function done(code, email) {
    const at = location.origin + base;
    const note = `Recovery code for my private checklist:\n\n${code}\n\nIf I lose my password, go to ${at}/recover and enter this code.\nAnyone with this code can open my checklist, so keep it private.`;
    $("#shown").textContent = code;
    $("#file").href = URL.createObjectURL(new Blob([note.replace(/\n/g, "\r\n")], { type: "text/plain" }));
    if (email) {
      $("#mail").href = `mailto:${encodeURIComponent(email).replace("%40", "@")}?subject=${encodeURIComponent("My checklist recovery code")}&body=${encodeURIComponent(note.replace(/\n/g, "\r\n"))}`;
      $("#mail").hidden = $("#mail-why").hidden = false;
    }
    $("#change").reset();
    $("#change").hidden = true;
    $("#done").hidden = false;
    scrollTo(0, 0);
    $("#done-title").focus();
    $("#copy-code").addEventListener("click", (e) => copy(e.target, code));
    $("#kept").addEventListener("change", (e) => { $("#open").disabled = !e.target.checked; });
    $("#open").addEventListener("click", () => location.replace(base));
  }
}

async function openVault(first, base, kit, client) {
  const KEY = base.slice(1) + ":locked";
  let key, rev = first.rev, state, mine;
  try { key = await kit.getKey(); state = await kit.openState(key, first.data); } catch {
    // Signed in, but this browser no longer has the key. Ask for the password again.
    return document.querySelector("#out").requestSubmit();
  }
  try { mine = await kit.openState(key, localStorage.getItem(KEY)); } catch {}
  document.querySelector("main").hidden = false;
  client(state, base, {
    mine,
    keep(s) { kit.sealState(key, s).then((x) => localStorage.setItem(KEY, x)).catch(() => {}); },
    forget() { try { localStorage.removeItem(KEY); } catch {} kit.dropKey().catch(() => {}); },
    async load() {
      const r = await fetch(base + "/state");
      if (!r.ok) throw r.status;
      const got = await r.json();
      const s = await kit.openState(key, got.data);
      rev = got.rev;
      return s;
    },
    // If another device saved first, fold its changes in and try again.
    async save(now, merge) {
      let s = now();
      for (let i = 0; i < 5; i++) {
        const r = await fetch(base + "/state", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rev, data: await kit.sealState(key, s) }), keepalive: true });
        if (r.ok) { rev = (await r.json()).rev; return s; }
        if (r.status !== 409) throw r.status;
        const got = await r.json();
        s = merge(await kit.openState(key, got.data), merge(s, now()));
        rev = got.rev;
      }
      throw 0;
    },
  });
}

/* ---------- styles ---------- */

const CSS = `/* Hallmark · shape: app screen · genre: editorial · theme: Ink (deal 1/3, seed private-benefits-checklist-newly-971e·a2d4f333·2026-12-27·r0)
 * nav: top bar with progress and sign out · signature: the ruled ledger whose rows turn a separation date into real deadlines · states: to do, done, not for me, empty, saving, save failed, wrong password · ink: paper
 * axes: light/grotesk-sans/chromatic-teal · posture: restrained · contrast: pass · v2.0.0 */
/* Hallmark · pre-emit critique: P4 H4 E4 S5 R5 V4 · weakest: E, long rows; capped the text and kept one ruled list per topic */
/* Hallmark · waive 22 · ink and greys at zero chroma · a notice board is printed in plain black */
:root {
  color-scheme: light;
  --space-2xs: 4px; --space-xs: 8px; --space-sm: 12px; --space-md: 16px; --space-lg: 24px; --space-xl: 40px; --space-2xl: 64px; --space-3xl: 96px;
  --text-xs: 0.8125rem; --text-sm: 0.875rem; --text-md: 1rem; --text-section: 1.44rem; --text-display: 2.074rem;
  --dur-micro: 120ms;
  --container: 1040px; --gutter: 24px;
  --color-paper: oklch(99.5% 0.003 100); --color-paper-2: oklch(97% 0.004 100); --color-paper-3: oklch(94% 0.006 100);
  --color-ink: oklch(16% 0 0); --color-ink-2: oklch(28% 0 0); --color-muted: oklch(44% 0 0);
  --color-rule: oklch(89% 0.004 100); --color-edge: oklch(60% 0 0);
  --color-accent: oklch(50% 0.095 188); --color-accent-soft: oklch(93% 0.05 190); --color-accent-soft-ink: oklch(27% 0.045 190);
  --color-focus: oklch(50% 0.095 188); --color-error: oklch(48% 0.19 27);
  --font-body: "Epilogue", ui-sans-serif, system-ui, sans-serif; --font-display: var(--font-body);
  --radius-card: 12px; --radius-ctl: 10px; --radius-pill: 999px;
}
*, *::before, *::after { box-sizing: border-box; }
html, body { overflow-x: clip; }
html { scrollbar-color: var(--color-muted) var(--color-paper); accent-color: var(--color-accent); caret-color: var(--color-accent); scroll-padding-top: var(--space-3xl); -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--color-paper); color: var(--color-ink); font-family: var(--font-body); font-size: var(--text-md); line-height: 1.55; -webkit-font-smoothing: antialiased; }
::selection { background: var(--color-accent-soft); color: var(--color-accent-soft-ink); }
:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
[hidden] { display: none !important; }
h1, h2 { margin: 0; font-family: var(--font-display); font-weight: 700; letter-spacing: -0.04em; line-height: 1.1; overflow-wrap: break-word; min-width: 0; text-wrap: balance; }
h1 { font-size: var(--text-display); } h2 { font-size: var(--text-section); }
p { margin: 0; color: var(--color-ink-2); text-wrap: pretty; max-width: 65ch; }
a { color: inherit; font-weight: 600; text-decoration-thickness: 1px; text-underline-offset: 0.16em; transition: text-decoration-color var(--dur-micro); }
a:hover { text-decoration-color: var(--color-accent); color: var(--color-accent); }
a:active { color: var(--color-ink); }
button, input { font: inherit; color: inherit; }
button { cursor: pointer; }
.container { width: 100%; max-width: var(--container); margin-inline: auto; padding-inline: var(--gutter); }

.btn { white-space: nowrap; min-height: 40px; padding: var(--space-xs) var(--space-md); border: 1px solid var(--color-rule); border-radius: var(--radius-ctl); background: var(--color-paper-2); font-weight: 600; font-size: var(--text-sm); }
.btn:hover { background: var(--color-paper-3); } .btn:active { border-color: var(--color-ink); }
.btn--primary { min-height: 48px; background: var(--color-ink); border-color: var(--color-ink); color: var(--color-paper); font-size: var(--text-md); }
.btn--primary:hover { background: var(--color-ink-2); }
.well { background: var(--color-paper-2); border: 1px solid var(--color-rule); border-radius: var(--radius-card); padding: var(--space-md); }
input:is([type="date"], [type="password"], [type="text"], [type="email"]) { width: 100%; min-height: 48px; padding: var(--space-xs) var(--space-sm); border: 1px solid var(--color-edge); border-radius: var(--radius-ctl); background: var(--color-paper); }
input[aria-invalid="true"] { border-color: var(--color-error); }

.bar { position: sticky; top: 0; z-index: 10; background: var(--color-paper); border-bottom: 1px solid var(--color-ink); }
.bar-in { display: flex; align-items: center; gap: var(--space-md); min-height: 64px; }
.bar form { margin: 0; } .bar strong { line-height: 1.25; }
.count { margin-left: auto; font-size: var(--text-sm); font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }

.top { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: var(--space-xl); align-items: start; padding-block: var(--space-2xl) var(--space-xl); }
.lead { margin-top: var(--space-md); max-width: 48ch; }
.well label, .gate-form label { display: block; font-weight: 600; font-size: var(--text-sm); margin-bottom: var(--space-xs); }
.hint { margin-top: var(--space-xs); font-size: var(--text-sm); color: var(--color-muted); }

.tools { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-sm); }
.filters { display: flex; flex-wrap: wrap; gap: var(--space-xs); }
.filters button { min-height: 44px; padding: var(--space-xs) var(--space-md); border: 1px solid var(--color-rule); border-radius: var(--radius-pill); background: transparent; font-size: var(--text-sm); font-weight: 600; }
.filters button:hover { background: var(--color-paper-2); } .filters button:active { background: var(--color-paper-3); }
.filters button[aria-pressed="true"] { background: var(--color-ink); border-color: var(--color-ink); color: var(--color-paper); }
#saved { font-size: var(--text-sm); color: var(--color-muted); min-height: 1.55em; }
.empty { padding-block: var(--space-2xl); }

.group { margin-top: var(--space-2xl); }
.group-head { display: grid; gap: var(--space-xs); margin-bottom: var(--space-md); }
.ruled { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--color-ink); }
.row { display: grid; grid-template-columns: 28px minmax(0, 1fr) 200px; column-gap: var(--space-md); padding-block: var(--space-lg); border-bottom: 1px solid var(--color-rule); }
.check { appearance: none; width: 28px; height: 28px; margin: 0; border: 2px solid var(--color-ink); border-radius: 8px; background: var(--color-paper); cursor: pointer; display: grid; place-content: center; position: relative; }
.check::after { content: ""; position: absolute; inset: -10px; }
.check::before { content: ""; width: 7px; height: 13px; margin-top: calc(-1 * var(--space-2xs)); border: solid var(--color-paper); border-width: 0 3px 3px 0; transform: rotate(45deg); opacity: 0; }
.check:hover { background: var(--color-accent-soft); }
.check:checked { background: var(--color-accent); border-color: var(--color-accent); }
.check:checked::before { opacity: 1; }
.what label { display: block; font-weight: 600; font-size: 1.125rem; line-height: 1.35; padding-block: 2px; cursor: pointer; }
.what p { margin-top: var(--space-2xs); }
.what .links { display: flex; flex-wrap: wrap; gap: 0 var(--space-lg); margin-top: var(--space-xs); }
.links a { padding-block: var(--space-xs); }
.side { display: flex; flex-direction: column; align-items: flex-end; gap: var(--space-xs); text-align: right; }
.tag { display: inline-block; padding: var(--space-2xs) var(--space-sm); border-radius: var(--radius-pill); font-size: var(--text-xs); font-weight: 600; line-height: 1.4; }
.tag--on { background: var(--color-ink); color: var(--color-paper); }
.tag--out { box-shadow: inset 0 0 0 1px var(--color-edge); color: var(--color-muted); }
.due { font-size: var(--text-sm); font-weight: 600; font-variant-numeric: tabular-nums; }
.due:empty { display: none; }
.skip { min-height: 44px; padding: 0 var(--space-xs); margin-right: calc(-1 * var(--space-xs)); border: 0; border-radius: var(--radius-ctl); background: transparent; font-size: var(--text-sm); color: var(--color-muted); text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 0.16em; }
.skip:hover { color: var(--color-ink); } .skip:active { background: var(--color-paper-3); }
.skip[aria-pressed="true"] { color: var(--color-ink); font-weight: 600; }
.row[data-state="done"] label { color: var(--color-muted); }
.row:is([data-state="done"], [data-state="skip"]) .what p:not(.links) { display: none; }
.row[data-state="skip"] :is(label, .links) { color: var(--color-muted); }
.row[data-state="skip"] :is(.check, .what, .tag) { opacity: 0.4; }
.row[data-state="skip"] :is(.what label, .links a, .tag) { text-decoration: line-through; text-decoration-thickness: 2px; }
.row[data-state="skip"] :is(.check, .what):is(:hover, :focus-within, :focus-visible) { opacity: 0.75; }

.foot { display: grid; gap: var(--space-md); margin-block: var(--space-3xl) var(--space-2xl); padding-top: var(--space-lg); border-top: 1px solid var(--color-ink); }

.gate { min-height: 100dvh; display: grid; place-items: center; padding: var(--space-lg) var(--gutter); }
.gate-form { width: 100%; max-width: 380px; display: grid; gap: var(--space-xs); }
.gate-form label { margin: var(--space-md) 0 0; }
.gate-form .btn { margin-top: var(--space-md); }
.gate-form .btn[disabled] { opacity: 0.55; cursor: progress; }
.gate-form > a { justify-self: start; padding-block: var(--space-sm); font-size: var(--text-sm); }
.gate--wide .gate-form { max-width: 560px; }
.gate-form .well { margin-block: var(--space-md) var(--space-xs); display: grid; gap: var(--space-sm); }
.gate-form h2 { font-size: 1.125rem; letter-spacing: -0.02em; line-height: 1.3; }
.gate-form ul { margin: 0; padding-left: 1.2em; display: grid; gap: var(--space-xs); color: var(--color-ink-2); }
.gate-form li::marker { color: var(--color-ink); }
.rules { font-size: var(--text-sm); }
.rules li[data-ok="true"] { color: var(--color-accent); font-weight: 600; }
.pair { display: flex; flex-wrap: wrap; gap: var(--space-xs) var(--space-md); align-items: center; }
.gate-form .pair .btn { margin-top: 0; min-height: 44px; }
.gate-form .tick { display: grid; grid-template-columns: 24px minmax(0, 1fr); gap: var(--space-sm); align-items: start; padding-block: var(--space-sm); font-weight: 400; margin: 0; cursor: pointer; }
.tick input { width: 24px; height: 24px; margin: 0; }
.code { padding: var(--space-md); border: 1px solid var(--color-ink); border-radius: var(--radius-ctl); background: var(--color-paper); color: var(--color-ink); font-family: ui-monospace, "SFMono-Regular", Consolas, monospace; font-size: 1.125rem; font-weight: 600; line-height: 1.7; user-select: all; }
a.btn { display: inline-grid; place-items: center; text-decoration: none; }
a.btn--primary:hover { color: var(--color-paper); }
.error { color: var(--color-error); font-size: var(--text-sm); }

@media (max-width: 48rem) {
  :root { --gutter: 16px; }
  .top { grid-template-columns: minmax(0, 1fr); gap: var(--space-lg); padding-block: var(--space-xl) var(--space-lg); }
  .row { grid-template-columns: 28px minmax(0, 1fr); }
  .side { grid-column: 2; flex-flow: row wrap; align-items: center; justify-content: space-between; gap: var(--space-2xs) var(--space-sm); text-align: left; }
  .bar-in { gap: var(--space-sm); } .bar strong { font-size: var(--text-sm); }
  .side .skip { margin-left: auto; }
  .due { order: 3; width: 100%; }
}
@media (prefers-reduced-motion: reduce) { * { transition-duration: 0.01ms !important; } }
@media print { .bar form, .tools, .skip, .well { display: none; } .bar { position: static; } .row { break-inside: avoid; padding-block: var(--space-sm); } }
`;

// Epilogue (SIL Open Font License), Latin subset.
const FONT = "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";
