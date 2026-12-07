/* Preview Match Studio — pages « photo joueur » : photo(s) de joueur détourée(s) par IA et posée(s) sur un template.
   La mise en page vient de <body data-layout="…"> et de playerLayouts (js/config.js) : joueurs placés
   librement (player.html, player2.html) ou cases fixes (ballondor.html). */
(() => {
  'use strict';

  const CFG = window.APP_CONFIG;
  const I18N = window.APP_I18N;
  const SPORT = 'nba';
  const LAYOUT_ID = CFG.playerLayouts[document.body.dataset.layout] ? document.body.dataset.layout : 'player';
  const BASE_LAYOUT = CFG.playerLayouts[LAYOUT_ID];
  // Format de l'image : celui du layout (16:9), ou un format proposé au site choisi (BASE_LAYOUT.formats,
  // ex. 3:2 pour Topmercato) qui remplace taille, template, titre, logo et cases — voir applyFormat
  let FORMAT = null;
  let LAYOUT = BASE_LAYOUT;
  let W = CFG.width;
  let H = CFG.height;
  let SLOTS = LAYOUT.slots || null; // cases fixes : chaque joueur est posé sur le sol de sa case
  const COUNT = SLOTS ? SLOTS.length : Math.min(2, Math.max(1, LAYOUT.players || 1));
  const OPTIONAL_LOGO = LAYOUT.siteLogo === 'optional';
  let TITLE = LAYOUT.title || null; // titre facultatif (page Ballon d'Or)
  const NAME_SIZE = 28; // taille des noms sous les cases (réduite si le nom est plus large que la case)
  // Ambiances de lumière proposées (réglages dans js/config.js)
  const LOOKS = CFG.lightLooks;
  // Moteur de détourage : IMG.LY Background Removal (licence AGPL), exécuté dans le navigateur.
  // Le modèle est téléchargé depuis le CDN d'IMG.LY au premier usage, puis gardé en cache.
  const ENGINE_URL = 'https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm';
  const PHOTO_MAX = 2400; // photos plus grandes réduites avant détourage (plus rapide, même rendu)
  const CUTOUT_MAX = 2000;
  const MIME = { jpeg: 'image/jpeg', webp: 'image/webp', png: 'image/png' };
  const EXT = { 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/png': '.png' };
  const QUALITY = 0.92;
  const SNAP = 10;
  // Position horizontale (centre du joueur) des boutons « À gauche / Au centre / À droite »
  let ANCHORS = { left: 330, center: W / 2, right: W - 330 };
  // Position de départ de chaque joueur, et largeur maximale à 100 % (en part de l'image)
  const START = COUNT === 1 ? ['left'] : ['left', 'right'];
  const MAX_WIDTH = COUNT === 1 ? 0.6 : 0.45;
  const startX = (i) => (SLOTS ? SLOTS[i].x : ANCHORS[START[i]]);
  // Nom sous la case : position mémorisée, sinon le centre de la zone prévue dans la config
  const nameZone = (i) => (SLOTS && SLOTS[i].name) || null;
  // Positions du titre et des noms enregistrées pour chaque format (16:9 : clés d'origine, sans suffixe)
  const fmtKey = (key) => (FORMAT ? `${key}@${FORMAT.id}` : key);
  const nameStart = (i) => (nameZone(i) ? prefs.get(fmtKey(`${LAYOUT_ID}:namePos:${i}`), null) || { x: nameZone(i).x, y: nameZone(i).y } : { x: 0, y: 0 });
  const floorY = (i) => (SLOTS ? SLOTS[i].floor : H);

  // ---------- Utilitaires ----------
  const $ = (sel, root = document) => root.querySelector(sel);
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const slugify = (str) => str.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .split(/[^a-z0-9]+/).filter(Boolean).join('-');

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Image introuvable : ${src}`));
      img.src = src;
    });
  }

  async function loadBlobImage(blob) {
    const url = URL.createObjectURL(blob);
    try { return await loadImage(url); } finally { URL.revokeObjectURL(url); }
  }

  const imgSize = (img) => ({ w: img.naturalWidth || img.width || 512, h: img.naturalHeight || img.height || 512 });

  const canvasToBlob = (c, type, quality) => new Promise((resolve, reject) => {
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('export vide'))), type, quality);
  });

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
    else ctx.rect(x, y, w, h);
  }

  // Recadre une image sur ses pixels non transparents (le détourage garde la taille de la photo).
  function trimTransparent(img, max) {
    const { w, h } = imgSize(img);
    const probe = Math.min(1, 800 / Math.max(w, h));
    const pw = Math.max(1, Math.round(w * probe));
    const ph = Math.max(1, Math.round(h * probe));
    const pc = document.createElement('canvas');
    pc.width = pw;
    pc.height = ph;
    const px = pc.getContext('2d', { willReadFrequently: true });
    px.drawImage(img, 0, 0, pw, ph);
    const data = px.getImageData(0, 0, pw, ph).data;
    let minX = pw;
    let minY = ph;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < ph; y++) {
      for (let x = 0; x < pw; x++) {
        if (data[(y * pw + x) * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null; // rien de détouré
    const sx = Math.max(0, (minX - 1) / probe);
    const sy = Math.max(0, (minY - 1) / probe);
    const sw = Math.min(w, (maxX + 2) / probe) - sx;
    const sh = Math.min(h, (maxY + 2) / probe) - sy;
    const out = Math.min(1, max / Math.max(sw, sh));
    const oc = document.createElement('canvas');
    oc.width = Math.max(1, Math.round(sw * out));
    oc.height = Math.max(1, Math.round(sh * out));
    const ox = oc.getContext('2d');
    ox.imageSmoothingQuality = 'high';
    ox.drawImage(img, sx, sy, sw, sh, 0, 0, oc.width, oc.height);
    return oc;
  }

  // Rend opaques les zones que le modèle a laissées semi-transparentes à l'intérieur du joueur
  // (ex. maillot jaune sur parquet jaune). Les bords fins (cheveux) gardent leur dégradé.
  function hardenAlpha(src) {
    const c = document.createElement('canvas');
    c.width = src.width;
    c.height = src.height;
    const x = c.getContext('2d');
    x.drawImage(src, 0, 0);
    const img = x.getImageData(0, 0, c.width, c.height);
    const p = img.data;
    const lo = 0.06 * 255;
    const hi = 0.45 * 255;
    for (let i = 3; i < p.length; i += 4) p[i] = clamp(Math.round(((p[i] - lo) / (hi - lo)) * 255), 0, 255);
    x.putImageData(img, 0, 0);
    return c;
  }

  // Rogne le contour du joueur de « radius » pixels, en douceur (bord adouci sur ~1,5 px) :
  // supprime le liseré de fond et les mèches fantômes laissés par le modèle. Les bords de la photo
  // (joueur coupé par le cadre, en bas) ne sont pas rognés.
  function erodeAlpha(src, radius) {
    const w = src.width;
    const h = src.height;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const x = c.getContext('2d');
    x.drawImage(src, 0, 0);
    const img = x.getImageData(0, 0, w, h);
    const p = img.data;
    const d = edgeDistance(p, w, h);
    for (let i = 0; i < d.length; i++) p[i * 4 + 3] = Math.round(p[i * 4 + 3] * clamp((d[i] - radius + 0.5) / 1.5, 0, 1));
    x.putImageData(img, 0, 0);
    return c;
  }

  // Distance (px) de chaque pixel au fond le plus proche, d'après la transparence (transformée de distance
  // en deux passes). Les bords de l'image ne comptent pas comme du fond.
  function edgeDistance(p, w, h) {
    const d = new Float32Array(w * h);
    for (let i = 0; i < d.length; i++) d[i] = p[i * 4 + 3] < 128 ? 0 : 1e9;
    const D = Math.SQRT2;
    for (let y = 0; y < h; y++) {
      for (let col = 0; col < w; col++) {
        const i = y * w + col;
        let v = d[i];
        if (!v) continue;
        if (col > 0) v = Math.min(v, d[i - 1] + 1);
        if (y > 0) {
          v = Math.min(v, d[i - w] + 1);
          if (col > 0) v = Math.min(v, d[i - w - 1] + D);
          if (col < w - 1) v = Math.min(v, d[i - w + 1] + D);
        }
        d[i] = v;
      }
    }
    for (let y = h - 1; y >= 0; y--) {
      for (let col = w - 1; col >= 0; col--) {
        const i = y * w + col;
        let v = d[i];
        if (!v) continue;
        if (col < w - 1) v = Math.min(v, d[i + 1] + 1);
        if (y < h - 1) {
          v = Math.min(v, d[i + w] + 1);
          if (col < w - 1) v = Math.min(v, d[i + w + 1] + D);
          if (col > 0) v = Math.min(v, d[i + w - 1] + D);
        }
        d[i] = v;
      }
    }
    return d;
  }

  const edgeDistanceOf = (src) => {
    const x = Object.assign(document.createElement('canvas'), { width: src.width, height: src.height }).getContext('2d');
    x.drawImage(src, 0, 0);
    return edgeDistance(x.getImageData(0, 0, src.width, src.height).data, src.width, src.height);
  };

  // Luminosité moyenne (0 à 1) des pixels bien opaques du joueur, mesurée sur une version réduite
  function meanLuma(src) {
    const k = Math.min(1, 400 / Math.max(src.width, src.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(src.width * k));
    c.height = Math.max(1, Math.round(src.height * k));
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(src, 0, 0, c.width, c.height);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let sum = 0;
    let count = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] > 200) {
        sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        count++;
      }
    }
    return count ? sum / count / 255 : null;
  }

  const smooth = (t) => { const u = clamp(t, 0, 1); return u * u * (3 - 2 * u); };
  const hexToRgb = (hex) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16) / 255);

  // Couleur de la lumière du décor : moyenne des pixels lumineux du template, normalisée (canal max = 1).
  // Sur le fond Ballon d'Or, c'est un or chaud ; sur un fond neutre, presque du blanc.
  function ambientColor(img) {
    if (!img) return [1, 1, 1];
    const { w, h } = imgSize(img);
    const k = 160 / Math.max(w, h);
    const x = Object.assign(document.createElement('canvas'), { width: Math.round(w * k), height: Math.round(h * k) })
      .getContext('2d', { willReadFrequently: true });
    x.drawImage(img, 0, 0, x.canvas.width, x.canvas.height);
    const d = x.getImageData(0, 0, x.canvas.width, x.canvas.height).data;
    let r = 0;
    let g = 0;
    let b = 0;
    for (let i = 0; i < d.length; i += 4) {
      const L = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
      if (L < 0.45) continue;
      r += d[i] * L;
      g += d[i + 1] * L;
      b += d[i + 2] * L;
    }
    const m = Math.max(r, g, b);
    return m ? [r / m, g / m, b / m] : [1, 1, 1];
  }

  // Ambiance de lumière (CFG.lightLooks) appliquée au joueur détouré, dosée par « s » (0 à 1) :
  // exposition ramenée à la luminosité visée (harmonise les joueurs entre eux), contraste en S, couleurs,
  // teinte du décor dans les hautes lumières, liseré de lumière sur le contour (plus marqué en haut,
  // comme un projecteur), bas du joueur assombri pour l'ancrer au sol.
  //   luma : luminosité moyenne du joueur ; ambient : couleur de la lumière du décor [r, g, b]
  //   edge : distances au fond (edgeDistance) quand l'ambiance a un liseré ; rimPx : largeur du liseré
  function applyLook(src, look, { s, luma, ambient, edge, rimPx }) {
    const w = src.width;
    const h = src.height;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const x = c.getContext('2d');
    x.drawImage(src, 0, 0);
    const img = x.getImageData(0, 0, w, h);
    const p = img.data;
    const mix = (a, b) => a + (b - a) * s;
    // Courbe des tons : gamma d'exposition puis contraste en S (le noir et le blanc restent en place).
    // Harmonisation : un joueur sombre est bien éclairci, un joueur clair à peine assombri (sinon un
    // maillot blanc ferait noircir le visage) ; puis l'exposition propre à l'ambiance.
    const harmonize = look.luma && luma ? clamp(Math.log(look.luma) / Math.log(luma), 0.55, 1.3) : 1;
    const gamma = mix(1, harmonize * 2 ** -(look.exposure || 0));
    const k = mix(1, look.contrast || 1);
    const lut = new Float32Array(256);
    for (let v = 0; v < 256; v++) {
      const t = (v / 255) ** gamma;
      lut[v] = t < 0.5 ? 0.5 * (2 * t) ** k : 1 - 0.5 * (2 * (1 - t)) ** k;
    }
    const sat = mix(1, look.saturation || 1);
    const warm = (look.warmth || 0) * s;
    const grade = (look.grade || 0) * s;
    const [ar, ag, ab] = ambient;
    const aL = 0.299 * ar + 0.587 * ag + 0.114 * ab || 1;
    const rim = look.rim && edge ? look.rim : null;
    // Liseré couleur du décor adouci vers le blanc : une lumière chaude plutôt qu'un aplat orangé
    const rc = rim ? (rim.color === 'ambient' ? ambient.map((v) => v + (1 - v) * 0.35) : hexToRgb(rim.color)) : null;
    const rimK = rim ? rim.strength * s : 0;
    const ground = (look.ground || 0) * s;
    for (let y = 0; y < h; y++) {
      const fy = y / h;
      const top = 1 - 0.55 * fy;
      const low = 1 - ground * smooth((fy - 0.7) / 0.3);
      for (let col = 0; col < w; col++) {
        const j = y * w + col;
        const i = j * 4;
        if (!p[i + 3]) continue;
        let r = lut[p[i]];
        let g = lut[p[i + 1]];
        let b = lut[p[i + 2]];
        const L = 0.299 * r + 0.587 * g + 0.114 * b;
        r = (L + (r - L) * sat) * (1 + warm);
        g = L + (g - L) * sat;
        b = (L + (b - L) * sat) * (1 - warm);
        if (grade) {
          const t = grade * L * L;
          r += ((L * ar) / aL - r) * t;
          g += ((L * ag) / aL - g) * t;
          b += ((L * ab) / aL - b) * t;
        }
        if (rimK) {
          const e = rimK * top * Math.exp(-edge[j] / rimPx);
          r = 1 - (1 - r) * (1 - rc[0] * e);
          g = 1 - (1 - g) * (1 - rc[1] * e);
          b = 1 - (1 - b) * (1 - rc[2] * e);
        }
        p[i] = r * low * 255;
        p[i + 1] = g * low * 255;
        p[i + 2] = b * low * 255;
      }
    }
    x.putImageData(img, 0, 0);
    return c;
  }

  // ---------- Flou gaussien sur un plan de valeurs (Float32Array w × h) ----------
  // Petits rayons : noyau gaussien exact ; grands rayons : trois flous en boîte (même rendu, bien plus rapide).
  // Les bords de l'image sont prolongés (ils ne s'assombrissent pas et ne deviennent pas transparents).
  function gaussKernel(sigma) {
    const r = Math.max(1, Math.ceil(sigma * 3));
    const k = new Float32Array(2 * r + 1);
    let sum = 0;
    for (let j = -r; j <= r; j++) {
      k[j + r] = Math.exp(-(j * j) / (2 * sigma * sigma));
      sum += k[j + r];
    }
    return k.map((v) => v / sum);
  }

  function convolve(src, dst, w, h, k, vertical) {
    const r = (k.length - 1) / 2;
    const [len, lines, step, stride] = vertical ? [h, w, w, 1] : [w, h, 1, w];
    for (let line = 0; line < lines; line++) {
      const base = line * stride;
      for (let pos = 0; pos < len; pos++) {
        let s = 0;
        for (let j = -r; j <= r; j++) {
          const q = pos + j < 0 ? 0 : pos + j >= len ? len - 1 : pos + j;
          s += src[base + q * step] * k[j + r];
        }
        dst[base + pos * step] = s;
      }
    }
  }

  function boxBlur(src, dst, w, h, r, vertical) {
    const [len, lines, step, stride] = vertical ? [h, w, w, 1] : [w, h, 1, w];
    const inv = 1 / (2 * r + 1);
    for (let line = 0; line < lines; line++) {
      const base = line * stride;
      const at = (q) => src[base + (q < 0 ? 0 : q >= len ? len - 1 : q) * step];
      let acc = at(0) * (r + 1);
      for (let q = 1; q <= r; q++) acc += at(q);
      for (let pos = 0; pos < len; pos++) {
        dst[base + pos * step] = acc * inv;
        acc += at(pos + r + 1) - at(pos - r);
      }
    }
  }

  function blurPlane(src, w, h, sigma) {
    const out = Float32Array.from(src);
    if (!(sigma > 0.3)) return out;
    const tmp = new Float32Array(src.length);
    if (sigma <= 2.5) {
      const k = gaussKernel(sigma);
      convolve(out, tmp, w, h, k, false);
      convolve(tmp, out, w, h, k, true);
      return out;
    }
    // Largeurs des trois boîtes équivalentes au flou gaussien
    const ideal = Math.sqrt(4 * sigma * sigma + 1);
    let wl = Math.floor(ideal);
    if (wl % 2 === 0) wl--;
    const m = Math.round((12 * sigma * sigma - 3 * wl * wl - 12 * wl - 9) / (-4 * wl - 4));
    for (let n = 0; n < 3; n++) {
      const r = ((n < m ? wl : wl + 2) - 1) / 2;
      boxBlur(out, tmp, w, h, r, false);
      boxBlur(tmp, out, w, h, r, true);
    }
    return out;
  }

  // « Améliorer la qualité du joueur » (pages qui proposent l'option) :
  //   - petite photo affichée agrandie : agrandie d'abord avec un lissage de qualité, le reste se fait à
  //     cette résolution ;
  //   - contours (edges, 0 à 1) : bord lissé (plus de marches d'escalier ni de mèches fantômes) puis
  //     resserré, et couleur du fond retirée du liseré (remplacée par celle du joueur, juste à côté) ;
  //   - traits (sharp, 0 à 1) : netteté sur la luminosité seule (pas de franges colorées), avec un seuil
  //     pour ne pas accentuer le grain, et un peu de clarté (micro-contraste) dans les tons moyens.
  // Les rayons sont exprimés en pixels de l'image finale ; k = pixels de l'image finale par pixel de la
  // photo quand le joueur est à 100 %.
  function enhancePlayer(src, { sharp, edges, k }) {
    const up = k > 1.05 ? Math.min(2, k * 1.25, 2600 / Math.max(src.width, src.height)) : 1;
    const w = Math.max(1, Math.round(src.width * up));
    const h = Math.max(1, Math.round(src.height * up));
    const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const x = c.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingQuality = 'high';
    x.drawImage(src, 0, 0, w, h);
    const px = (outPx) => (outPx * w) / src.width / k; // pixels de l'image finale → pixels de travail
    const img = x.getImageData(0, 0, w, h);
    const p = img.data;
    const n = w * h;
    const a0 = new Float32Array(n);
    for (let j = 0; j < n; j++) a0[j] = p[j * 4 + 3] / 255;
    let a = a0;

    if (edges > 0) {
      // Bord lissé puis resserré autour de 50 % d'opacité : un contour net, sans escalier
      const sm = blurPlane(a0, w, h, px(0.35 + 0.45 * edges));
      const gain = 1 + 2.2 * edges;
      a = new Float32Array(n);
      for (let j = 0; j < n; j++) a[j] = clamp((sm[j] - 0.5) * gain + 0.5, 0, 1);
      // Liseré : couleur moyenne des pixels bien opaques du joueur tout proches
      const wt = new Float32Array(n);
      const R = new Float32Array(n);
      const G = new Float32Array(n);
      const B = new Float32Array(n);
      for (let j = 0; j < n; j++) {
        const v = smooth((a0[j] - 0.8) / 0.2);
        wt[j] = v;
        R[j] = p[j * 4] * v;
        G[j] = p[j * 4 + 1] * v;
        B[j] = p[j * 4 + 2] * v;
      }
      const sd = px(2.5);
      const bw = blurPlane(wt, w, h, sd);
      const br = blurPlane(R, w, h, sd);
      const bg = blurPlane(G, w, h, sd);
      const bb = blurPlane(B, w, h, sd);
      const dec = Math.min(1, edges * 2);
      for (let j = 0; j < n; j++) {
        if (!a[j]) continue;
        if (bw[j] < 0.02) {
          if (a0[j] < 0.05) a[j] = 0; // pixel du fond sans couleur de joueur à proximité
          continue;
        }
        // Pixels presque transparents à l'origine : leur couleur est celle du fond, toujours remplacée
        const tt = a0[j] < 0.05 ? 1 : dec * clamp((1 - a0[j]) * 2, 0, 1);
        if (!tt) continue;
        const i = j * 4;
        p[i] += (br[j] / bw[j] - p[i]) * tt;
        p[i + 1] += (bg[j] / bw[j] - p[i + 1]) * tt;
        p[i + 2] += (bb[j] / bw[j] - p[i + 2]) * tt;
      }
    }

    if (sharp > 0) {
      // Luminosité pondérée par l'opacité : le fond transparent n'entre pas dans les moyennes (pas de halo)
      const L = new Float32Array(n);
      const La = new Float32Array(n);
      for (let j = 0; j < n; j++) {
        const i = j * 4;
        L[j] = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
        La[j] = L[j] * a[j];
      }
      const s1 = px(0.8);
      const fa = blurPlane(a, w, h, s1);
      const fl = blurPlane(La, w, h, s1);
      const s2 = px(8);
      const ca = blurPlane(a, w, h, s2);
      const cl = blurPlane(La, w, h, s2);
      const amount = 1.5 * sharp;
      const clarity = 0.15 * sharp;
      const thr = 4; // écarts plus petits (grain, compression JPEG) à peine accentués
      for (let j = 0; j < n; j++) {
        if (!a[j]) continue;
        let d = L[j] - fl[j] / Math.max(fa[j], 1e-4);
        d *= smooth(Math.abs(d) / thr);
        const m = (2 * L[j]) / 255 - 1;
        const dl = clamp(amount * d + clarity * (1 - m * m) * (L[j] - cl[j] / Math.max(ca[j], 1e-4)), -50, 50);
        const i = j * 4;
        p[i] += dl;
        p[i + 1] += dl;
        p[i + 2] += dl;
      }
    }

    for (let j = 0; j < n; j++) p[j * 4 + 3] = Math.round(a[j] * 255);
    x.putImageData(img, 0, 0);
    return c;
  }

  // Retire le fond uni (blanc le plus souvent) relié aux bords d'un logo : remplissage depuis les bords, puis bord
  // du logo adouci et débarrassé du reflet du fond. null si le logo est déjà transparent ou sans fond uni.
  function keyBackground(src) {
    const w = src.width;
    const h = src.height;
    const n = w * h;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const cx = c.getContext('2d', { willReadFrequently: true });
    cx.drawImage(src, 0, 0);
    const img = cx.getImageData(0, 0, w, h);
    const d = img.data;
    const border = [];
    for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
    for (let y = 1; y < h - 1; y++) border.push(y * w, y * w + w - 1);
    if (border.filter((i) => d[i * 4 + 3] < 200).length > border.length * 0.1) return null;
    // Couleur du fond : la plus fréquente sur les bords (par paliers de 16 niveaux), moyennée
    const bins = new Map();
    border.forEach((i) => {
      const k = ((d[i * 4] >> 4) << 8) | ((d[i * 4 + 1] >> 4) << 4) | (d[i * 4 + 2] >> 4);
      const b = bins.get(k) || [0, 0, 0, 0];
      b[0] += d[i * 4];
      b[1] += d[i * 4 + 1];
      b[2] += d[i * 4 + 2];
      b[3]++;
      bins.set(k, b);
    });
    const top = [...bins.values()].sort((a, b) => b[3] - a[3])[0];
    if (top[3] < border.length * 0.3) return null;
    const bg = [top[0] / top[3], top[1] / top[3], top[2] / top[3]];
    const dist = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const r = d[i * 4] - bg[0];
      const g = d[i * 4 + 1] - bg[1];
      const b = d[i * 4 + 2] - bg[2];
      dist[i] = Math.sqrt(r * r + g * g + b * b);
    }
    const LO = 16;
    const HI = 60;
    // Fond relié aux bords
    const flood = new Uint8Array(n);
    const queue = new Int32Array(n);
    let head = 0;
    let tail = 0;
    const push = (j) => {
      if (!flood[j] && dist[j] < HI) {
        flood[j] = 1;
        queue[tail++] = j;
      }
    };
    border.forEach(push);
    while (head < tail) {
      const i = queue[head++];
      const x = i % w;
      if (x > 0) push(i - 1);
      if (x < w - 1) push(i + 1);
      if (i >= w) push(i - w);
      if (i < n - w) push(i + w);
    }
    if (!tail) return null;
    const clear = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (flood[i] && dist[i] < LO) clear[i] = 1;
    // Bord du logo (à 2 px du fond) : un pixel mêlé au fond est sur la droite fond → couleur la plus marquée
    // autour ; son opacité est sa position sur cette droite, et sa couleur est corrigée du fond
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (clear[i]) {
          d[i * 4 + 3] = 0;
          continue;
        }
        let near = false;
        let ref = -1;
        for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2); yy++) {
          for (let xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx++) {
            const j = yy * w + xx;
            if (clear[j]) near = true;
            else if (ref < 0 || dist[j] > dist[ref]) ref = j;
          }
        }
        if (!near && !flood[i]) continue;
        let a = flood[i] ? smooth((dist[i] - LO) / (HI - LO)) : 1;
        if (ref >= 0 && dist[ref] > HI) {
          const f = [0, 1, 2].map((k) => d[ref * 4 + k] - bg[k]);
          const p = [0, 1, 2].map((k) => d[i * 4 + k] - bg[k]);
          const at = clamp((p[0] * f[0] + p[1] * f[1] + p[2] * f[2]) / (dist[ref] * dist[ref]), 0, 1);
          const res = Math.hypot(p[0] - at * f[0], p[1] - at * f[1], p[2] - at * f[2]);
          if (res < 32) a = at;
        }
        if (a < 0.04) {
          d[i * 4 + 3] = 0;
        } else if (a < 1) {
          for (let k = 0; k < 3; k++) d[i * 4 + k] = clamp(bg[k] + (d[i * 4 + k] - bg[k]) / a, 0, 255);
          d[i * 4 + 3] = Math.round(d[i * 4 + 3] * a);
        }
      }
    }
    cx.putImageData(img, 0, 0);
    return c;
  }

  // Vignette (aperçu dans la carte) au format PNG
  function makeThumb(src) {
    const { w, h } = imgSize(src);
    const s = Math.min(1, 96 / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * s));
    c.height = Math.max(1, Math.round(h * s));
    const cx = c.getContext('2d');
    cx.imageSmoothingQuality = 'high';
    cx.drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  }

  const rgba = (hex, a) => `rgba(${hexToRgb(hex).map((v) => Math.round(v * 255)).join(', ')}, ${a})`;

  const prefs = {
    get(key, fallback) {
      try {
        const v = localStorage.getItem(`mps:${key}`);
        return v == null ? fallback : JSON.parse(v);
      } catch { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(`mps:${key}`, JSON.stringify(value)); } catch { /* ignoré */ }
    },
  };

  // ---------- Langue (mêmes textes et même choix de langue que le dashboard) ----------
  function detectLang() {
    const saved = prefs.get('lang', null);
    if (saved && I18N.dict[saved]) return saved;
    const nav = (navigator.language || '').toLowerCase();
    if (nav.startsWith('pt')) return 'pt-BR';
    if (nav.startsWith('en')) return 'en';
    return 'fr';
  }
  let lang = detectLang();

  function t(key, params = {}) {
    const str = I18N.dict[lang]?.[key] ?? I18N.dict.fr[key] ?? key;
    return str.replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m));
  }

  function applyStaticTexts(root = document) {
    root.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    root.querySelectorAll('[data-i18n-html]').forEach((el) => { el.innerHTML = t(el.dataset.i18nHtml); });
    root.querySelectorAll('[data-i18n-attr]').forEach((el) => {
      el.dataset.i18nAttr.split(';').forEach((pair) => {
        const [attr, key] = pair.split(':');
        el.setAttribute(attr, t(key));
      });
    });
  }

  const pct = (scale) => `${Math.round(scale * 100)}${lang === 'fr' ? ' ' : ''}%`;
  const num = (n, digits) => n.toLocaleString(lang, { maximumFractionDigits: digits });
  // Les nombres sont formatés dans la langue affichée (4,4 s en français, 4.4 s en anglais)
  const localParams = (params = {}) => Object.fromEntries(
    Object.entries(params).map(([k, v]) => [k, typeof v === 'number' ? num(v, 1) : v]),
  );
  const formatSize = (bytes) => (bytes < 1048576
    ? t('size.kb', { n: num(Math.round(bytes / 1024), 0) })
    : t('size.mb', { n: num(bytes / 1048576, 1) }));
  // Clé propre à la page quand elle existe (« player2.xxx », « ballondor.xxx »), sinon « player.xxx »
  const pageKey = (key) => (I18N.dict.fr[`${LAYOUT_ID}.${key}`] ? `${LAYOUT_ID}.${key}` : `player.${key}`);
  const playerLabel = (i) => (COUNT === 1 ? t('player.single') : t('player.slot', { n: i + 1 }));
  const SIDE_KEYS = { left: 'team.left', center: 'player.middle', right: 'team.right' };
  function sideText(i) {
    if (SLOTS) return SLOTS[i].side ? t(SIDE_KEYS[SLOTS[i].side]) : '';
    return COUNT === 2 ? t(SIDE_KEYS[START[i]]) : '';
  }

  // ---------- État ----------
  const makePlayer = (i) => ({
    index: i,
    photo: null, // { file, name, url }
    rawCutout: null, // canvas du joueur détouré et recadré, tel que rendu par le modèle
    cutout: null, // version affichée (renforcée ou non)
    placed: false, // position déjà choisie pour cette photo
    x: startX(i), // centre horizontal
    y: floorY(i), // bas du joueur
    scale: 1,
    flip: false,
    name: '', // nom affiché sous la case (cases fixes)
    luma: null, // luminosité moyenne mesurée sur le joueur détouré
    edge: null, // distances au fond (liseré de lumière), en cache
    edgeKey: null,
    nameX: nameStart(i).x,
    nameY: nameStart(i).y,
    trim: prefs.get('player:trim', 2), // pixels rognés sur le contour (image finale, joueur à 100 %)
    // « Améliorer la qualité du joueur » : netteté des traits et finesse des contours (%), mémorisées par page
    enhance: { on: false, sharp: 60, edges: 50, ...prefs.get(`${LAYOUT_ID}:enhance`, {}) },
    enhanced: null, // résultat en cache
    enhKey: null,
    busy: false,
    queued: false,
    progress: null, // { frac, text }
    message: null, // { key, params, warn } : traduit à l'affichage
    token: 0,
  });

  const state = {
    site: null,
    template: null,
    players: Array.from({ length: COUNT }, (_, i) => makePlayer(i)),
    selected: -1,
    hover: -1,
    shadow: prefs.get('player:shadow', true),
    harden: prefs.get('player:harden', true),
    look: { id: 'none', strength: 100, ...prefs.get('player:look', {}) }, // ambiance de lumière et intensité (%)
    ambient: [1, 1, 1], // couleur de la lumière du décor (template)
    clip: prefs.get(`${LAYOUT_ID}:clip`, true), // cases fixes : joueur découpé au contour de sa case
    // Titre : texte, taille, couleur, police et position (centre du texte), mémorisés
    title: TITLE ? {
      text: '', size: TITLE.size, color: TITLE.color, font: 'inter', x: TITLE.x, y: TITLE.y,
      ...prefs.get(`${LAYOUT_ID}:title`, {}),
    } : null,
    titleSelected: false,
    titleHover: false,
    names: SLOTS && SLOTS.some((sl) => sl.name) ? {
      font: 'inter', color: '#ffffff', size: NAME_SIZE, ...prefs.get(`${LAYOUT_ID}:names`, {}),
    } : null,
    nameSelected: -1,
    nameHover: -1,
    overlaySel: null, // image en surimpression sélectionnée (id)
    overlayHover: null,
    guides: [],
  };
  let titleBox = null; // cadre du titre, calculé au dernier rendu (sélection et déplacement)
  let nameBoxes = []; // cadres des noms, idem
  let drag = null;
  let siteToken = 0;
  let queue = Promise.resolve(); // les détourages passent l'un après l'autre
  const preview = { url: '', blob: null };

  // Images en surimpression (AF Studio), dans l'ordre d'affichage : photo du stade, puis logo du club.
  // Réglages (set) mémorisés sur la page ; les images restent dans la page.
  const OVERLAY_DEFS = [
    { id: 'stadium', cfg: BASE_LAYOUT.stadium, max: 2400, cover: true, extra: { feather: 0 } },
    {
      id: 'club', cfg: BASE_LAYOUT.clubLogo, max: 800, keyable: true,
      extra: { key: true, glowOut: 0, glowIn: 0, shadow: 0, color: '#ffffff' },
    },
  ];
  const overlays = OVERLAY_DEFS.filter((d) => d.cfg && $(`[data-overlay="${d.id}"]`)).map((d) => {
    const home = { x: d.cfg.x ?? W / 2, y: d.cfg.y ?? H / 2 };
    return {
      ...d,
      home,
      set: {
        show: true, behind: true, scale: 1, alpha: d.cfg.alpha || 0, ...home, ...d.extra,
        ...prefs.get(`${LAYOUT_ID}:${d.id}`, {}),
      },
      raw: null, // image importée (réduite ; logo recadré)
      keyed: null, // logo au fond retiré
      name: '',
      thumbs: { raw: '', keyed: '' },
      version: 0,
      layer: null, // image avec ses effets, en cache
      layerKey: '',
      box: null, // cadre au dernier rendu
      ui: null,
    };
  });
  const overlayById = (id) => overlays.find((o) => o.id === id) || null;

  // AF Studio : menu des clubs (fond, logo du club, zone du logo du site) à la place du menu des sites
  const TEAMS = BASE_LAYOUT.clubs || [];
  let team = null; // club choisi
  let teamToken = 0;

  // Photos de stade mémorisées par club dans ce navigateur (IndexedDB) : ce sont souvent des photos d'agence,
  // elles ne sont ni publiées ni partagées. Base indisponible (navigation privée…) : rien n'est mémorisé.
  const stadiumMemory = {
    db: null,
    open() {
      if (!this.db) {
        this.db = new Promise((resolve, reject) => {
          const req = indexedDB.open('mps-afstudio', 1);
          req.onupgradeneeded = () => req.result.createObjectStore('stadiums', { keyPath: 'id' });
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        }).catch((err) => {
          this.db = null;
          throw err;
        });
      }
      return this.db;
    },
    async run(mode, fn) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('stadiums', mode);
        const req = fn(tx.objectStore('stadiums'));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error);
      });
    },
    get(id) { return this.run('readonly', (st) => st.get(id)); },
    put(rec) { return this.run('readwrite', (st) => st.put(rec)); },
    remove(id) { return this.run('readwrite', (st) => st.delete(id)); },
  };

  const els = {
    stage: $('#stage'),
    formatField: $('#formatField'),
    formatSeg: $('#formatSeg'),
    canvas: $('#editor'),
    stageBusy: $('#stageBusy'),
    stageBusyText: $('#stageBusyText'),
    status: $('#statusText'),
    langSelect: $('#langSelect'),
    resetBtn: $('#resetBtn'),
    siteSelect: $('#siteSelect'),
    teamSelect: $('#teamSelect'),
    siteToggle: $('#siteLogoToggle'),
    players: $('#players'),
    engineSelect: $('#engineSelect'),
    hardenToggle: $('#hardenToggle'),
    shadowToggle: $('#shadowToggle'),
    lookGrid: $('#lookGrid'),
    lookStrength: $('#lookStrength'),
    lookStrengthOut: $('#lookStrengthOut'),
    clipToggle: $('#clipToggle'),
    titleText: $('#titleText'),
    titleSize: $('#titleSize'),
    titleSizeOut: $('#titleSizeOut'),
    titleColor: $('#titleColor'),
    titleFont: $('#titleFont'),
    titleSwatches: $('#titleSwatches'),
    titleCenterBtn: $('#titleCenterBtn'),
    namesSize: $('#namesSize'),
    namesSizeOut: $('#namesSizeOut'),
    namesColor: $('#namesColor'),
    namesFont: $('#namesFont'),
    namesSwatches: $('#namesSwatches'),
    namesCenterBtn: $('#namesCenterBtn'),
    previewBtn: $('#previewBtn'),
    dialog: $('#previewDialog'),
    previewImg: $('#previewImg'),
    previewError: $('#previewError'),
    filenameInput: $('#filenameInput'),
    extLabel: $('#extLabel'),
    formatSelect: $('#formatSelect'),
    previewMeta: $('#previewMeta'),
    downloadBtn: $('#downloadBtn'),
    toast: $('#toast'),
  };
  const ctx = els.canvas.getContext('2d');
  const cards = [];

  // ---------- Géométrie ----------
  // Échelle de la photo détourée quand le joueur est à 100 % : 92 % de la hauteur de l'image
  // (dans la limite de MAX_WIDTH), ou la taille maximale de sa case.
  function baseScale(img, i) {
    const { w, h } = imgSize(img);
    if (SLOTS) return Math.min(SLOTS[i].maxH / h, SLOTS[i].maxW / w);
    return Math.min((H * 0.92) / h, (W * MAX_WIDTH) / w);
  }

  function playerRect(p) {
    const { w, h } = imgSize(p.cutout);
    const base = baseScale(p.cutout, p.index);
    const dw = w * base * p.scale;
    const dh = h * base * p.scale;
    return { x: p.x - dw / 2, y: p.y - dh, w: dw, h: dh };
  }

  // Centre horizontal pour « À gauche / Au centre / À droite », sans faire déborder le joueur.
  function anchorX(p, anchor) {
    if (anchor === 'center' || !p.cutout) return ANCHORS[anchor];
    const half = Math.min(playerRect(p).w / 2, W / 2);
    return anchor === 'left' ? Math.max(ANCHORS.left, half) : Math.min(ANCHORS.right, W - half);
  }

  // Emplacement vide (cliquer ou déposer la photo) : au centre de la case, ou à la position de départ
  function slotRect(i) {
    if (SLOTS) {
      const sl = SLOTS[i];
      const w = Math.min(sl.maxW, 240);
      const h = Math.min(sl.maxH * 0.6, 220);
      return { x: sl.x - w / 2, y: sl.floor - sl.maxH / 2 - h / 2, w, h };
    }
    const s = 260;
    return { x: ANCHORS[START[i]] - s / 2, y: (H - s) / 2, w: s, h: s };
  }

  // Case la plus proche horizontalement (photo déposée sur l'image)
  function nearestSlot(pt) {
    let best = 0;
    SLOTS.forEach((sl, i) => { if (Math.abs(pt.x - sl.x) < Math.abs(pt.x - SLOTS[best].x)) best = i; });
    return best;
  }

  function clipToSlot(c, i) {
    c.beginPath();
    SLOTS[i].clip.forEach(([x, y], j) => (j ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
    c.clip();
  }

  const inRect = (p, r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

  // Ordre d'affichage : le joueur sélectionné passe devant
  function drawOrder() {
    const order = state.players.map((_, i) => i);
    return state.selected >= 0 ? [...order.filter((i) => i !== state.selected), state.selected] : order;
  }

  function hitPlayer(pt) {
    return [...drawOrder()].reverse().find((i) => state.players[i].cutout && inRect(pt, playerRect(state.players[i]))) ?? -1;
  }

  const hitSlot = (pt) => state.players.findIndex((p, i) => !p.cutout && !p.busy && inRect(pt, slotRect(i)));

  function toLogical(e) {
    const r = els.canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height };
  }

  // Magnétisme : sol, positions gauche / centre / droite (ou centre de la case), symétrie avec l'autre joueur
  function snap(i, x, y) {
    const p = state.players[i];
    const guides = [];
    if (Math.abs(y - floorY(i)) < SNAP) y = floorY(i);
    const targets = SLOTS ? [SLOTS[i].x] : Object.keys(ANCHORS).map((a) => anchorX(p, a));
    const other = state.players[1 - i];
    if (COUNT === 2 && other.cutout) targets.push(W - other.x);
    const target = targets.find((tx) => Math.abs(x - tx) < SNAP);
    if (target !== undefined) {
      x = target;
      guides.push({ x });
    }
    state.guides = guides;
    return { x, y };
  }

  // ---------- Rendu ----------
  function render(c, editor) {
    const k = c.getTransform().a;
    c.clearRect(0, 0, W, H);
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';

    if (state.template) {
      const { w, h } = imgSize(state.template);
      const s = Math.max(W / w, H / h);
      c.drawImage(state.template, (W - w * s) / 2, (H - h * s) / 2, w * s, h * s);
    } else {
      c.fillStyle = '#d9dbe0';
      c.fillRect(0, 0, W, H);
    }

    overlays.forEach((o) => { o.box = null; });
    shownOverlays(true).forEach((o) => drawOverlayImage(c, o));
    drawOrder().forEach((i) => {
      const p = state.players[i];
      if (!p.cutout) return;
      const r = playerRect(p);
      c.save();
      if (SLOTS && state.clip) clipToSlot(c, i);
      if (state.shadow) {
        c.shadowColor = 'rgba(0, 0, 0, 0.45)';
        c.shadowBlur = 36 * k;
        c.shadowOffsetY = 14 * k;
      }
      if (p.flip) {
        c.translate(r.x + r.w, r.y);
        c.scale(-1, 1);
        c.drawImage(p.cutout, 0, 0, r.w, r.h);
      } else {
        c.drawImage(p.cutout, r.x, r.y, r.w, r.h);
      }
      c.restore();
    });
    shownOverlays(false).forEach((o) => drawOverlayImage(c, o));

    drawNames(c, k);
    drawTitle(c, k);
    drawSiteLogo(c);
    if (editor) drawOverlay(c);
  }

  // Texte centré sur (x, y), réduit pour tenir dans maxW, avec une ombre pour rester lisible
  function fitText(c, text, font, size, maxW) {
    c.font = font(size);
    const w = c.measureText(text).width;
    if (w > maxW) {
      size *= maxW / w;
      c.font = font(size);
    }
    return { size, w: Math.min(w, maxW) };
  }

  // Police du titre et des noms : liste commune aux pages Ballon d'Or (CFG.fonts) ;
  // un id inconnu retombe sur la première (Inter)
  const fontDef = (id) => CFG.fonts.find((f) => f.id === id) || CFG.fonts[0];
  const fontOf = (id) => {
    const f = fontDef(id);
    return (size) => `${f.weight} ${size}px "${f.family}", ${f.fallback}`;
  };
  const titleFont = (size) => fontOf(state.title.font)(size);

  // Noms des joueurs : par défaut dans la bande sous chaque case, centrés sur la largeur de la case ;
  // déplaçables, et réduits s'ils sont plus larges que la case
  function drawNames(c, k) {
    nameBoxes = [];
    if (!state.names) return;
    state.players.forEach((p, i) => {
      const zone = nameZone(i);
      const text = p.name.trim();
      if (!zone || !text) return;
      c.save();
      const { size, w } = fitText(c, text, fontOf(state.names.font), state.names.size, zone.w);
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = state.names.color;
      c.shadowColor = 'rgba(0, 0, 0, 0.6)';
      c.shadowBlur = 8 * k;
      c.fillText(text, p.nameX, p.nameY);
      c.restore();
      nameBoxes[i] = { x: p.nameX - w / 2 - 6, y: p.nameY - size * 0.65, w: w + 12, h: size * 1.3 };
    });
  }

  const hitName = (pt) => nameBoxes.findIndex((b) => b && inRect(pt, b));

  function drawTitle(c, k) {
    titleBox = null;
    const tt = state.title;
    if (!tt || !tt.text.trim()) return;
    c.save();
    const { size, w } = fitText(c, tt.text, titleFont, tt.size, TITLE.maxW);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = tt.color;
    c.shadowColor = 'rgba(0, 0, 0, 0.55)';
    c.shadowBlur = 18 * k;
    c.shadowOffsetY = 4 * k;
    c.fillText(tt.text, tt.x, tt.y);
    c.restore();
    titleBox = { x: tt.x - w / 2 - 8, y: tt.y - size * 0.65, w: w + 16, h: size * 1.3 };
  }

  function drawSiteLogo(c) {
    const site = state.site;
    if (!site) return;
    const m = CFG.siteLogo.margin;
    // Zone du logo : celle du layout s'il en a une (logo plus discret), sinon en haut à droite
    const box = (team && team.logo) || LAYOUT.logo || { x: W * 0.68 - m, y: m, w: W * 0.32, h: Infinity };
    const h = Math.min(site.height || CFG.siteLogo.defaultHeight, box.h);
    if (site.img) {
      const { w: iw, h: ih } = imgSize(site.img);
      let dh = h;
      let dw = (iw * h) / ih;
      if (dw > box.w) {
        dw = box.w;
        dh = (ih * dw) / iw;
      }
      c.drawImage(site.img, box.align === 'left' ? box.x : box.x + box.w - dw, box.y, dw, dh);
      return;
    }
    c.save();
    c.font = `800 ${Math.round(h * 0.5)}px Inter, system-ui, sans-serif`;
    const padX = h * 0.42;
    const bw = Math.min(c.measureText(site.name).width + padX * 2, box.w);
    const bx = box.align === 'left' ? box.x : box.x + box.w - bw;
    c.fillStyle = 'rgba(0, 0, 0, 0.5)';
    roundRect(c, bx, box.y, bw, h, h / 2);
    c.fill();
    c.fillStyle = '#ffffff';
    c.textBaseline = 'middle';
    c.fillText(site.name, bx + padX, box.y + h / 2 + 1, bw - padX * 2);
    c.restore();
  }

  // ---------- Images en surimpression (logo du club, stade) ----------
  const overlayImage = (o) => (o.raw ? (o.keyable && o.set.key && o.keyed) || o.raw : null);
  const shownOverlays = (behind) => overlays.filter((o) => o.set.show && o.raw && o.set.behind === behind);
  // À 100 % : logo de cfg.size px (plus grand côté) ; photo du stade qui couvre toute l'image
  function overlayScale(o, img) {
    const { w, h } = imgSize(img);
    return (o.cover ? Math.max(W / w, H / h) : o.cfg.size / Math.max(w, h)) * o.set.scale;
  }

  // Image avec ses effets, calculée à la taille de l'image importée et gardée en cache. Logo : ombre, lumière
  // sortante (halo), logo, lumière entrante (lueur sur son bord intérieur). Stade : bords fondus.
  // pad : marge autour de l'image pour les effets qui débordent.
  function overlayLayer(o) {
    const img = overlayImage(o);
    const st = o.set;
    const key = [o.version, img === o.keyed, ...(o.keyable ? [st.glowOut, st.glowIn, st.shadow, st.color] : [st.feather])].join('|');
    if (o.layer && o.layerKey === key) return o.layer;
    const { w, h } = imgSize(img);
    const D = Math.max(w, h);
    const pad = o.keyable && (st.glowOut || st.glowIn || st.shadow) ? Math.ceil(D * 0.3) : 0;
    const canvasOf = (cw, ch) => {
      const cc = document.createElement('canvas');
      cc.width = cw;
      cc.height = ch;
      return cc;
    };
    const c = canvasOf(w + pad * 2, h + pad * 2);
    const cx = c.getContext('2d');
    const OFF = c.width + 20;
    // Ombre seule de src : l'image est dessinée hors du canevas, son ombre décalée retombe à sa place
    const shadowOf = (tc, src, x, y, color, blur, dx = 0, dy = 0) => {
      tc.save();
      tc.shadowColor = color;
      tc.shadowBlur = blur;
      tc.shadowOffsetX = OFF + dx;
      tc.shadowOffsetY = dy;
      tc.drawImage(src, x - OFF, y);
      tc.restore();
    };
    if (o.keyable) {
      if (st.shadow) {
        const s = st.shadow / 100;
        shadowOf(cx, img, pad, pad, `rgba(0, 0, 0, ${0.3 + 0.45 * s})`, D * (0.015 + 0.045 * s), D * 0.012 * s, D * (0.008 + 0.03 * s));
      }
      if (st.glowOut) {
        const s = st.glowOut / 100;
        for (let k = 0; k < 2; k++) shadowOf(cx, img, pad, pad, rgba(st.color, 0.35 + 0.65 * s), D * (0.02 + 0.1 * s));
      }
      cx.drawImage(img, pad, pad);
      if (st.glowIn) {
        // Inverse du logo (couleur partout sauf sur le logo), flouté puis gardé sur le logo seulement
        const s = st.glowIn / 100;
        const inv = canvasOf(c.width, c.height);
        const ix = inv.getContext('2d');
        ix.fillStyle = st.color;
        ix.fillRect(0, 0, inv.width, inv.height);
        ix.globalCompositeOperation = 'destination-out';
        ix.drawImage(img, pad, pad);
        const g = canvasOf(c.width, c.height);
        const gx = g.getContext('2d');
        for (let k = 0; k < 2; k++) shadowOf(gx, inv, 0, 0, st.color, D * (0.012 + 0.05 * s));
        gx.globalCompositeOperation = 'destination-in';
        gx.drawImage(img, pad, pad);
        cx.globalAlpha = 0.4 + 0.6 * s;
        cx.drawImage(g, 0, 0);
        cx.globalAlpha = 1;
      }
    } else {
      cx.drawImage(img, 0, 0);
      const f = (st.feather / 100) * 0.25 * Math.min(w, h);
      if (f > 0) {
        // Masque : rectangle rentré de f et flouté de f, les bords de la photo s'effacent en douceur
        const m = canvasOf(w, h);
        const mx = m.getContext('2d');
        mx.shadowColor = '#000';
        mx.shadowBlur = f;
        mx.shadowOffsetX = OFF;
        mx.fillRect(f - OFF, f, w - 2 * f, h - 2 * f);
        cx.globalCompositeOperation = 'destination-in';
        cx.drawImage(m, 0, 0);
      }
    }
    o.layer = { canvas: c, pad };
    o.layerKey = key;
    return o.layer;
  }

  function drawOverlayImage(c, o) {
    const img = overlayImage(o);
    const { w, h } = imgSize(img);
    const s = overlayScale(o, img);
    o.box = { x: o.set.x - (w * s) / 2, y: o.set.y - (h * s) / 2, w: w * s, h: h * s };
    const { canvas: lc, pad } = overlayLayer(o);
    c.save();
    c.globalAlpha = 1 - o.set.alpha / 100;
    c.drawImage(lc, o.box.x - pad * s, o.box.y - pad * s, lc.width * s, lc.height * s);
    c.restore();
  }

  const hitOverlay = (pt, behind) => [...shownOverlays(behind)].reverse().find((o) => o.box && inRect(pt, o.box)) || null;
  // Ce qui est sous la souris, du premier plan au fond : images devant le joueur, joueurs, emplacement vide,
  // images derrière le joueur
  function hitScene(pt) {
    const front = hitOverlay(pt, false);
    if (front) return { overlay: front };
    const i = hitPlayer(pt);
    if (i >= 0) return { player: i };
    const slot = hitSlot(pt);
    if (slot >= 0) return { slot };
    const back = hitOverlay(pt, true);
    return back ? { overlay: back } : {};
  }

  function drawOverlay(c) {
    const u = W / (els.canvas.clientWidth || W);
    c.save();
    state.players.forEach((p, i) => {
      if (!p.cutout && !p.busy) {
        // Emplacement vide : cliquer ou déposer la photo
        const r = slotRect(i);
        c.setLineDash([10 * u, 8 * u]);
        c.lineWidth = 2 * u;
        c.strokeStyle = 'rgba(20, 24, 33, 0.45)';
        c.fillStyle = 'rgba(255, 255, 255, 0.55)';
        roundRect(c, r.x, r.y, r.w, r.h, 18);
        c.fill();
        c.stroke();
        c.setLineDash([]);
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        const fs = Math.min(16 * u, 28);
        c.fillStyle = 'rgba(20, 24, 33, 0.85)';
        c.font = `700 ${fs}px Inter, system-ui, sans-serif`;
        c.fillText(`+ ${playerLabel(i)}`, r.x + r.w / 2, r.y + r.h / 2 - fs * 0.6);
        c.fillStyle = 'rgba(20, 24, 33, 0.6)';
        c.font = `500 ${fs * 0.68}px Inter, system-ui, sans-serif`;
        c.fillText(t('player.slotHint'), r.x + r.w / 2, r.y + r.h / 2 + fs * 0.75);
      } else if (p.cutout && (state.selected === i || state.hover === i)) {
        const r = playerRect(p);
        c.setLineDash([7 * u, 5 * u]);
        c.lineWidth = 2 * u;
        c.strokeStyle = state.selected === i ? '#ff6b1f' : 'rgba(20, 24, 33, 0.5)';
        c.strokeRect(r.x, r.y, r.w, r.h);
      }
    });
    nameBoxes.forEach((b, i) => {
      if (!b || (state.nameSelected !== i && state.nameHover !== i)) return;
      c.setLineDash([6 * u, 4 * u]);
      c.lineWidth = 1.5 * u;
      c.strokeStyle = state.nameSelected === i ? '#ff6b1f' : 'rgba(255, 255, 255, 0.55)';
      c.strokeRect(b.x, b.y, b.w, b.h);
    });
    overlays.forEach((o) => {
      if (!o.box || (state.overlaySel !== o.id && state.overlayHover !== o.id)) return;
      c.setLineDash([7 * u, 5 * u]);
      c.lineWidth = 2 * u;
      c.strokeStyle = state.overlaySel === o.id ? '#ff6b1f' : 'rgba(255, 255, 255, 0.6)';
      c.strokeRect(o.box.x, o.box.y, o.box.w, o.box.h);
    });
    if (titleBox && (state.titleSelected || state.titleHover)) {
      c.setLineDash([7 * u, 5 * u]);
      c.lineWidth = 2 * u;
      c.strokeStyle = state.titleSelected ? '#ff6b1f' : 'rgba(255, 255, 255, 0.55)';
      c.strokeRect(titleBox.x, titleBox.y, titleBox.w, titleBox.h);
    }
    if (state.guides.length) {
      c.setLineDash([6 * u, 5 * u]);
      c.lineWidth = 1.5 * u;
      c.strokeStyle = '#ff3fa4';
      state.guides.forEach((g) => {
        c.beginPath();
        c.moveTo(g.x, 0);
        c.lineTo(g.x, H);
        c.stroke();
      });
    }
    c.restore();
  }

  let drawQueued = false;
  function draw() {
    if (drawQueued) return;
    drawQueued = true;
    requestAnimationFrame(() => {
      drawQueued = false;
      const k = els.canvas.width / W;
      ctx.setTransform(k, 0, 0, k, 0, 0);
      render(ctx, true);
    });
  }

  function sizeCanvas() {
    const k = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    els.canvas.width = Math.round(W * k);
    els.canvas.height = Math.round(H * k);
    draw();
  }

  // ---------- Cartes des joueurs ----------
  function buildCards() {
    const tpl = $('#playerTpl');
    state.players.forEach((p, i) => {
      const root = tpl.content.firstElementChild.cloneNode(true);
      const q = (role) => root.querySelector(`[data-role="${role}"]`);
      const card = {
        root,
        label: q('label'),
        side: q('side'),
        badge: q('badge'),
        drop: q('drop'),
        file: q('file'),
        thumb: q('thumb'),
        dropText: q('dropText'),
        progress: q('progress'),
        bar: q('bar'),
        note: q('note'),
        compare: q('compare'),
        before: q('before'),
        after: q('after'),
        anchors: q('anchors'),
        recenter: q('recenter'),
        nameField: q('nameField'),
        name: q('name'),
        size: q('size'),
        sizeOut: q('sizeOut'),
        flip: q('flip'),
        trim: q('trim'),
        enhance: q('enhance'),
        enhanceBox: q('enhanceBox'),
        sharp: q('sharp'),
        sharpOut: q('sharpOut'),
        edges: q('edges'),
        edgesOut: q('edgesOut'),
        rerun: q('rerun'),
        cutoutBtn: q('cutout'),
      };
      card.file.addEventListener('change', () => {
        const file = card.file.files[0];
        card.file.value = '';
        if (file) setPhoto(i, file);
      });
      card.drop.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        card.drop.classList.add('is-over');
      });
      card.drop.addEventListener('dragleave', () => card.drop.classList.remove('is-over'));
      card.drop.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        card.drop.classList.remove('is-over');
        if (!state.players[i].busy && e.dataTransfer.files[0]) setPhoto(i, e.dataTransfer.files[0]);
      });
      // Cases fixes : « Recentrer dans la case » remplace les boutons gauche / centre / droite
      card.anchors.hidden = !!SLOTS;
      card.recenter.hidden = !SLOTS;
      card.anchors.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-anchor]');
        if (b) setAnchor(i, b.dataset.anchor);
      });
      card.recenter.addEventListener('click', () => recenter(i));
      // Nom sous la case (pages à cases fixes avec une zone de nom)
      if (card.nameField) {
        card.nameField.hidden = !(SLOTS && SLOTS[i].name);
        card.name.addEventListener('input', () => {
          state.players[i].name = card.name.value;
          draw();
        });
      }
      card.size.addEventListener('input', () => {
        state.players[i].scale = card.size.value / 100;
        state.selected = i;
        refreshUI();
        draw();
      });
      card.trim.addEventListener('change', () => {
        const p = state.players[i];
        p.trim = Number(card.trim.value);
        prefs.set('player:trim', p.trim);
        applyCutout(i);
        state.selected = i;
        refreshUI();
        draw();
      });
      // « Améliorer la qualité du joueur » (seulement si la carte propose l'option) : le calcul est relancé
      // peu après le dernier mouvement du curseur, pour rester fluide
      if (card.enhance) {
        let timer = 0;
        const update = (now) => {
          const p = state.players[i];
          p.enhance = { on: card.enhance.checked, sharp: Number(card.sharp.value), edges: Number(card.edges.value) };
          prefs.set(`${LAYOUT_ID}:enhance`, p.enhance);
          clearTimeout(timer);
          const run = () => {
            if (!p.rawCutout || p.busy) return;
            applyCutout(i);
            state.selected = i;
            refreshUI();
            draw();
          };
          if (now) run();
          else {
            refreshUI();
            timer = setTimeout(run, 150);
          }
        };
        card.enhance.addEventListener('change', () => update(true));
        card.sharp.addEventListener('input', () => update(false));
        card.edges.addEventListener('input', () => update(false));
      }
      card.flip.addEventListener('change', () => {
        state.players[i].flip = card.flip.checked;
        state.selected = i;
        refreshUI();
        draw();
      });
      card.rerun.addEventListener('click', () => runCutout(i));
      card.cutoutBtn.addEventListener('click', () => downloadCutout(i));
      root.addEventListener('pointerdown', (e) => {
        if (state.players[i].cutout && !e.target.closest('button, input, select, label')) {
          state.selected = i;
          refreshUI();
          draw();
        }
      });
      els.players.append(root);
      cards.push(card);
    });
  }

  // ---------- Interface ----------
  // Sélecteur d'ambiance de lumière : un bouton par ambiance (nom + effet en une ligne)
  function buildLookPicker() {
    els.lookGrid.replaceChildren(...LOOKS.map((l) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'look-tile';
      b.dataset.look = l.id;
      const name = document.createElement('strong');
      name.dataset.i18n = `look.${l.id}`;
      const hint = document.createElement('small');
      hint.dataset.i18n = `look.${l.id}Hint`;
      b.append(name, hint);
      return b;
    }));
  }

  // Sélecteur de police : un bouton par police, écrit dans cette police
  function buildFontPicker(root, onPick) {
    root.replaceChildren(...CFG.fonts.map((f) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'font-tile';
      b.dataset.font = f.id;
      b.textContent = f.name;
      b.style.fontFamily = `"${f.family}", ${f.fallback}`;
      b.style.fontWeight = f.weight;
      return b;
    }));
    root.addEventListener('click', (e) => {
      const b = e.target.closest('.font-tile');
      if (b) onPick(b.dataset.font);
    });
  }

  const markFont = (root, id) => root.querySelectorAll('.font-tile').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.font === fontDef(id).id));
  });

  function refreshUI() {
    state.players.forEach((p, i) => {
      const card = cards[i];
      card.label.textContent = playerLabel(i);
      card.side.textContent = sideText(i);
      card.root.classList.toggle('is-selected', state.selected === i && !!p.cutout);

      const photoSrc = p.photo ? p.photo.url : '';
      if (card.thumb.getAttribute('src') !== photoSrc) card.thumb.setAttribute('src', photoSrc);
      card.thumb.hidden = !p.photo;
      card.dropText.textContent = p.photo ? t('player.dropReplace', { name: p.photo.name }) : t('player.dropEmpty');
      card.drop.classList.toggle('is-disabled', p.busy);

      const [cls, badge] = p.busy ? ['warn', p.queued ? 'player.badgeQueued' : 'player.badgeBusy']
        : p.cutout ? ['ok', 'player.badgeReady']
        : p.message && p.message.warn ? ['warn', 'player.badgeError'] : ['', 'player.badgeEmpty'];
      card.badge.className = `badge ${cls}`;
      card.badge.textContent = t(badge);

      card.progress.hidden = !p.busy;
      if (p.busy && p.progress) {
        const indeterminate = p.progress.frac == null;
        card.progress.classList.toggle('is-indeterminate', indeterminate);
        card.bar.style.width = indeterminate ? '' : `${Math.round(p.progress.frac * 100)}%`;
      }
      const note = p.busy && p.progress ? { text: p.progress.text }
        : p.message ? { text: t(p.message.key, localParams(p.message.params)), warn: p.message.warn } : null;
      card.note.className = `note${note && note.warn ? ' warn' : ''}`;
      card.note.textContent = note ? note.text : '';

      card.compare.hidden = !p.photo;
      if (card.before.getAttribute('src') !== photoSrc) card.before.setAttribute('src', photoSrc);
      card.after.hidden = !p.cutout;

      card.anchors.querySelectorAll('button').forEach((b) => {
        b.disabled = !p.cutout;
        b.setAttribute('aria-pressed', String(!!p.cutout && Math.abs(p.x - anchorX(p, b.dataset.anchor)) < 1));
      });
      card.recenter.disabled = !p.cutout;
      if (card.name && card.name.value !== p.name) card.name.value = p.name;
      card.size.disabled = !p.cutout;
      card.size.value = Math.round(p.scale * 100);
      card.sizeOut.textContent = pct(p.scale);
      card.flip.checked = p.flip;
      card.flip.disabled = !p.cutout;
      card.trim.value = String(p.trim);
      card.trim.disabled = !p.rawCutout || p.busy;
      if (card.enhance) {
        card.enhance.checked = p.enhance.on;
        card.enhance.disabled = p.busy;
        card.enhanceBox.hidden = !p.enhance.on;
        card.sharp.value = p.enhance.sharp;
        card.sharpOut.textContent = `${p.enhance.sharp} %`;
        card.edges.value = p.enhance.edges;
        card.edgesOut.textContent = `${p.enhance.edges} %`;
        card.sharp.disabled = card.edges.disabled = p.busy;
      }
      card.rerun.hidden = !p.photo;
      card.rerun.disabled = p.busy;
      card.cutoutBtn.hidden = !p.cutout;
    });

    const anyBusy = state.players.some((p) => p.busy);
    els.engineSelect.disabled = anyBusy;
    els.hardenToggle.checked = state.harden;
    els.hardenToggle.disabled = anyBusy;
    els.lookGrid.querySelectorAll('.look-tile').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.look === state.look.id)));
    els.lookStrength.value = state.look.strength;
    els.lookStrength.disabled = state.look.id === 'none';
    els.lookStrengthOut.textContent = `${state.look.strength} %`;
    els.shadowToggle.checked = state.shadow;
    if (els.clipToggle) els.clipToggle.checked = state.clip;
    if (state.title) {
      if (els.titleText.value !== state.title.text) els.titleText.value = state.title.text;
      els.titleSize.value = state.title.size;
      els.titleSizeOut.textContent = `${state.title.size} px`;
      els.titleColor.value = state.title.color;
      markFont(els.titleFont, state.title.font);
    }
    if (state.names) {
      els.namesSize.value = state.names.size;
      els.namesSizeOut.textContent = `${state.names.size} px`;
      els.namesColor.value = state.names.color;
      markFont(els.namesFont, state.names.font);
    }

    refreshOverlays();
    if (els.siteToggle) els.siteToggle.checked = !!state.site;

    // Bandeau sur l'image pendant un détourage (celui qui tourne, pas ceux en attente)
    const activeIndex = state.players.findIndex((p) => p.busy && !p.queued);
    const active = state.players[activeIndex];
    els.stageBusy.hidden = !active;
    const busyText = active && active.progress
      ? (COUNT > 1 ? `${playerLabel(activeIndex)} · ${active.progress.text}` : active.progress.text) : '';
    els.stageBusyText.textContent = busyText;

    const ready = state.players.every((p) => p.cutout) && !anyBusy;
    els.previewBtn.disabled = !ready;
    els.previewBtn.title = ready ? '' : t(pageKey('disabledTitle'));

    const missing = state.players.findIndex((p) => !p.photo);
    els.status.textContent = busyText
      || (state.players.every((p) => !p.photo) ? t(pageKey('statusStart'))
        : missing >= 0 ? t('player.statusMissing', { n: missing + 1 })
          : t(pageKey('statusReady')));
  }

  let toastTimer;
  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 3200);
  }

  // ---------- Cartes des images en surimpression ----------
  const OVERLAY_ANCHORS = { left: () => ANCHORS.left, center: () => W / 2, right: () => ANCHORS.right };
  const saveOverlay = (o) => prefs.set(`${LAYOUT_ID}:${o.id}`, o.set);

  function selectOverlay(o) {
    state.overlaySel = o ? o.id : null;
    if (!o) return;
    state.selected = -1;
    state.titleSelected = false;
    state.nameSelected = -1;
  }

  function setOverlay(o, changes) {
    Object.assign(o.set, changes);
    if (o.raw && o.set.show) selectOverlay(o);
    saveOverlay(o);
    refreshUI();
    draw();
  }

  // Image importée (manual : choisie par l'utilisateur → affichée et sélectionnée) ou chargée avec le club
  function applyOverlayImage(o, img, name, manual) {
    const { w, h } = imgSize(img);
    const s = Math.min(1, o.max / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * s));
    c.height = Math.max(1, Math.round(h * s));
    const cx = c.getContext('2d');
    cx.imageSmoothingQuality = 'high';
    cx.drawImage(img, 0, 0, c.width, c.height);
    let raw = c;
    let keyed = null;
    if (o.keyable) {
      raw = trimTransparent(c, o.max) || c;
      const k = keyBackground(c);
      keyed = k ? trimTransparent(k, o.max) : null;
    }
    Object.assign(o, {
      raw, keyed, name, version: o.version + 1, layer: null,
      thumbs: { raw: makeThumb(raw), keyed: keyed ? makeThumb(keyed) : '' },
    });
    if (manual) {
      o.set.show = true;
      selectOverlay(o);
    }
    saveOverlay(o);
    refreshUI();
    draw();
  }

  function clearOverlay(o) {
    Object.assign(o, { raw: null, keyed: null, name: '', thumbs: { raw: '', keyed: '' }, version: o.version + 1, layer: null, box: null });
    if (state.overlaySel === o.id) state.overlaySel = null;
    refreshUI();
    draw();
  }

  async function setOverlayImage(o, file) {
    if (!file || !file.type.startsWith('image/')) {
      toast(t('overlay.badFile'));
      return;
    }
    let img;
    try {
      img = await loadBlobImage(file);
    } catch {
      toast(t('overlay.badFile'));
      return;
    }
    const teamId = team && team.id;
    applyOverlayImage(o, img, file.name || t('overlay.pasted'), true);
    // Photo du stade : mémorisée pour le club choisi (version réduite, sans métadonnées)
    if (o.id === 'stadium' && teamId) {
      const raw = o.raw;
      canvasToBlob(raw, 'image/jpeg', 0.9)
        .then((blob) => stadiumMemory.put({ id: teamId, blob, name: o.name, updated: Date.now() }))
        .catch(() => toast(t('stadium.notSaved')));
    }
  }

  // ---------- AF Studio : choix du club ----------
  // Le club donne le fond, son logo (image « club ») et la zone du logo du site ; la photo du stade est celle
  // mémorisée pour lui dans ce navigateur
  function populateTeams() {
    els.teamSelect.replaceChildren(...TEAMS.map((c) => new Option(c.name, c.id)));
  }

  async function selectTeam(id) {
    const token = ++teamToken;
    team = TEAMS.find((c) => c.id === id) || TEAMS[0];
    els.teamSelect.value = team.id;
    prefs.set(`${LAYOUT_ID}:team`, team.id);
    const current = team;
    const crest = overlayById('club');
    const stadium = overlayById('stadium');
    const jobs = [selectSite(prefs.get(`${LAYOUT_ID}:site`, BASE_LAYOUT.site || ''))];
    if (crest) {
      jobs.push((current.crest ? loadImage(current.crest) : Promise.resolve(null)).catch(() => null).then((img) => {
        if (token !== teamToken) return;
        if (img) applyOverlayImage(crest, img, current.name, false);
        else clearOverlay(crest);
      }));
    }
    if (stadium) {
      jobs.push(stadiumMemory.get(current.id).catch(() => null)
        .then((rec) => (rec ? loadBlobImage(rec.blob).then((img) => ({ img, name: rec.name })) : null))
        .catch(() => null)
        .then((found) => {
          if (token !== teamToken) return;
          if (found) applyOverlayImage(stadium, found.img, found.name, false);
          else clearOverlay(stadium);
        }));
    }
    await Promise.all(jobs);
  }

  function buildOverlayCards() {
    overlays.forEach((o) => {
      const root = $(`[data-overlay="${o.id}"]`);
      const q = (role) => root.querySelector(`[data-role="${role}"]`);
      const ui = {
        root,
        drop: q('drop'),
        file: q('file'),
        thumb: q('thumb'),
        dropText: q('dropText'),
        anchors: q('anchors'),
        fill: q('fill'),
        clear: q('clear'),
        memo: q('memo'),
        swatches: q('swatches'),
        inputs: [...root.querySelectorAll('[data-set]')],
        outs: [...root.querySelectorAll('[data-out]')],
      };
      o.ui = ui;
      ui.file.addEventListener('change', () => {
        const file = ui.file.files[0];
        ui.file.value = '';
        if (file) setOverlayImage(o, file);
      });
      ui.drop.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        ui.drop.classList.add('is-over');
      });
      ui.drop.addEventListener('dragleave', () => ui.drop.classList.remove('is-over'));
      ui.drop.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        ui.drop.classList.remove('is-over');
        if (e.dataTransfer.files[0]) setOverlayImage(o, e.dataTransfer.files[0]);
      });
      ui.inputs.forEach((el) => {
        el.addEventListener(el.type === 'checkbox' ? 'change' : 'input', () => {
          const k = el.dataset.set;
          const v = el.type === 'checkbox' ? el.checked
            : el.type === 'color' ? el.value
              : Number(el.value) / (k === 'scale' ? 100 : 1);
          setOverlay(o, { [k]: v });
        });
      });
      if (ui.swatches) {
        ui.swatches.addEventListener('click', (e) => {
          const b = e.target.closest('button[data-color]');
          if (b) setOverlay(o, { color: b.dataset.color });
        });
      }
      if (ui.anchors) {
        ui.anchors.addEventListener('click', (e) => {
          const b = e.target.closest('button[data-anchor]');
          if (b) setOverlay(o, { x: OVERLAY_ANCHORS[b.dataset.anchor](), y: o.home.y });
        });
      }
      if (ui.fill) ui.fill.addEventListener('click', () => setOverlay(o, { x: W / 2, y: H / 2, scale: 1 }));
      if (ui.clear) {
        ui.clear.addEventListener('click', () => {
          clearOverlay(o);
          if (o.id === 'stadium' && team) stadiumMemory.remove(team.id).catch(() => {});
        });
      }
    });
  }

  function refreshOverlays() {
    overlays.forEach((o) => {
      const { ui, set } = o;
      const shown = !!o.raw && set.show;
      ui.root.classList.toggle('is-selected', shown && state.overlaySel === o.id);
      const thumb = o.raw ? (o.keyable && set.key && o.keyed ? o.thumbs.keyed : o.thumbs.raw) : '';
      if (ui.thumb.getAttribute('src') !== thumb) ui.thumb.setAttribute('src', thumb);
      ui.thumb.hidden = !o.raw;
      ui.dropText.textContent = o.raw ? t('overlay.dropReplace', { name: o.name }) : t(`${o.id}.dropEmpty`);
      ui.inputs.forEach((el) => {
        const k = el.dataset.set;
        if (el.type === 'checkbox') el.checked = !!set[k];
        else if (el.type === 'color') el.value = set[k];
        else el.value = k === 'scale' ? Math.round(set[k] * 100) : set[k];
        el.disabled = k !== 'show' && (!o.raw || (k === 'key' && !o.keyed));
        if (k === 'key') el.closest('label').title = o.raw && !o.keyed ? t('club.keyNone') : '';
      });
      ui.outs.forEach((out) => {
        const k = out.dataset.out;
        out.textContent = pct(k === 'scale' ? set.scale : set[k] / 100);
      });
      if (ui.swatches) ui.swatches.querySelectorAll('button').forEach((b) => { b.disabled = !o.raw; });
      if (ui.anchors) {
        ui.anchors.querySelectorAll('button').forEach((b) => {
          b.disabled = !o.raw;
          const on = Math.abs(set.x - OVERLAY_ANCHORS[b.dataset.anchor]()) < 1 && Math.abs(set.y - o.home.y) < 1;
          b.setAttribute('aria-pressed', String(!!o.raw && on));
        });
      }
      if (ui.fill) ui.fill.disabled = !o.raw;
      if (ui.clear) {
        ui.clear.disabled = !o.raw;
        ui.clear.hidden = !team;
      }
      if (ui.memo) ui.memo.textContent = team ? t(o.raw ? 'stadium.memo' : 'stadium.empty', { club: team.name }) : '';
    });
  }

  // ---------- Site & template ----------
  // Sites du sport de la page (NBA par défaut), précédés de « Aucun logo » quand le logo est facultatif
  const siteSport = LAYOUT.sport || SPORT;
  const pageSites = () => CFG.sites.filter((s) => !s.sports || s.sports.includes(siteSport));

  function populateSites() {
    const options = pageSites().map((s) => new Option(s.name, s.id));
    if (OPTIONAL_LOGO) options.unshift(new Option(t('player.noLogo'), ''));
    els.siteSelect.replaceChildren(...options);
    els.siteSelect.value = state.site ? state.site.id : '';
  }

  // Formats proposés au site, en plus du 16:9 (ex. 3:2 pour Topmercato)
  const siteFormats = (site) => (site ? (BASE_LAYOUT.formats || []).filter((f) => f.sites.includes(site.id)) : []);

  // Change le format de l'image sans perdre les photos : joueurs reposés dans leurs cases, titre et noms
  // à leur place pour ce format, détourages recalculés (rognage et liseré dépendent de la taille des cases)
  function applyFormat(format) {
    if (format === FORMAT) return;
    FORMAT = format;
    LAYOUT = format ? { ...BASE_LAYOUT, ...format } : BASE_LAYOUT;
    W = LAYOUT.width || CFG.width;
    H = LAYOUT.height || CFG.height;
    SLOTS = LAYOUT.slots || null;
    TITLE = LAYOUT.title || null;
    ANCHORS = { left: 330, center: W / 2, right: W - 330 };
    els.stage.style.aspectRatio = format ? `${W} / ${H}` : '';
    state.players.forEach((p, i) => {
      if (p.placed) {
        p.x = startX(i);
        p.y = floorY(i);
      }
      ({ x: p.nameX, y: p.nameY } = nameStart(i));
      applyCutout(i);
    });
    if (state.title) {
      const pos = prefs.get(fmtKey(`${LAYOUT_ID}:titlePos`), null) || (format ? null : prefs.get(`${LAYOUT_ID}:title`, null));
      state.title.x = pos && pos.x != null ? pos.x : TITLE.x;
      state.title.y = pos && pos.y != null ? pos.y : TITLE.y;
    }
    sizeCanvas();
  }

  // Choix du format sous le menu Site, affiché seulement quand le site en propose plusieurs
  function renderFormats() {
    if (!els.formatField) return;
    const formats = siteFormats(state.site);
    els.formatField.hidden = !formats.length;
    const base = { id: '', label: '16:9', width: BASE_LAYOUT.width || CFG.width, height: BASE_LAYOUT.height || CFG.height };
    els.formatSeg.replaceChildren(...[base, ...formats].map((f) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.format = f.id;
      b.textContent = `${f.label} · ${f.width} × ${f.height}`;
      b.setAttribute('aria-pressed', String((FORMAT ? FORMAT.id : '') === f.id));
      return b;
    }));
  }

  function setFormat(id) {
    if (!state.site) return;
    prefs.set(`${LAYOUT_ID}:format:${state.site.id}`, id);
    selectSite(state.site.id);
  }

  async function selectSite(id) {
    const token = ++siteToken;
    const sites = pageSites();
    const site = sites.find((s) => s.id === id) || (OPTIONAL_LOGO ? null : sites[0]);
    const format = siteFormats(site).find((f) => f.id === prefs.get(`${LAYOUT_ID}:format:${site && site.id}`, '')) || null;
    const templatePath = (format && format.template) || (team && team.template) || BASE_LAYOUT.template
      || (site && site.template);
    const [template, logo] = await Promise.all([
      templatePath ? loadImage(templatePath).catch(() => null) : null,
      // Fond sombre : version claire du logo quand elle existe
      site && site.logo ? loadImage((LAYOUT.dark && site.logoOnDark) || site.logo).catch(() => null) : null,
    ]);
    if (token !== siteToken) return;
    applyFormat(format);
    state.site = site ? { ...site, img: logo ? (trimTransparent(logo, 1200) || logo) : null } : null;
    state.template = template;
    const ambient = ambientColor(template);
    if (String(ambient) !== String(state.ambient)) {
      state.ambient = ambient;
      state.players.forEach((_, i) => applyCutout(i));
    }
    els.siteSelect.value = site ? site.id : '';
    prefs.set(`${LAYOUT_ID}:site`, site ? site.id : '');
    renderFormats();
    refreshUI();
    draw();
  }

  // ---------- Détourage par IA ----------
  let enginePromise = null;
  function loadEngine() {
    if (!enginePromise) enginePromise = import(ENGINE_URL).catch((err) => { enginePromise = null; throw err; });
    return enginePromise;
  }

  // Réduit les très grandes photos avant de les confier au modèle.
  async function prepareInput(file) {
    const img = await loadBlobImage(file);
    const { w, h } = imgSize(img);
    const k = Math.min(1, PHOTO_MAX / Math.max(w, h));
    if (k === 1) return file;
    const c = document.createElement('canvas');
    c.width = Math.round(w * k);
    c.height = Math.round(h * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return canvasToBlob(c, 'image/jpeg', 0.95);
  }

  function setProgress(p, frac, text) {
    p.progress = { frac, text };
    refreshUI();
  }

  async function removeBg(p, input) {
    let mod;
    try {
      mod = await loadEngine();
    } catch {
      const err = new Error('engine');
      err.code = 'engine';
      throw err;
    }
    const removeBackground = mod.removeBackground || mod.default;
    const downloads = new Map();
    const config = {
      model: els.engineSelect.value,
      output: { format: 'image/png', quality: 1 },
      progress: (key, current, total) => {
        if (key.startsWith('fetch')) {
          downloads.set(key, [current, total]);
          let done = 0;
          let all = 0;
          downloads.forEach(([d, a]) => { done += d; all += a; });
          const frac = all ? done / all : null;
          setProgress(p, frac, t('player.downloading', { pct: frac == null ? '…' : Math.round(frac * 100) }));
        } else if (key.startsWith('compute')) {
          setProgress(p, null, t('player.computing'));
        }
      },
    };
    // WebGPU quand le navigateur le propose (plus rapide), sinon processeur
    if ('gpu' in navigator) {
      try { return await removeBackground(input, { ...config, device: 'gpu' }); } catch { /* repli sur le processeur */ }
    }
    return removeBackground(input, { ...config, device: 'cpu' });
  }

  function applyCutout(i) {
    const p = state.players[i];
    let c = p.rawCutout;
    if (c && state.harden) c = hardenAlpha(c);
    // Rognage exprimé en pixels de l'image finale, converti en pixels de la photo
    if (c && p.trim > 0) c = erodeAlpha(c, p.trim / baseScale(c, i));
    // Qualité du joueur (netteté, contours), gardée en cache tant que rien ne change
    const en = p.enhance;
    const enhancing = !!(c && cards[i].enhance && en.on && (en.sharp > 0 || en.edges > 0));
    if (enhancing) {
      const k = baseScale(c, i);
      const key = `${state.harden}:${p.trim}:${en.sharp}:${en.edges}:${k.toFixed(3)}`;
      if (p.enhKey !== key) {
        p.enhanced = enhancePlayer(c, { sharp: en.sharp / 100, edges: en.edges / 100, k });
        p.enhKey = key;
      }
      c = p.enhanced;
    }
    // Ambiance de lumière, dosée par « Intensité »
    const look = LOOKS.find((l) => l.id === state.look.id);
    if (c && look && look.id !== 'none' && state.look.strength > 0) {
      let edge = null;
      if (look.rim) {
        // Distances au fond gardées en cache tant que le contour du joueur ne change pas
        const key = `${state.harden}:${p.trim}:${enhancing ? p.enhKey : ''}`;
        if (p.edgeKey !== key) {
          p.edge = edgeDistanceOf(c);
          p.edgeKey = key;
        }
        edge = p.edge;
      }
      c = applyLook(c, look, {
        s: state.look.strength / 100,
        luma: p.luma,
        ambient: state.ambient,
        edge,
        rimPx: look.rim ? look.rim.width / baseScale(c, i) : 1,
      });
    }
    p.cutout = c;
    if (p.cutout) cards[i].after.src = p.cutout.toDataURL('image/png');
  }

  // Met le détourage du joueur i dans la file : un seul calcul à la fois.
  function runCutout(i) {
    const p = state.players[i];
    if (!p.photo) return;
    const token = ++p.token;
    p.busy = true;
    p.queued = true;
    p.message = null;
    p.progress = { frac: null, text: t('player.queued') };
    refreshUI();
    draw();
    queue = queue.then(() => doCutout(i, token)).catch(() => {});
  }

  async function doCutout(i, token) {
    const p = state.players[i];
    if (token !== p.token) return;
    const started = performance.now();
    p.queued = false;
    setProgress(p, null, t('player.loadingEngine'));
    try {
      const input = await prepareInput(p.photo.file);
      const blob = await removeBg(p, input);
      if (token !== p.token) return;
      const trimmed = trimTransparent(await loadBlobImage(blob), CUTOUT_MAX);
      if (!trimmed) throw new Error(t('player.nothingFound'));
      p.rawCutout = trimmed;
      p.luma = meanLuma(trimmed);
      p.edgeKey = null;
      p.enhKey = null;
      applyCutout(i);
      if (!p.placed) {
        p.scale = 1;
        p.y = floorY(i);
        p.x = SLOTS ? SLOTS[i].x : anchorX(p, START[i]);
        p.placed = true;
      }
      state.selected = i;
      p.message = { key: 'player.done', params: { s: (performance.now() - started) / 1000 } };
    } catch (err) {
      if (token !== p.token) return;
      console.error(err);
      p.message = err.code === 'engine'
        ? { key: 'player.errorEngine', warn: true }
        : { key: 'player.error', params: { msg: err.message || String(err) }, warn: true };
    } finally {
      if (token === p.token) {
        p.busy = false;
        p.progress = null;
        refreshUI();
        draw();
      }
    }
  }

  function setPhoto(i, file) {
    if (!file || !file.type.startsWith('image/')) return toast(t('toast.notImage'));
    const p = state.players[i];
    if (p.photo) URL.revokeObjectURL(p.photo.url);
    p.photo = { file, name: file.name.replace(/\.[^.]+$/, ''), url: URL.createObjectURL(file) };
    p.rawCutout = null;
    p.cutout = null;
    p.placed = false;
    runCutout(i);
  }

  function setAnchor(i, anchor) {
    const p = state.players[i];
    p.x = anchorX(p, anchor);
    p.y = H;
    state.selected = i;
    refreshUI();
    draw();
  }

  function recenter(i) {
    const p = state.players[i];
    p.x = SLOTS[i].x;
    p.y = floorY(i);
    state.selected = i;
    refreshUI();
    draw();
  }

  function saveTitle() {
    if (!FORMAT) return prefs.set(`${LAYOUT_ID}:title`, state.title);
    // Autre format : le style reste commun, la position est enregistrée à part
    const { x, y, ...style } = state.title;
    prefs.set(`${LAYOUT_ID}:title`, { ...prefs.get(`${LAYOUT_ID}:title`, {}), ...style });
    prefs.set(fmtKey(`${LAYOUT_ID}:titlePos`), { x, y });
    return undefined;
  }

  function setTitle(changes) {
    Object.assign(state.title, changes);
    saveTitle();
    refreshUI();
    draw();
  }

  function setNames(changes) {
    Object.assign(state.names, changes);
    prefs.set(`${LAYOUT_ID}:names`, state.names);
    refreshUI();
    draw();
  }

  function saveNamePos(i) {
    const p = state.players[i];
    prefs.set(fmtKey(`${LAYOUT_ID}:namePos:${i}`), { x: Math.round(p.nameX), y: Math.round(p.nameY) });
  }

  function recenterNames() {
    state.players.forEach((p, i) => {
      if (!nameZone(i)) return;
      p.nameX = nameZone(i).x;
      p.nameY = nameZone(i).y;
      prefs.set(fmtKey(`${LAYOUT_ID}:namePos:${i}`), null);
    });
    state.nameSelected = -1;
    refreshUI();
    draw();
  }

  function newPhotos() {
    state.players.forEach((p, i) => {
      p.token++;
      if (p.photo) URL.revokeObjectURL(p.photo.url);
      Object.assign(p, makePlayer(i), { token: p.token });
    });
    state.selected = -1;
    refreshUI();
    draw();
  }

  async function downloadCutout(i) {
    const p = state.players[i];
    if (!p.cutout) return;
    const blob = await canvasToBlob(p.cutout, 'image/png');
    saveBlob(blob, `${slugify(p.photo.name) || 'player'}-cutout.png`);
  }

  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast(t('toast.downloaded', { name }));
  }

  // ---------- Aperçu & export ----------
  async function renderPreview() {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    render(c.getContext('2d'), false);
    const fmt = els.formatSelect.value;
    let blob;
    try {
      blob = await canvasToBlob(c, MIME[fmt], QUALITY);
    } catch (err) {
      preview.blob = null;
      els.previewImg.setAttribute('src', '');
      els.previewError.hidden = false;
      els.previewError.textContent = err.name === 'SecurityError' ? t('export.blocked') : t('export.failed', { msg: err.message });
      els.downloadBtn.disabled = true;
      els.previewMeta.textContent = '';
      return;
    }
    if (preview.url) URL.revokeObjectURL(preview.url);
    preview.blob = blob;
    preview.url = URL.createObjectURL(blob);
    els.previewError.hidden = true;
    els.previewImg.setAttribute('src', preview.url);
    els.extLabel.textContent = EXT[blob.type] || '.png';
    els.downloadBtn.disabled = false;
    const fallback = blob.type !== MIME[fmt] ? t('export.webpFallback') : '';
    els.previewMeta.textContent = `${W} × ${H} px · ${formatSize(blob.size)}${fallback}`;
  }

  async function openPreview() {
    if (!state.players.every((p) => p.cutout) || state.players.some((p) => p.busy)) return;
    state.selected = -1;
    state.overlaySel = null;
    refreshUI();
    draw();
    const names = state.players.map((p) => slugify(p.name.trim() || p.photo.name)).filter(Boolean);
    const base = LAYOUT.filePrefix ? [LAYOUT.filePrefix, ...names].join('-') : names.join('-vs-');
    els.filenameInput.value = [base, state.site && state.site.id, FORMAT && FORMAT.id].filter(Boolean).join('-');
    els.previewImg.setAttribute('src', '');
    els.dialog.showModal();
    await renderPreview();
  }

  function download() {
    if (!preview.blob) return;
    const base = slugify(els.filenameInput.value) || 'player-preview';
    const a = document.createElement('a');
    a.href = preview.url;
    a.download = base + (EXT[preview.blob.type] || '.png');
    document.body.append(a);
    a.click();
    a.remove();
    toast(t('toast.downloaded', { name: a.download }));
  }

  // ---------- Événements ----------
  function bindEvents() {
    const cv = els.canvas;
    cv.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      cv.focus({ preventScroll: true });
      const pt = toLogical(e);
      if (titleBox && inRect(pt, titleBox)) {
        state.titleSelected = true;
        state.nameSelected = -1;
        state.selected = -1;
        state.overlaySel = null;
        drag = { title: true, dx: pt.x - state.title.x, dy: pt.y - state.title.y };
        cv.setPointerCapture(e.pointerId);
        cv.classList.add('is-dragging');
        refreshUI();
        draw();
        return;
      }
      state.titleSelected = false;
      const ni = hitName(pt);
      if (ni >= 0) {
        const p = state.players[ni];
        state.nameSelected = ni;
        state.selected = -1;
        state.overlaySel = null;
        drag = { name: ni, dx: pt.x - p.nameX, dy: pt.y - p.nameY };
        cv.setPointerCapture(e.pointerId);
        cv.classList.add('is-dragging');
        refreshUI();
        draw();
        return;
      }
      state.nameSelected = -1;
      const hit = hitScene(pt);
      state.selected = hit.player ?? -1;
      selectOverlay(hit.overlay);
      drag = null;
      if (hit.overlay) {
        const o = hit.overlay;
        drag = { overlay: o, dx: pt.x - o.set.x, dy: pt.y - o.set.y };
      } else if (hit.player !== undefined) {
        const p = state.players[hit.player];
        drag = { i: hit.player, dx: pt.x - p.x, dy: pt.y - p.y };
      } else if (hit.slot !== undefined) {
        cards[hit.slot].file.click();
      }
      if (drag) {
        cv.setPointerCapture(e.pointerId);
        cv.classList.add('is-dragging');
      }
      refreshUI();
      draw();
    });
    cv.addEventListener('pointermove', (e) => {
      const pt = toLogical(e);
      if (drag && drag.title) {
        let x = clamp(pt.x - drag.dx, 0, W);
        const y = clamp(pt.y - drag.dy, 0, H);
        state.guides = [];
        if (!e.altKey && Math.abs(x - W / 2) < SNAP) {
          x = W / 2;
          state.guides = [{ x }];
        }
        state.title.x = x;
        state.title.y = y;
        draw();
        return;
      }
      if (drag && drag.name !== undefined) {
        // Nom : magnétisme sur le centre de sa case et sur sa hauteur d'origine
        const p = state.players[drag.name];
        const zone = nameZone(drag.name);
        let x = clamp(pt.x - drag.dx, 0, W);
        let y = clamp(pt.y - drag.dy, 0, H);
        state.guides = [];
        if (!e.altKey && Math.abs(x - zone.x) < SNAP) {
          x = zone.x;
          state.guides = [{ x }];
        }
        if (!e.altKey && Math.abs(y - zone.y) < SNAP) y = zone.y;
        p.nameX = x;
        p.nameY = y;
        draw();
        return;
      }
      if (drag && drag.overlay) {
        // Image en surimpression : magnétisme sur gauche / centre / droite (le centre pour le stade) et sur
        // sa hauteur d'origine ; Alt pour s'en passer
        const o = drag.overlay;
        let x = clamp(pt.x - drag.dx, 0, W);
        let y = clamp(pt.y - drag.dy, 0, H);
        state.guides = [];
        if (!e.altKey) {
          const tx = (o.cover ? [W / 2] : Object.values(OVERLAY_ANCHORS).map((f) => f())).find((v) => Math.abs(x - v) < SNAP);
          if (tx !== undefined) {
            x = tx;
            state.guides = [{ x }];
          }
          if (Math.abs(y - o.home.y) < SNAP) y = o.home.y;
        }
        o.set.x = x;
        o.set.y = y;
        draw();
        return;
      }
      if (drag) {
        const p = state.players[drag.i];
        let x = clamp(pt.x - drag.dx, 0, W);
        let y = clamp(pt.y - drag.dy, 0, H * 1.5);
        state.guides = [];
        if (!e.altKey) ({ x, y } = snap(drag.i, x, y));
        p.x = x;
        p.y = y;
        draw();
        return;
      }
      const overTitle = !!titleBox && inRect(pt, titleBox);
      const overName = overTitle ? -1 : hitName(pt);
      const hit = overTitle || overName >= 0 ? {} : hitScene(pt);
      const over = hit.player ?? -1;
      const overOverlay = hit.overlay ? hit.overlay.id : null;
      cv.style.cursor = overTitle || overName >= 0 || over >= 0 || overOverlay ? 'grab'
        : hit.slot !== undefined ? 'pointer' : 'default';
      if (over !== state.hover || overTitle !== state.titleHover || overName !== state.nameHover
        || overOverlay !== state.overlayHover) {
        state.hover = over;
        state.titleHover = overTitle;
        state.nameHover = overName;
        state.overlayHover = overOverlay;
        draw();
      }
    });
    const endDrag = () => {
      if (!drag) return;
      if (drag.title) saveTitle();
      if (drag.name !== undefined) saveNamePos(drag.name);
      if (drag.overlay) saveOverlay(drag.overlay);
      drag = null;
      state.guides = [];
      cv.classList.remove('is-dragging');
      refreshUI();
      draw();
    };
    cv.addEventListener('pointerup', endDrag);
    cv.addEventListener('pointercancel', endDrag);
    cv.addEventListener('pointerleave', () => {
      if (!drag && (state.hover !== -1 || state.titleHover || state.nameHover !== -1 || state.overlayHover)) {
        state.hover = -1;
        state.titleHover = false;
        state.nameHover = -1;
        state.overlayHover = null;
        draw();
      }
    });
    cv.addEventListener('wheel', (e) => {
      const hit = hitScene(toLogical(e));
      if (hit.overlay) {
        e.preventDefault();
        const o = hit.overlay;
        o.set.scale = clamp(o.set.scale * Math.exp(-e.deltaY * 0.0015), 0.2, 3);
        selectOverlay(o);
        saveOverlay(o);
        refreshUI();
        draw();
        return;
      }
      const i = hit.player ?? -1;
      if (i < 0) return;
      e.preventDefault();
      const p = state.players[i];
      p.scale = clamp(p.scale * Math.exp(-e.deltaY * 0.0015), 0.2, 2.5);
      state.selected = i;
      refreshUI();
      draw();
    }, { passive: false });

    document.addEventListener('keydown', (e) => {
      const p = state.players[state.selected];
      const titleActive = state.titleSelected && !!titleBox;
      const nameActive = state.nameSelected >= 0 && !!nameBoxes[state.nameSelected];
      const ov = overlayById(state.overlaySel);
      const overlayActive = !!(ov && ov.box);
      if (els.dialog.open || (!titleActive && !nameActive && !overlayActive && (!p || !p.cutout))) return;
      if (e.target.closest('input, select, textarea')) return;
      if (e.key === 'Escape') {
        state.selected = -1;
        state.titleSelected = false;
        state.nameSelected = -1;
        state.overlaySel = null;
        refreshUI();
        draw();
        return;
      }
      const step = e.shiftKey ? 10 : 1;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (!d) return;
      e.preventDefault();
      if (titleActive) {
        state.title.x = clamp(state.title.x + d[0], 0, W);
        state.title.y = clamp(state.title.y + d[1], 0, H);
        saveTitle();
      } else if (nameActive) {
        const np = state.players[state.nameSelected];
        np.nameX = clamp(np.nameX + d[0], 0, W);
        np.nameY = clamp(np.nameY + d[1], 0, H);
        saveNamePos(state.nameSelected);
      } else if (overlayActive) {
        ov.set.x = clamp(ov.set.x + d[0], 0, W);
        ov.set.y = clamp(ov.set.y + d[1], 0, H);
        saveOverlay(ov);
      } else {
        p.x = clamp(p.x + d[0], 0, W);
        p.y = clamp(p.y + d[1], 0, H * 1.5);
      }
      refreshUI();
      draw();
    });

    // Photo déposée sur l'image : moitié gauche = joueur 1, moitié droite = joueur 2
    els.stage.addEventListener('dragover', (e) => {
      if (![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault();
      els.stage.classList.add('is-over');
    });
    els.stage.addEventListener('dragleave', (e) => {
      if (!els.stage.contains(e.relatedTarget)) els.stage.classList.remove('is-over');
    });
    els.stage.addEventListener('drop', (e) => {
      e.preventDefault();
      els.stage.classList.remove('is-over');
      const file = e.dataTransfer.files[0];
      const pt = toLogical(e);
      const i = SLOTS ? nearestSlot(pt) : COUNT === 2 && pt.x >= W / 2 ? 1 : 0;
      if (file && !state.players[i].busy) setPhoto(i, file);
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => e.preventDefault());

    // Coller une image : joueur sélectionné, sinon le premier sans photo
    document.addEventListener('paste', (e) => {
      const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
      if (!file || els.dialog.open) return;
      const ov = overlayById(state.overlaySel);
      if (ov) {
        e.preventDefault();
        setOverlayImage(ov, file);
        return;
      }
      const sel = state.players[state.selected];
      const i = sel && !sel.busy ? state.selected : state.players.findIndex((p) => !p.photo);
      if (i < 0) return;
      e.preventDefault();
      setPhoto(i, file);
    });

    if (els.formatSeg) {
      els.formatSeg.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-format]');
        if (b && b.getAttribute('aria-pressed') !== 'true') setFormat(b.dataset.format);
      });
    }
    els.engineSelect.value = prefs.get('player:engine', 'isnet');
    els.engineSelect.addEventListener('change', () => prefs.set('player:engine', els.engineSelect.value));
    // Ambiance de lumière : recalcul des joueurs regroupé pendant qu'on fait glisser l'intensité
    let lookTimer = 0;
    const setLook = (changes) => {
      Object.assign(state.look, changes);
      prefs.set('player:look', state.look);
      refreshUI();
      clearTimeout(lookTimer);
      lookTimer = setTimeout(() => {
        state.players.forEach((_, i) => applyCutout(i));
        draw();
      }, 60);
    };
    els.lookGrid.addEventListener('click', (e) => {
      const b = e.target.closest('.look-tile');
      if (b) setLook({ id: b.dataset.look });
    });
    els.lookStrength.addEventListener('input', () => setLook({ strength: Number(els.lookStrength.value) }));
    els.hardenToggle.addEventListener('change', () => {
      state.harden = els.hardenToggle.checked;
      prefs.set('player:harden', state.harden);
      state.players.forEach((_, i) => applyCutout(i));
      refreshUI();
      draw();
    });
    if (els.clipToggle) {
      els.clipToggle.addEventListener('change', () => {
        state.clip = els.clipToggle.checked;
        prefs.set(`${LAYOUT_ID}:clip`, state.clip);
        draw();
      });
    }
    if (state.title) {
      els.titleText.addEventListener('input', () => {
        state.title.text = els.titleText.value;
        saveTitle();
        draw();
      });
      els.titleSize.addEventListener('input', () => setTitle({ size: Number(els.titleSize.value) }));
      els.titleColor.addEventListener('input', () => setTitle({ color: els.titleColor.value }));
      els.titleSwatches.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-color]');
        if (b) setTitle({ color: b.dataset.color });
      });
      buildFontPicker(els.titleFont, (font) => {
        setTitle({ font });
        // La police n'est chargée qu'à la demande : on redessine une fois qu'elle est disponible
        if (document.fonts) document.fonts.load(titleFont(state.title.size)).then(draw);
      });
      els.titleCenterBtn.addEventListener('click', () => setTitle({ x: TITLE.x, y: TITLE.y }));
    }
    if (state.names) {
      els.namesSize.addEventListener('input', () => setNames({ size: Number(els.namesSize.value) }));
      els.namesColor.addEventListener('input', () => setNames({ color: els.namesColor.value }));
      els.namesSwatches.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-color]');
        if (b) setNames({ color: b.dataset.color });
      });
      buildFontPicker(els.namesFont, (font) => {
        setNames({ font });
        if (document.fonts) document.fonts.load(fontOf(font)(state.names.size)).then(draw);
      });
      els.namesCenterBtn.addEventListener('click', recenterNames);
    }
    els.shadowToggle.addEventListener('change', () => {
      state.shadow = els.shadowToggle.checked;
      prefs.set('player:shadow', state.shadow);
      draw();
    });
    els.siteSelect.addEventListener('change', () => selectSite(els.siteSelect.value));
    if (els.teamSelect) els.teamSelect.addEventListener('change', () => selectTeam(els.teamSelect.value));
    if (els.siteToggle) {
      els.siteToggle.addEventListener('change', () => selectSite(els.siteToggle.checked ? BASE_LAYOUT.site : ''));
    }
    // Pages Ballon d'Or : menu « Visuel » (Top 3, Top 10…) qui ouvre la page du visuel choisi
    const visualSelect = $('#visualSelect');
    if (visualSelect) visualSelect.addEventListener('change', () => { location.href = visualSelect.value; });
    els.resetBtn.addEventListener('click', newPhotos);

    els.previewBtn.addEventListener('click', openPreview);
    els.formatSelect.value = prefs.get('format', 'jpeg');
    els.formatSelect.addEventListener('change', () => {
      prefs.set('format', els.formatSelect.value);
      renderPreview();
    });
    els.downloadBtn.addEventListener('click', download);
    els.dialog.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => els.dialog.close()));
    els.dialog.addEventListener('click', (e) => { if (e.target === els.dialog) els.dialog.close(); });

    Object.entries(I18N.languages).forEach(([code, label]) => els.langSelect.append(new Option(label, code)));
    els.langSelect.value = lang;
    els.langSelect.addEventListener('change', () => {
      lang = I18N.dict[els.langSelect.value] ? els.langSelect.value : 'fr';
      prefs.set('lang', lang);
      document.documentElement.lang = lang;
      applyStaticTexts();
      populateSites();
      refreshUI();
      draw();
    });

    new ResizeObserver(draw).observe(els.canvas);
  }

  // ---------- Démarrage ----------
  buildCards();
  buildOverlayCards();
  buildLookPicker();
  document.documentElement.lang = lang;
  applyStaticTexts();
  bindEvents();
  sizeCanvas();
  populateSites();
  refreshUI();
  if (TEAMS.length && els.teamSelect) {
    populateTeams();
    selectTeam(prefs.get(`${LAYOUT_ID}:team`, TEAMS[0].id));
  } else {
    selectSite(prefs.get(`${LAYOUT_ID}:site`, BASE_LAYOUT.site || ''));
  }
  if (document.fonts) {
    document.fonts.ready.then(draw);
    if (state.title) document.fonts.load(titleFont(state.title.size)).then(draw);
    if (state.names) document.fonts.load(fontOf(state.names.font)(state.names.size)).then(draw);
  }

  // Exposé pour le débogage dans la console.
  window.PlayerStudio = { state, setPhoto, draw, overlays, setOverlayImage, selectTeam, stadiumMemory };
})();
