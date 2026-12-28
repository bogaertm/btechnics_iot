/**
 * Btechnics IOT Features: frontend.
 *
 * Geladen door de integratie op elke pagina. Vervangt naam en logo van Home
 * Assistant door Btechnics IOT (ook in shadow DOM), zet de huiskleuren, de zoom
 * per toestel, de zijbalkkop met klantenlogo en de neutrale woordkeuze, en meldt
 * aan de zelfcontrole of alles nog werkt.
 *
 * De versiegeschiedenis staat in de releases op GitHub.
 */
const BRAND = "Btechnics IOT";
// Bovenaan, want BT gebruikt de versie in de adressen. Iconen en logo staan
// 31 dagen in de cache (cache_headers van HA); een nieuwe versie geeft een nieuw adres.
const BT_VERSION = "1.62.6";

const BT = {
  logo: "/btechnics_branding/logo.svg?v=" + BT_VERSION,
  // Logo met baseline en witte tekst voor de petrol zijbalkkop
  logoSidebar: "/btechnics_branding/logo-zijbalk.svg?v=" + BT_VERSION,
  icon: "/btechnics_branding/app-icon-192.png?v=" + BT_VERSION,
  loginText: BRAND,
  loginSize: 24,
  sidebarText: BRAND,
  sidebarSize: 16,
  zoomDesktop: 80,
  zoomMobile: 85,
  zoomBreakpoint: 870,
  customerLogo: null,   // URL van het geuploade klantenlogo (of null)
  customerScale: 100,   // schaal in % t.o.v. het Btechnics logo
};

// Installeren als app (PWA). Chrome, Edge en Samsung Internet sturen
// beforeinstallprompt naar het hoofdvenster, niet naar de IOT APP pagina (die is een
// iframe). We bewaren het hier; de pagina roept window.parent.btInstall() aan.
window.btInstallPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); window.btInstallPrompt = e; });
window.addEventListener("appinstalled", () => { window.btInstallPrompt = null; window.btInstalled = true; });
window.btIsStandalone = () => {
  try { return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true; }
  catch (e) { return false; }
};
window.btInstall = async () => {
  const p = window.btInstallPrompt;
  if (!p) return "geen";
  p.prompt();
  const r = await p.userChoice.catch(() => ({ outcome: "dismissed" }));
  window.btInstallPrompt = null;
  return r.outcome;
};

async function loadConfig() {
  try {
    const r = await fetch("/api/btechnics_branding/config");
    if (r.ok) {
      const d = await r.json();
      BT.loginText   = d.login_text        || BT.loginText;
      BT.loginSize   = d.login_text_size   || BT.loginSize;
      if (d.zoom_desktop)    BT.zoomDesktop    = d.zoom_desktop;
      if (d.zoom_mobile)     BT.zoomMobile     = d.zoom_mobile;
      if (d.zoom_breakpoint) BT.zoomBreakpoint = d.zoom_breakpoint;
      BT.customerLogo = d.customer_logo || null;
      if (d.customer_logo_scale) BT.customerScale = d.customer_logo_scale;
    }
  } catch(e) {}
}

const style = document.createElement("style");
style.textContent = `
  #ha-launch-screen svg         { display: none !important; }
  #ha-launch-screen img.ha-logo { width: auto !important; height: 80px !important; }
  .ohf-logo                     { display: none !important; }
`;
document.head.appendChild(style);

// Mutaties binnen shadow roots zijn onzichtbaar voor een observer op document;
// daarom observeren we elke shadow root die we tegenkomen (eenmalig).
const observedRoots = new WeakSet();
let patching = false;
let patchTimer = null;
// Hoogstens een patchronde per 300 ms. Een dashboard met sensoren die elke
// seconde wijzigen gaf anders een volledige ronde door de hele pagina bij elke waarde.
let lastPatch = 0;
function schedulePatch() {
  // Niets doen zolang het scherm verborgen is (tablet in slaap, ander tabblad)
  if (patching || patchTimer || document.hidden) return;
  const wacht = Math.max(60, 300 - (Date.now() - lastPatch));
  patchTimer = setTimeout(() => { patchTimer = null; patchAll(); }, wacht);
}
function observeRoot(root) {
  if (observedRoots.has(root)) return;
  observedRoots.add(root);
  try {
    new MutationObserver(schedulePatch)
      .observe(root, { childList: true, subtree: true, characterData: true });
  } catch(e) {}
}

function deepQuery(root, selector) {
  const found = [];
  try {
    found.push(...root.querySelectorAll(selector));
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) { observeRoot(el.shadowRoot); found.push(...deepQuery(el.shadowRoot, selector)); }
      // HACS draait in een eigen iframe (zelfde domein). Ook daarin zoeken,
      // anders blijft daar het "icon not available" icoon van de brands CDN staan.
      if (el.tagName === "IFRAME") {
        let doc = null;
        try { doc = el.contentDocument; } catch(e) {}
        if (doc && doc.documentElement) {
          observeRoot(doc.documentElement);
          found.push(...deepQuery(doc, selector));
        }
      }
    }
  } catch(e) {}
  return found;
}

const EDITABLE_SEL = ".cm-editor, .cm-content, [contenteditable=\"\"], [contenteditable=\"true\"], textarea, input, pre, code";

function deepReplaceText(root, from, to) {
  try {
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'g');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      // Nooit in bewerkbare tekst. De code editor (CodeMirror) leest een
      // wijziging in zijn DOM terug als invoer, dus "Home Assistant" in YAML of een
      // template zou echt aangepast en mee opgeslagen worden.
      if (node.parentElement && node.parentElement.closest(EDITABLE_SEL)) continue;
      // Bevat de nieuwe tekst de oude (bv. "Welkom thuis, familie X"), dan is een
      // node met de nieuwe tekst al klaar; anders groeit hij bij elke ronde
      if (to.includes(from) && node.textContent.includes(to)) continue;
      if (node.textContent.includes(from)) {
        node.textContent = node.textContent.replace(re, to);
      }
    }
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) deepReplaceText(el.shadowRoot, from, to);
    }
  } catch(e) {}
}

// Klantenlogo naast het Btechnics logo (zijbalk, aanmeldscherm, opstartscherm).
// baseHeight = hoogte van het Btechnics logo op die plaats, in px.
function ensureCustomerLogo(container, afterEl, cls, baseHeight, gap) {
  if (!BT.customerLogo || !container) return;
  let img = container.querySelector("." + cls);
  if (!img) {
    img = document.createElement("img");
    img.className = cls;
    img.alt = "";
    if (afterEl && afterEl.parentNode === container) afterEl.after(img);
    else container.appendChild(img);
  }
  const h = Math.round(baseHeight * BT.customerScale / 100);
  img.style.cssText = "height:" + h + "px;width:auto;max-width:" + Math.round(h * 3) +
    "px;display:block;flex-shrink:1;min-width:0;object-fit:contain;margin-left:" + gap + "px;";
  if (img.getAttribute("src") !== BT.customerLogo) img.src = BT.customerLogo;
}

function patchLaunchScreen() {
  const screen = document.getElementById("ha-launch-screen");
  if (!screen) return;
  // De server zet het Btechnics logo al in <img class="ha-logo">. Komt de
  // HTML nog uit een oude cache van de service worker, dan zetten we het hier.
  let img = screen.querySelector("img.ha-logo") || screen.querySelector(".bt-logo");
  if (!img) {
    img = document.createElement("img");
    img.className = "bt-logo";
    screen.prepend(img);
  }
  if (img.getAttribute("src") !== BT.logo) img.src = BT.logo;
  img.alt = "";
  img.style.cssText = "height:80px;width:auto;flex-shrink:0;display:block;";
  ensureCustomerLogo(img.parentNode, img, "bt-launch-customer-logo", 80, 24);
}

// Aanmeldscherm toont het btechnics.be logo (petrol, met baseline), niet het app-icoon
function btLoginLogo(img) {
  img.src = BT.logo;
  img.style.height = "56px";
  img.style.width = "auto";
  img.style.maxWidth = "100%";
  img.dataset.bt = "1";
}

function patchLoginPage() {
  deepQuery(document, 'img[src*="favicon-192x192"], img[src*="favicon-512x512"], img[src*="favicon-384x384"]')
    .forEach(img => { if (!img.dataset.bt) { btLoginLogo(img); } });

  // Aanmeldscherm: <div class="header"><img></div> (authorize.html.template)
  const loginHeader = document.querySelector(".content > .header");
  if (loginHeader) {
    const icon = loginHeader.querySelector("img:not(.bt-login-customer-logo)");
    // De server zette hier al het app-icoon; dat wordt het logo
    if (icon && icon.dataset.bt !== "logo") { btLoginLogo(icon); icon.dataset.bt = "logo"; icon.removeAttribute("height"); }
    ensureCustomerLogo(loginHeader, icon, "bt-login-customer-logo", 56, 20);
  }

  const haAuthEls = deepQuery(document, 'ha-authorize, ha-auth-flow, ha-auth');
  haAuthEls.forEach(haAuth => {
    if (haAuth.shadowRoot) {
      haAuth.shadowRoot.querySelectorAll('img').forEach(img => {
        if (!img.dataset.bt) btLoginLogo(img);
      });
    }
  });

  deepReplaceText(document.body, "Welkom thuis!", BT.loginText);
  deepReplaceText(document.body, "Welkom thuis", BT.loginText);
  deepReplaceText(document.body, "Welcome home!", BT.loginText);
  deepReplaceText(document.body, "Welcome home", BT.loginText);
}

function patchSidebar() {
  const ha     = document.querySelector("home-assistant");
  const main   = ha?.shadowRoot?.querySelector("home-assistant-main");
  const mainSR = main?.shadowRoot;
  if (!mainSR) return;
  const sidebar = mainSR.querySelector("ha-drawer")?.querySelector("ha-sidebar");
  const sr      = sidebar?.shadowRoot;
  if (!sr) return;
  loadSidebarConfig();

  const title = sr.querySelector(".title");
  if (!title) return;
  health.sidebar = true;

  for (const node of [...title.childNodes])
    if (node.nodeType === Node.TEXT_NODE) node.remove();

  // De petrol kop is enkel van Btechnics, even hoog
  // als de bovenbalk, met het logo zonder baseline (de baseline is pas leesbaar vanaf 140px
  // breed). Klantlogo en klantnaam staan in een eigen witte band onder de kop (zie verder).
  const LOGO_H = 24;
  title.style.cssText = "display:flex;align-items:center;overflow:hidden;padding-left:8px;" +
    "padding-right:12px;box-sizing:border-box;flex:1 1 auto;min-width:0;";

  let logo = sr.querySelector(".bt-sidebar-logo");
  if (!logo) {
    logo = document.createElement("img");
    logo.className = "bt-sidebar-logo";
    logo.alt = "Btechnics";
    // Na een update zonder herstart draait nog de oude backend, die logo-zijbalk.svg
    // nog niet kent; dan het gewone logo tonen in plaats van niets
    logo.addEventListener("error", () => {
      if (logo.dataset.btFout) return;
      logo.dataset.btFout = "1";
      logo.src = BT.logo;
    });
  }
  if (!logo.dataset.btFout && logo.getAttribute("src") !== BT.logoSidebar) logo.src = BT.logoSidebar;
  logo.style.cssText = "height:" + LOGO_H + "px;width:auto;max-width:100%;object-fit:contain;" +
    "object-position:left center;display:block;flex-shrink:1;min-width:0;";
  if (logo.parentNode !== title) title.insertBefore(logo, title.firstChild);
  // oude onderdelen van voor v1.56.0 opruimen
  for (const oud of sr.querySelectorAll(".bt-logos, .menu .bt-sidebar-text, .menu .bt-sidebar-customer-logo"))
    if (!oud.contains(logo)) oud.remove();

  // Kleuren van de kop. Selectie volgens de stijlgids (Navigatie, 6/12/2026):
  // actief item = pil (radius-pil) in petrol met witte tekst 700, gewone items zonder vlak in
  // grijs 500, hoogte 40px, geen randje of streep naast het actieve item en geen schaduw.
  // Het vlak staat op het item zelf; HA's eigen ::before-laag (tint 12%) gaat weg. HA's stijlen
  // zijn adoptedStyleSheets en komen in de cascade na dit style-element, vandaar !important.
  // Focus- en hoverlaag van HA (in het item zelf) krijgen dezelfde ronde vorm; bij toetsenbordfocus
  // blijft de pil petrol (anders lichtgrijs met witte tekst).
  // overflow visible: HA 2026.12 knipt het item af (overflow clip); met de ronde hoek viel de
  // teller (badge) rechtsboven bij Instellingen en Meldingen in de ingeklapte zijbalk deels weg.
  const SB_CSS =
    ".menu{background-color:#04212B!important;border-bottom-color:#04212B!important;color:#fff!important}" +
    ".menu ha-icon-button{color:#fff!important}" +
    "ha-list-item-button{border-radius:999px!important;--ha-row-item-min-height:40px!important;--ha-list-item-focus-radius:999px;box-shadow:none!important;overflow:visible!important}" +
    "ha-list-item-button::part(headline){color:#5D564E!important}" +
    "ha-list-item-button ha-svg-icon[slot=start],ha-list-item-button ha-icon[slot=start]{color:#5D564E!important}" +
    "ha-list-item-button .item-text{font-weight:500!important}" +
    "ha-list-item-button.selected{background-color:#04212B!important;--ha-list-item-focus-background:#04212B;--ha-ripple-color:#fff}" +
    "ha-list-item-button.selected::before{display:none!important}" +
    "ha-list-item-button.selected::part(headline){color:#fff!important}" +
    "ha-list-item-button.selected .item-text{color:#fff!important;font-weight:700!important}" +
    "ha-list-item-button.selected ha-svg-icon[slot=start],ha-list-item-button.selected ha-icon[slot=start]{color:#fff!important}";
  let sbSt = sr.querySelector("style.bt-sb-style");
  if (!sbSt) {
    sbSt = document.createElement("style");
    sbSt.className = "bt-sb-style";
    sr.appendChild(sbSt);
  }
  if (sbSt.textContent !== SB_CSS) sbSt.textContent = SB_CSS;
  // HA 2026.11 zet de rand van de zijbalk op .sidebar-shell in ha-drawer; over de petrol
  // kop gaf dat een lichte streep. Die rand weg, de lijn staat nu op ha-sidebar zelf.
  const drawerSR = mainSR.querySelector("ha-drawer")?.shadowRoot;
  if (drawerSR && drawerSR.querySelector(".sidebar-shell")) {
    if (!drawerSR.querySelector("style.bt-drawer-style")) {
      const ds = document.createElement("style");
      ds.className = "bt-drawer-style";
      ds.textContent = ".sidebar-shell{border-inline-end:0!important}";
      drawerSR.appendChild(ds);
    }
    // aparte bewaking: een nieuwe ha-sidebar (eigen shadow root) krijgt de lijn opnieuw
    if (!sr.querySelector("style.bt-sb-lijn")) {
      const hs = document.createElement("style");
      hs.className = "bt-sb-lijn";
      // de lijn tekenen we nu op ha-sidebar zelf: de petrol kop ligt erover, de lijst niet
      hs.textContent = ":host{box-shadow:inset -1px 0 0 var(--divider-color,#0000001f)!important}" +
        ":host(:dir(rtl)){box-shadow:inset 1px 0 0 var(--divider-color,#0000001f)!important}";
      sr.appendChild(hs);
    }
  }

  // Witte band onder de kop met het klantlogo op zijn eigen witte grond en de naam.
  // Enkel als de klant een logo of een eigen tekst heeft, en enkel in de uitgeklapte zijbalk.
  const toonTekst = BT.sidebarText && BT.sidebarText !== BRAND;
  const menu = sr.querySelector(".menu");
  let band = sr.querySelector(".bt-klantband");
  if (menu && (toonTekst || BT.customerLogo)) {
    if (!band) {
      band = document.createElement("div");
      band.className = "bt-klantband";
      band.innerHTML = '<img class="bt-sidebar-customer-logo" alt=""><span class="bt-sidebar-text"></span>';
    }
    if (band.previousElementSibling !== menu) menu.insertAdjacentElement("afterend", band);
    const img = band.querySelector("img");
    const txt = band.querySelector("span");
    if (BT.customerLogo) {
      const h = Math.round(32 * Math.min(BT.customerScale, 100) / 100);
      img.style.cssText = "height:" + h + "px;width:auto;max-width:" + (toonTekst ? "45%" : "100%") +
        ";object-fit:contain;object-position:left center;display:block;flex-shrink:0;";
      if (img.getAttribute("src") !== BT.customerLogo) img.src = BT.customerLogo;
    } else {
      img.style.display = "none";
    }
    // Enkel schrijven als het verschilt (anders eindeloze patchrondes, zie v1.28)
    const tekst = toonTekst ? BT.sidebarText : "";
    if (txt.textContent !== tekst) txt.textContent = tekst;
    txt.style.cssText = "font-size:" + Math.min(BT.sidebarSize, 18) + "px;font-weight:700;color:#04212B;" +
      "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;" + (toonTekst ? "" : "display:none;");
  } else if (band) {
    band.remove();
  }
  if (!sr.querySelector("style.bt-band-style")) {
    const bs = document.createElement("style");
    bs.className = "bt-band-style";
    bs.textContent =
      ".bt-klantband{display:flex;align-items:center;gap:10px;height:52px;padding:0 16px;" +
      "box-sizing:border-box;background:#fff;border-bottom:1px solid var(--divider-color,#0000001f);" +
      "overflow:hidden;flex-shrink:0}" +
      ":host(:not([expanded])) .bt-klantband{display:none}";
    sr.appendChild(bs);
  }
}

// mdiHomeAssistant pad begint zo (src/resources/home-assistant-logo-svg.ts)
const HA_PATH_PREFIX = "m12.151 1.5882";
// Ook /api/brands/integration/btechnics_branding/ (reparaties), want dat
// beeld hangt aan een token dat na 30 tot 60 min vervalt.
const OWN_BRAND_RE = /(brands\.home-assistant\.io\/(_\/)?|\/api\/brands\/integration\/)btechnics_branding\//;
const HA_BRAND_RE = /(brands\.home-assistant\.io\/(_\/)?|\/api\/brands\/integration\/)(homeassistant|hassio|demo|homeassistant_hardware|compensation|emulated_hue|emulated_kasa|emulated_roku|lacrosse|picotts|rss_feed_template|seven_segments|simulated|syslog|tcp|telnet|trace|version|update|homeassistant_green|homeassistant_yellow|homeassistant_sky_connect|homeassistant_connect_zbt1|homeassistant_connect_zbt2)\//;

// ha-svg-icon-elementen worden door de frontend hergebruikt (lijsten,
// logboek). Krijgt een vervangen icoon later een ander pad, dan zetten we het
// origineel terug; anders bleef ons logo op de verkeerde plaats staan.
function swapSvgForIcon(host, on = true) {
  const sr = host.shadowRoot;
  if (!sr) return;
  const svg = sr.querySelector("svg");
  const mine = sr.querySelector(".bt-inline-logo");
  if (!on) {
    if (mine) mine.remove();
    if (svg) svg.style.display = "";
    return;
  }
  if (mine || !svg) return;
  svg.style.display = "none";
  const img = document.createElement("img");
  img.className = "bt-inline-logo";
  img.src = BT.icon;
  img.style.cssText = "width:100%;height:100%;object-fit:contain;display:block;";
  sr.appendChild(img);
}

const TEXT_ATTRS = ["alt", "title", "aria-label", "placeholder"];
function deepReplaceAttrs(root, from, to) {
  try {
    for (const el of root.querySelectorAll("*")) {
      for (const a of TEXT_ATTRS) {
        const v = el.getAttribute(a);
        if (v && v.includes(from)) el.setAttribute(a, v.split(from).join(to));
      }
      if (el.shadowRoot) deepReplaceAttrs(el.shadowRoot, from, to);
    }
  } catch(e) {}
}

function patchInlineLogos() {
  // forEach gaf de index mee als "on"; de eerste (index 0) werd zo teruggezet
  deepQuery(document, "ha-logo-svg").forEach(el => swapSvgForIcon(el, true));
  deepQuery(document, "ha-svg-icon").forEach(el => {
    const p = el.path || el.getAttribute("path") || "";
    swapSvgForIcon(el, p.startsWith(HA_PATH_PREFIX));
  });
  // Geen "al gedaan" vlag meer. De frontend hergebruikt deze elementen
  // (lijst met updates, HACS) en zet de oude afbeelding terug; na onze vervanging
  // matcht de regex niet meer, dus opnieuw nakijken kost niets.
  deepQuery(document, "img").forEach(img => {
    const src = img.getAttribute("src") || "";
    if (HA_BRAND_RE.test(src) || OWN_BRAND_RE.test(src)) img.src = BT.icon;
  });
  // HACS update entiteit wijst naar brands.home-assistant.io/_/btechnics_branding
  // (bestaat niet op de CDN -> "icon not available"); state-badge gebruikt
  // een background-image, dus hier vervangen door het lokale icoon
  deepQuery(document, "state-badge").forEach(el => {
    if (OWN_BRAND_RE.test(el.style.backgroundImage || "")) {
      el.style.backgroundImage = "url(" + BT.icon + ")";
    }
  });
}

// Externe HA / Open Home Foundation verwijzingen
// Ook feedbackformulieren (forms.gle) en GitHub van HA en de Open Home
// Foundation (Labs: "Geef feedback", "Probleem melden") verbergen.
const EXT_HIDE_RE  = /nabucasa\.com|ohf\.to|openhomefoundation\.org|community\.home-assistant\.io|release-notes|\/blog\/|forms\.gle|github\.com\/(home-assistant|OHF-)/i;
const EXT_HA_RE    = /home-assistant\.io|openhomefoundation\.org|ohf\.to|nabucasa\.com|forms\.gle|github\.com\/(home-assistant|OHF-)/i;
const BT_SITE      = "https://btechnics.be";

function patchExternalLinks() {
  // Open Home Foundation kaart op de Info pagina
  deepQuery(document, "ha-card.ohf").forEach(c => { c.style.display = "none"; });
  // "Tip!" balk onderaan Instellingen (forums, socials, blog, nieuwsbrief, sneltoetsen)
  deepQuery(document, "ha-tip").forEach(c => { c.style.display = "none"; });
  // ook ha-icon-button / ha-button met href (bv. het ? help icoon in dialogen)
  deepQuery(document, "[href]").forEach(a => {
    const href = a.getAttribute("href") || "";
    // Geen "al gedaan" vlag meer. De frontend hergebruikt elementen en zet
    // de href terug (gemeten op de hassio integratiepagina); zolang de href nog naar
    // HA wijst, pakken we hem opnieuw aan. Na de aanpassing matcht hij niet meer.
    if (!EXT_HA_RE.test(href)) return;
    if (EXT_HIDE_RE.test(href) || a.tagName !== "A") {
      // release notes, community, OHF: link volledig verbergen (rij erboven mee)
      const row = a.closest(".row") || a;
      row.style.display = "none";
    } else {
      // documentatie/logo links: naar btechnics.be
      a.setAttribute("href", BT_SITE);
    }
  });
}

// Btechnics kleuren (huisstijl 2026): petrol als primaire kleur, oranje als accent.
// 80 is petrol-zacht en 90 info-zacht uit de stijlgids, 50 haalt 6,4:1 op 95.
const TITLE_FONT = "Raleway, Roboto, Noto, sans-serif";
const BT_COLORS = {
  petrol: "#04212b", orange: "#ed6928", gold: "#f59e32",
  scale: { // petrol tinten, 05 donker -> 95 licht
    "05": "#020f14", "10": "#03181f", "20": "#04212b", "30": "#0b3a4a",
    "40": "#04212b", "50": "#1f6076", "60": "#4d8699", "70": "#8bacb7",
    "80": "#c9d6da", "90": "#e3ebed", "95": "#f1f5f6",
  },
};

function isDarkMode() {
  try {
    const bg = getComputedStyle(document.documentElement)
      .getPropertyValue("--primary-background-color").trim();
    const m = bg.match(/^#([0-9a-f]{6})$/i);
    if (!m) return window.matchMedia("(prefers-color-scheme: dark)").matches;
    const v = parseInt(m[1], 16);
    const lum = ((v >> 16) & 255) * 0.299 + ((v >> 8) & 255) * 0.587 + (v & 255) * 0.114;
    return lum < 128;
  } catch(e) { return false; }
}

// Altijd licht. Koos iemand in zijn profiel "donker", dan zetten we dat terug
// via HA's eigen event (themes-mixin "settheme"), dat de voorkeur ook bewaart.
let btLightBusy = false;
function forceLight() {
  try {
    const ha = document.querySelector("home-assistant");
    const st = ha?.hass?.selectedTheme;
    if (!btLightBusy && st && st.dark === true) {
      btLightBusy = true;
      ha.dispatchEvent(new CustomEvent("settheme", { detail: { dark: false }, bubbles: true, composed: true }));
      setTimeout(() => { btLightBusy = false; }, 5000);
    }
  } catch(e) {}
}

function patchColors() {
  forceLight();
  const root = document.documentElement;
  const dark = isDarkMode();
  const primary = dark ? BT_COLORS.scale["70"] : BT_COLORS.petrol;
  const vars = {
    "--primary-color": primary,
    "--dark-primary-color": dark ? BT_COLORS.scale["60"] : BT_COLORS.scale["10"],
    "--darker-primary-color": dark ? BT_COLORS.scale["50"] : BT_COLORS.scale["05"],
    "--light-primary-color": dark ? BT_COLORS.scale["30"] : BT_COLORS.scale["80"],
    "--rgb-primary-color": dark ? "139, 172, 183" : "4, 33, 43",
    "--accent-color": BT_COLORS.orange,
    "--rgb-accent-color": "237, 105, 40",
    "--ha-color-text-link": primary,
    // Petrol bovenbalk, petrol selectie in de zijbalk
    "--app-header-background-color": "#04212B",
    "--app-header-text-color": "#ffffff",
    "--app-header-border-bottom": "none",
    "--sidebar-selected-icon-color": "#04212B",
    "--sidebar-selected-text-color": "#04212B",
    // Statuskleuren van de huisstijl. HA gebruikt ze voor meldingen, meters en iconen.
    "--error-color": "#b3132e", "--rgb-error-color": "179, 19, 46",
    "--warning-color": "#9a5d06", "--rgb-warning-color": "154, 93, 6",
    "--success-color": "#1b6b47", "--rgb-success-color": "27, 107, 71",
    "--info-color": "#04212b", "--rgb-info-color": "4, 33, 43",
    // Knop Verwijderen en foute velden nemen bij HA een eigen rood
    "--ha-color-fill-danger-loud-resting": "#b3132e",
    "--ha-color-fill-danger-loud-hover": "#8f0f25",
    "--ha-color-fill-danger-loud-active": "#8f0f25",
    "--ha-color-on-danger-normal": "#b3132e",
    "--ha-color-border-danger-normal": "#b3132e",
  };
  for (const k in BT_COLORS.scale) vars["--ha-color-primary-" + k] = BT_COLORS.scale[k];
  for (const k in vars) {
    if (root.style.getPropertyValue(k) !== vars[k]) root.style.setProperty(k, vars[k]);
  }
}

// Raleway staat enkel op titels. Gewone tekst en waarden houden het lettertype van Home Assistant,
// dat leest in kleine letters beter (keuze Matthias 24/12). Het lettertype komt mee met de
// integratie, geen externe server. Raleway heeft van zichzelf cijfers met staarten: lnum geeft
// gewone cijfers.
// Na een update staat dit script er al voor de herstart, de lettertypes pas erna: lukt het laden
// niet, dan om de 5 minuten opnieuw proberen (een tablet aan de muur herlaadt niet vanzelf).
let fontAt = 0;
function patchFont() {
  const oud = document.getElementById("bt-font");
  if (oud) {
    if (Date.now() - fontAt < 300000 || ![...document.fonts].some(f => /Raleway/.test(f.family) && f.status === "error")) return;
    oud.remove();
  }
  fontAt = Date.now();
  // de browser onthoudt een mislukt adres: bij een nieuwe poging een ander adres
  const poging = oud ? "&p=" + fontAt : "";
  const st = document.createElement("style");
  st.id = "bt-font";
  st.textContent = [400, 500, 700].map(w => '@font-face{font-family:Raleway;font-style:normal;font-weight:' + w +
    ';font-display:swap;font-feature-settings:"lnum" 1;src:url("/btechnics_branding/fonts/Raleway-' + w +
    '.woff2?v=' + BT_VERSION + poging + '") format("woff2")}').join("");
  document.head.appendChild(st);
}

// Onderdelen van HA die de huisstijl niet via een variabele kunnen krijgen (keuze Matthias 22/12).
// Raleway is in 400 dun, daarom staan titels in 500
const TITLE_CSS = "font-family:" + TITLE_FONT + "!important;font-weight:500!important;font-variant-numeric:lining-nums";
// Een knop in een groep toont een keuze en is geen actie: de niet gekozen knoppen blijven zoals bij HA
const KNOP_KEUZE = "--bt-knop-twee:var(--wa-color-fill-normal);--bt-knop-twee-tekst:var(--wa-color-on-normal);--bt-knop-twee-druk:var(--button-color-fill-normal-hover)";
const knop = (sel, vlak, tekst, druk, extra) =>
  sel.map(x => x + " .button:not(.disabled)").join() + "{background-color:" + vlak + "!important;color:" + tekst + "!important" + (extra || "") + "}" +
  sel.map(x => x + " .button:not(.disabled):active").join() + "{background-color:" + druk + "!important}" +
  "@media (hover:hover){" + sel.map(x => x + " .button:not(.disabled):hover").join() + "{background-color:" + druk + "!important}}";
// Velden: een rand van 1,5px die enkel van kleur wisselt (stijlgids, Formulieren). Een fout houdt 2px.
// Op een petrol balk (zoekveld op gsm) gelden de lichte waarden, zie VELD_PETROL.
const VELD = { rust: "var(--bt-veld-rust,#7d868a)", actief: "var(--bt-veld-actief,#04212b)", fout: "#b3132e" };
const VELD_PETROL = "--bt-veld-rust:#7f9198;--bt-veld-actief:#fff";
// Bij een verkleinde interface worden 1,5 en 2px allebei 1px; delen door de zoom houdt ze echt
const veldPx = n => "calc(" + n + "px / var(--bt-zoom,1))";
const VELD_VLAK = "--ha-color-form-background:#fff;--ha-color-form-background-hover:#fff";
const veldRand = kleur => "border:" + veldPx(1.5) + " solid " + kleur + "!important;outline:none!important;box-shadow:none!important";
const veldCss = (base, focus, fout) =>
  ":host{" + VELD_VLAK + "}" +
  base + "{" + veldRand(VELD.rust) + ";border-radius:14px!important}" + base + ":after{display:none!important}" +
  focus + "{border-color:" + VELD.actief + "!important}" +
  fout + "{border:" + veldPx(2) + " solid " + VELD.fout + "!important}";
const HA_INPUT_CSS = veldCss("wa-input::part(base)", ":host(:focus-within) wa-input::part(base)",
  "wa-input.invalid:not([disabled])::part(base),:host(:focus-within) wa-input.invalid::part(base)");
const CHIPS_VLAK = ":host{--mdc-text-field-fill-color:#fff}";
const CHIPS_CSS = veldCss("ha-sortable ha-chip-set", "ha-sortable ha-chip-set:focus-within", ":host([invalid]) ha-sortable ha-chip-set") + CHIPS_VLAK;
const PART_CSS = {
  "ha-input": HA_INPUT_CSS,
  "ha-input-search": HA_INPUT_CSS,
  "ha-textarea": veldCss("wa-textarea::part(base)", ":host(:focus-within) wa-textarea::part(base),:host([focused]) wa-textarea::part(base)",
    "wa-textarea.invalid:not([disabled])::part(base)") +
    // Het label heeft een eigen vlak en zou de ronde hoek van de rand afdekken
    "wa-textarea::part(label){width:calc(100% - 16px)!important;margin-inline:8px!important;padding-inline:8px!important}",
  // Keuzelijst: tot 2026.9 is de regel zelf het veld, later een vak errond
  "ha-picker-field": veldCss(".field", ".field:focus-within,:host(.opened) .field", ":host([invalid]) .field") +
    veldCss("ha-combo-box-item:not(.field *)", "ha-combo-box-item:not(.field *):focus-within,ha-combo-box-item:not(.field *):focus,:host(.opened) ha-combo-box-item:not(.field *)",
      ":host([invalid]) ha-combo-box-item:not(.field *)") +
    ".field ha-combo-box-item{--ha-combo-box-item-min-height:53px!important;--ha-combo-box-item-two-line-min-height:53px!important}",
  "ha-entity-state-content-picker": veldCss(".container", ".container:focus-within", ":host([invalid]) .container") + CHIPS_VLAK,
  "ha-clock-date-format-picker": veldCss(".container", ".container:focus-within", ":host([invalid]) .container") + CHIPS_VLAK,
  "ha-entity-name-picker": veldCss(".field", ".field:focus-within", ":host([invalid]) .field") + CHIPS_VLAK,
  "ha-labels-picker": veldCss("ha-chip-set", "ha-chip-set:focus-within", ":host([invalid]) ha-chip-set") + CHIPS_VLAK,
  // Keuzelijst op een dashboardtegel en in het venster van een toestel; uitgeschakeld blijft ze grijs
  "ha-control-select-menu": veldCss(".select-anchor", ":host(:focus-within) .select-anchor,.select-anchor[aria-expanded=true]", ":host([invalid]) .select-anchor") +
    ".select-anchor:not(.select-disabled){background:#fff!important}.select-anchor:not(.select-disabled):before{display:none!important}",
  "ha-selector-select": CHIPS_CSS,
  "ha-entity-type-picker": CHIPS_CSS,
  // Uur en minuten zijn twee velden: het dubbele punt ertussen heeft geen vlak en geen lijn
  "ha-base-time-input": ".time-separator,.sign,.sign-divider,ha-icon-button{background:none!important;border-bottom:none!important}" +
    ".time-separator{margin-inline:0!important;width:8px!important}",
  // Hoofdknop petrol met witte tekst. Tweede knop zacht oranje met petrol tekst: de gevulde knop van
  // HA en de knop naast de hoofdknop onderaan een venster (Annuleren). Losse tekstknoppen blijven tekst.
  "ha-button": knop([":host([variant=brand][appearance~=accent])"], "#04212b", "#fff", "#1a4553", ";font-weight:700") +
    knop([":host([variant=brand][appearance~=filled])", ":host([variant=brand][appearance~=plain][slot=secondaryAction])"],
      "var(--bt-knop-twee,#fbddcb)", "var(--bt-knop-twee-tekst,#04212b)", "var(--bt-knop-twee-druk,#f8cdb3)"),
  // Een melding onderaan is zwart: daar is petrol tekst niet te lezen
  "notification-manager": "ha-button[appearance=plain]{--wa-color-on-normal:#fff;--button-color-fill-quiet-active:rgba(255,255,255,.16);--wa-focus-ring-color:#fff}",
  "ha-button-toggle-group": "ha-button{" + KNOP_KEUZE + "}",
  "ha-top-app-bar-fixed": ".title,::slotted([slot=title]){" + TITLE_CSS + "}",
  "ha-two-pane-top-app-bar-fixed": ".title,::slotted([slot=title]){" + TITLE_CSS + "}",
  // Titels van pagina's, vensters en delen van een dashboard
  "hass-subpage": ".main-title{" + TITLE_CSS + "}",
  "hass-tabs-subpage": ".main-title{" + TITLE_CSS + "}::slotted([slot=header]){" + VELD_PETROL + "}",
  "hui-root": ".main-title{" + TITLE_CSS + "}",
  "ha-card": ".card-header,::slotted(.card-header){" + TITLE_CSS + "}",
  "ha-dialog-header": ".header-title{" + TITLE_CSS + "}",
  "hui-heading-card": ".title{" + TITLE_CSS + "}",
  // Zacht vlak per status in plaats van de statuskleur op 12%. Het aanmeldscherm geeft de melding
  // zelf een grijs vlak, dus ook daar ronde hoeken.
  "ha-alert": ":host,.issue-type{border-radius:14px}.issue-type:after{display:none}" +
    ".issue-type.error{background-color:#fbe9eb}.issue-type.warning{background-color:#fdf1dd}" +
    ".issue-type.success{background-color:#e5f2ea}.issue-type.info{background-color:#e3ebed}",
  // In een meter ligt de waarschuwing te dicht bij het rood (1,3:1). Goud haalt 3,2:1.
  "ha-gauge": ":host{--warning-color:#f59e32}",
};
// Het aanmeldscherm heeft een eigen veld zonder schaduwboom
if (location.pathname.startsWith("/auth/")) {
  const st = document.createElement("style");
  st.textContent = veldCss("html ha-auth-textfield .base", "html ha-auth-textfield .base:focus-within",
    "html ha-auth-textfield .base.invalid:not(.disabled)").replace(":host{", "ha-auth-textfield{");
  document.head.appendChild(st);
}
// Eerst in de klasse zelf (Lit: elementStyles), zodat nieuwe knoppen meteen juist zijn en niet
// kort petrol tonen. Wat al bestond, krijgt een gewoon style-element. Een iframe (HACS) blijft
// ongemoeid: daar gelden onze kleuren en ons lettertype ook niet.
const partSheets = {};
for (const tag in PART_CSS) {
  customElements.whenDefined(tag).then(() => {
    try {
      const C = customElements.get(tag);
      if (!Array.isArray(C.elementStyles)) return;
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(PART_CSS[tag]);
      C.elementStyles = [...C.elementStyles, sheet];
      partSheets[tag] = sheet;
    } catch(e) {}
  });
}
function patchParts() {
  deepQuery(document, Object.keys(PART_CSS).join(",")).forEach(el => {
    const sr = el.shadowRoot, tag = el.localName;
    if (!sr || el.ownerDocument !== document || (sr.adoptedStyleSheets || []).includes(partSheets[tag]) || sr.querySelector("style.bt-part")) return;
    const st = document.createElement("style");
    st.className = "bt-part";
    st.textContent = PART_CSS[tag];
    sr.appendChild(st);
  });
}

// Zoom van de hele interface, apart voor mobiel en desktop (instelbaar in opties)
// GEEN zoom in de companion app (iOS en Android). De app draait de frontend in een
// webview en zet zelf de schaal; CSS zoom op <html> daarbovenop brak de app. De app is te
// herkennen aan zijn user agent ("Home Assistant/..." , zie mobile-apps docs) en aan de bruggen
// die hij in window zet: externalApp (Android) en webkit.messageHandlers.externalBus (iOS).
function isCompanionApp() {
  try {
    if (/Home ?Assistant\//i.test(navigator.userAgent || "")) return true;
    if (window.externalApp) return true;
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.externalBus) return true;
  } catch(e) {}
  return false;
}

// Bij een zoom op <html> verkleint de browser ook vh en vw: 100vh is bij 80% nog maar 80% van
// het scherm. Home Assistant gebruikt die eenheden voor de pagina en voor veel onderdelen, die
// dan te kort of te smal zijn. Daarom delen we elke vh en vw in zijn stijlen door de zoom.
// Zonder zoom (ook in de companion app) staat --bt-zoom niet en verandert er niets.
const VIEWPORT_UNIT = /@[^{;]*[{;]|(?<![\w#.])([-+]?\d*\.?\d+)([dsl]?v[hw])\b/g;
function scaleUnits(css) {
  return css.replace(VIEWPORT_UNIT, (all, n, unit) => unit ? "calc(" + n + unit + " / var(--bt-zoom, 1))" : all);
}

const scaledSheets = new WeakSet();
function scaleRules(rules) {
  for (const rule of rules) {
    if (rule.style && /v[hw]\b/.test(rule.style.cssText)) {
      for (const name of [...rule.style]) {
        const value = rule.style.getPropertyValue(name);
        const scaled = value.includes("--bt-zoom") ? value : scaleUnits(value);
        if (scaled !== value) rule.style.setProperty(name, scaled, rule.style.getPropertyPriority(name));
      }
    }
    if (rule.cssRules) scaleRules(rule.cssRules);
  }
}
function scaleSheet(sheet) {
  if (scaledSheets.has(sheet)) return;
  try { scaleRules(sheet.cssRules); scaledSheets.add(sheet); } catch(e) {}
}

// Stijlen van de pagina zelf: Home Assistant voegt er ook later nog toe
function scalePageStyles() {
  for (const sheet of document.styleSheets) scaleSheet(sheet);
}

// Stijlen die er al waren voor dit script geladen is
function scaleExisting(root) {
  for (const sheet of root.styleSheets || []) scaleSheet(sheet);
  for (const sheet of root.adoptedStyleSheets || []) scaleSheet(sheet);
  for (const el of root.querySelectorAll("*")) if (el.shadowRoot) scaleExisting(el.shadowRoot);
}

// Stijlen van onderdelen die later geladen worden
function hookSheets() {
  try {
    const proto = CSSStyleSheet.prototype;
    const original = proto.replaceSync;
    if (!original || original.btScaled) return;
    proto.replaceSync = function(css) {
      return original.call(this, typeof css === "string" && /v[hw]\b/.test(css) ? scaleUnits(css) : css);
    };
    proto.replaceSync.btScaled = true;
  } catch(e) {}
}
hookSheets();

function setZoomVar(z) {
  const st = document.documentElement.style;
  if (st.getPropertyValue("--bt-zoom") === z) return;
  if (!z) { st.removeProperty("--bt-zoom"); return; }
  scaleExisting(document);
  st.setProperty("--bt-zoom", z);
}

function applyZoom() {
  try {
    if (isCompanionApp()) {
      if (document.documentElement.style.zoom) document.documentElement.style.zoom = "";
      setZoomVar("");
      return;
    }
    const pct = window.innerWidth < BT.zoomBreakpoint ? BT.zoomMobile : BT.zoomDesktop;
    const z = pct === 100 ? "" : String(pct / 100);
    if (document.documentElement.style.zoom !== z) document.documentElement.style.zoom = z;
    setZoomVar(z);
  } catch(e) {}
}
window.addEventListener("resize", applyZoom);

function patchTitle() {
  if (document.title.includes("Home Assistant"))
    document.title = document.title.replace(/Home Assistant/g, BRAND);
}

function patchFavicon() {
  // rel~="icon" (exact woord). rel*="icon" raakte ook apple-touch-icon, en
  // zonder die link kiest iPhone bij "Zet op beginscherm" geen of een verkeerd icoon.
  let mine = false;
  document.querySelectorAll('link[rel~="icon"]').forEach(l => {
    if (!mine && (l.getAttribute("href") || "") === BT.icon) { mine = true; return; }
    l.remove();
  });
  if (mine) return;
  const link = document.createElement("link");
  link.rel = "icon"; link.type = "image/png"; link.href = BT.icon;
  document.head.appendChild(link);
}

function patchAll() {
  scalePageStyles();
  loadSidebarConfig();  // zo vroeg mogelijk, niet pas als de zijbalk er is
  lastPatch = Date.now();
  patching = true;
  try { patchAllInner(); } finally { patching = false; }
}

// ZELFCONTROLE. Na een HA update kan de opbouw van de pagina veranderen.
// 20 s na het laden kijken we of we de zijbalk en de systeemdata nog vinden en
// melden dat aan de integratie (enkel admins). Die zet dan een melding onder
// Instellingen > Reparaties, of haalt ze weg als alles weer werkt.
// Alles in orde wordt meteen gemeld. Een probleem pas als de interface
// 30 s zichtbaar op het scherm stond, en nooit vanuit een verborgen tab of scherm
// (kiosk, achtergrond): daar kan de zijbalk ontbreken zonder dat er iets stuk is.
const health = { sidebar: false, reported: false, since: 0 };
let healthTimer = null;
function reportHealth() {
  try {
    if (health.reported) return;
    if (document.visibilityState !== "visible") { health.since = 0; return; }
    const ha = document.querySelector("home-assistant");
    const hass = ha && ha.hass;
    if (!hass || !hass.user || !hass.user.is_admin || !hass.callApi) return;
    // Enkel oordelen als de gewone interface er staat (geen login, geen onboarding)
    if (!ha.shadowRoot || !ha.shadowRoot.querySelector("home-assistant-main")) { health.since = 0; return; }
    if (!health.since) health.since = Date.now();
    const problems = [];
    if (!health.sidebar) problems.push("sidebar");
    if (typeof hass.systemData === "undefined") problems.push("systemdata");
    if (problems.length && Date.now() - health.since < 30000) return;
    health.reported = true;
    if (healthTimer) clearInterval(healthTimer);
    const body = { problems };
    // Bij een probleem meesturen welk scherm het meldt en wat er ontbrak,
    // zodat een vals alarm naar het juiste toestel te herleiden is.
    if (problems.length) {
      const main = ha.shadowRoot.querySelector("home-assistant-main");
      const drawer = main && main.shadowRoot && main.shadowRoot.querySelector("ha-drawer");
      const sb = drawer && drawer.querySelector("ha-sidebar");
      body.client = {
        user: String(hass.user.name || "").slice(0, 60),
        agent: String(navigator.userAgent || "").slice(0, 200),
        page: String(location.pathname || "").slice(0, 100),
        screen: innerWidth + "x" + innerHeight,
        found: [main ? "main" : "-main", drawer ? "drawer" : "-drawer", sb ? "sidebar" : "-sidebar",
                sb && sb.shadowRoot ? "shadow" : "-shadow",
                sb && sb.shadowRoot && sb.shadowRoot.querySelector(".title") ? "title" : "-title"].join(","),
      };
    }
    hass.callApi("POST", "btechnics_branding/health", body).catch(() => {});
  } catch(e) {}
}
healthTimer = setInterval(reportHealth, 5000);

// HOME ASSISTANT CLOUD (NABU CASA) VERBERGEN.
// Door de naamvervanging stond er "Btechnics IOT Cloud is een abonnementsdienst met
// een gratis proefperiode", alsof het een dienst van Btechnics is. Het menu-item in
// Instellingen, de promokaart bij Spraakassistenten en de cloud pagina's gaan weg.
// Labs. De proeffuncties van de Open Home Foundation (apparaatdatabank:
// gegevens delen met de OHF) en van Home Assistant Cloud (Nabu Casa) stonden er als
// "Btechnics IOT Cloud", met weggevallen links en dus halve zinnen. Weg ermee; de
// gewone proeffuncties (bv. wintermodus) blijven.
function patchLabs() {
  deepQuery(document, 'ha-card[data-feature-id^="analytics."], ha-card[data-feature-id^="cloud."]')
    .forEach(c => { if (c.style.display !== "none") c.style.display = "none"; });
}

function patchCloud() {
  deepQuery(document, 'a[href="/config/cloud"], a[href^="/config/cloud/"]').forEach(a => {
    const host = a.getRootNode()?.host;
    const item = host && host.tagName && host.tagName.toLowerCase().startsWith("ha-list-item") ? host : a;
    if (item.style.display !== "none") item.style.display = "none";
  });
  deepQuery(document, "cloud-discover").forEach(c => { if (c.style.display !== "none") c.style.display = "none"; });
  if (location.pathname.startsWith("/config/cloud")) {
    history.replaceState(null, "", "/config/dashboard");
    window.dispatchEvent(new CustomEvent("location-changed"));
  }
}

// "IOT APP" (downloadpagina desktop-app) onderaan de zijbalk, net boven
// Instellingen. HA zet elk paneel in de bovenste lijst; het vaste deel onderaan
// (Instellingen, Meldingen, gebruiker) tekent ha-sidebar zelf in _renderFixedPanels.
// Wij halen ons paneel uit de bovenste lijst en tekenen het vooraan in het vaste
// deel, met HA's eigen _renderPanel. Bestaan die functies niet meer (latere HA),
// dan patchen we niets en blijft het item gewoon in de bovenste lijst staan.
const BT_APP_PANEL = "btechnics-app";
function patchSidebarAppItem() {
  const S = customElements.get("ha-sidebar");
  const P = S && S.prototype;
  if (!P || P._btApp) return;
  if (typeof P._renderPanels !== "function" || typeof P._renderFixedPanels !== "function" ||
      typeof P._renderPanel !== "function") return;
  const origPanels = P._renderPanels, origFixed = P._renderFixedPanels;
  P._renderPanels = function (list, selected) {
    return origPanels.call(this, (list || []).filter(p => !p || p.url_path !== BT_APP_PANEL), selected);
  };
  P._renderFixedPanels = function (selected) {
    const rest = origFixed.call(this, selected);
    const panel = this.hass && this.hass.panels && this.hass.panels[BT_APP_PANEL];
    if (!panel) return rest;
    let item;
    try { item = this._renderPanel(panel, selected === BT_APP_PANEL); } catch (e) { return rest; }
    return [item, rest];
  };
  P._btApp = true;
  // ha-sidebar tekent enkel opnieuw bij bepaalde wijzigingen (shouldUpdate), dus
  // melden we een wijziging van _panelOrder zodat het item meteen verhuist.
  deepQuery(document, "ha-sidebar").forEach(el => { try { el.requestUpdate("_panelOrder", null); } catch (e) {} });
}

// Verwerkersovereenkomst als rij bij Instellingen, net voor "Info" (overeenkomst.py).
// Het paneel bestaat enkel als er een pdf opgeladen is, en enkel voor beheerders. De
// lijst krijgt haar rijen via "pages"; wij voegen er een toe bij het tekenen, zodat HA
// ze zelf tekent. Verandert die opbouw in een latere HA, dan ontbreekt enkel de rij.
const BT_OVK_PANEL = "btechnics-overeenkomst";
const BT_OVK_TXT = {
  nl: ["Verwerkersovereenkomst", "Welke gegevens Btechnics verwerkt en waarom"],
  fr: ["Contrat de sous-traitance", "Quelles données Btechnics traite et pourquoi"],
  en: ["Data processing agreement", "Which data Btechnics processes and why"],
};
function patchOvereenkomst() {
  const L = customElements.get("ha-config-navigation-list");
  const P = L && L.prototype;
  if (!P || P._btOvk || typeof P.render !== "function") return;
  const orig = P.render;
  P.render = function () {
    const pages = this.pages, hass = btHass();
    const i = Array.isArray(pages) ? pages.findIndex(p => p && p.path === "/config/info") : -1;
    if (i < 0 || !hass || !hass.panels || !hass.panels[BT_OVK_PANEL]) return orig.call(this);
    const T = BT_OVK_TXT[String(hass.language || "nl").slice(0, 2)] || BT_OVK_TXT.nl;
    const rij = {
      path: "/" + BT_OVK_PANEL, name: T[0], description: T[1], iconColor: "#04212B",
      iconPath: "M14,2H6A2,2 0 0,0 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2M18,20H6V4H13V9H18V20M8,12H16V14H8V12M8,16H13V18H8V16Z",
    };
    const eigen = Object.create(this, { pages: { value: [...pages.slice(0, i), rij, ...pages.slice(i)] } });
    return orig.call(eigen);
  };
  P._btOvk = true;
  deepQuery(document, "ha-config-navigation-list").forEach(el => { try { el.requestUpdate(); } catch (e) {} });
}

// Rol van de aangemelde gebruiker op de profielpagina, en "Zijbalk bewerken"
// weg voor Admin, Medewerker en Gebruiker (de zijbalk volgt hun rol, zie roles.py).
// Dat is cosmetisch: de server zet verborgen panelen ook zelf opnieuw verborgen.
// Bronnen (frontend): het dialoog "dialog-edit-sidebar" opent via een "show-dialog"
// event (src/dialogs/sidebar/show-dialog-edit-sidebar.ts), vanuit ha-sidebar (lang
// drukken) en vanuit het profiel (ha-row-item "customize_sidebar").
let btRole = null, btRoleAt = 0, btRoleBusy = false;
const BT_ROLE_TXT = {
  nl: { rol: "Rol", superadmin: "Superadmin", admin: "Admin", medewerker: "Medewerker", gebruiker: "Gebruiker" },
  fr: { rol: "Rôle", superadmin: "Superadmin", admin: "Admin", medewerker: "Collaborateur", gebruiker: "Utilisateur" },
  en: { rol: "Role", superadmin: "Superadmin", admin: "Admin", medewerker: "Staff", gebruiker: "User" },
};
function btHass() {
  const el = document.querySelector("home-assistant");
  return el && el.hass;
}
function loadRole() {
  const hass = btHass();
  if (!hass || !hass.user || !hass.connection) return;
  const fresh = btRole && btRole.uid === hass.user.id && Date.now() - btRoleAt < 60000;
  if (fresh || btRoleBusy) return;
  if (hass.user.is_admin) {  // beheerder in HA = superadmin, geen vraag nodig
    btRole = { role: "superadmin", zijbalk_vast: false, uid: hass.user.id }; btRoleAt = Date.now();
    return;
  }
  btRoleBusy = true;
  hass.connection.sendMessagePromise({ type: "btechnics_branding/my_role" })
    .then((r) => { btRole = { ...r, uid: hass.user.id }; btRoleAt = Date.now(); schedulePatch(); })
    .catch(() => {
      // review 1.50.0: oudere server (nieuwe JS voor de herstart) of geen verbinding:
      // niets blokkeren en pas na 60 s opnieuw vragen, geen lus
      btRole = { role: null, zijbalk_vast: false, uid: hass.user.id }; btRoleAt = Date.now();
    })
    .finally(() => { btRoleBusy = false; });
}
// De zijbalktekst komt niet meer uit de publieke config (audit 13/12), maar
// via de websocket, die enkel na aanmelding werkt. Een keer per gebruiker en per laden.
let btSidebarUid = null, btSidebarBusy = false, btSidebarFoutAt = 0;
function loadSidebarConfig() {
  const hass = btHass();
  if (!hass || !hass.user || !hass.connection) return;
  if (btSidebarBusy || btSidebarUid === hass.user.id) return;
  // review 1.57.0: na een fout (verbinding weg, oudere server) pas na 60 s opnieuw, geen lus
  if (Date.now() - btSidebarFoutAt < 60000) return;
  btSidebarBusy = true;
  const uid = hass.user.id;
  hass.connection.sendMessagePromise({ type: "btechnics_branding/config" })
    .then((d) => {
      BT.sidebarText = d.sidebar_text || BRAND;
      BT.sidebarSize = d.sidebar_text_size || BT.sidebarSize;
      btSidebarUid = uid;
      schedulePatch();
    })
    .catch(() => { btSidebarFoutAt = Date.now(); })
    .finally(() => { btSidebarBusy = false; });
}
function sidebarLocked() {
  const hass = btHass();
  return !!(btRole && btRole.zijbalk_vast && hass && hass.user && btRole.uid === hass.user.id);
}
window.addEventListener("show-dialog", (ev) => {
  if (ev && ev.detail && ev.detail.dialogTag === "dialog-edit-sidebar" && sidebarLocked()) {
    ev.stopImmediatePropagation();
    ev.preventDefault();
  }
}, true);
function patchProfile() {
  loadRole();
  if (!location.pathname.startsWith("/profile")) return;
  const hass = btHass();
  if (!hass || !hass.user || !btRole || btRole.uid !== hass.user.id || !btRole.role) return;
  const lang = String(hass.language || "nl").slice(0, 2);
  const T = BT_ROLE_TXT[lang] || BT_ROLE_TXT.nl;
  const txt = T.rol + ": " + (T[btRole.role] || btRole.role);
  // HA 2026.10: ha-profile-dashboard (.heading .details); 2026.9: ha-profile-section-general (ha-card .card-content)
  for (const host of deepQuery(document, "ha-profile-dashboard, ha-profile-section-general")) {
    const sr = host.shadowRoot;
    const target = sr && (sr.querySelector(".heading .details") || sr.querySelector("ha-card .card-content"));
    if (!target) continue;
    let el = target.querySelector(".bt-role");
    if (!el) {
      el = document.createElement("div");
      el.className = "bt-role";
      el.style.cssText = "font-size: 0.875em; opacity: 0.8; margin-top: 4px;";
      target.appendChild(el);
    }
    if (el.textContent !== txt) el.textContent = txt;
  }
  const locked = sidebarLocked();
  const kop = typeof hass.localize === "function" ? hass.localize("ui.panel.profile.customize_sidebar.header") : "";
  for (const row of deepQuery(document, "ha-row-item")) {
    if (!locked) {  // rol gewijzigd naar superadmin: terug tonen
      if (row.dataset.btHid) { row.style.display = ""; delete row.dataset.btHid; }
      continue;
    }
    const h = row.querySelector('[slot="headline"]');
    if (kop && h && h.textContent.trim() === kop && !row.dataset.btHid) {
      row.style.display = "none";
      row.dataset.btHid = "1";
    }
  }
}

// De bovenbalk is petrol. Subpagina's (o.a. IOT APP) kleuren hun menu- en
// terugknop met --sidebar-icon-color (donker, onleesbaar op petrol). Wij nemen de tekstkleur
// van de bovenbalk; Instellingen zet zelf een lichte balk met donkere tekst, dus daar blijft
// het donker.
const SUBPAGE_CSS = 'ha-menu-button,ha-icon-button-arrow-prev,::slotted([slot="toolbar-icon"])' +
  "{color:var(--app-header-text-color,var(--sidebar-icon-color))!important}" +
  // Tekstknoppen (ha-button plain, zoals "Toon trace") in de nu petrol kop kleuren zich
  // binnen hun eigen shadow root met --wa-color-on-normal (brand = petrol): die variabele hier zetten.
  '::slotted([slot="toolbar-icon"]){--wa-color-brand-on-normal:var(--app-header-text-color,#fff);' +
  "--wa-color-neutral-on-normal:var(--app-header-text-color,#fff)}";
function patchSubpages() {
  deepQuery(document, "hass-subpage").forEach(el => {
    const sr = el.shadowRoot;
    if (sr && !sr.querySelector("style.bt-subpage")) {
      const st = document.createElement("style");
      st.className = "bt-subpage";
      st.textContent = SUBPAGE_CSS;
      sr.appendChild(st);
    }
  });
}

// Koppen van Instellingen en Profiel petrol, net als de rest (keuze Matthias 9/12).
// HA zet daar zelf --app-header-background-color op de zijbalkkleur (wit), als inline stijl op
// ha-panel-config en ha-panel-profile (firstUpdated). Een regel met !important in de shadow root
// van home-assistant-main wint van die inline stijl. hass-tabs-subpage kleurt zijn bovenbalk
// rechtstreeks met --sidebar-background-color; daar krijgt enkel .toolbar petrol (de tabbalk
// onderaan op de gsm blijft zoals hij is). Actief tabblad wit, andere tabbladen petrol-zacht.
const PANEL_KOP_CSS =
  "ha-panel-config,ha-panel-profile{--app-header-background-color:#04212B!important;" +
  "--app-header-text-color:#fff!important;--app-header-border-bottom:none!important}";
const TABS_KOP_CSS =
  ".toolbar{background-color:#04212B!important;border-bottom-color:#04212B!important;color:#fff!important;" +
  "--primary-color:#fff;--sidebar-text-color:#C9D6DA;--sidebar-icon-color:#fff;--secondary-text-color:#C9D6DA;" +
  "--wa-color-brand-on-normal:#fff;--wa-color-neutral-on-normal:#fff}" +
  ".toolbar .main-title{color:#fff!important}" +
  ".toolbar #tabbar:not(.bottom-bar) a{color:#C9D6DA!important}" +
  ".toolbar ha-menu-button,.toolbar ha-icon-button-arrow-prev{color:#fff!important}";
function patchHeaders() {
  const mainSR = document.querySelector("home-assistant")?.shadowRoot
    ?.querySelector("home-assistant-main")?.shadowRoot;
  if (mainSR && !mainSR.querySelector("style.bt-kop-style")) {
    const st = document.createElement("style");
    st.className = "bt-kop-style";
    st.textContent = PANEL_KOP_CSS;
    mainSR.appendChild(st);
  }
  deepQuery(document, "hass-tabs-subpage").forEach(el => {
    const sr = el.shadowRoot;
    if (sr && !sr.querySelector("style.bt-tabs-kop")) {
      const st = document.createElement("style");
      st.className = "bt-tabs-kop";
      st.textContent = TABS_KOP_CSS;
      sr.appendChild(st);
    }
  });
}

// Actief tabblad van een dashboard (bovenbalk petrol) als witte pil met petrol icoon of
// tekst, de andere tabbladen gedimd (keuze Matthias 13/12, Voorstel C). HA tekende enkel een
// dunne lijn onder het actieve tabblad en dimde de andere maar tot 80%: te weinig verschil.
// De tabbladen (ha-tab-group-tab) staan in de shadow root van hui-root; alles gaat via ::part(base)
// vanuit die shadow root. Gewone regels van buitenaf winnen van de gewone regels in het tabblad
// zelf, ook van de hover-regel (color:currentColor, anders wit op wit). Niet in bewerkmodus: daar
// zet HA zelf de maat van het actieve tabblad (padding 0, knoppen van 48px); de tabbladen staan dan
// in .tab-bar, buiten bewerkmodus in .toolbar (review 1.58.0: div:not(.edit-mode) ving alles). Elke tab heeft
// hoogte 56px (--header-height); 36px pil plus 2 x 10px marge houdt alle soorten tabbladen gelijk.
// --indicator-color blijft ongemoeid: de scrollpijlen op de gsm gebruiken die kleur.
const DASH_TABS_CSS =
  ".toolbar ha-tab-group-tab{opacity:.7!important}" +
  ".toolbar ha-tab-group-tab[active]{opacity:1!important;border-block-end-color:transparent!important}" +
  // Zonder overgang: HA laat de tekstkleur traag verlopen, dan staat ze even wit op de witte pil
  ".toolbar ha-tab-group-tab::part(base){transition:none!important;height:36px;box-sizing:border-box;" +
  "padding:0 18px!important;margin:10px 4px!important;border-radius:999px}" +
  ".toolbar ha-tab-group-tab[active]::part(base){background-color:#fff!important;color:#04212B!important}";
function patchDashTabs() {
  deepQuery(document, "hui-root").forEach(el => {
    const sr = el.shadowRoot;
    if (sr && !sr.querySelector("style.bt-dash-tabs")) {
      const st = document.createElement("style");
      st.className = "bt-dash-tabs";
      st.textContent = DASH_TABS_CSS;
      sr.appendChild(st);
    }
  });
}

function patchAllInner() {
  disableSurvey();
  patchCloud();
  patchLabs();
  patchLaunchScreen();
  patchLoginPage();
  patchSidebar();
  patchSidebarAppItem();
  patchOvereenkomst();
  patchProfile();
  patchInlineLogos();
  patchExternalLinks();
  patchColors();
  patchFont();
  patchParts();
  patchSubpages();
  patchHeaders();
  patchDashTabs();
  patchTitle();
  deepReplaceText(document.body, "Home Assistant", BRAND);
  deepReplaceAttrs(document.body, "Home Assistant", BRAND);
}

// DE SERVICE WORKER VAN HA HIELD OUDE HA LOGO'S VAST.
// Hij precachet favicon-192x192.png en favicon.ico, cachet alles onder /static/
// "cache first" en brand iconen "stale while revalidate" (frontend
// src/entrypoints/service-worker.ts, build-scripts/gulp/service-worker.js).
// Wat voor onze vervanging in die cache belandde, bleef het HA huisje tonen,
// ook al geeft de server nu het Btechnics logo. Eenmaal per versie halen we die
// items uit alle caches; de service worker haalt ze dan opnieuw bij de server.
const HA_CACHED_RE = new RegExp(
  "/static/(icons/(favicon|mask-icon|apple-touch-icon|maskable_icon|tile-win|logo_ohf|ohf)" +
  "|images/(home-assistant-logo|notification-badge|ohf-badge|open-home-foundation))" +
  "|/api/brands/integration/(" + HA_BRAND_RE.source.split("(homeassistant|")[1].split(")")[0].replace(/^/, "homeassistant|") + ")/"
);
async function purgeHaCaches() {
  try {
    if (!("caches" in window)) return;
    let klaar = null;
    try { klaar = localStorage.getItem("bt-cache-purge"); } catch(e) {}
    if (klaar === BT_VERSION) return;
    let weg = 0;
    for (const naam of await caches.keys()) {
      const cache = await caches.open(naam);
      for (const req of await cache.keys()) {
        const url = new URL(req.url);
        let del = HA_CACHED_RE.test(url.pathname);
        // Oude HTML van de hoofdpagina zonder onze aanpassingen
        if (!del && url.origin === location.origin && (url.pathname === "/" || url.pathname === "")) {
          try {
            const res = await cache.match(req);
            const txt = res ? await res.clone().text() : "";
            del = !!txt && !txt.includes("bt-hide");
          } catch(e) {}
        }
        if (del && await cache.delete(req)) weg++;
      }
    }
    try { localStorage.setItem("bt-cache-purge", BT_VERSION); } catch(e) {}
    if (weg) console.info("[Btechnics] " + weg + " oude HA afbeeldingen uit de cache gehaald");
  } catch(e) {}
}

// Vangnet voor de HA enquete: de backend zet dit al bij elke start, maar mocht
// dat mislukken, dan doet de eerste eigenaar die de app opent het hier.
let surveyChecked = false;
async function disableSurvey() {
  if (surveyChecked) return;
  try {
    const hass = document.querySelector("home-assistant")?.hass;
    if (!hass?.user || !hass.systemData) return;
    surveyChecked = true;
    if (!hass.user.is_admin || hass.systemData.surveys?.onboarding) return;
    await hass.callWS({
      type: "frontend/set_system_data",
      key: "core",
      value: {
        ...hass.systemData,
        surveys: { ...(hass.systemData.surveys || {}),
          onboarding: { date: new Date().toISOString(), action: "dismissed" } },
      },
    });
  } catch(e) {}
}

// Meteen beginnen. Vroeger wachtte alles op de instellingen van de server
// (loadConfig) en op het "load" event; op een trage verbinding stonden links en
// logo's van HA dan even (of bij een gemist load event blijvend) zichtbaar.
(async () => {
  purgeHaCaches();
  patchColors();
  patchFont();
  patchLaunchScreen();
  patchTitle();
  patchFavicon();
  new MutationObserver(schedulePatch)
    .observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  const start = () => {
    patchAll();
    setInterval(() => { if (!document.hidden) patchAll(); }, 2000);
    // Bij terugkeren meteen bijwerken
    document.addEventListener("visibilitychange", () => { if (!document.hidden) schedulePatch(); });
  };
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
  schedulePatch();
  const vorigeTekst = BT.loginText;
  await loadConfig();   // teksten, zoom en klantenlogo: daarna opnieuw toepassen
  // De aanmeldtekst kan al met de standaardtekst vervangen zijn: die nu bijwerken
  if (BT.loginText !== vorigeTekst && location.pathname.startsWith("/auth/")) deepReplaceText(document.body, vorigeTekst, BT.loginText);
  applyZoom();
  patchAll();
})();
