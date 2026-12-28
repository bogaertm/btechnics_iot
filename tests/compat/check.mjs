// Compatibiliteitstest Btechnics IOT tegen een echte HA container.
// Doet de onboarding via de API, installeert de integratie, en controleert dan
// de server (HTTP) en de interface (Playwright, ingelogd). Exit 1 bij een fout.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const BASE = process.env.HA_URL || "http://localhost:8123";
// v1.55.0: "hacs" tot HA 2026.10, "marketplace" vanaf 2026.11 (zie run.sh)
const STORE = process.env.BT_STORE || "hacs";
const CLIENT_ID = BASE + "/";
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const COMP = path.join(ROOT, "custom_components/btechnics_branding");

const results = [];
const ok = (name, pass, detail = "") => {
  results.push({ name, pass, detail });
  console.log(`${pass ? "OK  " : "FOUT"}  ${name}${detail ? "  (" + detail + ")" : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(url, maxS = 600) {
  for (let i = 0; i < maxS / 5; i++) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(5000) }); if (r.status < 500) return true; } catch {}
    await sleep(5000);
  }
  return false;
}

// ---------------------------------------------------------------- opstart
if (!(await waitFor(BASE + "/api/onboarding"))) {
  ok("HA start op", false, "geen antwoord na 10 minuten");
  process.exit(1);
}
ok("HA start op", true);

// ---------------------------------------------------------------- onboarding
let r = await fetch(BASE + "/api/onboarding/users", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ client_id: CLIENT_ID, name: "Test", username: "test", password: "test12345", language: "nl" }),
});
const { auth_code } = await r.json();
r = await fetch(BASE + "/auth/token", {
  method: "POST",
  body: new URLSearchParams({ grant_type: "authorization_code", code: auth_code, client_id: CLIENT_ID }),
});
const tokens = await r.json();
const H = { authorization: "Bearer " + tokens.access_token, "content-type": "application/json" };
await fetch(BASE + "/api/onboarding/core_config", { method: "POST", headers: H, body: "{}" });
await fetch(BASE + "/api/onboarding/analytics", { method: "POST", headers: H, body: "{}" });
await fetch(BASE + "/api/onboarding/integration", {
  method: "POST", headers: H, body: JSON.stringify({ client_id: CLIENT_ID, redirect_uri: BASE + "/?auth_callback=1" }),
});
ok("Onboarding via API", !!tokens.access_token);

// ---------------------------------------------------------------- integratie
r = await fetch(BASE + "/api/config/config_entries/flow", { method: "POST", headers: H, body: JSON.stringify({ handler: "btechnics_branding" }) });
let flow = await r.json();
if (flow.type === "form") {
  r = await fetch(BASE + "/api/config/config_entries/flow/" + flow.flow_id, { method: "POST", headers: H, body: "{}" });
  flow = await r.json();
}
ok("Integratie installeert", flow.type === "create_entry", flow.type + " " + (flow.reason || ""));
await sleep(8000);

// ---------------------------------------------------------------- HTTP
const text = async (u, h = {}) => (await fetch(BASE + u, { headers: h })).text();
const bytes = async (u) => Buffer.from(await (await fetch(BASE + u)).arrayBuffer());

const man = JSON.parse(await text("/manifest.json"));
ok("Manifest: naam", man.name === "Btechnics IOT", man.name);
ok("Manifest: iconen", (man.icons || []).every((i) => i.src.startsWith("/btechnics_branding/")));
// v1.54.0: versie op de drie plaatsen gelijk
{
  const mv = JSON.parse(fs.readFileSync(path.join(COMP, "manifest.json"), "utf8")).version;
  const pv = (fs.readFileSync(path.join(COMP, "__init__.py"), "utf8").match(/^_BT_VERSION = "([^"]+)"/m) || [])[1];
  const jv = (fs.readFileSync(path.join(COMP, "btechnics-branding.js"), "utf8").match(/^const BT_VERSION = "([^"]+)";/m) || [])[1];
  ok("Versie 1.54.0: manifest, __init__.py en script gelijk", mv === pv && pv === jv, JSON.stringify({ mv, pv, jv }));
}
// v1.53.0: installeren als PWA, nooit de Home Assistant app voorstellen
ok("Manifest 1.53.0: PWA, geen HA-app", man.prefer_related_applications === false && !man.related_applications && !man.screenshots && man.display === "standalone" && man.scope === "/" && man.description === "Btechnics IOT" && man.lang === "nl", JSON.stringify({ p: man.prefer_related_applications, r: man.related_applications, s: man.screenshots, d: man.display, sc: man.scope, de: man.description, l: man.lang }));
// v1.52.0: nieuw app-icoon, any en maskable apart, geversioneerd, petrol als thema
{
  const ic = man.icons || [];
  const any = ic.filter((i) => i.purpose === "any").map((i) => i.sizes).sort().join();
  const mask = ic.filter((i) => i.purpose === "maskable").map((i) => i.sizes).sort().join();
  ok("Manifest 1.51: any en maskable 192 en 512", any === "192x192,512x512" && mask === "192x192,512x512" && ic.every((i) => /\?v=1\.62\.6$/.test(i.src)), JSON.stringify(ic));
  const m512 = ic.find((i) => i.purpose === "maskable" && i.sizes === "512x512");
  ok("Manifest 1.51: maskable bestand klopt", !!m512 && (await bytes(m512.src)).equals(fs.readFileSync(path.join(COMP, "app-icon-maskable-512.png"))));
  ok("Manifest 1.51: themakleur petrol #04212b", String(man.theme_color).toLowerCase() === "#04212b" && String(man.background_color).toLowerCase() === "#04212b", man.theme_color + " " + man.background_color);
}

const index = await text("/");
ok("Index: onze CSS", index.includes("bt-hide"));
ok("Index: titel", index.includes("<title>Btechnics IOT</title>"));
ok("Index: opstartlogo", index.includes("/btechnics_branding/logo.svg") && !index.includes("home-assistant-logo-loading.svg"));
ok("Index: naam beginscherm", !index.includes('content="Home Assistant"'));
ok("Index: Btechnics script geladen", index.includes("/btechnics_branding/btechnics-branding.js"));
ok("Index: script een keer, met versie in het adres", (index.match(/import\("[^"]*btechnics-branding\.js[^"]*"\)/g) || []).join() === 'import("/btechnics_branding/btechnics-branding.js?v=1.62.6")' && !/btechnics-branding\.js(?!\?v=1\.62\.6)/.test(index));

const auth = await text("/auth/authorize?response_type=code&client_id=" + encodeURIComponent(CLIENT_ID) + "&redirect_uri=" + encodeURIComponent(CLIENT_ID));
ok("Aanmeldscherm: script en titel", auth.includes("btechnics-branding.js") && auth.includes("Btechnics IOT"));
ok("Aanmeldscherm: script een keer, met versie in het adres", (auth.match(/btechnics-branding\.js/g) || []).length === 1 && auth.includes('src="/btechnics_branding/btechnics-branding.js?v=1.62.6"'));

const icon = fs.readFileSync(path.join(COMP, "app-icon-192.png"));
ok("Static favicon vervangen", (await bytes("/static/icons/favicon-192x192.png")).equals(icon));
ok("Static maskable icoon vervangen", (await bytes("/static/icons/maskable_icon-192x192.png")).equals(fs.readFileSync(path.join(COMP, "app-icon-maskable-192.png"))));
// v1.52.0: iPhone krijgt een vierkant icoon zonder transparantie
{
  const apple = fs.readFileSync(path.join(COMP, "app-icon-apple-180.png"));
  const link = (index.match(/rel="apple-touch-icon"[^>]*href="([^"]+)"|href="([^"]+)"[^>]*rel="apple-touch-icon"/) || []);
  const href = link[1] || link[2] || "";
  ok("iPhone: apple-touch-icon is het iOS-icoon", /^\/btechnics_branding\/app-icon-apple-180\.png\?v=1\.62\.6$/.test(href) && (await bytes(href)).equals(apple), href);
  ok("iPhone: oud HA-adres geeft ook het iOS-icoon", (await bytes("/static/icons/favicon-apple-180x180.png")).equals(apple));
  ok("Safari: geen mask-icon meer in de HTML, oud adres geeft het app-icoon", !/rel="mask-icon"/.test(index) && (await bytes("/static/icons/mask-icon.svg")).equals(fs.readFileSync(path.join(COMP, "app-icon.svg"))));
  const lsvg = fs.readFileSync(path.join(COMP, "logo.svg"));
  ok("v1.52.0: logo altijd licht, geen donkere versie", (await bytes("/btechnics_branding/logo.svg?v=1.62.6")).equals(lsvg) && !/prefers-color-scheme/.test(lsvg.toString()) && !fs.existsSync(path.join(COMP, "logo-dark.svg")) && fs.readFileSync(path.join(COMP, "brand/dark_logo.png")).equals(fs.readFileSync(path.join(COMP, "brand/logo.png"))));
  ok("Index: theme-color petrol #04212b", /name="theme-color" content="#04212b"/i.test(index), (index.match(/name="theme-color"[^>]*/) || [""])[0]);
}
// Pagina's van andere integraties houden hun eigen headers en cookies
{
  const haal = async (u) => { const r = await fetch(BASE + u); return { r, t: await r.text(), eigen: r.headers.get("cache-control") === "no-store" && r.headers.get("x-eigen") === "1" && /^sessie=abc;.*HttpOnly/i.test(r.headers.getSetCookie().join()) }; };
  const gewoon = await haal("/bt_test_pagina"), csp = await haal("/bt_test_csp");
  ok("Pagina van andere integratie: headers en cookie blijven, inhoud past bij de lengte", gewoon.r.status === 200 && gewoon.eigen && gewoon.r.headers.get("etag") === null && /hallo<\/body>/.test(gewoon.t), JSON.stringify([...gewoon.r.headers]));
  ok("Pagina met eigen CSP: volledig ongemoeid", csp.r.status === 200 && csp.eigen && csp.r.headers.get("content-security-policy") === "default-src 'none'" && csp.t === "<!doctype html><html><head><title>Portaal</title></head><body>hallo</body></html>", JSON.stringify([...csp.r.headers]));
  for (const [soort, set] of [["latin", "latin1"], ["fout", "latin1"], ["gzip", "utf-8"]]) {
    const r = await fetch(BASE + "/bt_test_rauw/" + soort);
    const buf = Buffer.from(await r.arrayBuffer());
    const t = new TextDecoder(/utf-8/.test(r.headers.get("content-type")) ? "utf-8" : set).decode(buf);
    ok(`Pagina van andere integratie (${soort}): geen fout, tekst juist`, r.status === 200 && t.includes("<title>Één</title>") && t.includes("hallo"), r.status + " " + t.slice(-60));
  }
  const vast = await fetch(BASE + "/onboarding.html");
  ok("Vaste pagina met onze scripts: niet lang in de cache", vast.status === 200 && (await vast.text()).includes("bt-hide") && !/max-age=[1-9]/.test(vast.headers.get("cache-control") || ""), vast.status + " " + vast.headers.get("cache-control"));
}
// v1.52.0: altijd licht, ook op een toestel in donkere modus
for (const [naam, html] of [["index", index], ["aanmeldscherm", auth]]) {
  const head = html.slice(html.indexOf("<head>"), html.indexOf("<head>") + 400);
  ok("Altijd licht: " + naam + " zonder donkere CSS, color-scheme licht, script vooraan",
    !/prefers-color-scheme\s*:\s*dark\s*\)/.test(html.replace(/\/\*bt-licht\*\/[\s\S]*?<\/script>/, "")) &&
    !/name="color-scheme" content="[^"]*dark/.test(html) && /^<head><script>\/\*bt-licht\*\//.test(head), head.slice(0, 80));
}
// v1.40.0: geen HA-icoonadressen meer in de HTML (een browser kan die nog bewaard hebben)
const authIcons = [...auth.matchAll(/(?:src|href)="([^"]*(?:icon|favicon)[^"]*)"/g)].map((m) => m[1]);
const idxIcons = [...index.matchAll(/(?:src|href)="([^"]*(?:icon|favicon)[^"]*)"/g)].map((m) => m[1]);
ok("Iconen: geen HA-adressen in index en aanmeldscherm", ![...authIcons, ...idxIcons].some((u) => /\/static\/icons\/favicon/.test(u)), JSON.stringify([...authIcons, ...idxIcons]));
const ico = fs.readFileSync(path.join(COMP, "favicon.ico"));
const vIco = authIcons.find((u) => u.startsWith("/btechnics_branding/favicon.ico?v="));
const vPng = authIcons.find((u) => u.startsWith("/btechnics_branding/app-icon-192.png?v="));
ok("Iconen: nieuwe adressen geven het Btechnics icoon", !!vIco && !!vPng && (await bytes(vIco)).equals(ico) && (await bytes(vPng)).equals(icon), `${vIco} ${vPng}`);
// v1.41.0: links van het aanmeldscherm al op de server naar Btechnics
{
  const bundel = (auth.match(/\/frontend_latest\/authorize\.[0-9a-f]+\.js/) || [])[0];
  const js = bundel ? await text(bundel) : "";
  ok("Aanmeldscherm: geen home-assistant.io links in de code", !!bundel && js.length > 10000 && !/home-assistant\.io\/(docs\/authentication|docs\/locked_out|android|iOS)/.test(js) && js.includes("https://btechnics.be/"), bundel);
}
const logo = fs.readFileSync(path.join(COMP, "logo.svg"));
ok("Static HA logo vervangen", (await bytes("/static/images/home-assistant-logo-loading.svg")).equals(logo));

const cfg = await (await fetch(BASE + "/api/btechnics_branding/config")).json().catch(() => null);
ok("Config API", !!cfg && "zoom_desktop" in cfg);
// v1.57.0 (audit 13/12): de zijbalktekst kan een naam of adres bevatten en is niet meer publiek
ok("Config API zonder aanmelding toont geen zijbalktekst", !!cfg && !("sidebar_text" in cfg) && !("sidebar_text_size" in cfg), JSON.stringify(cfg));

// ---------------------------------------------------------------- frontend bundel
// Tekenreeksen waar de branding op steunt. Verdwijnt er een, dan heeft HA iets
// hernoemd en werkt die aanpassing stil niet meer.
const where = spawnSync("docker", ["exec", "bt-ha", "python3", "-c", "import hass_frontend;print(hass_frontend.where())"], { encoding: "utf8" }).stdout.trim();
if (where) {
  const grep = (needle, sub) => spawnSync("docker", ["exec", "bt-ha", "grep", "-rlF", needle, where + "/" + sub], { encoding: "utf8" }).stdout.trim().length > 0;
  const needles = [
    ["index.html", "home-assistant-logo-loading.svg", "opstartlogo in index.html"],
    ["index.html", 'name="apple-mobile-web-app-title"', "naam beginscherm"],
    ["index.html", "ha-launch-screen", "opstartscherm"],
    ["frontend_latest", "home-assistant-main", "hoofdelement"],
    ["frontend_latest", "ha-sidebar", "zijbalk"],
    ["frontend_latest", "m12.151 1.5882", "vorm HA logo"],
    ["frontend_latest", "frontend/set_system_data", "enquete opslag"],
    ["frontend_latest", "cloud-discover", "cloud promo"],
    ["frontend_latest", "ha-tip", "tip balk"],
    ["frontend_latest", "/api/brands/", "brands API"], // 2026.11: /api/brands/${e}/${s}
  ];
  for (const [sub, n, label] of needles) ok("Frontend bevat: " + label, grep(n, sub), n);
} else {
  ok("Frontend map gevonden", false);
}

// ---------------------------------------------------------------- interface
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const stored = {
  ...tokens, hassUrl: BASE, clientId: CLIENT_ID,
  expires: Date.now() + tokens.expires_in * 1000,
};
await ctx.addInitScript((t) => { localStorage.setItem("hassTokens", JSON.stringify(t)); }, stored);
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => { if (/btechnics/i.test(e.stack || "")) errors.push(e.message); });

const AUDIT = () => {
  const out = { text: [], icons: 0, cloud: 0 };
  const EDIT = ".cm-editor, [contenteditable], textarea, input, pre, code";
  const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
  const walk = (root) => {
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n;
    while ((n = tw.nextNode())) {
      const p = n.parentElement;
      if (/Home Assistant/.test(n.textContent) && p && !p.closest(EDIT) && vis(p)) out.text.push(n.textContent.trim().slice(0, 80));
    }
    for (const e of root.querySelectorAll("*")) {
      if (e.tagName === "HA-SVG-ICON" && String(e.path || "").startsWith("m12.151 1.5882") && !e.shadowRoot?.querySelector(".bt-inline-logo") && vis(e)) out.icons++;
      if (e.tagName === "A" && e.getAttribute("href") === "/config/cloud" && vis(e)) out.cloud++;
      if (e.shadowRoot) walk(e.shadowRoot);
    }
  };
  walk(document);
  return out;
};

// v1.37.0: zelfcontrole op een nog niet bevestigde versie (nog geen scherm geladen)
{
  const hs = async () => await (await fetch(BASE + "/api/btechnics_branding/health", { headers: H })).json();
  const post = (p) => fetch(BASE + "/api/btechnics_branding/health", { method: "POST", headers: H, body: JSON.stringify({ problems: p }) });
  const dry = async () => (await (await fetch(BASE + "/api/services/btechnics_branding/run_updates?return_response", { method: "POST", headers: H, body: JSON.stringify({ dry_run: true }) })).json()).service_response || {};
  const s0 = await hs();
  await fetch(BASE + "/api/btechnics_branding/health", { method: "POST", headers: H, body: JSON.stringify({ problems: ["sidebar"], client: { user: "Testscherm", agent: "touchkio/1.6.0 <script>", page: "/home", screen: "800x480", found: "main,drawer,-sidebar,-shadow,-title" } }) });
  await sleep(500);
  const s1 = await hs(); const d1 = await dry();
  const lp = s1.laatste_probleem || {};
  ok("Zelfcontrole: welk scherm het meldt wordt bewaard", lp.user === "Testscherm" && /touchkio/.test(lp.agent) && !/[<>]/.test(lp.agent) && lp.screen === "800x480" && /-sidebar/.test(lp.found) && !!lp.ip, JSON.stringify(lp));
  ok("Zelfcontrole: nieuwe versie, probleem geeft melding", s0.bevestigd === false && s1.problems.includes("sidebar"), JSON.stringify([s0.bevestigd, s1.problems]));
  ok("Stopt bij probleem met branding", d1.branding_probleem === true, JSON.stringify(d1));
}

// v1.38.0: het scherm zelf moet "alles ok" melden (niet de test via de API)
const paginaMeldingen = [];
page.on("request", (q) => { if (q.url().includes("btechnics_branding/health") && q.method() === "POST") paginaMeldingen.push(q.postData()); });
await page.goto(BASE + "/config/dashboard");
await sleep(25000); // zelfcontrole
const ui = await page.evaluate(async () => {
  const ha = document.querySelector("home-assistant");
  const hass = ha.hass;
  const sb = ha.shadowRoot.querySelector("home-assistant-main")?.shadowRoot?.querySelector("ha-sidebar")?.shadowRoot;
  const issues = await hass.callWS({ type: "repairs/list_issues" }).catch(() => ({ issues: [] }));
  return {
    title: document.title,
    sidebarLogo: !!sb?.querySelector(".bt-sidebar-logo"),
    sidebarLogoSrc: sb?.querySelector(".bt-sidebar-logo")?.getAttribute("src") || "",
    dark: ha.hass?.themes?.darkMode,
    appleLink: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href") || "",
    iconLinks: [...document.querySelectorAll('link[rel~="icon"]')].map((l) => l.getAttribute("href")),
    sidebarText: sb?.querySelector(".bt-sidebar-text")?.textContent || "",
    klantband: !!sb?.querySelector(".bt-klantband"),
    kopH: sb ? Math.round(sb.querySelector(".menu").getBoundingClientRect().height) : 0,
    menuBg: sb ? getComputedStyle(sb.querySelector(".menu")).backgroundColor : "",
    // v1.56.1: selectie volgens de stijlgids (Navigatie): petrol pil, witte tekst 700, geen streep
    sel: (() => {
      const it = sb?.querySelector("ha-list-item-button.selected");
      const gewoon = sb?.querySelector("ha-list-item-button:not(.selected) .item-text");
      if (!it) return null;
      const cs = getComputedStyle(it), voor = getComputedStyle(it, "::before"), tx = it.querySelector(".item-text");
      const ic = it.querySelector('[slot="start"]');
      return { bg: cs.backgroundColor, radius: cs.borderTopLeftRadius, schaduw: cs.boxShadow, voor: voor.display,
        h: Math.round(parseFloat(cs.height)), tekst: tx ? getComputedStyle(tx).color : "", gewicht: tx ? getComputedStyle(tx).fontWeight : "",
        icoon: ic ? getComputedStyle(ic).color : "", focusBg: cs.getPropertyValue("--ha-list-item-focus-background").trim(), focusR: cs.getPropertyValue("--ha-list-item-focus-radius").trim(), overflow: cs.overflow, gewoonKleur: gewoon ? getComputedStyle(gewoon).color : "", gewoonGewicht: gewoon ? getComputedStyle(gewoon).fontWeight : "" };
    })(),
    // v1.55.1: HA 2026.11 tekent de rand op .sidebar-shell in ha-drawer (lichte streep over de petrol kop)
    sbLijn: !!sb?.querySelector("style.bt-sb-lijn"),
    shellRand: (() => { const s = ha.shadowRoot.querySelector("home-assistant-main")?.shadowRoot?.querySelector("ha-drawer")?.shadowRoot?.querySelector(".sidebar-shell"); return s ? getComputedStyle(s).borderInlineEndWidth : null; })(),
    headerBg: getComputedStyle(document.documentElement).getPropertyValue("--app-header-background-color").trim(),
    primary: getComputedStyle(document.documentElement).getPropertyValue("--primary-color").trim(),
    survey: !!hass.systemData?.surveys?.onboarding,
    btIssues: (issues.issues || []).filter((i) => i.domain === "btechnics_branding").map((i) => i.translation_placeholders?.problems || i.issue_id),
  };
});
ok("UI: titel", ui.title.includes("Btechnics IOT"), ui.title);
ok("UI: logo in zijbalk", ui.sidebarLogo);
// v1.52.0: de JS mag de apple-touch-icon niet weghalen; zijbalk volgt het thema
ok("UI 1.51: apple-touch-icon blijft in de pagina", /^\/btechnics_branding\/app-icon-apple-180\.png\?v=1\.62\.6$/.test(ui.appleLink), ui.appleLink);
ok("UI 1.51: favicon enkel het Btechnics icoon", ui.iconLinks.length >= 1 && ui.iconLinks.every((h) => /^\/btechnics_branding\//.test(h)), JSON.stringify(ui.iconLinks));
// v1.53.0: petrol zijbalkkop met het btechnics.be logo met baseline (witte tekst), petrol bovenbalk
ok("UI 1.56.0: zijbalklogo zonder baseline", ui.sidebarLogoSrc === "/btechnics_branding/logo-zijbalk.svg?v=1.62.6" && (await bytes(ui.sidebarLogoSrc)).equals(fs.readFileSync(path.join(COMP, "logo-zijbalk.svg"))), JSON.stringify({ src: ui.sidebarLogoSrc, dark: ui.dark }));
ok("UI 1.56.0: geen witte klantband zonder klantlogo of eigen tekst", ui.klantband === false, String(ui.klantband));
ok("UI 1.55.1: geen lichte streep naast de petrol zijbalkkop", ui.shellRand === null || (ui.shellRand === "0px" && ui.sbLijn), JSON.stringify({ rand: ui.shellRand, lijn: ui.sbLijn }));
ok("UI 1.56.1: actief item is een petrol pil met witte tekst, zonder streep", !!ui.sel && ui.sel.bg === "rgb(4, 33, 43)" && parseFloat(ui.sel.radius) >= 20 && ui.sel.schaduw === "none" && ui.sel.voor === "none" && ui.sel.h === 40 && ui.sel.tekst === "rgb(255, 255, 255)" && ui.sel.gewicht === "700" && ui.sel.icoon === "rgb(255, 255, 255)" && ui.sel.focusBg === "#04212B" && ui.sel.focusR === "999px" && ui.sel.overflow === "visible", JSON.stringify(ui.sel));
ok("UI 1.56.1: gewone items zonder vlak in grijs 500", !!ui.sel && ui.sel.gewoonKleur === "rgb(93, 86, 78)" && ui.sel.gewoonGewicht === "500", JSON.stringify(ui.sel));
// v1.56.1: kop van Instellingen petrol met witte tekst (geen witte strook naast de zijbalkkop), ook op tabbladpagina's
{
  const kopVan = () => page.evaluate(() => {
    const deep = (root, sel) => { const f = root.querySelector(sel); if (f) return f; for (const e of root.querySelectorAll("*")) if (e.shadowRoot) { const r = deep(e.shadowRoot, sel); if (r) return r; } return null; };
    const k = deep(document, "header.top-app-bar") || deep(document, "hass-tabs-subpage")?.shadowRoot?.querySelector(".toolbar");
    if (!k) return null;
    const cs = getComputedStyle(k);
    return { bg: cs.backgroundColor, kleur: cs.color, rand: cs.borderBottomColor, soort: k.className };
  });
  await page.goto(BASE + "/config/dashboard"); await sleep(6000);
  const k1 = await kopVan();
  ok("UI 1.56.1: kop Instellingen petrol met witte tekst", !!k1 && k1.bg === "rgb(4, 33, 43)" && k1.kleur === "rgb(255, 255, 255)", JSON.stringify(k1));
  await page.goto(BASE + "/config/integrations/dashboard"); await sleep(6000);
  const k2 = await kopVan();
  ok("UI 1.56.1: kop van tabbladpagina petrol zonder lichte rand", !!k2 && k2.bg === "rgb(4, 33, 43)" && k2.rand === "rgb(4, 33, 43)", JSON.stringify(k2));
  await page.goto(BASE + "/config/dashboard"); await sleep(3000);
}
ok("UI 1.53.0: zijbalkkop en bovenbalk petrol", ui.menuBg === "rgb(4, 33, 43)" && ui.headerBg === "#04212B", JSON.stringify({ menu: ui.menuBg, header: ui.headerBg }));
// v1.52.0: toestel in donkere modus, en een gebruiker die zelf donker kiest: toch licht
{
  const dctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, colorScheme: "dark" });
  await dctx.addInitScript((t) => { localStorage.setItem("hassTokens", JSON.stringify(t)); }, stored);
  const dp = await dctx.newPage();
  await dp.goto(BASE + "/config/dashboard"); await sleep(1500);
  const bgStart = await dp.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  // wachten tot HA geladen is (2026.9.4 is trager), max 40 s
  // v1.55.0: HA herlaadt de pagina een keer in een vers profiel (service worker);
  // waitForFunction brak dan af en de test las tijdens het herladen. Zelf peilen.
  for (let i = 0; i < 30; i++) {
    const v = await dp.evaluate(() => document.querySelector("home-assistant")?.hass?.themes?.darkMode).catch(() => undefined);
    if (v !== undefined) break;
    await sleep(3000);
  }
  await sleep(4000);
  const lees = () => dp.evaluate(() => ({
    dark: document.querySelector("home-assistant")?.hass?.themes?.darkMode,
    mm: window.matchMedia("(prefers-color-scheme: dark)").matches,
    bg: getComputedStyle(document.documentElement).getPropertyValue("--primary-background-color").trim(),
  }));
  let d1 = await lees().catch(() => ({}));
  if (d1.dark === undefined) { await sleep(5000); d1 = await lees().catch(() => ({})); }
  ok("Altijd licht: donker toestel krijgt licht thema", d1.dark === false && d1.mm === false && /^#f/i.test(d1.bg) && !/rgb\(1[0-9], 1[0-9], 1[0-9]\)/.test(bgStart), JSON.stringify({ ...d1, bgStart }));
  await dp.evaluate(() => document.querySelector("home-assistant").dispatchEvent(new CustomEvent("settheme", { detail: { dark: true }, bubbles: true, composed: true })));
  await sleep(6000);
  const d2 = await lees();
  ok("Altijd licht: zelf donker kiezen wordt teruggezet", d2.dark === false && /^#f/i.test(d2.bg), JSON.stringify(d2));
  await dctx.close();
}
// v1.53.0: het logo zegt al Btechnics; de tekst enkel als de klant een eigen tekst instelt
ok("UI 1.53.0: geen standaardtekst onder het logo", ui.sidebarText === "", ui.sidebarText);
ok("UI: petrol als primaire kleur", ui.primary.toLowerCase() === "#04212b", ui.primary);
// v1.60.0: huisstijl 2026 (statuskleuren, Raleway mee met de integratie); knoppen in petrol en zacht oranje sinds v1.62.0
{
  for (const w of [400, 500, 700]) {
    const u = "/btechnics_branding/fonts/Raleway-" + w + ".woff2", f = await fetch(BASE + u);
    ok("Huisstijl 1.60.0: Raleway " + w + " komt van de eigen server", f.status === 200 && Buffer.from(await f.arrayBuffer()).equals(fs.readFileSync(path.join(COMP, "fonts/Raleway-" + w + ".woff2"))), String(f.status));
  }
  const h = await page.evaluate(async () => {
    const cs = getComputedStyle(document.documentElement), v = (n) => cs.getPropertyValue(n).trim().toLowerCase();
    await customElements.whenDefined("ha-button"); await customElements.whenDefined("ha-alert");
    const box = document.createElement("div");
    box.innerHTML = '<ha-button appearance="accent">Bewaar 123</ha-button><ha-button appearance="accent" variant="danger">Wis</ha-button><ha-button appearance="plain">Meer</ha-button><ha-button appearance="plain" slot="secondaryAction">Annuleer</ha-button><ha-button appearance="filled">Tweede</ha-button><ha-button appearance="plain" slot="secondaryAction" variant="danger">Wis</ha-button><ha-alert alert-type="error" title="Fout">Tekst</ha-alert><ha-alert alert-type="warning" title="Let op">Tekst</ha-alert>';
    document.body.append(box);
    await new Promise((r) => setTimeout(r, 1500));
    const k = [...box.querySelectorAll("ha-button")].map((b) => { const s = getComputedStyle(b.shadowRoot.querySelector(".button")); return s.backgroundColor + " " + s.color; });
    const m = [...box.querySelectorAll("ha-alert")].map((b) => getComputedStyle(b.shadowRoot.querySelector(".issue-type")).backgroundColor);
    // een nieuwe knop is meteen juist, zonder eerst de kleur van Home Assistant te tonen
    const n = document.createElement("ha-button"); n.setAttribute("appearance", "filled"); n.textContent = "Nieuw"; box.append(n); await n.updateComplete;
    const nieuw = getComputedStyle(n.shadowRoot.querySelector(".button")).backgroundColor;
    const geladen = (await document.fonts.load("400 16px Raleway")).length > 0;
    const font = getComputedStyle(box).fontFamily, knopFont = getComputedStyle(n.shadowRoot.querySelector(".button")).fontFamily;
    await customElements.whenDefined("ha-card");
    const kaart = document.createElement("ha-card"); kaart.header = "Titel 123"; box.append(kaart); await kaart.updateComplete;
    const kop = getComputedStyle(kaart.shadowRoot.querySelector(".card-header")), titel = [kop.fontFamily, kop.fontWeight, kop.fontVariantNumeric].join("|");
    box.remove();
    return { knopFont, titel, status: ["error", "warning", "success", "info"].map((n) => v("--" + n + "-color")).join(), k, m, nieuw, font, geladen };
  });
  ok("Huisstijl 1.60.0: vier statuskleuren", h.status === "#b3132e,#9a5d06,#1b6b47,#04212b", h.status);
  const petrol = "rgb(4, 33, 43)", zacht = "rgb(251, 221, 203)";
  ok("Knoppen 1.62.0: hoofdknop petrol met wit, verwijderen rood", h.k[0] === petrol + " rgb(255, 255, 255)" && h.k[1] === "rgb(179, 19, 46) rgb(255, 255, 255)", JSON.stringify(h.k));
  ok("Knoppen 1.62.0: tweede knop en Annuleren zacht oranje, tekstknop en wissen zonder vlak", h.k[2] === "rgba(0, 0, 0, 0) " + petrol && h.k[3] === zacht + " " + petrol && h.k[4] === zacht + " " + petrol && h.k[5] === "rgba(0, 0, 0, 0) rgb(179, 19, 46)", JSON.stringify(h.k));
  ok("Knoppen 1.62.0: nieuwe tweede knop meteen zacht oranje", h.nieuw === zacht, h.nieuw);
  // een gekozen knop in een groep is een keuze: petrol, de andere niet zacht oranje (Ontwikkelaarstools, Acties)
  const gp = await ctx.newPage();
  await gp.goto(BASE + "/developer-tools/action");
  let groep = [];
  for (let i = 0; i < 20 && !groep.length; i++) {
    await sleep(2000);
    groep = await (gp.evaluate(() => {
      const out = [];
      const walk = (r) => { for (const e of r.querySelectorAll("*")) { if (e.localName === "ha-button-toggle-group" && e.shadowRoot) for (const b of e.shadowRoot.querySelectorAll("ha-button")) if (b.shadowRoot?.querySelector(".button")) out.push(b.getAttribute("appearance") + " " + getComputedStyle(b.shadowRoot.querySelector(".button")).backgroundColor); if (e.shadowRoot) walk(e.shadowRoot); } };
      walk(document); return out;
    }).catch(() => []));
  }
  ok("Huisstijl 1.60.0: gekozen knop in een groep petrol", groep.length >= 2 && groep.filter((g) => g === "accent rgb(4, 33, 43)").length === 1 && !groep.some((g) => /237, 105, 40|251, 221, 203/.test(g)), JSON.stringify(groep));
  await gp.close();
  ok("Huisstijl 1.60.0: melding met zacht vlak", h.m.join() === "rgb(251, 233, 235),rgb(253, 241, 221)", h.m.join());
  ok("UI 1.60.1: gewone tekst en knoppen in Roboto", /^"?Roboto/.test(h.font) && /^"?Roboto/.test(h.knopFont), JSON.stringify([h.font, h.knopFont]));
  ok("UI 1.60.1: titel van een kaart in Raleway met gewone cijfers", /^"?Raleway/.test(h.titel) && h.titel.endsWith("|500|lining-nums") && h.geladen, h.titel);
}
ok("UI: enquete uit", ui.survey);
ok("UI: zelfcontrole zonder melding", ui.btIssues.length === 0, ui.btIssues.join("; "));
{
  const hs = async () => await (await fetch(BASE + "/api/btechnics_branding/health", { headers: H })).json();
  const s2 = await hs();
  ok("Zelfcontrole: het scherm meldt zelf alles ok en bevestigt de versie", paginaMeldingen.some((b) => JSON.parse(b || "{}").problems?.length === 0) && s2.problems.length === 0 && s2.bevestigd === true, JSON.stringify({ pagina: paginaMeldingen, s2: s2.problems, b: s2.bevestigd }));
  await fetch(BASE + "/api/btechnics_branding/health", { method: "POST", headers: H, body: JSON.stringify({ problems: ["sidebar"] }) }); await sleep(500);
  const s3 = await hs();
  const d3 = (await (await fetch(BASE + "/api/services/btechnics_branding/run_updates?return_response", { method: "POST", headers: H, body: JSON.stringify({ dry_run: true }) })).json()).service_response || {};
  ok("Zelfcontrole: een enkel scherm op een bevestigde versie wordt genegeerd", s3.problems.length === 0 && d3.branding_probleem !== true, JSON.stringify(s3.problems));
}

for (const p of ["/config/dashboard", "/config/info", "/config/integrations/dashboard", "/config/voice-assistants/assistants", "/logbook"]) {
  await page.goto(BASE + p);
  await sleep(6000);
  const a = await page.evaluate(AUDIT);
  ok(`UI ${p}: geen "Home Assistant"`, a.text.length === 0, a.text.slice(0, 3).join(" | "));
  ok(`UI ${p}: geen HA logo`, a.icons === 0, String(a.icons));
  if (p === "/config/dashboard") ok("UI: cloud verborgen", a.cloud === 0);
}
// v1.60.1: de zoom mag de pagina niet korter maken dan het scherm
{
  const hoogte = () => page.evaluate(() => {
    const deep = (root, sel) => { const f = root.querySelector(sel); if (f) return f; for (const e of root.querySelectorAll("*")) if (e.shadowRoot) { const r = deep(e.shadowRoot, sel); if (r) return r; } return null; };
    const p = deep(document, "partial-panel-resolver");
    return p && { onder: Math.round(p.getBoundingClientRect().bottom), scherm: innerHeight, zoom: document.documentElement.style.zoom };
  });
  const past = (h) => !!h && h.zoom !== "" && Math.abs(h.onder - h.scherm) <= 1;
  const maat = page.viewportSize();
  for (const p of ["/config/backup/overview", "/history", "/home/overview", "/logbook"]) {
    await page.goto(BASE + p); await sleep(6000);
    const h = await hoogte();
    // de beginpagina mag langer zijn: Home Assistant toont er soms een banner boven
    if (p === "/home/overview" && h && h.onder > h.scherm) h.onder = h.scherm;
    ok(`UI 1.60.1 ${p}: pagina vult het scherm tot onderaan`, past(h), JSON.stringify(h));
  }
  await page.setViewportSize({ width: 390, height: 844 }); await sleep(1500);
  const h = await hoogte();
  ok("UI 1.60.1: ook op gsm-breedte met de mobiele zoom", past(h), JSON.stringify(h));
  await page.setViewportSize(maat); await sleep(1000);
}
// v1.42.0: Labs zonder OHF-apparaatdatabank, Nabu Casa cloud en HA-feedbacklinks
{
  await page.goto(BASE + "/config/labs"); await sleep(7000);
  const labs = await page.evaluate(() => {
    const out = { kaarten: [], links: [] };
    const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const walk = (r) => { r.querySelectorAll("ha-card[data-feature-id]").forEach((c) => vis(c) && out.kaarten.push(c.getAttribute("data-feature-id")));
      r.querySelectorAll("[href]").forEach((a) => { const h = a.getAttribute("href") || ""; if (vis(a) && /forms\.gle|github\.com\/(home-assistant|OHF-)|openhomefoundation|nabucasa|home-assistant\.io/.test(h)) out.links.push(h); });
      r.querySelectorAll("*").forEach((e) => e.shadowRoot && walk(e.shadowRoot)); };
    walk(document); return out; });
  ok("Labs: geen OHF- of cloudfuncties", !labs.kaarten.some((k) => /^(analytics|cloud)\./.test(k)), JSON.stringify(labs.kaarten));
  ok("Labs: geen feedback- of HA-links", labs.links.length === 0, JSON.stringify(labs.links));
}
ok("UI: geen JS fouten van Btechnics", errors.length === 0, errors.slice(0, 2).join(" | "));

// v1.37.0: een verborgen scherm (kiosk, achtergrondtab) meldt niets
{
  const hctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  await hctx.addInitScript((t) => {
    localStorage.setItem("hassTokens", JSON.stringify(t));
    Object.defineProperty(document, "visibilityState", { get: () => "hidden" });
  }, stored);
  const hp = await hctx.newPage();
  const meldingen = [];
  hp.on("request", (q) => { if (q.url().includes("btechnics_branding/health") && q.method() === "POST") meldingen.push(q.postData()); });
  await hp.goto(BASE + "/config/dashboard"); await sleep(40000);
  ok("Zelfcontrole: verborgen scherm meldt niets", meldingen.length === 0, meldingen.join(" | "));
  await hctx.close();
}
const anon = await fetch(BASE + "/api/btechnics_branding/health", { method: "POST", body: "{}" });
ok("Zelfcontrole vraagt aanmelding", anon.status === 401, String(anon.status));

// ---------------------------------------------------------------- desktop-app downloaden (v1.36.0)
// De links zelf worden pas getest als app-versie 3.7.0 gepubliceerd is.
{
  const MAC = "https://github.com/bogaertm/btechnics-iot-app/releases/latest/download/Btechnics-IOT-Mac.dmg";
  const WIN = "https://github.com/bogaertm/btechnics-iot-app/releases/latest/download/Btechnics-IOT-Windows-Setup.exe";
  const pr = await fetch(BASE + "/btechnics_branding/app");
  const html = await pr.text();
  ok("App: downloadpagina zonder aanmelding", pr.status === 200 && html.includes(MAC) && html.includes(WIN), String(pr.status));
  ok("App: pagina afgeschermd (CSP, enkel binnen HA)", /frame-ancestors 'self'/.test(pr.headers.get("content-security-policy") || "") && pr.headers.get("x-content-type-options") === "nosniff");
  await page.goto(BASE + "/config/dashboard"); await sleep(6000);
  const panel = await page.evaluate(() => {
    const ha = document.querySelector("home-assistant");
    const p = ha.hass.panels["btechnics-app"];
    const sb = ha.shadowRoot.querySelector("home-assistant-main").shadowRoot.querySelector("ha-sidebar");
    const sr = sb.shadowRoot;
    const item = sr.querySelector("#sidebar-panel-btechnics-app");
    const after = sr.querySelector(".after-spacer");
    const kids = after ? [...after.querySelectorAll("ha-list-item-button")].map((e) => e.id) : [];
    return { p: p && { title: p.title, component_name: p.component_name, require_admin: p.require_admin },
             aantal: sr.querySelectorAll("#sidebar-panel-btechnics-app").length,
             tekst: item ? item.textContent.trim() : null,
             onderaan: !!(item && after && after.contains(item)),
             volgorde: kids };
  });
  ok("App: item 'IOT APP' in de zijbalk", !!panel.p && panel.p.component_name === "iframe" && panel.p.title === "IOT APP" && panel.tekst === "IOT APP" && panel.aantal === 1, JSON.stringify(panel));
  ok("App: net boven Instellingen", panel.onderaan && panel.volgorde.indexOf("sidebar-panel-btechnics-app") === panel.volgorde.indexOf("sidebar-config") - 1, JSON.stringify(panel.volgorde));
  ok("App: voor alle gebruikers (geen beheerder nodig)", !!panel.p && panel.p.require_admin === false);
  await page.goto(BASE + "/btechnics-app"); await sleep(6000);
  const plaats2 = await page.evaluate(() => {
    const sr = document.querySelector("home-assistant").shadowRoot.querySelector("home-assistant-main").shadowRoot.querySelector("ha-sidebar").shadowRoot;
    const after = sr.querySelector(".after-spacer");
    return after ? [...after.querySelectorAll("ha-list-item-button")].map((e) => e.id) : [];
  });
  ok("App: ook na herladen meteen boven Instellingen", plaats2[0] === "sidebar-panel-btechnics-app" && plaats2[1] === "sidebar-config", JSON.stringify(plaats2));
  const knoppen = await page.evaluate(() => {
    const find = (r) => { const f = r.querySelector("iframe"); if (f) return f; for (const el of r.querySelectorAll("*")) if (el.shadowRoot) { const x = find(el.shadowRoot); if (x) return x; } return null; };
    const f = find(document);
    const d = f && f.contentDocument;
    if (!d) return null;
    return [...d.querySelectorAll("a.btn")].map((a) => ({ text: a.textContent.trim(), href: a.href, target: a.target }));
  });
  const appStijl = await page.evaluate(async () => {
    const find = (r) => { const f = r.querySelector("iframe"); if (f) return f; for (const el of r.querySelectorAll("*")) if (el.shadowRoot) { const x = find(el.shadowRoot); if (x) return x; } return null; };
    const d = find(document)?.contentDocument;
    if (!d) return null;
    await d.fonts.load("400 16px Raleway"); await d.fonts.load("700 16px Raleway");
    const k = d.createElement("a"); k.className = "btn main"; d.body.append(k); const s = d.defaultView.getComputedStyle(k);
    const uit = { geladen: [...d.fonts].filter((f) => f.status === "loaded").length, knop: s.backgroundColor + " " + s.color, hoek: s.borderRadius, grijs: d.defaultView.getComputedStyle(d.querySelector("p")).color, grond: d.defaultView.getComputedStyle(d.body).backgroundColor, tekst: s.fontFamily, titel: d.defaultView.getComputedStyle(d.querySelector("h1")).fontFamily }; k.remove(); return uit;
  });
  ok("Huisstijl 1.60.0: pagina IOT APP met titel in Raleway en petrol hoofdknop", !!appStijl && /^"?Raleway/.test(appStijl.titel) && /^"?Roboto/.test(appStijl.tekst) && appStijl.geladen === 2 && appStijl.knop === "rgb(4, 33, 43) rgb(255, 255, 255)", JSON.stringify(appStijl));
  ok("Pagina IOT APP: ronde knoppen, grijs van de stijlgids, achtergrond van Home Assistant", !!appStijl && appStijl.hoek === "999px" && appStijl.grijs === "rgb(93, 86, 78)" && appStijl.grond === "rgb(250, 250, 250)", JSON.stringify(appStijl));
  ok("App: twee knoppen met de vaste links", !!knoppen && knoppen.length === 2 && knoppen.some((k) => k.text === "Download voor Mac" && k.href === MAC && k.target === "_blank") && knoppen.some((k) => k.text === "Download voor Windows" && k.href === WIN && k.target === "_blank"), JSON.stringify(knoppen));
  await page.screenshot({ path: (process.env.SHOT || "/tmp/bt.png").replace(/\.png$/, "_app.png") });
  // v1.53.0: installeren als app (PWA) per toestel, nooit de Home Assistant app
  // eerste bezoek in een nieuwe browser: HA herlaadt rond 8 s (service worker), dan opnieuw proberen
  const opnieuw = async (fn) => { for (let i = 0; ; i++) { try { return await fn(); } catch (e) { if (i >= 3 || !/context was destroyed|navigation/i.test(String(e))) throw e; await sleep(3000); } } };
  const zichtbaar = async (pg) => opnieuw(() => pg.evaluate(() => {
    const find = (r) => { const f = r.querySelector("iframe"); if (f) return f; for (const el of r.querySelectorAll("*")) if (el.shadowRoot) { const x = find(el.shadowRoot); if (x) return x; } return null; };
    const f = find(document); const d = f && f.contentDocument;
    if (!d) return null;
    return ["sec-ios", "sec-android", "sec-desktop", "klaar"].filter((id) => !d.getElementById(id).classList.contains("hide"));
  }));
  const desk = await zichtbaar(page);
  ok("App 1.53.0: computer ziet de downloads, geen gsm-stappen", JSON.stringify(desk) === '["sec-desktop"]', JSON.stringify(desk));
  const cdp = await ctx.newCDPSession(page);
  const inst = await cdp.send("Page.getInstallabilityErrors").catch((e) => ({ installabilityErrors: [String(e)] }));
  ok("App 1.53.0: Chrome vindt Btechnics IOT installeerbaar als app", (inst.installabilityErrors || []).length === 0, JSON.stringify(inst.installabilityErrors));
  const { devices } = await import("playwright");
  for (const [naam, dev, sec] of [["iPhone", devices["iPhone 13"], "sec-ios"], ["Android", devices["Pixel 7"], "sec-android"]]) {
    const mc = await browser.newContext({ ...dev });
    await mc.addInitScript((t) => { localStorage.setItem("hassTokens", JSON.stringify(t)); }, stored);
    const mp = await mc.newPage();
    await mp.goto(BASE + "/btechnics-app"); await sleep(8000);
    // v1.55.0: op een trage machine is de pagina na 14 s soms nog niet klaar; tot 60 s peilen
    let z = null;
    for (let i = 0; i < 20 && !(z && z.length); i++) { z = await zichtbaar(mp).catch(() => null); if (!(z && z.length)) await sleep(3000); }
    await sleep(2000);
    ok("App 1.53.0: " + naam + " ziet de installatiestappen", JSON.stringify(z) === JSON.stringify([sec]), JSON.stringify(z));
    // v1.56.0: de patchronde voor subpagina's kan net na de iframe komen; tot 20 s peilen
    const leesKleur = () => opnieuw(() => mp.evaluate(() => {
      const out = []; const walk = (r) => { for (const el of r.querySelectorAll("*")) { if (el.tagName === "HA-MENU-BUTTON" || el.tagName === "HA-ICON-BUTTON-ARROW-PREV") out.push(getComputedStyle(el).color); if (el.shadowRoot) walk(el.shadowRoot); } };
      walk(document); return out;
    }));
    let kleur = await leesKleur();
    for (let i = 0; i < 10 && !(kleur.length > 0 && kleur.every((c) => c === "rgb(255, 255, 255)")); i++) { await sleep(2000); kleur = await leesKleur(); }
    ok("App 1.53.0: " + naam + " menuknop wit op de petrol balk", kleur.length > 0 && kleur.every((c) => c === "rgb(255, 255, 255)"), JSON.stringify(kleur));
    if (naam === "Android") {
      await mp.goto(BASE + "/config/info"); await sleep(7000);
      const terug = await opnieuw(() => mp.evaluate(() => {
        const out = []; const walk = (r) => { for (const el of r.querySelectorAll("*")) { if (el.tagName === "HA-ICON-BUTTON-ARROW-PREV") out.push(getComputedStyle(el).color); if (el.shadowRoot) walk(el.shadowRoot); } };
        walk(document); return out;
      }));
      // v1.56.1: de kop van Instellingen is nu ook petrol (keuze Matthias 9/12), dus de terugknop wit
      ok("App 1.56.1: Instellingen heeft een witte terugknop op de petrol balk", terug.length > 0 && terug.every((c) => c === "rgb(255, 255, 255)"), JSON.stringify(terug));
    }
    await mc.close();
  }
}
// v1.53.0: aanmeldscherm toont het btechnics.be logo, geen banner voor de HA iOS-app
ok("Index 1.53.0: geen banner voor de Home Assistant iOS-app", !/apple-itunes-app/.test(index) && !/apple-itunes-app/.test(auth));
{
  const c = await browser.newContext();
  const lp = await c.newPage();
  await lp.goto(BASE + "/auth/authorize?response_type=code&client_id=" + encodeURIComponent(CLIENT_ID) + "&redirect_uri=" + encodeURIComponent(CLIENT_ID));
  await sleep(6000);
  const src = await lp.evaluate(() => document.querySelector(".content > .header img")?.getAttribute("src") || "");
  ok("Aanmeldscherm 1.53.0: btechnics.be logo", src === "/btechnics_branding/logo.svg?v=1.62.6", src);
  // Velden: een rand die enkel van kleur wisselt, geen lijn onderaan en geen ring (stijlgids, Formulieren)
  // Oudere versies van Home Assistant gebruiken hier een gewone ha-input.
  await lp.locator("ha-auth-form input, ha-auth-textfield input").first().focus(); await sleep(600);
  const vakken = await lp.evaluate(() => {
    const uit = [];
    const maat = (e) => { const st = getComputedStyle(e), na = getComputedStyle(e, "::after"); uit.push([st.borderTopWidth === st.borderBottomWidth && parseFloat(st.borderTopWidth) >= 1 ? "rand" : "geen rand", st.borderTopColor, st.backgroundColor, st.outlineStyle, st.boxShadow, na.content === "none" || na.display === "none" ? "geen lijn" : "lijn"].join(" ")); };
    const loop = (r) => r.querySelectorAll("*").forEach((e) => {
      if (e.localName === "ha-auth-textfield") maat(e.querySelector(".base"));
      else if (e.localName === "ha-input") maat(e.shadowRoot.querySelector("wa-input").shadowRoot.querySelector("[part~=base]"));
      else if (e.shadowRoot) loop(e.shadowRoot);
    });
    loop(document);
    return uit;
  });
  ok("Velden: aanmelden met een rand, actief petrol", vakken.length === 2 && vakken[0] === "rand rgb(4, 33, 43) rgb(255, 255, 255) none none geen lijn" && vakken[1] === "rand rgb(125, 134, 138) rgb(255, 255, 255) none none geen lijn", JSON.stringify(vakken));
  await c.close();
}

// ---------------------------------------------------------------- velden volgens de stijlgids
{
  await page.goto(BASE + "/config/general"); await sleep(6000);
  const veld = () => page.evaluate(() => {
    const uit = {};
    const maat = (e) => { const st = getComputedStyle(e), na = getComputedStyle(e, "::after"); return [st.borderTopWidth === st.borderBottomWidth && parseFloat(st.borderTopWidth) >= 1 ? "rand" : "geen rand", st.borderTopColor, st.backgroundColor, st.outlineStyle, st.boxShadow, na.content === "none" || na.display === "none" ? "geen lijn" : "lijn"].join(" "); };
    const loop = (r) => r.querySelectorAll("*").forEach((e) => {
      if (e.shadowRoot) loop(e.shadowRoot);
      if (e.localName === "ha-input") (uit.invoer ??= []).push(maat(e.shadowRoot.querySelector("wa-input").shadowRoot.querySelector("[part~=base]")));
      if (e.localName === "ha-picker-field") (uit.lijst ??= []).push(maat(e.shadowRoot.querySelector(".field") || e.shadowRoot.querySelector("ha-combo-box-item")));
    });
    loop(document);
    return uit;
  });
  const RUST = "rand rgb(125, 134, 138) rgb(255, 255, 255) none none geen lijn", ACTIEF = "rand rgb(4, 33, 43) rgb(255, 255, 255) none none geen lijn";
  const naam = page.locator("ha-input input").first();
  await naam.focus(); await page.keyboard.press("Tab"); await page.keyboard.press("Shift+Tab"); await sleep(600);
  const v = await veld();
  ok("Velden: invoer en keuzelijst met een rand, ook met het toetsenbord zonder ring", !!v.invoer && v.invoer[0] === ACTIEF && v.invoer.slice(1).every((x) => x === RUST) && !!v.lijst && v.lijst.length >= 3 && v.lijst.every((x) => x === RUST), JSON.stringify(v));
  const fout = await page.locator("ha-input").first().evaluate(async (e) => {
    const vak = e.shadowRoot.querySelector("wa-input").shadowRoot.querySelector("[part~=base]"), dik = () => parseFloat(getComputedStyle(vak).borderTopWidth);
    const gewoon = dik(); e.invalid = true; await e.updateComplete; await new Promise((r) => setTimeout(r, 500));
    const uit = { gewoon, fout: dik(), kleur: getComputedStyle(vak).borderTopColor }; e.invalid = false; return uit;
  });
  ok("Velden: een fout houdt een dikkere rode rand, ook in het actieve veld", fout.fout > fout.gewoon && fout.kleur === "rgb(179, 19, 46)", JSON.stringify(fout));
  // De knop in een zwarte melding onderaan
  await page.evaluate(() => document.querySelector("home-assistant").dispatchEvent(new CustomEvent("hass-notification", { detail: { id: "velden-test", message: "Test", duration: 8000, action: { text: "Details", action: () => {} } }, bubbles: true, composed: true })));
  await sleep(1200);
  const melding = await page.locator("notification-manager ha-toast ha-button").evaluateAll((l) => l.map((e) => { const st = getComputedStyle(e.shadowRoot.querySelector(".button")); return st.color + " " + st.backgroundColor; }));
  ok("Knop in een melding onderaan is wit op zwart", melding.length > 0 && melding.every((x) => x === "rgb(255, 255, 255) rgba(0, 0, 0, 0)"), JSON.stringify(melding));
  // Keuzelijst op een dashboardtegel, met een tijdelijk dashboard
  const bord = await page.evaluate(async () => {
    const h = document.querySelector("home-assistant").hass;
    for (const [id, state] of [["select.velden_test", "a"], ["select.velden_weg", "unavailable"]]) await h.callApi("POST", "states/" + id, { state, attributes: { options: ["a", "b"] } });
    const d = await h.callWS({ type: "lovelace/dashboards/create", url_path: "velden-test", title: "Velden", mode: "storage", show_in_sidebar: false });
    await h.callWS({ type: "lovelace/config/save", url_path: "velden-test", config: { views: [{ cards: ["select.velden_test", "select.velden_weg"].map((entity) => ({ type: "tile", entity, features: [{ type: "select-options" }] })) }] } });
    return d.id;
  });
  await page.goto(BASE + "/velden-test/0");
  await page.locator("ha-control-select-menu button").first().waitFor({ timeout: 20000 }).catch(() => {});
  const lijst = () => page.locator("ha-control-select-menu button").evaluateAll((l) => l.map((e) => { const st = getComputedStyle(e), voor = getComputedStyle(e, "::before"); return [parseFloat(st.borderTopWidth) >= 1 ? "rand" : "geen rand", st.borderTopColor, st.outlineStyle, st.boxShadow, voor.display === "none" ? st.backgroundColor : "grijs"].join(" "); }));
  await sleep(1000);
  const rust = await lijst();
  await page.locator("ha-control-select-menu button").first().click({ timeout: 5000 }).catch(() => {}); await sleep(800);
  const open = await lijst();
  ok("Velden: keuzelijst op een tegel met een rand, open petrol, uitgeschakeld grijs", rust.length === 2 && rust[0] === "rand rgb(125, 134, 138) none none rgb(255, 255, 255)" && rust[1] === "rand rgb(125, 134, 138) none none grijs" && open[0] === "rand rgb(4, 33, 43) none none rgb(255, 255, 255)", JSON.stringify({ rust, open }));
  await page.keyboard.press("Escape");
  await page.evaluate(async (id) => {
    const h = document.querySelector("home-assistant").hass;
    await h.callWS({ type: "lovelace/dashboards/delete", dashboard_id: id });
    for (const e of ["select.velden_test", "select.velden_weg"]) await h.callApi("DELETE", "states/" + e);
  }, bord);
}

// ---------------------------------------------------------------- aanmeldscherm zonder ons script (v1.41.0)
// Ook als btechnics-branding.js niet laadt (traag, geblokkeerd): Help wijst naar Btechnics.
{
  const c = await browser.newContext({ locale: "nl-BE" });
  await c.route("**/btechnics_branding/btechnics-branding.js*", (r) => r.abort());
  const lp = await c.newPage();
  await lp.goto(BASE + "/auth/authorize?response_type=code&client_id=" + encodeURIComponent(CLIENT_ID) + "&redirect_uri=" + encodeURIComponent(CLIENT_ID));
  await sleep(6000);
  const links = await lp.evaluate(() => { const out = []; const walk = (r) => { r.querySelectorAll("[href]").forEach((a) => out.push(a.getAttribute("href"))); r.querySelectorAll("*").forEach((e) => e.shadowRoot && walk(e.shadowRoot)); }; walk(document); return out.filter((h) => /^https?:/.test(h)); });
  ok("Aanmeldscherm zonder script: geen links naar home-assistant.io", links.length > 0 && !links.some((h) => /home-assistant\.io|openhomefoundation|nabucasa/.test(h)), JSON.stringify(links));
  const imgs = await lp.evaluate(() => [...document.querySelectorAll("img")].map((i) => i.getAttribute("src")));
  ok("Aanmeldscherm zonder script: Btechnics icoon", imgs.some((u) => /btechnics_branding\/app-icon-192\.png/.test(u)), JSON.stringify(imgs));
  await c.close();
}

// ---------------------------------------------------------------- woordkeuze (v1.34.0)
// Nederlandstalige browser: "woning", "je huis" en "Welkom thuis" worden neutraal.
{
  const deepText = () => {
    const out = [];
    const walk = (r) => {
      const tw = document.createTreeWalker(r, NodeFilter.SHOW_TEXT);
      let n; while ((n = tw.nextNode())) { const t = n.parentNode && n.parentNode.nodeName; if (t !== "SCRIPT" && t !== "STYLE") out.push(n.textContent); }
      r.querySelectorAll("*").forEach((el) => { if (el.shadowRoot) walk(el.shadowRoot); });
    };
    walk(document);
    return out.join(" | ");
  };
  const nlLogin = await browser.newContext({ locale: "nl-BE" });
  const lp = await nlLogin.newPage();
  await lp.goto(BASE + "/auth/authorize?response_type=code&client_id=" + encodeURIComponent(CLIENT_ID) + "&redirect_uri=" + encodeURIComponent(CLIENT_ID));
  await sleep(6000);
  const lt = await lp.evaluate(deepText);
  ok("NL aanmeldscherm: Welkom! (niet thuis)", lt.includes("Welkom!") && !/Welkom thuis/.test(lt), (lt.match(/Welkom[^|]{0,20}/) || [""])[0]);
  await nlLogin.close();

  const nl = await browser.newContext({ locale: "nl-BE", viewport: { width: 1400, height: 900 } });
  await nl.addInitScript((t) => { localStorage.setItem("hassTokens", JSON.stringify(t)); localStorage.setItem("selectedLanguage", JSON.stringify("nl")); try { performance.setResourceTimingBufferSize(5000); } catch (e) {} }, stored);
  const np = await nl.newPage();
  await np.goto(BASE + "/config/dashboard"); await sleep(8000);
  const dt = await np.evaluate(deepText);
  const loc = await np.evaluate(async () => {
    const find = () => performance.getEntriesByType("resource").map((e) => e.name).find((n) => /\/static\/translations\/config\/nl-[0-9a-f]+\.json/.test(n));
    for (let i = 0; i < 40 && !find(); i++) await new Promise((r) => setTimeout(r, 500));
    const u = performance.getEntriesByType("resource").map((e) => e.name).find((n) => /\/static\/translations\/config\/nl-[0-9a-f]+\.json/.test(n));
    if (!u) return ["geen config vertaling geladen"];
    const d = await (await fetch(u)).json();
    return [d["ui.panel.config.automation.description"], d["ui.panel.config.dashboard.people.secondary"], d["ui.panel.config.energy.battery.title"]];
  });
  ok("NL teksten: 'je locatie' i.p.v. 'je huis'", /je locatie/.test(loc[0]) && /je locatie/.test(loc[1] || "") && !/huis|woning/i.test(loc.join(" ")), JSON.stringify(loc));
  await np.goto(BASE + "/config/system");
  let st = "";
  for (let i = 0; i < 20 && !/Algemeen|Woninginformatie/.test(st); i++) { await sleep(1500); st = await np.evaluate(deepText); }
  ok("NL Systeem: Algemeen i.p.v. Woninginformatie", st.includes("Algemeen") && !st.includes("Woninginformatie"), (st.match(/Algemeen|Woninginformatie/) || ["niets"])[0]);
  await np.screenshot({ path: (process.env.SHOT || "/tmp/bt.png").replace(/\.png$/, "_systeem.png") });
  await np.goto(BASE + "/config/general"); await sleep(6000);
  const ct = await np.evaluate(deepText);
  ok("NL Algemeen: Locatienaam i.p.v. Woningnaam", ct.includes("Locatienaam") && !ct.includes("Woningnaam"), (ct.match(/Locatienaam|Woningnaam/) || ["niets"])[0]);
  await np.screenshot({ path: (process.env.SHOT || "/tmp/bt.png").replace(/\.png$/, "_algemeen.png") });
  await nl.close();
  // Engelstalig blijft ongemoeid
  await page.goto(BASE + "/config/general"); await sleep(6000);
  const et = await page.evaluate(deepText);
  ok("EN ongemoeid", !et.includes("Locatienaam"), (et.match(/Home name|Location name|Name/) || ["?"])[0]);
}

// ---------------------------------------------------------------- automatische updates
// Testentiteiten (tests/compat/fake_update): update.test_ok slaagt,
// update.test_faalt mislukt altijd, update.test_enkel_melding kan niet installeren.
{
  const entries = await (await fetch(BASE + "/api/config/config_entries/entry", { headers: H })).json();
  const entry = entries.find((e) => e.domain === "btechnics_branding");
  const setOpts = async (o) => {
    let f = await (await fetch(BASE + "/api/config/config_entries/options/flow", { method: "POST", headers: H, body: JSON.stringify({ handler: entry.entry_id }) })).json();
    const fields = (f.data_schema || []).map((x) => x.name);
    f = await (await fetch(BASE + "/api/config/config_entries/options/flow/" + f.flow_id, { method: "POST", headers: H, body: JSON.stringify(o) })).json();
    return { f, fields };
  };
  const ALLES = { auto_update: true, auto_update_time: "04:00:00", auto_update_categories: ["system", "addons", "hacs", "firmware"], auto_update_backup: true };
  const { f, fields } = await setOpts(ALLES);
  ok("Opties tonen automatische updates", ["auto_update", "auto_update_time", "auto_update_categories", "auto_update_backup"].every((n) => fields.includes(n)), fields.join(","));
  ok("Opties bewaren", f.type === "create_entry", f.type);
  await sleep(2000);

  const ws = (msg) => page.evaluate((m) => document.querySelector("home-assistant").hass.callWS(m), msg);
  // v1.50.0: de test duurt langer dan de 30 min van het token uit de onboarding
  H.authorization = "Bearer " + (await ws({ type: "auth/long_lived_access_token", client_name: "Btechnics compat test", lifespan: 2 }));
  {
    // v1.57.0: zijbalktekst via de websocket (enkel aangemeld), niet via de publieke config
    const TXT = "Testklant Dorpstraat 1";
    const z = await setOpts({ sidebar_text: TXT });
    ok("Zijbalktekst instellen (1.57.0)", z.f.type === "create_entry", z.f.type);
    const w = await ws({ type: "btechnics_branding/config" }).catch((e) => ({ error: String(e) }));
    ok("Websocket config geeft de zijbalktekst (1.57.0)", w.sidebar_text === TXT && typeof w.sidebar_text_size === "number", JSON.stringify(w));
    const pub = await (await fetch(BASE + "/api/btechnics_branding/config")).text();
    ok("Publieke config lekt de zijbalktekst niet (1.57.0)", !pub.includes(TXT), pub);
    await page.goto(BASE + "/config/dashboard");
    let zt = "";
    for (let i = 0; i < 20 && zt !== TXT; i++) {
      await sleep(1000);
      zt = await page.evaluate(() => document.querySelector("home-assistant")?.shadowRoot?.querySelector("home-assistant-main")?.shadowRoot?.querySelector("ha-sidebar")?.shadowRoot?.querySelector(".bt-sidebar-text")?.textContent || "");
    }
    ok("Zijbalk toont de eigen tekst na aanmelding (1.57.0)", zt === TXT, zt);
    const terug = await setOpts({ sidebar_text: "Btechnics IOT" });
    ok("Zijbalktekst terugzetten (1.57.0)", terug.f.type === "create_entry", terug.f.type);
  }
  {
    // v1.58.0: actief tabblad van een dashboard als witte pil met petrol inhoud, de rest gedimd
    await ws({ type: "lovelace/dashboards/create", url_path: "dash-tabs", title: "Tabs Dash", mode: "storage", show_in_sidebar: false }).catch(() => null);
    await ws({ type: "lovelace/config/save", url_path: "dash-tabs", config: { views: [
      { title: "Een", path: "een", icon: "mdi:cctv", cards: [] },
      { title: "Twee", path: "twee", icon: "mdi:history", cards: [] },
      { title: "Drie", path: "drie", cards: [] } ] } }).catch(() => null);
    await page.goto(BASE + "/dash-tabs/een");
    let t = null;
    for (let i = 0; i < 20 && !(t && t.klaar && t.kleur === "rgb(4, 33, 43)"); i++) {
      await sleep(1000);
      t = await page.evaluate(() => {
        const zoek = (root, sel, acc = []) => { root.querySelectorAll("*").forEach((e) => { if (e.matches(sel)) acc.push(e); if (e.shadowRoot) zoek(e.shadowRoot, sel, acc); }); return acc; };
        const tabs = zoek(document, "ha-tab-group-tab");
        const act = tabs.find((x) => x.hasAttribute("active"));
        const andere = tabs.filter((x) => !x.hasAttribute("active"));
        const sr = act && act.getRootNode();
        if (!act || !andere.length || !sr.querySelector || !sr.querySelector("style.bt-dash-tabs")) return { klaar: false, n: tabs.length };
        const base = (x) => getComputedStyle(x.shadowRoot.querySelector("[part~=base]"));
        const tc = base(act);
        const ic = act.querySelector("ha-icon");
        const r = act.getBoundingClientRect();
        return { klaar: true, n: tabs.length, bg: tc.backgroundColor, kleur: ic ? getComputedStyle(ic).color : tc.color, radius: tc.borderTopLeftRadius, hoogte: tc.height,
          opAct: getComputedStyle(act).opacity, opAnder: getComputedStyle(andere[0]).opacity, lijn: getComputedStyle(act).borderBottomColor,
          anderBg: base(andere[0]).backgroundColor, x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
    }
    // hover: HA zet de inhoud dan op currentColor (wit); moet petrol blijven
    let hov = null;
    if (t && t.klaar) {
      await page.mouse.move(t.x, t.y); await sleep(800);
      hov = await page.evaluate(() => {
        const zoek = (root, sel, acc = []) => { root.querySelectorAll("*").forEach((e) => { if (e.matches(sel)) acc.push(e); if (e.shadowRoot) zoek(e.shadowRoot, sel, acc); }); return acc; };
        const act = zoek(document, "ha-tab-group-tab").find((x) => x.hasAttribute("active"));
        const ic = act && act.querySelector("ha-icon");
        return ic ? getComputedStyle(ic).color : null;
      });
      await page.mouse.move(5, 400);
    }
    ok("Tabbladen 1.58.0: actief tabblad witte pil met petrol icoon", !!t && t.klaar && t.bg === "rgb(255, 255, 255)" && t.kleur === "rgb(4, 33, 43)" && hov === "rgb(4, 33, 43)" && parseFloat(t.radius) >= 16 && Math.abs(parseFloat(t.hoogte) - 36) < 0.5 && /rgba\(0, 0, 0, 0\)|transparent/.test(t.anderBg), JSON.stringify({ ...t, hov }));
    ok("Tabbladen 1.58.0: andere tabbladen gedimd, geen onderlijn", !!t && t.klaar && t.opAct === "1" && t.opAnder === "0.7" && /rgba\(0, 0, 0, 0\)|transparent/.test(t.lijn), JSON.stringify(t));
    // v1.61.1: na een klik staan tekst en icoon meteen in petrol op de witte pil, niet eerst wit op wit
    const film = page.evaluate(() => new Promise((klaar) => {
      const zoek = (root, sel, acc = []) => { root.querySelectorAll("*").forEach((e) => { if (e.matches(sel)) acc.push(e); if (e.shadowRoot) zoek(e.shadowRoot, sel, acc); }); return acc; };
      const tab = zoek(document, "ha-tab-group-tab")[1], base = tab?.shadowRoot.querySelector("[part~=base]"), icoon = tab?.querySelector("ha-icon");
      if (!base || !icoon) { klaar(null); return; }
      const kleuren = new Set(), t0 = performance.now();
      const beeld = () => {
        const b = getComputedStyle(base);
        if (b.backgroundColor === "rgb(255, 255, 255)") { kleuren.add(b.color); kleuren.add(getComputedStyle(icoon).color); }
        if (performance.now() - t0 < 2500) requestAnimationFrame(beeld); else klaar([...kleuren]);
      };
      beeld();
      setTimeout(() => tab.click(), 200);
    }));
    const kleuren = await film;
    ok("Tabbladen 1.61.1: aangeklikt tabblad nooit wit op wit", !!kleuren && kleuren.join() === "rgb(4, 33, 43)", JSON.stringify(kleuren));
    // bewerkmodus: HA's eigen opmaak blijft (geen pil, padding 0 bij het actieve tabblad)
    await page.goto(BASE + "/dash-tabs/een?edit=1");
    let e = null;
    for (let i = 0; i < 20 && !(e && e.klaar); i++) {
      await sleep(1000);
      e = await page.evaluate(() => {
        const zoek = (root, sel, acc = []) => { root.querySelectorAll("*").forEach((x) => { if (x.matches(sel)) acc.push(x); if (x.shadowRoot) zoek(x.shadowRoot, sel, acc); }); return acc; };
        const act = zoek(document, "ha-tab-group-tab").find((x) => x.hasAttribute("active"));
        if (!act || !act.closest(".tab-bar") || !act.getRootNode().querySelector("style.bt-dash-tabs")) return { klaar: false };
        const b = getComputedStyle(act.shadowRoot.querySelector("[part~=base]"));
        return { klaar: true, bg: b.backgroundColor, pad: b.paddingLeft, op: getComputedStyle(act).opacity };
      });
    }
    ok("Tabbladen 1.58.0: bewerkmodus blijft HA's opmaak", !!e && e.klaar && e.bg !== "rgb(255, 255, 255)" && e.pad === "0px" && e.op === "1", JSON.stringify(e));
    const dt = (await ws({ type: "lovelace/dashboards/list" })).find((x) => x.url_path === "dash-tabs");
    if (dt) await ws({ type: "lovelace/dashboards/delete", dashboard_id: dt.id }).catch(() => null);
    await page.goto(BASE + "/config/dashboard"); await sleep(3000);
  }
  const reg = async (eid) => (await ws({ type: "config/entity_registry/get", entity_id: eid }));
  const st = async (eid) => (await fetch(BASE + "/api/states/" + eid, { headers: H })).json();
  const issues = async () => (await ws({ type: "repairs/list_issues" })).issues.filter((i) => i.domain === "btechnics_branding").map((i) => i.issue_id);
  const badge = () => page.evaluate(() => {
    const sb = document.querySelector("home-assistant").shadowRoot.querySelector("home-assistant-main").shadowRoot.querySelector("ha-sidebar");
    return sb._updatesCount;
  });
  const call = async (dry) => (await (await fetch(BASE + "/api/services/btechnics_branding/run_updates?return_response", { method: "POST", headers: H, body: JSON.stringify({ dry_run: dry }) })).json()).service_response || {};

  ok("Verborgen: update die slaagt", (await reg("update.test_ok")).hidden_by === "integration");
  ok("Verborgen: update die faalt", (await reg("update.test_faalt")).hidden_by === "integration");
  ok("Niet verborgen: enkel melding (kan niet installeren)", (await reg("update.test_enkel_melding")).hidden_by === null);
  await page.goto(BASE + "/config/dashboard"); await sleep(8000);
  // HA telt enkel installeerbare updates; zonder verbergen zou dit 2 zijn (ok + faalt)
  ok("Zijbalk toont geen automatische updates", (await badge()) === 0, String(await badge()));

  const dry = await call(true);
  ok("Dry run toont plan", (dry.zou_installeren || []).length === 2, JSON.stringify(dry.zou_installeren));

  await call(false); await sleep(4000);
  ok("Run 1: test_ok geinstalleerd", (await st("update.test_ok")).state === "off");
  ok("Run 1: test_ok weer gewoon zichtbaar (niets meer open)", (await reg("update.test_ok")).hidden_by === null);
  ok("Run 1: test_faalt nog verborgen na 1 poging", (await reg("update.test_faalt")).hidden_by === "integration");
  ok("Run 1: nog geen melding", !(await issues()).some((i) => i.startsWith("update_failed_")));
  {
    // v1.55.0: per update de uitkomst met reden, en de foutreden in de status
    const ber = (await (await fetch(BASE + "/api/services/btechnics_branding/send_status?return_response", { method: "POST", headers: H, body: "{}" })).json()).service_response.bericht;
    const det = ((ber.auto_update || {}).last_run || {}).details || [];
    const faalt = det.find((d) => d.entity_id === "update.test_faalt");
    const okd = det.find((d) => d.entity_id === "update.test_ok");
    const pend = (((ber.updates || {}).pending) || []).find((u) => u.entity_id === "update.test_faalt");
    ok("Run 1.55.0: uitkomst en reden per update", !!faalt && faalt.uitkomst === "mislukt" && !!faalt.reden && !!okd && okd.uitkomst === "geinstalleerd" && Array.isArray(ber.offline_devices), JSON.stringify({ det, keys: Object.keys(ber) }));
    ok("Run 1.55.0: foutreden bij de openstaande update", !!pend && !!pend.error, JSON.stringify(pend));
  }

  // v1.32.1: even unavailable (opstarten, herstart) mag de telling niet wissen
  await fetch(BASE + "/api/states/update.test_faalt", { method: "POST", headers: H, body: JSON.stringify({ state: "unavailable" }) });
  await sleep(1500);
  ok("Unavailable: blijft verborgen", (await reg("update.test_faalt")).hidden_by === "integration");
  await fetch(BASE + "/api/services/homeassistant/update_entity", { method: "POST", headers: H, body: JSON.stringify({ entity_id: "update.test_faalt" }) });
  await sleep(1500);
  ok("Unavailable: daarna terug aan en verborgen", (await st("update.test_faalt")).state === "on" && (await reg("update.test_faalt")).hidden_by === "integration");

  await call(false); await sleep(4000);
  ok("Run 2: test_faalt zichtbaar na 2 pogingen", (await reg("update.test_faalt")).hidden_by === null);
  ok("Run 2: melding onder Reparaties", (await issues()).includes("update_failed_update.test_faalt"), (await issues()).join(","));
  await page.goto(BASE + "/config/dashboard"); await sleep(8000);
  ok("Zijbalk toont de mislukte update", (await badge()) === 1, String(await badge()));

  // v1.32.1: icoon van een HACS update (brands.home-assistant.io kent Btechnics niet)
  const badgeBg = () => page.evaluate(() => {
    const out = [];
    const walk = (r) => r.querySelectorAll("*").forEach((el) => {
      if (el.tagName === "STATE-BADGE" && el.stateObj && el.stateObj.entity_id === "update.test_faalt") out.push(el.style.backgroundImage);
      if (el.shadowRoot) walk(el.shadowRoot);
    });
    walk(document);
    return out;
  });
  let bgs = await badgeBg();
  ok("Update icoon: Btechnics logo", bgs.length > 0 && bgs.every((b) => b.includes("/btechnics_branding/app-icon-192.png")), JSON.stringify(bgs));
  // De frontend tekent het icoon opnieuw bij elke wijziging van de update
  await fetch(BASE + "/api/states/update.test_faalt", { method: "POST", headers: H, body: JSON.stringify({ state: "on", attributes: { ...(await st("update.test_faalt")).attributes, release_summary: "hertekenen" } }) });
  await sleep(1000);
  const tussen = await badgeBg();
  await sleep(3000);
  bgs = await badgeBg();
  ok("Update icoon: blijft na hertekenen", bgs.length > 0 && bgs.every((b) => b.includes("/btechnics_branding/app-icon-192.png")), "tussen " + JSON.stringify(tussen) + " na " + JSON.stringify(bgs));
  await page.screenshot({ path: process.env.SHOT || "/tmp/bt-updates.png", clip: { x: 256, y: 0, width: 1144, height: 500 } });

  // v1.48.2: eigen icoon via de brands API (reparaties) zonder token, en in de pagina vast
  const ownIcon = await fetch(BASE + "/api/brands/integration/btechnics_branding/icon.png");
  ok("Brands: eigen icoon zonder token", ownIcon.status === 200 && (ownIcon.headers.get("content-type") || "").startsWith("image/"), ownIcon.status + " " + ownIcon.headers.get("content-type"));
  await page.evaluate((base) => {
    const host = document.createElement("div");
    host.id = "bt-repair-test";
    const sr = host.attachShadow({ mode: "open" });
    sr.innerHTML = '<img id="r" alt="Btechnics IOT" src="' + base + '/api/brands/integration/btechnics_branding/icon.png?token=verlopen">';
    document.body.appendChild(host);
  }, BASE);
  await sleep(4000);
  const repSrc = await page.evaluate(() => document.getElementById("bt-repair-test").shadowRoot.getElementById("r").getAttribute("src"));
  ok("Reparatie icoon: vast Btechnics logo (geen token)", /\/btechnics_branding\/app-icon-192\.png/.test(repSrc), repSrc);
  await page.evaluate(() => document.getElementById("bt-repair-test").remove());

  // v1.33.1: HACS draait in een iframe (zelfde domein) met eigen detailvenster.
  // Nagebootst: iframe in een shadow root met een img en een state-badge zoals HACS ze maakt.
  await page.evaluate(() => {
    const host = document.createElement("div");
    host.id = "bt-hacs-test";
    const sr = host.attachShadow({ mode: "open" });
    const f = document.createElement("iframe");
    f.srcdoc = '<img id="i" src="https://brands.home-assistant.io/_/btechnics_branding/dark_icon.png">' +
      '<state-badge id="b" style="display:block;width:40px;height:40px;background-image:url(https://brands.home-assistant.io/_/btechnics_branding/icon.png)"></state-badge>';
    sr.appendChild(f);
    document.body.appendChild(host);
  });
  await sleep(5000);
  const inFrame = await page.evaluate(() => {
    const d = document.getElementById("bt-hacs-test").shadowRoot.querySelector("iframe").contentDocument;
    return { img: d.getElementById("i").getAttribute("src"), badge: d.getElementById("b").style.backgroundImage };
  });
  ok("HACS iframe: logo in lijst", /\/btechnics_branding\/app-icon-192\.png/.test(inFrame.img), inFrame.img);
  ok("HACS iframe: logo in detailvenster", /\/btechnics_branding\/app-icon-192\.png/.test(inFrame.badge), inFrame.badge);
  await page.evaluate(() => document.getElementById("bt-hacs-test").remove());

  // v1.33.1: logo op de Info pagina (ha-logo-svg)
  await page.goto(BASE + "/config/info"); await sleep(6000);
  const info = await page.evaluate(() => {
    const out = [];
    const walk = (r) => r.querySelectorAll("*").forEach((el) => {
      if (el.tagName === "HA-LOGO-SVG") out.push(!!(el.shadowRoot && el.shadowRoot.querySelector(".bt-inline-logo")));
      if (el.shadowRoot) walk(el.shadowRoot);
    });
    walk(document);
    return out;
  });
  ok("Info pagina: Btechnics logo", info.length > 0 && info.every(Boolean), JSON.stringify(info));
  await page.goto(BASE + "/config/dashboard"); await sleep(6000);

  // v1.33.1: een gewone gebruiker (geen beheerder) mag geen updates starten
  const nu = await ws({ type: "config/auth/create", name: "Gewoon", group_ids: ["system-users"], local_only: false });
  await ws({ type: "config/auth_provider/homeassistant/create", user_id: nu.user.id, username: "gewoon", password: "gewoon12345" });
  let lf = await (await fetch(BASE + "/auth/login_flow", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: CLIENT_ID, handler: ["homeassistant", null], redirect_uri: CLIENT_ID }) })).json();
  lf = await (await fetch(BASE + "/auth/login_flow/" + lf.flow_id, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: CLIENT_ID, username: "gewoon", password: "gewoon12345" }) })).json();
  const ut = await (await fetch(BASE + "/auth/token", { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code: lf.result, client_id: CLIENT_ID }) })).json();
  const UH = { authorization: "Bearer " + ut.access_token, "content-type": "application/json" };
  const r1 = await fetch(BASE + "/api/services/btechnics_branding/run_updates?return_response", { method: "POST", headers: UH, body: "{}" });
  const r2 = await fetch(BASE + "/api/services/btechnics_branding/send_status?return_response", { method: "POST", headers: UH, body: "{}" });
  ok("Gewone gebruiker: geen updates starten", !!ut.access_token && r1.status === 401, "run_updates " + r1.status);
  ok("Gewone gebruiker: geen status versturen", !!ut.access_token && r2.status === 401, "send_status " + r2.status);

  const dry3 = await call(true);
  ok("Run 3: faalt niet meer geprobeerd", (dry3.zou_installeren || []).length === 0 && (dry3.overgeslagen || []).some((x) => /2 keer mislukt/.test(x)), JSON.stringify(dry3));

  // Gebruiker verbergt zelf: blijft van hem
  await ws({ type: "config/entity_registry/update", entity_id: "update.test_enkel_melding", hidden_by: "user" });
  // Uitzetten: alles wat wij verborgen, komt terug; meldingen weg
  await setOpts({ ...ALLES, auto_update: false }); await sleep(2000);
  ok("Uit: melding weg", !(await issues()).some((i) => i.startsWith("update_failed_")));
  ok("Uit: verborgen door gebruiker blijft verborgen", (await reg("update.test_enkel_melding")).hidden_by === "user");

  // Weer aan: test_faalt blijft zichtbaar (zelfde versie, 2 pogingen onthouden)
  await setOpts(ALLES); await sleep(2000);
  ok("Aan: 2 mislukte pogingen onthouden", (await reg("update.test_faalt")).hidden_by === null);

  // v1.33.0: status naar Btechnics. Nep Work-app op de host (docker gateway).
  const http = await import("node:http");
  const ontvangen = [];
  const wachtrij = [], resultaten = [], opgehaald = [];
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.method === "GET" && req.url.startsWith("/commands")) {
        opgehaald.push(req.headers.authorization);
        const q = wachtrij.splice(0).map((c) => ("expires_at" in c ? c : { ...c, expires_at: new Date(Date.now() + 600000).toISOString() }));
        return res.end(JSON.stringify({ commands: q }));
      }
      if (req.url.startsWith("/commands/result")) { try { resultaten.push(JSON.parse(body)); } catch (e) {} return res.end("{}"); }
      try { ontvangen.push({ auth: req.headers.authorization, body: JSON.parse(body) }); } catch (e) {}
      res.end("{}");
    });
  });
  await new Promise((r) => srv.listen(8999, "0.0.0.0", r));
  const GW = process.env.BT_GATEWAY || "172.17.0.1";
  const zonder = (await (await fetch(BASE + "/api/services/btechnics_branding/send_status?return_response", { method: "POST", headers: H, body: "{}" })).json()).service_response;
  ok("Status: zonder sleutel niets verstuurd", zonder && zonder.resultaat.ok === false && ontvangen.length === 0, JSON.stringify(zonder && zonder.resultaat));
  await setOpts({ ...ALLES, status_url: `http://${GW}:8999/status`, status_token: "testsleutel" }); await sleep(1000);
  const met = (await (await fetch(BASE + "/api/services/btechnics_branding/send_status?return_response", { method: "POST", headers: H, body: "{}" })).json()).service_response;
  const laatste = ontvangen[ontvangen.length - 1];
  ok("Status: verstuurd met sleutel", met && met.resultaat.ok === true && laatste && laatste.auth === "Bearer testsleutel", JSON.stringify(met && met.resultaat));
  const b = laatste ? laatste.body : {};
  // v1.33.1: https verplicht (behalve lokaal adres)
  const fout = await setOpts({ ...ALLES, status_url: "http://work.btechnics.be/api/iot/status", status_token: "testsleutel" });
  ok("Status: http naar buiten geweigerd", fout.f.type === "form" && fout.f.errors && fout.f.errors.status_url === "status_url_https", JSON.stringify(fout.f.errors));
  ok("Status: inhoud", !!b.instance_id && !!b.versions && b.versions.integration === "1.62.6" && Array.isArray(b.updates.failed) && b.updates.failed.some((u) => u.entity_id === "update.test_faalt") && b.auto_update.enabled === true, JSON.stringify({ id: b.instance_id, v: b.versions, failed: b.updates && b.updates.failed.map((u) => u.entity_id) }));
  {
    const sw = b.software || [];
    const own = sw.find((x) => x.kind === "custom" && x.domain === "btechnics_branding");
    const hacs = sw.find((x) => x.entity_id === "update.test_hacs_integratie");
    const fw = sw.find((x) => x.entity_id === "update.test_faalt");
    ok("Status: softwarelijst met alle versies (v1.45.0)", !!own && own.installed === "1.62.6" && !!hacs && hacs.kind === "hacs" && hacs.installed === "v1.0.0" && hacs.up_to_date === true && !!fw && fw.up_to_date === false && fw.latest === "2.0.0", JSON.stringify(sw.map((x) => `${x.kind}:${x.name}=${x.installed}${x.up_to_date === false ? "->" + x.latest : ""}`)));
  }
  ok("Status: geen sleutel in het bericht", !JSON.stringify(b).includes("testsleutel"));
  {
    const fl = await (await fetch(BASE + "/api/config/config_entries/options/flow", { method: "POST", headers: H, body: JSON.stringify({ handler: entry.entry_id }) })).json();
    ok("Veilig: sleutel niet naar de browser (formulier)", !JSON.stringify(fl).includes("testsleutel") && (fl.data_schema || []).some((x) => x.name === "status_token_remove"), (fl.data_schema || []).filter((x) => /status/.test(x.name)).map((x) => x.name).join(","));
    await fetch(BASE + "/api/config/config_entries/options/flow/" + fl.flow_id, { method: "DELETE", headers: H });
  }

  // v1.34.0: bediening op afstand. De installatie haalt elke minuut opdrachten op.
  wachtrij.push(
    { id: "c1", type: "set_auto_update", time: "05:30", categories: ["system", "addons", "hacs", "firmware"], backup: false },
    { id: "c2", type: "run_updates", dry_run: true },
    { id: "c3", type: "retry_failed", entity_id: "update.test_faalt" },
    { id: "c4", type: "skip_update", entity_id: "update.test_faalt" },
    { id: "c5", type: "clear_skipped", entity_id: "update.test_faalt" },
    { id: "c6", type: "install_update", entity_id: "update.test_faalt" },
    { id: "c7", type: "shutdown" },
    { id: "c8", type: "install_update", entity_id: "light.keuken" },
  );
  for (let i = 0; i < 30 && resultaten.length < 8; i++) await sleep(3000);
  const R = Object.fromEntries(resultaten.map((x) => [x.id, x]));
  ok("Op afstand: opdrachten opgehaald met sleutel", opgehaald.length > 0 && opgehaald.every((a) => a === "Bearer testsleutel"), String(opgehaald.length));
  ok("Op afstand: alle 8 resultaten terug", resultaten.length === 8, resultaten.map((x) => x.id + ":" + x.ok).join(","));
  ok("Op afstand: instellingen aangepast", R.c1 && R.c1.ok && R.c1.result.time === "05:30:00" && R.c1.result.backup === false, JSON.stringify(R.c1));
  ok("Op afstand: dry run", R.c2 && R.c2.ok && Array.isArray(R.c2.result.zou_installeren), JSON.stringify(R.c2 && R.c2.result));
  ok("Op afstand: overslaan en terugzetten", R.c4 && R.c4.ok && R.c5 && R.c5.ok && (await st("update.test_faalt")).state === "on", JSON.stringify([R.c4, R.c5]));
  ok("Op afstand: mislukte installatie gemeld", R.c6 && R.c6.ok === false && /testfout/.test(R.c6.error), JSON.stringify(R.c6));
  ok("Op afstand: onbekende opdracht geweigerd", R.c7 && R.c7.ok === false && /onbekende opdracht/.test(R.c7.error), JSON.stringify(R.c7));
  ok("Op afstand: enkel update entiteiten", R.c8 && R.c8.ok === false && /update\.\*/.test(R.c8.error), JSON.stringify(R.c8));
  ok("Op afstand: na retry_failed weer verborgen", R.c3 && R.c3.ok && (await reg("update.test_faalt")).hidden_by === "integration", String((await reg("update.test_faalt")).hidden_by));
  await sleep(12000);
  const naOpAfstand = ontvangen.filter((x) => /op_afstand/.test(x.body.reason || ""));
  ok("Op afstand: status meteen bijgewerkt", naOpAfstand.length > 0 && naOpAfstand[naOpAfstand.length - 1].body.auto_update.time === "05:30:00", JSON.stringify(naOpAfstand.map((x) => x.body.reason)));

  // v1.47.0: HACS ververst eigen (custom) repositories maar om de 48 uur; wij vragen het zelf
  // v1.58.2: ook de Marktplaats (HA 2026.11) doet dat maar om de 48 uur
  {
    const teller = async () => (await (await fetch(BASE + `/api/services/${STORE}/test_` + "teller?return_response", { method: "POST", headers: H, body: "{}" })).json()).service_response.refreshes;
    const voor = await teller();
    await fetch(BASE + `/api/services/${STORE}/test_` + "bij_verversen", { method: "POST", headers: H, body: "{}" });
    const d = (await (await fetch(BASE + "/api/services/btechnics_branding/run_updates?return_response", { method: "POST", headers: H, body: JSON.stringify({ dry_run: true }) })).json()).service_response || {};
    const na = await teller();
    ok("Winkel: custom repository ververst voor het plan (enkel custom, niet default)", na - voor === 1, `${voor} -> ${na}`);
    ok("Winkel: nieuwe versie na verversen meteen in het plan", (d.zou_installeren || []).some((x) => /Test HACS integratie v1\.0\.0 naar v1\.1\.0/.test(x)), JSON.stringify(d.zou_installeren));

    // Uitbreiding van derden: eerst 7 dagen bekend, onze eigen meteen
    const derden = async (versie) => { await fetch(BASE + `/api/services/${STORE}/test_derden`, { method: "POST", headers: H, body: JSON.stringify({ versie }) }); await sleep(1500); };
    await derden("v1.1.0");
    const w = await call(true);
    ok("Winkel: update van derden wacht 7 dagen, die van ons niet",
      (w.overgeslagen || []).some((x) => /Test HACS derden v1\.1\.0: nieuwe versie, wacht tot/.test(x)) && !(w.zou_installeren || []).some((x) => /derden/.test(x)) && (w.zou_installeren || []).some((x) => /Test HACS integratie/.test(x)), JSON.stringify(w));
    ok("Winkel: wachtende update van derden staat niet in de zijbalk", (await reg("update.test_hacs_derden")).hidden_by === "integration");
    await derden("v1.0.0");
  }

  // v1.43.0: herstart na een HACS update op afstand wacht overdag tot de nacht
  {
    const utcH = new Date().getUTCHours();
    const n = 12 - utcH; // tijdzone waarin het nu 12 uur is
    const tz = n === 0 ? "Etc/GMT" : `Etc/GMT${n > 0 ? "-" : "+"}${Math.abs(n)}`;
    await ws({ type: "config/core/update", time_zone: tz });
    await sleep(1000);
    await fetch(BASE + `/api/services/${STORE}/test_` + "nieuwe_versie", { method: "POST", headers: H, body: "{}" });
    await sleep(1500);
    wachtrij.push({ id: "h1", type: "install_update", entity_id: "update.test_hacs_integratie" });
    for (let i = 0; i < 20 && !resultaten.some((x) => x.id === "h1"); i++) await sleep(3000);
    const h1 = resultaten.find((x) => x.id === "h1");
    ok("Op afstand: HACS update overdag zonder meteen te herstarten", h1 && h1.ok && h1.result.herstart === false && /T05:45:00/.test(h1.result.herstart_gepland || ""), JSON.stringify(h1));
    await sleep(15000);
    let nogOp = false;
    try { nogOp = (await fetch(BASE + "/api/", { headers: H })).ok; } catch (e) { nogOp = false; }
    ok("Op afstand: HA draait verder na de HACS update", nogOp, String(nogOp));
    const sb = (await (await fetch(BASE + "/api/services/btechnics_branding/send_status?return_response", { method: "POST", headers: H, body: "{}" })).json()).service_response.bericht;
    ok("Status: geplande herstart zichtbaar", /T05:45:00/.test((sb.auto_update || {}).restart_planned || ""), JSON.stringify(sb.auto_update && sb.auto_update.restart_planned));
    const lg = ((sb.logs || {}).btechnics || []).map((x) => x.message || x).join(" | ");
    ok("Logboek: herstart uitgesteld vermeld", /herstart uitgesteld tot/.test(lg), lg.slice(-200));
  }

  // v1.35.0: desktop-apps (fase 1 token, fase 2 aanmelding door de app)
  {
    const sendSt = async () => (await (await fetch(BASE + "/api/services/btechnics_branding/send_status?return_response", { method: "POST", headers: H, body: "{}" })).json()).service_response.bericht;
    const llat = await ws({ type: "auth/long_lived_access_token", client_name: "Btechnics IOT MacBook", lifespan: 30 });
    const ongebruikt = await ws({ type: "auth/long_lived_access_token", client_name: "Btechnics IOT reserve", lifespan: 30 });
    await ws({ type: "auth/long_lived_access_token", client_name: "Ander token", lifespan: 30 });
    const LH = { authorization: "Bearer " + llat, "content-type": "application/json" };
    await fetch(BASE + "/api/", { headers: LH });
    let da = (await sendSt()).desktop_apps || [];
    ok("Desktop: token-regel uit gebruikt token", da.length === 1 && da[0].bron === "token" && /Btechnics IOT MacBook/.test(da[0].naam) && !!da[0].laatst_gezien && da[0].app_versie === null, JSON.stringify(da));
    ok("Desktop: token zelf nooit in het bericht", !JSON.stringify(da).includes(llat) && !JSON.stringify(da).includes(ongebruikt.slice(-20)));
    const voor = ontvangen.length;
    const app = { app_id: "6f1c2d9e-8a41-4c1b-9f3e-2b7d5a0c4e11", naam: "iMac-keuken", app_versie: "3.8.0", platform: "macos", os_versie: "15.6", architectuur: "arm64" };
    const reg = await fetch(BASE + "/api/services/btechnics_branding/register_desktop_app", { method: "POST", headers: LH, body: JSON.stringify(app) });
    ok("Desktop: app meldt zich aan", reg.status === 200, String(reg.status));
    await sleep(13000);
    ok("Desktop: nieuwe app meteen gemeld", ontvangen.slice(voor).some((x) => /desktop_app/.test(x.body.reason || "")), JSON.stringify(ontvangen.slice(voor).map((x) => x.body.reason)));
    da = (await sendSt()).desktop_apps || [];
    ok("Desktop: app-regel vervangt token-regel", da.length === 1 && da[0].id === "app:" + app.app_id && da[0].bron === "app" && da[0].app_versie === "3.8.0" && da[0].platform === "macos" && da[0].laatste_ip === null, JSON.stringify(da));
    const voor2 = ontvangen.length;
    await fetch(BASE + "/api/services/btechnics_branding/register_desktop_app", { method: "POST", headers: LH, body: JSON.stringify(app) });
    await sleep(13000);
    ok("Desktop: uurlijkse aanmelding zonder wijziging stuurt niets", !ontvangen.slice(voor2).some((x) => /desktop_app/.test(x.body.reason || "")), JSON.stringify(ontvangen.slice(voor2).map((x) => x.body.reason)));
    const fout = await fetch(BASE + "/api/services/btechnics_branding/register_desktop_app", { method: "POST", headers: LH, body: JSON.stringify({ ...app, platform: "linux" }) });
    const html = await fetch(BASE + "/api/services/btechnics_branding/register_desktop_app", { method: "POST", headers: LH, body: JSON.stringify({ ...app, naam: "<img src=x onerror=alert(1)>" }) });
    ok("Desktop: ongeldige waarden geweigerd", fout.status === 400 && html.status === 400, `${fout.status} ${html.status}`);
    const ander = await fetch(BASE + "/api/services/btechnics_branding/register_desktop_app", { method: "POST", headers: UH, body: JSON.stringify(app) });
    ok("Desktop: app_id van een andere gebruiker niet overschrijven", ander.status !== 200, String(ander.status));
    const voor3 = ontvangen.length;
    await fetch(BASE + "/api/services/btechnics_branding/register_desktop_app", { method: "POST", headers: LH, body: JSON.stringify({ ...app, app_versie: "3.8.1" }) });
    await sleep(13000);
    ok("Desktop: nieuwe app-versie meteen gemeld", ontvangen.slice(voor3).some((x) => /desktop_app/.test(x.body.reason || "") && (x.body.desktop_apps || []).some((a) => a.app_versie === "3.8.1")), JSON.stringify(ontvangen.slice(voor3).map((x) => x.body.reason)));
  }

  // Diagnose downloaden: zonder sleutel
  const diag = await (await fetch(BASE + "/api/diagnostics/config_entry/" + entry.entry_id, { headers: H })).json();
  ok("Diagnose: te downloaden", !!(diag && diag.data && diag.data.automatische_updates), Object.keys((diag && diag.data) || {}).join(","));
  ok("Diagnose: sleutel afgeschermd", !JSON.stringify(diag).includes("testsleutel"));
  {
    // v1.54.0: geen IP-adressen, computernamen, deuren, rollen of locatienaam in de diagnose
    const ber = ((diag && diag.data && diag.data.status_naar_btechnics) || {}).bericht || {};
    const tekst = JSON.stringify(ber);
    ok("Diagnose 1.54.0: geen IP, computernaam, rollen of locatie", Object.keys(ber).length > 0 && !/laatste_ip|computernaam/.test(tekst) && (ber.desktop_apps === null || typeof ber.desktop_apps === "string") && [undefined, null, "**REDACTED**"].includes(ber.rollen) && [null, "**REDACTED**"].includes(ber.name), JSON.stringify({ apps: ber.desktop_apps, rollen: ber.rollen, name: ber.name, keys: Object.keys(ber) }));
  }

  {
    const opt = JSON.stringify((diag && diag.data) || {}), ber = ((diag && diag.data && diag.data.status_naar_btechnics) || {}).bericht || {}, tekstBer = JSON.stringify(ber);
    ok("Diagnose: teksten van de klant en toestelnamen afgeschermd", /^\d+ toestellen$/.test(ber.offline_devices) && !/test_faalt|Test faalt/i.test(JSON.stringify(diag.data.automatische_updates) + tekstBer) && /toestel_\d/.test(tekstBer) && !/"(login_text|sidebar_text)":"(?!\*\*REDACTED\*\*)[^"]/.test(opt), JSON.stringify([ber.offline_devices, (opt.match(/"(login_text|sidebar_text)":"[^"]*"/g) || [])]));
  }

  // v1.35.0: meldingenlog in de status
  const metLogs = ontvangen.filter((x) => x.body.logs).pop();
  const lg = metLogs ? metLogs.body.logs : {};
  ok("Logs: eigen gebeurtenissen", Array.isArray(lg.btechnics) && lg.btechnics.some((e) => /op afstand/.test(e.message)), (lg.btechnics || []).slice(-3).map((e) => e.message).join(" / "));
  ok("Logs: reparaties", Array.isArray(lg.repairs) && lg.repairs.length > 0, (lg.repairs || []).map((r) => r.domain + ":" + r.issue_id).join(","));
  ok("Logs: meldingen en fouten", Array.isArray(lg.notifications) && Array.isArray(lg.errors), `meldingen ${(lg.notifications || []).length}, fouten ${(lg.errors || []).length}`);
  ok("Logs: geen eigen BT waarschuwingen in de foutenlijst", !(lg.errors || []).some((e) => /btechnics_branding\.(auto_update|remote)/.test(e.name || "")), (lg.errors || []).map((e) => e.name).join(","));

  // v1.35.0: vervaldatum en strikte ja/nee velden
  let E = await (async () => { resultaten.length = 0; wachtrij.push(
    { id: "e1", type: "send_status", expires_at: "2020-01-01T00:00:00+00:00" },
    { id: "e2", type: "send_status", expires_at: null },
    { id: "e3", type: "set_auto_update", enabled: "false" },
    { id: "e4", type: "send_status", expires_at: new Date(Date.now() + 3 * 86400000).toISOString() });
    for (let i = 0; i < 30 && resultaten.length < 4; i++) await sleep(3000);
    return Object.fromEntries(resultaten.map((x) => [x.id, x])); })();
  ok("Veilig: verlopen opdracht geweigerd", E.e1 && !E.e1.ok && /verlopen/.test(E.e1.error), JSON.stringify(E.e1));
  ok("Veilig: opdracht zonder vervaldatum geweigerd", E.e2 && !E.e2.ok && /expires_at/.test(E.e2.error), JSON.stringify(E.e2));
  ok("Veilig: \"false\" als tekst geweigerd", E.e3 && !E.e3.ok && /true of false/.test(E.e3.error), JSON.stringify(E.e3));
  ok("Veilig: vervaldatum te ver vooruit geweigerd", E.e4 && !E.e4.ok && /te ver/.test(E.e4.error), JSON.stringify(E.e4));

  // v1.35.0: gebruikersbeheer op afstand (standaard uit)
  const login = async (u, pw) => {
    let f = await (await fetch(BASE + "/auth/login_flow", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: CLIENT_ID, handler: ["homeassistant", null], redirect_uri: CLIENT_ID }) })).json();
    f = await (await fetch(BASE + "/auth/login_flow/" + f.flow_id, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: CLIENT_ID, username: u, password: pw }) })).json();
    return f.type === "create_entry";
  };
  const batch = async (cmds) => {
    resultaten.length = 0; wachtrij.push(...cmds);
    for (let i = 0; i < 30 && resultaten.length < cmds.length; i++) await sleep(3000);
    return Object.fromEntries(resultaten.map((x) => [x.id, x]));
  };
  let U = await batch([{ id: "u0", type: "create_user", name: "Uit", username: "uittest" }]);
  ok("Gebruikers: standaard uit", U.u0 && !U.u0.ok && /staat uit/.test(U.u0.error), JSON.stringify(U.u0));
  await setOpts({ ...ALLES, status_url: `http://${GW}:8999/status`, remote_users: true }); await sleep(1000);
  U = await batch([{ id: "u1", type: "create_user", name: "Klant Test", username: "klanttest", admin: false }]);
  const nieuw = U.u1 && U.u1.result;
  ok("Gebruikers: aanmaken met gemaakt wachtwoord", U.u1 && U.u1.ok && nieuw.password && nieuw.password.length >= 12 && nieuw.admin === false, JSON.stringify(U.u1 && { ...U.u1, result: { ...nieuw, password: nieuw && nieuw.password ? "***" : null } }));
  ok("Gebruikers: kan aanmelden met dat wachtwoord", !!nieuw && (await login("klanttest", nieuw.password)));
  const users1 = (await (await fetch(BASE + "/api/services/btechnics_branding/send_status?return_response", { method: "POST", headers: H, body: "{}" })).json()).service_response.bericht.users || [];
  const eigenaar = users1.find((u) => u.owner);
  ok("Gebruikers: overzicht in de status (zonder systeemgebruikers)", users1.some((u) => u.username === "klanttest") && !!eigenaar && users1.every((u) => u.name !== "Supervisor"), users1.map((u) => `${u.username}${u.admin ? "(beheerder)" : ""}`).join(","));
  U = await batch([
    { id: "u2", type: "update_user", user_id: nieuw.id, admin: true, name: "Klant Beheer" },
    { id: "u3", type: "set_password", user_id: nieuw.id, password: "kort" },
    { id: "u4", type: "set_password", user_id: nieuw.id, password: "EenLangGenoegWachtwoord1" },
    { id: "u5", type: "logout_user", user_id: nieuw.id },
    { id: "u6", type: "delete_user", user_id: eigenaar.id },
    { id: "u7", type: "update_user", user_id: eigenaar.id, admin: false },
    { id: "u8", type: "create_user", name: "Dubbel", username: "klanttest" },
    { id: "u9", type: "create_user", name: "Fout", username: "A B" },
    { id: "u11", type: "set_password", user_id: eigenaar.id },
    { id: "u12", type: "logout_user", user_id: eigenaar.id },
  ]);
  ok("Gebruikers: wachtwoord eigenaar niet wijzigen", U.u11 && !U.u11.ok && /eigenaar/.test(U.u11.error), JSON.stringify(U.u11));
  ok("Gebruikers: eigenaar niet afmelden", U.u12 && !U.u12.ok && /eigenaar/.test(U.u12.error), JSON.stringify(U.u12));
  ok("Gebruikers: rechten en naam aanpassen", U.u2 && U.u2.ok && U.u2.result.admin === true && U.u2.result.name === "Klant Beheer", JSON.stringify(U.u2));
  ok("Gebruikers: te kort wachtwoord geweigerd", U.u3 && !U.u3.ok && /12 tekens/.test(U.u3.error), JSON.stringify(U.u3));
  ok("Gebruikers: wachtwoord wijzigen", U.u4 && U.u4.ok && !U.u4.result.password && (await login("klanttest", "EenLangGenoegWachtwoord1")) && !(await login("klanttest", nieuw.password)), JSON.stringify(U.u4));
  ok("Gebruikers: overal afmelden", U.u5 && U.u5.ok, JSON.stringify(U.u5));
  ok("Gebruikers: eigenaar niet verwijderen", U.u6 && !U.u6.ok && /eigenaar/.test(U.u6.error), JSON.stringify(U.u6));
  ok("Gebruikers: eigenaar blijft beheerder", U.u7 && !U.u7.ok && /eigenaar/.test(U.u7.error), JSON.stringify(U.u7));
  ok("Gebruikers: dubbele gebruikersnaam geweigerd", U.u8 && !U.u8.ok && /bestaat al/.test(U.u8.error), JSON.stringify(U.u8));
  ok("Gebruikers: ongeldige gebruikersnaam geweigerd", U.u9 && !U.u9.ok, JSON.stringify(U.u9));
  U = await batch([{ id: "u10", type: "delete_user", user_id: nieuw.id }]);
  ok("Gebruikers: verwijderen", U.u10 && U.u10.ok && !(await login("klanttest", "EenLangGenoegWachtwoord1")), JSON.stringify(U.u10));
  // v1.44.0: mailadres als gebruikersnaam (afspraak met de Work-app), 3 tot 64 tekens
  {
    const lang = "test.namen+" + "a".repeat(41) + "@example.com"; // 64 tekens
    const teLang = "x" + lang; // 65 tekens
    U = await batch([
      { id: "m1", type: "create_user", name: "Facilities", username: "facilities@example.com" },
      { id: "m2", type: "create_user", name: "Lange naam", username: lang },
      { id: "m3", type: "create_user", name: "Te lang", username: teLang },
      { id: "m4", type: "create_user", name: "Dubbel", username: "Facilities@Example.com" },
      { id: "m7", type: "create_user", name: "Spatie", username: "jan peeters@example.com" },
    ]);
    const f1 = U.m1 && U.m1.result, f2 = U.m2 && U.m2.result;
    ok("Gebruikers: mailadres als gebruikersnaam", U.m1 && U.m1.ok && f1.username === "facilities@example.com" && !!f1.password, JSON.stringify(U.m1 && { ...U.m1, result: { ...f1, password: "***" } }));
    ok("Gebruikers: aanmelden met mailadres", !!f1 && (await login("facilities@example.com", f1.password)));
    ok("Gebruikers: aanmelden met mailadres in hoofdletters", !!f1 && (await login("Facilities@Example.com", f1.password)));
    ok("Gebruikers: 64 tekens met + en punt", lang.length === 64 && U.m2 && U.m2.ok && f2.username === lang && (await login(lang, f2.password)), JSON.stringify(U.m2 && { ok: U.m2.ok, error: U.m2.error, len: lang.length }));
    ok("Gebruikers: 65 tekens geweigerd met code en regel", U.m3 && !U.m3.ok && U.m3.code === "username_invalid" && /64/.test(U.m3.regel || "") && /@/.test(U.m3.regel || ""), JSON.stringify(U.m3));
    ok("Gebruikers: spatie geweigerd met code", U.m7 && !U.m7.ok && U.m7.code === "username_invalid", JSON.stringify(U.m7));
    ok("Gebruikers: zelfde mailadres in hoofdletters is dubbel", U.m4 && !U.m4.ok && U.m4.code === "username_exists", JSON.stringify(U.m4));
    U = await batch([
      { id: "m5", type: "update_user", user_id: f1.id, username: "facilitair@example.com" },
      { id: "m6", type: "update_user", user_id: f1.id, username: "geen geldig@adres" },
      { id: "m8", type: "update_user", user_id: f1.id, username: lang },
    ]);
    ok("Gebruikers: gebruikersnaam wijzigen naar ander mailadres", U.m5 && U.m5.ok && U.m5.result.username === "facilitair@example.com" && (await login("facilitair@example.com", f1.password)) && !(await login("facilities@example.com", f1.password)), JSON.stringify(U.m5));
    ok("Gebruikers: ongeldige nieuwe gebruikersnaam met code", U.m6 && !U.m6.ok && U.m6.code === "username_invalid" && !!U.m6.regel, JSON.stringify(U.m6));
    ok("Gebruikers: nieuwe gebruikersnaam die al bestaat met code", U.m8 && !U.m8.ok && U.m8.code === "username_exists", JSON.stringify(U.m8));
    await batch([{ id: "m9", type: "delete_user", user_id: f1.id }, { id: "m10", type: "delete_user", user_id: f2.id }]);
  }
  // v1.49.0: rollen (superadmin, admin, medewerker, gebruiker) en dashboards per rol
  {
    const rd = (f) => { const r = spawnSync("docker", ["exec", "bt-ha", "cat", "/config/.storage/" + f], { encoding: "utf8" }); try { return JSON.parse(r.stdout).data; } catch { return null; } };
    const side = (uid) => ((rd("frontend.user_data_" + uid) || {}).sidebar || {}).hiddenPanels || null;
    // v1.50.0: aanmelden als een andere gebruiker (token) en websocket als die gebruiker
    const tokenVoor = async (u, pw) => {
      let f = await (await fetch(BASE + "/auth/login_flow", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: CLIENT_ID, handler: ["homeassistant", null], redirect_uri: CLIENT_ID }) })).json();
      f = await (await fetch(BASE + "/auth/login_flow/" + f.flow_id, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: CLIENT_ID, username: u, password: pw }) })).json();
      if (f.type !== "create_entry") return null;
      return (await fetch(BASE + "/auth/token", { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code: f.result, client_id: CLIENT_ID }) })).json();
    };
    const wsAls = (tok, msg) => new Promise((res) => {
      const w = new WebSocket(BASE.replace(/^http/, "ws") + "/api/websocket");
      const t = setTimeout(() => { try { w.close(); } catch {} res({ error: "timeout" }); }, 15000);
      w.onmessage = (e) => { const m = JSON.parse(e.data);
        if (m.type === "auth_required") w.send(JSON.stringify({ type: "auth", access_token: tok.access_token }));
        else if (m.type === "auth_ok") w.send(JSON.stringify({ id: 1, ...msg }));
        else if (m.id === 1) { clearTimeout(t); try { w.close(); } catch {} res(m); } };
      w.onerror = () => {};
    });
    const core = (uid) => (rd("frontend.user_data_" + uid) || {}).core || {};
    const statusNu = async () => (await (await fetch(BASE + "/api/services/btechnics_branding/send_status?return_response", { method: "POST", headers: H, body: "{}" })).json()).service_response.bericht;
    U = await batch([
      { id: "rol1", type: "create_user", name: "Ine Test", username: "ine.test", password: "EenLangGenoegWachtwoord2", role: "admin" },
      { id: "rol2", type: "create_user", name: "Arne Test", username: "arne.test", role: "medewerker" },
      { id: "rol3", type: "create_user", name: "Fout", username: "fout.test", admin: true, role: "medewerker" },
      { id: "rol9", type: "set_role", user_id: eigenaar.id, role: "baas" },
    ]);
    const ine = U.rol1 && U.rol1.result, arne = U.rol2 && U.rol2.result;
    ok("Rollen: aanmaken als admin (gewone HA-gebruiker)", U.rol1 && U.rol1.ok && ine.role === "admin" && ine.admin === false && !ine.password && (await login("ine.test", "EenLangGenoegWachtwoord2")), JSON.stringify(U.rol1));
    ok("Rollen: aanmaken als medewerker", U.rol2 && U.rol2.ok && arne.role === "medewerker" && arne.admin === false, JSON.stringify(U.rol2 && { ...U.rol2, result: { ...arne, password: "***" } }));
    ok("Rollen: admin en role die elkaar tegenspreken geweigerd", U.rol3 && !U.rol3.ok && /tegen/.test(U.rol3.error), JSON.stringify(U.rol3));
    ok("Rollen: onbekende rol geweigerd", U.rol9 && !U.rol9.ok && /rol moet/.test(U.rol9.error), JSON.stringify(U.rol9));
    let st = (await (await fetch(BASE + "/api/services/btechnics_branding/send_status?return_response", { method: "POST", headers: H, body: "{}" })).json()).service_response.bericht;
    const paden = ((st.rollen || {}).panels || []).map((p) => p.url_path);
    ok("Rollen: status toont rol per gebruiker en de dashboards", (st.users || []).some((u) => u.id === ine.id && u.role === "admin") && (st.users || []).some((u) => u.id === eigenaar.id && u.role === "superadmin") && paden.includes("map") && paden.includes("logbook") && !paden.includes("config") && !paden.includes("notfound") && !paden.includes("_my_redirect"), JSON.stringify({ paden, users: (st.users || []).map((u) => u.username + ":" + u.role) }));
    U = await batch([
      { id: "rol4", type: "set_dashboards", dashboards: { map: ["admin"], logbook: ["admin", "medewerker"] } },
      { id: "rol5", type: "set_dashboards", dashboards: { bestaatniet: ["admin"] } },
      { id: "rol10", type: "set_dashboards", dashboards: { map: ["superadmin"] } },
    ]);
    await sleep(1500);
    ok("Rollen: dashboards per rol ingesteld", U.rol4 && U.rol4.ok && U.rol4.result.dashboards.map[0] === "admin", JSON.stringify(U.rol4));
    ok("Rollen: onbekend dashboard of rol geweigerd", U.rol5 && !U.rol5.ok && U.rol10 && !U.rol10.ok, JSON.stringify([U.rol5, U.rol10]));
    let hA = side(arne.id), hI = side(ine.id), hE = side(eigenaar.id);
    ok("Rollen: medewerker ziet kaart niet, logboek wel (zijbalk)", Array.isArray(hA) && hA.includes("map") && !hA.includes("logbook"), JSON.stringify(hA));
    ok("Rollen: admin ziet beide", !hI || (!hI.includes("map") && !hI.includes("logbook")), JSON.stringify(hI));
    ok("Rollen: superadmin ziet alles", !hE || (!hE.includes("map") && !hE.includes("logbook")), JSON.stringify(hE));
    // v1.50.0: leesbare titels en "bewerkbaar" in de status
    {
      const pn = ((await statusNu()).rollen || {}).panels || [];
      const lb = pn.find((p) => p.url_path === "logbook"), hi = pn.find((p) => p.url_path === "history");
      ok("Rollen 1.50: leesbare titels voor de standaardpanelen", !!lb && lb.title === "Activiteit" && !!hi && hi.title === "Geschiedenis" && pn.every((p) => typeof p.bewerkbaar === "boolean") && !pn.some((p) => /^[a-z_]+$/.test(p.title) && ["energy", "history", "logbook", "media_browser", "calendar", "map"].includes(p.title)), JSON.stringify(pn.map((p) => p.url_path + "=" + p.title)));
    }
    // v1.50.0: eigen rol via de websocket, als die gebruiker
    const tIne = await tokenVoor("ine.test", "EenLangGenoegWachtwoord2");
    const tArne = arne && arne.password ? await tokenVoor("arne.test", arne.password) : null;
    const mrI = tIne ? await wsAls(tIne, { type: "btechnics_branding/my_role" }) : null;
    const mrA = tArne ? await wsAls(tArne, { type: "btechnics_branding/my_role" }) : null;
    const mrE = await ws({ type: "btechnics_branding/my_role" }).catch((e) => ({ error: String(e) }));
    ok("Rollen 1.50: eigen rol opvragen (admin, medewerker, superadmin)", mrI && mrI.success && mrI.result.role === "admin" && mrI.result.zijbalk_vast === true && mrA && mrA.success && mrA.result.role === "medewerker" && mrE && mrE.role === "superadmin" && mrE.zijbalk_vast === false, JSON.stringify([mrI, mrA, mrE]));
    // v1.50.0: medewerker zet zelf de kaart terug zichtbaar -> server verbergt ze opnieuw
    if (tArne) {
      const zet = await wsAls(tArne, { type: "frontend/set_user_data", key: "sidebar", value: { panelOrder: ["logbook"], hiddenPanels: [] } });
      await sleep(2500);
      const hTerug = side(arne.id), sbA = (rd("frontend.user_data_" + arne.id) || {}).sidebar || {};
      ok("Rollen 1.50: zelf teruggezet paneel wordt opnieuw verborgen, volgorde blijft", zet && zet.success && Array.isArray(hTerug) && hTerug.includes("map") && (sbA.panelOrder || [])[0] === "logbook", JSON.stringify({ zet, hTerug, sbA }));
    } else ok("Rollen 1.50: zelf teruggezet paneel wordt opnieuw verborgen, volgorde blijft", false, "geen token voor arne");
    // v1.50.0: profielpagina toont de rol, Zijbalk bewerken weg voor admin
    if (tIne) {
      const pctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
      await pctx.addInitScript((t) => { localStorage.setItem("hassTokens", JSON.stringify(t)); localStorage.setItem("selectedLanguage", JSON.stringify("nl")); },
        { ...tIne, hassUrl: BASE, clientId: CLIENT_ID, expires: Date.now() + tIne.expires_in * 1000 });
      const pp = await pctx.newPage();
      // HA 2026.10: rol op /profile, Zijbalk bewerken op /profile/preferences; HA 2026.9: alles op /profile/general
      const kijk = async (pg) => pg.evaluate(() => {
        const all = (root, sel, out = []) => { root.querySelectorAll(sel).forEach((e) => out.push(e)); root.querySelectorAll("*").forEach((e) => e.shadowRoot && all(e.shadowRoot, sel, out)); return out; };
        const hass = document.querySelector("home-assistant").hass;
        const kop = hass.localize("ui.panel.profile.customize_sidebar.header");
        const rows = all(document, "ha-row-item").filter((r) => { const h = r.querySelector('[slot="headline"]'); return h && h.textContent.trim() === kop; });
        return { pad: location.pathname, rol: all(document, ".bt-role").map((e) => e.textContent), rows: rows.length, zichtbaar: rows.filter((r) => r.offsetParent !== null).length };
      });
      // eerste bezoek in een nieuwe browser: HA registreert zijn service worker en herlaadt rond 8 s (controllerchange), dus langer wachten
      const bezoek = async (pg) => { const out = []; let eerste = true; for (const pad of ["/profile", "/profile/preferences"]) { await pg.goto(BASE + pad); await sleep(eerste ? 13000 : 8000); eerste = false; out.push(await kijk(pg)); } return out; };
      const pI = await bezoek(pp);
      const prof = { rol: pI[0].rol, rows: pI[0].rows + pI[1].rows, zichtbaar: pI[0].zichtbaar + pI[1].zichtbaar, pI };
      // lang drukken op de titel van de zijbalk opent het dialoog via show-dialog: geblokkeerd
      await pp.evaluate(() => { const ha = document.querySelector("home-assistant"); const sb = ha.shadowRoot.querySelector("home-assistant-main").shadowRoot.querySelector("ha-sidebar");
        sb.dispatchEvent(new CustomEvent("show-dialog", { bubbles: true, composed: true, detail: { dialogTag: "dialog-edit-sidebar", dialogImport: () => import("/frontend_latest/app.js").catch(() => null), dialogParams: {} } })); });
      await sleep(2500);
      const dlg = await pp.evaluate(() => { const all = (root, sel, out = []) => { root.querySelectorAll(sel).forEach((e) => out.push(e)); root.querySelectorAll("*").forEach((e) => e.shadowRoot && all(e.shadowRoot, sel, out)); return out; }; return all(document, "dialog-edit-sidebar").length; });
      ok("Rollen 1.50: profiel toont de rol van de gebruiker", prof.rol.length > 0 && prof.rol.every((t) => t === "Rol: Admin"), JSON.stringify(prof));
      ok("Rollen 1.50: Zijbalk bewerken verborgen en geblokkeerd voor admin", prof.rows >= 1 && prof.zichtbaar === 0 && dlg === 0, JSON.stringify({ prof, dlg }));
      await pctx.close();
      const pe = await ctx.newPage();
      const pE = await bezoek(pe);
      const profE = { rol: pE[0].rol, zichtbaar: pE[0].zichtbaar + pE[1].zichtbaar, pE };
      ok("Rollen 1.50: superadmin ziet Rol: Superadmin en Zijbalk bewerken", profE.rol.length > 0 && profE.rol.every((t) => /Superadmin/.test(t)) && profE.zichtbaar >= 1, JSON.stringify(profE));
      await pe.close();
    } else ok("Rollen 1.50: profiel toont de rol van de gebruiker", false, "geen token voor ine");
    U = await batch([
      { id: "rol6", type: "set_role", user_id: arne.id, role: "admin" },
      { id: "rol7", type: "set_role", user_id: eigenaar.id, role: "medewerker" },
    ]);
    await sleep(1500);
    hA = side(arne.id);
    ok("Rollen: rol wijzigen past de zijbalk aan", U.rol6 && U.rol6.ok && U.rol6.result.role === "admin" && Array.isArray(hA) && !hA.includes("map"), JSON.stringify({ rol6: U.rol6, hA }));
    ok("Rollen: eigenaar blijft superadmin", U.rol7 && !U.rol7.ok && /eigenaar/.test(U.rol7.error), JSON.stringify(U.rol7));
    {
      const lg = ((await statusNu()).logs || {}).btechnics || [];
      ok("Rollen 1.50: rolwijziging via Work in het logboek", lg.some((e) => /rol van Arne Test: Medewerker → Admin \(via Work\)/.test(e.message)), JSON.stringify(lg.slice(-6)));
    }
    U = await batch([{ id: "rol8", type: "set_role", user_id: arne.id, role: "superadmin" }]);
    const opslag = rd("btechnics_roles") || {};
    ok("Rollen: superadmin wordt HA-beheerder, niet opgeslagen", U.rol8 && U.rol8.ok && U.rol8.result.admin === true && U.rol8.result.role === "superadmin" && !(opslag.admin || []).includes(arne.id) && (opslag.admin || []).includes(ine.id), JSON.stringify({ rol8: U.rol8 && U.rol8.result, opslag }));
    const gr = await (await fetch(BASE + "/api/services/btechnics_branding/get_roles?return_response", { method: "POST", headers: H, body: "{}" })).json();
    const gu = ((gr.service_response || {}).users || []);
    ok("Rollen: service get_roles voor VTO en VIGI", gu.some((u) => u.user_id === ine.id && u.role === "admin") && gu.some((u) => u.user_id === arne.id && u.role === "superadmin") && (gr.service_response.dashboards || {}).map, JSON.stringify(gr).slice(0, 400));
    U = await batch([
      { id: "rol11", type: "set_role", user_id: arne.id, role: "gebruiker" },
      { id: "rol12", type: "update_user", user_id: ine.id, active: false },
    ]);
    ok("Rollen: terug naar gewone gebruiker en uitschakelen", U.rol11 && U.rol11.ok && U.rol11.result.admin === false && U.rol11.result.role === "gebruiker" && U.rol12 && U.rol12.ok && U.rol12.result.active === false && !(await login("ine.test", "EenLangGenoegWachtwoord2")), JSON.stringify([U.rol11, U.rol12]));
    // review v1.49.0: uit het beheer halen geeft onze verborgen panelen terug, de rest blijft
    let hA2 = side(arne.id);
    U = await batch([{ id: "rol16", type: "set_dashboards", dashboards: { map: ["admin"] } }]);
    await sleep(1500);
    const hA3 = side(arne.id);
    ok("Rollen: dashboard uit het beheer komt terug in de zijbalk", Array.isArray(hA2) && hA2.includes("logbook") && Array.isArray(hA3) && hA3.includes("map") && !hA3.includes("logbook"), JSON.stringify({ voor: hA2, na: hA3 }));
    // review v1.49.0: een uitgeschakelde beheerder echt degraderen (is_admin is dan False in HA)
    U = await batch([
      { id: "rol17", type: "set_role", user_id: arne.id, role: "superadmin" },
      { id: "rol18", type: "update_user", user_id: arne.id, active: false },
      { id: "rol19", type: "set_role", user_id: arne.id, role: "medewerker" },
      { id: "rol20", type: "update_user", user_id: arne.id, active: true },
    ]);
    ok("Rollen: uitgeschakelde beheerder wordt echt medewerker", U.rol19 && U.rol19.ok && U.rol20 && U.rol20.ok && U.rol20.result.admin === false && U.rol20.result.role === "medewerker", JSON.stringify([U.rol19, U.rol20]));
    // v1.50.0: rol gewijzigd in HA zelf -> logregel en melding
    await ws({ type: "config/auth/update", user_id: arne.id, group_ids: ["system-admin"] });
    await sleep(2500);
    {
      const sx = await statusNu();
      const lg = (sx.logs || {}).btechnics || [];
      ok("Rollen 1.50: rolwijziging in HA gelogd met melding", lg.some((e) => /rol van Arne Test: Medewerker → Superadmin \(in HA\)/.test(e.message)) && (sx.logs.notifications || []).some((n) => /rollen/i.test(n.title || "")), JSON.stringify({ lg: lg.slice(-4), n: (sx.logs.notifications || []).map((n) => n.title) }));
    }
    U = await batch([{ id: "rol21", type: "set_role", user_id: arne.id, role: "medewerker" }]);
    // v1.50.0: Alleen beheerders vanuit Work
    const nd = await ws({ type: "lovelace/dashboards/create", url_path: "dash-test", title: "Test Dash", require_admin: true, mode: "storage", show_in_sidebar: true }).catch((e) => ({ error: String(e && e.message || e) }));
    await sleep(1000);
    const sysDef = (await ws({ type: "get_panels" })).home ? "home" : null;  // standaard van HA: systemData.default_panel || "home"
    U = await batch([
      { id: "rol22", type: "set_require_admin", url_path: "dash-test", require_admin: false },
      { id: "rol23", type: "set_require_admin", url_path: "energy", require_admin: true },
      { id: "rol35", type: "set_require_admin", url_path: "logbook", require_admin: true },
      { id: "rol24", type: "set_require_admin", url_path: "bestaatniet", require_admin: false },
      { id: "rol25", type: "set_require_admin", url_path: "dash-test", require_admin: "nee" },
      ...(sysDef ? [{ id: "rol33", type: "set_require_admin", url_path: sysDef, require_admin: true }] : []),
    ]);
    await sleep(1000);
    {
      const lijst = await ws({ type: "lovelace/dashboards/list" });
      const d = lijst.find((x) => x.url_path === "dash-test");
      const pn0 = ((await statusNu()).rollen || {}).panels || [];
      const pn = pn0.find((p) => p.url_path === "dash-test"), plb = pn0.find((p) => p.url_path === "energy");
      const wp = await ws({ type: "get_panels" });
      ok("Rollen 1.50: Alleen beheerders uitzetten vanuit Work (dashboard uit de UI)", !nd.error && U.rol22 && U.rol22.ok && U.rol22.result.require_admin === false && d && d.require_admin === false && pn && pn.require_admin === false && pn.bewerkbaar === true, JSON.stringify({ nd, rol22: U.rol22, d, pn }));
      ok("Rollen 1.50: Alleen beheerders voor een standaardpaneel (zoals HA)", U.rol23 && U.rol23.ok && plb && plb.require_admin === true && plb.bewerkbaar === true && wp.energy && wp.energy.require_admin === true, JSON.stringify({ rol23: U.rol23, plb, wp: wp.energy && wp.energy.require_admin }));
      const plog = pn0.find((p) => p.url_path === "logbook");
      ok("Rollen 1.50: Alleen beheerders geweigerd waar HA het niet toelaat", U.rol35 && !U.rol35.ok && /enkel in HA zelf/.test(U.rol35.error) && plog && plog.bewerkbaar === false, JSON.stringify({ rol35: U.rol35, plog }));
      ok("Rollen 1.50: Alleen beheerders weigert onbekend, geen ja/nee en standaard van HA", U.rol24 && !U.rol24.ok && /bestaat niet/.test(U.rol24.error) && U.rol25 && !U.rol25.ok && /true of false/.test(U.rol25.error) && (!sysDef || (U.rol33 && !U.rol33.ok && /standaarddashboard van HA/.test(U.rol33.error))), JSON.stringify([U.rol24, U.rol25, U.rol33, sysDef]));
    }
    U = await batch([{ id: "rol34", type: "set_require_admin", url_path: "energy", require_admin: false }]);
    // v1.50.0 (review): titel die in HA zelf gewijzigd is, wint
    await ws({ type: "frontend/update_panel", url_path: "history", title: "Historiek" });
    await sleep(500);
    {
      const ph = (((await statusNu()).rollen || {}).panels || []).find((p) => p.url_path === "history");
      ok("Rollen 1.50: eigen titel uit HA wint", U.rol34 && U.rol34.ok && ph && ph.title === "Historiek", JSON.stringify({ rol34: U.rol34, ph }));
    }
    await ws({ type: "frontend/update_panel", url_path: "history", title: null });
    // v1.50.1: een in HA verborgen paneel (show_in_sidebar false) blijft beheerbaar in set_dashboards
    await ws({ type: "frontend/update_panel", url_path: "history", show_in_sidebar: false });
    await ws({ type: "lovelace/dashboards/create", url_path: "dash-weg", title: "Weg Dash", mode: "storage" }).catch(() => null);
    await sleep(800);
    U = await batch([{ id: "rol36", type: "set_dashboards", dashboards: { map: ["admin"], history: ["admin"], "dash-weg": ["admin"] } }]);
    {
      const pn = ((await statusNu()).rollen || {}).panels || [];
      const ph = pn.find((p) => p.url_path === "history"), pm = pn.find((p) => p.url_path === "map");
      ok("Rollen 1.50.1: verborgen paneel aanvaard en met in_zijbalk false in panels", U.rol36 && U.rol36.ok && (U.rol36.result.dashboards || {}).history && ph && ph.in_zijbalk === false && pm && pm.in_zijbalk === true, JSON.stringify({ rol36: U.rol36, ph, pm }));
    }
    const dw = (await ws({ type: "lovelace/dashboards/list" })).find((x) => x.url_path === "dash-weg");
    if (dw) await ws({ type: "lovelace/dashboards/delete", dashboard_id: dw.id }).catch(() => null);
    await sleep(800);
    U = await batch([
      { id: "rol38", type: "set_dashboards", dashboards: { map: ["admin"], history: ["admin"], "dash-weg": ["admin"] } },
      { id: "rol39", type: "set_dashboards", dashboards: { map: ["admin"], "dash-nooit": ["admin"] } },
    ]);
    ok("Rollen 1.50.1: verwijderd maar beheerd dashboard blokkeert de volledige keuze niet", !!dw && U.rol38 && U.rol38.ok && U.rol39 && !U.rol39.ok && /bestaat niet/.test(U.rol39.error), JSON.stringify({ dw: !!dw, rol38: U.rol38, rol39: U.rol39 }));
    await ws({ type: "frontend/update_panel", url_path: "history", show_in_sidebar: null });
    U = await batch([{ id: "rol37", type: "set_dashboards", dashboards: { map: ["admin"] } }]);
    // v1.50.0: standaarddashboard per rol (dashboards nu: map enkel admin)
    U = await batch([
      { id: "rol26", type: "set_standaard", standaard: { medewerker: "map" } },
      { id: "rol27", type: "set_standaard", standaard: { medewerker: "logbook", gebruiker: "history" } },
    ]);
    await sleep(1500);
    ok("Rollen 1.50: standaard dat de rol niet ziet geweigerd", U.rol26 && !U.rol26.ok && /zichtbaar/.test(U.rol26.error), JSON.stringify(U.rol26));
    ok("Rollen 1.50: standaarddashboard per rol gezet", U.rol27 && U.rol27.ok && core(arne.id).default_panel === "logbook" && core(eigenaar.id).default_panel === undefined && (((await statusNu()).rollen || {}).standaard || {}).medewerker === "logbook", JSON.stringify({ rol27: U.rol27, arne: core(arne.id), eig: core(eigenaar.id) }));
    U = await batch([
      { id: "rol28", type: "set_dashboards", dashboards: { map: ["admin"], logbook: ["admin"] } },
      { id: "rol29", type: "set_require_admin", url_path: "dash-test", require_admin: true },
    ]);
    ok("Rollen 1.50: standaard verbergen geweigerd", U.rol28 && !U.rol28.ok && /standaarddashboard/.test(U.rol28.error) && U.rol29 && U.rol29.ok, JSON.stringify([U.rol28, U.rol29]));
    // gebruiker kiest zelf iets anders: blijft staan zolang rol en instelling gelijk blijven
    const tArne2 = await tokenVoor("arne.test", arne.password);
    const eigen = tArne2 ? await wsAls(tArne2, { type: "frontend/set_user_data", key: "core", value: { ...core(arne.id), default_panel: "map" } }) : null;
    U = await batch([{ id: "rol30", type: "set_dashboards", dashboards: { map: ["admin"] } }]);
    await sleep(1500);
    const naEigen = core(arne.id).default_panel;
    U = await batch([{ id: "rol31", type: "set_role", user_id: arne.id, role: "gebruiker" }]);
    await sleep(1500);
    const naRol = core(arne.id).default_panel;
    U = await batch([{ id: "rol32", type: "set_standaard", standaard: {} }]);
    await sleep(1500);
    const naLeeg = core(arne.id);
    ok("Rollen 1.50: eigen keuze blijft, rolwijziging zet de standaard, leeg haalt ze weg", eigen && eigen.success && naEigen === "map" && naRol === "history" && U.rol32 && U.rol32.ok && naLeeg.default_panel === undefined, JSON.stringify({ eigen, naEigen, naRol, naLeeg }));
    await ws({ type: "lovelace/dashboards/delete", dashboard_id: (await ws({ type: "lovelace/dashboards/list" })).find((x) => x.url_path === "dash-test").id }).catch(() => null);
    U = await batch([
      { id: "rol13", type: "delete_user", user_id: ine.id },
      { id: "rol14", type: "delete_user", user_id: arne.id },
      { id: "rol15", type: "set_dashboards", dashboards: {} },
    ]);
    const na = rd("btechnics_roles") || {};
    ok("Rollen: verwijderde gebruiker ook uit de rollen", U.rol13 && U.rol13.ok && !(na.admin || []).includes(ine.id) && U.rol15 && U.rol15.ok && Object.keys(na.dashboards || {}).length === 0, JSON.stringify(na));
    // v1.54.0: een medewerker met een verborgen dashboard, voor de test bij het verwijderen van de integratie
    U = await batch([{ id: "rolw1", type: "create_user", name: "Rol Weg", username: "rolweg", admin: false }]);
    const rw = U.rolw1 && U.rolw1.ok ? U.rolw1.result : null;
    if (rw) {
      U = await batch([
        { id: "rolw2", type: "set_role", user_id: rw.id, role: "medewerker" },
        { id: "rolw3", type: "set_dashboards", dashboards: { map: ["admin"] } },
      ]);
      await sleep(1500);
    }
    ok("Rollen 1.54.0: medewerker klaar voor de verwijdertest", !!rw && (side(rw.id) || []).includes("map"), JSON.stringify({ rw: rw && rw.id, side: rw && side(rw.id) }));
  }
  const sm = (await (await fetch(BASE + "/api/services/btechnics_branding/send_status?return_response", { method: "POST", headers: H, body: "{}" })).json()).service_response.bericht;
  ok("Gebruikers: klant ziet een melding in HA", (sm.logs.notifications || []).some((n) => /gebruikersbeheer/i.test(n.title)), (sm.logs.notifications || []).map((n) => n.title).join(","));
  const hlog = await (await fetch(BASE + "/api/error_log", { headers: H })).text().catch(() => "");
  ok("Gebruikers: wachtwoord nergens in het HA log", !hlog.includes("EenLangGenoegWachtwoord1") && !(nieuw && hlog.includes(nieuw.password)), "");

  // v1.46.0: deurtoegang vanuit Btechnics Work (btechnics_toegang.werk)
  {
    let T = await batch([{ id: "t0", type: "toegang", actie: "overzicht", velden: {} }]);
    ok("Toegang: standaard uit", T.t0 && !T.t0.ok && /deurtoegang op afstand staat uit/.test(T.t0.error), JSON.stringify(T.t0));
    let sb0 = (await (await fetch(BASE + "/api/services/btechnics_branding/send_status?return_response", { method: "POST", headers: H, body: "{}" })).json()).service_response.bericht;
    ok("Toegang: uit = geen blok en remote.toegang false", sb0.remote && sb0.remote.toegang === false && !("toegang" in sb0), JSON.stringify(sb0.remote));
    await setOpts({ ...ALLES, status_url: `http://${GW}:8999/status`, remote_users: true, remote_toegang: true }); await sleep(1000);
    T = await batch([
      { id: "t1", type: "toegang", actie: "overzicht", velden: {}, door: "Matthias" },
      { id: "t2", type: "toegang", actie: "uitnodigen", velden: { persoon: "p1" }, door: "Matthias" },
      { id: "t3", type: "toegang", actie: "tijdelijke_code", velden: { deur: "voordeur" } },
      { id: "t4", type: "toegang", actie: "deur_weg", velden: {} },
      { id: "t5", type: "toegang", velden: {} },
    ]);
    ok("Toegang: toegelaten actie geeft het antwoord terug", T.t1 && T.t1.ok && T.t1.result.schema === 1 && T.t1.result.deuren[0].id === "voordeur", JSON.stringify(T.t1));
    ok("Toegang: uitnodigen stuurt de url een keer naar Work", T.t2 && T.t2.ok && /geheim-uitnodiging/.test(T.t2.result.url || ""), JSON.stringify(T.t2 && { ...T.t2, result: { ...T.t2.result, url: T.t2.result.url ? "***" : null } }));
    ok("Toegang: tijdelijke code naar Work", T.t3 && T.t3.ok && T.t3.result.code === "918273", JSON.stringify(T.t3 && T.t3.ok));
    ok("Toegang: fout van Toegang wordt code toegang met regel", T.t4 && !T.t4.ok && T.t4.code === "toegang" && /onbekende deur/.test(T.t4.regel || "") && /onbekende deur/.test(T.t4.error), JSON.stringify(T.t4));
    ok("Toegang: actie ontbreekt geweigerd", T.t5 && !T.t5.ok && /actie/.test(T.t5.error), JSON.stringify(T.t5));
    await sleep(1500);
    const store = fs.readFileSync(path.join(process.env.BT_CONFIG_DIR, ".storage", "btechnics_branding.remote"), "utf8");
    ok("Toegang: url en code staan niet in de Store", store.includes('"t2"') && store.includes('"t3"') && !store.includes("geheim-uitnodiging") && !store.includes("918273"), store.length + " tekens");
    const sb = (await (await fetch(BASE + "/api/services/btechnics_branding/send_status?return_response", { method: "POST", headers: H, body: "{}" })).json()).service_response.bericht;
    ok("Toegang: statusblok met overzicht en remote.toegang", sb.remote && sb.remote.toegang === true && sb.toegang && sb.toegang.schema === 1 && sb.toegang.deuren.length === 1, JSON.stringify({ remote: sb.remote && sb.remote.toegang, toegang: sb.toegang }));
  }

  // v1.39.0: desktop-app die tijdens de opstart van HA verbindt (voor deze integratie
  // geladen is) en daarna verbonden blijft, zoals de app na een HACS-update doet.
  const appToken = await ws({ type: "auth/long_lived_access_token", client_name: "Btechnics IOT Herstarttest", lifespan: 30 });
  const APP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Btechnics IOT/3.7.1 Chrome/138.0.0.0 Electron/37.2.0 Safari/537.36 BtechnicsIOT/3.7.1";
  let appWs = null, appSince = 0, appAuth = [];
  const appConnect = () => { try { if (appWs) appWs.close(); } catch {} appSince = Date.now();
    appWs = new WebSocket(BASE.replace(/^http/, "ws") + "/api/websocket", { headers: { "User-Agent": APP_UA } });
    appWs.onmessage = (e) => { const m = JSON.parse(e.data); if (m.type === "auth_required") appWs.send(JSON.stringify({ type: "auth", access_token: appToken })); if (m.type === "auth_ok") appAuth.push(Date.now()); };
    appWs.onerror = () => {}; };
  let appTimer = null;  // pas starten als HA neergaat: de eerste aanmelding valt dan in de opstart

  // v1.35.0: herstart op afstand (eerst configuratiecontrole). Toestel herstarten kan niet in een container.
  resultaten.length = 0;
  wachtrij.push({ id: "r1", type: "reboot_host" }, { id: "r2", type: "restart" }, { id: "r3", type: "send_status" });
  for (let i = 0; i < 30 && resultaten.length < 3; i++) await sleep(3000);
  const RR = Object.fromEntries(resultaten.map((x) => [x.id, x]));
  ok("Op afstand: toestel herstarten geweigerd buiten HA OS", RR.r1 && RR.r1.ok === false && /HA OS/.test(RR.r1.error), JSON.stringify(RR.r1));
  ok("Op afstand: herstart aanvaard na configuratiecontrole", RR.r2 && RR.r2.ok === true && RR.r2.result.herstart_over_s > 0, JSON.stringify(RR.r2));
  ok("Veilig: na een herstart niets meer uit dezelfde reeks", RR.r3 && RR.r3.ok === false && /overgeslagen/.test(RR.r3.error), JSON.stringify(RR.r3));
  let down = false, up = false;
  for (let i = 0; i < 40 && !down; i++) { try { const r = await fetch(BASE + "/api/", { headers: H, signal: AbortSignal.timeout(3000) }); if (r.status >= 500) down = true; } catch { down = true; } if (!down) await sleep(1500); }
  appTimer = setInterval(() => { if (!appWs || appWs.readyState >= 2 || (appWs.readyState === 0 && Date.now() - appSince > 2000)) appConnect(); }, 300);
  for (let i = 0; i < 90 && down && !up; i++) { await sleep(3000); try { const r = await fetch(BASE + "/api/", { headers: H, signal: AbortSignal.timeout(3000) }); up = r.status === 200; } catch {} }
  ok("Op afstand: HA herstart en komt terug", down && up, `down ${down} up ${up}`);
  let startMsg = null;
  for (let i = 0; i < 30 && !startMsg; i++) { await sleep(3000); startMsg = ontvangen.filter((x) => /start/.test(x.body.reason || "")).pop(); }
  ok("Op afstand: status na herstart", !!startMsg, startMsg ? startMsg.body.reason : "niets");
  {
    const na = (await (await fetch(BASE + "/api/services/btechnics_branding/send_status?return_response", { method: "POST", headers: H, body: "{}" })).json()).service_response.bericht.desktop_apps || [];
    const rij = na.find((r) => r.naam === "Btechnics IOT Herstarttest");
    ok("Desktop: app die tijdens de opstart verbond staat in de lijst", !!rij && rij.app_versie === "3.7.1" && rij.platform === "windows" && !!rij.laatste_ip, JSON.stringify({ rij, aanmeldingen: appAuth.length }));
    clearInterval(appTimer); try { appWs.close(); } catch {}
  }
  // Dezelfde opdracht opnieuw aangeboden na de herstart: nooit een tweede keer
  resultaten.length = 0; opgehaald.length = 0;
  wachtrij.push({ id: "r2", type: "restart" });
  for (let i = 0; i < 30 && resultaten.length === 0; i++) await sleep(3000);
  await sleep(15000);
  let nogOp = false; try { nogOp = (await fetch(BASE + "/api/", { headers: H, signal: AbortSignal.timeout(3000) })).status === 200; } catch {}
  const herhaald = resultaten.find((r) => r.id === "r2");
  ok("Veilig: uitgevoerde opdracht na herstart niet opnieuw (wel resultaat opnieuw gemeld)", opgehaald.length > 0 && nogOp && herhaald && herhaald.result && herhaald.result.herhaald === true, `opgehaald ${opgehaald.length} op ${nogOp} ${JSON.stringify(herhaald)}`);
  await page.goto(BASE + "/config/dashboard"); await sleep(8000);

  // v1.33.1: sleutel leegmaken (de interface stuurt een leeg veld niet mee)
  await setOpts({ ...ALLES, status_url: `http://${GW}:8999/status`, status_token_remove: true }); await sleep(500);
  const leeg = (await (await fetch(BASE + "/api/services/btechnics_branding/send_status?return_response", { method: "POST", headers: H, body: "{}" })).json()).service_response;
  ok("Status: sleutel leegmaken stopt het versturen", leeg && leeg.resultaat.ok === false && /geen sleutel/.test(leeg.resultaat.error), JSON.stringify(leeg && leeg.resultaat));
  srv.close();
  await page.goto(BASE + "/config/dashboard"); await sleep(8000);
  await fetch(BASE + "/api/btechnics_branding/health", { method: "POST", headers: H, body: JSON.stringify({ problems: [] }) });
}

// ---------------------------------------------------------------- planning op het uur
{
  const cfg = await (await fetch(BASE + "/api/config", { headers: H })).json();
  const nu = new Date(Date.now() + 70 * 1000);
  const hhmm = new Intl.DateTimeFormat("nl-BE", { timeZone: cfg.time_zone, hour: "2-digit", minute: "2-digit", hour12: false }).format(nu);
  const entries = await (await fetch(BASE + "/api/config/config_entries/entry", { headers: H })).json();
  const entry = entries.find((e) => e.domain === "btechnics_branding");
  let f = await (await fetch(BASE + "/api/config/config_entries/options/flow", { method: "POST", headers: H, body: JSON.stringify({ handler: entry.entry_id }) })).json();
  f = await (await fetch(BASE + "/api/config/config_entries/options/flow/" + f.flow_id, { method: "POST", headers: H,
    body: JSON.stringify({ auto_update: true, auto_update_time: hhmm + ":00", auto_update_categories: ["system", "addons", "hacs", "firmware"], auto_update_backup: true }) })).json();
  let last = null;
  for (let i = 0; i < 30; i++) {
    await sleep(5000);
    last = (await (await fetch(BASE + "/api/btechnics_branding/health", { headers: H })).json()).auto_update_last;
    if (last && last.trigger === "schema") break;
  }
  ok("Start zelf op het ingestelde uur", !!last && last.trigger === "schema", `${hhmm} ${cfg.time_zone} -> ${last ? last.trigger + " " + last.started : "niets"}`);
}

// ---------------------------------------------------------------- verwerkersovereenkomst bij Instellingen
{
  const entries = await (await fetch(BASE + "/api/config/config_entries/entry", { headers: H })).json();
  const entry = entries.find((e) => e.domain === "btechnics_branding");
  const PDF = "/api/btechnics_branding/overeenkomst.pdf", PANEEL = "btechnics-overeenkomst";
  const A = { authorization: H.authorization };
  const laadOp = async (inhoud) => {
    const fd = new FormData(); fd.append("file", new Blob([inhoud], { type: "application/pdf" }), "x.pdf");
    const { file_id } = await (await fetch(BASE + "/api/file_upload", { method: "POST", headers: A, body: fd })).json();
    const f = await (await fetch(BASE + "/api/config/config_entries/options/flow", { method: "POST", headers: H, body: JSON.stringify({ handler: entry.entry_id }) })).json();
    const v = Object.fromEntries(f.data_schema.filter((s) => s.default !== undefined).map((s) => [s.name, s.default]));
    return (await fetch(BASE + "/api/config/config_entries/options/flow/" + f.flow_id, { method: "POST", headers: H, body: JSON.stringify({ ...v, overeenkomst: file_id }) })).json();
  };
  const stand = () => page.evaluate((p) => {
    const uit = []; const zoek = (r) => { for (const el of r.querySelectorAll("*")) { if (el.matches(`a[href="/${p}"]`)) uit.push(el); if (el.shadowRoot) zoek(el.shadowRoot); } }; zoek(document);
    const h = document.querySelector("home-assistant").hass; return { rijen: uit.length, paneel: h.panels[p] || null };
  }, PANEEL);
  await page.goto(BASE + "/config/dashboard"); await sleep(8000);
  const voor = await stand();
  ok("Overeenkomst: zonder pdf geen rij en geen pagina", voor.rijen === 0 && !voor.paneel && (await fetch(BASE + PDF, { headers: A })).status === 404, JSON.stringify(voor));
  const fout = await laadOp("<html>geen pdf</html>");
  ok("Overeenkomst: ander bestand geweigerd", !!fout.errors && fout.errors.overeenkomst === "invalid_pdf", JSON.stringify(fout.errors));
  const goed = await laadOp("%PDF-1.4\n%%EOF\n");
  ok("Overeenkomst: pdf opgeladen", goed.type === "create_entry", goed.type);
  await sleep(1500);
  const lees = await fetch(BASE + PDF, { headers: A });
  ok("Overeenkomst: beheerder leest de pdf", lees.status === 200 && lees.headers.get("content-type") === "application/pdf" && (await lees.text()).startsWith("%PDF-"), String(lees.status));
  // Gewone gebruiker, met een eigen aanmelding. (Zonder aanmelding telt HA als mislukte login, een keer volstaat.)
  ok("Overeenkomst: zonder aanmelding geweigerd", (await fetch(BASE + PDF)).status === 401);
  const roep = (m) => page.evaluate((x) => document.querySelector("home-assistant").hass.callWS(x), m);
  const nu = await roep({ type: "config/auth/create", name: "Lezer", group_ids: ["system-users"], local_only: false });
  await roep({ type: "config/auth_provider/homeassistant/create", user_id: nu.user.id, username: "lezer", password: "lezer12345" });
  let lf = await (await fetch(BASE + "/auth/login_flow", { method: "POST", body: JSON.stringify({ client_id: CLIENT_ID, handler: ["homeassistant", null], redirect_uri: CLIENT_ID }) })).json();
  lf = await (await fetch(BASE + "/auth/login_flow/" + lf.flow_id, { method: "POST", body: JSON.stringify({ client_id: CLIENT_ID, username: "lezer", password: "lezer12345" }) })).json();
  const gt = await (await fetch(BASE + "/auth/token", { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code: lf.result, client_id: CLIENT_ID }) })).json();
  ok("Overeenkomst: gewone gebruiker geweigerd", (await fetch(BASE + PDF, { headers: { authorization: "Bearer " + gt.access_token } })).status === 403);
  await page.goto(BASE + "/config/dashboard"); await sleep(8000);
  const na = await stand();
  ok("Overeenkomst: een rij bij Instellingen, enkel voor beheerders", na.rijen === 1 && !!na.paneel && na.paneel.require_admin === true, JSON.stringify(na));
  await page.locator(`a[href="/${PANEEL}"]`).click(); await sleep(5000);
  const kader = page.frames().find((x) => x.url().endsWith("/btechnics_branding/overeenkomst"));
  const knop = kader ? await kader.evaluate(() => { const o = document.getElementById("open"); return { open: !o.classList.contains("hide"), href: o.getAttribute("href"), datum: document.getElementById("datum").textContent }; }) : null;
  ok("Overeenkomst: rij opent de pagina met de knop", !!knop && knop.open && /^Toegevoegd op /.test(knop.datum) && (await fetch(BASE + knop.href)).status === 200, JSON.stringify(knop && { open: knop.open, datum: knop.datum }));
  // De klik moet vanuit het hoofdvenster openen: vanuit het frame blokkeert de sandbox de pdf-lezer
  const viaHoofd = kader ? await kader.evaluate(() => { const echt = window.parent.open; let u = null; window.parent.open = (x) => { u = x; }; document.getElementById("open").click(); window.parent.open = echt; return u; }) : null;
  ok("Overeenkomst: knop opent de pdf buiten het frame", !!viaHoofd && viaHoofd.includes(PDF));
  const inZijbalk = await page.evaluate((p) => !!document.querySelector("home-assistant").shadowRoot.querySelector("home-assistant-main").shadowRoot.querySelector("ha-sidebar").shadowRoot.querySelector("#sidebar-panel-" + p), PANEEL);
  ok("Overeenkomst: niet in de zijbalk", !inZijbalk);
  await page.goto(BASE + "/config/dashboard"); await sleep(5000);
}

// ---------------------------------------------------------------- verwijderen: niets achterlaten
{
  const entries = await (await fetch(BASE + "/api/config/config_entries/entry", { headers: H })).json();
  const entry = entries.find((e) => e.domain === "btechnics_branding");
  const cfgDir = process.env.BT_CONFIG_DIR;
  const store = path.join(cfgDir, ".storage/btechnics_branding.auto_update");
  const logoDir = path.join(cfgDir, "btechnics_branding");
  const hadStore = fs.existsSync(store);
  fs.mkdirSync(logoDir, { recursive: true });
  fs.writeFileSync(path.join(logoDir, "customer_logo.png"), fs.readFileSync(path.join(COMP, "app-icon-192.png")));
  // v1.54.0: welke panelen verbergen wij nu per gebruiker (rollen)
  const rdS = (f) => { const r = spawnSync("docker", ["exec", "bt-ha", "cat", "/config/.storage/" + f], { encoding: "utf8" }); try { return JSON.parse(r.stdout).data; } catch { return null; } };
  const onzeVoor = ((rdS("btechnics_roles") || {}).verborgen) || {};
  const del = await fetch(BASE + "/api/config/config_entries/entry/" + entry.entry_id, { method: "DELETE", headers: H });
  await sleep(6000);
  {
    const rollenNa = rdS("btechnics_roles") || {};
    const nogVerborgen = Object.entries(onzeVoor).filter(([uid, ps]) => {
      const h = ((rdS("frontend.user_data_" + uid) || {}).sidebar || {}).hiddenPanels || [];
      return ps.some((p) => h.includes(p));
    });
    ok("Verwijderen 1.54.0: dashboards die wij per rol verborgen, komen terug; rollen blijven", Object.keys(onzeVoor).length > 0 && nogVerborgen.length === 0 && Object.keys(rollenNa.verborgen || {}).length === 0 && (rollenNa.medewerker || []).length > 0, JSON.stringify({ voor: onzeVoor, nog: nogVerborgen, na: Object.keys(rollenNa) }));
  }
  ok("Verwijderen: integratie weg", del.status === 200, String(del.status));
  ok("Verwijderen: tellingen opgeruimd", hadStore && !fs.existsSync(store), `voor ${hadStore} na ${fs.existsSync(store)}`);
  ok("Verwijderen: klantenlogo opgeruimd", !fs.existsSync(logoDir) || fs.readdirSync(logoDir).length === 0, fs.existsSync(logoDir) ? fs.readdirSync(logoDir).join(",") : "weg");
  const reg = await page.evaluate(() => document.querySelector("home-assistant").hass.callWS({ type: "config/entity_registry/get", entity_id: "update.test_faalt" }));
  ok("Verwijderen: niets meer verborgen", reg.hidden_by !== "integration", String(reg.hidden_by));
  const nogPanel = await page.evaluate(() => !!document.querySelector("home-assistant").hass.panels["btechnics-app"]);
  ok("Verwijderen: zijbalk-item weg", !nogPanel);
}

await browser.close();

// ---------------------------------------------------------------- resultaat
const fails = results.filter((x) => !x.pass);
console.log(`\n${results.length - fails.length}/${results.length} geslaagd`);
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    `### Btechnics IOT tegen HA ${process.env.HA_TAG || ""}\n\n| Test | Resultaat |\n|---|---|\n` +
    results.map((x) => `| ${x.name} | ${x.pass ? "OK" : "**FOUT** " + x.detail} |`).join("\n") + "\n");
}
process.exit(fails.length ? 1 : 0);
