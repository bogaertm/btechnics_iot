"""Verwerkersovereenkomst van de klant, te lezen bij Instellingen.

De pdf wordt per installatie opgeladen in de opties en staat enkel in de config map
van die installatie, nooit in deze repo. Zonder pdf is er geen rij en geen pagina.

De pagina is een iframe-paneel zonder item in de zijbalk. Een iframe stuurt geen
HA-sleutel mee, dus de pagina zelf bevat geen gegevens: ze vraagt via de verbinding van
de aangemelde gebruiker een tijdelijke link (auth/sign_path). De pdf zelf vraagt
altijd aanmelding als beheerder.
"""
from __future__ import annotations

import logging
import pathlib
import shutil

import voluptuous as vol
from aiohttp import web

from homeassistant.components import frontend, websocket_api
from homeassistant.components.file_upload import process_uploaded_file
from homeassistant.components.http import HomeAssistantView
from homeassistant.core import HomeAssistant, callback

_LOGGER = logging.getLogger(__name__)

DOMAIN = "btechnics_branding"
MAP = "btechnics_branding"  # onder de HA config map, zoals het klantenlogo
BESTAND = "verwerkersovereenkomst.pdf"
MAX_BYTES = 10 * 1024 * 1024
OPT_DATUM = "overeenkomst_datum"

PANEL_PATH = "btechnics-overeenkomst"
PAGE_URL = "/btechnics_branding/overeenkomst"
PDF_URL = "/api/btechnics_branding/overeenkomst.pdf"


def _pad(hass: HomeAssistant) -> pathlib.Path:
    return pathlib.Path(hass.config.path(MAP)) / BESTAND


def bewaar(hass: HomeAssistant, file_id: str) -> bool:
    """Kopieer de opgeladen pdf naar de config map. Draait in de executor."""
    doel = _pad(hass)
    with process_uploaded_file(hass, file_id) as bron:
        if bron.stat().st_size > MAX_BYTES:
            return False
        with bron.open("rb") as f:
            if f.read(5) != b"%PDF-":
                return False
        doel.parent.mkdir(parents=True, exist_ok=True)
        # Eerst volledig kopieren: mislukt dat, dan blijft de vorige pdf staan
        nieuw = doel.with_suffix(".tmp")
        try:
            shutil.copyfile(bron, nieuw)
            nieuw.replace(doel)
        except OSError:
            nieuw.unlink(missing_ok=True)
            raise
    return True


def verwijder(hass: HomeAssistant) -> None:
    """Draait in de executor."""
    try:
        _pad(hass).unlink(missing_ok=True)
    except OSError as err:
        _LOGGER.warning("BT: verwerkersovereenkomst niet verwijderd: %s", err)


class OvereenkomstPdfView(HomeAssistantView):
    """De pdf, enkel voor beheerders (ook via een tijdelijke link van een beheerder)."""

    url = PDF_URL
    name = "api:btechnics_branding:overeenkomst"
    requires_auth = True

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass

    async def get(self, request):
        user = request.get("hass_user")
        if user is None or not user.is_admin:
            return web.Response(status=403)
        pad = _pad(self.hass)
        if not await self.hass.async_add_executor_job(pad.is_file):
            return web.Response(status=404)
        return web.FileResponse(pad, headers={
            "Content-Type": "application/pdf",
            "Content-Disposition": 'inline; filename="Verwerkersovereenkomst Btechnics IOT.pdf"',
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
        })


_PAGE = """<!doctype html>
<html lang="nl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Verwerkersovereenkomst</title>
<style>
@font-face{font-family:Raleway;font-weight:700;font-display:swap;font-feature-settings:"lnum" 1;src:url("/btechnics_branding/fonts/Raleway-700.woff2?v=__V__") format("woff2")}
:root{--text:#16130F;--muted:#5D564E;--line:#E4DDD2;--petrol:#04212B}
*{box-sizing:border-box}
body{margin:0;background:#fafafa;color:var(--text);font-family:Roboto,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:560px;margin:0 auto;padding:32px 16px}
.card{background:#fff;border:1px solid var(--line);border-radius:16px;padding:28px}
.logo{display:block;height:64px;max-width:100%;margin:0 auto 24px}
h1{font-family:Raleway,Roboto,sans-serif;font-size:22px;margin:0 0 8px}
p{color:var(--muted);line-height:1.5;margin:0 0 18px}
.btn{display:flex;align-items:center;justify-content:center;padding:14px 18px;border-radius:999px;font-weight:700;font-size:16px;text-decoration:none;background:var(--petrol);color:#fff}
@media (hover:hover){.btn:hover{background:#1A4553}}
.hide{display:none}
small{display:block;color:var(--muted);margin-top:22px;font-size:13px;line-height:1.5}
</style></head>
<body><main><div class="card">
<img class="logo" src="/btechnics_branding/logo.svg?v=__V__" alt="Btechnics.be">
<h1>Verwerkersovereenkomst</h1>
<p>Hier lees je welke persoonsgegevens Btechnics verwerkt bij het beheer van deze installatie, waarom dat gebeurt en hoe lang ze bewaard blijven.</p>
<p id="datum" class="hide"></p>
<a class="btn hide" id="open" target="_blank" rel="noopener">Overeenkomst openen</a>
<p id="fout" class="hide">De overeenkomst kan nu niet geopend worden. Herlaad de pagina of neem contact op met Btechnics.</p>
<small>Vragen over je gegevens? Neem contact op met Btechnics.</small>
</div></main>
<script>
(function(){
var el=function(id){return document.getElementById(id)};
function fout(){el("open").classList.add("hide");el("fout").classList.remove("hide")}
// Een dag geldig: een verlopen link herladen telt bij HA als mislukte aanmelding (IP-blokkering)
function laad(){
  var h;try{h=window.parent.document.querySelector("home-assistant").hass}catch(e){}
  if(!h||!h.connection)return fout();
  Promise.all([h.connection.sendMessagePromise({type:"btechnics_branding/overeenkomst"}),
    h.connection.sendMessagePromise({type:"auth/sign_path",path:"__PDF__",expires:86400})]).then(function(r){
    if(!r[0].aanwezig)return fout();
    if(r[0].datum){el("datum").textContent="Toegevoegd op "+new Date(r[0].datum+"T12:00:00").toLocaleDateString("nl-BE",{day:"numeric",month:"long",year:"numeric"})+".";el("datum").classList.remove("hide")}
    el("open").href=r[1].path;el("open").classList.remove("hide");el("fout").classList.add("hide");
  }).catch(fout);
}
// Openen vanuit het hoofdvenster: HA zet dit frame in een sandbox, en een venster dat van
// hieruit opent erft die, waardoor de browser de pdf niet toont
el("open").onclick=function(e){e.preventDefault();window.parent.open(el("open").href,"_blank","noopener")};
laad();setInterval(laad,480000);
document.addEventListener("visibilitychange",function(){if(!document.hidden)laad()});
})();
</script>
</body></html>
"""


class OvereenkomstPageView(HomeAssistantView):
    """De pagina rond de pdf. Bevat zelf geen gegevens van de klant."""

    url = PAGE_URL
    name = "btechnics_branding:overeenkomst"
    requires_auth = False

    async def get(self, request):
        from . import _BT_VERSION

        return web.Response(
            text=_PAGE.replace("__PDF__", PDF_URL).replace("__V__", _BT_VERSION),
            content_type="text/html",
            headers={
                "Cache-Control": "no-cache",
                "X-Content-Type-Options": "nosniff",
                "Content-Security-Policy": "default-src 'none'; img-src 'self'; font-src 'self'; style-src 'unsafe-inline'; "
                "script-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
                "Referrer-Policy": "no-referrer",
            },
        )


@websocket_api.websocket_command({vol.Required("type"): "btechnics_branding/overeenkomst"})
@websocket_api.require_admin
@websocket_api.async_response
async def _ws_info(hass: HomeAssistant, connection, msg: dict) -> None:
    entries = hass.config_entries.async_entries(DOMAIN)
    connection.send_result(msg["id"], {
        "aanwezig": await hass.async_add_executor_job(_pad(hass).is_file),
        "datum": entries[0].options.get(OPT_DATUM) if entries else None,
    })


def async_register(hass: HomeAssistant) -> None:
    hass.http.register_view(OvereenkomstPdfView(hass))
    hass.http.register_view(OvereenkomstPageView())
    websocket_api.async_register_command(hass, _ws_info)


@callback
def async_unload(hass: HomeAssistant) -> None:
    frontend.async_remove_panel(hass, PANEL_PATH, warn_if_unknown=False)


async def async_update_panel(hass: HomeAssistant) -> None:
    """Pagina (en dus de rij bij Instellingen) enkel als er een pdf is."""
    aanwezig = await hass.async_add_executor_job(_pad(hass).is_file)
    if not aanwezig:
        async_unload(hass)
    elif PANEL_PATH not in hass.data.get("frontend_panels", {}):
        frontend.async_register_built_in_panel(
            hass,
            component_name="iframe",
            sidebar_title="Verwerkersovereenkomst",  # titel bovenaan de pagina
            show_in_sidebar=False,
            frontend_url_path=PANEL_PATH,
            config={"url": PAGE_URL},
            require_admin=True,
        )
