// Kernlogik der Kaffeekasse: reine Funktionen ohne Browserbezug.
// Alle Beträge in Cent (Ganzzahlen), um Rundungsfehler zu vermeiden.
// Die Funktionen ändern den übergebenen Zustand direkt; der Aufrufer speichert danach.
//
// Datensparsamkeit: Es werden keine Uhrzeiten und kein Verlauf einzelner Tassen
// gespeichert, nur Anzahl und Betrag je Person, Monat und Sorte.

export const ZUSTANDS_VERSION = 4;

/** Abgeschlossene Monate und Eingänge werden so viele Monate aufbewahrt. */
export const AUFBEWAHRUNG_MONATE = 13;

/** So viele monatliche Wiederherstellungspunkte werden behalten. */
export const WIEDERHERSTELLUNGSPUNKTE = 3;

export class KassenFehler extends Error {}

/** Buchen abgelehnt, weil der Kontostand unter der Sperrgrenze liegt. */
export class GesperrtFehler extends KassenFehler {}

/** Erzeugt einen leeren Zustand mit den Startsorten Espresso und Cappuccino. */
export function neuerZustand() {
  const zustand = {
    version: ZUSTANDS_VERSION,
    kassenId: zufallsKennung(),
    naechsteId: 1,
    personen: [],
    sorten: [],
    monate: {},
    zahlungen: [],
    wiederherstellungspunkte: {},
    einstellungen: {
      pinHash: null,
      paypalMe: '',
      repo: '',
      zweig: 'daten',
      tokenAblauf: '',
      ...STANDARD_EINSTELLUNGEN(),
    },
    vorrat: STANDARD_VORRAT(),
    pflege: STANDARD_PFLEGE(),
  };
  // Startsorten und -preise (entschieden 16.12.2026); änderbar in der Verwaltung.
  for (const [name, preisCent] of [
    ['Espresso', 60],
    ['Cappuccino', 70],
  ]) {
    sorteAnlegen(zustand, name, preisCent);
  }
  return zustand;
}

/** Voreinstellungen, die mit Version 4 dazugekommen sind. */
const STANDARD_EINSTELLUNGEN = () => ({
  warnGrenzeCent: -1000,  // ab diesem Kontostand: Hinweis „bitte bald ausgleichen“
  sperrGrenzeCent: null,  // ab diesem Kontostand kein Buchen mehr; null = aus
  ton: true,              // kurzer Ton beim Buchen
  vertreter: [],          // { id, name, pinHash, pinSalz }: eingeschränkte Verwaltung
});

/** Vorrat in Gramm bzw. Millilitern; bestand null = wird nicht verfolgt. */
const STANDARD_VORRAT = () => ({
  bohnen: { bestand: null, warnUnter: 500, packung: 1000 },
  milch: { bestand: null, warnUnter: 1000, packung: 1000 },
});

/** Pflegeaufgaben der Maschine; zuletzt = Tagesdatum oder null (unbekannt). */
const STANDARD_PFLEGE = () => [
  { id: 'reinigen', name: 'Reinigen (Rückspülen)', alleTage: 7, zuletzt: null },
  { id: 'entkalken', name: 'Entkalken', alleTage: 90, zuletzt: null },
];

/** Geschätzter Verbrauch je Tasse; Milch nur bei Milchgetränken. */
function standardVerbrauch(name) {
  return { bohnen: 18, milch: /cappu|latte|milch|flat|macchiato/i.test(name) ? 150 : 0 };
}

/** Zufällige Kennung einer Kasse: Eine Sicherung wird nur von derselben Kasse überschrieben. */
export function zufallsKennung() {
  return globalThis.crypto.randomUUID();
}

/** Bringt einen gespeicherten Zustand älterer Versionen auf den aktuellen Stand. */
export function zustandAktualisieren(zustand) {
  zustand.kassenId ??= zufallsKennung();
  zustand.wiederherstellungspunkte ??= {};
  zustand.einstellungen.tokenAblauf ??= '';
  for (const p of zustand.personen) {
    p.gast ??= false;
    p.sprache ??= 'de';
  }
  for (const [k, v] of Object.entries(STANDARD_EINSTELLUNGEN())) {
    if (!(k in zustand.einstellungen)) zustand.einstellungen[k] = v;
  }
  zustand.vorrat ??= STANDARD_VORRAT();
  zustand.pflege ??= STANDARD_PFLEGE();
  for (const s of zustand.sorten) s.verbrauch ??= standardVerbrauch(s.name);
  zustand.version = ZUSTANDS_VERSION;
  return zustand;
}

function neueId(zustand, praefix) {
  const id = `${praefix}${zustand.naechsteId}`;
  zustand.naechsteId += 1;
  return id;
}

function nameBereinigen(name) {
  const bereinigt = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!bereinigt) throw new KassenFehler('Der Name darf nicht leer sein.');
  if (bereinigt.length > 60) throw new KassenFehler('Der Name ist zu lang.');
  return bereinigt;
}

function gleicherName(a, b) {
  return a.localeCompare(b, 'de', { sensitivity: 'base' }) === 0;
}

function centPruefen(cent, bezeichnung) {
  if (!Number.isInteger(cent)) throw new KassenFehler(`${bezeichnung} muss ein ganzer Cent-Betrag sein.`);
}

// ---------------------------------------------------------------- Personen

export function personAnlegen(zustand, name, { gast = false } = {}) {
  const bereinigt = nameBereinigen(name);
  if (zustand.personen.some((p) => gleicherName(p.name, bereinigt))) {
    throw new KassenFehler(`„${bereinigt}“ gibt es schon.`);
  }
  const person = { id: neueId(zustand, 'p'), name: bereinigt, aktiv: true, kartenHash: null, saldoCent: 0, gast, sprache: 'de' };
  zustand.personen.push(person);
  return person;
}

/**
 * Liest eine Namensliste ein (ein Name je Zeile, z. B. von der alten Strichliste).
 * Leere Zeilen und schon vorhandene Namen werden übersprungen.
 */
export function personenImportieren(zustand, text) {
  const neu = [];
  const uebersprungen = [];
  for (const zeile of String(text).split(/\r?\n/)) {
    const name = zeile.replace(/\s+/g, ' ').trim();
    if (!name) continue;
    try {
      neu.push(personAnlegen(zustand, name));
    } catch {
      uebersprungen.push(name);
    }
  }
  return { neu, uebersprungen };
}

export function personFinden(zustand, personId) {
  const person = zustand.personen.find((p) => p.id === personId);
  if (!person) throw new KassenFehler('Person nicht gefunden.');
  return person;
}

export const PERSONEN_SPRACHEN = ['de', 'en'];

/** Sprache der Person: Kasse begrüßt sie darin, die Monatsmail ist darin verfasst. */
export function personSpracheSetzen(zustand, personId, sprache) {
  if (!PERSONEN_SPRACHEN.includes(sprache)) throw new KassenFehler('Unbekannte Sprache.');
  const person = personFinden(zustand, personId);
  person.sprache = sprache;
  return person;
}

export function personUmbenennen(zustand, personId, name) {
  const person = personFinden(zustand, personId);
  const bereinigt = nameBereinigen(name);
  if (zustand.personen.some((p) => p.id !== personId && gleicherName(p.name, bereinigt))) {
    throw new KassenFehler(`„${bereinigt}“ gibt es schon.`);
  }
  person.name = bereinigt;
  return person;
}

export function personAktivSetzen(zustand, personId, aktiv) {
  const person = personFinden(zustand, personId);
  person.aktiv = Boolean(aktiv);
  if (!person.aktiv) person.kartenHash = null; // Austritt: Ausweis gilt nicht mehr
  return person;
}

/**
 * Löscht eine Person endgültig samt Monatszählern und Zahlungen.
 * Nur möglich, wenn das Konto ausgeglichen ist.
 */
export function personLoeschen(zustand, personId) {
  const person = personFinden(zustand, personId);
  if (person.saldoCent !== 0) {
    throw new KassenFehler('Das Konto ist nicht ausgeglichen. Erst Schulden begleichen oder Guthaben auszahlen.');
  }
  zustand.personen = zustand.personen.filter((p) => p.id !== personId);
  zustand.zahlungen = zustand.zahlungen.filter((z) => z.personId !== personId);
  for (const monat of Object.values(zustand.monate)) delete monat.striche[personId];
}

/**
 * Gästekonto: für Kaffee, den Besuch trinkt. Keine Mail, zählt nicht zu den
 * Schulden; der Stand zeigt, was Gäste insgesamt getrunken haben.
 */
export function gaesteKontoAnlegen(zustand) {
  if (gaesteKonto(zustand)) throw new KassenFehler('Es gibt schon ein Gästekonto.');
  return personAnlegen(zustand, 'Gäste', { gast: true });
}

export function gaesteKonto(zustand) {
  return zustand.personen.find((p) => p.gast && p.aktiv) ?? null;
}

/** Aktive Personen alphabetisch (deutsche Sortierung), ohne Gästekonto. */
export function aktivePersonen(zustand) {
  return zustand.personen
    .filter((p) => p.aktiv && !p.gast)
    .sort((a, b) => a.name.localeCompare(b.name, 'de', { sensitivity: 'base' }));
}

/** Anfangsbuchstabe für die Buchstabenleiste (Umlaute zum Grundbuchstaben). */
export function anfangsbuchstabe(name) {
  const erster = name.trim().charAt(0).toLocaleUpperCase('de');
  return erster.normalize('NFD').charAt(0);
}

// ---------------------------------------------------------------- Ausweise

export function personZuKarte(zustand, kartenHash) {
  if (!kartenHash) return null;
  return zustand.personen.find((p) => p.aktiv && p.kartenHash === kartenHash) ?? null;
}

/**
 * Ordnet einer Person einen Ausweis zu. Ist der Ausweis schon jemand anderem
 * zugeordnet, wird abgebrochen, außer `uebernehmen` ist gesetzt.
 */
export function karteZuordnen(zustand, personId, kartenHash, { uebernehmen = false } = {}) {
  const person = personFinden(zustand, personId);
  if (!person.aktiv) throw new KassenFehler('Die Person ist deaktiviert.');
  if (person.gast) throw new KassenFehler('Dem Gästekonto wird kein Ausweis zugeordnet.');
  const bisher = zustand.personen.find((p) => p.kartenHash === kartenHash && p.id !== personId);
  if (bisher && !uebernehmen) {
    throw new KassenFehler(`Dieser Ausweis gehört schon zu ${bisher.name}.`);
  }
  if (bisher) bisher.kartenHash = null;
  person.kartenHash = kartenHash;
  return { person, vorherigeInhaber: bisher ?? null };
}

export function karteLoesen(zustand, personId) {
  personFinden(zustand, personId).kartenHash = null;
}

// ---------------------------------------------------------------- Sorten

export function sorteAnlegen(zustand, name, preisCent) {
  const bereinigt = nameBereinigen(name);
  centPruefen(preisCent, 'Der Preis');
  if (preisCent < 0) throw new KassenFehler('Der Preis darf nicht negativ sein.');
  if (zustand.sorten.some((s) => gleicherName(s.name, bereinigt))) {
    throw new KassenFehler(`Die Sorte „${bereinigt}“ gibt es schon.`);
  }
  const sorte = { id: neueId(zustand, 's'), name: bereinigt, preisCent, aktiv: true, verbrauch: standardVerbrauch(bereinigt) };
  zustand.sorten.push(sorte);
  return sorte;
}

export function sorteFinden(zustand, sorteId) {
  const sorte = zustand.sorten.find((s) => s.id === sorteId);
  if (!sorte) throw new KassenFehler('Sorte nicht gefunden.');
  return sorte;
}

/** Neuer Preis gilt ab der nächsten Buchung; Gebuchtes behält seinen Preis. */
export function sortePreisAendern(zustand, sorteId, preisCent) {
  centPruefen(preisCent, 'Der Preis');
  if (preisCent < 0) throw new KassenFehler('Der Preis darf nicht negativ sein.');
  sorteFinden(zustand, sorteId).preisCent = preisCent;
}

export function sorteUmbenennen(zustand, sorteId, name) {
  const bereinigt = nameBereinigen(name);
  if (zustand.sorten.some((s) => s.id !== sorteId && gleicherName(s.name, bereinigt))) {
    throw new KassenFehler(`Die Sorte „${bereinigt}“ gibt es schon.`);
  }
  sorteFinden(zustand, sorteId).name = bereinigt;
}

export function sorteAktivSetzen(zustand, sorteId, aktiv) {
  sorteFinden(zustand, sorteId).aktiv = Boolean(aktiv);
}

export function aktiveSorten(zustand) {
  return zustand.sorten.filter((s) => s.aktiv);
}

// ---------------------------------------------------------------- Monate

/** "2026-12" aus einem Datum, in Ortszeit des Tablets. */
export function monatsSchluessel(datum) {
  const j = datum.getFullYear();
  const m = String(datum.getMonth() + 1).padStart(2, '0');
  return `${j}-${m}`;
}

/** "2026-12-03" aus einem Datum, in Ortszeit (nur für Zahlungen). */
export function tagesSchluessel(datum) {
  return `${monatsSchluessel(datum)}-${String(datum.getDate()).padStart(2, '0')}`;
}

const MONATSNAMEN = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli',
  'August', 'September', 'Oktober', 'November', 'Dezember'];

export function monatsName(schluessel) {
  const [j, m] = schluessel.split('-').map(Number);
  return `${MONATSNAMEN[m - 1]} ${j}`;
}

function monatsDifferenz(von, bis) {
  const [j1, m1] = von.split('-').map(Number);
  const [j2, m2] = bis.split('-').map(Number);
  return (j2 - j1) * 12 + (m2 - m1);
}

/**
 * Sorgt dafür, dass der Monat von `heute` existiert. Alle früheren Monate
 * werden als abgeschlossen markiert; zu alte Monate werden gelöscht.
 * Gibt die Schlüssel der gerade abgeschlossenen Monate zurück.
 */
export function monatSicherstellen(zustand, heute) {
  const aktuell = monatsSchluessel(heute);
  const abgeschlossen = [];
  for (const [schluessel, monat] of Object.entries(zustand.monate)) {
    if (schluessel < aktuell && !monat.abgeschlossen) {
      monat.abgeschlossen = true;
      abgeschlossen.push(schluessel);
    }
    if (monatsDifferenz(schluessel, aktuell) > AUFBEWAHRUNG_MONATE) {
      delete zustand.monate[schluessel];
    }
  }
  if (!zustand.monate[aktuell]) {
    zustand.monate[aktuell] = { abgeschlossen: false, striche: {} };
  }
  // Eingänge gleich lange aufbewahren wie Monate.
  zustand.zahlungen = zustand.zahlungen.filter((z) => monatsDifferenz(z.datum.slice(0, 7), aktuell) <= AUFBEWAHRUNG_MONATE);
  // Beim Monatswechsel den Stand als Wiederherstellungspunkt festhalten
  // (Schutz gegen Bedienfehler, da die Sicherung keine Historie hat).
  if (abgeschlossen.length) punktAnlegen(zustand, aktuell);
  return abgeschlossen.sort();
}

function punktAnlegen(zustand, monat) {
  // Ein vorhandener Punkt bleibt (z. B. nach einem Zurücksetzen): Er zeigt den echten Monatsanfang.
  if (zustand.wiederherstellungspunkte?.[monat]) return;
  const { wiederherstellungspunkte, ...ohnePunkte } = zustand;
  zustand.wiederherstellungspunkte = { ...(wiederherstellungspunkte ?? {}), [monat]: JSON.stringify(ohnePunkte) };
  const schluessel = Object.keys(zustand.wiederherstellungspunkte).sort();
  for (const alt of schluessel.slice(0, -WIEDERHERSTELLUNGSPUNKTE)) delete zustand.wiederherstellungspunkte[alt];
}

/** Monate mit Wiederherstellungspunkt, neueste zuerst. */
export function wiederherstellungspunkte(zustand) {
  return Object.keys(zustand.wiederherstellungspunkte ?? {}).sort().reverse();
}

/**
 * Gibt den Zustand vom Anfang des Monats `monat` zurück (neues Objekt).
 * Die Wiederherstellungspunkte selbst bleiben erhalten, damit man wieder
 * zu einem anderen Punkt wechseln kann.
 */
export function zustandAusPunkt(zustand, monat) {
  const text = zustand.wiederherstellungspunkte?.[monat];
  if (!text) throw new KassenFehler('Diesen Wiederherstellungspunkt gibt es nicht.');
  const alt = zustandAktualisieren(JSON.parse(text));
  alt.wiederherstellungspunkte = { ...zustand.wiederherstellungspunkte };
  alt.kassenId = zustand.kassenId;
  return alt;
}

// ---------------------------------------------------------------- Buchen

/**
 * Bucht eine Tasse: Preis sofort vom Konto abziehen, Monatszähler erhöhen.
 * Gibt einen Beleg zurück, mit dem die Buchung rückgängig gemacht werden kann.
 * Der Beleg wird bewusst nicht gespeichert (keine Uhrzeit, kein Verlauf).
 */
export function buchen(zustand, personId, sorteId, heute) {
  const person = personFinden(zustand, personId);
  if (!person.aktiv) throw new KassenFehler('Die Person ist deaktiviert.');
  const sorte = sorteFinden(zustand, sorteId);
  if (!sorte.aktiv) throw new KassenFehler('Diese Sorte gibt es gerade nicht.');
  if (buchungGesperrt(zustand, person)) throw new GesperrtFehler('Buchen ist gesperrt, bis das Konto ausgeglichen ist.');

  monatSicherstellen(zustand, heute);
  const monat = monatsSchluessel(heute);
  const zaehler = strichZaehler(zustand, monat, personId, sorteId);
  zaehler.anzahl += 1;
  zaehler.betragCent += sorte.preisCent;
  person.saldoCent -= sorte.preisCent;
  const verbrauch = { ...(sorte.verbrauch ?? standardVerbrauch(sorte.name)) };
  vorratVerbrauchen(zustand, verbrauch, 1);

  return { personId, sorteId, monat, betragCent: sorte.preisCent, saldoCent: person.saldoCent, verbrauch };
}

function strichZaehler(zustand, monat, personId, sorteId) {
  const striche = zustand.monate[monat].striche;
  striche[personId] ??= {};
  striche[personId][sorteId] ??= { anzahl: 0, betragCent: 0 };
  return striche[personId][sorteId];
}

/** Nimmt eine Buchung anhand ihres Belegs zurück und erstattet genau ihren Betrag. */
export function rueckgaengig(zustand, beleg) {
  const person = personFinden(zustand, beleg.personId);
  const monat = zustand.monate[beleg.monat];
  const zaehler = monat?.striche[beleg.personId]?.[beleg.sorteId];
  if (!zaehler || zaehler.anzahl < 1) throw new KassenFehler('Diese Buchung gibt es nicht mehr.');
  zaehler.anzahl -= 1;
  zaehler.betragCent -= beleg.betragCent;
  person.saldoCent += beleg.betragCent;
  aufraeumen(monat, beleg.personId, beleg.sorteId);
  if (beleg.verbrauch) vorratVerbrauchen(zustand, beleg.verbrauch, -1);
  return person.saldoCent;
}

function aufraeumen(monat, personId, sorteId) {
  if (monat.striche[personId]?.[sorteId]?.anzahl === 0) delete monat.striche[personId][sorteId];
  if (monat.striche[personId] && Object.keys(monat.striche[personId]).length === 0) delete monat.striche[personId];
}

/**
 * Korrektur durch den Verwalter im laufenden Monat: Anzahl um `delta` ändern.
 * Abgezogen bzw. erstattet wird der aktuelle Preis der Sorte, beim Erstatten
 * höchstens der Durchschnittspreis des bereits Gebuchten.
 */
export function strichKorrigieren(zustand, personId, sorteId, delta, heute) {
  if (!Number.isInteger(delta) || delta === 0) throw new KassenFehler('Ungültige Korrektur.');
  const person = personFinden(zustand, personId);
  const sorte = sorteFinden(zustand, sorteId);
  monatSicherstellen(zustand, heute);
  const monatKey = monatsSchluessel(heute);
  const zaehler = strichZaehler(zustand, monatKey, personId, sorteId);
  if (zaehler.anzahl + delta < 0) {
    aufraeumen(zustand.monate[monatKey], personId, sorteId);
    throw new KassenFehler('So viele Striche gibt es in diesem Monat nicht.');
  }
  let betrag;
  if (delta > 0) {
    betrag = delta * sorte.preisCent;
  } else {
    betrag = -Math.round((zaehler.betragCent / zaehler.anzahl) * -delta);
  }
  zaehler.anzahl += delta;
  zaehler.betragCent += betrag;
  if (zaehler.anzahl === 0) zaehler.betragCent = 0;
  person.saldoCent -= betrag;
  aufraeumen(zustand.monate[monatKey], personId, sorteId);
  return person.saldoCent;
}

// ---------------------------------------------------------------- Geld

/** Guthaben hinzufügen, z. B. nach einer PayPal-Überweisung. Negativ = Korrektur/Auszahlung. */
export function guthabenHinzufuegen(zustand, personId, betragCent, heute, notiz = '') {
  centPruefen(betragCent, 'Der Betrag');
  if (betragCent === 0) throw new KassenFehler('Der Betrag darf nicht 0 sein.');
  const person = personFinden(zustand, personId);
  person.saldoCent += betragCent;
  const zahlung = {
    id: neueId(zustand, 'z'),
    personId,
    datum: tagesSchluessel(heute),
    betragCent,
    notiz: String(notiz).trim().slice(0, 100),
  };
  zustand.zahlungen.push(zahlung);
  return zahlung;
}

/** Storniert einen Eingang (z. B. versehentlich doppelt gebucht): Betrag zurück, Eintrag weg. */
export function zahlungStornieren(zustand, zahlungId) {
  const zahlung = zustand.zahlungen.find((z) => z.id === zahlungId);
  if (!zahlung) throw new KassenFehler('Diesen Eingang gibt es nicht mehr.');
  personFinden(zustand, zahlung.personId).saldoCent -= zahlung.betragCent;
  zustand.zahlungen = zustand.zahlungen.filter((z) => z.id !== zahlungId);
  return zahlung;
}

/** Wandelt eine Eingabe wie "4,20", "4.2" oder "-3" in Cent um. */
export function euroZuCent(text) {
  const t = String(text).trim().replace(/\s|€/g, '').replace(',', '.');
  if (!/^-?\d+(\.\d{1,2})?$/.test(t)) throw new KassenFehler('Bitte einen Betrag wie 4,20 eingeben.');
  const negativ = t.startsWith('-');
  const [euro, cent = '0'] = t.replace('-', '').split('.');
  const wert = Number(euro) * 100 + Number(cent.padEnd(2, '0'));
  return negativ ? -wert : wert;
}

/** 420 → "4,20 €", -420 → "−4,20 €" */
export function centZuEuro(cent, { vorzeichen = false } = {}) {
  const betrag = Math.abs(cent);
  const text = `${Math.floor(betrag / 100)},${String(betrag % 100).padStart(2, '0')} €`;
  if (cent < 0) return `−${text}`;
  if (vorzeichen && cent > 0) return `+${text}`;
  return text;
}

// ---------------------------------------------------------------- Auswertung

/**
 * Monatsübersicht: je Person die Striche und Beträge je Sorte, Summe und Kontostand.
 * Enthält alle Personen mit Strichen in dem Monat (auch deaktivierte).
 */
export function monatsUebersicht(zustand, monat) {
  const daten = zustand.monate[monat];
  const zeilen = [];
  if (!daten) return { monat, abgeschlossen: false, zeilen, summeCent: 0, sorten: [] };
  const sortenIds = new Set();
  for (const [personId, proSorte] of Object.entries(daten.striche)) {
    const person = zustand.personen.find((p) => p.id === personId);
    if (!person) continue;
    let anzahl = 0;
    let betragCent = 0;
    for (const [sorteId, z] of Object.entries(proSorte)) {
      sortenIds.add(sorteId);
      anzahl += z.anzahl;
      betragCent += z.betragCent;
    }
    zeilen.push({ personId, name: person.name, proSorte, anzahl, betragCent, saldoCent: person.saldoCent });
  }
  zeilen.sort((a, b) => a.name.localeCompare(b.name, 'de', { sensitivity: 'base' }));
  const sorten = zustand.sorten.filter((s) => sortenIds.has(s.id));
  const summeCent = zeilen.reduce((s, z) => s + z.betragCent, 0);
  return { monat, abgeschlossen: daten.abgeschlossen, zeilen, summeCent, sorten };
}

function csvFeld(wert) {
  const s = String(wert);
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Text für CSV: beginnt er mit = + - @, würde Excel ihn als Formel ausführen. */
function csvText(wert) {
  const s = String(wert);
  return csvFeld(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);
}

const csvEuro = (cent) => (cent / 100).toFixed(2).replace('.', ',');

/** Monatsübersicht als CSV (Semikolon, für deutsches Excel). */
export function monatAlsCsv(zustand, monat) {
  const { zeilen } = monatsUebersicht(zustand, monat);
  const ausgabe = [['Monat', 'Name', 'Sorte', 'Anzahl', 'Betrag (EUR)', 'Kontostand aktuell (EUR)'].join(';')];
  for (const z of zeilen) {
    for (const [sorteId, werte] of Object.entries(z.proSorte)) {
      const sorte = zustand.sorten.find((s) => s.id === sorteId);
      ausgabe.push([monat, csvText(z.name), csvText(sorte?.name ?? sorteId), werte.anzahl,
        csvEuro(werte.betragCent), csvEuro(z.saldoCent)].join(';'));
    }
  }
  return `${ausgabe.join('\n')}\n`;
}

/** Alle Konten als CSV, z. B. für eine Kassenprüfung. */
export function kontenAlsCsv(zustand, heute) {
  const ausgabe = [['Stand', 'Name', 'Art', 'Ausweis', 'Kontostand (EUR)'].join(';')];
  const sortiert = [...zustand.personen].sort((a, b) => a.name.localeCompare(b.name, 'de', { sensitivity: 'base' }));
  for (const p of sortiert) {
    const art = p.gast ? 'Gästekonto' : p.aktiv ? 'aktiv' : 'deaktiviert';
    ausgabe.push([tagesSchluessel(heute), csvText(p.name), art, p.kartenHash ? 'ja' : 'nein', csvEuro(p.saldoCent)].join(';'));
  }
  const summe = zustand.personen.reduce((s, p) => s + p.saldoCent, 0);
  ausgabe.push([tagesSchluessel(heute), 'Summe aller Konten', '', '', csvEuro(summe)].join(';'));
  return `${ausgabe.join('\n')}\n`;
}

/** Alle Monatsschlüssel, neueste zuerst. */
export function monatsListe(zustand) {
  return Object.keys(zustand.monate).sort().reverse();
}

/** Personen mit Schulden, höchste zuerst (ohne Gästekonto). */
export function schuldner(zustand) {
  return zustand.personen.filter((p) => p.saldoCent < 0 && !p.gast).sort((a, b) => a.saldoCent - b.saldoCent);
}

// ---------------------------------------------------------------- Grenzen

/** Gästekonto ist von Hinweis und Sperre ausgenommen. */
export function unterWarnGrenze(zustand, person) {
  const grenze = zustand.einstellungen.warnGrenzeCent;
  return grenze !== null && grenze !== undefined && !person.gast && person.saldoCent < grenze;
}

export function buchungGesperrt(zustand, person) {
  const grenze = zustand.einstellungen.sperrGrenzeCent;
  return grenze !== null && grenze !== undefined && !person.gast && person.saldoCent <= grenze;
}

/** Grenzen setzen; null schaltet aus. Die Sperre muss unter dem Hinweis liegen. */
export function grenzenSetzen(zustand, { warnGrenzeCent, sperrGrenzeCent }) {
  for (const [wert, text] of [[warnGrenzeCent, 'Die Hinweisgrenze'], [sperrGrenzeCent, 'Die Sperrgrenze']]) {
    if (wert === null) continue;
    centPruefen(wert, text);
    if (wert > 0) throw new KassenFehler(`${text} muss 0 oder negativ sein.`);
  }
  if (warnGrenzeCent !== null && sperrGrenzeCent !== null && sperrGrenzeCent >= warnGrenzeCent) {
    throw new KassenFehler('Die Sperrgrenze muss unter der Hinweisgrenze liegen.');
  }
  zustand.einstellungen.warnGrenzeCent = warnGrenzeCent;
  zustand.einstellungen.sperrGrenzeCent = sperrGrenzeCent;
}

// ---------------------------------------------------------------- Vorrat

export const VORRAT_ARTEN = { bohnen: { name: 'Bohnen', einheit: 'g' }, milch: { name: 'Milch', einheit: 'ml' } };

function vorratArt(zustand, art) {
  if (!(art in VORRAT_ARTEN)) throw new KassenFehler('Unbekannter Vorrat.');
  return zustand.vorrat[art];
}

function mengePruefen(menge) {
  if (!Number.isInteger(menge) || menge < 0 || menge > 1_000_000) throw new KassenFehler('Ungültige Menge.');
}

/** Zieht den geschätzten Verbrauch ab (faktor −1 gibt ihn zurück). Nicht verfolgter Vorrat bleibt unberührt. */
function vorratVerbrauchen(zustand, verbrauch, faktor) {
  for (const art of Object.keys(VORRAT_ARTEN)) {
    const v = zustand.vorrat?.[art];
    if (!v || v.bestand === null || !verbrauch[art]) continue;
    v.bestand = Math.max(0, v.bestand - faktor * verbrauch[art]);
  }
}

/** Bestand nach dem Nachzählen eintragen; null beendet die Verfolgung. */
export function vorratSetzen(zustand, art, bestand) {
  if (bestand !== null) mengePruefen(bestand);
  vorratArt(zustand, art).bestand = bestand;
}

export function vorratAuffuellen(zustand, art, menge) {
  mengePruefen(menge);
  if (menge === 0) throw new KassenFehler('Bitte eine Menge angeben.');
  const v = vorratArt(zustand, art);
  v.bestand = (v.bestand ?? 0) + menge;
}

export function vorratEinstellen(zustand, art, { warnUnter, packung }) {
  mengePruefen(warnUnter);
  mengePruefen(packung);
  if (packung === 0) throw new KassenFehler('Die Packungsgröße darf nicht 0 sein.');
  Object.assign(vorratArt(zustand, art), { warnUnter, packung });
}

export function sorteVerbrauchSetzen(zustand, sorteId, { bohnen, milch }) {
  mengePruefen(bohnen);
  mengePruefen(milch);
  sorteFinden(zustand, sorteId).verbrauch = { bohnen, milch };
}

function tageImMonat(monat) {
  const [j, m] = monat.split('-').map(Number);
  return new Date(Date.UTC(j, m, 0)).getUTCDate();
}

/** Tassen je Sorte in einem Monat, über alle Personen. */
function tassenJeSorte(zustand, monat) {
  const summe = {};
  for (const proSorte of Object.values(zustand.monate[monat]?.striche ?? {})) {
    for (const [sorteId, z] of Object.entries(proSorte)) summe[sorteId] = (summe[sorteId] ?? 0) + z.anzahl;
  }
  return summe;
}

/**
 * Durchschnittlicher Tagesverbrauch aus laufendem und vorigem Monat
 * (nur Monatssummen, keine Einzelbuchungen).
 */
export function tagesVerbrauch(zustand, heute) {
  const aktuell = monatsSchluessel(heute);
  const monate = [aktuell, vorMonat(aktuell)].filter((m) => zustand.monate[m]);
  let tage = 0;
  const menge = { bohnen: 0, milch: 0 };
  for (const m of monate) {
    tage += m === aktuell ? heute.getDate() : tageImMonat(m);
    for (const [sorteId, anzahl] of Object.entries(tassenJeSorte(zustand, m))) {
      const verbrauch = zustand.sorten.find((s) => s.id === sorteId)?.verbrauch ?? { bohnen: 0, milch: 0 };
      for (const art of Object.keys(menge)) menge[art] += anzahl * (verbrauch[art] ?? 0);
    }
  }
  return Object.fromEntries(Object.entries(menge).map(([art, m]) => [art, tage ? m / tage : 0]));
}

function vorMonat(monat) {
  const [j, m] = monat.split('-').map(Number);
  return m === 1 ? `${j - 1}-12` : `${j}-${String(m - 1).padStart(2, '0')}`;
}

/** Lage je Vorrat: Bestand, niedrig?, Reichweite in Tagen (null = unbekannt). */
export function vorratsLage(zustand, heute) {
  const tag = tagesVerbrauch(zustand, heute);
  return Object.entries(VORRAT_ARTEN).map(([art, info]) => {
    const v = zustand.vorrat[art];
    const verfolgt = v.bestand !== null;
    return {
      art, ...info, ...v, verfolgt,
      niedrig: verfolgt && v.bestand < v.warnUnter,
      reichweiteTage: verfolgt && tag[art] > 0 ? Math.floor(v.bestand / tag[art]) : null,
      tagesVerbrauch: tag[art],
    };
  });
}

/** Einkaufsliste: was knapp ist, in Packungen für etwa 30 Tage (mindestens eine). */
export function einkaufsliste(zustand, heute, tageVorrat = 30) {
  return vorratsLage(zustand, heute).filter((v) => v.niedrig).map((v) => {
    const bedarf = Math.max(0, v.tagesVerbrauch * tageVorrat - v.bestand);
    return { art: v.art, name: v.name, einheit: v.einheit, packung: v.packung, packungen: Math.max(1, Math.ceil(bedarf / v.packung)) };
  });
}

// ---------------------------------------------------------------- Pflege

function tageZwischen(vonSchluessel, bisDatum) {
  const von = new Date(`${vonSchluessel}T00:00:00`);
  const bis = new Date(bisDatum.getFullYear(), bisDatum.getMonth(), bisDatum.getDate());
  return Math.round((bis - von) / (24 * 3600 * 1000));
}

function pflegeFinden(zustand, id) {
  const aufgabe = zustand.pflege.find((a) => a.id === id);
  if (!aufgabe) throw new KassenFehler('Pflegeaufgabe nicht gefunden.');
  return aufgabe;
}

/** Stand der Pflegeaufgaben: faellig, wenn das Intervall um ist; ohne Datum: unbekannt. */
export function pflegeStand(zustand, heute) {
  return zustand.pflege.map((a) => {
    if (!a.zuletzt) return { ...a, bekannt: false, faellig: false, inTagen: null };
    const inTagen = a.alleTage - tageZwischen(a.zuletzt, heute);
    return { ...a, bekannt: true, faellig: inTagen <= 0, inTagen };
  });
}

export function pflegeErledigt(zustand, id, heute) {
  pflegeFinden(zustand, id).zuletzt = tagesSchluessel(heute);
}

export function pflegeEinstellen(zustand, id, { alleTage, zuletzt }) {
  const a = pflegeFinden(zustand, id);
  if (!Number.isInteger(alleTage) || alleTage < 1 || alleTage > 730) throw new KassenFehler('Das Intervall muss zwischen 1 und 730 Tagen liegen.');
  if (zuletzt !== null && !/^\d{4}-\d{2}-\d{2}$/.test(zuletzt)) throw new KassenFehler('Ungültiges Datum.');
  a.alleTage = alleTage;
  a.zuletzt = zuletzt;
}

// ---------------------------------------------------------------- Vertretung

/** Vertretung: eigene PIN, darf buchen, aufladen, zuordnen, aber nichts Grundsätzliches ändern. */
export function vertreterAnlegen(zustand, name, pinHash, pinSalz) {
  const bereinigt = nameBereinigen(name);
  const liste = zustand.einstellungen.vertreter;
  if (liste.some((v) => gleicherName(v.name, bereinigt))) throw new KassenFehler(`„${bereinigt}“ gibt es schon.`);
  if (liste.length >= 5) throw new KassenFehler('Höchstens fünf Vertretungen.');
  const vertreter = { id: neueId(zustand, 'v'), name: bereinigt, pinHash, pinSalz };
  liste.push(vertreter);
  return vertreter;
}

export function vertreterEntfernen(zustand, id) {
  const liste = zustand.einstellungen.vertreter;
  const i = liste.findIndex((v) => v.id === id);
  if (i < 0) throw new KassenFehler('Vertretung nicht gefunden.');
  liste.splice(i, 1);
}

// ---------------------------------------------------------------- Übersicht

/**
 * Kennzahlen für die Übersicht in der Verwaltung, nur Summen:
 * Geld, Tassen je Monat und Sorte, Hinweise.
 */
export function kennzahlen(zustand, heute) {
  const personen = zustand.personen.filter((p) => !p.gast);
  const gaeste = gaesteKonto(zustand);
  const aktuell = monatsSchluessel(heute);
  const monate = monatsListe(zustand).slice(0, AUFBEWAHRUNG_MONATE).reverse().map((monat) => {
    const proSorte = tassenJeSorte(zustand, monat);
    const anzahl = Object.values(proSorte).reduce((a, b) => a + b, 0);
    const tage = monat === aktuell ? heute.getDate() : tageImMonat(monat);
    return {
      monat, name: monatsName(monat), proSorte, anzahl,
      betragCent: monatsUebersicht(zustand, monat).summeCent,
      jeTag: tage ? anzahl / tage : 0,
      laufend: monat === aktuell,
    };
  });
  const diesen = monate.find((m) => m.monat === aktuell);
  const vorher = monate.find((m) => m.monat === vorMonat(aktuell));
  return {
    schuldenCent: -personen.filter((p) => p.saldoCent < 0).reduce((s, p) => s + p.saldoCent, 0),
    guthabenCent: personen.filter((p) => p.saldoCent > 0).reduce((s, p) => s + p.saldoCent, 0),
    gaesteCent: gaeste ? -gaeste.saldoCent : null,
    ueberWarnGrenze: personen.filter((p) => unterWarnGrenze(zustand, p)).sort((a, b) => a.saldoCent - b.saldoCent),
    gesperrt: personen.filter((p) => buchungGesperrt(zustand, p)),
    ohneAusweis: personen.filter((p) => p.aktiv && !p.kartenHash).length,
    monate,
    // Trend: Tassen je Tag im laufenden Monat gegenüber dem Vormonat
    trendProzent: diesen && vorher && vorher.jeTag > 0 ? Math.round((diesen.jeTag / vorher.jeTag - 1) * 100) : null,
  };
}
