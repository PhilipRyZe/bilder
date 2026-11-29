// Editor zum Nachbearbeiten der Freistellung (Pinsel, Wiederherstellen, Zauberstab)
//
// Aufbau: Die Farben des Originalbilds bleiben unverändert. Bearbeitet wird nur eine
// "Maske" (pro Pixel ein Wert von 0 = durchsichtig bis 255 = sichtbar).

const MAX_SEITE = 2500;   // zum Bearbeiten werden größere Bilder verkleinert angezeigt
const MAX_UNDO = 15;
const ZOOMSTUFEN = [1, 1.5, 2, 3, 4, 6];

const $ = (id) => document.getElementById(id);

export class BildEditor {
  constructor() {
    this.canvas = $("ed-canvas");
    this.ctx = this.canvas.getContext("2d");
    this.flaeche = $("ed-flaeche");
    this.wrap = $("ed-wrap");
    this.ring = $("ed-ring");

    this.werkzeug = "entfernen";
    this.groesse = 40;
    this.weich = 30;
    this.toleranz = 25;
    this.global = false;
    this.zoom = 1;

    this.original = null;
    this.anzeige = null;
    this.maske = null;
    this.undoStapel = [];
    this.redoStapel = [];
    this.aktiv = false;
    this.letzt = null;
    this.schmutz = null;
    this.offen = false;

    this.bindeEreignisse();
    this.werkzeugSetzen("entfernen");
  }

  /* ---------- Öffnen und Schließen ---------- */

  // Gibt true zurück, wenn die übergebene Maske (z. B. von der KI) übernommen wurde
  async oeffne(originalBlob, maskeBlob) {
    this.schliesse();

    const bmp = await createImageBitmap(originalBlob);
    this.original = bmp;

    const s = Math.min(1, MAX_SEITE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * s));
    const h = Math.max(1, Math.round(bmp.height * s));
    this.w = w;
    this.h = h;

    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const cx = c.getContext("2d", { willReadFrequently: true });
    cx.imageSmoothingQuality = "high";
    cx.drawImage(bmp, 0, 0, w, h);
    this.anzeige = cx.getImageData(0, 0, w, h);

    this.maske = new Uint8Array(w * h);
    let uebernommen = true;
    let maskeGelesen = false;

    if (maskeBlob) {
      const mb = await createImageBitmap(maskeBlob);
      const abweichung = Math.abs(mb.width / mb.height - bmp.width / bmp.height);
      if (abweichung > 0.01) {
        uebernommen = false; // z. B. gedrehtes Foto: Maske passt nicht zum Bild
      } else {
        cx.clearRect(0, 0, w, h);
        cx.drawImage(mb, 0, 0, w, h);
        const m = cx.getImageData(0, 0, w, h).data;
        for (let i = 0; i < w * h; i++) this.maske[i] = m[i * 4 + 3];
        maskeGelesen = true;
      }
      if (mb.close) mb.close();
    }

    if (!maskeGelesen) {
      // ohne KI: alles sichtbar (bereits vorhandene Transparenz bleibt erhalten)
      const d = this.anzeige.data;
      for (let i = 0; i < w * h; i++) this.maske[i] = d[i * 4 + 3];
    }

    this.canvas.width = w;
    this.canvas.height = h;
    this.neuZeichnen();
    this.undoStapel = [];
    this.redoStapel = [];
    this.zoomSetzen(1);
    this.flaeche.scrollTo(0, 0);
    this.knoepfeAktualisieren();
    this.offen = true;
    return uebernommen;
  }

  schliesse() {
    if (this.original && this.original.close) this.original.close();
    this.original = null;
    this.anzeige = null;
    this.maske = null;
    this.undoStapel = [];
    this.redoStapel = [];
    this.aktiv = false;
    this.offen = false;
    this.ring.hidden = true;
  }

  /* ---------- Ergebnis ---------- */

  // PNG in der Auflösung des Originals, auch wenn die Anzeige verkleinert war
  async exportiere() {
    const { w, h } = this;
    const W = this.original.width;
    const H = this.original.height;

    const mc = document.createElement("canvas");
    mc.width = w;
    mc.height = h;
    const mctx = mc.getContext("2d");
    const md = mctx.createImageData(w, h);
    for (let i = 0; i < w * h; i++) {
      md.data[i * 4] = 255;
      md.data[i * 4 + 1] = 255;
      md.data[i * 4 + 2] = 255;
      md.data[i * 4 + 3] = this.maske[i];
    }
    mctx.putImageData(md, 0, 0);

    const gc = document.createElement("canvas");
    gc.width = W;
    gc.height = H;
    const gctx = gc.getContext("2d", { willReadFrequently: true });
    gctx.imageSmoothingQuality = "high";
    gctx.drawImage(mc, 0, 0, W, H);
    const maskeGross = gctx.getImageData(0, 0, W, H).data;

    gctx.clearRect(0, 0, W, H);
    gctx.drawImage(this.original, 0, 0);
    const bild = gctx.getImageData(0, 0, W, H);
    for (let i = 0; i < W * H; i++) bild.data[i * 4 + 3] = maskeGross[i * 4 + 3];
    gctx.putImageData(bild, 0, 0);

    return new Promise((ok) => gc.toBlob(ok, "image/png"));
  }

  /* ---------- Zeichnen ---------- */

  neuZeichnen() {
    const d = this.anzeige.data;
    const m = this.maske;
    for (let i = 0; i < m.length; i++) d[i * 4 + 3] = m[i];
    this.ctx.putImageData(this.anzeige, 0, 0);
  }

  // Aktualisiert nur den Bereich, der sich beim letzten Pinselstrich geändert hat
  flush() {
    if (!this.schmutz) return;
    const { x0, y0, x1, y1 } = this.schmutz;
    this.ctx.putImageData(this.anzeige, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
    this.schmutz = null;
  }

  dab(cx, cy) {
    const { w, h } = this;
    const r = this.groesse / 2;
    const harter = 1 - this.weich / 100; // Anteil des Radius, der ganz hart bleibt
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(w - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(h - 1, Math.ceil(cy + r));
    const entfernen = this.werkzeug === "entfernen";
    const m = this.maske;
    const d = this.anzeige.data;

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const abstand = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (abstand > r) continue;
        let f = 1;
        if (abstand > r * harter) {
          f = 1 - (abstand - r * harter) / Math.max(r * (1 - harter), 1e-6);
          f = f * f * (3 - 2 * f);
        }
        const p = y * w + x;
        m[p] = Math.round(entfernen ? m[p] * (1 - f) : m[p] + (255 - m[p]) * f);
        d[p * 4 + 3] = m[p];
      }
    }

    if (!this.schmutz) this.schmutz = { x0, y0, x1, y1 };
    else {
      this.schmutz.x0 = Math.min(this.schmutz.x0, x0);
      this.schmutz.y0 = Math.min(this.schmutz.y0, y0);
      this.schmutz.x1 = Math.max(this.schmutz.x1, x1);
      this.schmutz.y1 = Math.max(this.schmutz.y1, y1);
    }
  }

  zauberstab(px, py) {
    const { w, h } = this;
    const d = this.anzeige.data;
    const m = this.maske;
    px = Math.min(w - 1, Math.max(0, px));
    py = Math.min(h - 1, Math.max(0, py));

    const i0 = (py * w + px) * 4;
    const r0 = d[i0];
    const g0 = d[i0 + 1];
    const b0 = d[i0 + 2];
    const grenze = (this.toleranz * 2.2) ** 2;
    const passt = (p) => {
      const i = p * 4;
      const dr = d[i] - r0;
      const dg = d[i + 1] - g0;
      const db = d[i + 2] - b0;
      return dr * dr + dg * dg + db * db <= grenze;
    };

    if (this.global) {
      for (let p = 0; p < w * h; p++) if (passt(p)) m[p] = 0;
    } else {
      const besucht = new Uint8Array(w * h);
      const stapel = new Int32Array(w * h);
      let n = 0;
      const start = py * w + px;
      stapel[n++] = start;
      besucht[start] = 1;
      while (n > 0) {
        const p = stapel[--n];
        if (!passt(p)) continue;
        m[p] = 0;
        const x = p % w;
        const y = (p - x) / w;
        if (x > 0 && !besucht[p - 1]) { besucht[p - 1] = 1; stapel[n++] = p - 1; }
        if (x < w - 1 && !besucht[p + 1]) { besucht[p + 1] = 1; stapel[n++] = p + 1; }
        if (y > 0 && !besucht[p - w]) { besucht[p - w] = 1; stapel[n++] = p - w; }
        if (y < h - 1 && !besucht[p + w]) { besucht[p + w] = 1; stapel[n++] = p + w; }
      }
    }
    this.neuZeichnen();
  }

  /* ---------- Rückgängig ---------- */

  sichereUndo() {
    this.undoStapel.push(this.maske.slice());
    if (this.undoStapel.length > MAX_UNDO) this.undoStapel.shift();
    this.redoStapel.length = 0;
    this.knoepfeAktualisieren();
  }

  rueckgaengig() {
    if (!this.offen || !this.undoStapel.length) return;
    this.redoStapel.push(this.maske.slice());
    this.maske.set(this.undoStapel.pop());
    this.neuZeichnen();
    this.knoepfeAktualisieren();
  }

  wiederholen() {
    if (!this.offen || !this.redoStapel.length) return;
    this.undoStapel.push(this.maske.slice());
    this.maske.set(this.redoStapel.pop());
    this.neuZeichnen();
    this.knoepfeAktualisieren();
  }

  knoepfeAktualisieren() {
    $("ed-undo").disabled = !this.undoStapel.length;
    $("ed-redo").disabled = !this.redoStapel.length;
  }

  /* ---------- Zoom ---------- */

  zoomSetzen(z) {
    this.zoom = z;
    this.wrap.style.width = z * 100 + "%";
    $("ed-zoom-wert").textContent = Math.round(z * 100) + " %";
    $("ed-zoom-minus").disabled = z <= ZOOMSTUFEN[0];
    $("ed-zoom-plus").disabled = z >= ZOOMSTUFEN[ZOOMSTUFEN.length - 1];
  }

  zoomSchritt(richtung) {
    const i = ZOOMSTUFEN.indexOf(this.zoom);
    const neu = Math.min(ZOOMSTUFEN.length - 1, Math.max(0, i + richtung));
    this.zoomSetzen(ZOOMSTUFEN[neu]);
  }

  /* ---------- Werkzeuge ---------- */

  werkzeugSetzen(name) {
    this.werkzeug = name;
    for (const k of document.querySelectorAll("#bg-editor [data-werkzeug]")) {
      k.setAttribute("aria-pressed", String(k.dataset.werkzeug === name));
    }
    const pinsel = name === "entfernen" || name === "wiederherstellen";
    $("ed-opt-groesse").hidden = !pinsel;
    $("ed-opt-weich").hidden = !pinsel;
    $("ed-opt-toleranz").hidden = name !== "zauberstab";
    $("ed-opt-global").hidden = name !== "zauberstab";
    this.canvas.style.cursor = name === "hand" ? "grab" : "crosshair";
    this.ring.hidden = true;
  }

  /* ---------- Zeiger (Maus, Finger, Stift) ---------- */

  bildKoordinaten(e) {
    const r = this.canvas.getBoundingClientRect();
    return [((e.clientX - r.left) * this.w) / r.width, ((e.clientY - r.top) * this.h) / r.height];
  }

  zeigeRing(e) {
    const pinsel = this.werkzeug === "entfernen" || this.werkzeug === "wiederherstellen";
    if (!pinsel || (e.pointerType === "touch" && !this.aktiv)) {
      this.ring.hidden = true;
      return;
    }
    const r = this.canvas.getBoundingClientRect();
    const groesse = (this.groesse * r.width) / this.w;
    this.ring.style.width = groesse + "px";
    this.ring.style.height = groesse + "px";
    this.ring.style.left = e.clientX - r.left + "px";
    this.ring.style.top = e.clientY - r.top + "px";
    this.ring.hidden = false;
  }

  zeigerAb(e) {
    if (!this.offen || e.button > 0) return;
    e.preventDefault();
    this.canvas.setPointerCapture(e.pointerId);
    this.aktiv = true;

    if (this.werkzeug === "hand") {
      this.letzt = [e.clientX, e.clientY];
      this.canvas.style.cursor = "grabbing";
      return;
    }

    const [x, y] = this.bildKoordinaten(e);
    this.sichereUndo();
    if (this.werkzeug === "zauberstab") {
      this.zauberstab(Math.floor(x), Math.floor(y));
      this.aktiv = false;
      return;
    }
    this.letzt = [x, y];
    this.dab(x, y);
    this.flush();
    this.zeigeRing(e);
  }

  zeigerBewegt(e) {
    if (!this.offen) return;
    this.zeigeRing(e);
    if (!this.aktiv) return;

    if (this.werkzeug === "hand") {
      this.flaeche.scrollLeft -= e.clientX - this.letzt[0];
      this.flaeche.scrollTop -= e.clientY - this.letzt[1];
      this.letzt = [e.clientX, e.clientY];
      return;
    }
    if (this.werkzeug === "zauberstab") return;

    const [x, y] = this.bildKoordinaten(e);
    const [lx, ly] = this.letzt;
    const abstand = Math.hypot(x - lx, y - ly);
    const schritt = Math.max(1, this.groesse * 0.2);
    const n = Math.floor(abstand / schritt);
    if (n < 1) return;
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      this.dab(lx + (x - lx) * t, ly + (y - ly) * t);
    }
    this.letzt = [x, y];
    this.flush();
  }

  zeigerAuf() {
    this.aktiv = false;
    if (this.werkzeug === "hand") this.canvas.style.cursor = "grab";
  }

  /* ---------- Ereignisse ---------- */

  bindeEreignisse() {
    const c = this.canvas;
    c.addEventListener("pointerdown", (e) => this.zeigerAb(e));
    c.addEventListener("pointermove", (e) => this.zeigerBewegt(e));
    c.addEventListener("pointerup", () => this.zeigerAuf());
    c.addEventListener("pointercancel", () => this.zeigerAuf());
    c.addEventListener("pointerleave", () => { if (!this.aktiv) this.ring.hidden = true; });

    for (const k of document.querySelectorAll("#bg-editor [data-werkzeug]")) {
      k.addEventListener("click", () => this.werkzeugSetzen(k.dataset.werkzeug));
    }

    $("ed-undo").addEventListener("click", () => this.rueckgaengig());
    $("ed-redo").addEventListener("click", () => this.wiederholen());
    $("ed-zoom-minus").addEventListener("click", () => this.zoomSchritt(-1));
    $("ed-zoom-plus").addEventListener("click", () => this.zoomSchritt(1));

    $("ed-groesse").addEventListener("input", (e) => {
      this.groesse = Number(e.target.value);
      $("ed-groesse-wert").textContent = e.target.value;
    });
    $("ed-weich").addEventListener("input", (e) => {
      this.weich = Number(e.target.value);
      $("ed-weich-wert").textContent = e.target.value;
    });
    $("ed-toleranz").addEventListener("input", (e) => {
      this.toleranz = Number(e.target.value);
      $("ed-toleranz-wert").textContent = e.target.value;
    });
    $("ed-global").addEventListener("change", (e) => {
      this.global = e.target.checked;
    });

    document.addEventListener("keydown", (e) => {
      if (!this.offen || !(e.ctrlKey || e.metaKey)) return;
      const taste = e.key.toLowerCase();
      if (taste === "z" && !e.shiftKey) { e.preventDefault(); this.rueckgaengig(); }
      else if (taste === "y" || (taste === "z" && e.shiftKey)) { e.preventDefault(); this.wiederholen(); }
    });
  }
}
