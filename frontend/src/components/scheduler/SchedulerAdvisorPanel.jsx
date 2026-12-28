import { useState } from 'react';
import { Stethoscope, CheckCircle2, AlertTriangle, XCircle } from 'lucide-react';
import api from '../../api';
import { toast } from '../../utils/toast';

export default function SchedulerAdvisorPanel({ days, hoursByDay, slotsByTingkat }) {
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState(null);

  const runDiagnose = async () => {
    setLoading(true);
    try {
      const res = await api.post('/scheduler/diagnose', { days, hoursByDay, slotsByTingkat }, { skipToast: true });
      setReport(res.data);
      if (res.data?.ok) {
        toast.success('Uji kelayakan selesai: tidak ditemukan error kritis.');
      } else {
        toast.warn(`Ditemukan ${res.data?.summary?.errors || 0} masalah kritis.`);
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Gagal menjalankan diagnostik jadwal.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ border: '1px solid #cbd5e1', borderRadius: 12, padding: 14, background: '#f8fafc', marginBottom: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Stethoscope size={19} style={{ color: '#2563eb' }} />
          <div>
            <div style={{ fontWeight: 700, fontSize: 14, color: '#0f172a' }}>Advisor / Uji Kelayakan (seperti &quot;Test&quot; di aSc)</div>
            <div style={{ fontSize: 12, color: '#64748b' }}>
              Deteksi kelebihan beban kelas, mapel tanpa guru, kapasitas ruangan kurang, atau bentrok kunci slot sebelum generate
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={runDiagnose}
          disabled={loading}
          style={{
            padding: '7px 14px',
            borderRadius: 8,
            border: '1px solid #2563eb',
            background: '#dbeafe',
            color: '#1d4ed8',
            fontWeight: 700,
            fontSize: 13,
            cursor: loading ? 'default' : 'pointer',
          }}
        >
          {loading ? 'Memeriksa...' : 'Jalankan Test Kelayakan'}
        </button>
      </div>

      {report && (
        <div style={{ marginTop: 12 }}>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 10, fontSize: 12 }}>
            <span style={{ padding: '4px 10px', borderRadius: 999, background: report.summary.errors ? '#fee2e2' : '#dcfce7', color: report.summary.errors ? '#991b1b' : '#166534', fontWeight: 700 }}>
              Error: {report.summary.errors}
            </span>
            <span style={{ padding: '4px 10px', borderRadius: 999, background: report.summary.warnings ? '#fef3c7' : '#f1f5f9', color: report.summary.warnings ? '#92400e' : '#475569', fontWeight: 700 }}>
              Peringatan: {report.summary.warnings}
            </span>
            <span style={{ padding: '4px 10px', borderRadius: 999, background: '#fff', border: '1px solid #e2e8f0', color: '#334155' }}>
              Total Beban: <strong>{report.summary.totalDemandHours} JP</strong>
            </span>
            <span style={{ padding: '4px 10px', borderRadius: 999, background: '#fff', border: '1px solid #e2e8f0', color: '#334155' }}>
              Terkunci: <strong>{report.summary.totalLockedSlots} slot</strong>
            </span>
            <span style={{ padding: '4px 10px', borderRadius: 999, background: '#fff', border: '1px solid #e2e8f0', color: '#334155' }}>
              Ruangan Khusus: <strong>{report.summary.totalRooms}</strong>
            </span>
          </div>

          {report.issues.length === 0 ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#dcfce7', color: '#166534', padding: '10px 12px', borderRadius: 8, fontSize: 13, fontWeight: 600 }}>
              <CheckCircle2 size={18} /> Semua aturan dan kapasitas sehat! Siap di-generate.
            </div>
          ) : (
            <div style={{ display: 'grid', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
              {report.issues.map((issue, idx) => {
                const isErr = issue.severity === 'error';
                return (
                  <div
                    key={idx}
                    style={{
                      display: 'flex',
                      gap: 8,
                      alignItems: 'flex-start',
                      padding: '8px 10px',
                      borderRadius: 8,
                      background: isErr ? '#fef2f2' : '#fffbeb',
                      border: `1px solid ${isErr ? '#fecaca' : '#fde68a'}`,
                      fontSize: 12,
                    }}
                  >
                    {isErr ? (
                      <XCircle size={16} style={{ color: '#dc2626', flexShrink: 0, marginTop: 1 }} />
                    ) : (
                      <AlertTriangle size={16} style={{ color: '#d97706', flexShrink: 0, marginTop: 1 }} />
                    )}
                    <div>
                      <div style={{ fontWeight: 700, color: isErr ? '#991b1b' : '#92400e' }}>
                        [{issue.category}] {issue.title}
                      </div>
                      <div style={{ color: isErr ? '#7f1d1d' : '#78350f' }}>{issue.detail}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
