import { useEffect, useState } from 'react';
import { Building2, Plus, Trash2, Edit3, Check, X } from 'lucide-react';
import api from '../../api';
import { toast } from '../../utils/toast';
import { showConfirm } from '../../utils/confirm';

export default function SchedulerRoomsPanel({ subjects = [] }) {
  const [rooms, setRooms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null); // null | { id?, name, code, room_type, capacity, notes, subjectIds }
  const [saving, setSaving] = useState(false);

  const loadRooms = () => {
    setLoading(true);
    api.get('/scheduler/rooms', { skipToast: true })
      .then((res) => setRooms(res.data || []))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadRooms();
  }, []);

  const subjectName = (sid) => subjects.find((s) => String(s.id) === String(sid))?.name || sid;

  const openNew = () => {
    setEditing({
      id: null,
      name: '',
      code: '',
      room_type: 'lab',
      capacity: 1,
      notes: '',
      subjectIds: [],
    });
  };

  const openEdit = (room) => {
    setEditing({
      id: room.id,
      name: room.name || '',
      code: room.code || '',
      room_type: room.room_type || 'khusus',
      capacity: Number(room.capacity) || 1,
      notes: room.notes || '',
      subjectIds: (room.subjectIds || []).map(String),
    });
  };

  const toggleSubject = (sid) => {
    const key = String(sid);
    setEditing((prev) => ({
      ...prev,
      subjectIds: prev.subjectIds.includes(key)
        ? prev.subjectIds.filter((x) => x !== key)
        : [...prev.subjectIds, key],
    }));
  };

  const handleSave = async () => {
    if (!editing?.name?.trim()) {
      toast.error('Nama ruangan wajib diisi.');
      return;
    }
    setSaving(true);
    try {
      if (editing.id) {
        await api.put(`/scheduler/rooms/${editing.id}`, editing);
      } else {
        await api.post('/scheduler/rooms', editing);
      }
      setEditing(null);
      loadRooms();
    } catch {
      /* interceptor */
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (room) => {
    const ok = await showConfirm({
      title: 'Hapus Ruangan',
      message: `Hapus ruangan/fasilitas "${room.name}"?`,
      confirmLabel: 'Hapus',
      danger: true,
    });
    if (!ok) return;
    await api.delete(`/scheduler/rooms/${room.id}`);
    loadRooms();
  };

  return (
    <div style={{ border: '1px solid #e2e8f0', borderRadius: 12, padding: 16, background: '#f8fafc' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Building2 size={20} style={{ color: '#0f766e' }} />
          <div>
            <div style={{ fontWeight: 700, fontSize: 15, color: '#0f172a' }}>Ruangan &amp; Fasilitas Khusus</div>
            <div style={{ fontSize: 12, color: '#64748b' }}>
              Cegah 2+ kelas berebut fasilitas yang sama (misal Lab Komputer, Lab IPA, Lapangan Penjas)
            </div>
          </div>
        </div>
        <button type="button" className="secondary" onClick={openNew} style={{ padding: '7px 12px', fontSize: 13 }}>
          <Plus size={15} /> Tambah Ruangan
        </button>
      </div>

      {editing && (
        <div style={{ background: '#fff', border: '1px solid #94a3b8', borderRadius: 10, padding: 14, marginBottom: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginBottom: 10 }}>
            <div>
              <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>Nama Ruangan / Fasilitas *</label>
              <input
                type="text"
                value={editing.name}
                onChange={(e) => setEditing((p) => ({ ...p, name: e.target.value }))}
                placeholder="Misal: Lapangan Olahraga"
                style={{ width: '100%' }}
              />
            </div>
            <div>
              <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>Kode</label>
              <input
                type="text"
                value={editing.code}
                onChange={(e) => setEditing((p) => ({ ...p, code: e.target.value }))}
                placeholder="LAP-1"
                style={{ width: '100%' }}
              />
            </div>
            <div>
              <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>Jenis</label>
              <select
                value={editing.room_type}
                onChange={(e) => setEditing((p) => ({ ...p, room_type: e.target.value }))}
                style={{ width: '100%' }}
              >
                <option value="lab">Laboratorium</option>
                <option value="lapangan">Lapangan / Olahraga</option>
                <option value="ibadah">Masjid / Mushola</option>
                <option value="aula">Aula / Serbaguna</option>
                <option value="khusus">Ruang Khusus Lain</option>
              </select>
            </div>
            <div>
              <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>Kapasitas Kelas Bersamaan</label>
              <input
                type="number"
                min={1}
                max={20}
                value={editing.capacity}
                onChange={(e) => setEditing((p) => ({ ...p, capacity: Number(e.target.value) || 1 }))}
                style={{ width: '100%' }}
              />
            </div>
          </div>

          <div style={{ marginBottom: 10 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#475569', marginBottom: 6 }}>
              Mapel yang Menggunakan Ruangan Ini ({editing.subjectIds.length} dipilih):
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 150, overflowY: 'auto', padding: 8, background: '#f8fafc', borderRadius: 8, border: '1px solid #e2e8f0' }}>
              {subjects.map((s) => {
                const active = editing.subjectIds.includes(String(s.id));
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => toggleSubject(s.id)}
                    style={{
                      fontSize: 11,
                      padding: '4px 9px',
                      borderRadius: 999,
                      border: `1px solid ${active ? '#0f766e' : '#cbd5e1'}`,
                      background: active ? '#ccfbf1' : '#fff',
                      color: active ? '#115e59' : '#475569',
                      fontWeight: active ? 700 : 500,
                      cursor: 'pointer',
                    }}
                  >
                    {s.name}
                  </button>
                );
              })}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" onClick={() => setEditing(null)} style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', color: '#1e293b', fontWeight: 600, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <X size={14} /> Batal
            </button>
            <button type="button" className="secondary" disabled={saving} onClick={handleSave} style={{ padding: '6px 12px' }}>
              <Check size={14} /> {saving ? 'Menyimpan...' : 'Simpan Ruangan'}
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div style={{ fontSize: 13, color: '#64748b' }}>Memuat ruangan...</div>
      ) : rooms.length === 0 ? (
        <div style={{ fontSize: 13, color: '#64748b', background: '#fff', padding: 14, borderRadius: 8, border: '1px dashed #cbd5e1' }}>
          Belum ada ruangan khusus. Contoh: tambahkan <strong>Lapangan Olahraga</strong> (kapasitas 2) untuk mapel <em>Penjas</em>, atau <strong>Lab Komputer</strong> (kapasitas 1) untuk <em>Informatika</em>.
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 10 }}>
          {rooms.map((r) => (
            <div key={r.id} style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13, color: '#0f172a' }}>{r.name}</div>
                  <div style={{ fontSize: 11, color: '#64748b' }}>
                    {r.code ? `${r.code} • ` : ''}Kapasitas: <strong>{r.capacity}</strong> kelas bersamaan
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button type="button" onClick={() => openEdit(r)} title="Edit" style={{ background: '#f1f5f9', color: '#1e293b', border: '1px solid #cbd5e1', borderRadius: 6, padding: 5, cursor: 'pointer' }}>
                    <Edit3 size={13} />
                  </button>
                  <button type="button" onClick={() => handleDelete(r)} title="Hapus" style={{ background: '#fee2e2', color: '#dc2626', border: 'none', borderRadius: 6, padding: 5, cursor: 'pointer' }}>
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
              <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {(r.subjectIds || []).length === 0 ? (
                  <span style={{ fontSize: 11, color: '#94a3b8' }}>Belum ada mapel terkait</span>
                ) : (
                  r.subjectIds.map((sid) => (
                    <span key={sid} style={{ fontSize: 10, padding: '2px 7px', borderRadius: 999, background: '#e0f2fe', color: '#0369a1', fontWeight: 600 }}>
                      {subjectName(sid)}
                    </span>
                  ))
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
