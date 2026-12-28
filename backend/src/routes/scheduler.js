const express = require('express');
const config = require('../services/scheduler/configService');
const scheduler = require('../services/schedulerService');
const advanced = require('../services/scheduler/advancedService');
const pool = require('../db');
const multer = require('multer');
const { generateTemplate, parseImportExcel } = require('../services/scheduler/excelImportService');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const masterPool = pool.master;

const router = express.Router();

// One-time migration: fix locked_slots UNIQUE KEY to include class_id
// so the same teacher can have the same jam for multiple classes (multi-class plot)
;(async () => {
  try {
    const [idxRows] = await pool.query(`
      SELECT INDEX_NAME FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'locked_slots'
        AND NON_UNIQUE = 0 AND INDEX_NAME != 'PRIMARY'
    `);
    // Drop any unique index that does NOT include class_id in its columns
    for (const row of idxRows) {
      const [cols] = await pool.query(`
        SELECT COLUMN_NAME FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'locked_slots'
          AND INDEX_NAME = ? ORDER BY SEQ_IN_INDEX
      `, [row.INDEX_NAME]);
      const colNames = cols.map(c => c.COLUMN_NAME);
      if (!colNames.includes('class_id')) {
        await pool.query(`ALTER TABLE locked_slots DROP INDEX \`${row.INDEX_NAME}\``).catch(() => {});
      }
    }
    // Add correct unique key (ignore if already exists)
    await pool.query(
      `ALTER TABLE locked_slots ADD UNIQUE INDEX uq_teacher_class_hari_jam (teacher_id, class_id, hari, jam_ke)`
    ).catch(() => {});
  } catch (e) {
    console.warn('[locked_slots migration]', e.message);
  }

  // One-time migration: schedule_config never had UNIQUE(name), so every save
  // INSERTed a new row and reads returned the oldest config (stale active days).
  // Keep only the latest row per name, then enforce uniqueness.
  try {
    const [dups] = await pool.query(
      `SELECT name, MAX(id) AS keep_id, COUNT(*) AS n FROM schedule_config GROUP BY name HAVING n > 1`
    );
    for (const d of dups) {
      await pool.query(`DELETE FROM schedule_config WHERE name=? AND id<>?`, [d.name, d.keep_id]);
    }
    await pool.query(
      `ALTER TABLE schedule_config ADD UNIQUE INDEX uq_schedule_config_name (name)`
    ).catch(() => {});
  } catch (e) {
    console.warn('[schedule_config migration]', e.message);
  }

  // One-time migration: max_slot — batas jam ke-N terakhir seorang guru boleh
  // dijadwalkan (mis. Penjas hanya jam 1-4 / pagi).
  await pool.query(`ALTER TABLE teacher_limits ADD COLUMN max_slot TINYINT NULL`).catch(() => {});

  // Migration: available_slots (JSON) — jam tersedia guru berbasis centang,
  // menggantikan max_slot. Data max_slot lama dikonversi jadi [1..max_slot].
  await pool.query(`ALTER TABLE teacher_limits ADD COLUMN available_slots JSON NULL`).catch(() => {});
  try {
    const [legacy] = await pool.query(
      `SELECT teacher_id, max_slot FROM teacher_limits WHERE max_slot IS NOT NULL AND available_slots IS NULL`
    );
    for (const row of legacy) {
      const arr = Array.from({ length: row.max_slot }, (_, i) => i + 1);
      await pool.query(
        `UPDATE teacher_limits SET available_slots=?, max_slot=NULL WHERE teacher_id=?`,
        [JSON.stringify(arr), row.teacher_id]
      );
    }
  } catch (e) {
    console.warn('[available_slots migration]', e.message);
  }

  // Migration: subject_limits — jam & hari tersedia per MAPEL (mis. Penjas jam 1-4)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS subject_limits (
      subject_id INT NOT NULL PRIMARY KEY,
      available_slots JSON NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `).catch(() => {});
  await pool.query(`ALTER TABLE subject_limits ADD COLUMN available_days JSON NULL`).catch(() => {});

  // Migration: detail jam tersedia PER HARI ({ hari: [jam..] }) utk guru & mapel
  await pool.query(`ALTER TABLE teacher_limits ADD COLUMN available_slots_by_day JSON NULL`).catch(() => {});
  await pool.query(`ALTER TABLE subject_limits ADD COLUMN available_slots_by_day JSON NULL`).catch(() => {});

  // Normalisasi: kunci manual dengan guru+hari+jam sama di beberapa kelas
  // (dibuat satu-per-satu via matriks Step 5) adalah multi-kelas yang sah
  await pool.query(`
    UPDATE locked_slots ls JOIN (
      SELECT teacher_id, hari, jam_ke FROM locked_slots
      GROUP BY teacher_id, hari, jam_ke HAVING COUNT(DISTINCT class_id) > 1
    ) m ON m.teacher_id = ls.teacher_id AND m.hari = ls.hari AND m.jam_ke = ls.jam_ke
    SET ls.allow_multi_class = 1
  `).catch(() => {});

  // One-time migration: standardize day name 'Ahad' → 'Minggu'.
  // AutoSchedule always wrote 'Minggu', but old data/UI used 'Ahad', so
  // Sunday rows never matched the Sunday column in jadwal pages.
  try {
    await pool.query(`UPDATE jadwal SET hari='Minggu' WHERE hari='Ahad'`);
    await pool.query(`UPDATE locked_slots SET hari='Minggu' WHERE hari='Ahad'`);
    await pool.query(
      `UPDATE schedule_config SET config_json = REPLACE(config_json, '"Ahad"', '"Minggu"')
       WHERE config_json LIKE '%"Ahad"%'`
    );
  } catch (e) {
    console.warn('[ahad→minggu migration]', e.message);
  }

  // Advanced aSc-parity tables & columns (rooms, subject_rooms, schedule_drafts, constraints)
  await advanced.ensureAdvancedTables();
})();

// Get all metadata (teachers now include gender; teacherSubjects include tingkat+is_linear; teacherLimits include available_days)
router.get('/meta', async (req, res, next) => {
  try {
    const [teachers, subjects, classes, teacherSubjects, classSubjects, teacherLimits, subjectLimits] = await Promise.all([
      config.getTeachers(),
      config.getSubjects(),
      config.getClasses(),
      config.getTeacherSubjects(),
      config.getClassSubjects(),
      config.getTeacherLimits(),
      config.getSubjectLimits()
    ]);
    res.json({ teachers, subjects, classes, teacherSubjects, classSubjects, teacherLimits, subjectLimits });
  } catch (e) { next(e); }
});

router.get('/config', async (req, res, next) => {
  try { res.json(await config.getScheduleConfig('default')); } catch (e) { next(e); }
});

router.put('/config', async (req, res, next) => {
  try { res.json(await config.upsertScheduleConfig('default', req.body)); } catch (e) { next(e); }
});

// Teacher-Subject mapping — now accepts { subjects: [{ subjectId, tingkat, isLinear }] }
router.put('/teacher-subjects/:teacherId', async (req, res, next) => {
  try {
    let subjects = req.body.subjects;
    if (!subjects && req.body.subjectIds) {
      subjects = req.body.subjectIds.map(id => ({ subjectId: id, tingkat: '', isLinear: false }));
    }
    res.json(await config.upsertTeacherSubjects(req.params.teacherId, subjects || []));
  } catch (e) { next(e); }
});

// Class-Subject mapping
router.put('/class-subjects/:classId', async (req, res, next) => {
  try {
    res.json(await config.upsertClassSubjects(req.params.classId, req.body.subjects || []));
  } catch (e) { next(e); }
});

// Bulk class-subject matrix update
router.put('/class-subjects-matrix', async (req, res, next) => {
  try {
    res.json(await config.upsertClassSubjectsMatrix(req.body.mappings || []));
  } catch (e) { next(e); }
});

// Teacher limits — accepts availableDays and/or classGenderPref (partial update supported)
router.put('/teacher-limit/:teacherId', async (req, res, next) => {
  try {
    const { maxWeek, maxDay, minLinier, availableDays, classGenderPref, availableSlots } = req.body;
    if (classGenderPref !== undefined && maxWeek === undefined && maxDay === undefined && minLinier === undefined && availableDays === undefined && availableSlots === undefined) {
      return res.json(await config.updateTeacherClassGenderPref(req.params.teacherId, classGenderPref));
    }
    res.json(await config.upsertTeacherLimit(req.params.teacherId, maxWeek, maxDay, minLinier, availableDays, classGenderPref, availableSlots));
  } catch (e) { next(e); }
});

// Jam tersedia per mapel — bulk update
router.put('/subject-limits-bulk', async (req, res, next) => {
  try {
    res.json(await config.upsertSubjectLimitsBulk(req.body.limits || []));
  } catch (e) { next(e); }
});

// Bulk teacher limits update
router.put('/teacher-limits-bulk', async (req, res, next) => {
  try {
    res.json(await config.upsertTeacherLimitsBulk(req.body.limits || []));
  } catch (e) { next(e); }
});

// Generate schedule — multi-attempt scoring + failed list + warnings + metrics
router.post('/generate', async (req, res, next) => {
  try {
    const { days, hoursByDay, slotsByTingkat, hoursByDayByTingkat, attempts } = req.body;
    const numAttempts = Math.min(12, Math.max(1, Number(attempts) || 4));
    const [teacherLimits, subjectLimits, classes] = await Promise.all([
      config.getTeacherLimits(),
      config.getSubjectLimits(),
      config.getClasses(),
    ]);
    const teacherLimitsMap = new Map(teacherLimits.map(l => [Number(l.teacher_id), {
      maxGapsPerDay: l.max_gaps_per_day,
      maxConsecutive: l.max_consecutive_lessons,
      avoidFirstSlot: l.avoid_first_slot,
      avoidLastSlot: l.avoid_last_slot,
    }]));
    const subjectLimitsMap = new Map(subjectLimits.map(l => [String(l.subject_id), {
      cardPattern: l.card_pattern,
      minDaysApart: l.min_days_apart,
    }]));

    let bestResult = null;
    let bestMetrics = null;
    for (let i = 0; i < numAttempts; i++) {
      const candidate = await scheduler.generateSchedule({ days, hoursByDay, slotsByTingkat, hoursByDayByTingkat });
      const metrics = advanced.scoreSchedule(candidate.schedule, {
        teacherLimitsMap,
        subjectLimitsMap,
        classes,
        days: days || [],
        slotsByTingkat,
        unassignedCount: candidate.totalUnassigned || 0,
      });
      if (!bestMetrics || metrics.penalty < bestMetrics.penalty) {
        bestResult = candidate;
        bestMetrics = metrics;
      }
      if (candidate.totalUnassigned === 0 && metrics.totalGaps === 0 && metrics.gapViolations === 0) break;
    }

    res.json({
      generated: bestResult.schedule,
      failed: bestResult.failed,
      failedByClass: bestResult.failedByClass,
      linearWarnings: bestResult.linearWarnings,
      capacityWarnings: bestResult.capacityWarnings,
      totalUnassigned: bestResult.totalUnassigned,
      qualityScore: bestMetrics?.score ?? 100,
      metrics: bestMetrics,
      attemptsUsed: numAttempts,
    });
  } catch (e) { next(e); }
});

// Real-time streaming generate endpoint (NDJSON progress + final result)
router.post('/generate-stream', async (req, res) => {
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const send = (obj) => {
    try { res.write(JSON.stringify(obj) + '\n'); } catch { /* client closed */ }
  };

  try {
    const { days, hoursByDay, slotsByTingkat, hoursByDayByTingkat, attempts } = req.body || {};
    const numAttempts = Math.min(12, Math.max(1, Number(attempts) || 4));
    send({ type: 'progress', percent: 5, stage: 'Memuat data guru, mapel, kelas & batasan...', attempt: 0, totalAttempts: numAttempts });

    const [teacherLimits, subjectLimits, classes] = await Promise.all([
      config.getTeacherLimits(),
      config.getSubjectLimits(),
      config.getClasses(),
    ]);
    const teacherLimitsMap = new Map(teacherLimits.map(l => [Number(l.teacher_id), {
      maxGapsPerDay: l.max_gaps_per_day,
      maxConsecutive: l.max_consecutive_lessons,
      avoidFirstSlot: l.avoid_first_slot,
      avoidLastSlot: l.avoid_last_slot,
    }]));
    const subjectLimitsMap = new Map(subjectLimits.map(l => [String(l.subject_id), {
      cardPattern: l.card_pattern,
      minDaysApart: l.min_days_apart,
    }]));

    let bestResult = null;
    let bestMetrics = null;

    for (let i = 0; i < numAttempts; i++) {
      const startPct = Math.round(10 + (i / numAttempts) * 70);
      send({
        type: 'progress',
        percent: startPct,
        stage: `Menyusun jadwal percobaan ${i + 1} dari ${numAttempts} (solver berlapis)...`,
        attempt: i + 1,
        totalAttempts: numAttempts,
        bestUnassigned: bestResult?.totalUnassigned ?? null,
        bestScore: bestMetrics?.score ?? null,
      });

      const candidate = await scheduler.generateSchedule({ days, hoursByDay, slotsByTingkat, hoursByDayByTingkat });
      const metrics = advanced.scoreSchedule(candidate.schedule, {
        teacherLimitsMap,
        subjectLimitsMap,
        classes,
        days: days || [],
        slotsByTingkat,
        unassignedCount: candidate.totalUnassigned || 0,
      });

      if (!bestMetrics || metrics.penalty < bestMetrics.penalty) {
        bestResult = candidate;
        bestMetrics = metrics;
      }

      const afterPct = Math.round(10 + ((i + 1) / numAttempts) * 70);
      send({
        type: 'progress',
        percent: afterPct,
        stage: `Percobaan ${i + 1}/${numAttempts} selesai — terbaik: ${bestResult.totalUnassigned} belum terpasang, skor ${bestMetrics.score}/100`,
        attempt: i + 1,
        totalAttempts: numAttempts,
        bestUnassigned: bestResult.totalUnassigned,
        bestScore: bestMetrics.score,
      });

      if (bestResult.totalUnassigned === 0 && bestMetrics.totalGaps === 0) break;
    }

    // Automatic final optimization pass if any cards are still unassigned
    if (bestResult && bestResult.totalUnassigned > 0 && bestResult.failed?.length > 0) {
      send({
        type: 'progress',
        percent: 88,
        stage: `Optimalisasi otomatis: mencoba memasang ${bestResult.totalUnassigned} kartu tersisa...`,
        bestUnassigned: bestResult.totalUnassigned,
        bestScore: bestMetrics?.score ?? 0,
      });
      const opt = await advanced.optimizeUnassigned({
        schedule: bestResult.schedule,
        failed: bestResult.failed,
        days: days || [],
        slotsByTingkat,
        hoursByDay,
      });
      if (opt.placedCount > 0) {
        bestResult.schedule = opt.schedule;
        bestResult.failed = opt.failed;
        bestResult.totalUnassigned = opt.remainingCount;
        bestMetrics = opt.metrics;
      }
      send({
        type: 'progress',
        percent: 96,
        stage: opt.placedCount > 0
          ? `Optimalisasi berhasil memasang +${opt.placedCount} kartu! Sisa: ${bestResult.totalUnassigned} JP.`
          : `Selesai memeriksa slot alternatif (sisa ${bestResult.totalUnassigned} JP).`,
        bestUnassigned: bestResult.totalUnassigned,
        bestScore: bestMetrics?.score ?? 0,
      });
    }

    send({
      type: 'done',
      percent: 100,
      stage: bestResult.totalUnassigned === 0
        ? 'Selesai! Semua kartu 100% terpasang.'
        : `Selesai. Tersisa ${bestResult.totalUnassigned} kartu (klik tombol Optimalisasi di board).`,
      data: {
        generated: bestResult.schedule,
        failed: bestResult.failed,
        failedByClass: bestResult.failedByClass,
        linearWarnings: bestResult.linearWarnings,
        capacityWarnings: bestResult.capacityWarnings,
        totalUnassigned: bestResult.totalUnassigned,
        qualityScore: bestMetrics?.score ?? 100,
        metrics: bestMetrics,
        attemptsUsed: numAttempts,
      },
    });
  } catch (e) {
    send({ type: 'error', message: e.message || 'Gagal generate jadwal.' });
  } finally {
    res.end();
  }
});

// Optimize / Auto-place remaining unassigned cards
router.post('/optimize', async (req, res, next) => {
  try {
    const result = await advanced.optimizeUnassigned(req.body || {});
    res.json(result);
  } catch (e) { next(e); }
});

// Pre-check / Advisor (like aSc "Test")
router.post('/diagnose', async (req, res, next) => {
  try {
    res.json(await advanced.diagnoseSchedule(req.body || {}));
  } catch (e) { next(e); }
});

// ── Rooms / Fasilitas Khusus CRUD ────────────────────────────────────────
router.get('/rooms', async (req, res, next) => {
  try { res.json(await advanced.listRooms()); } catch (e) { next(e); }
});
router.post('/rooms', async (req, res, next) => {
  try { res.json(await advanced.createRoom(req.body || {})); } catch (e) { res.status(400).json({ success: false, message: e.message }); }
});
router.put('/rooms/:id', async (req, res, next) => {
  try { res.json(await advanced.updateRoom(req.params.id, req.body || {})); } catch (e) { res.status(400).json({ success: false, message: e.message }); }
});
router.delete('/rooms/:id', async (req, res, next) => {
  try { res.json(await advanced.deleteRoom(req.params.id)); } catch (e) { next(e); }
});

// ── Drafts / Riwayat Versi Jadwal ────────────────────────────────────────
router.get('/drafts', async (req, res, next) => {
  try { res.json(await advanced.listDrafts()); } catch (e) { next(e); }
});
router.get('/drafts/:id', async (req, res, next) => {
  try {
    const draft = await advanced.getDraft(req.params.id);
    if (!draft) return res.status(404).json({ success: false, message: 'Draft tidak ditemukan.' });
    res.json(draft);
  } catch (e) { next(e); }
});
router.post('/drafts', async (req, res, next) => {
  try { res.json(await advanced.saveDraft(req.body || {})); } catch (e) { next(e); }
});
router.delete('/drafts/:id', async (req, res, next) => {
  try { res.json(await advanced.deleteDraft(req.params.id)); } catch (e) { next(e); }
});

// ── aSc TimeTables XML Export / Import ───────────────────────────────────
router.post('/export-asc-xml', async (req, res, next) => {
  try {
    const xml = await advanced.exportAscXml(req.body?.rows || null);
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="jadwal_madagaji_asc.xml"');
    res.send(xml);
  } catch (e) { next(e); }
});
router.get('/export-asc-xml', async (req, res, next) => {
  try {
    const xml = await advanced.exportAscXml(null);
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="jadwal_madagaji_asc.xml"');
    res.send(xml);
  } catch (e) { next(e); }
});
router.post('/import-asc-xml', upload.single('file'), async (req, res, next) => {
  try {
    const xmlText = req.file ? req.file.buffer.toString('utf8') : String(req.body?.xml || '');
    if (!xmlText.trim()) return res.status(400).json({ success: false, message: 'File XML tidak ditemukan.' });
    res.json(await advanced.importAscXml(xmlText));
  } catch (e) {
    res.status(400).json({ success: false, message: e.message || 'Gagal membaca XML aSc TimeTables.' });
  }
});

// Apply generated schedule (INSERT only, does not delete existing)
router.post('/apply', async (req, res, next) => {
  try {
    res.json(await scheduler.applyGeneratedSchedule(req.body.rows));
  } catch (e) { next(e); }
});

// Finalize: DELETE all existing jadwal + INSERT generated rows
router.post('/finalize', async (req, res, next) => {
  try {
    res.json(await scheduler.finalizeSchedule(req.body.rows));
  } catch (e) { next(e); }
});

// Check conflict for a single cell edit (client sends full schedule + the proposed change)
router.post('/check-conflict', async (req, res, next) => {
  try {
    const { schedule, hari, jamKe, kelas, newGuruId, excludeIdx } = req.body;
    const conflict = scheduler.checkConflict(
      schedule || [], hari, String(jamKe), String(kelas), String(newGuruId), excludeIdx ?? -1
    );
    if (conflict) {
      res.json({ hasConflict: true, message: conflict.message, conflictRow: conflict.conflictRow });
    } else {
      res.json({ hasConflict: false });
    }
  } catch (e) { next(e); }
});

// Sebaran mapel: per-class subject distribution with assigned teachers
router.get('/sebaran-mapel', async (req, res, next) => {
  try { res.json(await config.getSebaranMapel()); } catch (e) { next(e); }
});

// Detail jadwal guru: per-teacher breakdown of subjects and classes
router.get('/detail-guru', async (req, res, next) => {
  try { res.json(await config.getDetailGuru()); } catch (e) { next(e); }
});

// Reset all teacher-subject mappings
router.delete('/teacher-subjects-all', async (req, res, next) => {
  try {
    await pool.query('DELETE FROM teacher_subjects');
    res.json({ success: true });
  } catch (e) { next(e); }
});

// Reset all class-subject mappings
router.delete('/class-subjects-all', async (req, res, next) => {
  try {
    await pool.query('DELETE FROM class_subjects');
    res.json({ success: true });
  } catch (e) { next(e); }
});

// Reset all schedules
router.post('/reset', async (req, res, next) => {
  try { res.json(await scheduler.resetSchedule()); } catch (e) { next(e); }
});

// ── Locked Slots CRUD ─────────────────────────────────────────────────────

router.get('/locked-slots', async (req, res, next) => {
  try {
    const [lsRows]   = await pool.query(`SELECT * FROM locked_slots ORDER BY hari, jam_ke`);
    const [teachers] = await masterPool.query(`SELECT id, name FROM teachers`);
    const [subjects] = await masterPool.query(`SELECT id, name FROM subjects`);
    const [classes]  = await masterPool.query(`SELECT id, name FROM classes`);
    const tMap = new Map(teachers.map(t => [t.id, t.name]));
    const sMap = new Map(subjects.map(s => [s.id, s.name]));
    const cMap = new Map(classes.map(c => [c.id, c.name]));
    const rows = lsRows.map(ls => ({
      ...ls,
      teacher_name: tMap.get(ls.teacher_id) || String(ls.teacher_id),
      subject_name: sMap.get(ls.subject_id) || String(ls.subject_id),
      class_name:   cMap.get(ls.class_id)   || String(ls.class_id)
    }));
    res.json(rows);
  } catch (e) { next(e); }
});

router.post('/locked-slots', async (req, res, next) => {
  try {
    const { teacher_id, subject_id, hari } = req.body;
    // Support both single (class_id/jam_ke) and multi (class_ids/jam_kes)
    const class_ids = req.body.class_ids?.length ? req.body.class_ids.map(Number) : [Number(req.body.class_id)];
    const jam_kes   = req.body.jam_kes?.length   ? req.body.jam_kes.map(Number)   : [Number(req.body.jam_ke)];

    if (!teacher_id || !subject_id || !hari || !class_ids[0] || !jam_kes[0])
      return res.status(400).json({ message: 'teacher_id, subject_id, hari, class_ids, jam_kes wajib diisi.' });

    const insertedIds = [];
    for (const class_id of class_ids) {
      for (const jam_ke of jam_kes) {
        // allow_multi_class = 1 when same teacher teaches multiple classes at same hari+jam
        const allow_multi = class_ids.length > 1 ? 1 : 0;
        const [r] = await pool.query(
          `INSERT INTO locked_slots (teacher_id, subject_id, class_id, hari, jam_ke, allow_multi_class)
           VALUES (?,?,?,?,?,?)
           ON DUPLICATE KEY UPDATE subject_id=VALUES(subject_id), allow_multi_class=VALUES(allow_multi_class)`,
          [teacher_id, subject_id, class_id, hari, jam_ke, allow_multi]
        );
        insertedIds.push(r.insertId || null);
      }
    }
    // Kunci baru bisa membuat kombinasi multi-kelas dengan kunci lama
    // (matriks menyimpan satu kelas per simpan) — normalisasi flag-nya
    await pool.query(`
      UPDATE locked_slots ls JOIN (
        SELECT teacher_id, hari, jam_ke FROM locked_slots WHERE teacher_id = ?
        GROUP BY teacher_id, hari, jam_ke HAVING COUNT(DISTINCT class_id) > 1
      ) m ON m.teacher_id = ls.teacher_id AND m.hari = ls.hari AND m.jam_ke = ls.jam_ke
      SET ls.allow_multi_class = 1
    `, [teacher_id]).catch(() => {});
    res.json({ ids: insertedIds, success: true });
  } catch (e) { next(e); }
});

router.delete('/locked-slots/all', async (req, res, next) => {
  try {
    await pool.query('DELETE FROM locked_slots');
    res.json({ success: true });
  } catch (e) { next(e); }
});

router.delete('/locked-slots/:id', async (req, res, next) => {
  try {
    await pool.query('DELETE FROM locked_slots WHERE id=?', [req.params.id]);
    res.json({ success: true });
  } catch (e) { next(e); }
});

// ── Excel Template Download ───────────────────────────────────────────────

router.get('/excel-template', async (req, res, next) => {
  try {
    const [teachers, subjects, classes, teacherSubjectsRaw, classSubjectsRaw] = await Promise.all([
      config.getTeachers(), config.getSubjects(), config.getClasses(),
      pool.query('SELECT teacher_id, subject_id, class_id FROM teacher_subjects').then(([r]) => r),
      pool.query('SELECT class_id, subject_id, hours_per_week FROM class_subjects').then(([r]) => r),
    ]);
    const wb = await generateTemplate({ classes, subjects, teachers, teacherSubjectsRaw, classSubjectsRaw });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="template-mapping-jadwal.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (e) { next(e); }
});

// ── Excel Import Parse (preview) ──────────────────────────────────────────

router.post('/import-excel', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ message: 'File Excel tidak ditemukan.' });
    const [teachers, subjects, classes] = await Promise.all([
      config.getTeachers(), config.getSubjects(), config.getClasses()
    ]);
    const result = await parseImportExcel(req.file.buffer, { classes, subjects, teachers });
    res.json(result);
  } catch (e) { next(e); }
});

// ── Excel Import Apply ────────────────────────────────────────────────────

router.post('/import-excel/apply', async (req, res, next) => {
  try {
    const { classMappings, teacherMappings } = req.body;

    if (classMappings?.length) {
      // Group by classId → array of { subjectId, hoursPerWeek }
      const byClass = new Map();
      classMappings.forEach(m => {
        if (!byClass.has(m.classId)) byClass.set(m.classId, []);
        byClass.get(m.classId).push({ subjectId: m.subjectId, hoursPerWeek: m.hoursPerWeek });
      });
      for (const [classId, subjects] of byClass) {
        await config.upsertClassSubjects(classId, subjects);
      }
    }

    if (teacherMappings?.length) {
      // Group by teacherId → flatten to subjects array
      const byTeacher = new Map();
      teacherMappings.forEach(m => {
        if (!byTeacher.has(m.teacherId)) byTeacher.set(m.teacherId, []);
        if (m.classes?.length) {
          m.classes.forEach(cls => byTeacher.get(m.teacherId).push({ subjectId: m.subjectId, tingkat: '', classId: cls.id, isLinear: false }));
        } else {
          byTeacher.get(m.teacherId).push({ subjectId: m.subjectId, tingkat: '', isLinear: false });
        }
      });
      for (const [teacherId, subjects] of byTeacher) {
        await config.upsertTeacherSubjects(teacherId, subjects);
      }
    }

    res.json({ success: true });
  } catch (e) { next(e); }
});

module.exports = router;
