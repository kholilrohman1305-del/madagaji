import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Lock,
  Unlock,
  Undo2,
  Redo2,
  Printer,
  Download,
  Upload,
  Palette,
  RefreshCw,
  GripVertical,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Maximize2,
  Minimize2,
  Sparkles,
} from 'lucide-react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import api from '../../api';
import { toast } from '../../utils/toast';

const COLOR_PALETTE = [
  { bg: '#dbeafe', text: '#1e3a8a', border: '#93c5fd' },
  { bg: '#dcfce7', text: '#14532d', border: '#86efac' },
  { bg: '#fef3c7', text: '#78350f', border: '#fcd34d' },
  { bg: '#fce7f3', text: '#831843', border: '#f9a8d4' },
  { bg: '#ede9fe', text: '#4c1d95', border: '#c4b5fd' },
  { bg: '#ffedd5', text: '#7c2d12', border: '#fdba74' },
  { bg: '#cffafe', text: '#164e63', border: '#67e8f9' },
  { bg: '#fee2e2', text: '#7f1d1d', border: '#fca5a5' },
  { bg: '#d1fae5', text: '#064e3b', border: '#6ee7b7' },
  { bg: '#e0e7ff', text: '#312e81', border: '#a5b4fc' },
  { bg: '#f3e8ff', text: '#581c87', border: '#d8b4fe' },
  { bg: '#ecfccb', text: '#365314', border: '#bef264' },
  { bg: '#ffe4e6', text: '#881337', border: '#fda4af' },
  { bg: '#e0f2fe', text: '#0c4a6e', border: '#7dd3fc' },
  { bg: '#fef9c3', text: '#713f12', border: '#fde047' },
  { bg: '#ccfbf1', text: '#134e4a', border: '#5eead4' },
];

function stableColor(key) {
  const s = String(key || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return COLOR_PALETTE[h % COLOR_PALETTE.length];
}

export default function SchedulerBoard({
  schedule,
  setSchedule,
  failed,
  setFailed,
  meta,
  days,
  maxHours,
  qualityScore,
  metrics,
  lockedSlots,
  onToggleLock,
  onRegenerate,
  regenerating,
  onOptimize,
  optimizing,
  onImportXmlRows,
}) {
  const [viewMode, setViewMode] = useState('class'); // class | teacher | matrix | gaps
  const [colorMode, setColorMode] = useState('subject'); // subject | teacher
  const [selectedClassId, setSelectedClassId] = useState(() => String(meta?.classes?.[0]?.id || ''));
  const [selectedTeacherId, setSelectedTeacherId] = useState(() => String(meta?.teachers?.[0]?.id || ''));
  const [matrixDay, setMatrixDay] = useState(() => days?.[0] || 'Senin');
  const [rooms, setRooms] = useState([]);
  const [fullscreen, setFullscreen] = useState(false);

  // Undo / Redo history
  const [undoStack, setUndoStack] = useState([]);
  const [redoStack, setRedoStack] = useState([]);

  // Drag & Drop state
  const [dragItem, setDragItem] = useState(null); // { type: 'placed'|'unassigned', row, idx }
  const xmlFileRef = useRef(null);

  useEffect(() => {
    api.get('/scheduler/rooms', { skipToast: true })
      .then((res) => setRooms(res.data || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedClassId && meta?.classes?.length) setSelectedClassId(String(meta.classes[0].id));
    if (!selectedTeacherId && meta?.teachers?.length) setSelectedTeacherId(String(meta.teachers[0].id));
  }, [meta, selectedClassId, selectedTeacherId]);

  const classMap = useMemo(() => new Map((meta?.classes || []).map((c) => [String(c.id), c.name])), [meta]);
  const subjectMap = useMemo(() => new Map((meta?.subjects || []).map((s) => [String(s.id), s.name])), [meta]);
  const teacherMap = useMemo(() => new Map((meta?.teachers || []).map((t) => [String(t.id), t.name])), [meta]);

  // Subject -> Room[] lookup for room conflict check
  const subjectRoomsMap = useMemo(() => {
    const m = new Map();
    rooms.forEach((room) => {
      (room.subjectIds || []).forEach((sid) => {
        const key = String(sid);
        if (!m.has(key)) m.set(key, []);
        m.get(key).push(room);
      });
    });
    return m;
  }, [rooms]);

  const pushHistory = (prevSchedule, prevFailed) => {
    setUndoStack((s) => [...s.slice(-24), { schedule: prevSchedule, failed: prevFailed }]);
    setRedoStack([]);
  };

  const handleUndo = () => {
    if (!undoStack.length) return;
    const prev = undoStack[undoStack.length - 1];
    setRedoStack((r) => [...r, { schedule, failed }]);
    setUndoStack((u) => u.slice(0, -1));
    setSchedule(prev.schedule);
    if (setFailed && prev.failed) setFailed(prev.failed);
  };

  const handleRedo = () => {
    if (!redoStack.length) return;
    const next = redoStack[redoStack.length - 1];
    setUndoStack((u) => [...u, { schedule, failed }]);
    setRedoStack((r) => r.slice(0, -1));
    setSchedule(next.schedule);
    if (setFailed && next.failed) setFailed(next.failed);
  };

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        if (undoStack.length) { e.preventDefault(); handleUndo(); }
      } else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) {
        if (redoStack.length) { e.preventDefault(); handleRedo(); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Check if a slot is locked
  const lockedKeySet = useMemo(() => {
    const s = new Set();
    (lockedSlots || []).forEach((ls) => {
      s.add(`${ls.class_id}|${ls.hari}|${ls.jam_ke}`);
    });
    return s;
  }, [lockedSlots]);

  const isCellLocked = (row) => {
    if (!row) return false;
    return Boolean(row.locked || lockedKeySet.has(`${row.kelas}|${row.hari}|${row.jamKe}`));
  };

  // Evaluate drop target safety: 'ok' (green) | 'warn' (yellow) | 'conflict' (red)
  const evaluateDrop = (drag, targetClassId, targetDay, targetHour) => {
    if (!drag) return { level: 'none', reason: '' };
    const { row, type, idx } = drag;
    const guruId = String(row.guruId || '');
    const mapelId = String(row.mapelId || '');
    const targetCls = String(targetClassId);

    // Target slot occupied & locked?
    const occupying = schedule.find(
      (r, i) => i !== idx && String(r.kelas) === targetCls && r.hari === targetDay && String(r.jamKe) === String(targetHour)
    );
    if (occupying && isCellLocked(occupying)) {
      return { level: 'conflict', reason: 'Sel tujuan terkunci (gembok).' };
    }

    // Teacher conflict at target slot (another class)
    if (guruId) {
      const tConflict = schedule.find(
        (r, i) =>
          i !== idx &&
          String(r.guruId) === guruId &&
          r.hari === targetDay &&
          String(r.jamKe) === String(targetHour) &&
          String(r.kelas) !== targetCls
      );
      if (tConflict) {
        return {
          level: 'conflict',
          reason: `Guru bentrok di kelas ${classMap.get(String(tConflict.kelas)) || tConflict.kelas}`,
        };
      }
    }

    // Room conflict
    const neededRooms = subjectRoomsMap.get(mapelId) || [];
    for (const room of neededRooms) {
      const users = schedule.filter(
        (r, i) =>
          i !== idx &&
          r.hari === targetDay &&
          String(r.jamKe) === String(targetHour) &&
          String(r.kelas) !== targetCls &&
          (subjectRoomsMap.get(String(r.mapelId)) || []).some((rm) => rm.id === room.id)
      );
      if (users.length >= Math.max(1, Number(room.capacity) || 1)) {
        return { level: 'conflict', reason: `Ruangan ${room.name} penuh (kapasitas ${room.capacity})` };
      }
    }

    // Unassigned card dropped on different class
    if (type === 'unassigned' && String(row.kelas) !== targetCls) {
      return { level: 'warn', reason: `Pindah dari kelas ${classMap.get(String(row.kelas)) || row.kelas}` };
    }

    // Check teacher gap warning on target day
    if (guruId) {
      const hoursToday = schedule
        .filter((r, i) => i !== idx && String(r.guruId) === guruId && r.hari === targetDay)
        .map((r) => Number(r.jamKe));
      if (hoursToday.length > 0) {
        const minH = Math.min(...hoursToday);
        const maxH = Math.max(...hoursToday);
        const th = Number(targetHour);
        if (th < minH - 1 || th > maxH + 1) {
          return { level: 'warn', reason: 'Menambah jam bolong (gap) guru pada hari ini.' };
        }
      }
    }

    return { level: 'ok', reason: 'Aman dipindah' };
  };

  const handleDropOnCell = (targetClassId, targetDay, targetHour) => {
    if (!dragItem) return;
    const check = evaluateDrop(dragItem, targetClassId, targetDay, targetHour);
    if (check.level === 'conflict') {
      toast.error(check.reason || 'Bentrok jadwal! Tidak bisa dipindahkan.');
      setDragItem(null);
      return;
    }

    const nextSchedule = [...schedule];
    let nextFailed = failed ? [...failed] : [];

    if (dragItem.type === 'placed') {
      const srcIdx = dragItem.idx;
      const srcRow = nextSchedule[srcIdx];
      if (!srcRow || isCellLocked(srcRow)) {
        toast.warn('Kartu ini terkunci. Buka gembok dulu untuk memindahkan.');
        setDragItem(null);
        return;
      }

      const tgtIdx = nextSchedule.findIndex(
        (r, i) =>
          i !== srcIdx &&
          String(r.kelas) === String(targetClassId) &&
          r.hari === targetDay &&
          String(r.jamKe) === String(targetHour)
      );

      pushHistory(schedule, failed);

      if (tgtIdx >= 0) {
        // Swap
        const tgtRow = nextSchedule[tgtIdx];
        nextSchedule[srcIdx] = { ...srcRow, kelas: String(targetClassId), hari: targetDay, jamKe: String(targetHour) };
        nextSchedule[tgtIdx] = { ...tgtRow, kelas: String(srcRow.kelas), hari: srcRow.hari, jamKe: String(srcRow.jamKe) };
        toast.info('Kartu berhasil ditukar posisi.');
      } else {
        // Move
        nextSchedule[srcIdx] = { ...srcRow, kelas: String(targetClassId), hari: targetDay, jamKe: String(targetHour) };
        toast.success('Kartu berhasil dipindahkan.');
      }
    } else if (dragItem.type === 'unassigned') {
      const u = dragItem.row;
      if (!u.guruId) {
        toast.warn('Kartu belum memiliki guru. Pilih guru di kartu terlebih dahulu.');
        setDragItem(null);
        return;
      }
      pushHistory(schedule, failed);
      nextSchedule.push({
        hari: targetDay,
        jamKe: String(targetHour),
        kelas: String(targetClassId),
        mapelId: String(u.mapelId),
        guruId: String(u.guruId),
        locked: false,
      });
      // Decrement unassigned count
      nextFailed = nextFailed
        .map((f) => {
          if (String(f.kelas) === String(u.kelas) && String(f.mapelId) === String(u.mapelId)) {
            return { ...f, jumlahJam: (Number(f.jumlahJam) || 1) - 1 };
          }
          return f;
        })
        .filter((f) => (Number(f.jumlahJam) || 0) > 0);
      toast.success('Kartu belum terpasang berhasil ditempatkan!');
    }

    setSchedule(nextSchedule);
    if (setFailed) setFailed(nextFailed);
    setDragItem(null);
  };

  // Unassigned cards teacher picker
  const [unassignedTeachers, setUnassignedTeachers] = useState({});
  const getDefaultTeacherForSubject = (mapelId) => {
    const found = (meta?.teacherSubjects || []).find((ts) => String(ts.subject_id) === String(mapelId));
    return found ? String(found.teacher_id) : '';
  };

  // Teacher gaps matrix for viewMode === 'gaps'
  const teacherGapStats = useMemo(() => {
    const byTeacher = new Map();
    (meta?.teachers || []).forEach((t) => {
      byTeacher.set(String(t.id), { id: String(t.id), name: t.name, totalJp: 0, totalGaps: 0, byDay: {} });
    });
    const slotsMap = new Map();
    schedule.forEach((r) => {
      const tid = String(r.guruId);
      const key = `${tid}|${r.hari}`;
      if (!slotsMap.has(key)) slotsMap.set(key, []);
      slotsMap.get(key).push(Number(r.jamKe));
      const info = byTeacher.get(tid);
      if (info) info.totalJp += 1;
    });
    slotsMap.forEach((hours, key) => {
      const [tid, day] = key.split('|');
      const sorted = [...new Set(hours)].sort((a, b) => a - b);
      let gaps = 0;
      for (let i = 1; i < sorted.length; i++) {
        if (sorted[i] - sorted[i - 1] > 1) gaps += sorted[i] - sorted[i - 1] - 1;
      }
      const info = byTeacher.get(tid);
      if (info) {
        info.byDay[day] = { count: sorted.length, gaps };
        info.totalGaps += gaps;
      }
    });
    return [...byTeacher.values()].filter((x) => x.totalJp > 0).sort((a, b) => b.totalGaps - a.totalGaps);
  }, [schedule, meta]);

  // PDF Export (aSc style)
  const exportPdf = (kind = 'current') => {
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    doc.setFontSize(14);
    if (kind === 'class' || (kind === 'current' && viewMode === 'class')) {
      const cName = classMap.get(selectedClassId) || selectedClassId;
      doc.text(`Jadwal Pelajaran Kelas ${cName}`, 14, 14);
      const head = [['Jam', ...days]];
      const body = Array.from({ length: maxHours }, (_, i) => {
        const jam = i + 1;
        return [
          `Jam ${jam}`,
          ...days.map((d) => {
            const r = schedule.find((x) => String(x.kelas) === selectedClassId && x.hari === d && String(x.jamKe) === String(jam));
            if (!r) return '-';
            return `${subjectMap.get(String(r.mapelId)) || r.mapelId}\n${teacherMap.get(String(r.guruId)) || r.guruId}`;
          }),
        ];
      });
      autoTable(doc, { head, body, startY: 20, styles: { fontSize: 8, cellPadding: 2.5 } });
      doc.save(`jadwal_kelas_${cName}.pdf`);
    } else if (kind === 'teacher' || (kind === 'current' && viewMode === 'teacher')) {
      const tName = teacherMap.get(selectedTeacherId) || selectedTeacherId;
      doc.text(`Jadwal Mengajar: ${tName}`, 14, 14);
      const head = [['Jam', ...days]];
      const body = Array.from({ length: maxHours }, (_, i) => {
        const jam = i + 1;
        return [
          `Jam ${jam}`,
          ...days.map((d) => {
            const r = schedule.find((x) => String(x.guruId) === selectedTeacherId && x.hari === d && String(x.jamKe) === String(jam));
            if (!r) return '-';
            return `${classMap.get(String(r.kelas)) || r.kelas}\n${subjectMap.get(String(r.mapelId)) || r.mapelId}`;
          }),
        ];
      });
      autoTable(doc, { head, body, startY: 20, styles: { fontSize: 8, cellPadding: 2.5 } });
      doc.save(`jadwal_guru_${tName}.pdf`);
    } else {
      doc.text(`Master Jadwal — Hari ${matrixDay}`, 14, 14);
      const head = [['Kelas', ...Array.from({ length: maxHours }, (_, i) => `J${i + 1}`)]];
      const body = (meta?.classes || []).map((c) => [
        c.name,
        ...Array.from({ length: maxHours }, (_, i) => {
          const r = schedule.find((x) => String(x.kelas) === String(c.id) && x.hari === matrixDay && String(x.jamKe) === String(i + 1));
          if (!r) return '-';
          return `${subjectMap.get(String(r.mapelId)) || r.mapelId}\n${(teacherMap.get(String(r.guruId)) || '').split(',')[0]}`;
        }),
      ]);
      autoTable(doc, { head, body, startY: 20, styles: { fontSize: 6.5, cellPadding: 1.5 } });
      doc.save(`master_jadwal_${matrixDay}.pdf`);
    }
    toast.success('PDF jadwal berhasil diunduh.');
  };

  // aSc XML Export
  const handleExportXml = async () => {
    try {
      const res = await api.post('/scheduler/export-asc-xml', { rows: schedule }, { responseType: 'blob', skipToast: true });
      const url = window.URL.createObjectURL(new Blob([res.data], { type: 'application/xml' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'jadwal_madagaji_asc.xml';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      toast.success('File XML aSc TimeTables berhasil diunduh.');
    } catch {
      toast.error('Gagal export XML aSc.');
    }
  };

  const handleImportXml = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await api.post('/scheduler/import-asc-xml', fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
        skipToast: true,
      });
      if (res.data?.rows?.length) {
        pushHistory(schedule, failed);
        onImportXmlRows?.(res.data.rows);
        toast.success(res.data.message);
      } else {
        toast.warn('Tidak ada slot valid ditemukan di XML.');
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Gagal membaca file XML aSc.');
    } finally {
      if (xmlFileRef.current) xmlFileRef.current.value = '';
    }
  };

  const cardColor = (row) => stableColor(colorMode === 'subject' ? row.mapelId : row.guruId);

  const renderCard = (row, idx, compact = false) => {
    const color = cardColor(row);
    const locked = isCellLocked(row);
    return (
      <div
        draggable={!locked}
        onDragStart={() => setDragItem({ type: 'placed', row, idx })}
        onDragEnd={() => setDragItem(null)}
        style={{
          background: color.bg,
          color: color.text,
          border: `1.5px solid ${locked ? '#0f172a' : color.border}`,
          borderRadius: 8,
          padding: compact ? '4px 6px' : '6px 8px',
          cursor: locked ? 'not-allowed' : 'grab',
          fontSize: compact ? 10 : 11,
          lineHeight: 1.25,
          position: 'relative',
          userSelect: 'none',
        }}
        title={`${subjectMap.get(String(row.mapelId)) || row.mapelId} — ${teacherMap.get(String(row.guruId)) || row.guruId}${locked ? ' (Terkunci)' : ' (Seret untuk memindah)'}`}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
          <span style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {subjectMap.get(String(row.mapelId)) || row.mapelId}
          </span>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onToggleLock?.(row, locked); }}
            title={locked ? 'Buka Gembok' : 'Kunci Slot Ini'}
            style={{
              background: locked ? '#0f172a' : 'rgba(255,255,255,0.65)',
              color: locked ? '#fff' : '#334155',
              border: 'none',
              borderRadius: 4,
              padding: 2,
              cursor: 'pointer',
              display: 'inline-flex',
              flexShrink: 0,
            }}
          >
            {locked ? <Lock size={10} /> : <Unlock size={10} />}
          </button>
        </div>
        <div style={{ fontSize: compact ? 9 : 10, opacity: 0.9, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {viewMode === 'teacher'
            ? classMap.get(String(row.kelas)) || row.kelas
            : teacherMap.get(String(row.guruId)) || row.guruId}
        </div>
      </div>
    );
  };

  const lightBtnStyle = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    fontSize: 12,
    padding: '6px 10px',
    borderRadius: 7,
    border: '1px solid #cbd5e1',
    background: '#ffffff',
    color: '#1e293b',
    cursor: 'pointer',
    fontWeight: 600,
    lineHeight: 1.2,
    boxShadow: 'none',
  };

  return (
    <div
      style={
        fullscreen
          ? {
              position: 'fixed',
              inset: 0,
              zIndex: 1500,
              background: '#ffffff',
              overflowY: 'auto',
              padding: '16px 20px',
              display: 'grid',
              alignContent: 'start',
              gap: 14,
            }
          : { display: 'grid', gap: 14 }
      }
    >
      {/* Score & Toolbar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 12, padding: '10px 14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 12, color: '#1e293b' }}>
          <span style={{ padding: '4px 10px', borderRadius: 999, background: (qualityScore ?? 0) >= 85 ? '#dcfce7' : '#fef3c7', color: (qualityScore ?? 0) >= 85 ? '#166534' : '#92400e', fontWeight: 800 }}>
            Skor Kualitas: {qualityScore ?? '-'}/100
          </span>
          {metrics && (
            <>
              <span style={{ color: '#475569' }}>Gap Guru: <strong style={{ color: '#0f172a' }}>{metrics.totalGaps}</strong></span>
              <span style={{ color: '#475569' }}>Unassigned: <strong style={{ color: (failed?.length || 0) > 0 ? '#dc2626' : '#16a34a' }}>{(failed || []).reduce((s, f) => s + (Number(f.jumlahJam) || 1), 0)}</strong></span>
            </>
          )}
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            onClick={handleUndo}
            disabled={!undoStack.length}
            title="Undo (Ctrl+Z)"
            style={{ ...lightBtnStyle, cursor: undoStack.length ? 'pointer' : 'not-allowed', opacity: undoStack.length ? 1 : 0.45 }}
          >
            <Undo2 size={15} color="#1e293b" /> Undo
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={!redoStack.length}
            title="Redo (Ctrl+Y)"
            style={{ ...lightBtnStyle, cursor: redoStack.length ? 'pointer' : 'not-allowed', opacity: redoStack.length ? 1 : 0.45 }}
          >
            <Redo2 size={15} color="#1e293b" /> Redo
          </button>
          <button
            type="button"
            onClick={() => setColorMode((m) => (m === 'subject' ? 'teacher' : 'subject'))}
            style={lightBtnStyle}
          >
            <Palette size={14} color="#4f46e5" /> Warna: {colorMode === 'subject' ? 'Mapel' : 'Guru'}
          </button>
          {(failed || []).length > 0 && onOptimize && (
            <button
              type="button"
              onClick={onOptimize}
              disabled={optimizing}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 12,
                padding: '6px 12px',
                borderRadius: 7,
                border: '1px solid #d97706',
                background: '#fef3c7',
                color: '#92400e',
                cursor: optimizing ? 'wait' : 'pointer',
                fontWeight: 700,
                boxShadow: 'none',
              }}
            >
              <Sparkles size={14} color="#b45309" /> {optimizing ? 'Mengoptimalkan...' : `Optimalisasi (${failed.reduce((s, f) => s + (Number(f.jumlahJam) || 1), 0)} JP)`}
            </button>
          )}
          <button
            type="button"
            onClick={onRegenerate}
            disabled={regenerating}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 12,
              padding: '6px 10px',
              borderRadius: 7,
              border: '1px solid #2563eb',
              background: '#dbeafe',
              color: '#1d4ed8',
              cursor: regenerating ? 'wait' : 'pointer',
              fontWeight: 700,
              boxShadow: 'none',
            }}
          >
            <RefreshCw size={14} color="#1d4ed8" /> {regenerating ? 'Generate...' : 'Generate Ulang'}
          </button>
          <button type="button" onClick={() => exportPdf('current')} style={lightBtnStyle}>
            <Printer size={14} color="#1e293b" /> Cetak PDF
          </button>
          <button
            type="button"
            onClick={handleExportXml}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 12,
              padding: '6px 10px',
              borderRadius: 7,
              border: '1px solid #0f766e',
              background: '#ccfbf1',
              color: '#115e59',
              cursor: 'pointer',
              fontWeight: 600,
              boxShadow: 'none',
            }}
          >
            <Download size={14} color="#115e59" /> Export XML
          </button>
          <input ref={xmlFileRef} type="file" accept=".xml" onChange={handleImportXml} style={{ display: 'none' }} />
          <button type="button" onClick={() => xmlFileRef.current?.click()} style={lightBtnStyle}>
            <Upload size={14} color="#1e293b" /> Import XML
          </button>
          <button
            type="button"
            onClick={() => setFullscreen((v) => !v)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 12,
              padding: '6px 10px',
              borderRadius: 7,
              border: '1px solid #0f172a',
              background: fullscreen ? '#0f172a' : '#f1f5f9',
              color: fullscreen ? '#ffffff' : '#0f172a',
              cursor: 'pointer',
              fontWeight: 700,
              boxShadow: 'none',
            }}
          >
            {fullscreen ? <Minimize2 size={14} color="#fff" /> : <Maximize2 size={14} color="#0f172a" />}
            {fullscreen ? 'Keluar Layar Penuh' : 'Layar Penuh'}
          </button>
        </div>
      </div>

      {/* View Switcher + Filter */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {[
            { id: 'class', label: 'Per Kelas (Drag & Drop)' },
            { id: 'teacher', label: 'Per Guru' },
            { id: 'matrix', label: 'Master Matriks' },
            { id: 'gaps', label: 'Jam Kosong Guru' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setViewMode(tab.id)}
              style={{
                padding: '6px 12px',
                borderRadius: 8,
                border: `1px solid ${viewMode === tab.id ? '#0f172a' : '#cbd5e1'}`,
                background: viewMode === tab.id ? '#0f172a' : '#fff',
                color: viewMode === tab.id ? '#fff' : '#334155',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
          {viewMode === 'class' && (
            <select value={selectedClassId} onChange={(e) => setSelectedClassId(e.target.value)}>
              {(meta?.classes || []).map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
            </select>
          )}
          {viewMode === 'teacher' && (
            <select value={selectedTeacherId} onChange={(e) => setSelectedTeacherId(e.target.value)}>
              {(meta?.teachers || []).map((t) => <option key={t.id} value={String(t.id)}>{t.name}</option>)}
            </select>
          )}
          {viewMode === 'matrix' && (
            <select value={matrixDay} onChange={(e) => setMatrixDay(e.target.value)}>
              {days.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          )}
        </div>
      </div>

      {/* Unassigned Cards Tray */}
      {(failed || []).length > 0 && (
        <div style={{ border: '1px solid #fecaca', background: '#fef2f2', borderRadius: 12, padding: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
            <div style={{ fontWeight: 700, fontSize: 13, color: '#991b1b', display: 'flex', alignItems: 'center', gap: 6 }}>
              <AlertTriangle size={16} /> Kartu Belum Terpasang ({failed.reduce((s, f) => s + (Number(f.jumlahJam) || 1), 0)} JP) — seret ke sel kosong hijau atau klik Optimalisasi
            </div>
            {onOptimize && (
              <button
                type="button"
                onClick={onOptimize}
                disabled={optimizing}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  fontSize: 12,
                  padding: '5px 12px',
                  borderRadius: 7,
                  border: '1px solid #b45309',
                  background: '#f59e0b',
                  color: '#ffffff',
                  cursor: optimizing ? 'wait' : 'pointer',
                  fontWeight: 700,
                  boxShadow: 'none',
                }}
              >
                <Sparkles size={14} /> {optimizing ? 'Mengoptimalkan...' : 'Optimalisasi Otomatis Sekarang'}
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {failed.map((f, i) => {
              const gId = unassignedTeachers[`${f.kelas}-${f.mapelId}`] ?? getDefaultTeacherForSubject(f.mapelId);
              return (
                <div
                  key={`${f.kelas}-${f.mapelId}-${i}`}
                  draggable
                  onDragStart={() =>
                    setDragItem({
                      type: 'unassigned',
                      idx: -1,
                      row: { kelas: String(f.kelas), mapelId: String(f.mapelId), guruId: gId },
                    })
                  }
                  onDragEnd={() => setDragItem(null)}
                  style={{
                    background: '#fff',
                    border: '1.5px solid #f87171',
                    borderRadius: 8,
                    padding: '6px 9px',
                    fontSize: 11,
                    cursor: 'grab',
                    display: 'grid',
                    gap: 4,
                    minWidth: 165,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontWeight: 700, color: '#7f1d1d' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <GripVertical size={12} /> {f.kelasName} • {f.mapelName}
                    </span>
                    <span style={{ background: '#fee2e2', padding: '1px 6px', borderRadius: 999 }}>{f.jumlahJam} JP</span>
                  </div>
                  <select
                    value={gId}
                    onChange={(e) => setUnassignedTeachers((prev) => ({ ...prev, [`${f.kelas}-${f.mapelId}`]: e.target.value }))}
                    style={{ fontSize: 10, padding: '2px 4px' }}
                  >
                    <option value="">-- Pilih Guru --</option>
                    {(meta?.teachers || []).map((t) => <option key={t.id} value={String(t.id)}>{t.name}</option>)}
                  </select>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Legend */}
      <div style={{ display: 'flex', gap: 12, fontSize: 11, color: '#475569', flexWrap: 'wrap' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><CheckCircle2 size={13} color="#16a34a" /> Hijau = aman</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><AlertTriangle size={13} color="#d97706" /> Kuning = peringatan lunak (gap/pindah kelas)</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><XCircle size={13} color="#dc2626" /> Merah = bentrok guru/ruangan/terkunci</span>
      </div>

      {/* Main Grid */}
      {viewMode === 'class' && (
        <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: 12 }}>
          <table className="table" style={{ margin: 0 }}>
            <thead>
              <tr>
                <th style={{ width: 70 }}>Jam</th>
                {days.map((d) => <th key={d} style={{ minWidth: 140 }}>{d}</th>)}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: maxHours }, (_, i) => {
                const jam = i + 1;
                return (
                  <tr key={jam}>
                    <td style={{ fontWeight: 700, textAlign: 'center', background: '#f8fafc' }}>Jam {jam}</td>
                    {days.map((day) => {
                      const idx = schedule.findIndex(
                        (r) => String(r.kelas) === selectedClassId && r.hari === day && String(r.jamKe) === String(jam)
                      );
                      const row = idx >= 0 ? schedule[idx] : null;
                      const drop = dragItem ? evaluateDrop(dragItem, selectedClassId, day, jam) : { level: 'none' };
                      const dropBg = drop.level === 'ok' ? '#dcfce7' : drop.level === 'warn' ? '#fef3c7' : drop.level === 'conflict' ? '#fee2e2' : '#fff';
                      return (
                        <td
                          key={day}
                          onDragOver={(e) => { if (dragItem) e.preventDefault(); }}
                          onDrop={(e) => { e.preventDefault(); handleDropOnCell(selectedClassId, day, jam); }}
                          title={drop.reason || ''}
                          style={{ padding: 4, background: dropBg, transition: 'background 0.12s', verticalAlign: 'top' }}
                        >
                          {row ? renderCard(row, idx) : <div style={{ minHeight: 38, border: '1px dashed #e2e8f0', borderRadius: 6 }} />}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {viewMode === 'teacher' && (
        <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: 12 }}>
          <table className="table" style={{ margin: 0 }}>
            <thead>
              <tr>
                <th style={{ width: 70 }}>Jam</th>
                {days.map((d) => <th key={d} style={{ minWidth: 140 }}>{d}</th>)}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: maxHours }, (_, i) => {
                const jam = i + 1;
                return (
                  <tr key={jam}>
                    <td style={{ fontWeight: 700, textAlign: 'center', background: '#f8fafc' }}>Jam {jam}</td>
                    {days.map((day) => {
                      const matches = schedule
                        .map((r, idx) => ({ r, idx }))
                        .filter(({ r }) => String(r.guruId) === selectedTeacherId && r.hari === day && String(r.jamKe) === String(jam));
                      return (
                        <td key={day} style={{ padding: 4, verticalAlign: 'top' }}>
                          {matches.length ? (
                            <div style={{ display: 'grid', gap: 4 }}>
                              {matches.map(({ r, idx }) => renderCard(r, idx, true))}
                            </div>
                          ) : (
                            <div style={{ minHeight: 34 }} />
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {viewMode === 'matrix' && (
        <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: 12 }}>
          <table className="table" style={{ margin: 0, fontSize: 11 }}>
            <thead>
              <tr>
                <th style={{ minWidth: 80 }}>Kelas</th>
                {Array.from({ length: maxHours }, (_, i) => <th key={i} style={{ minWidth: 115 }}>Jam {i + 1}</th>)}
              </tr>
            </thead>
            <tbody>
              {(meta?.classes || []).map((c) => (
                <tr key={c.id}>
                  <td style={{ fontWeight: 700, background: '#f8fafc' }}>{c.name}</td>
                  {Array.from({ length: maxHours }, (_, i) => {
                    const jam = i + 1;
                    const idx = schedule.findIndex(
                      (r) => String(r.kelas) === String(c.id) && r.hari === matrixDay && String(r.jamKe) === String(jam)
                    );
                    const row = idx >= 0 ? schedule[idx] : null;
                    const drop = dragItem ? evaluateDrop(dragItem, c.id, matrixDay, jam) : { level: 'none' };
                    const dropBg = drop.level === 'ok' ? '#dcfce7' : drop.level === 'warn' ? '#fef3c7' : drop.level === 'conflict' ? '#fee2e2' : '#fff';
                    return (
                      <td
                        key={jam}
                        onDragOver={(e) => { if (dragItem) e.preventDefault(); }}
                        onDrop={(e) => { e.preventDefault(); handleDropOnCell(c.id, matrixDay, jam); }}
                        style={{ padding: 3, background: dropBg }}
                      >
                        {row ? renderCard(row, idx, true) : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {viewMode === 'gaps' && (
        <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: 12 }}>
          <table className="table" style={{ margin: 0, fontSize: 12 }}>
            <thead>
              <tr>
                <th>Guru</th>
                <th style={{ textAlign: 'center' }}>Total JP</th>
                <th style={{ textAlign: 'center' }}>Total Jam Kosong (Gap)</th>
                {days.map((d) => <th key={d} style={{ textAlign: 'center' }}>{d}</th>)}
              </tr>
            </thead>
            <tbody>
              {teacherGapStats.map((g) => (
                <tr key={g.id}>
                  <td style={{ fontWeight: 600 }}>{g.name}</td>
                  <td style={{ textAlign: 'center' }}>{g.totalJp}</td>
                  <td style={{ textAlign: 'center', fontWeight: 700, color: g.totalGaps > 0 ? '#d97706' : '#16a34a' }}>
                    {g.totalGaps}
                  </td>
                  {days.map((d) => {
                    const info = g.byDay[d];
                    return (
                      <td key={d} style={{ textAlign: 'center', background: info?.gaps > 0 ? '#fffbeb' : undefined }}>
                        {info ? `${info.count} JP${info.gaps > 0 ? ` (${info.gaps} gap)` : ''}` : '-'}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
