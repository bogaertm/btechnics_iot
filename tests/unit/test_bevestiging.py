# Draaien: docker run --rm -v "$PWD:/w:ro" --entrypoint python3 ghcr.io/home-assistant/home-assistant:stable /w/tests/unit/test_bevestiging.py
"""Opdrachten met een bevestiging: goed, nagemaakt, herhaald, te oud, voor een andere installatie."""
import asyncio, base64, hashlib, json, sys, time
sys.path.insert(0, "/w")
from types import SimpleNamespace as NS
from unittest.mock import MagicMock
from cryptography.hazmat.primitives import hashes, serialization as ser
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from homeassistant.helpers import instance_id
from homeassistant.util import dt as dt_util
from custom_components.btechnics_branding import bevestig_sleutels as bs, remote, status, users

ok = True
def check(name, cond, info=""):
    global ok; ok &= bool(cond); print(("OK  " if cond else "FOUT"), name, "" if cond else info)

e = lambda b: base64.urlsafe_b64encode(b).decode().rstrip("=")
d = lambda s: base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))
check("geleverd adres klopt", bs.ORIGIN == "https://" + bs.RP_ID and bs.RP_ID.endswith(".github.io"))
check("geleverde sleutels zijn bruikbaar", bs.SLEUTELS and all(
    isinstance(k := ser.load_der_public_key(d(v)), ec.EllipticCurvePublicKey) and k.curve.name == "secp256r1" for v in bs.SLEUTELS.values()))
KEY, VREEMD, TOESTEL = (ec.generate_private_key(ec.SECP256R1()) for _ in range(3))
spki = lambda k: e(k.public_key().public_bytes(ser.Encoding.DER, ser.PublicFormat.SubjectPublicKeyInfo))
PUNT = e(TOESTEL.public_key().public_bytes(ser.Encoding.X962, ser.PublicFormat.UncompressedPoint))
bs.ORIGIN, bs.RP_ID, bs.SLEUTELS = "https://test.example", "test.example", {"k1": spki(KEY)}

async def _iid(hass): return "inst-1"
instance_id.async_get = _iid
JAN = NS(id="uid-jan", credentials=[NS(auth_provider_type="homeassistant", data={"username": "jan"})])
EVA = NS(id="uid-eva", credentials=[NS(auth_provider_type="homeassistant", data={"username": "eva"})])
KAAL = NS(id="uid-kaal", credentials=[])

class Store:
    data, stuk = None, False
    async def async_save(self, x):
        # Zoals HA: een mislukte schrijfbeurt geeft geen fout, enkel een lijn in het log
        if not self.stuk: self.data = json.loads(json.dumps(x))
    async def async_load(self): return json.loads(json.dumps(self.data))

def huis():
    h = MagicMock(); h.data = {}; h.config.location_name = "Huis <Jan>"
    async def get(uid): return {u.id: u for u in (JAN, EVA, KAAL)}.get(uid)
    h.auth.async_get_user = get
    remote._state(h)["store"] = Store()
    return h

uitgevoerd, verstuurd = [], []
async def _exec(hass, entry, cmd):
    if cmd["type"] in ("restart", "reboot_host"):
        return True, {"herstart": True}  # de herstart zelf volgt pas na _run_one
    uitgevoerd.append(cmd)
    return True, {"password": "Geheim-123456", "name": "x"} if cmd["type"] in ("create_user", "set_password") else {"klaar": 1}
async def _post(hass, options, cid, okk, data, extra=None):
    verstuurd.append((cid, okk, data, extra)); return True
ECHT_EXEC = remote._execute
remote._execute, remote._post_result = _exec, _post
ECHTE_STORE = remote._store
remote._store = lambda h: remote._state(h)["store"]
remote.auto_update._log = lambda *a: None
remote.async_dispatcher_send = lambda *a: None

KLOK = [int(time.time() * 1000) - 60000]
def nu(): KLOK[0] += 1; return KLOK[0]
def teken(p=None, key=KEY, kid="k1", ruw=None, client=None, auth=None, rp="test.example", vlag=0x05, buiten=None, **velden):
    t = nu()
    p = {"v": 1, "id": "o%d" % t, "type": "set_role", "instance_id": "inst-1", "klant": "Huis ‹Jan›",
         "user_id": "uid-jan", "username": "jan", "role": "admin", "issued_at": t, "expires_at": t + 3600000, **(p or {}), **velden}
    p = {k: v for k, v in p.items() if v is not ...}
    raw = ruw(p) if ruw else json.dumps(p).encode()
    c = {"type": "webauthn.get", "challenge": e(hashlib.sha256(b"btechnics-iot-opdracht-v1\0" + raw).digest()),
         "origin": "https://test.example", "crossOrigin": False, **(client or {})}
    cj = json.dumps(c).encode()
    a = hashlib.sha256(rp.encode()).digest() + bytes([vlag]) + b"\0\0\0\0" if auth is None else auth
    sig = key.sign(a + hashlib.sha256(cj).digest(), ec.ECDSA(hashes.SHA256()))
    return {"id": p.get("id"), "type": p.get("type"), **(buiten or {}),
            "ondertekend": {"v": 1, "key": kid, "payload": e(raw), "client": e(cj), "auth": e(a), "sig": e(sig)}}

async def geef(h, cmd):
    uitgevoerd.clear(); verstuurd.clear()
    from datetime import timedelta
    cmd = {"expires_at": (dt_util.utcnow() + timedelta(minutes=5)).isoformat(), **cmd}
    if await remote._run_one(h, NS(options={}), cmd): uitgevoerd.append(cmd)
    cid, okk, data, extra = verstuurd[0]
    return okk, data, (extra or {}).get("code")

async def main():
    h = huis()
    async def goed(naam, cmd, test=lambda: True):
        r = await geef(h, cmd); check(naam, r[0] and len(uitgevoerd) == 1 and test(), (r, uitgevoerd)); return r
    async def weg(naam, cmd, code):
        voor = remote._state(h)["bevestigd_tot"]
        r = await geef(h, cmd)
        check("geweigerd: " + naam, not r[0] and not uitgevoerd and r[2] == code and remote._state(h)["bevestigd_tot"] == voor, r)

    await goed("juiste opdracht", teken())
    await goed("enkel de ondertekende inhoud telt", teken(buiten={"role": "superadmin", "user_id": "uid-eva", "type": "delete_user"}),
               lambda: uitgevoerd[0]["role"] == "admin" and uitgevoerd[0]["user_id"] == "uid-jan" and uitgevoerd[0]["type"] == "set_role" and "username" not in uitgevoerd[0])
    await goed("nieuwe gebruikersnaam", teken(type="update_user", role=..., new_username="jan2"),
               lambda: uitgevoerd[0]["username"] == "jan2" and "new_username" not in uitgevoerd[0])

    Z = "handtekening_ontbreekt"
    for k in users.KINDS + ("set_auto_update", "skip_update"):
        await weg(f"zonder bevestiging {k}", {"id": "a", "type": k}, Z)
    await weg("zonder bevestiging toegang", {"id": "a", "type": "toegang", "actie": "uitnodigen"}, Z)
    await weg("zonder bevestiging toegang zonder actie", {"id": "a", "type": "toegang"}, Z)
    for f in (True, "true", 1, 0, None):
        await weg(f"install_update met force {f!r}", {"id": "a", "type": "install_update", "force": f}, Z)
    for c in ({"type": "install_update"}, {"type": "install_update", "force": False}, {"type": "run_updates"}, {"type": "clear_skipped"},
              {"type": "retry_failed"}, {"type": "send_status"}, {"type": "toegang", "actie": "overzicht"}):
        await goed(f"zonder bevestiging mag {c}", {"id": "b", **c})

    O = "handtekening_ongeldig"
    for w in (None, "x", [], {}, {"v": 1}, {"v": 2}):
        await weg(f"leeg of onzin {w!r}", {"id": "a", "type": "send_status", "ondertekend": w}, O)
    await weg("vreemde sleutel", teken(key=VREEMD), O)
    await weg("onbekend sleutelnummer", teken(kid="k2"), O)
    x = teken(); x["ondertekend"]["key"] = ["k1"]; await weg("sleutelnummer als lijst", x, O)
    for deel in ("payload", "client", "auth", "sig"):
        x = teken(); b = bytearray(d(x["ondertekend"][deel])); b[len(b) // 2] ^= 1; x["ondertekend"][deel] = e(bytes(b))
        await weg(f"{deel} gewijzigd", x, O)
        for fout in (None, "", "é", "A" * 70000):
            x = teken(); x["ondertekend"][deel] = fout; await weg(f"{deel} = {str(fout)[:5]!r}", x, O)
    a, b = teken(role="superadmin"), teken(); b["ondertekend"]["payload"] = a["ondertekend"]["payload"]; b["id"] = a["id"]
    await weg("inhoud van een andere opdracht", b, O)
    await weg("andere pagina", teken(client={"origin": "https://nep.example"}), O)
    await weg("in een kader", teken(client={"crossOrigin": True}), O)
    await weg("in een kader (topOrigin)", teken(client={"topOrigin": "https://nep.example"}), O)
    await weg("aanmaak in plaats van bevestiging", teken(client={"type": "webauthn.create"}), O)
    await weg("ander adres (rpId)", teken(rp="nep.example"), O)
    for v in (0, 1, 4): await weg(f"zonder vingerafdruk (vlag {v})", teken(vlag=v), O)
    await weg("te korte gegevens", teken(auth=b"\x05" * 20), O)
    await weg("dubbel veld", teken(ruw=lambda p: json.dumps(p).encode()[:-1] + b', "role": "superadmin"}'), O)
    await weg("half teken in een naam", teken(type="create_user", user_id=..., name="Jan\ud800", username="jan3", antwoordsleutel=PUNT), O)
    await weg("geen object", teken(ruw=lambda p: b"[1]"), O)
    await weg("diep genest", teken(ruw=lambda p: b"[" * 30000), O)
    await weg("ander nummer rond dezelfde bevestiging", teken(buiten={"id": "anders"}), O)
    await weg("wachtwoord meegestuurd", teken(type="set_password", role=..., password="x" * 20, antwoordsleutel=PUNT), O)
    await weg("soort is een lijst", teken(type=["set_role"]), O)
    await weg("andere installatie", teken(instance_id="inst-2"), "andere_installatie")
    await weg("andere klantnaam", teken(klant="Huis"), "andere_installatie")
    await weg("naam van een ander", teken(username="eva"), "naam_klopt_niet")
    await weg("naam ontbreekt", teken(username=...), "naam_klopt_niet")
    await weg("gebruiker bestaat niet", teken(user_id="weg"), "naam_klopt_niet")
    await weg("gebruiker zonder aanmeldnaam", teken(user_id="uid-kaal", username=...), "naam_klopt_niet")

    t = int(time.time() * 1000)
    await weg("verlopen", teken(issued_at=t - 3600001, expires_at=t - 1), "handtekening_verlopen")
    await weg("langer dan een uur geldig", teken(issued_at=t, expires_at=t + 3600001), O)
    await weg("tijdstip in de toekomst", teken(issued_at=t + 400000, expires_at=t + 500000), O)
    for f in (None, "1", 1.5, True, ...): await weg(f"tijdstip {f!r}", teken(issued_at=f), O)

    oud, nieuw = teken(), teken()
    await goed("nieuwere eerst", nieuw)
    await weg("dezelfde nog eens", nieuw, "handtekening_ouder")
    await weg("oudere daarna", oud, "handtekening_ouder")
    check("tijdstip staat op schijf", remote._state(h)["store"].data["bevestigd_tot"] == remote._state(h)["bevestigd_tot"] > 0)
    # Mislukt de opdracht zelf, dan is de bevestiging toch verbruikt
    async def stuk(*_): raise ValueError("kapot")
    remote._execute = stuk; x = teken(); r = await geef(h, x); remote._execute = _exec
    check("mislukte opdracht gemeld", not r[0] and r[2] is None, r)
    await weg("mislukte opdracht opnieuw", x, "handtekening_ouder")
    remote._state(h)["store"].stuk = True
    r = await geef(h, teken()); check("niet bewaard, dan niet uitgevoerd", not r[0] and not uitgevoerd, r)
    r = await geef(h, {"id": "r", "type": "restart"}); check("herstart niet bewaard, dan niet uitgevoerd", not r[0] and not uitgevoerd, r)
    remote._state(h)["store"].stuk = False

    # Wachtwoord
    for f in (..., "", "AAAA", e(b"\x04" + b"\1" * 64)):
        await weg(f"wachtwoord zonder goede antwoordsleutel {str(f)[:6]!r}", teken(type="set_password", role=..., antwoordsleutel=f), O)
    for soort in ({"type": "set_password", "role": ...}, {"type": "create_user", "user_id": ..., "name": "Piet", "username": "piet"}):
        cmd = teken(antwoordsleutel=PUNT, **soort)
        r = await goed(f"{soort['type']} geeft een verzegeld wachtwoord", cmd)
        z = r[1].get("verzegeld") or {}
        check("wachtwoord nergens leesbaar", "password" not in r[1] and "Geheim" not in json.dumps(r[1]) + json.dumps(remote._state(h)["store"].data), r)
        key = HKDF(hashes.SHA256(), 32, cmd["id"].encode(), b"btechnics-iot-wachtwoord-v1").derive(
            TOESTEL.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), d(z["epk"]))))
        check("toestel kan het openen", AESGCM(key).decrypt(d(z["iv"]), d(z["ct"]), cmd["id"].encode()) == b"Geheim-123456")
        await remote._repost(h, NS(options={}), cmd["id"])
        check("opnieuw gevraagd: zelfde verzegelde wachtwoord", verstuurd[-1][2]["verzegeld"] == z and "password_verloren" not in verstuurd[-1][2])
    check("gebruikersnaam van een nieuwe gebruiker blijft staan", uitgevoerd[0]["username"] == "piet", uitgevoerd)

    # Herstarts
    for i in range(3): await goed(f"herstart {i + 1} zonder bevestiging", {"id": "r", "type": ("restart", "reboot_host")[i % 2]})
    await weg("vierde herstart", {"id": "r", "type": "restart"}, Z)
    await weg("vierde herstart van het toestel", {"id": "r", "type": "reboot_host"}, Z)
    await goed("herstart met bevestiging", teken(type="restart", role=..., user_id=..., username=...))
    st = remote._state(h); st["herstarts"] = [x - 86401 for x in st["herstarts"]]
    await goed("na 24 uur weer", {"id": "r", "type": "restart"})
    st["herstarts"] = [time.time() + 9e6] * 3
    await goed("klok teruggezet blokkeert niet", {"id": "r", "type": "restart"})

    async def mag_niet(*_): raise ValueError("configuratie bevat fouten")
    st["herstarts"] = []; remote._execute = mag_niet
    await geef(h, {"id": "r", "type": "restart"}); remote._execute = _exec
    check("een geweigerde herstart telt niet mee", st["herstarts"] == [], st["herstarts"])

    # Zonder ingevulde sleutels gaat niets door
    bs.SLEUTELS = {}; await weg("geen sleutels ingevuld", teken(), O); bs.SLEUTELS = {"k1": spki(KEY)}
    bs.ORIGIN = ""; await weg("geen adres ingevuld", teken(client={"origin": ""}), O)

async def echte_opslag():
    """Met de echte opslag van HA: wat niet op schijf staat, telt niet als bewaard."""
    import logging, os, tempfile
    from homeassistant.core import HomeAssistant
    logging.getLogger("homeassistant.helpers.storage").setLevel(logging.CRITICAL + 1)
    logging.getLogger(remote.__name__).setLevel(logging.CRITICAL + 1)
    remote._store = ECHTE_STORE
    bs.ORIGIN = "https://test.example"
    entry = NS(options={})
    map_ = tempfile.mkdtemp()
    async def start():
        h = HomeAssistant(map_); h.config.location_name = "Huis <Jan>"
        await remote.async_setup(h, entry); remote.async_teardown(h)
        return h
    h = await start()
    check("half teken in een opdracht blijft geen gif", await remote._save_done(h, "p", {"state": "done", "data": "x\ud800"}))
    cmd = teken(type="restart", role=..., user_id=..., username=...)
    r = await geef(h, cmd); check("bevestigde opdracht uitgevoerd", r[0] and len(uitgevoerd) == 1, r)
    h = await start()
    check("na een herstart nog gekend", remote._state(h)["bevestigd_tot"] > 0 and "p" in remote._state(h)["done"])
    r = await geef(h, cmd); check("na een herstart niet herhaalbaar", not uitgevoerd and r[2] == "handtekening_ouder", r)
    # Schijf vol of enkel leesbaar: het echte schrijven mislukt
    from homeassistant.helpers import storage
    from homeassistant.util.file import WriteError
    echt = storage.Store._async_write_data
    async def vol(*_): raise WriteError("schijf vol")
    storage.Store._async_write_data = vol
    r = await geef(h, teken(type="restart", role=..., user_id=..., username=...)); check("schijf vol: niet uitgevoerd", not r[0] and not uitgevoerd, r)
    check("schijf vol: opdracht niet als bewaard gemeld", not await remote._save_done(h, "q", {"state": "started"}))
    remote._execute = _exec; r = await geef(h, {"id": "r", "type": "restart"}); check("schijf vol: geen herstart", not r[0], r)
    storage.Store._async_write_data = echt
    # Mislukt het lezen bij de start, dan leest de volgende poging opnieuw
    lezen = storage.Store.async_load
    async def stuk(*_): raise OSError("leesfout")
    h = HomeAssistant(map_); storage.Store.async_load = stuk
    try: await remote.async_setup(h, entry); check("leesfout gemeld", False)
    except OSError: pass
    storage.Store.async_load = lezen
    await remote.async_setup(h, entry); remote.async_teardown(h)
    check("na een leesfout opnieuw gelezen", remote._state(h)["bevestigd_tot"] > 0)
    # Overzicht mag zonder bevestiging, maar geeft geen keuzes door en geen codes terug
    from homeassistant.core import SupportsResponse
    gezien = []
    async def werk(call): gezien.append(call.data); return {"deuren": [{"id": "d", "code": "1234"}], "url": "geheim"}
    h.services.async_register("btechnics_toegang", "werk", werk, supports_response=SupportsResponse.ONLY)
    data = await remote.toegang.async_execute(h, {"remote_toegang": True}, {"actie": "overzicht", "velden": {"toon": "alles"}})
    check("overzicht zonder keuzes en codes", gezien[0]["velden"] == {} and data == {"deuren": [{"id": "d"}]}, (gezien, data))

asyncio.run(main())
asyncio.run(echte_opslag())
print("RESULTAAT", "ALLES OK" if ok else "FOUTEN")
sys.exit(0 if ok else 1)
