// Oberfläche der Kaffeekasse. Ein einziges Bild wird je nach Ansicht neu
// aufgebaut; Klicks laufen über data-aktion-Attribute.

import * as L from './logik.js';
import { KartenLeser, kartenHash, neuesSalz, pinHash } from './karte.js';
import { sicherungsDateien, nachGithubSichern, vonGithubLaden, zustandAusSicherung, sicherungFaellig } from './sicherung.js';
import * as speicher from './speicher.js';

const RUECKGAENGIG_MS = 5000;
const SORTE_TIMEOUT_MS = 15000;
const LISTE_TIMEOUT_MS = 45000;
const HINWEIS_MS = 8000;
const VERWALTUNG_TIMEOUT_MS = 2 * 60 * 1000;
const DIMMEN_MS = 60 * 1000;
const WARNUNG_SICHERUNG_TAGE = 3;

// Uhr austauschbar, damit sich Monatswechsel im Browser prüfen lassen (?jetzt=2027-01-01T08:00).
const uhrVersatz = (() => {
  const p = new URLSearchParams(location.search).get('jetzt');
  return p ? new Date(p).getTime() - Date.now() : 0;
})();
const jetzt = () => new Date(Date.now() + uhrVersatz);

const app = document.getElementById('app');

let zustand;
let geheim;      // { token, salz }
let protokoll;   // { letzteErfolgreich, letzterVersuch, letzterFehler, dringend }
let ansicht = { name: 'ruhe' };
let zeitgeber = null;
let rueckgaengigBeleg = null;
let sicherungLaeuft = false;
let pinFehlversuche = 0;
let pinGesperrtBis = 0;

// ---------------------------------------------------------------- Hilfen

const svg = (pfad, breite = 2) => `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${breite}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${pfad}</svg>`;
const ICO = {
  tasse: svg('<path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/><path d="M16 11h1.5a2.5 2.5 0 0 1 0 5H16"/><path d="M8 3.5c-.6.8.6 1.7 0 2.5M12 3.5c-.6.8.6 1.7 0 2.5"/>', 1.8),
  haken: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 2.6),
  zurueck: svg('<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>', 2.2),
  frage: svg('<path d="M9.2 9a3 3 0 1 1 4.3 2.7c-.9.5-1.5 1.2-1.5 2.3"/><path d="M12 17.5h.01"/>', 2.6),
  pfeil: svg('<path d="M9 6l6 6-6 6"/>', 2),
  links: svg('<path d="M15 6l-6 6 6 6"/>', 2.2),
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const euro = (c, o) => L.centZuEuro(c, o);
const saldoKlasse = (c) => (c < 0 ? 'minus' : c > 0 ? 'plus' : '');
const vorname = (name) => name.split(' ')[0];

async function speichern() {
  await speicher.schreiben('zustand', zustand);
}

async function protokollSpeichern() {
  await speicher.schreiben('protokoll', protokoll);
}

function zeitgeberSetzen(ms, fn) {
  clearTimeout(zeitgeber);
  zeitgeber = ms ? setTimeout(fn, ms) : null;
}

function zeige(name, daten = {}) {
  ansicht = { name, ...daten };
  zeichnen();
}

function zurRuhe() {
  rueckgaengigBeleg = null;
  zeitgeberSetzen(0);
  zeige('ruhe');
}

function meldung(text, art = 'fehler') {
  const el = document.createElement('div');
  el.className = `meldung ${art}`;
  el.textContent = text;
  document.body.append(el);
  setTimeout(() => el.remove(), 4000);
}

/** Rückfrage im App-Stil (statt confirm, das im Kiosk fremd aussieht). */
function frage(text, { ja = 'Ja', nein = 'Abbrechen', gefahr = false } = {}) {
  return new Promise((resolve) => {
    const hg = document.createElement('div');
    hg.className = 'dialog-hintergrund';
    hg.innerHTML = `<div class="dialog" role="alertdialog" aria-modal="true"><p>${esc(text)}</p>
      <div class="reihe"><button class="knopf" data-antwort="nein">${esc(nein)}</button>
      <button class="knopf ${gefahr ? 'gefahr' : 'haupt'}" data-antwort="ja">${esc(ja)}</button></div></div>`;
    hg.addEventListener('click', (ev) => {
      const knopf = ev.target.closest('[data-antwort]');
      if (!knopf && ev.target !== hg) return;
      hg.remove();
      resolve(knopf?.dataset.antwort === 'ja');
    });
    document.body.append(hg);
    hg.querySelector('[data-antwort="ja"]').focus();
  });
}

async function aktion(fn) {
  try {
    await fn();
  } catch (fehler) {
    if (fehler instanceof L.KassenFehler) meldung(fehler.message);
    else {
      console.error(fehler);
      meldung(`Unerwarteter Fehler: ${fehler.message}`);
    }
  }
}

// ---------------------------------------------------------------- Ansichten

const ANSICHTEN = {
  ruhe() {
    const ohnePersonen = L.aktivePersonen(zustand).length === 0;
    return `
      <main class="ruhe">
        <header class="kopf"><div class="logo" data-lang="verwaltung" aria-label="Kaffeekasse">${ICO.tasse}<span>Kaffeekasse</span></div>${sicherungsWarnung()}</header>
        <section class="ruhe-mitte">
          <div class="karte-symbol" aria-hidden="true"><span></span></div>
          <h1>Ausweis vorhalten</h1>
          <p class="leise">Ausweis kurz an den Leser halten, dann Sorte wählen.</p>
        </section>
        <button class="gross zweit" data-aktion="namen">Ohne Ausweis buchen</button>
        ${ohnePersonen ? '<p class="hinweis">Noch keine Personen angelegt. Zum Einrichten das Logo oben 3 Sekunden gedrückt halten.</p>' : ''}
      </main>`;
  },

  namen() {
    const personen = L.aktivePersonen(zustand);
    const buchstaben = [...new Set(personen.map((p) => L.anfangsbuchstabe(p.name)))];
    const aktiv = ansicht.buchstabe && buchstaben.includes(ansicht.buchstabe) ? ansicht.buchstabe : null;
    const sichtbar = aktiv ? personen.filter((p) => L.anfangsbuchstabe(p.name) === aktiv) : personen;
    return `
      <main class="namen">
        <header class="leiste">
          <button class="zurueck" data-aktion="ruhe">${ICO.links} Zurück</button>
          <h2>Wer bist du?</h2>
        </header>
        <nav class="buchstaben">
          <button class="alle ${aktiv ? '' : 'an'}" data-aktion="buchstabe" data-wert="">Alle</button>
          ${buchstaben.map((b) => `<button class="${b === aktiv ? 'an' : ''}" data-aktion="buchstabe" data-wert="${esc(b)}">${esc(b)}</button>`).join('')}
        </nav>
        <section class="namensgitter">
          ${sichtbar.map((p) => `<button class="name" data-aktion="person" data-id="${p.id}"><b>${esc(vorname(p.name))}</b> ${esc(p.name.split(' ').slice(1).join(' '))}</button>`).join('')}
        </section>
      </main>`;
  },

  sorte() {
    const person = L.personFinden(zustand, ansicht.personId);
    const sorten = L.aktiveSorten(zustand);
    return `
      <main class="sorte">
        <header class="leiste">
          <button class="zurueck" data-aktion="ruhe">${ICO.links} Abbrechen</button>
          <h2>Hallo ${esc(vorname(person.name))}!</h2>
          <span class="saldo ${saldoKlasse(person.saldoCent)}">Kontostand ${euro(person.saldoCent)}</span>
        </header>
        <section class="sortengitter n${Math.min(sorten.length, 6)}">
          ${sorten.map((s) => `
            <button class="sortenknopf" data-aktion="buchen" data-id="${s.id}">
              <span class="sicon">${ICO.tasse}</span>
              <span class="sname">${esc(s.name)}</span>
              <span class="spreis">${euro(s.preisCent)}</span>
            </button>`).join('')}
        </section>
        <div class="ablauf" style="--dauer:${SORTE_TIMEOUT_MS}ms"></div>
      </main>`;
  },

  gebucht() {
    const b = ansicht.beleg;
    const person = L.personFinden(zustand, b.personId);
    const sorte = L.sorteFinden(zustand, b.sorteId);
    return `
      <main class="gebucht">
        <div class="haken">${ICO.haken}</div>
        <h1>1 × ${esc(sorte.name)} gebucht</h1>
        <p class="betrag">${esc(person.name)} · ${euro(b.betragCent)}</p>
        <p class="saldo-gross ${saldoKlasse(person.saldoCent)}">Dein Kontostand: <strong>${euro(person.saldoCent)}</strong></p>
        ${person.saldoCent < 0 ? '<p class="leise">Ausgleich per PayPal. Die Zahlungsaufforderung kommt Anfang nächsten Monats per Mail.</p>' : ''}
        <button class="gross zweit rueckgaengig" data-aktion="rueckgaengig">${ICO.zurueck} Rückgängig</button>
        <p class="auto-zu">Schließt automatisch nach ${RUECKGAENGIG_MS / 1000} Sekunden</p>
        <div class="ablauf" style="--dauer:${RUECKGAENGIG_MS}ms"></div>
      </main>`;
  },

  zurueckgenommen() {
    return `
      <main class="gebucht zurueck-genommen">
        <div class="haken">${ICO.zurueck}</div>
        <h1>Buchung zurückgenommen</h1>
        <p class="saldo-gross ${saldoKlasse(ansicht.saldoCent)}">Dein Kontostand: <strong>${euro(ansicht.saldoCent)}</strong></p>
      </main>`;
  },

  unbekannt() {
    return `
      <main class="unbekannt">
        <div class="haken warnung">${ICO.frage}</div>
        <h1>Dieser Ausweis ist noch nicht zugeordnet</h1>
        <p>Bitte beim Verwalter melden. Bis dahin kannst du über die Namensliste buchen.</p>
        <div class="knoepfe">
          <button class="gross" data-aktion="namen">Trotzdem buchen</button>
          <button class="gross zweit" data-aktion="ruhe">Abbrechen</button>
        </div>
        <div class="ablauf" style="--dauer:${HINWEIS_MS}ms"></div>
      </main>`;
  },

  pin() {
    const neu = !zustand.einstellungen.pinHash;
    const titel = neu ? (ansicht.ersteEingabe ? 'PIN wiederholen' : 'Neue Verwalter-PIN festlegen') : 'Verwalter-PIN';
    const gesperrt = pinGesperrtBis > Date.now();
    return `
      <main class="pin">
        <header class="leiste">
          <button class="zurueck" data-aktion="ruhe">${ICO.links} Abbrechen</button>
          <h2>${titel}</h2>
        </header>
        <div class="pin-anzeige" aria-label="${ansicht.eingabe.length} Ziffern">${Array.from({ length: Math.max(4, ansicht.eingabe.length) }, (_, i) => `<i class="${i < ansicht.eingabe.length ? 'voll' : ''}"></i>`).join('')}</div>
        ${neu ? '<p class="leise">4 bis 8 Ziffern</p>' : ''}
        ${gesperrt ? `<p class="hinweis">Zu viele Fehlversuche. Bitte ${Math.ceil((pinGesperrtBis - Date.now()) / 1000)} Sekunden warten.</p>` : ''}
        <section class="ziffern">
          ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((z) => `<button data-aktion="ziffer" data-wert="${z}">${z}</button>`).join('')}
          <button data-aktion="ziffer-loeschen">⌫</button>
          <button data-aktion="ziffer" data-wert="0">0</button>
          <button class="ok" data-aktion="pin-ok">OK</button>
        </section>
      </main>`;
  },

  verwaltung() {
    const reiter = [
      ['personen', 'Personen'], ['sorten', 'Sorten'], ['monate', 'Monate'], ['sicherung', 'Sicherung'], ['einstellungen', 'Einstellungen'],
    ];
    const aktiv = ansicht.reiter ?? 'personen';
    return `
      <main class="verwaltung">
        <header class="leiste">
          <h2>Verwaltung</h2>
          <nav class="reiter">
            ${reiter.map(([k, t]) => `<button class="${k === aktiv ? 'an' : ''}" data-aktion="reiter" data-wert="${k}">${t}</button>`).join('')}
          </nav>
          <button class="zurueck" data-aktion="ruhe">Schließen ✕</button>
        </header>
        <section class="inhalt">${REITER[aktiv]()}</section>
      </main>`;
  },

  personDetail() {
    const p = L.personFinden(zustand, ansicht.personId);
    const monat = L.monatsSchluessel(jetzt());
    const striche = zustand.monate[monat]?.striche[p.id] ?? {};
    const zahlungen = zustand.zahlungen.filter((z) => z.personId === p.id).slice(-5).reverse();
    return `
      <main class="verwaltung">
        <header class="leiste">
          <button class="zurueck" data-aktion="reiter" data-wert="personen">${ICO.links} Personen</button>
          <h2>${esc(p.name)}${p.aktiv ? '' : ' <span class="marke">deaktiviert</span>'}</h2>
          <span class="saldo ${saldoKlasse(p.saldoCent)}">Kontostand ${euro(p.saldoCent)}</span>
        </header>
        <section class="inhalt spalten">
          <div class="kasten">
            <h3>Guthaben hinzufügen</h3>
            <p class="leise">Z. B. nach Eingang einer PayPal-Zahlung. Negativ für Auszahlung oder Korrektur.</p>
            ${p.saldoCent < 0 ? `<button class="knopf haupt" data-aktion="guthaben" data-wert="${-p.saldoCent}">Schulden ausgleichen (${euro(-p.saldoCent)})</button>` : ''}
            <div class="reihe">
              ${[500, 1000, 2000].map((c) => `<button class="knopf" data-aktion="guthaben" data-wert="${c}">+ ${euro(c)}</button>`).join('')}
            </div>
            <form class="reihe gestapelt" data-formular="guthaben">
              <input name="betrag" inputmode="decimal" placeholder="Betrag, z. B. 7,50" required>
              <input name="notiz" placeholder="Notiz (optional)" maxlength="100">
              <button class="knopf haupt">Guthaben buchen</button>
            </form>
            ${zahlungen.length ? `<h4>Letzte Eingänge</h4><ul class="liste">${zahlungen.map((z) => `<li>${esc(z.datum)} · ${euro(z.betragCent, { vorzeichen: true })}${z.notiz ? ` · ${esc(z.notiz)}` : ''}</li>`).join('')}</ul>` : ''}
          </div>
          <div class="kasten">
            <h3>Ausweis</h3>
            ${p.kartenHash ? '<p>Ein Ausweis ist zugeordnet.</p>' : '<p class="leise">Kein Ausweis zugeordnet.</p>'}
            <div class="reihe">
              ${p.aktiv ? `<button class="knopf haupt" data-aktion="karte-zuordnen">${p.kartenHash ? 'Anderen Ausweis zuordnen' : 'Ausweis zuordnen'}</button>` : ''}
              ${p.kartenHash ? '<button class="knopf" data-aktion="karte-loesen">Zuordnung lösen (verloren)</button>' : ''}
            </div>
            <h3>Striche ${esc(L.monatsName(monat))}</h3>
            <table class="tabelle">
              ${zustand.sorten.filter((s) => s.aktiv || striche[s.id]).map((s) => `
                <tr><td>${esc(s.name)}</td><td class="zahl">${striche[s.id]?.anzahl ?? 0}</td>
                <td><div class="reihe"><button class="knopf rund" data-aktion="korrektur" data-sorte="${s.id}" data-wert="-1" aria-label="einen weniger">−</button>
                <button class="knopf rund" data-aktion="korrektur" data-sorte="${s.id}" data-wert="1" aria-label="einen mehr">+</button></div></td></tr>`).join('')}
            </table>
          </div>
          <div class="kasten">
            <h3>Person</h3>
            <form class="reihe" data-formular="umbenennen">
              <input name="name" value="${esc(p.name)}" required maxlength="60">
              <button class="knopf">Umbenennen</button>
            </form>
            <div class="reihe">
              ${p.aktiv
                ? '<button class="knopf" data-aktion="deaktivieren">Austritt: deaktivieren</button>'
                : '<button class="knopf" data-aktion="aktivieren">Wieder aktivieren</button>'}
              <button class="knopf gefahr" data-aktion="loeschen">Endgültig löschen</button>
            </div>
            <p class="leise">Löschen geht nur bei Kontostand 0,00 €. Dabei werden auch die Monatszähler und Eingänge dieser Person entfernt.</p>
          </div>
        </section>
      </main>`;
  },

  zuordnen() {
    const p = L.personFinden(zustand, ansicht.personId);
    return `
      <main class="unbekannt">
        <div class="karte-symbol" aria-hidden="true"><span></span></div>
        <h1>Ausweis von ${esc(p.name)} jetzt vorhalten</h1>
        <button class="gross zweit" data-aktion="person-detail" data-id="${p.id}">Abbrechen</button>
      </main>`;
  },
};

const REITER = {
  personen() {
    const alle = [...zustand.personen].sort((a, b) => a.name.localeCompare(b.name, 'de', { sensitivity: 'base' }));
    const schulden = L.schuldner(zustand).reduce((s, p) => s + p.saldoCent, 0);
    return `
      <div class="spalten">
        <div class="kasten breit">
          <h3>${alle.length} Personen <span class="leise">· offene Schulden gesamt ${euro(schulden)}</span></h3>
          <input type="search" class="suche" data-filter="personen" placeholder="Suchen …" autocomplete="off">
          <table class="tabelle klickbar" id="personen">
            <thead><tr><th>Name</th><th>Ausweis</th><th class="zahl">Kontostand</th><th></th></tr></thead>
            <tbody>
              ${alle.map((p) => `
                <tr data-aktion="person-detail" data-id="${p.id}" class="${p.aktiv ? '' : 'inaktiv'}">
                  <td>${esc(p.name)}${p.aktiv ? '' : ' <span class="marke">deaktiviert</span>'}</td>
                  <td>${p.kartenHash ? '✓' : '<span class="leise">–</span>'}</td>
                  <td class="zahl ${saldoKlasse(p.saldoCent)}">${euro(p.saldoCent)}</td>
                  <td class="pfeil">${ICO.pfeil}</td>
                </tr>`).join('') || '<tr><td colspan="4" class="leise">Noch niemand angelegt.</td></tr>'}
            </tbody>
          </table>
        </div>
        <div class="kasten">
          <h3>Person anlegen</h3>
          <form class="reihe" data-formular="person-neu">
            <input name="name" placeholder="Vorname Nachname" required maxlength="60">
            <button class="knopf">Anlegen</button>
          </form>
          <h3>Namensliste einlesen</h3>
          <p class="leise">Ein Name pro Zeile, z. B. aus der bisherigen Strichliste. Vorhandene Namen werden übersprungen.</p>
          <form data-formular="import">
            <textarea name="liste" rows="8" placeholder="Anna Schmidt&#10;Ben Müller&#10;…"></textarea>
            <button class="knopf">Einlesen</button>
          </form>
        </div>
      </div>`;
  },

  sorten() {
    return `
      <div class="kasten">
        <h3>Sorten und Preise</h3>
        <p class="leise">Ein neuer Preis gilt ab der nächsten Buchung. Gebuchte Tassen behalten ihren Preis.</p>
        <table class="tabelle">
          <thead><tr><th colspan="3">Sorte · Preis</th></tr></thead>
          <tbody>
            ${zustand.sorten.map((s) => `
              <tr class="${s.aktiv ? '' : 'inaktiv'}">
                <td colspan="3">
                  <form class="reihe" data-formular="sorte-speichern" data-id="${s.id}">
                    <input name="name" value="${esc(s.name)}" required aria-label="Name">
                    <input name="preis" inputmode="decimal" value="${(s.preisCent / 100).toFixed(2).replace('.', ',')}" required class="kurz" aria-label="Preis in Euro"><span>€</span>
                    <button class="knopf">Speichern</button>
                    <button type="button" class="knopf" data-aktion="sorte-umschalten" data-id="${s.id}">${s.aktiv ? 'Ausblenden' : 'Einblenden'}</button>
                  </form>
                </td>
              </tr>`).join('')}
          </tbody>
        </table>
        <h3>Neue Sorte</h3>
        <form class="reihe" data-formular="sorte-neu">
          <input name="name" placeholder="Name" required>
          <input name="preis" inputmode="decimal" placeholder="0,50" required class="kurz" aria-label="Preis in Euro"><span>€</span>
          <button class="knopf">Anlegen</button>
        </form>
      </div>`;
  },

  monate() {
    const liste = L.monatsListe(zustand);
    const monat = ansicht.monat && liste.includes(ansicht.monat) ? ansicht.monat : liste[0];
    if (!monat) return '<div class="kasten"><p class="leise">Noch keine Buchungen.</p></div>';
    const u = L.monatsUebersicht(zustand, monat);
    return `
      <div class="kasten druckbar">
        <div class="reihe kopfzeile">
          <select data-aktion-wechsel="monat">${liste.map((m) => `<option value="${m}" ${m === monat ? 'selected' : ''}>${L.monatsName(m)}</option>`).join('')}</select>
          <span class="marke">${u.abgeschlossen ? 'abgeschlossen' : 'laufend'}</span>
          <span class="rechts"></span>
          <button class="knopf" data-aktion="csv" data-wert="${monat}">CSV herunterladen</button>
          <button class="knopf" data-aktion="drucken">Drucken / PDF</button>
        </div>
        <h3 class="nur-druck">Kaffeekasse ${esc(L.monatsName(monat))}</h3>
        <table class="tabelle">
          <thead><tr><th>Name</th>${u.sorten.map((s) => `<th class="zahl">${esc(s.name)}</th>`).join('')}<th class="zahl">Betrag</th><th class="zahl">Kontostand heute</th></tr></thead>
          <tbody>
            ${u.zeilen.map((z) => `
              <tr><td>${esc(z.name)}</td>${u.sorten.map((s) => `<td class="zahl">${z.proSorte[s.id]?.anzahl ?? ''}</td>`).join('')}
              <td class="zahl">${euro(z.betragCent)}</td><td class="zahl ${saldoKlasse(z.saldoCent)}">${euro(z.saldoCent)}</td></tr>`).join('')
              || `<tr><td colspan="${u.sorten.length + 3}" class="leise">Keine Buchungen in diesem Monat.</td></tr>`}
          </tbody>
          <tfoot><tr><th>Summe</th>${u.sorten.map((s) => `<th class="zahl">${u.zeilen.reduce((n, z) => n + (z.proSorte[s.id]?.anzahl ?? 0), 0)}</th>`).join('')}<th class="zahl">${euro(u.summeCent)}</th><th></th></tr></tfoot>
        </table>
      </div>`;
  },

  sicherung() {
    const e = zustand.einstellungen;
    const p = protokoll;
    return `
      <div class="spalten">
        <div class="kasten">
          <h3>Stand</h3>
          <p>Letzte Sicherung: <strong>${p.letzteErfolgreich ? new Date(p.letzteErfolgreich).toLocaleString('de-DE') : 'noch nie'}</strong></p>
          ${p.letzterFehler ? `<p class="fehlertext">Letzter Fehler: ${esc(p.letzterFehler)}</p>` : ''}
          <p class="leise">Automatisch jede Nacht ab 3 Uhr, nach dem Monatswechsel und nach Änderungen hier in der Verwaltung. Ohne Git-Historie: Der Zweig wird jedes Mal ersetzt.</p>
          <div class="reihe">
            <button class="knopf haupt" data-aktion="jetzt-sichern" ${sicherungLaeuft ? 'disabled' : ''}>${sicherungLaeuft ? 'Sichert …' : 'Jetzt sichern'}</button>
            <button class="knopf" data-aktion="datei-sichern">Als Datei herunterladen</button>
          </div>
        </div>
        <div class="kasten">
          <h3>GitHub</h3>
          <form data-formular="github">
            <label>Privates Repo (besitzer/name)<input name="repo" value="${esc(e.repo)}" placeholder="kasse/kaffeekasse-daten" autocomplete="off" autocapitalize="off"></label>
            <label>Zweig für die Daten<input name="zweig" value="${esc(e.zweig || 'daten')}" autocapitalize="off"></label>
            <label>Token (fine-grained, nur dieses Repo, Contents: Read and write)
              <input name="token" type="password" placeholder="${geheim.token ? 'gesetzt – leer lassen zum Behalten' : 'github_pat_…'}" autocomplete="off"></label>
            <button class="knopf">Speichern</button>
          </form>
        </div>
        <div class="kasten">
          <h3>Geheimschlüssel für Ausweise</h3>
          <p class="leise">Ausweise werden nur als Hash mit diesem Schlüssel gespeichert. Für eine Wiederherstellung auf einem neuen Tablet wird er gebraucht, sonst müssen alle Ausweise neu zugeordnet werden. Bitte im Passwortsafe aufbewahren.</p>
          ${ansicht.salzZeigen ? `<p class="geheimnis">${esc(geheim.salz)}</p>` : '<button class="knopf" data-aktion="salz-zeigen">Anzeigen</button>'}
          <h3>Wiederherstellen</h3>
          <p class="leise">Ersetzt alle Daten auf diesem Tablet.</p>
          <form data-formular="wiederherstellen">
            <label>Geheimschlüssel aus dem Passwortsafe (optional)<input name="salz" autocomplete="off" autocapitalize="off" placeholder="leer = aktuellen behalten"></label>
            <div class="reihe">
              <button class="knopf gefahr" name="quelle" value="github">Aus GitHub wiederherstellen</button>
              <label class="knopf gefahr dateiwahl">Aus Datei …<input type="file" name="datei" accept=".json,application/json" data-aktion-wechsel="datei-wiederherstellen" hidden></label>
            </div>
          </form>
        </div>
      </div>`;
  },

  einstellungen() {
    const e = zustand.einstellungen;
    return `
      <div class="spalten">
        <div class="kasten">
          <h3>PayPal</h3>
          <p class="leise">Name hinter paypal.me/ für die Zahlungsaufforderung in der Monatsmail.</p>
          <form class="reihe" data-formular="paypal">
            <span>paypal.me/</span><input name="paypal" value="${esc(e.paypalMe)}" autocapitalize="off">
            <button class="knopf">Speichern</button>
          </form>
        </div>
        <div class="kasten">
          <h3>Verwalter-PIN ändern</h3>
          <form class="reihe" data-formular="pin-aendern">
            <input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4,8}" placeholder="neue PIN (4–8 Ziffern)" required>
            <button class="knopf">Ändern</button>
          </form>
        </div>
        <div class="kasten">
          <h3>Über</h3>
          <p class="leise">Kaffeekasse ${esc(document.documentElement.dataset.version ?? '')}. Gespeichert werden nur Namen, Anzahl je Sorte und Monat, Kontostände und Eingänge mit Datum. Keine Uhrzeiten.</p>
        </div>
      </div>`;
  },
};

function sicherungsWarnung() {
  const e = zustand.einstellungen;
  if (!e.repo || !geheim.token) {
    return L.aktivePersonen(zustand).length ? '<p class="warnleiste">Sicherung nicht eingerichtet</p>' : '';
  }
  const letzte = protokoll.letzteErfolgreich ? new Date(protokoll.letzteErfolgreich) : null;
  if (!letzte || jetzt() - letzte > WARNUNG_SICHERUNG_TAGE * 24 * 3600 * 1000) {
    return '<p class="warnleiste">Sicherung seit mehreren Tagen fehlgeschlagen – bitte Verwalter informieren</p>';
  }
  return '';
}

function zeichnen() {
  app.innerHTML = ANSICHTEN[ansicht.name]();
  document.body.dataset.ansicht = ansicht.name;
}

// ---------------------------------------------------------------- Abläufe

function personGewaehlt(personId) {
  const sorten = L.aktiveSorten(zustand);
  if (sorten.length === 0) {
    meldung('Es ist keine Sorte eingerichtet.');
    return zurRuhe();
  }
  if (sorten.length === 1) return buchenUndZeigen(personId, sorten[0].id);
  zeige('sorte', { personId });
  zeitgeberSetzen(SORTE_TIMEOUT_MS, zurRuhe);
}

async function buchenUndZeigen(personId, sorteId) {
  const vorher = L.monatsListe(zustand)[0];
  const beleg = L.buchen(zustand, personId, sorteId, jetzt());
  await speichern();
  if (vorher && L.monatsListe(zustand)[0] !== vorher) dringendSichern();
  rueckgaengigBeleg = beleg;
  zeige('gebucht', { beleg });
  zeitgeberSetzen(RUECKGAENGIG_MS, zurRuhe);
}

async function rueckgaengigMachen() {
  if (!rueckgaengigBeleg) return zurRuhe();
  const saldoCent = L.rueckgaengig(zustand, rueckgaengigBeleg);
  rueckgaengigBeleg = null;
  await speichern();
  zeige('zurueckgenommen', { saldoCent });
  zeitgeberSetzen(2500, zurRuhe);
}

async function karteGelesen(uid) {
  const hash = await kartenHash(uid, geheim.salz);
  if (ansicht.name === 'zuordnen') {
    return aktion(async () => {
      const bisher = zustand.personen.find((p) => p.kartenHash === hash && p.id !== ansicht.personId);
      if (bisher && !(await frage(`Dieser Ausweis gehört bisher zu ${bisher.name}. Trotzdem umhängen?`, { ja: 'Umhängen' }))) return;
      L.karteZuordnen(zustand, ansicht.personId, hash, { uebernehmen: true });
      await verwaltungGeaendert();
      meldung('Ausweis zugeordnet.', 'ok');
      zeige('personDetail', { personId: ansicht.personId });
    });
  }
  // In der Verwaltung und bei der PIN-Eingabe werden Ausweise ignoriert.
  if (['verwaltung', 'personDetail', 'pin'].includes(ansicht.name)) return;
  const person = L.personZuKarte(zustand, hash);
  if (!person) {
    zeige('unbekannt');
    zeitgeberSetzen(HINWEIS_MS, zurRuhe);
    return;
  }
  personGewaehlt(person.id);
}

// ---------------------------------------------------------------- Verwaltung

function verwaltungOeffnen() {
  zeige('pin', { eingabe: '', ersteEingabe: null });
  zeitgeberSetzen(VERWALTUNG_TIMEOUT_MS, zurRuhe);
}

async function pinPruefen() {
  const eingabe = ansicht.eingabe;
  const e = zustand.einstellungen;
  if (pinGesperrtBis > Date.now()) return zeichnen();
  if (!e.pinHash) {
    if (eingabe.length < 4) return meldung('Die PIN braucht mindestens 4 Ziffern.');
    if (!ansicht.ersteEingabe) return zeige('pin', { eingabe: '', ersteEingabe: eingabe });
    if (ansicht.ersteEingabe !== eingabe) {
      meldung('Die PINs stimmen nicht überein.');
      return zeige('pin', { eingabe: '', ersteEingabe: null });
    }
    e.pinSalz = neuesSalz();
    e.pinHash = await pinHash(eingabe, e.pinSalz);
    await speichern();
    return zeige('verwaltung', { reiter: 'personen' });
  }
  if ((await pinHash(eingabe, e.pinSalz)) === e.pinHash) {
    pinFehlversuche = 0;
    return zeige('verwaltung', { reiter: 'personen' });
  }
  pinFehlversuche += 1;
  if (pinFehlversuche >= 3) pinGesperrtBis = Date.now() + 2 ** (pinFehlversuche - 3) * 30 * 1000;
  meldung('Falsche PIN.');
  zeige('pin', { eingabe: '' });
}

async function verwaltungGeaendert() {
  await speichern();
  dringendSichern();
}

function herunterladen(dateiname, inhalt, typ) {
  const url = URL.createObjectURL(new Blob([inhalt], { type: typ }));
  const a = Object.assign(document.createElement('a'), { href: url, download: dateiname });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function wiederherstellen(neuerZustand, salz) {
  zustand = neuerZustand;
  if (salz) geheim.salz = salz.trim();
  L.monatSicherstellen(zustand, jetzt());
  await speichern();
  await speicher.schreiben('geheim', geheim);
  meldung('Wiederhergestellt. Es gilt die Verwalter-PIN aus der Sicherung.', 'ok');
  zeige('verwaltung', { reiter: 'personen' });
}

// ---------------------------------------------------------------- Sicherung

function dringendSichern() {
  protokoll.dringend = true;
  protokollSpeichern();
  setTimeout(sicherungPruefen, 5000);
}

async function sichern() {
  if (sicherungLaeuft) return;
  sicherungLaeuft = true;
  protokoll.letzterVersuch = jetzt().toISOString();
  try {
    await nachGithubSichern({
      repo: zustand.einstellungen.repo,
      zweig: zustand.einstellungen.zweig || 'daten',
      token: geheim.token,
      dateien: sicherungsDateien(zustand, jetzt()),
    });
    protokoll.letzteErfolgreich = jetzt().toISOString();
    protokoll.letzterFehler = null;
    protokoll.dringend = false;
  } catch (fehler) {
    protokoll.letzterFehler = fehler instanceof L.KassenFehler ? fehler.message : `Netzwerk: ${fehler.message}`;
    throw fehler;
  } finally {
    sicherungLaeuft = false;
    await protokollSpeichern();
  }
}

async function sicherungPruefen() {
  // Monatswechsel auch ohne Buchung erkennen.
  if (L.monatSicherstellen(zustand, jetzt()).length) {
    await speichern();
    protokoll.dringend = true;
  }
  if (!zustand.einstellungen.repo || !geheim.token) return;
  if (!sicherungFaellig({ jetzt: jetzt(), ...protokoll })) return;
  try {
    await sichern();
  } catch { /* steht im Protokoll, Warnung erscheint nach 3 Tagen */ }
  if (ansicht.name === 'verwaltung' && ansicht.reiter === 'sicherung') zeichnen();
}

// ---------------------------------------------------------------- Ereignisse

const KLICKS = {
  ruhe: zurRuhe,
  namen: () => { zeige('namen', { buchstabe: null }); zeitgeberSetzen(LISTE_TIMEOUT_MS, zurRuhe); },
  buchstabe: (el) => { zeige('namen', { buchstabe: el.dataset.wert || null }); zeitgeberSetzen(LISTE_TIMEOUT_MS, zurRuhe); },
  person: (el) => personGewaehlt(el.dataset.id),
  buchen: (el) => buchenUndZeigen(ansicht.personId, el.dataset.id),
  rueckgaengig: rueckgaengigMachen,
  ziffer: (el) => { if (ansicht.eingabe.length < 8) { ansicht.eingabe += el.dataset.wert; zeichnen(); } },
  'ziffer-loeschen': () => { ansicht.eingabe = ansicht.eingabe.slice(0, -1); zeichnen(); },
  'pin-ok': pinPruefen,
  reiter: (el) => zeige('verwaltung', { reiter: el.dataset.wert }),
  'person-detail': (el) => zeige('personDetail', { personId: el.dataset.id }),
  guthaben: async (el) => {
    L.guthabenHinzufuegen(zustand, ansicht.personId, Number(el.dataset.wert), jetzt(), 'PayPal');
    await verwaltungGeaendert();
    meldung('Guthaben gebucht.', 'ok');
    zeichnen();
  },
  korrektur: async (el) => {
    L.strichKorrigieren(zustand, ansicht.personId, el.dataset.sorte, Number(el.dataset.wert), jetzt());
    await verwaltungGeaendert();
    zeichnen();
  },
  'karte-zuordnen': () => {
    if (!geheim.salz) throw new L.KassenFehler('Kein Geheimschlüssel vorhanden.');
    zeige('zuordnen', { personId: ansicht.personId });
  },
  'karte-loesen': async () => {
    L.karteLoesen(zustand, ansicht.personId);
    await verwaltungGeaendert();
    zeichnen();
  },
  deaktivieren: async () => {
    if (!(await frage('Person deaktivieren? Der Ausweis wird gelöst, das Konto bleibt bis zum Ausgleich sichtbar.', { ja: 'Deaktivieren' }))) return;
    L.personAktivSetzen(zustand, ansicht.personId, false);
    await verwaltungGeaendert();
    zeichnen();
  },
  aktivieren: async () => {
    L.personAktivSetzen(zustand, ansicht.personId, true);
    await verwaltungGeaendert();
    zeichnen();
  },
  loeschen: async () => {
    const p = L.personFinden(zustand, ansicht.personId);
    if (!(await frage(`${p.name} endgültig löschen? Das lässt sich nicht rückgängig machen.`, { ja: 'Löschen', gefahr: true }))) return;
    L.personLoeschen(zustand, p.id);
    await verwaltungGeaendert();
    zeige('verwaltung', { reiter: 'personen' });
  },
  'sorte-umschalten': async (el) => {
    const s = L.sorteFinden(zustand, el.dataset.id);
    L.sorteAktivSetzen(zustand, s.id, !s.aktiv);
    await verwaltungGeaendert();
    zeichnen();
  },
  csv: (el) => herunterladen(`kaffeekasse-${el.dataset.wert}.csv`, `﻿${L.monatAlsCsv(zustand, el.dataset.wert)}`, 'text/csv'),
  drucken: () => window.print(),
  'jetzt-sichern': async () => {
    const p = sichern();
    zeichnen();
    try {
      await p;
      meldung('Gesichert.', 'ok');
    } finally {
      zeichnen();
    }
  },
  'datei-sichern': () => {
    const datum = L.tagesSchluessel(jetzt());
    herunterladen(`kaffeekasse-stand-${datum}.json`, sicherungsDateien(zustand, jetzt())['stand.json'], 'application/json');
  },
  'salz-zeigen': () => zeige('verwaltung', { reiter: 'sicherung', salzZeigen: true }),
};

const FORMULARE = {
  'person-neu': async (f) => {
    L.personAnlegen(zustand, f.name.value);
    await verwaltungGeaendert();
    zeichnen();
  },
  import: async (f) => {
    const { neu, uebersprungen } = L.personenImportieren(zustand, f.liste.value);
    await verwaltungGeaendert();
    zeichnen();
    meldung(`${neu.length} eingelesen${uebersprungen.length ? `, ${uebersprungen.length} schon vorhanden` : ''}.`, 'ok');
  },
  guthaben: async (f) => {
    L.guthabenHinzufuegen(zustand, ansicht.personId, L.euroZuCent(f.betrag.value), jetzt(), f.notiz.value);
    await verwaltungGeaendert();
    meldung('Guthaben gebucht.', 'ok');
    zeichnen();
  },
  umbenennen: async (f) => {
    L.personUmbenennen(zustand, ansicht.personId, f.name.value);
    await verwaltungGeaendert();
    zeichnen();
  },
  'sorte-speichern': async (f) => {
    const preis = L.euroZuCent(f.preis.value);
    L.sorteUmbenennen(zustand, f.dataset.id, f.name.value);
    L.sortePreisAendern(zustand, f.dataset.id, preis);
    await verwaltungGeaendert();
    meldung('Sorte gespeichert.', 'ok');
    zeichnen();
  },
  'sorte-neu': async (f) => {
    L.sorteAnlegen(zustand, f.name.value, L.euroZuCent(f.preis.value));
    await verwaltungGeaendert();
    zeichnen();
  },
  github: async (f) => {
    zustand.einstellungen.repo = f.repo.value.trim();
    zustand.einstellungen.zweig = f.zweig.value.trim() || 'daten';
    if (f.token.value.trim()) geheim.token = f.token.value.trim();
    await speicher.schreiben('geheim', geheim);
    await speichern();
    meldung('Gespeichert.', 'ok');
    zeichnen();
  },
  wiederherstellen: async (f, absender) => {
    if (absender?.value !== 'github') return;
    if (!(await frage('Alle Daten auf diesem Tablet durch die Sicherung aus GitHub ersetzen?', { ja: 'Ersetzen', gefahr: true }))) return;
    const geladen = await vonGithubLaden({ repo: zustand.einstellungen.repo, zweig: zustand.einstellungen.zweig || 'daten', token: geheim.token });
    await wiederherstellen(geladen, f.salz.value);
  },
  paypal: async (f) => {
    zustand.einstellungen.paypalMe = f.paypal.value.trim().replace(/^.*paypal\.me\//i, '');
    await verwaltungGeaendert();
    meldung('Gespeichert.', 'ok');
  },
  'pin-aendern': async (f) => {
    if (!/^\d{4,8}$/.test(f.pin.value)) throw new L.KassenFehler('Die PIN braucht 4 bis 8 Ziffern.');
    zustand.einstellungen.pinSalz = neuesSalz();
    zustand.einstellungen.pinHash = await pinHash(f.pin.value, zustand.einstellungen.pinSalz);
    await verwaltungGeaendert();
    meldung('PIN geändert.', 'ok');
    f.reset();
  },
};

const WECHSEL = {
  monat: (el) => zeige('verwaltung', { reiter: 'monate', monat: el.value }),
  'datei-wiederherstellen': async (el) => {
    const datei = el.files?.[0];
    if (!datei) return;
    const geladen = zustandAusSicherung(await datei.text());
    if (!(await frage('Alle Daten auf diesem Tablet durch diese Datei ersetzen?', { ja: 'Ersetzen', gefahr: true }))) return;
    await wiederherstellen(geladen, el.form.salz.value);
  },
};

function aktivitaet() {
  document.body.classList.remove('gedimmt');
  clearTimeout(aktivitaet.dimmer);
  aktivitaet.dimmer = setTimeout(() => {
    if (ansicht.name === 'ruhe') document.body.classList.add('gedimmt');
  }, DIMMEN_MS);
  if (['verwaltung', 'personDetail', 'zuordnen', 'pin'].includes(ansicht.name)) {
    zeitgeberSetzen(VERWALTUNG_TIMEOUT_MS, zurRuhe);
  }
}

function ereignisseVerbinden() {
  app.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-aktion]');
    if (!el || el.disabled) return;
    const fn = KLICKS[el.dataset.aktion];
    if (fn) aktion(() => fn(el));
  });
  app.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const fn = FORMULARE[ev.target.dataset.formular];
    if (fn) aktion(() => fn(ev.target, ev.submitter));
  });
  // Suchfeld filtert Tabellenzeilen direkt, ohne neu zu zeichnen (Fokus bleibt).
  app.addEventListener('input', (ev) => {
    const ziel = ev.target.dataset.filter && document.getElementById(ev.target.dataset.filter);
    if (!ziel) return;
    const suche = ev.target.value.trim().toLocaleLowerCase('de');
    for (const zeile of ziel.tBodies[0].rows) {
      zeile.hidden = suche && !zeile.cells[0].textContent.toLocaleLowerCase('de').includes(suche);
    }
  });
  app.addEventListener('change', (ev) => {
    const fn = WECHSEL[ev.target.dataset.aktionWechsel];
    if (fn) aktion(() => fn(ev.target));
  });

  // Langer Druck aufs Logo öffnet die Verwaltung.
  let druck = null;
  app.addEventListener('pointerdown', (ev) => {
    if (!ev.target.closest('[data-lang="verwaltung"]')) return;
    druck = setTimeout(verwaltungOeffnen, 3000);
  });
  for (const typ of ['pointerup', 'pointerleave', 'pointercancel']) {
    app.addEventListener(typ, () => clearTimeout(druck));
  }
  app.addEventListener('contextmenu', (ev) => ev.preventDefault());

  const leser = new KartenLeser((uid) => aktion(() => karteGelesen(uid)));
  window.addEventListener('keydown', (ev) => {
    // In Eingabefeldern (Verwaltung) wird normal getippt, dort keine Kartenerkennung.
    const imFeld = ev.target.closest?.('input, textarea, select');
    if (!imFeld && leser.taste(ev.key, ev.timeStamp)) ev.preventDefault();
    aktivitaet();
  }, true);
  window.addEventListener('pointerdown', aktivitaet, true);
}

// ---------------------------------------------------------------- Testhilfe

/** Auf localhost: Ausweis simulieren und Demodaten laden, ohne Leser. */
function testhilfeEinblenden() {
  if (!['localhost', '127.0.0.1'].includes(location.hostname) || navigator.webdriver) return;
  const leiste = document.createElement('div');
  leiste.className = 'testhilfe';
  leiste.innerHTML = `<b>Test</b><input placeholder="Karten-UID" value="04A1B2C3D4"><button data-t="karte">Ausweis vorhalten</button>
    <button data-t="karte2">Fremder Ausweis</button><button data-t="demo">Demodaten</button>`;
  leiste.addEventListener('click', (ev) => {
    const t = ev.target.dataset.t;
    if (t === 'karte') aktion(() => karteGelesen(leiste.querySelector('input').value));
    if (t === 'karte2') aktion(() => karteGelesen(`FF${Date.now()}`));
    if (t === 'demo') {
      aktion(async () => {
        const { neu } = L.personenImportieren(zustand, ['Anna Beispiel', 'Bernd Muster', 'Carla Probe', 'Dieter Demo',
          'Emil Exempel', 'Frieda Fiktiv', 'Gustav Gedacht', 'Hanna Holz', 'Ida Irgendwer', 'Jonas Jedermann',
          'Karl Kunde', 'Lena Leer', 'Max Mustermann', 'Nora Nemo', 'Otto Ohne', 'Özlem Örnek'].join('\n'));
        await speichern();
        meldung(`${neu.length} erfundene Personen angelegt.`, 'ok');
        if (ansicht.name === 'ruhe') zeichnen();
      });
    }
  });
  leiste.addEventListener('keydown', (ev) => ev.stopPropagation(), true);
  document.body.append(leiste);
}

// ---------------------------------------------------------------- Start

async function start() {
  zustand = (await speicher.lesen('zustand')) ?? L.neuerZustand();
  geheim = (await speicher.lesen('geheim')) ?? { token: '', salz: neuesSalz() };
  protokoll = (await speicher.lesen('protokoll')) ?? { letzteErfolgreich: null, letzterVersuch: null, letzterFehler: null, dringend: false };
  L.monatSicherstellen(zustand, jetzt());
  await speichern();
  await speicher.schreiben('geheim', geheim);
  speicher.dauerhaftAnfordern();

  ereignisseVerbinden();
  testhilfeEinblenden();
  zurRuhe();
  aktivitaet();
  setInterval(sicherungPruefen, 60 * 1000);
  setTimeout(sicherungPruefen, 10 * 1000);

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  // Nachts neu laden, damit Updates ankommen (nur im Ruhezustand).
  setInterval(() => {
    if (jetzt().getHours() === 4 && ansicht.name === 'ruhe' && performance.now() > 3600 * 1000) location.reload();
  }, 15 * 60 * 1000);
}

start().catch((fehler) => {
  app.innerHTML = `<main class="unbekannt"><h1>Start fehlgeschlagen</h1><p>${esc(fehler.message)}</p></main>`;
});
