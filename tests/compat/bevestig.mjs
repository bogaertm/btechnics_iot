// Zet voor de test bevestigingen zoals de passkey op de bevestigingspagina dat doet.
// "node bevestig.mjs <config>" maakt een testsleutel en zet die in de kopie van de
// integratie in <config>, nooit in de repo zelf.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RP_ID = "bevestig.test", ORIGIN = "https://" + RP_ID;
const b64 = (b) => Buffer.from(b).toString("base64url");
const sha = (...d) => d.reduce((h, x) => h.update(x), crypto.createHash("sha256")).digest();
const bestand = (config) => path.join(config, "bevestig_testsleutel.pem");

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = process.argv[2];
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  fs.writeFileSync(bestand(config), privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const spki = b64(publicKey.export({ type: "spki", format: "der" }));
  fs.writeFileSync(path.join(config, "custom_components/btechnics_branding/bevestig_sleutels.py"),
    `ORIGIN = "${ORIGIN}"\nRP_ID = "${RP_ID}"\nSLEUTELS = {"test": "${spki}"}\n`);
}

export function maakBevestiger(config) {
  const sleutel = crypto.createPrivateKey(fs.readFileSync(bestand(config)));
  const antwoord = crypto.createECDH("prime256v1");
  const punt = b64(antwoord.generateKeys());
  let laatste = 0;
  return {
    teken(opdracht, extra = {}) {
      laatste = Math.max(Date.now(), laatste + 1);
      const met = ["create_user", "set_password"].includes(opdracht.type) ? { antwoordsleutel: punt } : {};
      const payload = Buffer.from(JSON.stringify({ v: 1, ...opdracht, ...met, issued_at: laatste, expires_at: laatste + 3600000, ...extra }));
      const client = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: b64(sha("btechnics-iot-opdracht-v1\0", payload)), origin: ORIGIN, crossOrigin: false }));
      const auth = Buffer.concat([sha(RP_ID), Buffer.from([5, 0, 0, 0, 0])]);
      const sig = crypto.sign("sha256", Buffer.concat([auth, sha(client)]), sleutel);
      return { id: opdracht.id, type: opdracht.type, ondertekend: { v: 1, key: "test", payload: b64(payload), client: b64(client), auth: b64(auth), sig: b64(sig) } };
    },
    open(id, z) {
      const key = crypto.hkdfSync("sha256", antwoord.computeSecret(Buffer.from(z.epk, "base64url")), id, "btechnics-iot-wachtwoord-v1", 32);
      const ct = Buffer.from(z.ct, "base64url");
      const d = crypto.createDecipheriv("aes-256-gcm", Buffer.from(key), Buffer.from(z.iv, "base64url"));
      d.setAAD(Buffer.from(id)); d.setAuthTag(ct.subarray(-16));
      return Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]).toString();
    },
  };
}
