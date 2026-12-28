const express = require('express');
const multer = require('multer');
const schedule = require('../services/scheduleService');
const scheduleImport = require('../services/scheduleImportService');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

router.get('/import-template', async (req, res, next) => {
  try {
    const wb = await scheduleImport.generateScheduleImportTemplate();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="template_import_jadwal_madagaji.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (e) { next(e); }
});

router.post('/import-preview', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'File Excel tidak ditemukan.' });
    }
    const result = await scheduleImport.previewScheduleImport(req.file.buffer, {
      sheetName: req.body?.sheetName || '',
    });
    res.json(result);
  } catch (e) {
    res.status(e.status || 400).json({ success: false, message: e.message || 'Gagal membaca file Excel.' });
  }
});

router.post('/import-apply', async (req, res, next) => {
  try {
    const { rows, mode, aliasesToSave } = req.body || {};
    const result = await scheduleImport.applyScheduleImport({
      rows,
      mode: mode === 'merge' ? 'merge' : 'replace',
      aliasesToSave: aliasesToSave || null,
    });
    schedule.invalidateScheduleCache();
    res.json(result);
  } catch (e) {
    res.status(e.status || 400).json({
      success: false,
      message: e.message || 'Gagal menyimpan hasil import jadwal.',
      rejected: e.rejected || undefined,
    });
  }
});

router.get('/', async (req, res, next) => {
  try {
    const filters = {
      hari: req.query.hari || undefined,
      kelas: req.query.kelas || undefined,
      guruId: req.query.guruId || undefined
    };
    res.json(await schedule.getSchedule(filters));
  } catch (e) { next(e); }
});

router.get('/subjects/detail', async (req, res, next) => {
  try {
    res.json(await schedule.getSubjectDetail());
  } catch (e) { next(e); }
});

router.post('/', async (req, res, next) => {
  try {
    const { hari, jamKe, kelas, mapelId, guruId } = req.body || {};
    if (!hari || !kelas || !mapelId || !guruId || !Array.isArray(jamKe) || jamKe.length === 0) {
      return res.status(400).json({ success: false, message: 'Data jadwal tidak lengkap.' });
    }
    res.json(await schedule.addSchedule(req.body));
  } catch (e) { next(e); }
});

router.put('/:id', async (req, res, next) => {
  try {
    const { hari, jamKe, kelas, mapelId, guruId } = req.body || {};
    if (!hari || !jamKe || !kelas || !mapelId || !guruId) {
      return res.status(400).json({ success: false, message: 'Data jadwal tidak lengkap.' });
    }
    res.json(await schedule.updateSchedule({ ...req.body, id: req.params.id }));
  } catch (e) { next(e); }
});

router.delete('/all', async (req, res, next) => {
  try { res.json(await schedule.deleteAllSchedule()); } catch (e) { next(e); }
});

router.delete('/:id', async (req, res, next) => {
  try { res.json(await schedule.deleteSchedule(req.params.id)); } catch (e) { next(e); }
});

module.exports = router;
