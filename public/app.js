import { BildEditor } from "./editor.js";

const $ = (id) => document.getElementById(id);

/* ---------- Hilfsfunktionen ---------- */

function groesse(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) {
    return (bytes / 1024).toLocaleString("de-DE", { maximumFractionDigits: 0 }) + " KB";
  }
  return (bytes / 1024 / 1024).toLocaleString("de-DE", { maximumFractionDigits: 1 }) + " MB";
}

function prozentText(alt, neu) {
  const p = Math.round((1 - neu / alt) * 100);
  return (p >= 0 ? "−" : "+") + Math.abs(p) + " %";
}

function basisName(name) {
  return name.replace(/\.[^.]+$/, "") || "bild";
}

function speichern(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function zuBlob(canvas, typ, qualitaet) {
  return new Promise((ok) => canvas.toBlob(ok, typ, qualitaet));
}

const istBild = (datei) => datei && datei.type && datei.type.startsWith("image/");

/* ---------- Dark Mode ---------- */

$("dark-toggle").setAttribute(
  "aria-pressed",
  String(document.documentElement.classList.contains("dark-mode"))
);
$("dark-toggle").addEventListener("click", () => {
  const an = !document.documentElement.classList.contains("dark-mode");
  document.documentElement.classList.toggle("dark-mode", an);
  $("dark-toggle").setAttribute("aria-pressed", String(an));
  try { localStorage.setItem("bilder-dark", an ? "1" : "0"); } catch {}
});

/* ---------- Reiter ---------- */

const reiter = { komprimieren: $("tab-komprimieren"), hintergrund: $("tab-hintergrund") };
const felder = { komprimieren: $("panel-komprimieren"), hintergrund: $("panel-hintergrund") };
let aktiverReiter = "komprimieren";

function zeigeReiter(name) {
  aktiverReiter = name;
  for (const k of Object.keys(reiter)) {
    const aktiv = k === name;
    reiter[k].setAttribute("aria-selected", String(aktiv));
    reiter[k].tabIndex = aktiv ? 0 : -1;
    felder[k].hidden = !aktiv;
  }
  history.replaceState(null, "", name === "hintergrund" ? "#hintergrund" : location.pathname + location.search);
}

for (const k of Object.keys(reiter)) {
  reiter[k].addEventListener("click", () => zeigeReiter(k));
  reiter[k].addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const ziel = k === "komprimieren" ? "hintergrund" : "komprimieren";
      zeigeReiter(ziel);
      reiter[ziel].focus();
    }
  });
}

/* ---------- Dateien annehmen (Auswahl, Ziehen, Einfügen) ---------- */

function verarbeiteDateien(dateien) {
  const bilder = [...dateien].filter(istBild);
  if (!bilder.length) return;
  if (aktiverReiter === "komprimieren") fuegeHinzu(bilder);
  else bgStarten(bilder[0]);
}

function dropzoneEinrichten(zone, input, aufDateien) {
  input.addEventListener("change", () => {
    aufDateien([...input.files]);
    input.value = "";
  });
  zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("drag"); });
  zone.addEventListener("dragleave", () => zone.classList.remove("drag"));
  zone.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    zone.classList.remove("drag");
    aufDateien([...e.dataTransfer.files]);
  });
}

// Bild irgendwo auf die Seite fallen lassen: das aktive Werkzeug nimmt es an
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  if (e.dataTransfer) verarbeiteDateien(e.dataTransfer.files);
});
window.addEventListener("paste", (e) => {
  if (e.clipboardData) verarbeiteDateien(e.clipboardData.files);
});

/* =========================================================
   Komprimieren
   ========================================================= */

const MAX_BILDER = 30;
const einstellung = { format: "image/webp", qualitaet: 80, maxBreite: 0 };
let einstellungsVersion = 0;
const eintraege = [];
let rechnet = false;
let nochmal = false;

function komprFehler(text) {
  $("komp-fehler").hidden = !text;
  $("komp-fehler").textContent = text || "";
}

function endung() {
  return einstellung.format === "image/jpeg" ? "jpg" : "webp";
}

function erzeugeEintrag(datei, bitmap) {
  const e = {
    datei,
    bitmap,
    version: -1,
    ergebnis: null,
    originalUrl: URL.createObjectURL(datei),
  };

  const li = document.createElement("li");
  li.className = "eintrag";

  const bild = document.createElement("img");
  bild.alt = "";
  bild.src = e.originalUrl;

  const info = document.createElement("div");
  info.className = "eintrag-info";
  const name = document.createElement("div");
  name.className = "eintrag-name";
  name.textContent = datei.name;
  name.title = datei.name;
  const groessen = document.createElement("div");
  groessen.className = "eintrag-groesse";
  info.append(name, groessen);

  const knopf = document.createElement("a");
  knopf.className = "knopf klein";
  knopf.textContent = "Speichern";
  knopf.setAttribute("aria-disabled", "true");

  li.append(bild, info, knopf);
  $("komp-liste").appendChild(li);

  e.li = li;
  e.groessenEl = groessen;
  e.knopf = knopf;
  return e;
}

function zeichneEintrag(e, zustand) {
  const alt = e.datei.size;
  if (zustand === "rechnet") {
    e.groessenEl.textContent = groesse(alt) + " → wird berechnet …";
    return;
  }
  if (zustand === "fehler") {
    e.groessenEl.textContent = e.fehlerText;
    return;
  }
  const neu = e.ergebnis.blob.size;
  e.groessenEl.textContent = "";
  e.groessenEl.append(groesse(alt) + " → " + groesse(neu) + " ");
  const spar = document.createElement("span");
  spar.className = "spar" + (neu > alt ? " mehr" : "");
  spar.textContent = prozentText(alt, neu);
  e.groessenEl.append(spar);
  if (neu > alt) e.groessenEl.title = "Größer als das Original. Versuche eine niedrigere Qualität.";
  else e.groessenEl.removeAttribute("title");
  e.knopf.href = e.ergebnis.url;
  e.knopf.download = basisName(e.datei.name) + "-komprimiert." + endung();
  e.knopf.removeAttribute("aria-disabled");
}

async function berechne(e) {
  const version = einstellungsVersion;
  zeichneEintrag(e, "rechnet");

  const b = e.bitmap;
  let w = b.width;
  let h = b.height;
  if (einstellung.maxBreite && w > einstellung.maxBreite) {
    h = Math.round((h * einstellung.maxBreite) / w);
    w = einstellung.maxBreite;
  }

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (einstellung.format === "image/jpeg") {
    ctx.fillStyle = "#ffffff"; // JPEG kennt keine Transparenz
    ctx.fillRect(0, 0, w, h);
  }
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(b, 0, 0, w, h);

  const blob = await zuBlob(canvas, einstellung.format, einstellung.qualitaet / 100);

  if (!blob || blob.type !== einstellung.format) {
    e.fehlerText = "Dein Browser kann dieses Format nicht speichern. Wähle JPEG.";
    e.version = version;
    e.knopf.setAttribute("aria-disabled", "true");
    zeichneEintrag(e, "fehler");
    return;
  }

  if (e.ergebnis) URL.revokeObjectURL(e.ergebnis.url);
  e.ergebnis = { blob, url: URL.createObjectURL(blob) };
  e.version = version;
  zeichneEintrag(e, "fertig");
}

async function berechneAlle() {
  if (rechnet) { nochmal = true; return; }
  rechnet = true;
  do {
    nochmal = false;
    for (const e of [...eintraege]) {
      if (e.version === einstellungsVersion || !eintraege.includes(e)) continue;
      try {
        await berechne(e);
      } catch (fehler) {
        console.warn("Komprimieren fehlgeschlagen:", fehler);
        e.version = einstellungsVersion;
        e.fehlerText = "Dieses Bild konnte nicht berechnet werden.";
        e.knopf.setAttribute("aria-disabled", "true");
        zeichneEintrag(e, "fehler");
      }
    }
  } while (nochmal || eintraege.some((e) => e.version !== einstellungsVersion));
  rechnet = false;
  aktualisiereSumme();
}

function aktualisiereSumme() {
  const fertige = eintraege.filter((e) => e.ergebnis && e.version === einstellungsVersion);
  $("komp-summe").hidden = eintraege.length === 0;
  if (!eintraege.length) return;
  const alt = fertige.reduce((s, e) => s + e.datei.size, 0);
  const neu = fertige.reduce((s, e) => s + e.ergebnis.blob.size, 0);
  const anzahl = eintraege.length + (eintraege.length === 1 ? " Bild" : " Bilder");
  $("komp-summe-text").textContent = fertige.length
    ? anzahl + ": " + groesse(alt) + " → " + groesse(neu) + " (" + prozentText(alt, neu) + ")"
    : anzahl;
}

async function fuegeHinzu(dateien) {
  komprFehler("");
  const probleme = [];
  for (const datei of dateien) {
    if (eintraege.length >= MAX_BILDER) {
      probleme.push("Es sind höchstens " + MAX_BILDER + " Bilder gleichzeitig möglich.");
      break;
    }
    let bitmap;
    try {
      bitmap = await createImageBitmap(datei);
    } catch {
      probleme.push(datei.name + " konnte nicht gelesen werden.");
      continue;
    }
    eintraege.push(erzeugeEintrag(datei, bitmap));
  }
  if (probleme.length) komprFehler(probleme.join(" "));
  aktualisiereSumme();
  berechneAlle();
}

function einstellungGeaendert() {
  einstellungsVersion++;
  berechneAlle();
}

function leeren() {
  for (const e of eintraege) {
    if (e.bitmap.close) e.bitmap.close();
    URL.revokeObjectURL(e.originalUrl);
    if (e.ergebnis) URL.revokeObjectURL(e.ergebnis.url);
  }
  eintraege.length = 0;
  $("komp-liste").textContent = "";
  komprFehler("");
  aktualisiereSumme();
}

dropzoneEinrichten($("drop-komprimieren"), $("datei-komprimieren"), (d) => fuegeHinzu(d.filter(istBild)));
$("komp-leeren").addEventListener("click", leeren);

for (const knopf of document.querySelectorAll(".seg")) {
  knopf.addEventListener("click", () => {
    einstellung.format = knopf.dataset.format;
    for (const k of document.querySelectorAll(".seg")) {
      k.setAttribute("aria-pressed", String(k === knopf));
    }
    einstellungGeaendert();
  });
}

let qualitaetTimer = null;
$("komp-qualitaet").addEventListener("input", (ev) => {
  einstellung.qualitaet = Number(ev.target.value);
  $("komp-qualitaet-wert").textContent = ev.target.value;
  clearTimeout(qualitaetTimer);
  qualitaetTimer = setTimeout(einstellungGeaendert, 250);
});

$("komp-breite").addEventListener("change", (ev) => {
  einstellung.maxBreite = Number(ev.target.value);
  einstellungGeaendert();
});

/* =========================================================
   Hintergrund entfernen
   ========================================================= */

let bgModul = null;
let bgDatei = null;
let bgOriginalUrl = null;
let bgErgebnis = null;
let bgErgebnisUrl = null;
let bgFarbe = "transparent";
let bgLauf = 0;

function bgFehler(text) {
  $("bg-fehler").hidden = !text;
  $("bg-fehler").textContent = text || "";
}

function bgFortschritt(sichtbar, text, prozent) {
  $("bg-fortschritt").hidden = !sichtbar;
  $("bg-status").textContent = text || "";
  const balken = $("bg-balken");
  if (prozent === null || prozent === undefined) {
    balken.classList.add("unbestimmt");
    balken.style.width = "";
  } else {
    balken.classList.remove("unbestimmt");
    balken.style.width = Math.max(2, Math.min(100, prozent)) + "%";
  }
}

function ladeBgModul() {
  if (!bgModul) bgModul = import("./bg/bg-entry.js");
  return bgModul.catch((fehler) => {
    bgModul = null; // beim nächsten Versuch neu laden
    throw fehler;
  });
}

function setzeFarbe(farbe) {
  bgFarbe = farbe;
  const rahmen = $("bg-rahmen");
  if (farbe === "transparent") {
    rahmen.classList.add("schachbrett");
    rahmen.style.backgroundColor = "";
  } else {
    rahmen.classList.remove("schachbrett");
    rahmen.style.backgroundColor = farbe;
  }
  for (const k of document.querySelectorAll(".farbe")) {
    k.setAttribute("aria-pressed", String(k.dataset.farbe === farbe));
  }
}

async function bgStarten(datei) {
  const lauf = ++bgLauf;
  editorSchliessen(false);
  bgDatei = datei;
  bgFehler("");
  $("bg-ergebnis").hidden = true;
  bgFortschritt(true, "Wird vorbereitet …", null);

  try {
    const modul = await ladeBgModul();
    if (lauf !== bgLauf) return;

    const downloads = new Map();
    const blob = await modul.removeBackground(datei, {
      model: $("bg-modell").value,
      output: { format: "image/png" },
      progress: (schluessel, aktuell, gesamt) => {
        if (lauf !== bgLauf) return;
        if (schluessel.startsWith("fetch:")) {
          downloads.set(schluessel, [aktuell, gesamt]);
          let a = 0;
          let g = 0;
          for (const [x, y] of downloads.values()) { a += x; g += y; }
          if (g > 0 && a < g) {
            const p = Math.round((a / g) * 100);
            bgFortschritt(true, "KI-Modell wird geladen … " + p + " %", p);
          }
        } else if (schluessel.startsWith("compute:")) {
          bgFortschritt(true, "Hintergrund wird entfernt …", null);
        }
      },
    });
    if (lauf !== bgLauf) return;

    if (bgOriginalUrl) URL.revokeObjectURL(bgOriginalUrl);
    if (bgErgebnisUrl) URL.revokeObjectURL(bgErgebnisUrl);
    bgOriginalUrl = URL.createObjectURL(datei);
    bgErgebnis = blob;
    bgErgebnisUrl = URL.createObjectURL(blob);

    $("bg-vorher").src = bgOriginalUrl;
    $("bg-nachher").src = bgErgebnisUrl;
    setzeFarbe(bgFarbe);
    bgFortschritt(false);
    $("bg-ergebnis").hidden = false;
  } catch (fehler) {
    if (lauf !== bgLauf) return;
    console.warn("Hintergrund-Entferner:", fehler);
    bgFortschritt(false);
    bgFehler("Das hat leider nicht geklappt. Blockiert ein Werbeblocker die Verbindung zu staticimgly.com, oder ist der Speicher deines Geräts zu knapp? Versuche es mit dem kleinen Modell oder einem kleineren Bild.");
  }
}

async function bgHerunterladen() {
  if (!bgErgebnis) return;
  let blob = bgErgebnis;

  if (bgFarbe !== "transparent") {
    const bmp = await createImageBitmap(bgErgebnis);
    const canvas = document.createElement("canvas");
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = bgFarbe;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, 0, 0);
    if (bmp.close) bmp.close();
    blob = await zuBlob(canvas, "image/png");
  }
  speichern(blob, basisName(bgDatei.name) + "-ohne-hintergrund.png");
}

dropzoneEinrichten($("drop-hintergrund"), $("datei-hintergrund"), (d) => {
  const bild = d.find(istBild);
  if (bild) bgStarten(bild);
});

$("bg-download").addEventListener("click", bgHerunterladen);

$("bg-modell").addEventListener("change", () => {
  if (bgDatei) bgStarten(bgDatei);
});

for (const knopf of document.querySelectorAll(".farbe")) {
  knopf.addEventListener("click", () => setzeFarbe(knopf.dataset.farbe));
}
$("bg-farbe-eigen").addEventListener("input", (ev) => {
  for (const k of document.querySelectorAll(".farbe")) k.setAttribute("aria-pressed", "false");
  setzeFarbe(ev.target.value);
});

/* ---------- Nachbearbeiten (Editor) ---------- */

let editor = null;
const ed = () => editor || (editor = new BildEditor());

async function editorOeffnen(maske) {
  try {
    const passt = await ed().oeffne(bgDatei, maske);
    $("bg-ergebnis").hidden = true;
    $("bg-editor").hidden = false;
    if (!passt) bgFehler("Die KI-Auswahl passte nicht zum Bild (z. B. gedrehtes Foto). Du startest deshalb ohne sie.");
    $("bg-editor").scrollIntoView({ block: "nearest" });
  } catch (fehler) {
    console.warn("Editor:", fehler);
    bgFehler("Der Editor konnte das Bild nicht öffnen.");
  }
}

function editorSchliessen(ergebnisZeigen) {
  if (editor) editor.schliesse();
  $("bg-editor").hidden = true;
  $("bg-ergebnis").hidden = !(ergebnisZeigen && bgErgebnis);
}

async function editorUebernehmen() {
  const blob = await ed().exportiere();
  if (bgErgebnisUrl) URL.revokeObjectURL(bgErgebnisUrl);
  bgErgebnis = blob;
  bgErgebnisUrl = URL.createObjectURL(blob);
  $("bg-vorher").src = bgOriginalUrl;
  $("bg-nachher").src = bgErgebnisUrl;
  setzeFarbe(bgFarbe);
  editorSchliessen(true);
}

function manuellStarten(datei) {
  bgLauf++; // laufende KI-Berechnung verwerfen
  bgFortschritt(false);
  bgFehler("");
  bgDatei = datei;
  if (bgOriginalUrl) URL.revokeObjectURL(bgOriginalUrl);
  bgOriginalUrl = URL.createObjectURL(datei);
  bgErgebnis = null;
  editorOeffnen(null);
}

$("bg-bearbeiten").addEventListener("click", () => { bgFehler(""); editorOeffnen(bgErgebnis); });
$("ed-ok").addEventListener("click", editorUebernehmen);
$("ed-abbruch").addEventListener("click", () => editorSchliessen(true));
$("datei-manuell").addEventListener("change", (ev) => {
  const bild = [...ev.target.files].find(istBild);
  ev.target.value = "";
  if (bild) manuellStarten(bild);
});

/* ---------- Start ---------- */

zeigeReiter(location.hash === "#hintergrund" ? "hintergrund" : "komprimieren");
