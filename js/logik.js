// Kernlogik der Kaffeekasse: reine Funktionen ohne Browserbezug.
// Alle Beträge in Cent (Ganzzahlen), um Rundungsfehler zu vermeiden.
// Die Funktionen ändern den übergebenen Zustand direkt; der Aufrufer speichert danach.
//
// Datensparsamkeit: Es werden keine Uhrzeiten und kein Verlauf einzelner Tassen
// gespeichert, nur Anzahl und Betrag je Person, Monat und Sorte.

export const ZUSTANDS_VERSION = 3;

/** Abgeschlossene Monate und Eingänge werden so viele Monate aufbewahrt. */
export const AUFBEWAHRUNG_MONATE = 13;

/** So viele monatliche Wiederherstellungspunkte werden behalten. */
export const WIEDERHERSTELLUNGSPUNKTE = 3;

export class KassenFehler extends Error {}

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
    },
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
  const sorte = { id: neueId(zustand, 's'), name: bereinigt, preisCent, aktiv: true };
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

  monatSicherstellen(zustand, heute);
  const monat = monatsSchluessel(heute);
  const zaehler = strichZaehler(zustand, monat, personId, sorteId);
  zaehler.anzahl += 1;
  zaehler.betragCent += sorte.preisCent;
  person.saldoCent -= sorte.preisCent;

  return { personId, sorteId, monat, betragCent: sorte.preisCent, saldoCent: person.saldoCent };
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
