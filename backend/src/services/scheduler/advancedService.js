const pool = require('../../db');
const {
  getTeachers,
  getSubjects,
  getClasses,
  getTeacherSubjects,
  getClassSubjects,
  getTeacherLimits,
  getSubjectLimits,
  getScheduleConfig,
  invalidateMetaCache,
} = require('./configService');

let migrationDone = false;

async function ensureAdvancedTables() {
  if (migrationDone) return;
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS rooms (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        code VARCHAR(30) NULL,
        room_type VARCHAR(40) NOT NULL DEFAULT 'khusus',
        capacity INT NOT NULL DEFAULT 1,
        notes VARCHAR(255) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uniq_rooms_name (name)
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS subject_rooms (
        subject_id INT NOT NULL,
        room_id INT NOT NULL,
        PRIMARY KEY (subject_id, room_id),
        KEY idx_sr_room (room_id)
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS schedule_drafts (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        notes VARCHAR(255) NULL,
        total_slots INT NOT NULL DEFAULT 0,
        unassigned_count INT NOT NULL DEFAULT 0,
        quality_score INT NOT NULL DEFAULT 0,
        metrics_json LONGTEXT NULL,
        rows_json LONGTEXT NOT NULL,
        failed_json LONGTEXT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);

    const alterStmts = [
      `ALTER TABLE teacher_limits ADD COLUMN max_gaps_per_day INT NULL`,
      `ALTER TABLE teacher_limits ADD COLUMN max_consecutive_lessons INT NULL`,
      `ALTER TABLE teacher_limits ADD COLUMN avoid_first_slot TINYINT(1) NOT NULL DEFAULT 0`,
      `ALTER TABLE teacher_limits ADD COLUMN avoid_last_slot TINYINT(1) NOT NULL DEFAULT 0`,
      `ALTER TABLE subject_limits ADD COLUMN card_pattern VARCHAR(40) NULL`,
      `ALTER TABLE subject_limits ADD COLUMN min_days_apart INT NULL`,
    ];
    for (const stmt of alterStmts) {
      await pool.query(stmt).catch(() => {});
    }

    migrationDone = true;
  } catch (err) {
    console.warn('[advancedService migration]', err.message);
  }
}

// ── Rooms CRUD ──────────────────────────────────────────────────────────

async function listRooms() {
  await ensureAdvancedTables();
  const [rooms] = await pool.query('SELECT * FROM rooms ORDER BY name');
  const [links] = await pool.query('SELECT subject_id, room_id FROM subject_rooms');
  const byRoom = new Map();
  links.forEach((l) => {
    const rid = Number(l.room_id);
    if (!byRoom.has(rid)) byRoom.set(rid, []);
    byRoom.get(rid).push(String(l.subject_id));
  });
  return rooms.map((r) => ({
    ...r,
    subjectIds: byRoom.get(Number(r.id)) || [],
  }));
}

async function createRoom({ name, code, room_type, capacity, notes, subjectIds }) {
  await ensureAdvancedTables();
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Nama ruangan wajib diisi.');
  const cap = Math.max(1, Number(capacity) || 1);
  const [res] = await pool.query(
    `INSERT INTO rooms (name, code, room_type, capacity, notes) VALUES (?, ?, ?, ?, ?)`,
    [cleanName, String(code || '').trim() || null, String(room_type || 'khusus'), cap, String(notes || '').trim() || null]
  );
  const roomId = res.insertId;
  if (Array.isArray(subjectIds) && subjectIds.length > 0) {
    const values = subjectIds.map((sid) => [Number(sid), roomId]);
    await pool.query('INSERT IGNORE INTO subject_rooms (subject_id, room_id) VALUES ?', [values]);
  }
  return { success: true, id: roomId, message: 'Ruangan berhasil ditambahkan.' };
}

async function updateRoom(id, { name, code, room_type, capacity, notes, subjectIds }) {
  await ensureAdvancedTables();
  const roomId = Number(id);
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Nama ruangan wajib diisi.');
  const cap = Math.max(1, Number(capacity) || 1);
  await pool.query(
    `UPDATE rooms SET name=?, code=?, room_type=?, capacity=?, notes=? WHERE id=?`,
    [cleanName, String(code || '').trim() || null, String(room_type || 'khusus'), cap, String(notes || '').trim() || null, roomId]
  );
  if (Array.isArray(subjectIds)) {
    await pool.query('DELETE FROM subject_rooms WHERE room_id=?', [roomId]);
    if (subjectIds.length > 0) {
      const values = subjectIds.map((sid) => [Number(sid), roomId]);
      await pool.query('INSERT IGNORE INTO subject_rooms (subject_id, room_id) VALUES ?', [values]);
    }
  }
  return { success: true, message: 'Ruangan berhasil diperbarui.' };
}

async function deleteRoom(id) {
  await ensureAdvancedTables();
  const roomId = Number(id);
  await pool.query('DELETE FROM subject_rooms WHERE room_id=?', [roomId]);
  await pool.query('DELETE FROM rooms WHERE id=?', [roomId]);
  return { success: true, message: 'Ruangan berhasil dihapus.' };
}

async function getSubjectRoomMap() {
  await ensureAdvancedTables();
  const [rows] = await pool.query(`
    SELECT sr.subject_id, r.id AS room_id, r.name, r.capacity
    FROM subject_rooms sr
    JOIN rooms r ON r.id = sr.room_id
  `);
  const map = new Map();
  rows.forEach((r) => {
    const key = String(r.subject_id);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ id: Number(r.room_id), name: r.name, capacity: Number(r.capacity) || 1 });
  });
  return map;
}

// ── Drafts CRUD ─────────────────────────────────────────────────────────

async function listDrafts() {
  await ensureAdvancedTables();
  const [rows] = await pool.query(
    `SELECT id, name, notes, total_slots, unassigned_count, quality_score, metrics_json, created_at
     FROM schedule_drafts ORDER BY id DESC LIMIT 50`
  );
  return rows.map((r) => ({
    ...r,
    metrics: r.metrics_json ? safeParseJson(r.metrics_json, null) : null,
  }));
}

async function saveDraft({ name, notes, rows, failed, metrics, qualityScore }) {
  await ensureAdvancedTables();
  const cleanName = String(name || '').trim() || `Draft ${new Date().toLocaleString('id-ID')}`;
  const rowArr = Array.isArray(rows) ? rows : [];
  const failedArr = Array.isArray(failed) ? failed : [];
  const unassignedCount = failedArr.reduce((sum, f) => sum + (Number(f.jumlahJam) || 1), 0);
  const [res] = await pool.query(
    `INSERT INTO schedule_drafts (name, notes, total_slots, unassigned_count, quality_score, metrics_json, rows_json, failed_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      cleanName,
      String(notes || '').trim() || null,
      rowArr.length,
      unassignedCount,
      Number(qualityScore || 0),
      metrics ? JSON.stringify(metrics) : null,
      JSON.stringify(rowArr),
      JSON.stringify(failedArr),
    ]
  );
  return { success: true, id: res.insertId, message: `Draft "${cleanName}" berhasil disimpan.` };
}

async function getDraft(id) {
  await ensureAdvancedTables();
  const [rows] = await pool.query('SELECT * FROM schedule_drafts WHERE id=?', [Number(id)]);
  if (!rows.length) return null;
  const r = rows[0];
  return {
    id: r.id,
    name: r.name,
    notes: r.notes,
    total_slots: r.total_slots,
    unassigned_count: r.unassigned_count,
    quality_score: r.quality_score,
    metrics: safeParseJson(r.metrics_json, null),
    rows: safeParseJson(r.rows_json, []),
    failed: safeParseJson(r.failed_json, []),
    created_at: r.created_at,
  };
}

async function deleteDraft(id) {
  await ensureAdvancedTables();
  await pool.query('DELETE FROM schedule_drafts WHERE id=?', [Number(id)]);
  return { success: true, message: 'Draft berhasil dihapus.' };
}

// ── Quality Scoring (Soft Constraints) ──────────────────────────────────

function safeParseJson(val, fallback) {
  if (!val) return fallback;
  if (typeof val === 'object') return val;
  try {
    return JSON.parse(val);
  } catch {
    return fallback;
  }
}

function extractTingkatLocal(className) {
  const n = String(className || '').toUpperCase().trim();
  if (n.startsWith('XII') || n.startsWith('12')) return 'XII';
  if (n.startsWith('XI') || n.startsWith('11')) return 'XI';
  if (n.startsWith('X') || n.startsWith('10')) return 'X';
  return '';
}

function canTeacherTeachClass(teacherSubjects, teacherId, subjectId, classTingkat, classId) {
  return teacherSubjects.some((ts) => {
    if (String(ts.teacher_id) !== String(teacherId)) return false;
    if (String(ts.subject_id) !== String(subjectId)) return false;
    if (Number(ts.class_id || 0) > 0) return String(ts.class_id) === String(classId);
    return !ts.tingkat || ts.tingkat === classTingkat;
  });
}

function teacherSlotAllowed(lim, day, hour) {
  if (!lim) return true;
  if (Array.isArray(lim.available_days) && lim.available_days.length > 0 && !lim.available_days.includes(day)) return false;
  if (lim.available_slots_by_day && typeof lim.available_slots_by_day === 'object' && Array.isArray(lim.available_slots_by_day[day]) && lim.available_slots_by_day[day].length > 0) {
    return lim.available_slots_by_day[day].map(Number).includes(Number(hour));
  }
  if (Array.isArray(lim.available_slots) && lim.available_slots.length > 0) {
    return lim.available_slots.map(Number).includes(Number(hour));
  }
  return true;
}

function subjectSlotAllowedLocal(sLim, day, hour) {
  if (!sLim) return true;
  if (Array.isArray(sLim.available_days) && sLim.available_days.length > 0 && !sLim.available_days.includes(day)) return false;
  if (sLim.available_slots_by_day && typeof sLim.available_slots_by_day === 'object' && Array.isArray(sLim.available_slots_by_day[day]) && sLim.available_slots_by_day[day].length > 0) {
    return sLim.available_slots_by_day[day].map(Number).includes(Number(hour));
  }
  if (Array.isArray(sLim.available_slots) && sLim.available_slots.length > 0) {
    return sLim.available_slots.map(Number).includes(Number(hour));
  }
  return true;
}

function genderPrefAllowed(pref, kelasType) {
  const p = String(pref || 'both').toUpperCase();
  const kt = String(kelasType || '').toUpperCase();
  if (!p || p === 'BOTH' || !kt || kt === 'PA_PI') return true;
  return p === kt;
}

/**
 * Constraint-respecting optimizer that attempts to place all remaining unassigned cards
 * into an existing schedule using:
 *  1. Direct free slot placement
 *  2. 1-hop ejection/relocation of a non-locked blocker card to another valid slot
 *  3. Swap-teacher placement (if another eligible teacher is free at that slot)
 */
async function optimizeUnassigned({ schedule = [], failed = [], days = [], slotsByTingkat = {}, hoursByDay = {} }) {
  await ensureAdvancedTables();
  const [teachers, subjects, classes, teacherSubjects, teacherLimits, subjectLimits, rooms] = await Promise.all([
    getTeachers(),
    getSubjects(),
    getClasses(),
    getTeacherSubjects(),
    getTeacherLimits(),
    getSubjectLimits(),
    listRooms(),
  ]);

  const classMap = new Map(classes.map((c) => [String(c.id), c]));
  const subjectMap = new Map(subjects.map((s) => [String(s.id), s]));
  const teacherMap = new Map(teachers.map((t) => [String(t.id), t]));
  const tLimitMap = new Map(teacherLimits.map((l) => [String(l.teacher_id), l]));
  const sLimitMap = new Map(subjectLimits.map((l) => [String(l.subject_id), l]));

  const subjectRoomsMap = new Map();
  rooms.forEach((r) => {
    (r.subjectIds || []).forEach((sid) => {
      const k = String(sid);
      if (!subjectRoomsMap.has(k)) subjectRoomsMap.set(k, []);
      subjectRoomsMap.get(k).push(r);
    });
  });

  const activeDays = days.length ? days : ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];
  const getSlotsFor = (tingkat, day) => {
    const arr = slotsByTingkat?.[tingkat]?.[day];
    if (Array.isArray(arr) && arr.length) return arr.map(Number);
    const n = Number(hoursByDay?.[day] || 8);
    return Array.from({ length: n }, (_, i) => i + 1);
  };

  // Clone schedule
  const rows = schedule.map((r) => ({ ...r }));

  // Build busy indices
  const classSlotMap = new Map(); // class|day|hour -> rowIndex
  const teacherBusy = new Set(); // teacher|day|hour
  const teacherWeekLoad = new Map();
  const teacherDayLoad = new Map();

  const indexRow = (idx, r) => {
    classSlotMap.set(`${r.kelas}|${r.hari}|${r.jamKe}`, idx);
    teacherBusy.add(`${r.guruId}|${r.hari}|${r.jamKe}`);
    teacherWeekLoad.set(String(r.guruId), (teacherWeekLoad.get(String(r.guruId)) || 0) + 1);
    const td = `${r.guruId}|${r.hari}`;
    teacherDayLoad.set(td, (teacherDayLoad.get(td) || 0) + 1);
  };

  const unindexRow = (r) => {
    classSlotMap.delete(`${r.kelas}|${r.hari}|${r.jamKe}`);
    teacherBusy.delete(`${r.guruId}|${r.hari}|${r.jamKe}`);
    teacherWeekLoad.set(String(r.guruId), Math.max(0, (teacherWeekLoad.get(String(r.guruId)) || 0) - 1));
    const td = `${r.guruId}|${r.hari}`;
    teacherDayLoad.set(td, Math.max(0, (teacherDayLoad.get(td) || 0) - 1));
  };

  rows.forEach((r, idx) => indexRow(idx, r));

  const roomAvailable = (subjectId, day, hour, excludeClass) => {
    const needed = subjectRoomsMap.get(String(subjectId)) || [];
    for (const room of needed) {
      let used = 0;
      for (const r of rows) {
        if (!r || r._removed) continue;
        if (r.hari === day && String(r.jamKe) === String(hour) && String(r.kelas) !== String(excludeClass)) {
          if ((subjectRoomsMap.get(String(r.mapelId)) || []).some((rm) => rm.id === room.id)) used++;
        }
      }
      if (used >= Math.max(1, Number(room.capacity) || 1)) return false;
    }
    return true;
  };

  const canPlace = (classId, subjectId, teacherId, day, hour, ignoreLoadLimits = false) => {
    const cls = classMap.get(String(classId));
    if (!cls) return false;
    const tLim = tLimitMap.get(String(teacherId));
    const sLim = sLimitMap.get(String(subjectId));
    if (!teacherSlotAllowed(tLim, day, hour)) return false;
    if (!subjectSlotAllowedLocal(sLim, day, hour)) return false;
    if (!ignoreLoadLimits && tLim?.max_hours_per_week != null && (teacherWeekLoad.get(String(teacherId)) || 0) >= Number(tLim.max_hours_per_week)) return false;
    if (!ignoreLoadLimits && tLim?.max_hours_per_day != null && (teacherDayLoad.get(`${teacherId}|${day}`) || 0) >= Number(tLim.max_hours_per_day)) return false;
    if (classSlotMap.has(`${classId}|${day}|${hour}`)) return false;
    if (teacherBusy.has(`${teacherId}|${day}|${hour}`)) return false;
    if (!roomAvailable(subjectId, day, hour, classId)) return false;
    return true;
  };

  // Expand failed items into individual 1-JP units
  const queue = [];
  (failed || []).forEach((f) => {
    const cnt = Math.max(1, Number(f.jumlahJam) || 1);
    for (let i = 0; i < cnt; i++) {
      queue.push({ kelas: String(f.kelas), mapelId: String(f.mapelId), original: f });
    }
  });

  const placedLogs = [];

  // Index helper to find teacher's row at (teacherId, day, hour)
  const findTeacherRowIdx = (teacherId, day, hour) => {
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r) continue;
      if (String(r.guruId) === String(teacherId) && r.hari === day && String(r.jamKe) === String(hour)) return i;
    }
    return -1;
  };

  // Try to relocate an existing non-locked row `rIdx` to any valid free slot in its own class
  const tryRelocateRow = (rIdx, ignoreLoad = false, forbiddenSlotKey = '') => {
    const r = rows[rIdx];
    if (!r || r.locked) return null;
    const rCls = classMap.get(String(r.kelas));
    const rTingkat = extractTingkatLocal(rCls?.name || '');
    const orig = { ...r };
    unindexRow(orig);
    for (const d of activeDays) {
      for (const h of getSlotsFor(rTingkat, d)) {
        if (d === orig.hari && String(h) === String(orig.jamKe)) continue;
        if (forbiddenSlotKey && `${orig.kelas}|${d}|${h}` === forbiddenSlotKey) continue;
        if (canPlace(orig.kelas, orig.mapelId, orig.guruId, d, h, ignoreLoad)) {
          const moved = { ...orig, hari: d, jamKe: String(h) };
          rows[rIdx] = moved;
          indexRow(rIdx, moved);
          return { orig, moved, rIdx };
        }
      }
    }
    // rollback
    indexRow(rIdx, orig);
    return null;
  };

  // Try to place a single unit with escalating strategies (Passes 1..4)
  const tryPlaceUnit = (unit, ignoreLoad = false) => {
    const cls = classMap.get(unit.kelas);
    if (!cls) return false;
    const tingkat = extractTingkatLocal(cls.name);
    const candidates = teachers.filter((t) => {
      if (!canTeacherTeachClass(teacherSubjects, t.id, unit.mapelId, tingkat, unit.kelas)) return false;
      const pref = tLimitMap.get(String(t.id))?.class_gender_pref || 'both';
      return genderPrefAllowed(pref, cls.kelas_type);
    });
    const sLim = sLimitMap.get(String(unit.mapelId));

    // Pass 1: Direct free slot
    for (const teacher of candidates) {
      const tLim = tLimitMap.get(String(teacher.id));
      if (!ignoreLoad && tLim?.max_hours_per_week != null && (teacherWeekLoad.get(String(teacher.id)) || 0) >= Number(tLim.max_hours_per_week)) continue;
      for (const day of activeDays) {
        if (!ignoreLoad && tLim?.max_hours_per_day != null && (teacherDayLoad.get(`${teacher.id}|${day}`) || 0) >= Number(tLim.max_hours_per_day)) continue;
        for (const hour of getSlotsFor(tingkat, day)) {
          if (canPlace(unit.kelas, unit.mapelId, teacher.id, day, hour, ignoreLoad)) {
            const newRow = { hari: day, jamKe: String(hour), kelas: unit.kelas, mapelId: unit.mapelId, guruId: String(teacher.id), locked: false };
            const idx = rows.length;
            rows.push(newRow);
            indexRow(idx, newRow);
            placedLogs.push(`${cls.name} • ${subjectMap.get(unit.mapelId)?.name || unit.mapelId} → ${day} J${hour} (${teacher.name})`);
            return true;
          }
        }
      }
    }

    // Pass 2: Class-side 1-hop ejection (target slot occupied by non-locked blocker B, teacher T is free)
    for (const teacher of candidates) {
      const tLim = tLimitMap.get(String(teacher.id));
      if (!ignoreLoad && tLim?.max_hours_per_week != null && (teacherWeekLoad.get(String(teacher.id)) || 0) >= Number(tLim.max_hours_per_week)) continue;
      for (const day of activeDays) {
        if (!ignoreLoad && tLim?.max_hours_per_day != null && (teacherDayLoad.get(`${teacher.id}|${day}`) || 0) >= Number(tLim.max_hours_per_day)) continue;
        for (const hour of getSlotsFor(tingkat, day)) {
          if (!teacherSlotAllowed(tLim, day, hour) || !subjectSlotAllowedLocal(sLim, day, hour)) continue;
          if (teacherBusy.has(`${teacher.id}|${day}|${hour}`)) continue;
          if (!roomAvailable(unit.mapelId, day, hour, unit.kelas)) continue;
          const bIdx = classSlotMap.get(`${unit.kelas}|${day}|${hour}`);
          if (bIdx === undefined) continue;
          const moved = tryRelocateRow(bIdx, ignoreLoad, `${unit.kelas}|${day}|${hour}`);
          if (moved) {
            const newRow = { hari: day, jamKe: String(hour), kelas: unit.kelas, mapelId: unit.mapelId, guruId: String(teacher.id), locked: false };
            const idx = rows.length;
            rows.push(newRow);
            indexRow(idx, newRow);
            placedLogs.push(`${cls.name} • ${subjectMap.get(unit.mapelId)?.name || unit.mapelId} → ${day} J${hour} (geser ${subjectMap.get(String(moved.orig.mapelId))?.name || moved.orig.mapelId})`);
            return true;
          }
        }
      }
    }

    // Pass 3: Teacher-side eviction (target class slot FREE, teacher T busy in another class c2 → move c2's row!)
    for (const teacher of candidates) {
      const tLim = tLimitMap.get(String(teacher.id));
      if (!ignoreLoad && tLim?.max_hours_per_week != null && (teacherWeekLoad.get(String(teacher.id)) || 0) >= Number(tLim.max_hours_per_week)) continue;
      for (const day of activeDays) {
        for (const hour of getSlotsFor(tingkat, day)) {
          if (!teacherSlotAllowed(tLim, day, hour) || !subjectSlotAllowedLocal(sLim, day, hour)) continue;
          if (classSlotMap.has(`${unit.kelas}|${day}|${hour}`)) continue;
          if (!teacherBusy.has(`${teacher.id}|${day}|${hour}`)) continue;
          if (!roomAvailable(unit.mapelId, day, hour, unit.kelas)) continue;
          const tIdx = findTeacherRowIdx(teacher.id, day, hour);
          if (tIdx < 0) continue;
          const moved = tryRelocateRow(tIdx, ignoreLoad);
          if (moved) {
            if (!canPlace(unit.kelas, unit.mapelId, teacher.id, day, hour, ignoreLoad)) {
              // rollback teacher-side move
              unindexRow(moved.moved);
              rows[moved.rIdx] = moved.orig;
              indexRow(moved.rIdx, moved.orig);
              continue;
            }
            const newRow = { hari: day, jamKe: String(hour), kelas: unit.kelas, mapelId: unit.mapelId, guruId: String(teacher.id), locked: false };
            const idx = rows.length;
            rows.push(newRow);
            indexRow(idx, newRow);
            placedLogs.push(`${cls.name} • ${subjectMap.get(unit.mapelId)?.name || unit.mapelId} → ${day} J${hour} (eviksi guru dari ${classMap.get(String(moved.orig.kelas))?.name || moved.orig.kelas})`);
            return true;
          }
        }
      }
    }

    // Pass 4: Dual-side atomic swap (target class occupied by B AND teacher T busy in c2 → move BOTH!)
    for (const teacher of candidates) {
      const tLim = tLimitMap.get(String(teacher.id));
      if (!ignoreLoad && tLim?.max_hours_per_week != null && (teacherWeekLoad.get(String(teacher.id)) || 0) >= Number(tLim.max_hours_per_week)) continue;
      for (const day of activeDays) {
        for (const hour of getSlotsFor(tingkat, day)) {
          if (!teacherSlotAllowed(tLim, day, hour) || !subjectSlotAllowedLocal(sLim, day, hour)) continue;
          const bIdx = classSlotMap.get(`${unit.kelas}|${day}|${hour}`);
          const tIdx = findTeacherRowIdx(teacher.id, day, hour);
          if (bIdx === undefined || tIdx < 0 || bIdx === tIdx) continue;
          if (rows[bIdx]?.locked || rows[tIdx]?.locked) continue;
          if (!roomAvailable(unit.mapelId, day, hour, unit.kelas)) continue;

          const movedT = tryRelocateRow(tIdx, ignoreLoad, `${unit.kelas}|${day}|${hour}`);
          if (!movedT) continue;
          const movedB = tryRelocateRow(bIdx, ignoreLoad, `${unit.kelas}|${day}|${hour}`);
          if (!movedB || !canPlace(unit.kelas, unit.mapelId, teacher.id, day, hour, ignoreLoad)) {
            if (movedB) {
              unindexRow(movedB.moved);
              rows[movedB.rIdx] = movedB.orig;
              indexRow(movedB.rIdx, movedB.orig);
            }
            unindexRow(movedT.moved);
            rows[movedT.rIdx] = movedT.orig;
            indexRow(movedT.rIdx, movedT.orig);
            continue;
          }

          const newRow = { hari: day, jamKe: String(hour), kelas: unit.kelas, mapelId: unit.mapelId, guruId: String(teacher.id), locked: false };
          const idx = rows.length;
          rows.push(newRow);
          indexRow(idx, newRow);
          placedLogs.push(`${cls.name} • ${subjectMap.get(unit.mapelId)?.name || unit.mapelId} → ${day} J${hour} (tukar ganda)`);
          return true;
        }
      }
    }

    return false;
  };

  // Run multi-round optimization: strict first, then load-relaxed passes
  let pending = [...queue];
  for (const ignoreLoad of [false, true]) {
    let improved = true;
    let rounds = 0;
    while (improved && pending.length > 0 && rounds < 4) {
      improved = false;
      rounds++;
      const nextPending = [];
      for (const unit of pending) {
        if (tryPlaceUnit(unit, ignoreLoad)) {
          improved = true;
        } else {
          nextPending.push(unit);
        }
      }
      pending = nextPending;
    }
  }
  const stillFailedUnits = pending;

  // Group remaining failed units back
  const failedMap = new Map();
  for (const u of stillFailedUnits) {
    const key = `${u.kelas}|${u.mapelId}`;
    if (!failedMap.has(key)) {
      failedMap.set(key, {
        ...(u.original || {}),
        kelas: u.kelas,
        kelasName: classMap.get(u.kelas)?.name || u.original?.kelasName || u.kelas,
        mapelId: u.mapelId,
        mapelName: subjectMap.get(u.mapelId)?.name || u.original?.mapelName || u.mapelId,
        jumlahJam: 0,
      });
    }
    failedMap.get(key).jumlahJam += 1;
  }
  const nextFailed = [...failedMap.values()];
  const totalUnassigned = nextFailed.reduce((s, f) => s + f.jumlahJam, 0);

  const teacherLimitsScoreMap = new Map(teacherLimits.map((l) => [Number(l.teacher_id), {
    maxGapsPerDay: l.max_gaps_per_day,
    maxConsecutive: l.max_consecutive_lessons,
    avoidFirstSlot: l.avoid_first_slot,
    avoidLastSlot: l.avoid_last_slot,
  }]));
  const subjectLimitsScoreMap = new Map(subjectLimits.map((l) => [String(l.subject_id), {
    cardPattern: l.card_pattern,
    minDaysApart: l.min_days_apart,
  }]));
  const metrics = scoreSchedule(rows, {
    teacherLimitsMap: teacherLimitsScoreMap,
    subjectLimitsMap: subjectLimitsScoreMap,
    classes,
    days: activeDays,
    slotsByTingkat,
    unassignedCount: totalUnassigned,
  });

  return {
    success: true,
    schedule: rows,
    failed: nextFailed,
    placedCount: placedLogs.length,
    remainingCount: totalUnassigned,
    placedLogs,
    qualityScore: metrics.score,
    metrics,
    message:
      placedLogs.length > 0
        ? `Optimalisasi berhasil memasang ${placedLogs.length} kartu! Sisa belum terpasang: ${totalUnassigned} JP.`
        : totalUnassigned === 0
        ? 'Semua kartu sudah terpasang 100%!'
        : `Tidak ada slot valid tambahan ditemukan (sisa ${totalUnassigned} JP — periksa batasan hari/jam/guru).`,
  };
}

function scoreSchedule(schedule, { teacherLimitsMap, subjectLimitsMap, classes, days, slotsByTingkat, unassignedCount = 0 }) {
  const dayIndex = new Map((days || []).map((d, i) => [d, i]));
  const classTingkat = new Map((classes || []).map((c) => [String(c.id), extractTingkatLocal(c.name)]));

  // 1. Teacher gaps / windows, consecutive lessons, first/last slot violations
  const teacherDayHours = new Map();
  const classSubjectDays = new Map();
  const maxSlotByTingkatDay = new Map();

  for (const r of schedule || []) {
    const tid = String(r.guruId);
    const day = r.hari;
    const h = Number(r.jamKe);
    if (!tid || !day || !Number.isFinite(h)) continue;

    const tdKey = `${tid}|${day}`;
    if (!teacherDayHours.has(tdKey)) teacherDayHours.set(tdKey, []);
    teacherDayHours.get(tdKey).push(h);

    const csKey = `${r.kelas}|${r.mapelId}`;
    if (!classSubjectDays.has(csKey)) classSubjectDays.set(csKey, new Set());
    if (dayIndex.has(day)) classSubjectDays.get(csKey).add(dayIndex.get(day));

    const tingkat = classTingkat.get(String(r.kelas)) || '';
    const mKey = `${tingkat}|${day}`;
    if (slotsByTingkat?.[tingkat]?.[day]?.length) {
      maxSlotByTingkatDay.set(mKey, Math.max(...slotsByTingkat[tingkat][day].map(Number)));
    }
  }

  let totalGaps = 0;
  let gapViolations = 0;
  let consecutiveViolations = 0;
  let firstLastViolations = 0;
  let spacingViolations = 0;

  teacherDayHours.forEach((hoursRaw, key) => {
    const [tid] = key.split('|');
    const lim = teacherLimitsMap?.get(Number(tid)) || teacherLimitsMap?.get(tid) || {};
    const hours = [...new Set(hoursRaw)].sort((a, b) => a - b);
    if (hours.length === 0) return;

    // Count gaps (windows)
    let gaps = 0;
    let maxRun = 1;
    let curRun = 1;
    for (let i = 1; i < hours.length; i++) {
      const diff = hours[i] - hours[i - 1];
      if (diff === 1) {
        curRun += 1;
        if (curRun > maxRun) maxRun = curRun;
      } else {
        gaps += diff - 1;
        curRun = 1;
      }
    }
    totalGaps += gaps;
    if (lim.maxGapsPerDay != null && gaps > Number(lim.maxGapsPerDay)) {
      gapViolations += gaps - Number(lim.maxGapsPerDay);
    }
    if (lim.maxConsecutive != null && maxRun > Number(lim.maxConsecutive)) {
      consecutiveViolations += maxRun - Number(lim.maxConsecutive);
    }
    if (lim.avoidFirstSlot && hours.includes(1)) {
      firstLastViolations += 1;
    }
    if (lim.avoidLastSlot && hours.length > 0) {
      const maxH = Math.max(...hours);
      if (maxH >= 7) firstLastViolations += 1;
    }
  });

  // Min days apart per class+subject
  classSubjectDays.forEach((daySet, key) => {
    const [, sid] = key.split('|');
    const sLim = subjectLimitsMap?.get(String(sid)) || subjectLimitsMap?.get(Number(sid));
    const minApart = Number(sLim?.minDaysApart || 0);
    if (minApart <= 0 || daySet.size < 2) return;
    const sorted = [...daySet].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] - sorted[i - 1] < minApart + 1) {
        spacingViolations += 1;
      }
    }
  });

  // Lower penalty = better schedule; display score 0..100
  const penalty =
    unassignedCount * 1000 +
    totalGaps * 5 +
    gapViolations * 25 +
    consecutiveViolations * 20 +
    firstLastViolations * 15 +
    spacingViolations * 10;

  const score = Math.max(0, Math.min(100, Math.round(100 - (unassignedCount * 12) - (totalGaps * 0.4) - (gapViolations * 3) - (consecutiveViolations * 2) - (firstLastViolations * 2) - (spacingViolations * 0.5))));

  return {
    penalty,
    score,
    totalGaps,
    gapViolations,
    consecutiveViolations,
    firstLastViolations,
    spacingViolations,
    unassignedCount,
  };
}

// ── Pre-check / Advisor (like aSc "Test") ───────────────────────────────

async function diagnoseSchedule(payload = {}) {
  await ensureAdvancedTables();
  const [teachers, subjects, classes, teacherSubjects, classSubjects, teacherLimits, subjectLimits, cfg, rooms, [lockedSlots]] = await Promise.all([
    getTeachers(),
    getSubjects(),
    getClasses(),
    getTeacherSubjects(),
    getClassSubjects(),
    getTeacherLimits(),
    getSubjectLimits(),
    getScheduleConfig('default'),
    listRooms(),
    pool.query('SELECT * FROM locked_slots'),
  ]);

  const days = payload.days || cfg?.days || [];
  const slotsByTingkat = payload.slotsByTingkat || cfg?.slotsByTingkat || {};
  const hoursByDay = payload.hoursByDay || cfg?.hoursByDay || {};

  const issues = []; // { severity: 'error'|'warning'|'info', category, title, detail }

  const classMap = new Map(classes.map((c) => [String(c.id), c]));
  const subjectMap = new Map(subjects.map((s) => [String(s.id), s]));
  const teacherMap = new Map(teachers.map((t) => [String(t.id), t]));
  const tLimitMap = new Map(teacherLimits.map((l) => [String(l.teacher_id), l]));

  const slotCountForTingkat = (tingkat) => {
    let total = 0;
    for (const d of days) {
      const arr = slotsByTingkat?.[tingkat]?.[d];
      total += Array.isArray(arr) ? arr.length : Number(hoursByDay?.[d] || 0);
    }
    return total;
  };

  // 1. Check active days
  if (!days.length) {
    issues.push({
      severity: 'error',
      category: 'Konfigurasi',
      title: 'Belum ada hari aktif',
      detail: 'Pilih minimal 1 hari aktif di Step 1 (Konfigurasi).',
    });
  }

  // 2. Class demand vs capacity
  const demandByClass = new Map();
  const demandBySubject = new Map();
  classSubjects.forEach((cs) => {
    const cid = String(cs.class_id);
    const sid = String(cs.subject_id);
    const hrs = Number(cs.hours_per_week || 0);
    demandByClass.set(cid, (demandByClass.get(cid) || 0) + hrs);
    demandBySubject.set(sid, (demandBySubject.get(sid) || 0) + hrs);
  });

  classes.forEach((c) => {
    const demand = demandByClass.get(String(c.id)) || 0;
    const cap = slotCountForTingkat(extractTingkatLocal(c.name));
    if (demand === 0) {
      issues.push({
        severity: 'warning',
        category: 'Kelas',
        title: `Kelas ${c.name} belum punya mapel`,
        detail: 'Atur mapel dan jumlah JP di Step 2 (Mapping Kelas).',
      });
    } else if (demand > cap) {
      issues.push({
        severity: 'error',
        category: 'Kapasitas Kelas',
        title: `Kelas ${c.name} kelebihan beban (${demand} JP > ${cap} slot)`,
        detail: `Kurangi ${demand - cap} JP di Step 2 atau tambah slot aktif tingkat ${extractTingkatLocal(c.name)} di Step 1.`,
      });
    }
  });

  // 3. Subjects with no teacher mapped
  demandBySubject.forEach((hrs, sid) => {
    if (hrs <= 0) return;
    const mappedTeachers = teacherSubjects.filter((ts) => String(ts.subject_id) === sid);
    if (mappedTeachers.length === 0) {
      issues.push({
        severity: 'error',
        category: 'Guru & Mapel',
        title: `Mapel ${subjectMap.get(sid)?.name || sid} belum ada guru pengampu`,
        detail: `Dibutuhkan ${hrs} JP/minggu, tetapi belum ada guru di Step 3.`,
      });
    } else {
      // Check total weekly capacity of mapped teachers
      const capKnown = mappedTeachers.map((m) => tLimitMap.get(String(m.teacher_id))?.max_hours_per_week);
      if (capKnown.every((v) => v != null && Number(v) > 0)) {
        const uniqueTeacherIds = [...new Set(mappedTeachers.map((m) => String(m.teacher_id)))];
        const sumCap = uniqueTeacherIds.reduce((s, tid) => s + Number(tLimitMap.get(tid)?.max_hours_per_week || 0), 0);
        if (sumCap < hrs) {
          issues.push({
            severity: 'warning',
            category: 'Beban Guru',
            title: `Total batas JP guru ${subjectMap.get(sid)?.name || sid} kurang`,
            detail: `Kebutuhan mapel ${hrs} JP, tetapi total maks/minggu guru pengampu hanya ${sumCap} JP.`,
          });
        }
      }
    }
  });

  // 4. Teacher available slots vs max_hours_per_week
  teachers.forEach((t) => {
    const lim = tLimitMap.get(String(t.id));
    if (!lim) return;
    const availDays = Array.isArray(lim.available_days) && lim.available_days.length > 0 ? lim.available_days : days;
    const availSlots = Array.isArray(lim.available_slots) && lim.available_slots.length > 0 ? lim.available_slots.length : 8;
    const maxPossible = availDays.length * availSlots;
    if (lim.max_hours_per_week != null && Number(lim.max_hours_per_week) > maxPossible) {
      issues.push({
        severity: 'warning',
        category: 'Aturan Guru',
        title: `${t.name}: batas ${lim.max_hours_per_week} JP/minggu melebihi slot tersedia`,
        detail: `Berdasarkan hari/jam tersedia di Step 4, kapasitas maksimalnya sekitar ${maxPossible} slot.`,
      });
    }
    if (lim.max_hours_per_day != null && lim.max_hours_per_week != null && availDays.length * Number(lim.max_hours_per_day) < Number(lim.max_hours_per_week)) {
      issues.push({
        severity: 'warning',
        category: 'Aturan Guru',
        title: `${t.name}: kombinasi maks/hari dan hari tersedia kurang`,
        detail: `${availDays.length} hari × ${lim.max_hours_per_day} JP/hari = ${availDays.length * Number(lim.max_hours_per_day)} JP (< ${lim.max_hours_per_week} JP/minggu).`,
      });
    }
  });

  // 5. Subject room capacity check
  const maxTotalSlots = Math.max(0, ...['X', 'XI', 'XII'].map(slotCountForTingkat));
  rooms.forEach((room) => {
    if (!room.subjectIds?.length) return;
    const roomDemand = room.subjectIds.reduce((s, sid) => s + (demandBySubject.get(String(sid)) || 0), 0);
    const roomCap = maxTotalSlots * Math.max(1, Number(room.capacity) || 1);
    if (roomDemand > roomCap) {
      issues.push({
        severity: 'error',
        category: 'Ruangan / Fasilitas',
        title: `Kapasitas ${room.name} tidak mencukupi`,
        detail: `Kebutuhan mapel yang memakai ${room.name} mencapai ${roomDemand} JP, kapasitas maksimal hanya ${roomCap} slot (${room.capacity} kelas bersamaan).`,
      });
    }
  });

  // 6. Locked slots conflicts
  const lockByTeacherSlot = new Map();
  const lockByClassSlot = new Map();
  lockedSlots.forEach((ls) => {
    const cKey = `${ls.class_id}|${ls.hari}|${ls.jam_ke}`;
    if (lockByClassSlot.has(cKey)) {
      issues.push({
        severity: 'error',
        category: 'Slot Terkunci',
        title: `Bentrok kelas terkunci (${classMap.get(String(ls.class_id))?.name || ls.class_id})`,
        detail: `${ls.hari} jam ke-${ls.jam_ke} memiliki lebih dari 1 kunci slot.`,
      });
    }
    lockByClassSlot.set(cKey, ls);

    const tKey = `${ls.teacher_id}|${ls.hari}|${ls.jam_ke}`;
    if (!ls.allow_multi_class) {
      if (lockByTeacherSlot.has(tKey)) {
        issues.push({
          severity: 'warning',
          category: 'Slot Terkunci',
          title: `Guru ${teacherMap.get(String(ls.teacher_id))?.name || ls.teacher_id} terkunci di 2+ kelas`,
          detail: `${ls.hari} jam ke-${ls.jam_ke} — pastikan memang kelas gabungan (multi-kelas).`,
        });
      }
      lockByTeacherSlot.set(tKey, ls);
    }
  });

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;

  return {
    ok: errorCount === 0,
    summary: {
      errors: errorCount,
      warnings: warningCount,
      totalClasses: classes.length,
      totalTeachers: teachers.length,
      totalRooms: rooms.length,
      totalLockedSlots: lockedSlots.length,
      totalDemandHours: [...demandByClass.values()].reduce((a, b) => a + b, 0),
    },
    issues,
  };
}

// ── aSc TimeTables XML Export / Import ──────────────────────────────────

function xmlEsc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function exportAscXml(rows = null) {
  const [teachers, subjects, classes] = await Promise.all([getTeachers(), getSubjects(), getClasses()]);
  let scheduleRows = Array.isArray(rows) ? rows : null;
  if (!scheduleRows || scheduleRows.length === 0) {
    const [dbRows] = await pool.query('SELECT hari, jam_ke, kelas, mapel_id, guru_id FROM jadwal ORDER BY hari, CAST(jam_ke AS UNSIGNED), kelas');
    scheduleRows = dbRows.map((r) => ({
      hari: r.hari,
      jamKe: String(r.jam_ke),
      kelas: String(r.kelas),
      mapelId: String(r.mapel_id),
      guruId: String(r.guru_id),
    }));
  }

  const dayOrder = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];
  const usedDays = [...new Set(scheduleRows.map((r) => r.hari))].sort(
    (a, b) => dayOrder.indexOf(a) - dayOrder.indexOf(b)
  );
  const maxPeriod = scheduleRows.reduce((m, r) => Math.max(m, Number(r.jamKe) || 0), 8);

  const lines = [];
  lines.push('<?xml version="1.0" encoding="utf-8"?>');
  lines.push(`<timetable ascttversion="2024.1" importtype="database" options="export:idprefix:MYMADA">`);
  lines.push('  <periods options="canadd,export:silent">');
  for (let p = 1; p <= maxPeriod; p++) {
    lines.push(`    <period name="${p}" short="${p}" period="${p}" starttime="" endtime=""/>`);
  }
  lines.push('  </periods>');
  lines.push('  <daysdefs options="canadd,export:silent">');
  usedDays.forEach((d, idx) => {
    const mask = usedDays.map((_, i) => (i === idx ? '1' : '0')).join('');
    lines.push(`    <daysdef id="D${idx + 1}" name="${xmlEsc(d)}" short="${xmlEsc(d.slice(0, 3))}" days="${mask}"/>`);
  });
  lines.push('  </daysdefs>');
  lines.push('  <subjects options="canadd,export:silent">');
  subjects.forEach((s) => {
    lines.push(`    <subject id="S${xmlEsc(s.id)}" name="${xmlEsc(s.name)}" short="${xmlEsc(s.code || s.name.slice(0, 8))}"/>`);
  });
  lines.push('  </subjects>');
  lines.push('  <teachers options="canadd,export:silent">');
  teachers.forEach((t) => {
    lines.push(`    <teacher id="T${xmlEsc(t.id)}" name="${xmlEsc(t.name)}" short="${xmlEsc(t.name.slice(0, 12))}" gender="${xmlEsc(t.gender || '')}"/>`);
  });
  lines.push('  </teachers>');
  lines.push('  <classes options="canadd,export:silent">');
  classes.forEach((c) => {
    lines.push(`    <class id="C${xmlEsc(c.id)}" name="${xmlEsc(c.name)}" short="${xmlEsc(c.name)}"/>`);
  });
  lines.push('  </classes>');

  // Build lessons & cards
  const lessonMap = new Map();
  scheduleRows.forEach((r) => {
    const key = `${r.kelas}|${r.mapelId}|${r.guruId}`;
    if (!lessonMap.has(key)) lessonMap.set(key, []);
    lessonMap.get(key).push(r);
  });

  lines.push('  <lessons options="canadd,export:silent">');
  let lIdx = 1;
  const cardLines = [];
  lessonMap.forEach((items, key) => {
    const [cid, sid, tid] = key.split('|');
    const lid = `L${lIdx++}`;
    lines.push(`    <lesson id="${lid}" classids="C${xmlEsc(cid)}" subjectid="S${xmlEsc(sid)}" teacherids="T${xmlEsc(tid)}" periodspercard="1" periodsperweek="${items.length}"/>`);
    items.forEach((r) => {
      const dIdx = usedDays.indexOf(r.hari);
      const mask = usedDays.map((_, i) => (i === dIdx ? '1' : '0')).join('');
      cardLines.push(`    <card lessonid="${lid}" period="${xmlEsc(r.jamKe)}" days="${mask}"/>`);
    });
  });
  lines.push('  </lessons>');
  lines.push('  <cards options="canadd,export:silent">');
  lines.push(...cardLines);
  lines.push('  </cards>');
  lines.push('</timetable>');
  return lines.join('\n');
}

function parseXmlAttrs(attrStr) {
  const attrs = {};
  const re = /(\w+)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = m[2]
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }
  return attrs;
}

function extractXmlTags(xml, tagName) {
  const re = new RegExp(`<${tagName}\\s+([^>]*?)/?>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(xml)) !== null) out.push(parseXmlAttrs(m[1]));
  return out;
}

async function importAscXml(xmlContent) {
  const xml = String(xmlContent || '');
  if (!xml.includes('<timetable') && !xml.includes('<card')) {
    throw new Error('File bukan format XML aSc TimeTables yang valid.');
  }

  const [teachers, subjects, classes] = await Promise.all([getTeachers(), getSubjects(), getClasses()]);
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const tByNorm = new Map(teachers.map((t) => [norm(t.name), t]));
  const sByNorm = new Map(subjects.map((s) => [norm(s.name), s]));
  const cByNorm = new Map(classes.map((c) => [norm(c.name), c]));

  const xmlDays = extractXmlTags(xml, 'daysdef');
  const xmlTeachers = extractXmlTags(xml, 'teacher');
  const xmlSubjects = extractXmlTags(xml, 'subject');
  const xmlClasses = extractXmlTags(xml, 'class');
  const xmlLessons = extractXmlTags(xml, 'lesson');
  const xmlCards = extractXmlTags(xml, 'card');

  const dayMap = new Map();
  const normalizeDayName = (raw) => {
    const low = String(raw || '').toLowerCase();
    if (low.startsWith('sen') || low === 'mon' || low.startsWith('monday')) return 'Senin';
    if (low.startsWith('sel') || low === 'tue' || low.startsWith('tuesday')) return 'Selasa';
    if (low.startsWith('rab') || low === 'wed' || low.startsWith('wednesday')) return 'Rabu';
    if (low.startsWith('kam') || low === 'thu' || low.startsWith('thursday')) return 'Kamis';
    if (low.startsWith('jum') || low === 'fri' || low.startsWith('friday')) return 'Jumat';
    if (low.startsWith('sab') || low === 'sat' || low.startsWith('saturday')) return 'Sabtu';
    if (low.startsWith('min') || low.startsWith('aha') || low === 'sun' || low.startsWith('sunday')) return 'Minggu';
    return String(raw || '');
  };
  xmlDays.forEach((d) => {
    if (d.days && d.days.indexOf('1') >= 0 && d.days.indexOf('1') === d.days.lastIndexOf('1')) {
      dayMap.set(d.days, normalizeDayName(d.name || d.short));
    }
  });

  const tMap = new Map();
  xmlTeachers.forEach((t) => {
    const rawId = String(t.id || '').replace(/^T/, '');
    const byId = teachers.find((x) => String(x.id) === rawId);
    const byName = tByNorm.get(norm(t.name));
    tMap.set(t.id, byId || byName || null);
  });

  const sMap = new Map();
  xmlSubjects.forEach((s) => {
    const rawId = String(s.id || '').replace(/^S/, '');
    const byId = subjects.find((x) => String(x.id) === rawId);
    const byName = sByNorm.get(norm(s.name));
    sMap.set(s.id, byId || byName || null);
  });

  const cMap = new Map();
  xmlClasses.forEach((c) => {
    const rawId = String(c.id || '').replace(/^C/, '');
    const byId = classes.find((x) => String(x.id) === rawId);
    const byName = cByNorm.get(norm(c.name));
    cMap.set(c.id, byId || byName || null);
  });

  const lessonMap = new Map(xmlLessons.map((l) => [l.id, l]));
  const rows = [];
  const unmatched = [];

  xmlCards.forEach((card) => {
    const lesson = lessonMap.get(card.lessonid);
    if (!lesson) return;
    const hari = dayMap.get(card.days) || normalizeDayName(card.days);
    const jamKe = String(Number(card.period) || '');
    const classIds = String(lesson.classids || '').split(',').filter(Boolean);
    const teacherIds = String(lesson.teacherids || '').split(',').filter(Boolean);
    const subjectObj = sMap.get(lesson.subjectid);
    const teacherObj = tMap.get(teacherIds[0]);

    classIds.forEach((cid) => {
      const classObj = cMap.get(cid);
      if (!classObj || !subjectObj || !teacherObj || !hari || !jamKe) {
        unmatched.push({ hari, jamKe, classId: cid, subjectId: lesson.subjectid, teacherId: teacherIds[0] });
        return;
      }
      rows.push({
        hari,
        jamKe,
        kelas: String(classObj.id),
        kelasName: classObj.name,
        mapelId: String(subjectObj.id),
        mapelName: subjectObj.name,
        guruId: String(teacherObj.id),
        guruName: teacherObj.name,
        locked: false,
      });
    });
  });

  return {
    success: true,
    rows,
    importedCount: rows.length,
    unmatchedCount: unmatched.length,
    message: `Berhasil membaca ${rows.length} slot dari XML aSc TimeTables${unmatched.length ? ` (${unmatched.length} dilewati karena belum cocok dengan master DB)` : ''}.`,
  };
}

module.exports = {
  ensureAdvancedTables,
  listRooms,
  createRoom,
  updateRoom,
  deleteRoom,
  getSubjectRoomMap,
  listDrafts,
  saveDraft,
  getDraft,
  deleteDraft,
  scoreSchedule,
  optimizeUnassigned,
  diagnoseSchedule,
  exportAscXml,
  importAscXml,
};
