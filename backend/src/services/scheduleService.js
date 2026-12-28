const pool = require('../db');
const { randomBytes } = require('crypto');
const masterPool = pool.master;
const { TTLCache } = require('../utils/cache');
const { getScheduleConfig } = require('./scheduler/configService');

const scheduleCacheTtl = Number(process.env.SCHEDULE_CACHE_TTL_MS || 5000);
const scheduleCache = new TTLCache(scheduleCacheTtl);

function cacheKey(filters) {
  const hari = filters?.hari || '';
  const kelas = filters?.kelas || '';
  const guruId = filters?.guruId || '';
  const mapelId = filters?.mapelId || '';
  return `schedule:${hari}:${kelas}:${guruId}:${mapelId}`;
}

function invalidateScheduleCache() {
  scheduleCache.clear();
}

function createScheduleId() {
  const time = Date.now().toString(36).slice(-6).toUpperCase().padStart(6, '0');
  const rand = randomBytes(2).toString('hex').slice(0, 3).toUpperCase();
  return `J${time}${rand}`;
}

function extractTingkat(className) {
  const n = String(className || '').toUpperCase().trim();
  if (n.startsWith('XII') || n.startsWith('12')) return 'XII';
  if (n.startsWith('XI') || n.startsWith('11')) return 'XI';
  if (n.startsWith('X') || n.startsWith('10')) return 'X';
  return '';
}

function timeToMinutes(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
  if (!match) return null;
  const h = Math.min(23, Math.max(0, Number(match[1]) || 0));
  const m = Math.min(59, Math.max(0, Number(match[2]) || 0));
  return h * 60 + m;
}

function minutesToTime(totalMinutes) {
  const mins = ((Number(totalMinutes) % 1440) + 1440) % 1440;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function normalizeClockTime(value) {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value || '').trim());
  if (!match) return '';
  const hour = Math.min(23, Math.max(0, Number(match[1]) || 0));
  const minute = Math.min(59, Math.max(0, Number(match[2]) || 0));
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function getSlotTime(config, tingkat, hari, jamKe) {
  const saved = config?.slotTimesByTingkat?.[tingkat]?.[hari]?.[jamKe] || config?.slotTimesByTingkat?.[tingkat]?.[hari]?.[String(jamKe)];
  if (saved?.start && saved?.end) {
    const startTime = normalizeClockTime(saved.start);
    const endTime = normalizeClockTime(saved.end);
    const startMin = timeToMinutes(startTime);
    const endMin = timeToMinutes(endTime);
    return {
      startTime,
      endTime,
      durationMinutes: startMin != null && endMin != null ? Math.max(0, endMin - startMin) : null
    };
  }
  const duration = Number(config?.slotDuration || 45);
  const startBase = timeToMinutes(config?.startTimeByDay?.[hari]) ?? 7 * 60;
  const start = startBase + (Number(jamKe) - 1) * duration;
  return {
    startTime: minutesToTime(start),
    endTime: minutesToTime(start + duration),
    durationMinutes: duration
  };
}

function isPrimaryDuplicateError(err) {
  if (!err || err.code !== 'ER_DUP_ENTRY') return false;
  const msg = String(err.sqlMessage || '');
  return msg.includes("for key 'PRIMARY'") || msg.includes('PRIMARY');
}

function isScheduleConflictError(err) {
  if (!err || err.code !== 'ER_DUP_ENTRY') return false;
  const msg = String(err.sqlMessage || '');
  return msg.includes('uniq_jadwal_kelas') || msg.includes('hari') && msg.includes('jam_ke') && msg.includes('kelas');
}

async function getSchedule(filters = {}, options = {}) {
  const key = cacheKey(filters);
  const cached = options.fresh ? null : scheduleCache.get(key);
  if (cached) return cached;

  const where = [];
  const params = [];
  if (filters.hari) {
    where.push('j.hari = ?');
    params.push(filters.hari);
  }
  if (filters.kelas) {
    where.push('j.kelas = ?');
    params.push(filters.kelas);
  }
  if (filters.guruId) {
    where.push('j.guru_id = ?');
    params.push(filters.guruId);
  }
  if (filters.mapelId) {
    where.push('j.mapel_id = ?');
    params.push(filters.mapelId);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const [rows, teachers, subjects, classes] = await Promise.all([
    pool.query(
      `SELECT j.id, j.hari, j.jam_ke, j.kelas, j.mapel_id, j.guru_id
       FROM jadwal j
       ${whereSql}
       ORDER BY j.hari, j.jam_ke, j.kelas`,
      params
    ),
    masterPool.query('SELECT id, name FROM teachers WHERE is_active=1'),
    masterPool.query('SELECT id, name FROM subjects WHERE is_active=1'),
    masterPool.query('SELECT id, name FROM classes')
  ]);

  const teacherMap = new Map(teachers[0].map(r => [String(r.id), r.name]));
  const subjectMap = new Map(subjects[0].map(r => [String(r.id), r.name]));
  const classMap = new Map(classes[0].map(r => [String(r.id), r.name]));

  const mergedRows = rows[0].map(r => ({
    ...r,
    nama_mapel: subjectMap.get(String(r.mapel_id)) || String(r.mapel_id),
    nama_guru: teacherMap.get(String(r.guru_id)) || String(r.guru_id),
    nama_kelas: classMap.get(String(r.kelas)) || String(r.kelas)
  }));
  const config = await getScheduleConfig().catch(() => null);
  const result = mergedRows.map((r, idx) => {
    const namaKelas = r.nama_kelas || String(r.kelas);
    const tingkat = extractTingkat(namaKelas);
    const slotTime = getSlotTime(config, tingkat, r.hari, r.jam_ke);
    return {
      rowId: idx + 1,
      id: r.id,
      slotId: r.id,
      slotKey: `${String(r.hari || '').trim().toLowerCase()}|${String(Number(r.jam_ke))}`,
      timeZone: 'Asia/Jakarta',
      timeFormat: 'HH:mm',
      hari: r.hari,
      jamKe: String(Number(r.jam_ke)),
      kelas: r.kelas,
      namaKelas,
      mapelId: r.mapel_id,
      guruId: r.guru_id,
      namaMapel: r.nama_mapel || String(r.mapel_id),
      namaGuru: r.nama_guru || String(r.guru_id),
      tingkat,
      ...slotTime
    };
  });
  scheduleCache.set(key, result, scheduleCacheTtl);
  return result;
}

async function getSlotMatrix({ className, hari }) {
  const config = await getScheduleConfig().catch(() => null);
  const tingkat = extractTingkat(className);
  const configuredSlots = config?.slotsByTingkat?.[tingkat]?.[hari];
  let slotNumbers = Array.isArray(configuredSlots)
    ? configuredSlots.map(Number).filter((value) => Number.isInteger(value) && value > 0)
    : [];
  if (!slotNumbers.length) {
    const total = Number(config?.hoursByDayByTingkat?.[tingkat]?.[hari] || config?.hoursByDay?.[hari] || 0);
    if (total > 0) slotNumbers = Array.from({ length: total }, (_, index) => index + 1);
  }
  if (!slotNumbers.length) {
    const [rows] = await pool.query(
      'SELECT DISTINCT jam_ke FROM jadwal WHERE hari = ? ORDER BY CAST(jam_ke AS UNSIGNED)',
      [hari]
    );
    slotNumbers = rows.map((row) => Number(row.jam_ke)).filter(Number.isInteger);
  }
  return [...new Set(slotNumbers)].sort((a, b) => a - b).map((jamKe) => ({
    jamKe,
    tingkat,
    hari,
    timeZone: 'Asia/Jakarta',
    ...getSlotTime(config, tingkat, hari, jamKe)
  }));
}

async function getSubjectDetail() {
  const scheduleRows = await getSchedule({});
  const [subjects] = await masterPool.query('SELECT id, name FROM subjects WHERE is_active=1 ORDER BY name');
  const subjectMap = new Map();

  subjects.forEach((subject) => {
    subjectMap.set(String(subject.id), {
      subjectId: String(subject.id),
      subjectName: subject.name,
      totalSlots: 0,
      totalClasses: 0,
      totalTeachers: 0,
      classes: [],
      teachers: [],
      schedules: []
    });
  });

  scheduleRows.forEach((row) => {
    const key = String(row.mapelId || '');
    if (!subjectMap.has(key)) {
      subjectMap.set(key, {
        subjectId: key,
        subjectName: row.namaMapel || key,
        totalSlots: 0,
        totalClasses: 0,
        totalTeachers: 0,
        classes: [],
        teachers: [],
        schedules: []
      });
    }
    const subject = subjectMap.get(key);
    subject.schedules.push(row);
  });

  return Array.from(subjectMap.values()).map((subject) => {
    const classMap = new Map();
    const teacherMap = new Map();

    subject.schedules.forEach((row) => {
      classMap.set(String(row.kelas), row.namaKelas || String(row.kelas));
      teacherMap.set(String(row.guruId), row.namaGuru || String(row.guruId));
    });

    return {
      ...subject,
      totalSlots: subject.schedules.length,
      totalClasses: classMap.size,
      totalTeachers: teacherMap.size,
      classes: Array.from(classMap.entries())
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name, 'id', { numeric: true })),
      teachers: Array.from(teacherMap.entries())
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name, 'id')),
      schedules: subject.schedules
        .map((row) => ({
          id: row.id,
          hari: row.hari,
          jamKe: row.jamKe,
          kelasId: String(row.kelas),
          kelas: row.namaKelas || String(row.kelas),
          guruId: String(row.guruId),
          guru: row.namaGuru || String(row.guruId),
          startTime: row.startTime,
          endTime: row.endTime,
          durationMinutes: row.durationMinutes
        }))
        .sort((a, b) => a.hari.localeCompare(b.hari, 'id') || Number(a.jamKe) - Number(b.jamKe) || a.kelas.localeCompare(b.kelas, 'id', { numeric: true }))
    };
  }).sort((a, b) => a.subjectName.localeCompare(b.subjectName, 'id'));
}

async function addSchedule(data) {
  if (!Array.isArray(data.jamKe) || data.jamKe.length === 0) {
    throw new Error('Tidak ada jam pelajaran yang dipilih.');
  }

  const jamList = data.jamKe.map(j => String(j));

  const [classConflicts] = await pool.query(
    'SELECT jam_ke FROM jadwal WHERE hari=? AND kelas=? AND jam_ke IN (?)',
    [data.hari, data.kelas, jamList]
  );
  if (classConflicts.length > 0) {
    const jam = classConflicts[0].jam_ke;
    throw new Error(`Jadwal bentrok untuk kelas ${data.kelas} pada hari ${data.hari}, jam ke-${jam}.`);
  }

  if (jamList.length > 0) {
    let inserted = false;
    let attempts = 0;
    while (!inserted && attempts < 3) {
      attempts += 1;
      const rowsToAdd = jamList.map((jam) => [
        createScheduleId(),
        data.hari,
        jam,
        data.kelas,
        data.mapelId,
        data.guruId
      ]);

      try {
        await pool.query('INSERT INTO jadwal (id, hari, jam_ke, kelas, mapel_id, guru_id) VALUES ?', [rowsToAdd]);
        inserted = true;
      } catch (e) {
        if (isPrimaryDuplicateError(e)) {
          continue;
        }
        if (isScheduleConflictError(e)) {
          throw new Error('Jadwal bentrok. Periksa kelas pada hari dan jam yang sama.');
        }
        throw e;
      }
    }

    if (!inserted) {
      throw new Error('Gagal menyimpan jadwal. Silakan coba lagi.');
    }
  }

  invalidateScheduleCache();
  return { success: true, message: `${jamList.length} jadwal berhasil ditambahkan.` };
}

async function updateSchedule(data) {
  const [classConflicts] = await pool.query(
    'SELECT id FROM jadwal WHERE id<>? AND hari=? AND jam_ke=? AND kelas=? LIMIT 1',
    [data.id, data.hari, data.jamKe, data.kelas]
  );
  if (classConflicts.length > 0) {
    throw new Error(`Jadwal bentrok. Kelas ${data.kelas} sudah memiliki jadwal lain pada hari ${data.hari}, jam ke-${data.jamKe}.`);
  }

  try {
    await pool.query(
      'UPDATE jadwal SET hari=?, jam_ke=?, kelas=?, mapel_id=?, guru_id=? WHERE id=?',
      [data.hari, data.jamKe, data.kelas, data.mapelId, data.guruId, data.id]
    );
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') {
      throw new Error('Jadwal bentrok. Periksa kelas pada hari dan jam yang sama.');
    }
    throw e;
  }
  invalidateScheduleCache();
  return { success: true, message: 'Jadwal berhasil diperbarui.' };
}

async function deleteSchedule(id) {
  await pool.query('DELETE FROM jadwal WHERE id=?', [id]);
  invalidateScheduleCache();
  return { success: true, message: 'Jadwal berhasil dihapus.' };
}

async function deleteAllSchedule() {
  const [result] = await pool.query('DELETE FROM jadwal');
  invalidateScheduleCache();
  return { success: true, message: `Semua jadwal berhasil dihapus (${result.affectedRows} slot).`, deleted: result.affectedRows };
}

module.exports = {
  getSchedule,
  getSlotMatrix,
  getSubjectDetail,
  addSchedule,
  updateSchedule,
  deleteSchedule,
  deleteAllSchedule,
  invalidateScheduleCache
};
