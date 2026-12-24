# Btechnics IOT Features

Voegt de **Btechnics IOT** huisstijl en extra functies toe aan je installatie: eigen logo en naam, Btechnics kleuren, instelbare zoom voor desktop en mobiel.

## Instellingen

Instellingen > Apparaten en diensten > Btechnics IOT > Configureren:

| Optie | Standaard |
|---|---|
| Tekst en tekstgrootte op het aanmeldscherm | Btechnics IOT, 24 px |
| Tekst en tekstgrootte in de zijbalk (een eigen tekst komt in de witte band onder de kop) | Btechnics IOT, 16 px |
| Zoom desktop (%) | 80 |
| Zoom mobiel (%) | 85 |
| Grens mobiel/desktop (px) | 870 |
| Klantenlogo (upload; in de zijbalk in een witte band onder de petrol kop, ook op het aanmeld- en opstartscherm) | geen |
| Grootte klantenlogo (% van het Btechnics logo) | 100 |

## Installatie

Via de Marktplaats van Home Assistant (2026.11) of via HACS:

1. Marktplaats > Voeg toe via link, of HACS > Integraties > Aangepaste opslagplaatsen: `https://github.com/bogaertm/btechnics_iot` (categorie Integratie)
2. Btechnics IOT Features installeren
3. Instellingen > Apparaten en diensten > Toevoegen > Btechnics IOT (de Marktplaats vraagt dat meteen)
4. Herstart de installatie

Een regel in `configuration.yaml` is niet nodig: de integratie laadt haar script zelf.

Zolang de integratie niet geinstalleerd is, toont de Marktplaats een grijs icoon. Na de installatie komt het Btechnics IOT icoon.

## Installeren als app

In de zijbalk staat **IOT APP**. Die pagina toont per toestel hoe je Btechnics IOT als app op het beginscherm zet, zonder de Home Assistant-app: iPhone en iPad via Safari, Android via Chrome, en op de computer een installeerknop plus de desktop-apps voor Mac en Windows.

## Automatische updates

In de opties staat **Automatische updates** (standaard uit). Aan betekent: elke nacht op het gekozen uur (standaard 04:00) worden de beschikbare updates geinstalleerd, in deze volgorde: Supervisor, apps, HACS, eventueel firmware van toestellen, en als laatste Core of OS.

- Core enkel vanaf de eerste bugfix van een maand (x.1), nooit een .0, beta of release candidate.
- Nieuwe versies van OS, Supervisor en apps, en van uitbreidingen van derden uit de Marktplaats of HACS, worden pas geinstalleerd als ze 7 dagen bekend zijn. Komt er intussen een nog nieuwere versie, dan begint de wachttijd opnieuw. Onze eigen uitbreidingen gaan de eerstvolgende nacht mee.
- Back-up voor elke update die dat ondersteunt (Core, OS, apps).
- Geen updates zolang de zelfcontrole een probleem met de branding meldt. Ze blijven dan zichtbaar, zodat je ziet dat er iets klaarstaat.
- Core en OS herstarten het systeem, dus hoogstens een van beide per nacht. Na HACS updates volgt een herstart.
- Zelf toegevoegde repositories worden ververst in de Marktplaats of HACS: om de 12 uur, 10 minuten na elke start van Home Assistant en voor elke run. Lukt het niet, dan volgt na een uur een nieuwe poging, daarna telkens trager. Dat gebeurt ook als automatische updates uit staan. Een nieuwe versie van onze eigen uitbreidingen komt zo de eerstvolgende nacht al mee.
- Een update die je zelf overslaat, wordt nooit automatisch geinstalleerd.
- Wat er gebeurd is, staat in Activiteit onder "Btechnics IOT updates".
- Updates die automatisch geinstalleerd worden, zijn verborgen: geen bolletje in de zijbalk en niet bovenaan Instellingen. Mislukt dezelfde versie 2 keer, dan wordt ze niet meer geprobeerd, komt ze weer tevoorschijn en verschijnt er een melding onder Reparaties. Updates die niet automatisch kunnen, blijven altijd zichtbaar.

Service `btechnics_branding.run_updates` start het meteen; met `dry_run: true` zie je enkel wat er zou gebeuren.

## Status naar Btechnics

Vul in de opties de **sleutel van deze klant** in (aan te maken in de Work-app). Dan stuurt de installatie elk uur, en meteen bij een probleem, een korte status naar `https://work.btechnics.be/api/iot/status`: naam, versies, stand van de branding en openstaande of mislukte updates. Geen wachtwoorden, geen toestelgegevens. Zonder sleutel wordt niets verstuurd.

Service `btechnics_branding.send_status` verstuurt meteen en toont wat er verstuurd werd. Het adres moet met https:// beginnen (enkel een lokaal adres mag http). Beide services (`run_updates` en `send_status`) zijn enkel voor beheerders.

## Bediening op afstand

Met een sleutel ingevuld en **Bediening op afstand door Btechnics** aan (standaard aan), haalt de installatie elke minuut opdrachten op bij de Work-app. Er hoeft geen poort open. Enkel deze opdrachten bestaan: automatische updates aan/uit en instellen, de run nu starten (of enkel tonen), een update installeren, overslaan of terugzetten, mislukte pogingen wissen, de status meteen versturen, HA of het toestel herstarten, gebruikersbeheer, rollen en dashboards per rol (zichtbaarheid, standaarddashboard, "Alleen beheerders") en deurtoegang via Btechnics Toegang. Al de rest wordt geweigerd.

Een update op afstand volgt deze regels van de nachtelijke run: geen Core .0, beta of release candidate, en niets zolang de zelfcontrole een probleem meldt. De wachttijd van 7 dagen geldt niet als je zelf een update kiest. Met `"force": true` gaat het toch, bewust. Alles komt in Activiteit onder "Btechnics IOT updates".

### Herstart, meldingen en gebruikers

- **Herstart op afstand:** HA herstarten (eerst configuratiecontrole) of het toestel herstarten (HA OS). Na een HACS update op afstand volgt automatisch een herstart; de nachtelijke run herstartte al na HACS updates.
- **Meldingenlog:** de status bevat de eigen gebeurtenissen, reparaties, meldingen en de laatste fouten uit het systeemlog. Sleutels, wachtwoorden, tokens en IP-adressen worden gemaskeerd.
- **Gebruikersbeheer op afstand** (standaard uit, per klant aan te zetten): overzicht, aanmaken, rechten, wachtwoord resetten, afmelden, verwijderen. De eigenaar is onaantastbaar, er blijft altijd een beheerder, en elke actie geeft een melding in HA.

### Desktop-apps

De status bevat `desktop_apps`: de Btechnics IOT desktop-apps (Mac en Windows) die met deze installatie verbonden zijn.
- Uit de toegangstokens met "Btechnics IOT" in de naam (laatst gebruikt en vanaf welk adres). Het token zelf gaat nooit mee.
- Vanaf app-versie 3.8.0 meldt de app zich zelf aan via `btechnics_branding.register_desktop_app` (computernaam, versie, platform). Heeft die gebruiker precies een Btechnics IOT token, dan vervangt de app-regel de token-regel. 30 dagen zonder aanmelding en de app wordt vergeten.

### Veiligheid

- Opdrachten hebben een vervaldatum en worden nooit twee keer uitgevoerd, ook niet na een herstart.
- Geen redirects, antwoord hoogstens 256 kB, enkel https (lokaal adres mag http), ja/nee velden strikt.
- De sleutel gaat niet meer naar de browser (leeg laten = ongewijzigd, wissen met een vinkje).
- Diagnose bevat geen gebruikers, adres, logs, IP-adressen, computernamen, deuren of rollen.
- Lukt een herstart op afstand niet (bv. ongeldige configuratie), dan haalt de installatie na 10 minuten weer opdrachten op.

## Woordkeuze

In het Nederlands spreekt Home Assistant van "woning", "je huis" en "Welkom thuis". Btechnics IOT maakt daar neutrale woorden van, voor woningen en bedrijven: "Algemeen" in plaats van "Woninginformatie", "Locatienaam", "je locatie", "Welkom!". Andere talen blijven ongemoeid.

## Diagnose en verwijderen

- **Diagnose downloaden** (Instellingen > Apparaten en diensten > Btechnics IOT > drie puntjes): alles wat de integratie weet in een bestand, zonder sleutel. Handig bij support.
- **Verwijderen**: het klantenlogo, de bijgehouden pogingen, de verborgen updates en de dashboards die per rol verborgen of als standaard gezet waren, worden opgeruimd. De rollen zelf blijven bewaard (Btechnics VTO en VIGI lezen ze) en "Alleen beheerders" bij een dashboard blijft staan, want dat is een gewone HA-instelling.

## Vereisten

Home Assistant 2026.8.0 of nieuwer. Elke versie wordt getest op de laatste stabiele versie en op 2026.9.4. Op oudere versies toont onder meer het opstartscherm nog het oorspronkelijke logo.

## Na een update

De branding haakt in op de interne opbouw van het systeem. Daarom zijn er twee vangnetten:

- **Zelfcontrole**: na elke start kijkt de integratie of alle aanpassingen nog werken. Werkt iets niet meer, dan verschijnt er een melding onder Instellingen > Reparaties met wat er stuk is. Het systeem zelf blijft gewoon werken.
- **Compatibiliteitstest**: `tests/compat` start een echte container met de gekozen versie (stable, beta of dev), installeert de integratie en controleert server en interface. Draai die voor je klanten een nieuwe versie laat installeren.

Lokaal testen: `bash tests/compat/run.sh stable` (Docker en Node 22 nodig, eerst `npm install` en `npx playwright install chromium` in `tests/compat`).

## Versies

De wijzigingen per versie staan bij de [releases](https://github.com/bogaertm/btechnics_iot/releases). Releases van voor v1.48.0 zijn opgeruimd; hun tags bestaan nog.

## Contact

Btechnics, Heirweg 32, 9840 De Pinte. [btechnics.be](https://btechnics.be)
