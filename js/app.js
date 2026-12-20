// Oberfläche der Kaffeekasse. Ein einziges Bild wird je nach Ansicht neu
// aufgebaut; Klicks laufen über data-aktion-Attribute.

import * as L from './logik.js';
import { KartenLeser, kartenHash, neuesSalz, pinHash } from './karte.js';
import { text as uebersetzt, SPRACHEN } from './sprache.js';
import { sicherungsDateien, nachGithubSichern, vonGithubLaden, zustandAusSicherung, sicherungFaellig, FremdeKasseFehler } from './sicherung.js';
import * as speicher from './speicher.js';

const RUECKGAENGIG_MS = 5000;
const SORTE_TIMEOUT_MS = 15000;
const LISTE_TIMEOUT_MS = 45000;
const HINWEIS_MS = 8000;
const VERWALTUNG_TIMEOUT_MS = 2 * 60 * 1000;
const DIMMEN_MS = 60 * 1000;
const WARNUNG_SICHERUNG_TAGE = 3;
const TOKEN_WARNUNG_TAGE = 30;       // Verwaltung erinnert so lange vor Ablauf
const TOKEN_WARNUNG_KASSE_TAGE = 7;  // Ruhebildschirm warnt so lange vor Ablauf
const KLICK_SPERRE_MS = 400;         // nach einem Ansichtswechsel: Doppeltipp ins Leere laufen lassen
const GLEICHE_KARTE_MS = 3000;       // dieselbe Karte so lange nicht erneut auswerten

// Uhr austauschbar, damit sich Monatswechsel im Browser prüfen lassen (?jetzt=2027-01-01T08:00).
const uhrVersatz = (() => {
  const p = new URLSearchParams(location.search).get('jetzt');
  return p ? new Date(p).getTime() - Date.now() : 0;
})();
const jetzt = () => new Date(Date.now() + uhrVersatz);

const app = document.getElementById('app');

let zustand;
let geheim;      // { token, salz }
let protokoll;   // { letzteErfolgreich, letzterVersuch, letzterFehler, dringend, fremdeKasse, pinFehlversuche, pinGesperrtBis }
let ansicht = { name: 'ruhe' };
let zeitgeber = null;
let rueckgaengigBeleg = null;
let sicherungLaeuft = false;
let beschaeftigt = false;   // eine Aktion läuft: weitere Tipps ignorieren (kein Doppelbuchen)
let ansichtSeit = 0;        // Zeitpunkt des letzten Ansichtswechsels
let letzteKarte = { hash: null, zeit: 0 };
let letzterKlick = { schluessel: null, zeit: 0 };
let rolle = null;     // nach der PIN: 'verwalter' oder 'vertreter'
let rolleName = '';   // Name der Vertretung
let sprache = 'de'; // Sprache der Kassen-Bildschirme; zurück auf Deutsch am Ruhebildschirm nach jedem Vorgang

/** Text der Kassen-Bildschirme in der aktuellen Sprache. */
const t = (schluessel, ...werte) => uebersetzt(sprache, schluessel, ...werte);

function spracheSetzen(neu) {
  sprache = SPRACHEN.includes(neu) ? neu : 'de';
  document.documentElement.lang = sprache;
}

/** Umschalter DE/EN; die aktive Sprache ist hervorgehoben. */
function sprachUmschalter() {
  return `<div class="sprachen" role="group" aria-label="${t('umschalter')}">${SPRACHEN.map((s) =>
    `<button data-aktion="sprache" data-wert="${s}" class="${s === sprache ? 'an' : ''}" aria-pressed="${s === sprache}" lang="${s}">${s.toUpperCase()}</button>`).join('')}</div>`;
}
const WIEDERHOLBAR = new Set(['ziffer', 'ziffer-loeschen']); // PIN-Ziffern dürfen sich wiederholen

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
  ansichtSeit = performance.now();
  app.dataset.ansichtSeit = Math.round(ansichtSeit); // für die Oberflächentests
  zeichnen();
}

function zurRuhe() {
  rueckgaengigBeleg = null;
  zeitgeberSetzen(0);
  spracheSetzen('de');
  rolle = null;
  rolleName = '';
  zeige('ruhe');
}

function meldung(text, art = 'fehler') {
  // Immer nur eine Meldung: die neue ersetzt die alte, statt sie zu überdecken.
  for (const alt of document.querySelectorAll('.meldung')) alt.remove();
  const el = document.createElement('div');
  el.className = `meldung ${art}`;
  el.textContent = text;
  document.body.append(el);
  setTimeout(() => el.remove(), 4000);
}

let audio = null;

/** Kurzer Ton (und Vibration, falls vorhanden): hell = gebucht, tief = geht nicht. */
function ton(art) {
  if (!zustand.einstellungen.ton) return;
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') audio.resume();
    const t0 = audio.currentTime;
    const noten = art === 'ok' ? [[880, 0], [1320, 0.09]] : [[330, 0], [247, 0.15]];
    for (const [frequenz, ab] of noten) {
      const osc = audio.createOscillator();
      const laut = audio.createGain();
      osc.type = 'sine';
      osc.frequency.value = frequenz;
      laut.gain.setValueAtTime(0.0001, t0 + ab);
      laut.gain.exponentialRampToValueAtTime(0.2, t0 + ab + 0.01);
      laut.gain.exponentialRampToValueAtTime(0.0001, t0 + ab + 0.16);
      osc.connect(laut).connect(audio.destination);
      osc.start(t0 + ab);
      osc.stop(t0 + ab + 0.18);
    }
    navigator.vibrate?.(art === 'ok' ? 30 : [60, 40, 60]);
  } catch {
    // ohne Ton weiter
  }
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

/**
 * Führt eine Aktion aus und fängt Fehler ab. Solange sie läuft, werden weitere
 * Aktionen verworfen: Ein Doppeltipp bucht nicht doppelt.
 */
async function aktion(fn) {
  if (beschaeftigt) return;
  beschaeftigt = true;
  try {
    await fn();
  } catch (fehler) {
    if (fehler instanceof L.KassenFehler) meldung(fehler.message);
    else {
      console.error(fehler);
      meldung(`Unerwarteter Fehler: ${fehler.message}`);
    }
  } finally {
    beschaeftigt = false;
  }
}

// ---------------------------------------------------------------- Ansichten

const ANSICHTEN = {
  ruhe() {
    const ohnePersonen = !namenslisteMoeglich();
    return `
      <main class="ruhe">
        <header class="kopf"><div class="logo" data-lang="verwaltung" aria-label="Kaffeekasse">${ICO.tasse}<span>Kaffeekasse</span></div>${sicherungsWarnung()}${sprachUmschalter()}</header>
        <section class="ruhe-mitte">
          <div class="karte-symbol" aria-hidden="true"><span></span></div>
          <h1>${t('ausweisVorhalten')}</h1>
          <p class="leise">${t('ausweisHinweis')}</p>
        </section>
        ${kioskHinweise()}
        ${!zustand.einstellungen.pinHash
    ? `<button class="gross" data-aktion="einrichten">${t('einrichten')}</button><p class="hinweis">${t('einrichtenHinweis')}</p>`
    : `<button class="gross zweit" data-aktion="namen" ${ohnePersonen ? 'disabled' : ''}>${t('ohneAusweis')}</button>
        ${ohnePersonen ? `<p class="hinweis">${t('nochNiemand')}</p>` : ''}`}
      </main>`;
  },

  namen() {
    const personen = L.aktivePersonen(zustand);
    const buchstaben = [...new Set(personen.map((p) => L.anfangsbuchstabe(p.name)))];
    const aktiv = ansicht.buchstabe && buchstaben.includes(ansicht.buchstabe) ? ansicht.buchstabe : null;
    const sichtbar = aktiv ? personen.filter((p) => L.anfangsbuchstabe(p.name) === aktiv) : personen;
    const gaeste = L.gaesteKonto(zustand);
    return `
      <main class="namen">
        <header class="leiste">
          <button class="zurueck" data-aktion="ruhe">${ICO.links} ${t('zurueck')}</button>
          <h2>${t('werBistDu')}</h2>
          ${sprachUmschalter()}
        </header>
        <nav class="buchstaben">
          <button class="alle ${aktiv ? '' : 'an'}" data-aktion="buchstabe" data-wert="">${t('alle')}</button>
          ${buchstaben.map((b) => `<button class="${b === aktiv ? 'an' : ''}" data-aktion="buchstabe" data-wert="${esc(b)}">${esc(b)}</button>`).join('')}
        </nav>
        <section class="namensgitter">
          ${gaeste && !aktiv ? `<button class="name gast" data-aktion="person" data-id="${gaeste.id}">${t('gastKachel')}</button>` : ''}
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
          <button class="zurueck" data-aktion="ruhe">${ICO.links} ${t('abbrechen')}</button>
          <h2>${person.gast ? t('kaffeeFuerGaeste') : t('hallo', esc(vorname(person.name)))}</h2>
          ${person.gast ? '' : `<span class="saldo ${saldoKlasse(person.saldoCent)}">${t('kontostand')} ${euro(person.saldoCent)}</span>`}
          ${sprachUmschalter()}
        </header>
        ${L.buchungGesperrt(zustand, person) ? `
        <section class="gesperrt-hinweis">
          <div class="haken warnung">${ICO.frage}</div>
          <h1>${t('gesperrtTitel')}</h1>
          <p>${t('gesperrt', euro(zustand.einstellungen.sperrGrenzeCent))}</p>
        </section>` : `
        <section class="sortengitter n${Math.min(sorten.length, 6)}">
          ${sorten.map((s) => `
            <button class="sortenknopf" data-aktion="buchen" data-id="${s.id}">
              <span class="sicon">${ICO.tasse}</span>
              <span class="sname">${esc(s.name)}</span>
              <span class="spreis">${euro(s.preisCent)}</span>
            </button>`).join('')}
        </section>`}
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
        <h1>${t('gebucht', esc(sorte.name))}</h1>
        <p class="betrag">${person.gast ? t('aufGaestekonto') : esc(person.name)} · ${euro(b.betragCent)}</p>
        ${person.gast ? '' : `<p class="saldo-gross ${saldoKlasse(person.saldoCent)}">${t('deinKontostand')} <strong>${euro(person.saldoCent)}</strong></p>`}
        ${L.unterWarnGrenze(zustand, person)
    ? `<p class="hinweis-warn">${t('bitteAusgleichen', euro(zustand.einstellungen.warnGrenzeCent))}</p>`
    : person.saldoCent < 0 && !person.gast ? `<p class="leise">${t('paypalHinweis')}</p>` : ''}
        <button class="gross zweit rueckgaengig" data-aktion="rueckgaengig">${ICO.zurueck} ${t('rueckgaengig')}</button>
        <p class="auto-zu">${t('schliesstNach', RUECKGAENGIG_MS / 1000)}</p>
        <div class="ablauf" style="--dauer:${RUECKGAENGIG_MS}ms"></div>
      </main>`;
  },

  zurueckgenommen() {
    return `
      <main class="gebucht zurueck-genommen">
        <div class="haken">${ICO.zurueck}</div>
        <h1>${t('zurueckgenommen')}</h1>
        <p class="saldo-gross ${saldoKlasse(ansicht.saldoCent)}">${t('deinKontostand')} <strong>${euro(ansicht.saldoCent)}</strong></p>
      </main>`;
  },

  unbekannt() {
    return `
      <main class="unbekannt">
        <div class="haken warnung">${ICO.frage}</div>
        <h1>${t('unbekannteKarte')}</h1>
        <p>${t('unbekannteKarteHinweis')}</p>
        <div class="knoepfe">
          <button class="gross" data-aktion="namen" ${namenslisteMoeglich() ? '' : 'disabled'}>${t('trotzdemBuchen')}</button>
          <button class="gross zweit" data-aktion="ruhe">${t('abbrechen')}</button>
        </div>
        <div class="ablauf" style="--dauer:${HINWEIS_MS}ms"></div>
      </main>`;
  },

  pin() {
    const neu = !zustand.einstellungen.pinHash;
    const titel = neu ? (ansicht.ersteEingabe ? 'PIN wiederholen' : 'Neue Verwalter-PIN festlegen') : 'Verwalter-PIN';
    const gesperrt = (protokoll.pinGesperrtBis ?? 0) > Date.now();
    return `
      <main class="pin">
        <header class="leiste">
          <button class="zurueck" data-aktion="ruhe">${ICO.links} Abbrechen</button>
          <h2>${titel}</h2>
        </header>
        <div class="pin-anzeige" aria-label="${ansicht.eingabe.length} Ziffern">${Array.from({ length: Math.max(4, ansicht.eingabe.length) }, (_, i) => `<i class="${i < ansicht.eingabe.length ? 'voll' : ''}"></i>`).join('')}</div>
        ${neu ? '<p class="leise">4 bis 8 Ziffern</p>' : ''}
        ${gesperrt ? `<p class="hinweis">Zu viele Fehlversuche. Bitte ${Math.ceil((protokoll.pinGesperrtBis - Date.now()) / 1000)} Sekunden warten.</p>` : ''}
        <section class="ziffern">
          ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((z) => `<button data-aktion="ziffer" data-wert="${z}">${z}</button>`).join('')}
          <button data-aktion="ziffer-loeschen">⌫</button>
          <button data-aktion="ziffer" data-wert="0">0</button>
          <button class="ok" data-aktion="pin-ok">OK</button>
        </section>
      </main>`;
  },

  verwaltung() {
    const reiter = erlaubteReiter();
    const aktiv = reiter.some(([k]) => k === ansicht.reiter) ? ansicht.reiter : 'uebersicht';
    return `
      <main class="verwaltung">
        <header class="leiste">
          <h2>${rolle === 'vertreter' ? `Vertretung <span class="marke">${esc(rolleName)}</span>` : 'Verwaltung'}</h2>
          <nav class="reiter">
            ${reiter.map(([k, t]) => `<button class="${k === aktiv ? 'an' : ''}" data-aktion="reiter" data-wert="${k}">${t}</button>`).join('')}
          </nav>
          <button class="zurueck" data-aktion="ruhe">Schließen ✕</button>
        </header>
        <section class="inhalt">${tokenHinweis()}${REITER[aktiv]()}</section>
      </main>`;
  },

  einrichtung() {
    const schritte = ['Namensliste', 'Sorten und Preise', 'PayPal', 'Sicherung', 'Fertig'];
    const n = Math.min(Math.max(ansicht.schritt ?? 1, 1), schritte.length);
    const e = zustand.einstellungen;
    const weiter = (text = 'Weiter') => `<button class="gross" data-aktion="schritt" data-wert="${n + 1}">${text}</button>`;
    const inhalt = {
      1: `<h3>Wer trinkt mit?</h3>
          <p class="leise">Die bisherige Strichliste einfügen: ein Name pro Zeile, „Vorname Nachname“ wie in der Mailadresse. Ausweise ordnest du danach zu (Verwaltung → Personen → Name).</p>
          <form data-formular="import">
            <textarea name="liste" rows="7" placeholder="Anna Schmidt&#10;Ben Müller&#10;…"></textarea>
            <button class="knopf haupt">Einlesen</button>
          </form>
          <p>${zustand.personen.filter((p) => !p.gast).length} Personen angelegt.
          ${L.gaesteKonto(zustand) ? ' Gästekonto vorhanden.' : ' <button class="knopf" data-aktion="gaeste-anlegen">Gästekonto anlegen</button> (für Besuch, optional)'}</p>`,
      2: `<h3>Sorten und Preise</h3>
          <p class="leise">Später jederzeit unter Verwaltung → Sorten änderbar.</p>
          ${zustand.sorten.map((s) => `
          <form class="reihe" data-formular="sorte-speichern" data-id="${s.id}">
            <input name="name" value="${esc(s.name)}" required aria-label="Name">
            <input name="preis" inputmode="decimal" value="${centEingabe(s.preisCent)}" required class="kurz" aria-label="Preis in Euro"><span>€</span>
            <button class="knopf">Speichern</button>
          </form>`).join('')}`,
      3: `<h3>PayPal für die Monatsmail</h3>
          <p class="leise">Der Name hinter paypal.me/. Die Mail enthält dann einen Link mit dem offenen Betrag.</p>
          <form class="reihe" data-formular="paypal">
            <span>paypal.me/</span><input name="paypal" value="${esc(e.paypalMe)}" autocapitalize="off">
            <button class="knopf">Speichern</button>
          </form>`,
      4: `<h3>Nächtliche Sicherung</h3>
          <p class="leise">Braucht das private GitHub-Repo und ein Token (Anleitung im README, Abschnitt 2). Kann auch später unter Verwaltung → Sicherung eingerichtet werden.</p>
          <form data-formular="github">
            <label>Privates Repo (besitzer/name)<input name="repo" value="${esc(e.repo)}" placeholder="konto/kaffeekasse-daten" autocapitalize="off"></label>
            <input type="hidden" name="zweig" value="${esc(e.zweig || 'daten')}">
            <label>Token<input name="token" type="password" placeholder="${geheim.token ? 'gesetzt – leer lassen zum Behalten' : 'github_pat_…'}" autocomplete="off"></label>
            <label>Token gültig bis<input name="tokenAblauf" type="date" value="${esc(e.tokenAblauf ?? '')}"></label>
            <button class="knopf">Speichern</button>
          </form>`,
      5: `<h3>Fertig eingerichtet</h3>
          <ul class="haken-liste">
            <li class="${zustand.personen.some((p) => !p.gast) ? 'ja' : ''}">Namensliste</li>
            <li class="ja">Sorten und Preise</li>
            <li class="${e.paypalMe ? 'ja' : ''}">PayPal</li>
            <li class="${e.repo && geheim.token ? 'ja' : ''}">Sicherung</li>
          </ul>
          <p class="leise">Als Nächstes: Ausweise zuordnen (Personen → Name → Ausweis zuordnen), den Geheimschlüssel unter Sicherung im Passwortsafe ablegen und unter Maschine Bohnen, Milch und Pflegetermine eintragen. Die Verwaltung öffnet sich später mit langem Druck auf das Logo.</p>`,
    }[n];
    return `
      <main class="verwaltung einrichtung">
        <header class="leiste">
          <h2>Einrichtung</h2>
          <ol class="schritte">${schritte.map((name, i) => `<li class="${i + 1 === n ? 'an' : i + 1 < n ? 'fertig' : ''}">${name}</li>`).join('')}</ol>
          <button class="zurueck" data-aktion="einrichtung-fertig">Überspringen</button>
        </header>
        <section class="inhalt"><div class="kasten assistent">${inhalt}</div></section>
        <footer class="reihe assistent-fuss">
          ${n > 1 ? `<button class="gross zweit" data-aktion="schritt" data-wert="${n - 1}">Zurück</button>` : '<span></span>'}
          ${n < schritte.length ? `<span class="leise">Schritt ${n} von ${schritte.length}</span>${weiter(n === 4 ? 'Weiter (oder später)' : 'Weiter')}` : '<button class="gross" data-aktion="einrichtung-fertig">Zur Verwaltung</button>'}
        </footer>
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
          <h2>${esc(p.name)}${p.gast ? ' <span class="marke">Gästekonto</span>' : ''}${p.aktiv ? '' : ' <span class="marke">deaktiviert</span>'}</h2>
          <span class="saldo ${saldoKlasse(p.saldoCent)}">Kontostand ${euro(p.saldoCent)}</span>
        </header>
        <section class="inhalt spalten">
          <div class="kasten">
            <h3>Guthaben hinzufügen</h3>
            <p class="leise">${p.gast ? 'Gästekonto: bekommt keine Mail und zählt nicht zu den Schulden. Ausgleichen, wenn z. B. die Abteilung die Gästekaffees bezahlt.' : 'Z. B. nach Eingang einer PayPal-Zahlung. Negativ für Auszahlung oder Korrektur.'}</p>
            ${p.saldoCent < 0 ? `<button class="knopf haupt" data-aktion="guthaben" data-wert="${-p.saldoCent}">Schulden ausgleichen (${euro(-p.saldoCent)})</button>` : ''}
            <div class="reihe">
              ${[500, 1000, 2000].map((c) => `<button class="knopf" data-aktion="guthaben" data-wert="${c}">+ ${euro(c)}</button>`).join('')}
            </div>
            <form class="reihe gestapelt" data-formular="guthaben">
              <input name="betrag" inputmode="decimal" placeholder="Betrag, z. B. 7,50" required>
              <input name="notiz" placeholder="Notiz (optional)" maxlength="100">
              <button class="knopf haupt">Guthaben buchen</button>
            </form>
            ${zahlungen.length ? `<h4>Letzte Eingänge</h4><table class="tabelle eingaenge">${zahlungen.map((z) => `<tr><td>${esc(z.datum.split('-').reverse().join('.'))}</td><td class="zahl">${euro(z.betragCent, { vorzeichen: true })}</td><td class="leise">${esc(z.notiz)}</td><td class="zahl"><button class="knopf" data-aktion="storno" data-id="${z.id}">Stornieren</button></td></tr>`).join('')}</table>` : ''}
          </div>
          <div class="kasten">
            ${p.gast ? '' : `<h3>Ausweis</h3>
            ${p.kartenHash ? '<p>Ein Ausweis ist zugeordnet.</p>' : '<p class="leise">Kein Ausweis zugeordnet.</p>'}
            <div class="reihe">
              ${p.aktiv ? `<button class="knopf haupt" data-aktion="karte-zuordnen">${p.kartenHash ? 'Anderen Ausweis zuordnen' : 'Ausweis zuordnen'}</button>` : ''}
              ${p.kartenHash ? '<button class="knopf" data-aktion="karte-loesen">Zuordnung lösen (verloren)</button>' : ''}
            </div>`}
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
            ${p.gast ? '' : `<label class="sprachwahl">Sprache an der Kasse und in der Monatsmail
              <select data-aktion-wechsel="person-sprache">
                <option value="de" ${p.sprache !== 'en' ? 'selected' : ''}>Deutsch</option>
                <option value="en" ${p.sprache === 'en' ? 'selected' : ''}>English</option>
              </select></label>`}
            <div class="reihe">
              ${p.aktiv
                ? '<button class="knopf" data-aktion="deaktivieren">Austritt: deaktivieren</button>'
                : '<button class="knopf" data-aktion="aktivieren">Wieder aktivieren</button>'}
              ${rolle === 'verwalter' ? '<button class="knopf gefahr" data-aktion="loeschen">Endgültig löschen</button>' : ''}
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

const ALLE_REITER = [
  ['uebersicht', 'Übersicht'], ['personen', 'Personen'], ['sorten', 'Sorten'], ['maschine', 'Maschine'],
  ['monate', 'Monate'], ['sicherung', 'Sicherung'], ['einstellungen', 'Einstellungen'],
];
const VERTRETER_REITER = new Set(['uebersicht', 'personen', 'maschine', 'monate']);

// Was nur der Verwalter darf; geprüft bei jeder Aktion, nicht nur ausgeblendet.
const NUR_VERWALTER = new Set([
  'loeschen', 'punkt', 'ueberschreiben', 'sorte-umschalten', 'salz-zeigen', 'vertreter-entfernen', 'datei-sichern', 'jetzt-sichern',
  'sorte-speichern', 'sorte-neu', 'github', 'salz', 'wiederherstellen', 'paypal', 'pin-aendern', 'grenzen', 'vertreter-neu',
  'datei-wiederherstellen', 'ton',
]);

function erlaubt(schluessel, el) {
  if (rolle === 'verwalter' || !rolle) return true;
  if (schluessel === 'reiter') return VERTRETER_REITER.has(el.dataset.wert);
  return !NUR_VERWALTER.has(schluessel);
}

function nichtErlaubt() {
  meldung('Das darf nur der Verwalter.');
}

function erlaubteReiter() {
  return ALLE_REITER.filter(([k]) => rolle === 'verwalter' || VERTRETER_REITER.has(k));
}

// Farben je Sorte im Diagramm, in fester Reihenfolge der Sorten (geprüft auf
// Farbfehlsichtigkeit); ab der vierten Sorte zusammengefasst als „Andere“.
const SORTEN_FARBEN = ['#1f5fae', '#6fa8e8', '#c8743a'];
const ANDERE_FARBE = '#8a94a3';

function kurzMonat(monat) {
  return `${L.monatsName(monat).slice(0, 3)} ${monat.slice(2, 4)}`;
}

/** Gestapelte Säulen: Tassen je Monat und Sorte, dazu Legende und Tabelle. */
function tassenDiagramm(k) {
  if (!k.monate.length) return '<p class="leise">Noch keine Buchungen.</p>';
  const reihen = zustand.sorten.slice(0, SORTEN_FARBEN.length).map((s, i) => ({ id: s.id, name: s.name, farbe: SORTEN_FARBEN[i] }));
  const ids = new Set(reihen.map((r) => r.id));
  const andere = (m) => Object.entries(m.proSorte).filter(([id]) => !ids.has(id)).reduce((a, [, n]) => a + n, 0);
  if (k.monate.some((m) => andere(m) > 0)) reihen.push({ id: null, name: 'Andere', farbe: ANDERE_FARBE });
  const wert = (m, r) => (r.id ? m.proSorte[r.id] ?? 0 : andere(m));
  const max = Math.max(1, ...k.monate.map((m) => m.anzahl));
  return `
    <div class="legende">${reihen.map((r) => `<span><i style="background:${r.farbe}"></i>${esc(r.name)}</span>`).join('')}</div>
    <div class="saeulen" role="img" aria-label="Tassen je Monat, Werte in der Tabelle darunter">
      ${k.monate.map((m) => {
        const tipp = `${m.name}${m.laufend ? ' (laufend)' : ''}: ${reihen.map((r) => `${r.name} ${wert(m, r)}`).join(', ')}, zusammen ${m.anzahl}`;
        return `<div class="saeule ${m.laufend ? 'laufend' : ''}" title="${esc(tipp)}">
          <span class="saeule-zahl">${m.anzahl}</span>
          <div class="saeule-stapel" style="height:${(m.anzahl / max) * 100}%">
            ${reihen.slice().reverse().filter((r) => wert(m, r)).map((r) => `<span style="flex:${wert(m, r)};background:${r.farbe}"></span>`).join('')}
          </div>
          <span class="saeule-monat">${esc(kurzMonat(m.monat))}</span>
        </div>`;
      }).join('')}
    </div>
    <details class="tabellenansicht"><summary>Als Tabelle</summary>
      <table class="tabelle"><thead><tr><th>Monat</th>${reihen.map((r) => `<th class="zahl">${esc(r.name)}</th>`).join('')}<th class="zahl">Tassen</th><th class="zahl">Umsatz</th></tr></thead>
      <tbody>${k.monate.slice().reverse().map((m) => `<tr><td>${esc(m.name)}</td>${reihen.map((r) => `<td class="zahl">${wert(m, r)}</td>`).join('')}<td class="zahl">${m.anzahl}</td><td class="zahl">${euro(m.betragCent)}</td></tr>`).join('')}</tbody></table>
    </details>`;
}

/** Was zu tun ist: Grundlage für die Übersicht. */
function zuTun(k) {
  const punkte = [];
  const e = zustand.einstellungen;
  for (const a of L.pflegeStand(zustand, jetzt())) {
    if (a.faellig) punkte.push(`<b>${esc(a.name)}</b> ist fällig${a.inTagen < 0 ? ` (seit ${-a.inTagen} Tagen)` : ''}. <button class="knopf" data-aktion="pflege-erledigt" data-id="${a.id}">Erledigt</button>`);
    if (!a.bekannt) punkte.push(`${esc(a.name)}: Datum der letzten Durchführung unter <b>Maschine</b> eintragen, dann erinnert die Kasse rechtzeitig.`);
  }
  for (const v of L.vorratsLage(zustand, jetzt())) if (v.niedrig) punkte.push(`<b>${esc(v.name)}</b> fast leer: noch ${menge(v.bestand, v.einheit)}.`);
  if (k.gesperrt.length) punkte.push(`${k.gesperrt.length} ${k.gesperrt.length === 1 ? 'Person ist' : 'Personen sind'} gesperrt: ${k.gesperrt.map((p) => esc(p.name)).join(', ')}.`);
  if (k.ueberWarnGrenze.length) {
    punkte.push(`${k.ueberWarnGrenze.length} ${k.ueberWarnGrenze.length === 1 ? 'Person liegt' : 'Personen liegen'} unter ${euro(e.warnGrenzeCent)}: ${k.ueberWarnGrenze.slice(0, 5).map((p) => `${esc(p.name)} ${euro(p.saldoCent)}`).join(', ')}${k.ueberWarnGrenze.length > 5 ? ' …' : ''}.`);
  }
  if (k.ohneAusweis) punkte.push(`${k.ohneAusweis} ${k.ohneAusweis === 1 ? 'Person hat' : 'Personen haben'} noch keinen Ausweis zugeordnet.`);
  if (rolle === 'verwalter' && (!e.repo || !geheim.token)) punkte.push('Sicherung ist nicht eingerichtet (Reiter <b>Sicherung</b>).');
  if (rolle === 'verwalter' && !e.paypalMe) punkte.push('PayPal-Name fehlt für die Monatsmail (Reiter <b>Einstellungen</b>).');
  return punkte;
}

function menge(wert, einheit) {
  if (wert === null) return '–';
  const gross = wert >= 1000;
  const zahl = gross ? (wert / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 }) : String(wert);
  return `${zahl} ${gross ? (einheit === 'g' ? 'kg' : 'l') : einheit}`;
}

const REITER = {
  uebersicht() {
    const k = L.kennzahlen(zustand, jetzt());
    const aktuell = k.monate.find((m) => m.laufend);
    const punkte = zuTun(k);
    const einkauf = L.einkaufsliste(zustand, jetzt());
    const trend = k.trendProzent === null ? '' : `<span class="trend ${k.trendProzent >= 0 ? 'hoch' : 'runter'}">${k.trendProzent >= 0 ? '▲' : '▼'} ${Math.abs(k.trendProzent)} % je Tag ggü. Vormonat</span>`;
    return `
      <div class="kacheln">
        <div class="kachel"><span>Offene Schulden</span><b class="${k.schuldenCent ? 'minus' : ''}">${euro(k.schuldenCent)}</b></div>
        <div class="kachel"><span>Guthaben gesamt</span><b>${euro(k.guthabenCent)}</b></div>
        <div class="kachel"><span>Tassen ${esc(L.monatsName(L.monatsSchluessel(jetzt())))}</span><b>${aktuell?.anzahl ?? 0}</b>${trend}</div>
        ${k.gaesteCent === null ? '' : `<div class="kachel"><span>Gäste (Kaffee bewirtet)</span><b>${euro(k.gaesteCent)}</b></div>`}
      </div>
      <div class="spalten zwei">
        <div class="kasten">
          <h3>Zu tun</h3>
          ${punkte.length ? `<ul class="zutun">${punkte.map((x) => `<li>${x}</li>`).join('')}</ul>` : '<p class="leise">Alles erledigt.</p>'}
          ${einkauf.length ? `<h3>Einkaufsliste</h3><ul class="zutun">${einkauf.map((x) => `<li>${esc(x.name)}: ${x.packungen} × ${menge(x.packung, x.einheit)}</li>`).join('')}</ul>
            <p class="leise">Reicht etwa 30 Tage, geschätzt aus dem Verbrauch der letzten Wochen.</p>` : ''}
        </div>
        <div class="kasten">
          <h3>Tassen je Monat</h3>
          ${tassenDiagramm(k)}
        </div>
      </div>`;
  },

  maschine() {
    const vorrat = L.vorratsLage(zustand, jetzt());
    const pflege = L.pflegeStand(zustand, jetzt());
    return `
      <div class="spalten">
        ${vorrat.map((v) => `
        <div class="kasten">
          <h3>${esc(v.name)}</h3>
          <p class="gross-zahl ${v.niedrig ? 'minus' : ''}">${v.verfolgt ? menge(v.bestand, v.einheit) : 'nicht erfasst'}</p>
          <p class="leise">${v.verfolgt
    ? (v.reichweiteTage === null ? 'Reichweite: noch kein Verbrauch.'
      : v.reichweiteTage < 1 ? 'Reicht weniger als einen Tag.'
        : `Reicht noch etwa ${v.reichweiteTage} ${v.reichweiteTage === 1 ? 'Tag' : 'Tage'}.`)
    : 'Nach dem Einkauf die Menge eintragen; jede Tasse zieht dann ihren geschätzten Verbrauch ab.'}</p>
          <form class="reihe" data-formular="vorrat-auffuellen" data-art="${v.art}">
            <input name="menge" inputmode="numeric" pattern="[0-9]+" placeholder="${v.packung}" required class="kurz" aria-label="Menge in ${v.einheit}"><span>${v.einheit}</span>
            <button class="knopf haupt">Aufgefüllt</button>
          </form>
          <form class="reihe" data-formular="vorrat-setzen" data-art="${v.art}">
            <input name="menge" inputmode="numeric" pattern="[0-9]*" placeholder="gezählt" class="kurz" aria-label="Bestand in ${v.einheit}"><span>${v.einheit}</span>
            <button class="knopf">Bestand setzen</button>
          </form>
          <form class="reihe" data-formular="vorrat-einstellen" data-art="${v.art}">
            <label>Hinweis unter<input name="warn" inputmode="numeric" pattern="[0-9]+" value="${v.warnUnter}" class="kurz"></label>
            <label>Packung<input name="packung" inputmode="numeric" pattern="[0-9]+" value="${v.packung}" class="kurz"></label>
            <button class="knopf">Speichern</button>
          </form>
        </div>`).join('')}
        <div class="kasten breit">
          <h3>Pflege</h3>
          ${pflege.map((a) => `
          <form class="pflege" data-formular="pflege" data-id="${a.id}">
            <div class="reihe"><b>${esc(a.name)}</b>
              <span class="marke ${a.faellig ? 'warn' : ''}">${!a.bekannt ? 'Datum fehlt' : a.faellig ? 'fällig' : `in ${a.inTagen} Tagen`}</span></div>
            <div class="reihe">
              <label>alle<input name="tage" inputmode="numeric" pattern="[0-9]+" value="${a.alleTage}" class="kurz"> Tage</label>
              <label>zuletzt<input name="zuletzt" type="date" value="${a.zuletzt ?? ''}"></label>
              <button class="knopf">Speichern</button>
              <button type="button" class="knopf haupt" data-aktion="pflege-erledigt" data-id="${a.id}">Heute erledigt</button>
            </div>
          </form>`).join('')}
          <p class="leise">Ist etwas fällig, zeigt die Kasse es auf dem Ruhebildschirm; wer es erledigt, tippt darauf.</p>
        </div>
        <div class="kasten">
          <h3>Verbrauch je Tasse</h3>
          <p class="leise">Schätzwerte für Vorrat und Einkaufsliste.</p>
          ${zustand.sorten.map((s) => `
            <form class="reihe verbrauch" data-formular="verbrauch" data-id="${s.id}">
              <b class="breit">${esc(s.name)}</b>
              <label>Bohnen<span class="reihe"><input name="bohnen" inputmode="numeric" pattern="[0-9]+" value="${s.verbrauch?.bohnen ?? 0}" class="kurz"> g</span></label>
              <label>Milch<span class="reihe"><input name="milch" inputmode="numeric" pattern="[0-9]+" value="${s.verbrauch?.milch ?? 0}" class="kurz"> ml</span></label>
              <button class="knopf">Speichern</button>
            </form>`).join('')}
        </div>
      </div>`;
  },

  personen() {
    const alle = [...zustand.personen].sort((a, b) => a.name.localeCompare(b.name, 'de', { sensitivity: 'base' }));
    const schulden = L.schuldner(zustand).reduce((s, p) => s + p.saldoCent, 0);
    const gaeste = L.gaesteKonto(zustand);
    return `
      <div class="spalten">
        <div class="kasten breit">
          <h3>${alle.filter((p) => !p.gast).length} Personen <span class="leise">· offene Schulden ${euro(-schulden)}${gaeste ? ` · Gäste ${euro(-gaeste.saldoCent)}` : ''}</span></h3>
          <input type="search" class="suche" data-filter="personen" placeholder="Suchen …" autocomplete="off">
          <table class="tabelle klickbar" id="personen">
            <thead><tr><th>Name</th><th>Ausweis</th><th class="zahl">Kontostand</th><th></th></tr></thead>
            <tbody>
              ${alle.map((p) => `
                <tr data-aktion="person-detail" data-id="${p.id}" class="${p.aktiv ? '' : 'inaktiv'}">
                  <td>${esc(p.name)}${p.gast ? ' <span class="marke">Gäste</span>' : ''}${p.aktiv ? '' : ' <span class="marke">deaktiviert</span>'}</td>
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
          ${gaeste ? '' : `<h3>Gästekonto</h3>
          <p class="leise">Für Kaffee, den Besuch trinkt. Steht in der Namensliste ganz vorn, bekommt keine Mail und zählt nicht zu den Schulden.</p>
          <button class="knopf" data-aktion="gaeste-anlegen">Gästekonto anlegen</button>`}
          <h3>Kontenliste</h3>
          <p class="leise">Alle Kontostände als CSV, z. B. für eine Kassenprüfung.</p>
          <button class="knopf" data-aktion="konten-csv">Kontenliste herunterladen</button>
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
          ${p.fremdeKasse ? '<p class="leise">Die automatische Sicherung ist angehalten, bis du wiederherstellst oder bewusst überschreibst.</p><button class="knopf gefahr" data-aktion="ueberschreiben">Sicherung im Repo überschreiben …</button>' : ''}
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
            <label>Token gültig bis (für die Erinnerung)<input name="tokenAblauf" type="date" value="${esc(e.tokenAblauf ?? '')}"></label>
            <button class="knopf">Speichern</button>
          </form>
        </div>
        <div class="kasten">
          <h3>Geheimschlüssel für Ausweise</h3>
          <p class="leise">Ausweise werden nur als Hash mit diesem Schlüssel gespeichert. Für eine Wiederherstellung auf einem neuen Tablet wird er gebraucht, sonst müssen alle Ausweise neu zugeordnet werden. Bitte im Passwortsafe aufbewahren.</p>
          ${ansicht.salzZeigen ? `<p class="geheimnis">${esc(geheim.salz)}</p>
          <form class="reihe" data-formular="salz">
            <input name="salz" placeholder="Schlüssel aus dem Passwortsafe" autocomplete="off" autocapitalize="off" pattern="[0-9a-f]{32}" required>
            <button class="knopf">Übernehmen</button>
          </form>` : '<button class="knopf" data-aktion="salz-zeigen">Anzeigen / eintragen</button>'}
          <h3>Wiederherstellungspunkte</h3>
          <p class="leise">Stand am Anfang der letzten Monate, z. B. nach einem Bedienfehler. Wird mit gesichert.</p>
          ${L.wiederherstellungspunkte(zustand).map((m) => `<div class="reihe"><span>Anfang ${esc(L.monatsName(m))}</span><button class="knopf gefahr" data-aktion="punkt" data-wert="${m}">Zurücksetzen …</button></div>`).join('') || '<p class="leise">Noch keiner, der erste entsteht beim nächsten Monatswechsel.</p>'}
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
          <h3>Kontostand: Hinweis und Sperre</h3>
          <p class="leise">Unter der Hinweisgrenze sieht die Person nach dem Buchen „bitte bald ausgleichen“. Ab der Sperrgrenze ist Buchen gesperrt, bis ausgeglichen ist. Leer = aus. Das Gästekonto ist ausgenommen.</p>
          <form data-formular="grenzen">
            <div class="reihe">
              <label>Hinweis unter<span class="reihe"><input name="warn" inputmode="decimal" value="${e.warnGrenzeCent === null ? '' : centEingabe(-e.warnGrenzeCent)}" class="kurz" placeholder="aus"> € Schulden</span></label>
              <label>Sperre ab<span class="reihe"><input name="sperre" inputmode="decimal" value="${e.sperrGrenzeCent === null ? '' : centEingabe(-e.sperrGrenzeCent)}" class="kurz" placeholder="aus"> € Schulden</span></label>
            </div>
            <button class="knopf">Speichern</button>
          </form>
        </div>
        <div class="kasten">
          <h3>Ton beim Buchen</h3>
          <label class="schalter"><input type="checkbox" data-aktion-wechsel="ton" ${e.ton ? 'checked' : ''}> Kurzer Ton als Bestätigung (und bei Fehlern ein tiefer Ton)</label>
        </div>
        <div class="kasten">
          <h3>Vertretung</h3>
          <p class="leise">Eigene PIN für die Urlaubsvertretung. Darf Guthaben buchen, Ausweise zuordnen, Personen anlegen und die Maschine pflegen, aber keine Preise, Sicherung oder Einstellungen ändern und niemanden endgültig löschen.</p>
          ${e.vertreter.length ? `<ul class="liste">${e.vertreter.map((v) => `<li class="reihe"><span class="breit">${esc(v.name)}</span><button class="knopf" data-aktion="vertreter-entfernen" data-id="${v.id}">Entfernen</button></li>`).join('')}</ul>` : ''}
          <form class="reihe" data-formular="vertreter-neu">
            <input name="name" placeholder="Name" required maxlength="60">
            <input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4,8}" placeholder="PIN (4–8 Ziffern)" required>
            <button class="knopf">Anlegen</button>
          </form>
        </div>
        <div class="kasten">
          <h3>Über</h3>
          <p class="leise">Kaffeekasse ${esc(document.documentElement.dataset.version ?? '')}. Gespeichert werden nur Namen, Anzahl je Sorte und Monat, Kontostände und Eingänge mit Datum. Keine Uhrzeiten.</p>
        </div>
      </div>`;
  },
};

/** Tage bis zum Ablauf des Tokens (negativ = abgelaufen), null = unbekannt. */
function tokenRestTage() {
  const ablauf = zustand.einstellungen.tokenAblauf;
  if (!ablauf || !geheim.token) return null;
  const heute = new Date(L.tagesSchluessel(jetzt()));
  return Math.round((new Date(ablauf) - heute) / (24 * 3600 * 1000));
}

function tokenHinweis() {
  const tage = tokenRestTage();
  if (tage === null || tage > TOKEN_WARNUNG_TAGE) return '';
  const text = tage < 0 ? 'ist abgelaufen' : tage === 0 ? 'läuft heute ab' : `läuft in ${tage} Tagen ab`;
  return `<p class="hinweisleiste">Das GitHub-Token für die Sicherung ${text}. Neues Token anlegen und unter <b>Sicherung</b> eintragen.</p>`;
}

/** Betrag für ein Eingabefeld: 1000 → "10,00". */
function centEingabe(cent) {
  return (cent / 100).toFixed(2).replace('.', ',');
}

/** Hinweise für alle am Ruhebildschirm: fällige Pflege (antippbar) und knapper Vorrat. */
function kioskHinweise() {
  if (!zustand.einstellungen.pinHash) return '';
  const pflege = L.pflegeStand(zustand, jetzt()).filter((a) => a.faellig);
  const knapp = L.vorratsLage(zustand, jetzt()).filter((v) => v.niedrig);
  if (!pflege.length && !knapp.length) return '';
  return `<div class="kiosk-hinweise">
    ${pflege.map((a) => `<button class="hinweis-knopf" data-aktion="pflege-kiosk" data-id="${a.id}">${t('pflegeFaellig', t(`pflege_${a.id}`))} · <b>${t('erledigt')}?</b></button>`).join('')}
    ${knapp.map((v) => `<span class="hinweis-knopf still">${t('knapp', t(`vorrat_${v.art}`))}</span>`).join('')}
  </div>`;
}

/** „Ohne Ausweis buchen“ geht nur, wenn jemand in der Namensliste steht. */
function namenslisteMoeglich() {
  return L.aktivePersonen(zustand).length > 0 || Boolean(L.gaesteKonto(zustand)?.aktiv);
}

function sicherungsWarnung() {
  const e = zustand.einstellungen;
  const tage = tokenRestTage();
  if (tage !== null && tage <= TOKEN_WARNUNG_KASSE_TAGE) {
    return `<p class="warnleiste">${t('warnTokenAblauf')}</p>`;
  }
  if (protokoll.fremdeKasse) return `<p class="warnleiste">${t('warnFremdeKasse')}</p>`;
  if (!e.repo || !geheim.token) {
    return L.aktivePersonen(zustand).length ? `<p class="warnleiste">${t('warnNichtEingerichtet')}</p>` : '';
  }
  const letzte = protokoll.letzteErfolgreich ? new Date(protokoll.letzteErfolgreich) : null;
  if (!letzte || jetzt() - letzte > WARNUNG_SICHERUNG_TAGE * 24 * 3600 * 1000) {
    return `<p class="warnleiste">${t('warnSicherung')}</p>`;
  }
  return '';
}

function zeichnen() {
  app.innerHTML = ANSICHTEN[ansicht.name]();
  document.body.dataset.ansicht = ansicht.name;
}

// ---------------------------------------------------------------- Abläufe

function personGewaehlt(personId) {
  const person = L.personFinden(zustand, personId);
  if (person.sprache && person.sprache !== 'de') spracheSetzen(person.sprache);
  const sorten = L.aktiveSorten(zustand);
  if (sorten.length === 0) {
    meldung('Es ist keine Sorte eingerichtet.');
    return zurRuhe();
  }
  if (L.buchungGesperrt(zustand, person)) ton('fehler');
  else if (sorten.length === 1) return buchenUndZeigen(personId, sorten[0].id);
  zeige('sorte', { personId });
  zeitgeberSetzen(SORTE_TIMEOUT_MS, zurRuhe);
}

async function buchenUndZeigen(personId, sorteId) {
  const vorher = L.monatsListe(zustand)[0];
  const beleg = L.buchen(zustand, personId, sorteId, jetzt());
  await speichern();
  if (vorher && L.monatsListe(zustand)[0] !== vorher) dringendSichern();
  rueckgaengigBeleg = beleg;
  ton('ok');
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
    const bisher = zustand.personen.find((p) => p.kartenHash === hash && p.id !== ansicht.personId);
    if (bisher && !(await frage(`Dieser Ausweis gehört bisher zu ${bisher.name}. Trotzdem umhängen?`, { ja: 'Umhängen' }))) return;
    L.karteZuordnen(zustand, ansicht.personId, hash, { uebernehmen: true });
    await verwaltungGeaendert();
    meldung('Ausweis zugeordnet.', 'ok');
    zeige('personDetail', { personId: ansicht.personId });
    return;
  }
  // Hält jemand den Ausweis länger hin, liest der Leser ihn evtl. mehrfach.
  const jetztMs = performance.now();
  if (letzteKarte.hash === hash && jetztMs - letzteKarte.zeit < GLEICHE_KARTE_MS) return;
  letzteKarte = { hash, zeit: jetztMs };
  // In der Verwaltung und bei der PIN-Eingabe werden Ausweise ignoriert.
  if (['verwaltung', 'personDetail', 'pin'].includes(ansicht.name)) return;
  const person = L.personZuKarte(zustand, hash);
  if (!person) {
    ton('fehler');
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
  if ((protokoll.pinGesperrtBis ?? 0) > Date.now()) return zeichnen();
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
    rolle = 'verwalter';
    // Erster Start: Einrichtung Schritt für Schritt.
    if (zustand.personen.length === 0) return zeige('einrichtung', { schritt: 1 });
    return zeige('verwaltung', { reiter: 'uebersicht' });
  }
  if ((await pinHash(eingabe, e.pinSalz)) === e.pinHash) {
    protokoll.pinFehlversuche = 0;
    await protokollSpeichern();
    rolle = 'verwalter';
    return zeige('verwaltung', { reiter: 'uebersicht' });
  }
  for (const v of e.vertreter ?? []) {
    if ((await pinHash(eingabe, v.pinSalz)) === v.pinHash) {
      protokoll.pinFehlversuche = 0;
      await protokollSpeichern();
      rolle = 'vertreter';
      rolleName = v.name;
      return zeige('verwaltung', { reiter: 'uebersicht' });
    }
  }
  // Fehlversuche werden gespeichert, damit ein Neuladen die Sperre nicht aufhebt.
  protokoll.pinFehlversuche = (protokoll.pinFehlversuche ?? 0) + 1;
  if (protokoll.pinFehlversuche >= 3) {
    protokoll.pinGesperrtBis = Date.now() + 2 ** Math.min(protokoll.pinFehlversuche - 3, 10) * 30 * 1000;
  }
  await protokollSpeichern();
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
  protokoll.fremdeKasse = false;
  await protokollSpeichern();
  if (salz) geheim.salz = salz.trim();
  L.monatSicherstellen(zustand, jetzt());
  await speichern();
  await speicher.schreiben('geheim', geheim);
  meldung('Wiederhergestellt. Es gilt die Verwalter-PIN aus der Sicherung.', 'ok');
  zeige('verwaltung', { reiter: 'personen' });
}

// ---------------------------------------------------------------- Sicherung

/**
 * Nach dem Eintragen von Repo und Token: Liegt dort schon eine Sicherung einer
 * anderen Kasse (z. B. beim Einrichten eines Ersatz-Tablets), gleich anbieten,
 * sie zu übernehmen, statt sie später zu überschreiben.
 */
async function vorhandeneSicherungAnbieten() {
  const e = zustand.einstellungen;
  if (!e.repo || !geheim.token) return;
  let vorhanden;
  try {
    vorhanden = await vonGithubLaden({ repo: e.repo, zweig: e.zweig || 'daten', token: geheim.token });
  } catch {
    return; // keine Sicherung oder Zugriff klappt nicht: zeigt sich beim Sichern
  }
  if (vorhanden.kassenId === zustand.kassenId) return;
  const anzahl = vorhanden.personen.filter((p) => !p.gast).length;
  if (!(await frage(`Im Repo liegt schon eine Sicherung mit ${anzahl} Personen. Auf dieses Tablet übernehmen? Danach unter „Geheimschlüssel“ den Schlüssel aus dem Passwortsafe eintragen, damit die Ausweise erkannt werden.`, { ja: 'Übernehmen', nein: 'Nein' }))) {
    protokoll.fremdeKasse = true;
    await protokollSpeichern();
    zeichnen();
    return;
  }
  await wiederherstellen(vorhanden, '');
  zeige('verwaltung', { reiter: 'sicherung', salzZeigen: true });
}

function dringendSichern() {
  protokoll.dringend = true;
  protokollSpeichern();
  setTimeout(sicherungPruefen, 5000);
}

async function sichern({ erzwingen = false } = {}) {
  if (sicherungLaeuft) return;
  sicherungLaeuft = true;
  protokoll.letzterVersuch = jetzt().toISOString();
  try {
    await nachGithubSichern({
      repo: zustand.einstellungen.repo,
      zweig: zustand.einstellungen.zweig || 'daten',
      token: geheim.token,
      dateien: sicherungsDateien(zustand, jetzt()),
      kassenId: zustand.kassenId,
      erzwingen,
    });
    protokoll.letzteErfolgreich = jetzt().toISOString();
    protokoll.letzterFehler = null;
    protokoll.dringend = false;
    protokoll.fremdeKasse = false;
  } catch (fehler) {
    if (fehler instanceof FremdeKasseFehler) protokoll.fremdeKasse = true;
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
  if (!zustand.einstellungen.repo || !geheim.token || protokoll.fremdeKasse) return;
  if (!sicherungFaellig({ jetzt: jetzt(), ...protokoll })) return;
  try {
    await sichern();
  } catch { /* steht im Protokoll, Warnung erscheint nach 3 Tagen */ }
  if (ansicht.name === 'verwaltung' && ansicht.reiter === 'sicherung') zeichnen();
}

// ---------------------------------------------------------------- Ereignisse

const KLICKS = {
  ruhe: zurRuhe,
  sprache: (el) => { spracheSetzen(el.dataset.wert); zeichnen(); },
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
  csv: (el) => herunterladen(`kaffeekasse-${el.dataset.wert}.csv`, `\uFEFF${L.monatAlsCsv(zustand, el.dataset.wert)}`, 'text/csv'),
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
  storno: async (el) => {
    const z = zustand.zahlungen.find((x) => x.id === el.dataset.id);
    if (!z || !(await frage(`Eingang vom ${z.datum.split('-').reverse().join('.')} über ${euro(z.betragCent)} stornieren?`, { ja: 'Stornieren', gefahr: true }))) return;
    L.zahlungStornieren(zustand, z.id);
    await verwaltungGeaendert();
    meldung('Eingang storniert.', 'ok');
    zeichnen();
  },
  'gaeste-anlegen': async () => {
    L.gaesteKontoAnlegen(zustand);
    await verwaltungGeaendert();
    meldung('Gästekonto angelegt. Es steht in der Namensliste ganz vorn.', 'ok');
    zeichnen();
  },
  einrichten: () => verwaltungOeffnen(),
  schritt: (el) => zeige('einrichtung', { schritt: Number(el.dataset.wert) }),
  'einrichtung-fertig': () => zeige('verwaltung', { reiter: 'uebersicht' }),
  'pflege-erledigt': async (el) => {
    L.pflegeErledigt(zustand, el.dataset.id, jetzt());
    await verwaltungGeaendert();
    meldung('Als erledigt eingetragen.', 'ok');
    zeichnen();
  },
  'pflege-kiosk': async (el) => {
    const name = t(`pflege_${el.dataset.id}`);
    if (!(await frage(t('pflegeErledigtFrage', name), { ja: t('erledigt'), nein: t('abbrechen') }))) return;
    L.pflegeErledigt(zustand, el.dataset.id, jetzt());
    await speichern();
    ton('ok');
    zeichnen();
  },
  'vertreter-entfernen': async (el) => {
    const v = zustand.einstellungen.vertreter.find((x) => x.id === el.dataset.id);
    if (!v || !(await frage(`Vertretung „${v.name}“ entfernen? Die PIN gilt dann nicht mehr.`, { ja: 'Entfernen', gefahr: true }))) return;
    L.vertreterEntfernen(zustand, v.id);
    await verwaltungGeaendert();
    meldung('Vertretung entfernt.', 'ok');
    zeichnen();
  },
  'konten-csv': () => herunterladen(`kaffeekasse-konten-${L.tagesSchluessel(jetzt())}.csv`, `\uFEFF${L.kontenAlsCsv(zustand, jetzt())}`, 'text/csv'),
  punkt: async (el) => {
    const m = el.dataset.wert;
    if (!(await frage(`Alle Daten auf den Stand vom Anfang ${L.monatsName(m)} zurücksetzen? Alles danach Gebuchte geht verloren.`, { ja: 'Zurücksetzen', gefahr: true }))) return;
    zustand = L.zustandAusPunkt(zustand, m);
    L.monatSicherstellen(zustand, jetzt());
    await verwaltungGeaendert();
    meldung(`Zurückgesetzt auf Anfang ${L.monatsName(m)}.`, 'ok');
    zeige('verwaltung', { reiter: 'personen' });
  },
  ueberschreiben: async () => {
    if (!(await frage('Die Sicherung im Repo stammt von einer anderen Kasse. Wirklich mit dem Stand dieses Tablets überschreiben? Die dortigen Daten gehen verloren.', { ja: 'Überschreiben', gefahr: true }))) return;
    await sichern({ erzwingen: true });
    meldung('Gesichert.', 'ok');
    zeichnen();
  },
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
    zustand.einstellungen.tokenAblauf = f.tokenAblauf.value;
    if (f.token.value.trim()) geheim.token = f.token.value.trim();
    await speicher.schreiben('geheim', geheim);
    await speichern();
    meldung('Gespeichert.', 'ok');
    zeichnen();
    await vorhandeneSicherungAnbieten();
  },
  salz: async (f) => {
    if (!(await frage('Geheimschlüssel ersetzen? Ausweise, die mit dem bisherigen Schlüssel zugeordnet wurden, werden dann nicht mehr erkannt.', { ja: 'Ersetzen', gefahr: true }))) return;
    geheim.salz = f.salz.value.trim().toLowerCase();
    await speicher.schreiben('geheim', geheim);
    meldung('Geheimschlüssel übernommen.', 'ok');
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
  grenzen: async (f) => {
    const lesen = (feld) => (feld.value.trim() === '' ? null : -Math.abs(L.euroZuCent(feld.value)));
    L.grenzenSetzen(zustand, { warnGrenzeCent: lesen(f.warn), sperrGrenzeCent: lesen(f.sperre) });
    await verwaltungGeaendert();
    meldung('Grenzen gespeichert.', 'ok');
    zeichnen();
  },
  'vertreter-neu': async (f) => {
    if (!/^\d{4,8}$/.test(f.pin.value)) throw new L.KassenFehler('Die PIN braucht 4 bis 8 Ziffern.');
    const e = zustand.einstellungen;
    const vergeben = [(await pinHash(f.pin.value, e.pinSalz)) === e.pinHash];
    for (const v of e.vertreter) vergeben.push((await pinHash(f.pin.value, v.pinSalz)) === v.pinHash);
    if (vergeben.some(Boolean)) throw new L.KassenFehler('Diese PIN ist schon vergeben. Bitte eine andere wählen.');
    const salz = neuesSalz();
    L.vertreterAnlegen(zustand, f.name.value, await pinHash(f.pin.value, salz), salz);
    await verwaltungGeaendert();
    meldung('Vertretung angelegt.', 'ok');
    zeichnen();
  },
  'vorrat-auffuellen': async (f) => {
    L.vorratAuffuellen(zustand, f.dataset.art, Number(f.menge.value));
    await verwaltungGeaendert();
    meldung('Vorrat aufgefüllt.', 'ok');
    zeichnen();
  },
  'vorrat-setzen': async (f) => {
    const wert = f.menge.value.trim();
    L.vorratSetzen(zustand, f.dataset.art, wert === '' ? null : Number(wert));
    await verwaltungGeaendert();
    meldung(wert === '' ? 'Vorrat wird nicht mehr erfasst.' : 'Bestand gesetzt.', 'ok');
    zeichnen();
  },
  'vorrat-einstellen': async (f) => {
    L.vorratEinstellen(zustand, f.dataset.art, { warnUnter: Number(f.warn.value), packung: Number(f.packung.value) });
    await verwaltungGeaendert();
    meldung('Gespeichert.', 'ok');
    zeichnen();
  },
  verbrauch: async (f) => {
    L.sorteVerbrauchSetzen(zustand, f.dataset.id, { bohnen: Number(f.bohnen.value), milch: Number(f.milch.value) });
    await verwaltungGeaendert();
    meldung('Verbrauch gespeichert.', 'ok');
    zeichnen();
  },
  pflege: async (f) => {
    L.pflegeEinstellen(zustand, f.dataset.id, { alleTage: Number(f.tage.value), zuletzt: f.zuletzt.value || null });
    await verwaltungGeaendert();
    meldung('Gespeichert.', 'ok');
    zeichnen();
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
  'person-sprache': async (el) => {
    L.personSpracheSetzen(zustand, ansicht.personId, el.value);
    await verwaltungGeaendert();
    meldung(el.value === 'en' ? 'Sprache: Englisch.' : 'Sprache: Deutsch.', 'ok');
  },
  monat: (el) => zeige('verwaltung', { reiter: 'monate', monat: el.value }),
  ton: async (el) => {
    zustand.einstellungen.ton = el.checked;
    await verwaltungGeaendert();
    if (el.checked) ton('ok');
  },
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
  if (['verwaltung', 'personDetail', 'zuordnen', 'pin', 'einrichtung'].includes(ansicht.name)) {
    zeitgeberSetzen(VERWALTUNG_TIMEOUT_MS, zurRuhe);
  }
}

function ereignisseVerbinden() {
  app.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-aktion]');
    if (!el || el.disabled) return;
    // Zweiter Tipp eines Doppeltipps landet sonst im neuen Bild (z. B. auf „Rückgängig“).
    const zeit = performance.now();
    if (zeit - ansichtSeit < KLICK_SPERRE_MS) return;
    // Derselbe Knopf zweimal kurz hintereinander (z. B. „+5 €“) zählt nur einmal.
    const schluessel = `${el.dataset.aktion}:${el.dataset.wert ?? ''}:${el.dataset.id ?? ''}`;
    if (!WIEDERHOLBAR.has(el.dataset.aktion) && schluessel === letzterKlick.schluessel && zeit - letzterKlick.zeit < KLICK_SPERRE_MS) return;
    letzterKlick = { schluessel, zeit };
    const fn = KLICKS[el.dataset.aktion];
    if (fn && !erlaubt(el.dataset.aktion, el)) return nichtErlaubt();
    if (fn) aktion(() => fn(el));
  });
  app.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const fn = FORMULARE[ev.target.dataset.formular];
    if (fn && !erlaubt(ev.target.dataset.formular, ev.target)) return nichtErlaubt();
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
    if (fn && !erlaubt(ev.target.dataset.aktionWechsel, ev.target)) return nichtErlaubt();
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
  const gespeichert = await speicher.lesen('zustand');
  zustand = gespeichert ? L.zustandAktualisieren(gespeichert) : L.neuerZustand();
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
