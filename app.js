(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const pad = (n) => String(n).padStart(2, '0');

  const el = {
    dropzone: $('#dropzone'), fileInput: $('#fileInput'),
    previewWrap: $('#previewWrap'), preview: $('#preview'),
    fileName: $('#fileName'), fileMeta: $('#fileMeta'),
    progressWrap: $('#progressWrap'), progressBar: $('#progressBar'), progressText: $('#progressText'),
    status: $('#status'),
    rowsBody: $('#rowsBody'), rowCount: $('#rowCount'),
    addRowBtn: $('#addRowBtn'), demoBtn: $('#demoBtn'), clearRowsBtn: $('#clearRowsBtn'),
    scheduleTotal: $('#scheduleTotal'), paidTotal: $('#paidTotal'),
    futureCount: $('#futureCount'), remainingMain: $('#remainingMain'), invalidHint: $('#invalidHint'),
    buyerInput: $('#buyerInput'), commissionInput: $('#commissionInput'), decimalsSelect: $('#decimalsSelect'),
    todayToggle: $('#todayToggle'), dateOrderHint: $('#dateOrderHint'), minAmount: $('#minAmount'),
    aWarning: $('#aWarning'),
    eqNet: $('#eqNet'), eqRemaining: $('#eqRemaining'), eqT: $('#eqT'),
    eqComm: $('#eqComm'), eqCommPct: $('#eqCommPct'),
    eqDown: $('#eqDown'), eqTotal: $('#eqTotal'), formula: $('#formula'),
    copyBtn: $('#copyBtn'), copyDetailsBtn: $('#copyDetailsBtn'),
    csvBtn: $('#csvBtn'), jsonBtn: $('#jsonBtn'), printBtn: $('#printBtn'),
    toast: $('#toast'),
  };

  const SETTINGS_KEY = 'upc.settings.v2';
  const DEFAULTS = {
    mode: 'local', ocrLang: 'eng', apiKey: '', model: 'gemini-2.5-flash', enhance: true,
    buyer: '', commission: 2.5, decimals: 0, todayInclusive: true, minAmount: 1000,
  };

  let settings = loadSettings();
  let rows = [];
  let imageCache = { original: null, enhanced: null };
  let lastCalc = { A: 0n, R: 0n, T: 0n, C: 0n, DP: 0n, Total: 0n, scheduleTotal: 0n, excluded: 0n, unpaidCount: 0 };
  let busy = false;
  let toastTimer = null;

  /* ---------- exact money (integer piastres) ---------- */

  function normalizeDigits(s) {
    return String(s ?? '')
      .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660))
      .replace(/[\u06F0-\u06F9]/g, c => String(c.charCodeAt(0) - 0x06F0));
  }

  function roundHalfUp(num, den) {
    if (den <= 0n) return 0n;
    const n = num < 0n ? -num : num;
    const q = (2n * n + den) / (2n * den);
    return num < 0n ? -q : q;
  }

  function parseMoney(raw) {
    let s = normalizeDigits(raw).trim().toLowerCase()
      .replace(/egp|£|ج\.?م|ل\.?ج/g, '')
      .replace(/[\s'_]/g, '');
    if (!s) return null;
    let mult = 1n;
    if (s.endsWith('m')) { mult = 1000000n; s = s.slice(0, -1); }
    else if (s.endsWith('k')) { mult = 1000n; s = s.slice(0, -1); }
    if (s.includes(',') && s.includes('.')) {
      if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
      else s = s.replace(/,/g, '');
    } else if (s.includes(',')) {
      const parts = s.split(',');
      s = (parts.length === 2 && parts[1].length <= 2) ? `${parts[0]}.${parts[1]}` : s.replace(/,/g, '');
    }
    s = s.replace(/[^\d.]/g, '');
    if (!/^\d*\.?\d*$/.test(s) || s === '' || s === '.') return null;
    const [intRaw = '', fracRaw = ''] = s.split('.');
    const intPart = intRaw || '0';
    const den = 10n ** BigInt(fracRaw.length);
    const whole = BigInt(intPart) * den + BigInt(fracRaw || '0');
    return roundHalfUp(whole * 100n * mult, den);
  }

  function toNumber(raw) {
    const p = parseMoney(raw);
    return p === null ? NaN : Number(p) / 100;
  }

  function ratioOfDecimal(s) {
    let t = String(s ?? '').trim().replace(/,/g, '.');
    if (!/^\d*\.?\d*$/.test(t) || t === '' || t === '.') return [0n, 1n];
    const [i = '0', f = ''] = t.split('.');
    const den = 10n ** BigInt(f.length);
    return [BigInt(i || '0') * den + BigInt(f || '0'), den];
  }

  function commissionRatio(pct) {
    const [n, d] = ratioOfDecimal(pct);
    return [n, d * 100n];
  }

  function fmt(n) {
    if (n === null || n === undefined) return '—';
    let v = n;
    if (typeof v === 'number') v = BigInt(Math.round(v * 100));
    const neg = v < 0n;
    const abs = neg ? -v : v;
    const integer = abs / 100n;
    const frac = abs % 100n;
    const grouped = integer.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const show = el.decimalsSelect.value === '2' || frac !== 0n;
    return `${neg ? '-' : ''}${grouped}${show ? `.${String(frac).padStart(2, '0')}` : ''}`;
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    const [y, m, d] = iso.split('-').map(Number);
    return `${pad(d)}/${pad(m)}/${y}`;
  }

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c]);
  }

  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2600);
  }

  function setStatus(msg, isError = false) {
    el.status.textContent = msg || '';
    el.status.classList.toggle('error', !!isError);
  }

  function setProgress(pct, label) {
    el.progressWrap.hidden = false;
    el.progressBar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    el.progressText.textContent = label;
  }

  function loadSettings() {
    const raw = localStorage.getItem(SETTINGS_KEY) || localStorage.getItem('upc.settings.v1') || '{}';
    try { return { ...DEFAULTS, ...JSON.parse(raw) }; }
    catch { return { ...DEFAULTS }; }
  }

  function saveSettings() {
    settings = {
      ...settings,
      buyer: el.buyerInput.value, commission: el.commissionInput.value,
      decimals: el.decimalsSelect.value, todayInclusive: el.todayToggle.checked,
      minAmount: el.minAmount.value,
    };
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* private mode */ }
  }

  function applySettings() {
    el.buyerInput.value = settings.buyer || '';
    el.commissionInput.value = settings.commission;
    el.decimalsSelect.value = String(settings.decimals);
    el.todayToggle.checked = settings.todayInclusive !== false;
    el.minAmount.value = settings.minAmount;
  }

  /* ---------- dates ---------- */

  const MONTH_WORDS = 'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?';
  const MONTH_NUM = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5,
    jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
    oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
  };
  const DATE_PATTERNS = [
    { kind: 'numeric', re: /(\d{1,2})\s*[\/\-.\s]\s*(\d{1,2})\s*[\/\-.\s]\s*(\d{2,4})/ },
    { kind: 'numeric', re: /(\d{4})\s*[\/\-.\s]\s*(\d{1,2})\s*[\/\-.\s]\s*(\d{1,2})/ },
    { kind: 'dmy', re: new RegExp(`(\\d{1,2})\\s+(${MONTH_WORDS})\\.?\\s+(\\d{2,4})`, 'i') },
    { kind: 'mdy', re: new RegExp(`(${MONTH_WORDS})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{2,4})`, 'i') },
    { kind: 'my', re: new RegExp(`(${MONTH_WORDS})\\.?\\s+(\\d{4})`, 'i') },
  ];

  function findDate(line) {
    const s = normalizeDigits(line);
    let best = null;
    for (const p of DATE_PATTERNS) {
      const m = p.re.exec(s);
      if (m && (!best || m.index < best.index)) {
        best = { text: m[0], index: m.index, kind: p.kind, parts: [m[1], m[2], m[3]] };
      }
    }
    return best;
  }

  function expandYear(y) {
    y = Number(y);
    return y < 100 ? (y <= 50 ? 2000 + y : 1900 + y) : y;
  }

  function isoFromParts(parts, kind, order) {
    let d, mo, y;
    if (kind === 'numeric') {
      const [a, b, c] = parts;
      if (a.length === 4) { y = expandYear(a); mo = Number(b); d = Number(c); }
      else if (order === 'MDY') { mo = Number(a); d = Number(b); y = expandYear(c); }
      else { d = Number(a); mo = Number(b); y = expandYear(c); }
    } else if (kind === 'dmy') {
      d = Number(parts[0]); mo = MONTH_NUM[parts[1].toLowerCase()]; y = expandYear(parts[2]);
    } else if (kind === 'mdy') {
      mo = MONTH_NUM[parts[0].toLowerCase()]; d = Number(parts[1]); y = expandYear(parts[2]);
    } else if (kind === 'my') {
      mo = MONTH_NUM[parts[0].toLowerCase()]; d = 1; y = expandYear(parts[1]);
      const now = new Date();
      if (new Date(y, mo - 1, 1) < new Date(now.getFullYear(), now.getMonth(), now.getDate())) y += 1;
    }
    if (!mo || !isFinite(d) || !isFinite(y) || d < 1 || d > 31 || y < 1900 || y > 2200) return null;
    const dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    return `${y}-${pad(mo)}-${pad(d)}`;
  }

  function detectDateOrder(list) {
    let dmy = 0, mdy = 0;
    for (const r of list || []) {
      const m = findDate(r.date || '');
      if (!m || m.kind !== 'numeric' || m.parts[0]?.length === 4) continue;
      const a = Number(m.parts[0]), b = Number(m.parts[1]);
      if (a > 12 && b <= 12) dmy++;
      else if (b > 12 && a <= 12) mdy++;
    }
    return mdy > dmy ? 'MDY' : 'DMY';
  }

  function statusFromValue(v) {
    if (v === true) return 'paid';
    if (v === false) return 'unpaid';
    const s = String(v ?? '').trim().toLowerCase();
    if (/^(paid|fully paid|settled|done|مدفوع|مسدد)$/.test(s)) return 'paid';
    if (/^(unpaid|pending|due|outstanding|not paid|غير مدفوع|مستحق)$/.test(s)) return 'unpaid';
    return 'auto';
  }

  /* ---------- extracting rows from text ---------- */

  function findAmount(line, dateText) {
    const cleaned = line.replace(dateText, ' ').replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ');
    const min = Number(el.minAmount.value) || 0;
    const candidates = Array.from(cleaned.matchAll(/\d[\d,]*(?:\.\d+)?[km]?/gi))
      .map((m) => ({ text: m[0], value: toNumber(m[0]) }))
      .filter((t) => isFinite(t.value) && t.value >= min && t.value < 1e13);
    candidates.sort((a, b) => b.value - a.value);
    return candidates[0] || null;
  }

  function makeLabel(line, dateText, amountText) {
    let s = line.replace(dateText, ' ');
    if (amountText) s = s.replace(amountText, ' ');
    return s.replace(/[|•·,;:]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  }

  function rowsFromText(text) {
    const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const found = [];
    for (let i = 0; i < lines.length; i++) {
      const line = normalizeDigits(lines[i]);
      const date = findDate(line);
      if (!date) continue;
      let amount = findAmount(line, date.text);
      let sourceLine = line;
      if (!amount && i + 1 < lines.length) {
        const next = normalizeDigits(lines[i + 1]);
        if (!findDate(next)) {
          amount = findAmount(next, '');
          if (amount) sourceLine = next;
        }
      }
      if (!amount) continue;
      const paidWord = /\b(paid|settled)\b/i.test(line) ? 'paid'
        : /\b(unpaid|pending|due)\b/i.test(line) ? 'unpaid' : 'auto';
      found.push({
        date: date.text, amount: amount.text,
        note: makeLabel(sourceLine, date.text, amount.text).replace(/\b(paid|unpaid|pending|due|settled)\b/gi, '').trim(),
        status: paidWord,
      });
    }
    return dedupe(found);
  }

  function dedupe(list) {
    const seen = new Set();
    return list.filter((r) => {
      const key = `${r.date}|${r.amount}`;
      if (seen.has(key)) return false;
      seen.add(key); return true;
    });
  }

  function rowsFromAI(text) {
    let s = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a >= 0 && b > a) s = s.slice(a, b + 1);
    const obj = JSON.parse(s);
    const list = Array.isArray(obj) ? obj : (obj.rows || obj.installments || obj.payments || []);
    const result = [];
    for (const item of list) {
      const date = String(item.date ?? item.due_date ?? item.dueDate ?? '').trim();
      const amount = String(item.amount ?? item.value ?? item.installment ?? '').trim();
      if (!date || !amount) continue;
      result.push({
        date, amount,
        note: String(item.label ?? item.note ?? '').slice(0, 60),
        status: statusFromValue(item.status ?? item.paid ?? ''),
      });
    }
    return dedupe(result);
  }

  function detectDelimiter(text) {
    const first = text.split(/\r?\n/).find((l) => l.trim()) || '';
    return [',', ';', '\t', '|'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  }

  function parseDelimited(text, d) {
    const out = []; let row = []; let cur = ''; let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else quoted = false; }
        else cur += c;
      } else if (c === '"') quoted = true;
      else if (c === d) { row.push(cur); cur = ''; }
      else if (c === '\n') { row.push(cur); out.push(row); row = []; cur = ''; }
      else if (c !== '\r') cur += c;
    }
    if (cur || row.length) { row.push(cur); out.push(row); }
    return out.filter((r) => r.some((c) => String(c).trim()));
  }

  function rowsFromMatrix(matrix) {
    if (!matrix.length) return [];
    const head = matrix[0].map((c) => String(c).toLowerCase());
    const hasHeader = head.some((h) => /date|due|amount|value|paid|status|تاريخ|مبلغ/.test(h));
    const pick = (re, fallback) => {
      const i = head.findIndex((h) => re.test(h));
      return i >= 0 ? i : fallback;
    };
    const dateIdx = hasHeader ? pick(/date|due|تاريخ/, 0) : 0;
    const amountIdx = hasHeader ? pick(/amount|value|installment|price|مبلغ|قسط/, 1) : 1;
    const statusIdx = hasHeader ? head.findIndex((h) => /status|paid|حالة/.test(h)) : (matrix[0].length > 2 ? 2 : -1);
    const noteIdx = hasHeader ? head.findIndex((h) => /note|label|desc|بيان/.test(h)) : -1;
    const data = hasHeader ? matrix.slice(1) : matrix;
    const found = [];
    for (const r of data) {
      const date = String(r[dateIdx] ?? '').trim();
      const amount = String(r[amountIdx] ?? '').trim();
      if (!date || !amount) continue;
      found.push({
        date, amount,
        note: noteIdx >= 0 ? String(r[noteIdx] ?? '').trim().slice(0, 60) : '',
        status: statusIdx >= 0 ? statusFromValue(r[statusIdx]) : 'auto',
      });
    }
    return dedupe(found);
  }

  /* ---------- file readers ---------- */

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('This browser could not open the image. Try JPG or PNG.'));
      img.src = src;
    });
  }

  function sharpen(imgData, w, h, amount) {
    const src = imgData.data;
    const out = new Uint8ClampedArray(src.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        for (let ch = 0; ch < 3; ch++) {
          const c = src[i + ch];
          const sum =
            (y > 0 ? src[((y - 1) * w + x) * 4 + ch] : c) +
            (y < h - 1 ? src[((y + 1) * w + x) * 4 + ch] : c) +
            (x > 0 ? src[(y * w + x - 1) * 4 + ch] : c) +
            (x < w - 1 ? src[(y * w + x + 1) * 4 + ch] : c);
          const blur = sum / 4;
          out[i + ch] = Math.max(0, Math.min(255, Math.round(c + amount * (c - blur))));
        }
        out[i + 3] = src[i + 3];
      }
    }
    return new ImageData(out, w, h);
  }

  async function enhanceImage(src) {
    const img = await loadImage(src);
    const scale = Math.min(2, Math.max(1, 1800 / Math.max(img.width, img.height)));
    const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.filter = 'grayscale(1) contrast(1.35) brightness(1.04)';
    ctx.drawImage(img, 0, 0, w, h);
    ctx.filter = 'none';
    ctx.putImageData(sharpen(ctx.getImageData(0, 0, w, h), w, h, 0.55), 0, 0);
    return canvas.toDataURL('image/jpeg', 0.92);
  }

  async function getEnhanced() {
    if (!imageCache.enhanced) imageCache.enhanced = await enhanceImage(imageCache.original);
    return imageCache.enhanced;
  }

  async function updatePreview() {
    if (!imageCache.original) return;
    el.preview.src = await getEnhanced();
  }

  async function dataUrlToBlob(url) {
    const res = await fetch(url);
    return await res.blob();
  }

  async function canvasFromUrl(url) {
    const img = await loadImage(url);
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    return c;
  }

  function binarizeCanvas(src) {
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(src, 0, 0);
    const img = ctx.getImageData(0, 0, c.width, c.height);
    const px = img.data;
    const hist = new Uint32Array(256);
    for (let i = 0; i < px.length; i += 4) hist[Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2])]++;
    const total = px.length / 4;
    let sum = 0;
    for (let t = 0; t < 256; t++) sum += t * hist[t];
    let wB = 0, sB = 0, best = 0, threshold = 140;
    for (let t = 0; t < 256; t++) {
      wB += hist[t]; if (!wB) continue;
      const wF = total - wB; if (!wF) break;
      sB += t * hist[t];
      const mB = sB / wB, mF = (sum - sB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; threshold = t; }
    }
    for (let i = 0; i < px.length; i += 4) {
      const g = Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
      px[i] = px[i + 1] = px[i + 2] = g > threshold ? 255 : 0;
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  function rotateCanvas(src, deg) {
    const c = document.createElement('canvas');
    const rad = deg * Math.PI / 180;
    const w = src.width, h = src.height;
    const cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
    c.width = Math.ceil(w * cos + h * sin);
    c.height = Math.ceil(w * sin + h * cos);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.translate(c.width / 2, c.height / 2);
    ctx.rotate(rad);
    ctx.drawImage(src, -w / 2, -h / 2);
    return c;
  }

  function rowsFromColumns(text) {
    const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const dated = [], amounts = [];
    for (const line of lines) {
      const d = findDate(line);
      if (d) { dated.push({ d, line }); continue; }
      const a = findAmount(line, '');
      if (a) amounts.push(a);
    }
    if (dated.length < 2 || amounts.length < dated.length) return [];
    return dated.map((x, i) => ({
      date: x.d.text, amount: amounts[i].text,
      note: makeLabel(x.line, x.d.text, amounts[i].text),
      status: /\b(paid|settled)\b/i.test(x.line) ? 'paid'
        : /\b(unpaid|pending|due)\b/i.test(x.line) ? 'unpaid' : 'auto',
    }));
  }

  async function strongRead() {
    if (!imageCache.original) return { rows: [], text: '' };
    busy = true;
    el.progressWrap.hidden = false;
    let aiError = '';
    try {
      const creds = aiCredentials();
      if (creds.key) {
        const tryAI = async (label, opts) => {
          try {
            setProgress(15, `Reading with AI (${label})…`);
            const text = await runAIVision(opts);
            const found = rowsFromAI(text);
            if (found.length) return { rows: found, text, pass: label };
            aiError = 'the AI returned no rows';
          } catch (e) {
            aiError = e?.message || 'the AI request failed';
          }
          return null;
        };
        let aiResult = await tryAI('AI', { model: creds.model });
        if (!aiResult && creds.fallbackModel && creds.fallbackModel !== creds.model) {
          aiResult = await tryAI('AI-2', { model: creds.fallbackModel });
        }
        if (!aiResult && creds.fallbackModel && creds.fallbackModel !== creds.model) {
          aiResult = await tryAI('AI-2', { model: creds.fallbackModel, prompt: SIMPLE_AI_PROMPT });
        }
        if (aiResult) {
          setProgress(100, 'Done');
          return aiResult;
        }
      }
      const enhanced = await getEnhanced();
      let oriented = await canvasFromUrl(enhanced);
      try {
        if (window.Tesseract?.detect) {
          const det = await Tesseract.detect(await dataUrlToBlob(enhanced));
          const angle = det?.data?.orientation;
          if ([90, 180, 270].includes(angle) && (det.data.confidence || 0) > 2) oriented = rotateCanvas(oriented, angle);
        }
      } catch { /* orientation check is optional */ }

      const binary = binarizeCanvas(oriented);
      const original = await canvasFromUrl(imageCache.original);
      const passes = [
        { label: 'enhanced', canvas: oriented, lang: 'eng', whitelist: true },
        { label: 'contrast', canvas: binary, lang: 'eng', whitelist: true },
        { label: 'arabic', canvas: oriented, lang: 'ara+eng', whitelist: false },
        { label: 'original', canvas: original, lang: 'eng', whitelist: false },
      ];
      let best = { rows: [], text: '' };
      for (const pass of passes) {
        setProgress(20, `Reading (${pass.label})…`);
        try {
          const blob = await new Promise((r) => pass.canvas.toBlob(r, 'image/jpeg', 0.95));
          const text = await ocr(blob, pass.lang, pass.whitelist);
          let found = rowsFromText(text);
          if (found.length < 2) {
            const columns = rowsFromColumns(text);
            if (columns.length > found.length) found = columns;
          }
          if (found.length > best.rows.length) best = { rows: found, text, pass: pass.label };
          if (found.length >= 2) break;
        } catch { /* try the next pass */ }
      }
      setProgress(100, 'Done');
      return { ...best, error: best.rows.length ? '' : aiError };
    } finally {
      busy = false;
      el.progressWrap.hidden = true;
    }
  }

  const OCR_LABELS = {
    'loading tesseract core': 'Loading OCR engine…',
    'initializing tesseract': 'Starting OCR…',
    'loading language traineddata': 'Downloading language data (first time only)…',
    'initializing api': 'Preparing reader…',
    'recognizing text': 'Reading text…',
  };

  function ocr(blob, lang, whitelist) {
    return new Promise((resolve, reject) => {
      if (!window.Tesseract) {
        reject(new Error('OCR library did not load. Check your internet connection and refresh the page.'));
        return;
      }
      const options = {
        logger: (m) => {
          if (m.status === 'recognizing text') setProgress(40 + Math.round((m.progress || 0) * 55), 'Reading text…');
          else if (OCR_LABELS[m.status]) setProgress(Math.min(35, Math.max(5, { 'loading tesseract core': 8, 'initializing tesseract': 14, 'loading language traineddata': 22, 'initializing api': 30 }[m.status] || 5)), OCR_LABELS[m.status]);
        },
      };
      if (whitelist) {
        options.tessedit_char_whitelist = '0123456789/.,-: ';
        options.preserve_interword_spaces = true;
      }
      Tesseract.recognize(blob, lang || 'eng', options)
        .then(({ data }) => resolve(data.text || ''))
        .catch(reject);
    });
  }

  function aiCredentials() {
    const cfg = window.UPC_CONFIG || {};
    const savedKey = localStorage.getItem('upc.aiKey') || '';
    const savedModel = localStorage.getItem('upc.aiModel') || '';
    return {
      key: String(savedKey || cfg.geminiKey || settings.apiKey || '').trim(),
      model: String(savedModel || cfg.geminiModel || settings.model || DEFAULTS.model).trim(),
      fallbackModel: String(cfg.geminiFallbackModel || 'gemini-3.1-flash-lite').trim(),
    };
  }

  const SIMPLE_AI_PROMPT = 'Extract every installment row from this image as JSON: {"rows":[{"date":"DD/MM/YYYY","amount":"digits only","label":"short note","status":"auto"}]}. Include all rows from the payment table. Ignore headings, signatures and totals. Copy every digit of each amount exactly; amounts may be up to 7 digits. Never drop or shorten a digit.';

  function aiPrompt() {
    return `Read this installment schedule (Arabic or English). Today is ${new Date().toISOString().slice(0,10)}. Return ONLY JSON: {"rows":[{"date":"DD/MM/YYYY","amount":"250000","label":"short note","status":"paid|unpaid|auto"}]}. Amounts as plain digits without commas. Copy every digit exactly; amounts may be up to 7 digits (for example 4650644). Never drop or shorten a digit. Use 4-digit years; if the year is missing use the next occurrence after today. Set status to "paid" ONLY when the row is clearly marked as paid, "unpaid" ONLY when clearly marked unpaid, otherwise "auto". Do not include headers or totals as rows.`;
  }

  async function runAIVision(opts = {}) {
    const creds = aiCredentials();
    if (!creds.key) throw new Error('No AI key is configured.');
    const model = String(opts.model || creds.model).trim();
    const prompt = opts.prompt || aiPrompt();
    const url = imageCache.original || await getEnhanced();
    const base64 = url.slice(url.indexOf(',') + 1);
    const mime = url.slice(url.indexOf(':') + 1, url.indexOf(';'));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(creds.key)}`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: base64 } }] }],
          generationConfig: { temperature: 0, responseMimeType: 'application/json' },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 401) throw new Error('The Gemini API key is invalid. Replace it in config.js with a valid Google AI Studio key.');
        throw new Error(data.error?.message || `Gemini request failed (${res.status}).`);
      }
      const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
      if (!text) throw new Error('The AI returned an empty response.');
      return text;
    } finally {
      clearTimeout(timer);
    }
  }

  function commitRows(extracted, message) {
    if (!extracted.length) {
      setStatus('No date + amount rows found. Add the installments by hand in step 2.', true);
      return false;
    }
    rows = extracted;
    renderTable();
    recalc();
    setStatus(message);
    toast(`${extracted.length} row(s) extracted`);
    return true;
  }

  async function readImageFile(file) {
    const reader = new FileReader();
    reader.onload = async () => {
      imageCache = { original: String(reader.result), enhanced: null };
      el.previewWrap.hidden = false;
      el.fileName.textContent = file.name;
      el.fileMeta.textContent = `${Math.round(file.size / 1024).toLocaleString()} KB`;
      setStatus('Reading the schedule automatically…');
      updatePreview().catch(() => {});
      try {
        const best = await strongRead();
        if (best.rows.length) {
          commitRows(best.rows, `Read ${best.rows.length} row(s) automatically (${best.pass || 'OCR'}). Check them below.`);
        } else {
          const why = best.error ? ` (${String(best.error).slice(0, 140)})` : '';
          setStatus(`No date + amount rows found${why}. Add the installments by hand in step 2.`, true);
        }
      } catch (e) {
        setStatus(e?.message || 'The image could not be read.', true);
      }
    };
    reader.onerror = () => setStatus('The image could not be read.', true);
    reader.readAsDataURL(file);
  }

  async function readCSVFile(file) {
    const text = await file.text();
    if (!text.trim()) throw new Error('The CSV file is empty.');
    const extracted = rowsFromMatrix(parseDelimited(text, detectDelimiter(text)));
    el.previewWrap.hidden = true;
    el.fileName.textContent = file.name;
    el.fileMeta.textContent = 'CSV';
    commitRows(extracted, `Read ${extracted.length} row(s) from CSV. Check them below.`);
  }

  async function readExcelFile(file) {
    if (!window.XLSX) throw new Error('Excel reader did not load. Check your connection, or save the sheet as CSV.');
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
    const extracted = rowsFromMatrix(matrix);
    el.previewWrap.hidden = true;
    el.fileName.textContent = file.name;
    el.fileMeta.textContent = `XLSX · ${wb.SheetNames[0]}`;
    commitRows(extracted, `Read ${extracted.length} row(s) from Excel. Check them below.`);
  }

  async function readPDFFile(file) {
    if (!window.pdfjsLib) throw new Error('PDF reader did not load. Check your connection, or export the PDF pages as images.');
    if (window.pdfjsLib.GlobalWorkerOptions) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
    }
    setProgress(10, 'Opening PDF…');
    const buf = await file.arrayBuffer();
    const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
    let text = '';
    for (let i = 1; i <= Math.min(pdf.numPages, 6); i++) {
      const page = await pdf.getPage(i);
      const tc = await page.getTextContent();
      let lastY = null, line = '';
      for (const item of tc.items) {
        const y = item.transform?.[5] ?? 0;
        if (lastY !== null && Math.abs(y - lastY) > 3) { text += `${line}\n`; line = ''; }
        line += (line ? ' ' : '') + item.str;
        lastY = y;
      }
      if (line) text += `${line}\n`;
    }
    setProgress(45, 'Looking for dates and amounts…');
    let extracted = rowsFromText(text);
    if (!extracted.length) {
      setStatus('No text layer found — trying OCR on the first pages…');
      for (let i = 1; i <= Math.min(pdf.numPages, 3); i++) {
        const page = await pdf.getPage(i);
        const vp = page.getViewport({ scale: 1.6 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
        const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.95));
        let found = rowsFromText(await ocr(blob, 'eng', true));
        if (found.length < 2) {
          const binaryBlob = await new Promise((r) => binarizeCanvas(canvas).toBlob(r, 'image/jpeg', 0.95));
          const binaryFound = rowsFromText(await ocr(binaryBlob, 'eng', true));
          if (binaryFound.length > found.length) found = binaryFound;
        }
        if (found.length < 2) found = rowsFromColumns(await ocr(blob, 'eng', false));
        extracted.push(...found);
      }
      extracted = dedupe(extracted);
    }
    el.previewWrap.hidden = true;
    el.fileName.textContent = file.name;
    el.fileMeta.textContent = `PDF · ${pdf.numPages} page(s)`;
    commitRows(extracted, `Read ${extracted.length} row(s) from PDF. Check them below.`);
  }

  async function handleFile(file) {
    if (!file) return;
    const name = (file.name || '').toLowerCase();
    setStatus('');
    if (name.endsWith('.csv') || name.endsWith('.txt')) return readCSVFile(file).catch(fail);
    if (name.endsWith('.xlsx') || name.endsWith('.xls')) return readExcelFile(file).catch(fail);
    if (name.endsWith('.pdf')) return readPDFFile(file).catch(fail);
    if (file.type.startsWith('image/')) return readImageFile(file);
    setStatus('Unsupported file. Use PDF, Excel, CSV, or an image.', true);

    function fail(e) { setStatus(e?.message || 'The file could not be read.', true); }
  }

  /* ---------- rows + calculation ---------- */

  function renderTable() {
    el.rowCount.textContent = `${rows.length} row${rows.length === 1 ? '' : 's'}`;
    if (!rows.length) {
      el.rowsBody.innerHTML = '<tr class="empty-row"><td colspan="5">No installments yet — upload a schedule, load the example, or add a row.</td></tr>';
      return;
    }
    el.rowsBody.innerHTML = rows.map((r, i) => {
      const st = r.status || 'auto';
      return `<tr data-i="${i}">
        <td><input type="text" data-key="date" value="${esc(r.date)}" placeholder="DD/MM/YYYY" aria-label="Due date ${i + 1}"></td>
        <td><input type="text" data-key="amount" value="${esc(r.amount)}" placeholder="250000" aria-label="Amount ${i + 1}"></td>
        <td><input type="text" data-key="note" value="${esc(r.note)}" placeholder="Note" aria-label="Note ${i + 1}"></td>
        <td><select data-key="status" aria-label="Status ${i + 1}">
          <option value="auto"${st === 'auto' ? ' selected' : ''}>Auto (date)</option>
          <option value="paid"${st === 'paid' ? ' selected' : ''}>Paid</option>
          <option value="unpaid"${st === 'unpaid' ? ' selected' : ''}>Unpaid</option>
        </select></td>
        <td class="no-print"><button class="del" title="Delete row" aria-label="Delete row ${i + 1}">&times;</button></td>
      </tr>`;
    }).join('');
  }

  function recalc() {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const dateOrder = detectDateOrder(rows);
    if (el.dateOrderHint) {
      el.dateOrderHint.textContent = `Date format detected: ${dateOrder === 'MDY' ? 'Month / Day / Year' : 'Day / Month / Year'}.`;
    }
    let scheduleTotal = 0n, excluded = 0n, R = 0n, unpaidCount = 0, invalid = 0;
    const rowState = rows.map((r) => {
      const match = findDate(r.date || '');
      const iso = match ? isoFromParts(match.parts, match.kind, dateOrder) : null;
      const money = parseMoney(r.amount);
      const ok = !!iso && money !== null && money > 0n;
      if (!ok) invalid++;
      if (money === null || money <= 0n) return { iso, money: null, ok, unpaid: false };
      scheduleTotal += money;
      const status = r.status || 'auto';
      const due = iso ? new Date(`${iso}T00:00:00`) : null;
      const countsToday = el.todayToggle.checked ? due >= today : due > today;
      const unpaid = status === 'unpaid' || (status === 'auto' && !!due && countsToday);
      if (unpaid) { R += money; unpaidCount++; }
      else excluded += money;
      return { iso, money, ok, unpaid };
    });

    el.scheduleTotal.textContent = fmt(scheduleTotal);
    el.paidTotal.textContent = fmt(excluded);
    el.futureCount.textContent = String(unpaidCount);
    el.remainingMain.textContent = fmt(R);
    el.invalidHint.hidden = !invalid;
    el.invalidHint.textContent = invalid ? `${invalid} row(s) have an unreadable date or amount and are ignored.` : '';
    $$('#rowsBody tr[data-i]').forEach((tr) => {
      const s = rowState[Number(tr.dataset.i)];
      const inputs = tr.querySelectorAll('input');
      if (inputs[0]) inputs[0].classList.toggle('invalid', !s?.iso);
      if (inputs[1]) inputs[1].classList.toggle('invalid', !s?.money);
    });

    const A = parseMoney(el.buyerInput.value);
    if (A !== null && A > scheduleTotal && scheduleTotal > 0n) {
      el.aWarning.hidden = false;
      el.aWarning.textContent = `Check this: A (${fmt(A)}) is greater than the schedule total (${fmt(scheduleTotal)}).`;
    } else {
      el.aWarning.hidden = true;
      el.aWarning.textContent = '';
    }
    updatePricing(A, R, scheduleTotal, excluded, unpaidCount);
  }

  function updatePricing(A, R, scheduleTotal, excluded, unpaidCount) {
    el.eqCommPct.textContent = el.commissionInput.value || '0';
    el.eqRemaining.textContent = fmt(R);
    if (A === null || A <= 0n) {
      ['eqNet', 'eqT', 'eqComm', 'eqDown', 'eqTotal'].forEach((k) => { el[k].textContent = '—'; });
      el.formula.textContent = 'Enter A (the owner\'s requested down payment) to see the listing numbers.';
      lastCalc = { A: 0n, R, T: 0n, C: 0n, DP: 0n, Total: 0n, scheduleTotal, excluded, unpaidCount };
      return;
    }
    const [cn, cd] = commissionRatio(el.commissionInput.value);
    const T = A + R;
    const C = roundHalfUp(T * cn, cd);
    const DP = A + C;
    const Total = DP + R;
    el.eqNet.textContent = fmt(A);
    el.eqT.textContent = fmt(T);
    el.eqComm.textContent = fmt(C);
    el.eqDown.textContent = fmt(DP);
    el.eqTotal.textContent = fmt(Total);
    el.formula.textContent =
      `A ${fmt(A)} + R ${fmt(R)} = T ${fmt(T)}; C = ${el.commissionInput.value || '0'}% × T = ${fmt(C)}; DP = A + C = ${fmt(DP)}; Total = DP + R = ${fmt(Total)}.`;
    lastCalc = { A, R, T, C, DP, Total, scheduleTotal, excluded, unpaidCount };
  }

  function copyLine() {
    return `Down payment: ${fmt(lastCalc.DP)} | Remaining: ${fmt(lastCalc.R)} | Total: ${fmt(lastCalc.Total)}`;
  }

  function detailsText() {
    const pct = el.commissionInput.value || '0';
    return [
      'UNIT LISTING SUMMARY',
      `A (owner's requested down payment): ${fmt(lastCalc.A)}`,
      `R (unpaid installments): ${fmt(lastCalc.R)}`,
      `T = A + R: ${fmt(lastCalc.T)}`,
      `C (${pct}% of T): ${fmt(lastCalc.C)}`,
      `Down payment (A + C): ${fmt(lastCalc.DP)}`,
      `Remaining: ${fmt(lastCalc.R)}`,
      `Total: ${fmt(lastCalc.Total)}`,
      `Schedule total: ${fmt(lastCalc.scheduleTotal)}`,
      `Excluded rows: ${fmt(lastCalc.excluded)}`,
      '',
      copyLine(),
      '',
      ...rows.map((r, i) => `${i + 1}. ${r.date || '?'} | ${r.amount || '?'} | ${r.status || 'auto'} | ${r.note || ''}`),
    ].join('\n');
  }

  async function copyText(text, okMsg) {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove();
    }
    toast(okMsg);
  }

  function download(filename, content, type) {
    const blob = new Blob([content], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

  /* ---------- events ---------- */

  el.dropzone.addEventListener('click', () => el.fileInput.click());
  el.dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.fileInput.click(); }
  });
  el.fileInput.addEventListener('change', (e) => handleFile(e.target.files[0]));
  ['dragenter', 'dragover'].forEach((t) => el.dropzone.addEventListener(t, (e) => {
    e.preventDefault(); el.dropzone.classList.add('dragover');
  }));
  ['dragleave', 'drop'].forEach((t) => el.dropzone.addEventListener(t, (e) => {
    e.preventDefault(); el.dropzone.classList.remove('dragover');
  }));
  el.dropzone.addEventListener('drop', (e) => handleFile(e.dataTransfer.files[0]));

  function handleRowEdit(e) {
    const tr = e.target.closest('tr[data-i]');
    if (!tr || !e.target.dataset.key) return;
    const row = rows[Number(tr.dataset.i)];
    if (!row) return;
    row[e.target.dataset.key] = e.target.value;
    recalc();
  }
  el.rowsBody.addEventListener('input', handleRowEdit);
  el.rowsBody.addEventListener('change', handleRowEdit);
  el.rowsBody.addEventListener('click', (e) => {
    if (!e.target.classList.contains('del')) return;
    const tr = e.target.closest('tr[data-i]');
    rows.splice(Number(tr.dataset.i), 1);
    renderTable(); recalc();
  });

  el.addRowBtn.addEventListener('click', () => {
    rows.push({ date: '', amount: '', note: '', status: 'auto' });
    renderTable(); recalc();
    el.rowsBody.querySelector('tr[data-i]:last-child input')?.focus();
  });

  el.clearRowsBtn.addEventListener('click', () => { rows = []; renderTable(); recalc(); });

  el.demoBtn.addEventListener('click', () => {
    const base = new Date(); base.setHours(0, 0, 0, 0);
    const mk = (offset, amount, note, status) => {
      const d = new Date(base); d.setDate(d.getDate() + offset);
      return { date: `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`, amount, note, status };
    };
    rows = [
      mk(-420, '1000000', 'Paid earlier', 'paid'),
      mk(-210, '1000000', 'Paid earlier', 'paid'),
      mk(35, '500000', 'Installment 1', 'auto'),
      mk(125, '500000', 'Installment 2', 'auto'),
    ];
    el.buyerInput.value = '2,000,000';
    el.commissionInput.value = '2.5';
    renderTable(); recalc();
    toast('Client example loaded');
  });

  [el.buyerInput, el.commissionInput, el.todayToggle,
    el.decimalsSelect, el.minAmount].forEach((node) => {
    node.addEventListener('input', recalc);
    node.addEventListener('change', recalc);
  });

  document.addEventListener('input', saveSettings);
  document.addEventListener('change', saveSettings);

  el.copyBtn.addEventListener('click', () => {
    if (!lastCalc.DP) { toast('Enter A first'); return; }
    copyText(copyLine(), 'Copied');
  });
  el.copyDetailsBtn.addEventListener('click', () => copyText(detailsText(), 'Details copied'));

  el.csvBtn.addEventListener('click', () => {
    const lines = [['Due date', 'Amount', 'Status', 'Note'],
      ...rows.map((r) => [r.date, r.amount, r.status || 'auto', r.note])];
    lines.push([],
      ['A', fmt(lastCalc.A)], ['R', fmt(lastCalc.R)], ['T', fmt(lastCalc.T)],
      ['C', fmt(lastCalc.C)], ['Down payment', fmt(lastCalc.DP)], ['Total', fmt(lastCalc.Total)]);
    download('unit-listing.csv', lines.map((l) => l.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
    toast('CSV downloaded');
  });

  el.jsonBtn.addEventListener('click', () => {
    const totals = Object.fromEntries(Object.entries(lastCalc)
      .map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v]));
    const formatted = Object.fromEntries(Object.entries(lastCalc)
      .map(([k, v]) => [k, typeof v === 'bigint' ? fmt(v) : v]));
    download('unit-listing.json', JSON.stringify({
      currency: 'EGP', unit: 'piastres', installments: rows, totals, formatted,
      commissionPercent: el.commissionInput.value, generatedAt: new Date().toISOString(),
    }, null, 2), 'application/json');
    toast('JSON downloaded');
  });

  el.printBtn.addEventListener('click', () => window.print());

  applySettings();
  renderTable();
  recalc();
})();
