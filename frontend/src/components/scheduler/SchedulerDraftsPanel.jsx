import { useEffect, useState } from 'react';
import { History, Save, FolderOpen, Trash2 } from 'lucide-react';
import api from '../../api';
import { toast } from '../../utils/toast';
import { showConfirm } from '../../utils/confirm';

export default function SchedulerDraftsPanel({ currentRows, currentFailed, currentMetrics, qualityScore, onLoadDraft }) {
  const [drafts, setDrafts] = useState([]);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [loadingId, setLoadingId] = useState(null);

  const loadDrafts = () => {
    api.get('/scheduler/drafts', { skipToast: true })
      .then((res) => setDrafts(res.data || []))
      .catch(() => {});
  };

  useEffect(() => {
    loadDrafts();
  }, []);

  const handleSaveDraft = async () => {
    if (!currentRows?.length) {
      toast.info('Belum ada hasil generate untuk disimpan sebagai draft.');
      return;
    }
    setSaving(true);
    try {
      const draftName = name.trim() || `Draft ${new Date().toLocaleDateString('id-ID')} ${new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`;
      await api.post('/scheduler/drafts', {
        name: draftName,
        rows: currentRows,
        failed: currentFailed || [],
        metrics: currentMetrics || null,
        qualityScore: qualityScore ?? 0,
      });
      setName('');
      loadDrafts();
    } finally {
      setSaving(false);
    }
  };

  const handleOpen = async (draft) => {
    setLoadingId(draft.id);
    try {
      const res = await api.get(`/scheduler/drafts/${draft.id}`, { skipToast: true });
      onLoadDraft?.(res.data);
      toast.success(`Draft "${draft.name}" dimuat ke workspace.`);
    } catch {
      toast.error('Gagal memuat draft.');
    } finally {
      setLoadingId(null);
    }
  };

  const handleDelete = async (draft) => {
    const ok = await showConfirm({
      title: 'Hapus Draft',
      message: `Hapus versi "${draft.name}"?`,
      confirmLabel: 'Hapus',
      danger: true,
    });
    if (!ok) return;
    await api.delete(`/scheduler/drafts/${draft.id}`);
    loadDrafts();
  };

  return (
    <div style={{ border: '1px solid #e2e8f0', borderRadius: 12, padding: 14, background: '#f8fafc', marginTop: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <History size={18} style={{ color: '#4f46e5' }} />
          <div>
            <div style={{ fontWeight: 700, fontSize: 14, color: '#0f172a' }}>Draft &amp; Riwayat Versi Jadwal</div>
            <div style={{ fontSize: 12, color: '#64748b' }}>Simpan beberapa versi hasil generate dan bandingkan skornya sebelum Finalize</div>
          </div>
        </div>
        {currentRows?.length > 0 && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Nama draft (opsional)"
              style={{ fontSize: 12, padding: '6px 10px', width: 190 }}
            />
            <button
              type="button"
              onClick={handleSaveDraft}
              disabled={saving}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '6px 12px',
                borderRadius: 8,
                border: '1px solid #4f46e5',
                background: '#e0e7ff',
                color: '#3730a3',
                fontWeight: 700,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              <Save size={14} /> {saving ? 'Menyimpan...' : 'Simpan Draft'}
            </button>
          </div>
        )}
      </div>

      {drafts.length === 0 ? (
        <div style={{ fontSize: 12, color: '#64748b', background: '#fff', padding: 10, borderRadius: 8, border: '1px dashed #cbd5e1' }}>
          Belum ada draft tersimpan.
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 8, maxHeight: 200, overflowY: 'auto' }}>
          {drafts.map((d) => (
            <div key={d.id} style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, padding: 10, fontSize: 12 }}>
              <div style={{ fontWeight: 700, color: '#0f172a', marginBottom: 4 }}>{d.name}</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', color: '#475569', marginBottom: 8 }}>
                <span style={{ background: '#dcfce7', color: '#166534', padding: '1px 7px', borderRadius: 999, fontWeight: 700 }}>
                  Skor {d.quality_score}
                </span>
                <span>{d.total_slots} slot</span>
                {d.unassigned_count > 0 && (
                  <span style={{ color: '#dc2626', fontWeight: 600 }}>{d.unassigned_count} kurang</span>
                )}
                {d.metrics?.totalGaps != null && (
                  <span>{d.metrics.totalGaps} gap</span>
                )}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  disabled={loadingId === d.id}
                  onClick={() => handleOpen(d)}
                  style={{ flex: 1, fontSize: 11, padding: '4px 8px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#f8fafc', color: '#1e293b', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4, fontWeight: 600 }}
                >
                  <FolderOpen size={12} /> {loadingId === d.id ? '...' : 'Muat'}
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(d)}
                  style={{ fontSize: 11, padding: '4px 8px', borderRadius: 6, border: 'none', background: '#fee2e2', color: '#dc2626', cursor: 'pointer' }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
