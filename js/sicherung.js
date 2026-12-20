// Sicherung und Wiederherstellung.
//
// Die Sicherung besteht aus lesbaren Dateien (JSON und CSV). Sie wird in ein
// privates GitHub-Repo auf einen eigenen Zweig (Standard: "daten") geschrieben,
// und zwar als Commit OHNE Vorgänger, der den Zweig erzwungen ersetzt. So
// entsteht keine Git-Historie, aus der sich ablesen ließe, wer wann Kaffee
// getrunken hat. Der Zweig "main" (README, Mail-Action) wird nie angefasst.

import { KassenFehler, ZUSTANDS_VERSION, monatAlsCsv, monatsName, zustandAktualisieren } from './logik.js';

const API = 'https://api.github.com';

const LIESMICH = `# Kaffeekasse – Sicherung

Dieser Zweig wird vom Tablet an der Kaffeemaschine automatisch überschrieben
(immer genau ein Commit, ohne Historie). Bitte hier nichts von Hand ändern.

- \`stand.json\`: kompletter Stand (Personen, Sorten, Kontostände, Monatszähler, Zahlungen).
  Ausweise nur als Hash. Kein Token, keine Uhrzeiten.
- \`monate/JJJJ-MM.json\` und \`.csv\`: abgeschlossene Monate (Grundlage der Monatsmail).
- \`stand.json\` enthält außerdem bis zu drei Wiederherstellungspunkte (Stand am Monatsanfang).
`;

/** Erzeugt alle Dateien der Sicherung: { pfad: inhalt }. */
export function sicherungsDateien(zustand, jetzt = new Date()) {
  const dateien = {
    'README.md': LIESMICH,
    'stand.json': `${JSON.stringify({ ...zustand, gesichertAm: jetzt.toISOString().slice(0, 10) }, null, 2)}\n`,
  };
  for (const [monat, daten] of Object.entries(zustand.monate)) {
    if (!daten.abgeschlossen) continue;
    dateien[`monate/${monat}.json`] = `${JSON.stringify(monatsDatei(zustand, monat), null, 2)}\n`;
    dateien[`monate/${monat}.csv`] = monatAlsCsv(zustand, monat);
  }
  return dateien;
}

/** Inhalt einer Monatsdatei: alles, was die Monatsmail braucht. */
export function monatsDatei(zustand, monat) {
  const daten = zustand.monate[monat];
  const personen = [];
  for (const person of zustand.personen) {
    const proSorte = daten.striche[person.id] ?? {};
    const eingaenge = zustand.zahlungen
      .filter((z) => z.personId === person.id && z.datum.startsWith(monat))
      .map((z) => ({ datum: z.datum, betragCent: z.betragCent }));
    const posten = Object.entries(proSorte).map(([sorteId, z]) => ({
      sorte: zustand.sorten.find((s) => s.id === sorteId)?.name ?? sorteId,
      anzahl: z.anzahl,
      betragCent: z.betragCent,
    }));
    const verbrauchCent = posten.reduce((s, p) => s + p.betragCent, 0);
    if (posten.length === 0 && eingaenge.length === 0 && person.saldoCent >= 0) continue;
    personen.push({
      name: person.name, aktiv: person.aktiv, gast: Boolean(person.gast), sprache: person.sprache ?? 'de', posten, verbrauchCent, eingaenge, saldoCent: person.saldoCent,
    });
  }
  return { monat, monatsName: monatsName(monat), paypalMe: zustand.einstellungen.paypalMe, personen };
}

/** Prüft eine geladene stand.json und gibt den Zustand zurück. */
export function zustandAusSicherung(text) {
  let daten;
  try {
    daten = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    throw new KassenFehler('Die Sicherungsdatei ist kein gültiges JSON.');
  }
  const fehlt = ['personen', 'sorten', 'monate', 'zahlungen', 'einstellungen', 'naechsteId']
    .filter((k) => !(k in (daten ?? {})));
  if (fehlt.length) throw new KassenFehler(`Die Sicherung ist unvollständig (fehlt: ${fehlt.join(', ')}).`);
  if (daten.version > ZUSTANDS_VERSION) {
    throw new KassenFehler('Die Sicherung stammt aus einer neueren Version der App. Bitte die App aktualisieren.');
  }
  for (const p of daten.personen) {
    if (typeof p.id !== 'string' || typeof p.name !== 'string' || !Number.isInteger(p.saldoCent)) {
      throw new KassenFehler('Die Sicherung enthält eine ungültige Person.');
    }
  }
  const { gesichertAm, ...zustand } = daten;
  return zustandAktualisieren(zustand);
}

// ---------------------------------------------------------------- GitHub

function repoTeile(repo) {
  const treffer = /^\s*([\w.-]+)\/([\w.-]+)\s*$/.exec(repo ?? '');
  if (!treffer) throw new KassenFehler('Repo bitte als „besitzer/name“ angeben.');
  return { besitzer: treffer[1], name: treffer[2] };
}

async function anfrage(fetchFn, token, methode, pfad, body) {
  const antwort = await fetchFn(`${API}${pfad}`, {
    method: methode,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return antwort;
}

async function fehlerText(antwort) {
  let nachricht = '';
  try {
    nachricht = (await antwort.json()).message ?? '';
  } catch { /* egal */ }
  if (antwort.status === 401) return 'Token ungültig oder abgelaufen.';
  if (antwort.status === 403) return 'Token hat keine Schreibrechte auf das Repo (Contents: Read and write nötig).';
  if (antwort.status === 404) return 'Repo nicht gefunden oder Token hat keinen Zugriff darauf.';
  if (antwort.status === 409) return 'Das Repo ist leer. Bitte auf GitHub einmal mit README anlegen.';
  return `GitHub antwortet ${antwort.status}${nachricht ? `: ${nachricht}` : ''}`;
}

/**
 * Schreibt die Dateien als Commit ohne Vorgänger auf den Zweig und ersetzt ihn.
 * `fetchFn` ist austauschbar, damit sich das ohne Netz testen lässt.
 */
export class FremdeKasseFehler extends KassenFehler {}

/**
 * Schreibt die Dateien als Commit ohne Vorgänger auf den Zweig und ersetzt ihn.
 * Vorher wird geprüft, ob die vorhandene Sicherung von derselben Kasse stammt
 * (kassenId). Sonst würde z. B. ein frisch eingerichtetes Tablet die einzige
 * Sicherung mit einem leeren Stand überschreiben. `erzwingen` übergeht das.
 */
export async function nachGithubSichern({ repo, zweig = 'daten', token, dateien, kassenId, erzwingen = false, fetchFn = globalThis.fetch }) {
  if (!token) throw new KassenFehler('Kein GitHub-Token hinterlegt.');
  if (zweig === 'main' || zweig === 'master') throw new KassenFehler('Bitte einen eigenen Zweig für die Daten verwenden, nicht main.');
  const { besitzer, name } = repoTeile(repo);
  const basis = `/repos/${besitzer}/${name}`;

  if (!erzwingen) {
    const vorhanden = await vorhandeneSicherung({ besitzer, name, zweig, token, fetchFn });
    if (vorhanden?.kassenId && vorhanden.kassenId !== kassenId) {
      throw new FremdeKasseFehler(
        `Im Repo liegt die Sicherung einer anderen Kasse (gesichert am ${vorhanden.gesichertAm ?? '?'}, `
        + `${vorhanden.personen?.length ?? '?'} Personen). Bitte erst wiederherstellen oder bewusst überschreiben.`,
      );
    }
  }

  const baumAntwort = await anfrage(fetchFn, token, 'POST', `${basis}/git/trees`, {
    tree: Object.entries(dateien).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content })),
  });
  if (!baumAntwort.ok) throw new KassenFehler(await fehlerText(baumAntwort));
  const baum = await baumAntwort.json();

  const commitAntwort = await anfrage(fetchFn, token, 'POST', `${basis}/git/commits`, {
    message: 'Sicherung',
    tree: baum.sha,
    parents: [],
  });
  if (!commitAntwort.ok) throw new KassenFehler(await fehlerText(commitAntwort));
  const commit = await commitAntwort.json();

  let refAntwort = await anfrage(fetchFn, token, 'PATCH', `${basis}/git/refs/heads/${zweig}`, {
    sha: commit.sha,
    force: true,
  });
  if (refAntwort.status === 422 || refAntwort.status === 404) {
    // Zweig gibt es noch nicht: anlegen.
    refAntwort = await anfrage(fetchFn, token, 'POST', `${basis}/git/refs`, {
      ref: `refs/heads/${zweig}`,
      sha: commit.sha,
    });
  }
  if (!refAntwort.ok) throw new KassenFehler(await fehlerText(refAntwort));
  return { commit: commit.sha };
}

async function vorhandeneSicherung({ besitzer, name, zweig, token, fetchFn }) {
  const antwort = await fetchFn(
    `${API}/repos/${besitzer}/${name}/contents/stand.json?ref=${encodeURIComponent(zweig)}`,
    { headers: { Accept: 'application/vnd.github.raw+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' } },
  );
  if (antwort.status === 404) return null; // noch keine Sicherung (oder Zweig fehlt)
  if (!antwort.ok) throw new KassenFehler(await fehlerText(antwort));
  try {
    return JSON.parse(await antwort.text());
  } catch {
    return null;
  }
}

/** Lädt stand.json vom Daten-Zweig und gibt den geprüften Zustand zurück. */
export async function vonGithubLaden({ repo, zweig = 'daten', token, fetchFn = globalThis.fetch }) {
  if (!token) throw new KassenFehler('Kein GitHub-Token hinterlegt.');
  const { besitzer, name } = repoTeile(repo);
  const antwort = await fetchFn(
    `${API}/repos/${besitzer}/${name}/contents/stand.json?ref=${encodeURIComponent(zweig)}`,
    {
      headers: {
        Accept: 'application/vnd.github.raw+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
    },
  );
  if (antwort.status === 404) throw new KassenFehler('Keine Sicherung gefunden (stand.json fehlt auf dem Zweig).');
  if (!antwort.ok) throw new KassenFehler(await fehlerText(antwort));
  return zustandAusSicherung(await antwort.text());
}

// ---------------------------------------------------------------- Zeitplan

/**
 * Entscheidet, ob jetzt gesichert werden soll.
 * - einmal pro Tag ab `stunde` Uhr (nachts),
 * - nach Fehlschlag frühestens nach einer Stunde erneut,
 * - sofort, wenn `dringend` gesetzt ist (Monatswechsel, Verwalteränderung).
 */
export function sicherungFaellig({ jetzt, letzteErfolgreich, letzterVersuch, dringend = false, stunde = 3 }) {
  const eineStunde = 60 * 60 * 1000;
  if (letzterVersuch && jetzt - new Date(letzterVersuch) < (dringend ? 60 * 1000 : eineStunde)
      && (!letzteErfolgreich || new Date(letzterVersuch) > new Date(letzteErfolgreich))) {
    return false; // gerade erst fehlgeschlagen
  }
  if (dringend) return true;
  if (jetzt.getHours() < stunde) return false;
  if (!letzteErfolgreich) return true;
  const letzte = new Date(letzteErfolgreich);
  const heuteAb = new Date(jetzt);
  heuteAb.setHours(stunde, 0, 0, 0);
  return letzte < heuteAb;
}
