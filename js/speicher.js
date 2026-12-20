// Lokaler Speicher des Tablets (IndexedDB). Drei Einträge:
//   zustand  – alles, was auch gesichert wird
//   geheim   – GitHub-Token und Salz für Ausweis-Hashes (nie in der Sicherung)
//   protokoll – Zeitpunkte der letzten Sicherung (nur technisch, keine Personendaten)

const DB_NAME = 'kaffeekasse';
const STORE = 'kv';

function oeffnen() {
  return new Promise((resolve, reject) => {
    const anfrage = indexedDB.open(DB_NAME, 1);
    anfrage.onupgradeneeded = () => anfrage.result.createObjectStore(STORE);
    anfrage.onsuccess = () => resolve(anfrage.result);
    anfrage.onerror = () => reject(anfrage.error);
  });
}

let dbVersprechen;
function db() {
  dbVersprechen ??= oeffnen();
  return dbVersprechen;
}

export async function lesen(schluessel) {
  const verbindung = await db();
  return new Promise((resolve, reject) => {
    const anfrage = verbindung.transaction(STORE, 'readonly').objectStore(STORE).get(schluessel);
    anfrage.onsuccess = () => resolve(anfrage.result ?? null);
    anfrage.onerror = () => reject(anfrage.error);
  });
}

export async function schreiben(schluessel, wert) {
  const verbindung = await db();
  return new Promise((resolve, reject) => {
    const tx = verbindung.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(structuredClone(wert), schluessel);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** Bittet den Browser, die Daten nicht bei Speicherknappheit zu löschen. */
export async function dauerhaftAnfordern() {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
