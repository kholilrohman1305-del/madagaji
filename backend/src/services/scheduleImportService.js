const ExcelJS = require('exceljs');
const { randomBytes } = require('crypto');
const pool = require('../db');

const masterPool = pool.master;

const DAY_ALIASES = {
  senin: 'Senin',
  selasa: 'Selasa',
  rabu: 'Rabu',
  kamis: 'Kamis',
  jumat: 'Jumat',
  "jum'at": 'Jumat',
  sabtu: 'Sabtu',
  minggu: 'Minggu',
  ahad: 'Minggu',
};

// Known alias mappings (normalized Excel name -> canonical master DB teacher name)
const TEACHER_ALIASES = {
  'a khoirul faizin': 'Ahmad Nurfaizin',
  'heru adi s s pd': 'Heru Adi Praptomo, S.Pd',
  'heru adi s': 'Heru Adi Praptomo, S.Pd',
  'nurul kholifah': 'Nurul Chusaibina',
};

let aliasTableReady = false;
async function ensureAliasTable() {
  if (aliasTableReady) return;
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schedule_import_aliases (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        entity_type ENUM('teacher','subject','class') NOT NULL,
        raw_norm VARCHAR(191) NOT NULL,
        raw_label VARCHAR(191) NULL,
        target_id VARCHAR(32) NOT NULL,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uniq_alias_entity_norm (entity_type, raw_norm)
      )
    `);
    aliasTableReady = true;
  } catch (err) {
    console.warn('[scheduleImportService] alias table error:', err.message);
  }
}

async function loadSavedAliases() {
  await ensureAliasTable();
  const out = { teacher: new Map(), subject: new Map(), class: new Map() };
  try {
    const [rows] = await pool.query('SELECT entity_type, raw_norm, target_id FROM schedule_import_aliases');
    rows.forEach((r) => {
      if (out[r.entity_type]) out[r.entity_type].set(String(r.raw_norm), String(r.target_id));
    });
  } catch { /* ignore */ }
  return out;
}

async function saveAliases(aliases = {}) {
  await ensureAliasTable();
  const entries = [];
  const pushGroup = (type, list) => {
    if (!Array.isArray(list)) return;
    list.forEach((item) => {
      const raw = cellText(item?.raw);
      const targetId = String(item?.targetId || '').trim();
      const norm = basicNorm(raw);
      if (!norm || !targetId) return;
      entries.push([type, norm, raw.slice(0, 190), targetId]);
    });
  };
  pushGroup('teacher', aliases.teachers);
  pushGroup('subject', aliases.subjects);
  pushGroup('class', aliases.classes);
  if (!entries.length) return 0;

  for (const [type, norm, label, targetId] of entries) {
    await pool.query(
      `INSERT INTO schedule_import_aliases (entity_type, raw_norm, raw_label, target_id)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE raw_label=VALUES(raw_label), target_id=VALUES(target_id)`,
      [type, norm, label, targetId]
    );
  }
  return entries.length;
}

function createScheduleId() {
  const time = Date.now().toString(36).slice(-6).toUpperCase().padStart(6, '0');
  const rand = randomBytes(2).toString('hex').slice(0, 3).toUpperCase();
  return `J${time}${rand}`;
}

function cellText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    if (Array.isArray(value.richText)) {
      return value.richText.map((part) => part?.text || '').join('').trim();
    }
    if (value.text !== undefined) return String(value.text).trim();
    if (value.result !== undefined) return cellText(value.result);
    return '';
  }
  return String(value).replace(/\u00a0/g, ' ').trim();
}

function normalizeDay(raw) {
  const key = cellText(raw).toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim();
  if (!key) return '';
  if (DAY_ALIASES[key]) return DAY_ALIASES[key];
  return key.charAt(0).toUpperCase() + key.slice(1);
}

function parseJamKe(raw) {
  const str = cellText(raw);
  if (!str) return '';
  const match = str.match(/\d+/);
  if (!match) return '';
  const n = Number(match[0]);
  return Number.isInteger(n) && n > 0 ? String(n) : '';
}

function basicNorm(str) {
  return cellText(str)
    .toLowerCase()
    .replace(/[’'`´?]/g, '')
    .replace(/[.,;:/\\()\[\]{}"-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTitles(str) {
  const titlePatterns = [
    /\([^)]*\)/g, // drop parenthetical notes like (Kidu), (Lor)
    /\b(dra|drs|dr|prof|ir|kh|khmj|khm|km|k|h|hj|gus|ust|ustadz|ustadzah|lc|gr)\b\.?/gi,
    /\b(s\s*\.?\s*pd\s*\.?\s*i?|m\s*\.?\s*pd\s*\.?\s*i?|s\s*\.?\s*ag|m\s*\.?\s*ag|s\s*\.?\s*si|m\s*\.?\s*si|s\s*\.?\s*kom|m\s*\.?\s*kom|s\s*\.?\s*h\s*\.?\s*i?|m\s*\.?\s*h\s*\.?\s*i?|s\s*\.?\s*e|m\s*\.?\s*e|s\s*\.?\s*sos|m\s*\.?\s*sos|s\s*\.?\s*psi|s\s*\.?\s*s|s\s*\.?\s*t|s\s*\.?\s*sn|s\s*\.?\s*hum|s\s*\.?\s*fil|m\s*\.?\s*m|a\s*\.?\s*md|s\s*\.?\s*or|s\s*\.?\s*ak)\b\.?/gi,
  ];
  let out = cellText(str).replace(/[’'`´]/g, "'");
  // Drop everything after a comma only if the tail looks like an academic degree
  const commaParts = out.split(',');
  if (commaParts.length > 1) {
    out = commaParts[0];
  }
  titlePatterns.forEach((re) => {
    out = out.replace(re, ' ');
  });
  return basicNorm(out);
}

function canonicalPhonetic(str) {
  return basicNorm(str)
    .replace(/\b(muhammad|mohammad|moh|moch|m)\b/g, 'm')
    .replace(/\b(ahmad|achmad|a)\b/g, 'a')
    .replace(/\b(khmj|khm|km|kh|k)\b/g, '')
    .replace(/ch/g, 'k')
    .replace(/kh/g, 'k')
    .replace(/dh/g, 'd')
    .replace(/dl/g, 'd')
    .replace(/th/g, 't')
    .replace(/ts/g, 't')
    .replace(/tj/g, 'j')
    .replace(/sy/g, 's')
    .replace(/sh/g, 's')
    .replace(/y/g, 'i')
    .replace(/o/g, 'a')
    .replace(/u/g, 'u')
    .replace(/(\w)\1+/g, '$1')
    .replace(/\d+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenOverlapScore(a, b) {
  const tokensA = a.split(' ').filter((t) => t.length >= 2);
  const tokensB = b.split(' ').filter((t) => t.length >= 2);
  if (!tokensA.length || !tokensB.length) return 0;
  let matched = 0;
  for (const ta of tokensA) {
    const found = tokensB.some(
      (tb) => tb === ta || (ta.length >= 4 && tb.startsWith(ta)) || (tb.length >= 4 && ta.startsWith(tb)) || diceSimilarity(ta, tb) >= 0.8
    );
    if (found) matched++;
  }
  return matched / Math.min(tokensA.length, tokensB.length);
}

function diceSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const bigrams = new Map();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigrams.set(bg, (bigrams.get(bg) || 0) + 1);
  }
  let hits = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const count = bigrams.get(bg) || 0;
    if (count > 0) {
      bigrams.set(bg, count - 1);
      hits++;
    }
  }
  return (2 * hits) / (a.length + b.length - 2);
}

function buildMatcher(items, isTeacher = false, savedAliasMap = null) {
  const exactMap = new Map();
  const normMap = new Map();
  const titleMap = new Map();
  const phoneticMap = new Map();
  const byIdMap = new Map();

  const indexed = items.map((item) => {
    const raw = cellText(item.name);
    const exact = raw.toLowerCase().replace(/\s+/g, ' ').trim();
    const norm = basicNorm(raw);
    const noTitle = isTeacher ? stripTitles(raw) : norm;
    const phon = canonicalPhonetic(noTitle);
    const entry = {
      id: String(item.id),
      name: raw,
      exact,
      norm,
      noTitle,
      phon,
    };
    byIdMap.set(entry.id, entry);
    if (!exactMap.has(exact)) exactMap.set(exact, entry);
    if (norm && !normMap.has(norm)) normMap.set(norm, entry);
    if (noTitle && !titleMap.has(noTitle)) titleMap.set(noTitle, entry);
    if (phon && !phoneticMap.has(phon)) phoneticMap.set(phon, entry);
    return entry;
  });

  function match(rawInput) {
    const raw = cellText(rawInput);
    if (!raw) return { status: 'empty', matched: null, suggestion: null, score: 0 };

    const exact = raw.toLowerCase().replace(/\s+/g, ' ').trim();
    if (exactMap.has(exact)) {
      const m = exactMap.get(exact);
      return { status: 'exact', matched: { id: m.id, name: m.name }, suggestion: null, score: 1 };
    }

    const norm = basicNorm(raw);
    // Check user-saved persistent alias from previous imports first
    if (savedAliasMap && norm && savedAliasMap.has(norm)) {
      const target = byIdMap.get(savedAliasMap.get(norm));
      if (target) {
        return { status: 'normalized', matched: { id: target.id, name: target.name }, suggestion: null, score: 1, savedAlias: true };
      }
    }

    if (norm && normMap.has(norm)) {
      const m = normMap.get(norm);
      return { status: 'normalized', matched: { id: m.id, name: m.name }, suggestion: null, score: 0.99 };
    }

    if (isTeacher && norm && TEACHER_ALIASES[norm]) {
      const targetExact = TEACHER_ALIASES[norm].toLowerCase().replace(/\s+/g, ' ').trim();
      const m = exactMap.get(targetExact) || normMap.get(basicNorm(TEACHER_ALIASES[norm]));
      if (m) {
        return { status: 'normalized', matched: { id: m.id, name: m.name }, suggestion: null, score: 1 };
      }
    }

    const noTitle = isTeacher ? stripTitles(raw) : norm;
    if (noTitle && titleMap.has(noTitle)) {
      const m = titleMap.get(noTitle);
      return { status: 'normalized', matched: { id: m.id, name: m.name }, suggestion: null, score: 0.97 };
    }

    const phon = canonicalPhonetic(noTitle);
    if (phon && phoneticMap.has(phon)) {
      const m = phoneticMap.get(phon);
      return { status: 'normalized', matched: { id: m.id, name: m.name }, suggestion: null, score: 0.95 };
    }

    // Find best candidate by similarity + token containment
    let best = null;
    let bestScore = 0;
    let secondScore = 0;
    for (const entry of indexed) {
      const s1 = diceSimilarity(noTitle, entry.noTitle);
      const s2 = diceSimilarity(phon, entry.phon);
      const s3 = diceSimilarity(norm, entry.norm);
      const tok = isTeacher ? tokenOverlapScore(phon, entry.phon) : 0;
      // Combine metrics: if all meaningful tokens match (e.g. "Astutik" -> "Astutik Fadhilah",
      // "KM. Sholihin (Kidu)" -> "KM. Sholihin S.Pd.", "A. Yusuf" -> "Ahmad Yusuf"), boost score
      const rawScore = Math.max(s1, s2, s3);
      const score = isTeacher && tok >= 1 ? Math.max(rawScore, 0.85) : rawScore;
      if (score > bestScore) {
        secondScore = bestScore;
        bestScore = score;
        best = entry;
      } else if (score > secondScore) {
        secondScore = score;
      }
    }

    // Auto-match confident & unambiguous teacher names directly to master DB record
    const isConfidentAuto =
      isTeacher &&
      best &&
      bestScore >= 0.72 &&
      (bestScore >= 0.84 || bestScore - secondScore >= 0.12);

    if (isConfidentAuto) {
      return {
        status: 'normalized',
        matched: { id: best.id, name: best.name },
        suggestion: null,
        score: Number(bestScore.toFixed(2)),
      };
    }

    return {
      status: 'unmatched',
      matched: null,
      suggestion: best && bestScore >= 0.45
        ? { id: best.id, name: best.name, score: Number(bestScore.toFixed(2)) }
        : null,
      score: Number(bestScore.toFixed(2)),
    };
  }

  return { match };
}

async function fetchMasterEntities() {
  const [[teachers], [subjects], [classes]] = await Promise.all([
    masterPool.query('SELECT id, name FROM teachers WHERE is_active=1 ORDER BY name'),
    masterPool.query('SELECT id, name FROM subjects WHERE is_active=1 ORDER BY name'),
    masterPool.query('SELECT id, name FROM classes ORDER BY name'),
  ]);
  return {
    teachers: teachers.map((t) => ({ id: String(t.id), name: cellText(t.name) })),
    subjects: subjects.map((s) => ({ id: String(s.id), name: cellText(s.name) })),
    classes: classes.map((c) => ({ id: String(c.id), name: cellText(c.name) })),
  };
}

function detectFlatSheetRows(ws) {
  let headerRowNum = -1;
  let colMap = null;
  const maxScan = Math.min(15, ws.rowCount);
  for (let r = 1; r <= maxScan; r++) {
    const row = ws.getRow(r);
    const map = {};
    for (let c = 1; c <= Math.min(15, ws.columnCount || 15); c++) {
      const h = basicNorm(row.getCell(c).value);
      if (h === 'kelas' || h.includes('nama kelas')) map.kelas = c;
      else if (h === 'hari') map.hari = c;
      else if (h === 'jam ke' || h === 'jam' || h === 'jp' || h === 'jamke') map.jamKe = c;
      else if (h.includes('guru')) map.guru = c;
      else if (h.includes('pelajaran') || h.includes('mapel')) map.mapel = c;
    }
    if (map.kelas && map.hari && map.jamKe && map.guru && map.mapel) {
      headerRowNum = r;
      colMap = map;
      break;
    }
  }
  if (!colMap) return null;

  const slots = [];
  for (let r = headerRowNum + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const kelasRaw = cellText(row.getCell(colMap.kelas).value);
    const hariRaw = cellText(row.getCell(colMap.hari).value);
    const jamRaw = cellText(row.getCell(colMap.jamKe).value);
    const guruRaw = cellText(row.getCell(colMap.guru).value);
    const mapelRaw = cellText(row.getCell(colMap.mapel).value);
    if (!kelasRaw && !hariRaw && !guruRaw && !mapelRaw) continue;
    if (!kelasRaw || !hariRaw) continue;
    if (!guruRaw && !mapelRaw) continue;
    slots.push({
      sourceRow: r,
      kelasRaw,
      hariRaw,
      hari: normalizeDay(hariRaw),
      jamKe: parseJamKe(jamRaw),
      guruRaw,
      mapelRaw,
    });
  }
  return { format: 'flat', sheetName: ws.name, slots };
}

function detectMatrixSheetRows(ws) {
  let headerRowNum = -1;
  let kelasCol = -1;
  let hariCol = -1;
  const maxScan = Math.min(12, ws.rowCount);
  for (let r = 1; r <= maxScan; r++) {
    const row = ws.getRow(r);
    let kCol = -1;
    let hCol = -1;
    let hasJam = false;
    for (let c = 1; c <= Math.min(30, ws.columnCount || 30); c++) {
      const h = basicNorm(row.getCell(c).value);
      if (h === 'kelas') kCol = c;
      else if (h === 'hari') hCol = c;
      else if (/^jam\s*(ke)?\s*\d+/.test(h)) hasJam = true;
    }
    if (kCol > 0 && hCol > 0 && hasJam) {
      headerRowNum = r;
      kelasCol = kCol;
      hariCol = hCol;
      break;
    }
  }
  if (headerRowNum < 0) return null;

  const jamHeaderRow = ws.getRow(headerRowNum);
  const subHeaderRow = ws.getRow(headerRowNum + 1);
  const jamPairs = [];
  const maxCol = ws.columnCount || 30;
  let currentJam = '';
  for (let c = 1; c <= maxCol; c++) {
    if (c === kelasCol || c === hariCol) continue;
    const topLabel = cellText(jamHeaderRow.getCell(c).value);
    const parsed = parseJamKe(topLabel);
    if (parsed && /jam/i.test(topLabel)) {
      currentJam = parsed;
    }
    const subLabel = basicNorm(subHeaderRow.getCell(c).value);
    if (!currentJam) continue;
    let pair = jamPairs.find((p) => p.jamKe === currentJam);
    if (!pair) {
      pair = { jamKe: currentJam, guruCol: null, mapelCol: null };
      jamPairs.push(pair);
    }
    if (subLabel.includes('guru') && !pair.guruCol) pair.guruCol = c;
    else if ((subLabel.includes('pelajaran') || subLabel.includes('mapel')) && !pair.mapelCol) pair.mapelCol = c;
  }

  const validPairs = jamPairs.filter((p) => p.guruCol && p.mapelCol);
  if (!validPairs.length) return null;

  const slots = [];
  let lastKelas = '';
  for (let r = headerRowNum + 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const kelasRaw = cellText(row.getCell(kelasCol).value) || lastKelas;
    const hariRaw = cellText(row.getCell(hariCol).value);
    if (!hariRaw) continue;
    if (cellText(row.getCell(kelasCol).value)) lastKelas = cellText(row.getCell(kelasCol).value);
    if (!kelasRaw) continue;
    const hari = normalizeDay(hariRaw);

    for (const pair of validPairs) {
      const guruRaw = cellText(row.getCell(pair.guruCol).value);
      const mapelRaw = cellText(row.getCell(pair.mapelCol).value);
      if (!guruRaw && !mapelRaw) continue;
      slots.push({
        sourceRow: r,
        kelasRaw,
        hariRaw,
        hari,
        jamKe: pair.jamKe,
        guruRaw,
        mapelRaw,
      });
    }
  }
  return { format: 'matrix', sheetName: ws.name, slots };
}

function parseWorkbook(wb, preferredSheetName = '') {
  const candidates = [];
  for (const ws of wb.worksheets) {
    if (preferredSheetName && ws.name !== preferredSheetName) continue;
    const flat = detectFlatSheetRows(ws);
    if (flat && flat.slots.length > 0) {
      candidates.push(flat);
      continue;
    }
    const matrix = detectMatrixSheetRows(ws);
    if (matrix && matrix.slots.length > 0) {
      candidates.push(matrix);
    }
  }
  if (!candidates.length) {
    throw new Error(
      'Format Excel tidak dikenali. Gunakan template "Jadwal Pelajaran (1-8 JP)" atau sheet "Format Baris (Filter)".'
    );
  }
  // Prefer matrix or flat (whichever has the most slots; tie prefers matrix sheet 1)
  candidates.sort((a, b) => b.slots.length - a.slots.length);
  return {
    chosen: candidates[0],
    availableSheets: wb.worksheets.map((ws) => ws.name),
  };
}

async function previewScheduleImport(buffer, options = {}) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);

  const [{ chosen, availableSheets }, master, savedAliases] = await Promise.all([
    Promise.resolve(parseWorkbook(wb, options.sheetName || '')),
    fetchMasterEntities(),
    loadSavedAliases(),
  ]);

  const classMatcher = buildMatcher(master.classes, false, savedAliases.class);
  const subjectMatcher = buildMatcher(master.subjects, false, savedAliases.subject);
  const teacherMatcher = buildMatcher(master.teachers, true, savedAliases.teacher);

  const unmatchedTeachersMap = new Map();
  const unmatchedSubjectsMap = new Map();
  const unmatchedClassesMap = new Map();

  const normalizedTeachersMap = new Map();
  const normalizedSubjectsMap = new Map();
  const normalizedClassesMap = new Map();

  const parsedRows = chosen.slots.map((slot, idx) => {
    const cRes = classMatcher.match(slot.kelasRaw);
    const sRes = subjectMatcher.match(slot.mapelRaw);
    const tRes = teacherMatcher.match(slot.guruRaw);

    if (cRes.status === 'unmatched' || cRes.status === 'empty') {
      const k = slot.kelasRaw || '(Kosong)';
      const entry = unmatchedClassesMap.get(k) || { raw: k, count: 0, suggestion: cRes.suggestion };
      entry.count += 1;
      unmatchedClassesMap.set(k, entry);
    } else if (cRes.status === 'normalized' && slot.kelasRaw !== cRes.matched.name) {
      normalizedClassesMap.set(slot.kelasRaw, { raw: slot.kelasRaw, matched: cRes.matched });
    }

    if (sRes.status === 'unmatched' || sRes.status === 'empty') {
      const k = slot.mapelRaw || '(Kosong)';
      const entry = unmatchedSubjectsMap.get(k) || { raw: k, count: 0, suggestion: sRes.suggestion };
      entry.count += 1;
      unmatchedSubjectsMap.set(k, entry);
    } else if (sRes.status === 'normalized' && slot.mapelRaw !== sRes.matched.name) {
      normalizedSubjectsMap.set(slot.mapelRaw, { raw: slot.mapelRaw, matched: sRes.matched });
    }

    if (tRes.status === 'unmatched' || tRes.status === 'empty') {
      const k = slot.guruRaw || '(Kosong)';
      const entry = unmatchedTeachersMap.get(k) || { raw: k, count: 0, suggestion: tRes.suggestion };
      entry.count += 1;
      unmatchedTeachersMap.set(k, entry);
    } else if (tRes.status === 'normalized' && slot.guruRaw !== tRes.matched.name) {
      normalizedTeachersMap.set(slot.guruRaw, { raw: slot.guruRaw, matched: tRes.matched });
    }

    const valid =
      Boolean(slot.hari && slot.jamKe && cRes.matched && sRes.matched && tRes.matched);

    return {
      idx,
      sourceRow: slot.sourceRow,
      hari: slot.hari,
      hariRaw: slot.hariRaw,
      jamKe: slot.jamKe,
      kelasRaw: slot.kelasRaw,
      kelasId: cRes.matched?.id || null,
      kelasName: cRes.matched?.name || '',
      kelasStatus: cRes.status,
      mapelRaw: slot.mapelRaw,
      mapelId: sRes.matched?.id || null,
      mapelName: sRes.matched?.name || '',
      mapelStatus: sRes.status,
      guruRaw: slot.guruRaw,
      guruId: tRes.matched?.id || null,
      guruName: tRes.matched?.name || '',
      guruStatus: tRes.status,
      valid,
    };
  });

  // Detect teacher conflicts (same teacher in >=2 different classes on same day & jam)
  const slotByTeacher = new Map();
  parsedRows.forEach((r) => {
    if (!r.guruId || !r.hari || !r.jamKe) return;
    const key = `${r.hari}|${r.jamKe}|${r.guruId}`;
    if (!slotByTeacher.has(key)) slotByTeacher.set(key, []);
    slotByTeacher.get(key).push(r);
  });

  const teacherConflicts = [];
  slotByTeacher.forEach((items) => {
    const uniqueClasses = new Set(items.map((x) => x.kelasId || x.kelasRaw));
    if (uniqueClasses.size >= 2) {
      teacherConflicts.push({
        hari: items[0].hari,
        jamKe: items[0].jamKe,
        guruId: items[0].guruId,
        guruName: items[0].guruName || items[0].guruRaw,
        classes: items.map((x) => ({
          kelas: x.kelasName || x.kelasRaw,
          mapel: x.mapelName || x.mapelRaw,
        })),
      });
    }
  });

  const validCount = parsedRows.filter((r) => r.valid).length;
  const invalidCount = parsedRows.length - validCount;

  return {
    success: true,
    sheetName: chosen.sheetName,
    format: chosen.format,
    availableSheets,
    summary: {
      totalRows: parsedRows.length,
      validCount,
      invalidCount,
      unmatchedTeachers: unmatchedTeachersMap.size,
      unmatchedSubjects: unmatchedSubjectsMap.size,
      unmatchedClasses: unmatchedClassesMap.size,
      teacherConflicts: teacherConflicts.length,
    },
    unmatched: {
      teachers: Array.from(unmatchedTeachersMap.values()).sort((a, b) => a.raw.localeCompare(b.raw, 'id')),
      subjects: Array.from(unmatchedSubjectsMap.values()).sort((a, b) => a.raw.localeCompare(b.raw, 'id')),
      classes: Array.from(unmatchedClassesMap.values()).sort((a, b) => a.raw.localeCompare(b.raw, 'id')),
    },
    normalized: {
      teachers: Array.from(normalizedTeachersMap.values()).sort((a, b) => a.raw.localeCompare(b.raw, 'id')),
      subjects: Array.from(normalizedSubjectsMap.values()).sort((a, b) => a.raw.localeCompare(b.raw, 'id')),
      classes: Array.from(normalizedClassesMap.values()).sort((a, b) => a.raw.localeCompare(b.raw, 'id')),
    },
    teacherConflicts,
    rows: parsedRows,
    master,
  };
}

async function applyScheduleImport({ rows = [], mode = 'replace', aliasesToSave = null }) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('Tidak ada data jadwal untuk disimpan.');
  }

  let savedAliasCount = 0;
  if (aliasesToSave) {
    savedAliasCount = await saveAliases(aliasesToSave).catch(() => 0);
  }

  const master = await fetchMasterEntities();
  const validTeacherIds = new Set(master.teachers.map((t) => t.id));
  const validSubjectIds = new Set(master.subjects.map((s) => s.id));
  const validClassIds = new Set(master.classes.map((c) => c.id));

  // Deduplicate by (hari, jam_ke, kelas) — last entry wins
  const uniqueSlots = new Map();
  const rejected = [];

  rows.forEach((r, idx) => {
    const hari = normalizeDay(r.hari);
    const jamKe = parseJamKe(r.jamKe);
    const kelasId = String(r.kelasId || '').trim();
    const mapelId = String(r.mapelId || '').trim();
    const guruId = String(r.guruId || '').trim();

    if (!hari || !jamKe) {
      rejected.push({ row: idx + 1, reason: 'Hari atau jam tidak valid' });
      return;
    }
    if (!validClassIds.has(kelasId)) {
      rejected.push({ row: idx + 1, reason: `Kelas tidak valid (${r.kelasRaw || kelasId})` });
      return;
    }
    if (!validSubjectIds.has(mapelId)) {
      rejected.push({ row: idx + 1, reason: `Mapel tidak valid (${r.mapelRaw || mapelId})` });
      return;
    }
    if (!validTeacherIds.has(guruId)) {
      rejected.push({ row: idx + 1, reason: `Guru tidak valid (${r.guruRaw || guruId})` });
      return;
    }

    uniqueSlots.set(`${hari}|${jamKe}|${kelasId}`, [hari, jamKe, kelasId, mapelId, guruId]);
  });

  if (rejected.length > 0) {
    const err = new Error(
      `Terdapat ${rejected.length} baris yang belum valid (guru/mapel/kelas belum cocok dengan data master). Lengkapi pemetaan terlebih dahulu.`
    );
    err.status = 400;
    err.rejected = rejected.slice(0, 20);
    throw err;
  }

  const slotList = Array.from(uniqueSlots.values());
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    let deletedCount = 0;

    if (mode === 'replace') {
      const [delRes] = await conn.query('DELETE FROM jadwal');
      deletedCount = delRes.affectedRows || 0;
    } else {
      // merge: remove only incoming (hari, jam_ke, kelas) slots
      for (const [hari, jamKe, kelasId] of slotList) {
        const [delRes] = await conn.query(
          'DELETE FROM jadwal WHERE hari=? AND jam_ke=? AND kelas=?',
          [hari, jamKe, kelasId]
        );
        deletedCount += delRes.affectedRows || 0;
      }
    }

    // Batch insert with unique IDs
    const usedIds = new Set();
    const values = slotList.map(([hari, jamKe, kelasId, mapelId, guruId]) => {
      let id = createScheduleId();
      while (usedIds.has(id)) id = createScheduleId();
      usedIds.add(id);
      return [id, hari, jamKe, kelasId, mapelId, guruId];
    });

    const chunkSize = 250;
    for (let i = 0; i < values.length; i += chunkSize) {
      const chunk = values.slice(i, i + chunkSize);
      await conn.query(
        'INSERT INTO jadwal (id, hari, jam_ke, kelas, mapel_id, guru_id) VALUES ?',
        [chunk]
      );
    }

    await conn.commit();
    return {
      success: true,
      mode,
      imported: values.length,
      deleted: deletedCount,
      savedAliases: savedAliasCount,
      message: `Berhasil mengimpor ${values.length} slot jadwal${mode === 'replace' ? ' (mengganti seluruh jadwal lama)' : ' (digabung/update per slot)'}${savedAliasCount > 0 ? ` & menyimpan ${savedAliasCount} padanan nama otomatis.` : '.'}`,
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function generateScheduleImportTemplate() {
  const master = await fetchMasterEntities();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'MadaGaji';
  wb.created = new Date();

  const days = ['Sabtu', 'Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis'];
  const maxJp = 8;

  // Sheet 1: Jadwal Pelajaran (1-8 JP)
  const ws1 = wb.addWorksheet('Jadwal Pelajaran (1-8 JP)');
  ws1.views = [{ state: 'frozen', xSplit: 2, ySplit: 5 }];

  ws1.mergeCells(1, 1, 1, 2 + maxJp * 2);
  ws1.getCell(1, 1).value = 'TEMPLATE IMPORT JADWAL PELAJARAN (1 - 8 JP)';
  ws1.getCell(1, 1).font = { bold: true, size: 13, color: { argb: 'FF1F3864' } };

  ws1.mergeCells(2, 1, 2, 2 + maxJp * 2);
  ws1.getCell(2, 1).value = 'Gunakan nama Guru, Mapel, dan Kelas sesuai sheet Referensi agar otomatis valid.';
  ws1.getCell(2, 1).font = { italic: true, size: 10, color: { argb: 'FF475569' } };

  ws1.mergeCells(4, 1, 5, 1);
  ws1.mergeCells(4, 2, 5, 2);
  ws1.getCell(4, 1).value = 'Kelas';
  ws1.getCell(4, 2).value = 'Hari';

  for (let jp = 1; jp <= maxJp; jp++) {
    const startCol = 3 + (jp - 1) * 2;
    ws1.mergeCells(4, startCol, 4, startCol + 1);
    ws1.getCell(4, startCol).value = `Jam ke-${jp}`;
    ws1.getCell(5, startCol).value = 'Nama Guru';
    ws1.getCell(5, startCol + 1).value = 'Mata Pelajaran';
    ws1.getColumn(startCol).width = 24;
    ws1.getColumn(startCol + 1).width = 18;
  }

  for (let c = 1; c <= 2 + maxJp * 2; c++) {
    const h4 = ws1.getCell(4, c);
    const h5 = ws1.getCell(5, c);
    h4.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    h4.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
    h4.alignment = { horizontal: 'center', vertical: 'middle' };
    h5.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    h5.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F5597' } };
    h5.alignment = { horizontal: 'center', vertical: 'middle' };
  }
  ws1.getColumn(1).width = 12;
  ws1.getColumn(2).width = 12;

  master.classes.forEach((cls) => {
    days.forEach((hari) => {
      const row = ws1.addRow([cls.name, hari]);
      row.getCell(1).font = { bold: true };
    });
  });

  // Sheet 2: Format Baris (Filter)
  const ws2 = wb.addWorksheet('Format Baris (Filter)');
  ws2.views = [{ state: 'frozen', ySplit: 3 }];
  ws2.mergeCells('A1:E1');
  ws2.getCell('A1').value = 'DATA JADWAL FORMAT BARIS (KELAS | HARI | JAM KE | NAMA GURU | MATA PELAJARAN)';
  ws2.getCell('A1').font = { bold: true, size: 12, color: { argb: 'FF1F3864' } };
  ws2.getRow(3).values = ['Kelas', 'Hari', 'Jam Ke', 'Nama Guru', 'Mata Pelajaran'];
  ws2.getRow(3).eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
    cell.alignment = { horizontal: 'center' };
  });
  ws2.getColumn(1).width = 12;
  ws2.getColumn(2).width = 12;
  ws2.getColumn(3).width = 12;
  ws2.getColumn(4).width = 30;
  ws2.getColumn(5).width = 24;

  // Reference sheets
  const wsGuru = wb.addWorksheet('Ref Guru');
  wsGuru.addRow(['ID', 'Nama Guru Resmi']);
  master.teachers.forEach((t) => wsGuru.addRow([t.id, t.name]));
  wsGuru.getColumn(2).width = 34;

  const wsMapel = wb.addWorksheet('Ref Mapel');
  wsMapel.addRow(['ID', 'Nama Mata Pelajaran Resmi']);
  master.subjects.forEach((s) => wsMapel.addRow([s.id, s.name]));
  wsMapel.getColumn(2).width = 32;

  const wsKelas = wb.addWorksheet('Ref Kelas');
  wsKelas.addRow(['ID', 'Nama Kelas Resmi']);
  master.classes.forEach((c) => wsKelas.addRow([c.id, c.name]));
  wsKelas.getColumn(2).width = 16;

  return wb;
}

module.exports = {
  previewScheduleImport,
  applyScheduleImport,
  generateScheduleImportTemplate,
};
