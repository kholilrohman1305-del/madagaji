import { useMemo, useRef, useState } from 'react';
import {
  Upload,
  FileSpreadsheet,
  Download,
  CheckCircle2,
  AlertTriangle,
  X,
  RefreshCw,
  ArrowRight,
  ShieldCheck,
} from 'lucide-react';
import api from '../api';
import { toast } from '../utils/toast';
import { showConfirm } from '../utils/confirm';

export default function ImportJadwalModal({ open, onClose, onImported }) {
  const fileRef = useRef(null);
  const [selectedFile, setSelectedFile] = useState(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(null);
  const [mode, setMode] = useState('replace');
  const [rowFilter, setRowFilter] = useState('all'); // all | invalid
  const [showNormalized, setShowNormalized] = useState(true);
  const [showConflicts, setShowConflicts] = useState(true);
  const [rememberAliases, setRememberAliases] = useState(true);

  // Manual mapping overrides: { [rawName]: id }
  const [teacherOverrides, setTeacherOverrides] = useState({});
  const [subjectOverrides, setSubjectOverrides] = useState({});
  const [classOverrides, setClassOverrides] = useState({});

  const resetAll = () => {
    setSelectedFile(null);
    setPreview(null);
    setTeacherOverrides({});
    setSubjectOverrides({});
    setClassOverrides({});
    setRowFilter('all');
    setShowNormalized(false);
    setMode('replace');
    if (fileRef.current) fileRef.current.value = '';
  };

  const handleClose = () => {
    if (saving) return;
    resetAll();
    onClose?.();
  };

  const parseFile = async (file, sheetName = '') => {
    if (!file) return;
    setLoading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      if (sheetName) formData.append('sheetName', sheetName);
      const res = await api.post('/schedule/import-preview', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        skipToast: true,
      });
      setPreview(res.data);
      setTeacherOverrides({});
      setSubjectOverrides({});
      setClassOverrides({});
      setRowFilter(res.data?.summary?.invalidCount > 0 ? 'invalid' : 'all');
    } catch (err) {
      const msg = err?.response?.data?.message || 'Gagal membaca file Excel.';
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  const onFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFile(file);
    parseFile(file);
  };

  const downloadTemplate = async () => {
    try {
      const res = await api.get('/schedule/import-template', {
        responseType: 'blob',
        skipToast: true,
      });
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'template_import_jadwal_madagaji.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      toast.success('Template Excel berhasil diunduh.');
    } catch {
      toast.error('Gagal mengunduh template Excel.');
    }
  };

  const masterMaps = useMemo(() => {
    const tMap = new Map((preview?.master?.teachers || []).map((t) => [String(t.id), t.name]));
    const sMap = new Map((preview?.master?.subjects || []).map((s) => [String(s.id), s.name]));
    const cMap = new Map((preview?.master?.classes || []).map((c) => [String(c.id), c.name]));
    return { tMap, sMap, cMap };
  }, [preview]);

  const resolvedRows = useMemo(() => {
    if (!preview?.rows) return [];
    return preview.rows.map((r) => {
      const tId = teacherOverrides[r.guruRaw] || r.guruId || null;
      const sId = subjectOverrides[r.mapelRaw] || r.mapelId || null;
      const cId = classOverrides[r.kelasRaw] || r.kelasId || null;
      return {
        ...r,
        resolvedGuruId: tId,
        resolvedGuruName: tId ? masterMaps.tMap.get(String(tId)) || r.guruName : '',
        resolvedMapelId: sId,
        resolvedMapelName: sId ? masterMaps.sMap.get(String(sId)) || r.mapelName : '',
        resolvedKelasId: cId,
        resolvedKelasName: cId ? masterMaps.cMap.get(String(cId)) || r.kelasName : '',
        resolvedValid: Boolean(r.hari && r.jamKe && tId && sId && cId),
      };
    });
  }, [preview, teacherOverrides, subjectOverrides, classOverrides, masterMaps]);

  const liveSummary = useMemo(() => {
    const total = resolvedRows.length;
    const valid = resolvedRows.filter((r) => r.resolvedValid).length;
    const invalid = total - valid;

    const byTeacherSlot = new Map();
    resolvedRows.forEach((r) => {
      if (!r.resolvedGuruId || !r.hari || !r.jamKe) return;
      const key = `${r.hari}|${r.jamKe}|${r.resolvedGuruId}`;
      if (!byTeacherSlot.has(key)) byTeacherSlot.set(key, []);
      byTeacherSlot.get(key).push(r);
    });
    const conflicts = [];
    byTeacherSlot.forEach((items) => {
      const uniqueClasses = new Set(items.map((x) => x.resolvedKelasId || x.kelasRaw));
      if (uniqueClasses.size >= 2) {
        conflicts.push({
          hari: items[0].hari,
          jamKe: items[0].jamKe,
          guruName: items[0].resolvedGuruName || items[0].guruRaw,
          detail: items.map((x) => `${x.resolvedKelasName || x.kelasRaw} (${x.resolvedMapelName || x.mapelRaw})`).join(' | '),
        });
      }
    });

    return { total, valid, invalid, conflicts };
  }, [resolvedRows]);

  const applyAllSuggestions = () => {
    if (!preview) return;
    const nextT = { ...teacherOverrides };
    const nextS = { ...subjectOverrides };
    const nextC = { ...classOverrides };
    (preview.unmatched?.teachers || []).forEach((u) => {
      if (!nextT[u.raw] && u.suggestion?.id) nextT[u.raw] = String(u.suggestion.id);
    });
    (preview.unmatched?.subjects || []).forEach((u) => {
      if (!nextS[u.raw] && u.suggestion?.id) nextS[u.raw] = String(u.suggestion.id);
    });
    (preview.unmatched?.classes || []).forEach((u) => {
      if (!nextC[u.raw] && u.suggestion?.id) nextC[u.raw] = String(u.suggestion.id);
    });
    setTeacherOverrides(nextT);
    setSubjectOverrides(nextS);
    setClassOverrides(nextC);
    toast.info('Saran terdekat diterapkan. Periksa kembali sebelum menyimpan.');
  };

  const hasAnySuggestion = useMemo(() => {
    if (!preview?.unmatched) return false;
    return (
      preview.unmatched.teachers.some((u) => u.suggestion?.id) ||
      preview.unmatched.subjects.some((u) => u.suggestion?.id) ||
      preview.unmatched.classes.some((u) => u.suggestion?.id)
    );
  }, [preview]);

  const handleApply = async () => {
    if (!preview || liveSummary.invalid > 0 || saving) return;

    const ok = await showConfirm({
      title: mode === 'replace' ? 'Ganti Semua Jadwal?' : 'Gabung / Update Jadwal?',
      message:
        mode === 'replace'
          ? `Sebanyak ${liveSummary.valid} slot jadwal valid akan MENGGANTIKAN seluruh jadwal lama di database. Lanjutkan?`
          : `Sebanyak ${liveSummary.valid} slot jadwal valid akan digabungkan (menimpa slot pada hari, jam, dan kelas yang sama). Lanjutkan?`,
      confirmLabel: 'Ya, Simpan Jadwal',
      danger: mode === 'replace',
    });
    if (!ok) return;

    setSaving(true);
    try {
      const payloadRows = resolvedRows.map((r) => ({
        hari: r.hari,
        jamKe: r.jamKe,
        kelasId: String(r.resolvedKelasId),
        mapelId: String(r.resolvedMapelId),
        guruId: String(r.resolvedGuruId),
        kelasRaw: r.kelasRaw,
        mapelRaw: r.mapelRaw,
        guruRaw: r.guruRaw,
      }));
      const aliasesToSave = rememberAliases
        ? {
            teachers: Object.entries(teacherOverrides).map(([raw, targetId]) => ({ raw, targetId })),
            subjects: Object.entries(subjectOverrides).map(([raw, targetId]) => ({ raw, targetId })),
            classes: Object.entries(classOverrides).map(([raw, targetId]) => ({ raw, targetId })),
          }
        : null;
      const res = await api.post('/schedule/import-apply', { rows: payloadRows, mode, aliasesToSave }, { skipToast: true });
      toast.success(res.data?.message || 'Jadwal berhasil diimpor.');
      onImported?.();
      handleClose();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Gagal menyimpan jadwal hasil import.');
    } finally {
      setSaving(false);
    }
  };

  const displayedRows = useMemo(() => {
    const list = rowFilter === 'invalid' ? resolvedRows.filter((r) => !r.resolvedValid) : resolvedRows;
    return list.slice(0, 60);
  }, [resolvedRows, rowFilter]);

  if (!open) return null;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        background: 'rgba(15, 23, 42, 0.55)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={handleClose}
    >
      <div
        style={{
          background: '#fff',
          borderRadius: 16,
          width: '100%',
          maxWidth: 1020,
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '0 24px 60px rgba(15, 23, 42, 0.28)',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '16px 20px',
            borderBottom: '1px solid #e2e8f0',
            background: '#f8fafc',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                background: '#dcfce7',
                color: '#15803d',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <FileSpreadsheet size={20} />
            </div>
            <div>
              <div style={{ fontWeight: 700, fontSize: 16, color: '#0f172a' }}>
                Import Jadwal dari Excel
              </div>
              <div style={{ fontSize: 12, color: '#64748b' }}>
                Semua nama Guru, Mapel, dan Kelas divalidasi ketat dengan data master MadaGaji
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            style={{
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              padding: 6,
              borderRadius: 8,
              color: '#64748b',
            }}
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: 20, overflowY: 'auto', flex: 1 }}>
          {!preview ? (
            <div>
              <div
                style={{
                  border: '2px dashed #94a3b8',
                  borderRadius: 14,
                  padding: '36px 20px',
                  textAlign: 'center',
                  background: '#f8fafc',
                }}
              >
                <Upload size={38} style={{ color: '#0f766e', marginBottom: 10 }} />
                <div style={{ fontWeight: 700, fontSize: 15, color: '#0f172a', marginBottom: 6 }}>
                  Pilih File Excel Jadwal (.xlsx)
                </div>
                <div style={{ fontSize: 13, color: '#64748b', maxWidth: 520, margin: '0 auto 18px' }}>
                  Mendukung format <strong>Jadwal Pelajaran (1-8 JP)</strong> (matriks per kelas &amp; hari) maupun{' '}
                  <strong>Format Baris (Filter)</strong>. Hari <em>Ahad</em> otomatis disesuaikan menjadi{' '}
                  <em>Minggu</em>.
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".xlsx"
                  onChange={onFileChange}
                  style={{ display: 'none' }}
                />
                <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="secondary"
                    disabled={loading}
                    onClick={() => fileRef.current?.click()}
                  >
                    <Upload size={16} /> {loading ? 'Membaca & Memvalidasi...' : 'Pilih File Excel'}
                  </button>
                  <button
                    type="button"
                    onClick={downloadTemplate}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '9px 14px',
                      borderRadius: 8,
                      border: '1px solid #cbd5e1',
                      background: '#fff',
                      color: '#334155',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    <Download size={16} /> Download Template Resmi
                  </button>
                </div>
              </div>
              <div
                style={{
                  marginTop: 14,
                  fontSize: 12,
                  color: '#475569',
                  background: '#eff6ff',
                  border: '1px solid #bfdbfe',
                  borderRadius: 10,
                  padding: '10px 14px',
                  display: 'flex',
                  gap: 8,
                  alignItems: 'flex-start',
                }}
              >
                <ShieldCheck size={16} style={{ color: '#2563eb', flexShrink: 0, marginTop: 1 }} />
                <div>
                  Jika ada nama Guru, Mapel, atau Kelas di Excel yang sedikit berbeda penulisan (misal tanpa koma/gelar
                  atau beda ejaan), sistem tidak akan langsung menyimpan sembarangan — Anda dapat memilih padanan resminya
                  pada tahap pratinjau.
                </div>
              </div>
            </div>
          ) : (
            <div style={{ display: 'grid', gap: 16 }}>
              {/* Top bar: sheet selector + re-upload */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 13 }}>
                  <span style={{ color: '#64748b' }}>File:</span>
                  <strong>{selectedFile?.name}</strong>
                  <span style={{ color: '#64748b', marginLeft: 8 }}>Sheet:</span>
                  <select
                    value={preview.sheetName}
                    onChange={(e) => parseFile(selectedFile, e.target.value)}
                    disabled={loading}
                    style={{ fontSize: 12, padding: '4px 8px' }}
                  >
                    {(preview.availableSheets || []).map((name) => (
                      <option key={name} value={name}>{name}</option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  onClick={resetAll}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 12,
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: '1px solid #cbd5e1',
                    background: '#fff',
                    color: '#1e293b',
                    fontWeight: 600,
                    cursor: 'pointer',
                    boxShadow: 'none',
                  }}
                >
                  <RefreshCw size={14} color="#1e293b" /> Ganti File
                </button>
              </div>

              {/* KPI Summary */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
                <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 14px' }}>
                  <div style={{ fontSize: 11, color: '#64748b', fontWeight: 600 }}>Total Slot Terbaca</div>
                  <div style={{ fontSize: 22, fontWeight: 800, color: '#0f172a' }}>{liveSummary.total}</div>
                </div>
                <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 10, padding: '10px 14px' }}>
                  <div style={{ fontSize: 11, color: '#166534', fontWeight: 600 }}>Valid &amp; Siap Import</div>
                  <div style={{ fontSize: 22, fontWeight: 800, color: '#15803d' }}>{liveSummary.valid}</div>
                </div>
                <div
                  style={{
                    background: liveSummary.invalid > 0 ? '#fef2f2' : '#f0fdf4',
                    border: `1px solid ${liveSummary.invalid > 0 ? '#fecaca' : '#bbf7d0'}`,
                    borderRadius: 10,
                    padding: '10px 14px',
                  }}
                >
                  <div style={{ fontSize: 11, color: liveSummary.invalid > 0 ? '#991b1b' : '#166534', fontWeight: 600 }}>
                    Belum Cocok / Invalid
                  </div>
                  <div style={{ fontSize: 22, fontWeight: 800, color: liveSummary.invalid > 0 ? '#dc2626' : '#15803d' }}>
                    {liveSummary.invalid}
                  </div>
                </div>
                <div
                  style={{
                    background: liveSummary.conflicts.length > 0 ? '#fffbeb' : '#f8fafc',
                    border: `1px solid ${liveSummary.conflicts.length > 0 ? '#fde68a' : '#e2e8f0'}`,
                    borderRadius: 10,
                    padding: '10px 14px',
                  }}
                >
                  <div style={{ fontSize: 11, color: liveSummary.conflicts.length > 0 ? '#92400e' : '#64748b', fontWeight: 600 }}>
                    Konflik Guru
                  </div>
                  <div style={{ fontSize: 22, fontWeight: 800, color: liveSummary.conflicts.length > 0 ? '#d97706' : '#0f172a' }}>
                    {liveSummary.conflicts.length}
                  </div>
                </div>
              </div>

              {/* Unmatched Mapping Section */}
              {(preview.unmatched.classes.length > 0 ||
                preview.unmatched.subjects.length > 0 ||
                preview.unmatched.teachers.length > 0) && (
                <div style={{ border: '1px solid #fecaca', background: '#fef2f2', borderRadius: 12, padding: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#991b1b', fontWeight: 700, fontSize: 14 }}>
                      <AlertTriangle size={18} />
                      <span>Cocokkan Nama yang Belum Sesuai Data Master</span>
                    </div>
                    {hasAnySuggestion && (
                      <button
                        type="button"
                        onClick={applyAllSuggestions}
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          padding: '5px 10px',
                          borderRadius: 8,
                          border: '1px solid #f59e0b',
                          background: '#fffbeb',
                          color: '#92400e',
                          cursor: 'pointer',
                        }}
                      >
                        Pakai Semua Saran Terdekat
                      </button>
                    )}
                  </div>

                  {preview.unmatched.classes.length > 0 && (
                    <MappingTable
                      title="Kelas"
                      items={preview.unmatched.classes}
                      options={preview.master.classes}
                      overrides={classOverrides}
                      onChange={(raw, val) => setClassOverrides((prev) => ({ ...prev, [raw]: val }))}
                    />
                  )}
                  {preview.unmatched.subjects.length > 0 && (
                    <MappingTable
                      title="Mata Pelajaran"
                      items={preview.unmatched.subjects}
                      options={preview.master.subjects}
                      overrides={subjectOverrides}
                      onChange={(raw, val) => setSubjectOverrides((prev) => ({ ...prev, [raw]: val }))}
                    />
                  )}
                  {preview.unmatched.teachers.length > 0 && (
                    <MappingTable
                      title="Guru"
                      items={preview.unmatched.teachers}
                      options={preview.master.teachers}
                      overrides={teacherOverrides}
                      onChange={(raw, val) => setTeacherOverrides((prev) => ({ ...prev, [raw]: val }))}
                    />
                  )}
                </div>
              )}

              {/* Normalized auto-match info */}
              {(preview.normalized.teachers.length > 0 ||
                preview.normalized.subjects.length > 0 ||
                preview.normalized.classes.length > 0) && (
                <div style={{ border: '1px solid #bfdbfe', background: '#eff6ff', borderRadius: 10, padding: '10px 14px' }}>
                  <button
                    type="button"
                    onClick={() => setShowNormalized((v) => !v)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      width: '100%',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      cursor: 'pointer',
                      fontWeight: 700,
                      fontSize: 13,
                      color: '#1e40af',
                      boxShadow: 'none',
                    }}
                  >
                    <span>
                      Penyesuaian Otomatis Nama Excel → Database MadaGaji (
                      {preview.normalized.teachers.length +
                        preview.normalized.subjects.length +
                        preview.normalized.classes.length}{' '}
                      entri — bisa diubah jika perlu)
                    </span>
                    <span style={{ fontSize: 12 }}>{showNormalized ? 'Sembunyikan' : 'Lihat Detail'}</span>
                  </button>
                  {showNormalized && (
                    <div style={{ marginTop: 10, display: 'grid', gap: 6, fontSize: 12, maxHeight: 240, overflowY: 'auto' }}>
                      {preview.normalized.classes.map((item) => (
                        <div key={`c-${item.raw}`} style={{ display: 'grid', gridTemplateColumns: 'minmax(170px, 1fr) 22px minmax(220px, 1.3fr)', gap: 6, alignItems: 'center', background: '#fff', padding: '5px 8px', borderRadius: 6, border: '1px solid #dbeafe' }}>
                          <span style={{ color: '#334155', fontWeight: 600 }}>[Kelas] {item.raw}</span>
                          <ArrowRight size={13} color="#2563eb" />
                          <select
                            value={classOverrides[item.raw] || String(item.matched.id)}
                            onChange={(e) => setClassOverrides((prev) => ({ ...prev, [item.raw]: e.target.value }))}
                            style={{ fontSize: 12, padding: '4px 6px', color: '#0f172a', background: '#fff' }}
                          >
                            {preview.master.classes.map((opt) => (
                              <option key={opt.id} value={String(opt.id)}>{opt.name}</option>
                            ))}
                          </select>
                        </div>
                      ))}
                      {preview.normalized.subjects.map((item) => (
                        <div key={`s-${item.raw}`} style={{ display: 'grid', gridTemplateColumns: 'minmax(170px, 1fr) 22px minmax(220px, 1.3fr)', gap: 6, alignItems: 'center', background: '#fff', padding: '5px 8px', borderRadius: 6, border: '1px solid #dbeafe' }}>
                          <span style={{ color: '#334155', fontWeight: 600 }}>[Mapel] {item.raw}</span>
                          <ArrowRight size={13} color="#2563eb" />
                          <select
                            value={subjectOverrides[item.raw] || String(item.matched.id)}
                            onChange={(e) => setSubjectOverrides((prev) => ({ ...prev, [item.raw]: e.target.value }))}
                            style={{ fontSize: 12, padding: '4px 6px', color: '#0f172a', background: '#fff' }}
                          >
                            {preview.master.subjects.map((opt) => (
                              <option key={opt.id} value={String(opt.id)}>{opt.name}</option>
                            ))}
                          </select>
                        </div>
                      ))}
                      {preview.normalized.teachers.map((item) => (
                        <div key={`t-${item.raw}`} style={{ display: 'grid', gridTemplateColumns: 'minmax(170px, 1fr) 22px minmax(220px, 1.3fr)', gap: 6, alignItems: 'center', background: '#fff', padding: '5px 8px', borderRadius: 6, border: '1px solid #dbeafe' }}>
                          <span style={{ color: '#334155', fontWeight: 600 }}>{item.raw}</span>
                          <ArrowRight size={13} color="#2563eb" />
                          <select
                            value={teacherOverrides[item.raw] || String(item.matched.id)}
                            onChange={(e) => setTeacherOverrides((prev) => ({ ...prev, [item.raw]: e.target.value }))}
                            style={{ fontSize: 12, padding: '4px 6px', color: '#0f172a', background: '#fff' }}
                          >
                            {preview.master.teachers.map((opt) => (
                              <option key={opt.id} value={String(opt.id)}>{opt.name}</option>
                            ))}
                          </select>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Teacher conflicts warning */}
              {liveSummary.conflicts.length > 0 && (
                <div style={{ border: '1px solid #fde68a', background: '#fffbeb', borderRadius: 10, padding: '10px 14px' }}>
                  <button
                    type="button"
                    onClick={() => setShowConflicts((v) => !v)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      width: '100%',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      cursor: 'pointer',
                      fontWeight: 600,
                      fontSize: 13,
                      color: '#92400e',
                    }}
                  >
                    <span>Peringatan: {liveSummary.conflicts.length} Bentrok Jadwal Guru (hari &amp; jam sama)</span>
                    <span style={{ fontSize: 12 }}>{showConflicts ? 'Sembunyikan' : 'Lihat Detail'}</span>
                  </button>
                  {showConflicts && (
                    <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 12, color: '#78350f', maxHeight: 120, overflowY: 'auto' }}>
                      {liveSummary.conflicts.slice(0, 30).map((c, idx) => (
                        <li key={idx}>
                          <strong>{c.guruName}</strong> — {c.hari} jam {c.jamKe}: {c.detail}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* Row preview table */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <div style={{ fontWeight: 700, fontSize: 13, color: '#0f172a' }}>
                    Pratinjau Data (menampilkan maks. 60 dari {rowFilter === 'invalid' ? liveSummary.invalid : liveSummary.total} baris)
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      onClick={() => setRowFilter('all')}
                      style={{
                        fontSize: 12,
                        padding: '4px 10px',
                        borderRadius: 6,
                        border: '1px solid #cbd5e1',
                        background: rowFilter === 'all' ? '#0f172a' : '#fff',
                        color: rowFilter === 'all' ? '#fff' : '#334155',
                        cursor: 'pointer',
                      }}
                    >
                      Semua ({liveSummary.total})
                    </button>
                    <button
                      type="button"
                      onClick={() => setRowFilter('invalid')}
                      style={{
                        fontSize: 12,
                        padding: '4px 10px',
                        borderRadius: 6,
                        border: '1px solid #cbd5e1',
                        background: rowFilter === 'invalid' ? '#dc2626' : '#fff',
                        color: rowFilter === 'invalid' ? '#fff' : '#334155',
                        cursor: 'pointer',
                      }}
                    >
                      Belum Valid ({liveSummary.invalid})
                    </button>
                  </div>
                </div>
                <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'auto', maxHeight: 240 }}>
                  <table className="table" style={{ margin: 0, fontSize: 12 }}>
                    <thead>
                      <tr>
                        <th>Status</th>
                        <th>Kelas</th>
                        <th>Hari</th>
                        <th>Jam</th>
                        <th>Guru (DB)</th>
                        <th>Mapel (DB)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayedRows.map((r) => (
                        <tr key={r.idx} style={{ background: r.resolvedValid ? '#fff' : '#fef2f2' }}>
                          <td>
                            {r.resolvedValid ? (
                              <span style={{ color: '#15803d', display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600 }}>
                                <CheckCircle2 size={14} /> Valid
                              </span>
                            ) : (
                              <span style={{ color: '#dc2626', display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600 }}>
                                <AlertTriangle size={14} /> Cek
                              </span>
                            )}
                          </td>
                          <td>{r.resolvedKelasName || <em style={{ color: '#dc2626' }}>{r.kelasRaw}</em>}</td>
                          <td>{r.hari}</td>
                          <td>{r.jamKe}</td>
                          <td>{r.resolvedGuruName || <em style={{ color: '#dc2626' }}>{r.guruRaw}</em>}</td>
                          <td>{r.resolvedMapelName || <em style={{ color: '#dc2626' }}>{r.mapelRaw}</em>}</td>
                        </tr>
                      ))}
                      {displayedRows.length === 0 && (
                        <tr>
                          <td colSpan={6} style={{ textAlign: 'center', color: '#64748b', padding: 16 }}>
                            Semua baris sudah valid!
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12,
            padding: '14px 20px',
            borderTop: '1px solid #e2e8f0',
            background: '#f8fafc',
          }}
        >
          {preview ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', fontSize: 13 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="importMode"
                  value="replace"
                  checked={mode === 'replace'}
                  onChange={() => setMode('replace')}
                />
                <span><strong>Ganti Semua Jadwal</strong></span>
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="importMode"
                  value="merge"
                  checked={mode === 'merge'}
                  onChange={() => setMode('merge')}
                />
                <span>Gabung / Update per Slot</span>
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', color: '#0f766e', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={rememberAliases}
                  onChange={(e) => setRememberAliases(e.target.checked)}
                />
                <span>Ingat padanan nama untuk import berikutnya</span>
              </label>
            </div>
          ) : (
            <div />
          )}

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              onClick={handleClose}
              disabled={saving}
              style={{
                padding: '8px 14px',
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                background: '#fff',
                color: '#334155',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Tutup
            </button>
            {preview && (
              <button
                type="button"
                className="secondary"
                disabled={saving || liveSummary.invalid > 0 || liveSummary.valid === 0}
                onClick={handleApply}
                title={liveSummary.invalid > 0 ? 'Cocokkan semua data yang belum valid terlebih dahulu' : ''}
              >
                <CheckCircle2 size={16} />{' '}
                {saving
                  ? 'Menyimpan...'
                  : liveSummary.invalid > 0
                  ? `Selesaikan ${liveSummary.invalid} Slot Invalid`
                  : `Simpan ${liveSummary.valid} Slot Jadwal`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function MappingTable({ title, items, options, overrides, onChange }) {
  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: '#7f1d1d', marginBottom: 4 }}>
        {title} ({items.length})
      </div>
      <div style={{ display: 'grid', gap: 6 }}>
        {items.map((item) => {
          const val = overrides[item.raw] || '';
          return (
            <div
              key={item.raw}
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(160px, 1fr) 70px minmax(220px, 1.4fr)',
                gap: 8,
                alignItems: 'center',
                background: '#fff',
                border: `1px solid ${val ? '#86efac' : '#fca5a5'}`,
                borderRadius: 8,
                padding: '6px 10px',
                fontSize: 12,
              }}
            >
              <div style={{ fontWeight: 600, color: '#0f172a' }}>{item.raw}</div>
              <div style={{ color: '#64748b', textAlign: 'center' }}>{item.count} slot</div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <select
                  value={val}
                  onChange={(e) => onChange(item.raw, e.target.value)}
                  style={{ flex: 1, fontSize: 12, padding: '4px 6px' }}
                >
                  <option value="">-- Pilih {title} Resmi --</option>
                  {options.map((opt) => (
                    <option key={opt.id} value={String(opt.id)}>
                      {opt.name}
                    </option>
                  ))}
                </select>
                {item.suggestion?.id && !val && (
                  <button
                    type="button"
                    onClick={() => onChange(item.raw, String(item.suggestion.id))}
                    title={`Saran: ${item.suggestion.name}`}
                    style={{
                      fontSize: 11,
                      padding: '4px 8px',
                      borderRadius: 6,
                      border: '1px solid #f59e0b',
                      background: '#fffbeb',
                      color: '#92400e',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Saran
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
