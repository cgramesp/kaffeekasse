// Ausweiserkennung über einen USB-Leser, der die UID wie eine Tastatur eintippt.
//
// Der Leser tippt sehr schnell (wenige Millisekunden je Zeichen) und schließt
// mit Enter ab. Menschen tippen deutlich langsamer. Daran wird eine Karte
// erkannt, ohne dass ein Eingabefeld den Fokus braucht.

const MAX_ABSTAND_MS = 80;   // größter Abstand zwischen zwei Zeichen des Lesers
const MIN_LAENGE = 6;        // kürzeste sinnvolle UID (4 Byte = 8 Hex-Zeichen bzw. meist 10 Ziffern)
const MAX_LAENGE = 40;

export class KartenLeser {
  /** @param {(uid: string) => void} beiKarte */
  constructor(beiKarte) {
    this.beiKarte = beiKarte;
    this.puffer = '';
    this.verdorben = false;   // fremdes Zeichen gesehen: bis Enter/Pause nichts erkennen
    this.zuletzt = 0;
  }

  /**
   * Eine Taste verarbeiten. Gibt true zurück, wenn die Taste zum Leser gehörte
   * (dann sollte das Ereignis nicht weiter verarbeitet werden).
   */
  taste(key, zeitMs) {
    // Leser, die Großbuchstaben tippen, senden Shift mit: ignorieren.
    if (key === 'Shift' || key === 'CapsLock') return false;
    if (zeitMs - this.zuletzt > MAX_ABSTAND_MS) {
      this.puffer = '';
      this.verdorben = false;
    }
    this.zuletzt = zeitMs;

    if (key === 'Enter') {
      const uid = uidNormalisieren(this.puffer);
      const gueltig = !this.verdorben;
      this.puffer = '';
      this.verdorben = false;
      if (gueltig && uid.length >= MIN_LAENGE) {
        this.beiKarte(uid);
        return true;
      }
      return false;
    }
    if (key.length === 1 && /[0-9a-fA-F:\- ]/.test(key)) {
      this.puffer = (this.puffer + key).slice(-MAX_LAENGE);
      return this.puffer.length > 1;
    }
    this.puffer = '';
    this.verdorben = true;
    return false;
  }
}

/** Vereinheitlicht die Ausgabe verschiedener Leser: "04:a3-1f" → "04A31F". */
export function uidNormalisieren(text) {
  return String(text).replace(/[^0-9a-fA-F]/g, '').toUpperCase();
}

/** Hash aus geheimem Salz und UID, damit keine Kartennummern gespeichert werden. */
export async function kartenHash(uid, salz) {
  return sha256Hex(`${salz}:${uidNormalisieren(uid)}`);
}

export async function sha256Hex(text) {
  const daten = new TextEncoder().encode(text);
  const hash = await globalThis.crypto.subtle.digest('SHA-256', daten);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Zufälliges Salz (32 Hex-Zeichen). */
export function neuesSalz() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** PIN-Hash (die PIN selbst wird nicht gespeichert). */
export async function pinHash(pin, salz) {
  return sha256Hex(`pin:${salz}:${pin}`);
}
