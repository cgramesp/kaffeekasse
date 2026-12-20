// Texte der Bildschirme, die alle an der Kasse sehen, auf Deutsch und Englisch.
// Die Verwaltung bleibt deutsch.

export const SPRACHEN = ['de', 'en'];

const TEXTE = {
  de: {
    ausweisVorhalten: 'Ausweis vorhalten',
    ausweisHinweis: 'Ausweis kurz an den Leser halten, dann Sorte wählen.',
    ohneAusweis: 'Ohne Ausweis buchen',
    nochNiemand: 'Noch keine Personen angelegt. Zum Einrichten das Logo oben 3 Sekunden gedrückt halten.',
    zurueck: 'Zurück',
    werBistDu: 'Wer bist du?',
    alle: 'Alle',
    gastKachel: '<b>Gast</b> bewirten',
    abbrechen: 'Abbrechen',
    hallo: (name) => `Hallo ${name}!`,
    kaffeeFuerGaeste: 'Kaffee für Gäste',
    kontostand: 'Kontostand',
    gebucht: (sorte) => `1 × ${sorte} gebucht`,
    aufGaestekonto: 'Auf das Gästekonto',
    deinKontostand: 'Dein Kontostand:',
    paypalHinweis: 'Ausgleich per PayPal. Die Zahlungsaufforderung kommt Anfang nächsten Monats per Mail.',
    rueckgaengig: 'Rückgängig',
    schliesstNach: (s) => `Schließt automatisch nach ${s} Sekunden`,
    zurueckgenommen: 'Buchung zurückgenommen',
    unbekannteKarte: 'Dieser Ausweis ist noch nicht zugeordnet',
    unbekannteKarteHinweis: 'Bitte beim Verwalter melden. Bis dahin kannst du über die Namensliste buchen.',
    trotzdemBuchen: 'Trotzdem buchen',
    warnTokenAblauf: 'Sicherung läuft bald ab – bitte Verwalter informieren',
    warnFremdeKasse: 'Sicherung angehalten – bitte Verwalter informieren',
    warnSicherung: 'Sicherung seit mehreren Tagen fehlgeschlagen – bitte Verwalter informieren',
    warnNichtEingerichtet: 'Sicherung nicht eingerichtet',
    umschalter: 'Sprache',
    gesperrt: (grenze) => `Dein Kontostand liegt bei ${grenze} oder darunter. Buchen ist gesperrt, bis das Konto per PayPal ausgeglichen ist.`,
    gesperrtTitel: 'Buchen gesperrt',
    bitteAusgleichen: (grenze) => `Dein Kontostand liegt unter ${grenze}. Bitte bald per PayPal ausgleichen.`,
    pflegeFaellig: (name) => `${name} fällig`,
    pflegeErledigtFrage: (name) => `${name} erledigt? Danke!`,
    erledigt: 'Erledigt',
    knapp: (name) => `${name} fast leer`,
    vorrat_bohnen: 'Bohnen',
    vorrat_milch: 'Milch',
    pflege_reinigen: 'Reinigen',
    pflege_entkalken: 'Entkalken',
    einrichten: 'Kasse einrichten',
    einrichtenHinweis: 'Zum Start einmal einrichten: PIN, Namensliste, PayPal, Sicherung. Dauert etwa 5 Minuten.',
  },
  en: {
    ausweisVorhalten: 'Tap your badge',
    ausweisHinweis: 'Hold your badge to the reader, then choose your coffee.',
    ohneAusweis: 'Book without badge',
    nochNiemand: 'No people set up yet. To set up, press and hold the logo for 3 seconds.',
    zurueck: 'Back',
    werBistDu: 'Who are you?',
    alle: 'All',
    gastKachel: '<b>Guest</b> coffee',
    abbrechen: 'Cancel',
    hallo: (name) => `Hello ${name}!`,
    kaffeeFuerGaeste: 'Coffee for guests',
    kontostand: 'Balance',
    gebucht: (sorte) => `1 × ${sorte} booked`,
    aufGaestekonto: 'Charged to the guest account',
    deinKontostand: 'Your balance:',
    paypalHinweis: 'Settle via PayPal. The payment request arrives by email at the start of next month.',
    rueckgaengig: 'Undo',
    schliesstNach: (s) => `Closes automatically after ${s} seconds`,
    zurueckgenommen: 'Booking undone',
    unbekannteKarte: 'This badge is not registered yet',
    unbekannteKarteHinweis: 'Please contact the administrator. Until then you can book via the name list.',
    trotzdemBuchen: 'Book anyway',
    warnTokenAblauf: 'Backup expires soon – please tell the administrator',
    warnFremdeKasse: 'Backup paused – please tell the administrator',
    warnSicherung: 'Backup failing for several days – please tell the administrator',
    warnNichtEingerichtet: 'Backup not set up',
    umschalter: 'Language',
    gesperrt: (grenze) => `Your balance is ${grenze} or lower. Booking is blocked until you settle your account via PayPal.`,
    gesperrtTitel: 'Booking blocked',
    bitteAusgleichen: (grenze) => `Your balance is below ${grenze}. Please settle it soon via PayPal.`,
    pflegeFaellig: (name) => `${name} due`,
    pflegeErledigtFrage: (name) => `${name} done? Thank you!`,
    erledigt: 'Done',
    knapp: (name) => `${name} running low`,
    vorrat_bohnen: 'Beans',
    vorrat_milch: 'Milk',
    pflege_reinigen: 'Cleaning',
    pflege_entkalken: 'Descaling',
    einrichten: 'Set up',
    einrichtenHinweis: 'Set up once to start: PIN, name list, PayPal, backup. Takes about 5 minutes.',
  },
};

/** Text in der gewünschten Sprache; fehlt er, gilt Deutsch. */
export function text(sprache, schluessel, ...werte) {
  const eintrag = TEXTE[sprache]?.[schluessel] ?? TEXTE.de[schluessel];
  if (eintrag === undefined) throw new Error(`Text fehlt: ${schluessel}`);
  return typeof eintrag === 'function' ? eintrag(...werte) : eintrag;
}

/** Für Tests: Schlüssel, die nicht in allen Sprachen vorhanden sind. */
export function fehlendeTexte() {
  const alle = new Set(Object.values(TEXTE).flatMap(Object.keys));
  return SPRACHEN.flatMap((s) => [...alle].filter((k) => !(k in TEXTE[s])).map((k) => `${s}.${k}`));
}
