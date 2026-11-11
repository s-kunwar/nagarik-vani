import React, { useMemo, useState } from 'react';
import { AlertTriangle, BarChart3, CheckCircle2, ClipboardList, MapPin, ShieldCheck } from 'lucide-react';
import type { Suggestion, SuggestionStatus, UserRole } from '../types';

interface WorkerProfileProps {
  suggestions: Suggestion[];
  userRole: UserRole;
  wardId: string;
  onStatusUpdate: (id: string, status: SuggestionStatus, updates?: Partial<Suggestion>) => Promise<void>;
  onOpenSuggestion: (suggestion: Suggestion) => void;
}

function readImage(file?: File): Promise<string> {
  if (!file) return Promise.resolve('');
  if (!file.type.startsWith('image/') || file.size > 2 * 1024 * 1024) {
    return Promise.reject(new Error('Choose an image up to 2 MB.'));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.readAsDataURL(file);
  });
}

export const WorkerProfile: React.FC<WorkerProfileProps> = ({ suggestions, userRole, wardId, onStatusUpdate, onOpenSuggestion }) => {
  const [proof, setProof] = useState<Record<string, { before: string; after: string; notes: string }>>({});
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const role = String(userRole).toUpperCase();
  const scoped = useMemo(() => role === 'SUPER_ADMIN' ? suggestions : suggestions.filter((item) => item.ward_id === wardId), [role, suggestions, wardId]);
  const highPriority = scoped.filter((item) => item.priority === 'HIGH_PRIORITY' || item.upvote_count >= 25);
  const resolved = scoped.filter((item) => item.status === 'CLOSED' || item.status === 'RESOLVED_PENDING_CONFIRMATION').length;
  const resolutionRate = scoped.length ? Math.round((resolved / scoped.length) * 100) : 0;
  const categories = ['ROADS', 'WASTE', 'STREETLIGHTS', 'WATER_SUPPLY'] as const;
  const trending = categories.map((category) => ({
    category,
    count: scoped.filter((item) => item.category === category).length,
    votes: scoped.filter((item) => item.category === category).reduce((total, item) => total + item.upvote_count, 0),
  }));
  const viewTitle = role === 'SUPER_ADMIN'
    ? 'Cross-ward escalation command'
    : role === 'DEPARTMENT_HEAD'
      ? 'Department resolution queue'
      : role === 'WARD_COUNCILLOR'
        ? 'Ward analytics & citizen feedback'
        : 'My ward civic dashboard';

  const changeProof = async (id: string, key: 'before' | 'after', file?: File) => {
    try {
      const value = await readImage(file);
      setProof((current) => {
        const existing = current[id] || { before: '', after: '', notes: '' };
        return { ...current, [id]: { ...existing, [key]: value } };
      });
      setError('');
    } catch (imageError) {
      setError(imageError instanceof Error ? imageError.message : 'Invalid image.');
    }
  };

  const applyStatus = async (item: Suggestion, status: SuggestionStatus) => {
    setBusyId(item.id);
    setError('');
    const resolution = proof[item.id];
    try {
      const updates: Partial<Suggestion> = status === 'RESOLVED_PENDING_CONFIRMATION'
        ? {
          officer_notes: resolution?.notes || '',
          before_image_url: resolution?.before || '',
          after_image_url: resolution?.after || '',
          completion_timestamp: new Date().toISOString(),
          resolved_by_officer_id: `${role.toLowerCase()}-demo`,
        }
        : {};
      await onStatusUpdate(item.id, status, updates);
    } catch (statusError) {
      setError(statusError instanceof Error ? statusError.message : 'Could not update ticket status.');
    } finally {
      setBusyId('');
    }
  };

  const updateNotes = (id: string, notes: string) => {
    setProof((current) => {
      const existing = current[id] || { before: '', after: '', notes: '' };
      return { ...current, [id]: { ...existing, notes } };
    });
  };

  const actionable = role === 'SUPER_ADMIN' ? highPriority : scoped.filter((item) => item.status !== 'CLOSED' && item.status !== 'REJECTED');

  return (
    <section className="comic-card p-4 sm:p-6 mb-6 overflow-hidden bg-[#fffdfa]">
      <div className="roof-scallops-pink -mx-4 sm:-mx-6 -mt-4 sm:-mt-6 mb-4" />
      <header className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b-2 border-[#232b28]/15 pb-3.5 mb-5">
        <div>
          <div className="flex items-center gap-2 mb-1.5 flex-wrap">
            <span className="bg-[#1b4332] text-white text-xs font-black px-2.5 py-1 rounded-lg flex items-center gap-1.5"><ShieldCheck className="w-3.5 h-3.5 text-[#c29437]" />ROLE-BASED MUNICIPAL DASHBOARD</span>
            <span className="rubber-stamp-verified text-[11px]">{role.replace(/_/g, ' ')}</span>
          </div>
          <h2 className="text-xl sm:text-2xl font-black text-[#19231f]">{viewTitle}</h2>
          <p className="text-xs sm:text-sm text-[#3d4a44] mt-1 font-bold">{role === 'SUPER_ADMIN' ? 'All wards · urgent tickets prioritized by community support' : `Ward ${wardId} · reports, progress and citizen feedback`}</p>
        </div>
        <div className="flex items-center gap-2 text-xs font-black text-[#1b4332] bg-[#d8f1e9] px-3.5 py-2 rounded-xl border-2 border-[#232b28]">
          <MapPin className="w-4 h-4" />{scoped.length} total tickets
        </div>
      </header>

      {error && <div role="alert" className="mb-3 p-2.5 bg-red-50 text-red-800 border border-red-400 rounded-xl text-xs font-bold">{error}</div>}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
        <div className="comic-inset rounded-xl p-3.5 bg-white"><span className="text-[10px] font-black text-[#55694a] block uppercase">Open proposals</span><strong className="text-2xl font-mono">{scoped.filter((item) => !['CLOSED', 'REJECTED'].includes(item.status)).length}</strong></div>
        <div className="comic-inset rounded-xl p-3.5 bg-[#fff7ed]"><span className="text-[10px] font-black text-[#9a3412] block uppercase">SLA resolution</span><strong className="text-2xl font-mono text-[#9a3412]">{resolutionRate}%</strong></div>
        <div className="comic-inset rounded-xl p-3.5 bg-[#fef2f2]"><span className="text-[10px] font-black text-[#991b1b] block uppercase">High priority</span><strong className="text-2xl font-mono text-[#991b1b]">{highPriority.length}</strong></div>
        <div className="comic-inset rounded-xl p-3.5 bg-[#eff6ff]"><span className="text-[10px] font-black text-[#1d4ed8] block uppercase">Citizen support</span><strong className="text-2xl font-mono text-[#1d4ed8]">{scoped.reduce((total, item) => total + item.upvote_count, 0)}</strong></div>
      </div>

      {(role === 'WARD_COUNCILLOR' || role === 'SUPER_ADMIN') && <div className="mb-5 p-3.5 bg-white border-2 border-[#232b28]/15 rounded-xl">
        <h3 className="text-sm font-black flex items-center gap-2 mb-3"><BarChart3 className="w-4 h-4 text-[#1e7587]" />Upvote trends &amp; citizen feedback</h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {trending.map((item) => <div key={item.category} className="p-2.5 rounded-lg bg-[#f4f8f6] border border-[#1b4332]/20"><div className="text-[10px] uppercase font-black text-[#55694a]">{item.category.replace(/_/g, ' ')}</div><div className="text-sm font-black">{item.count} reports · ▲ {item.votes}</div></div>)}
        </div>
        <p className="mt-3 text-xs font-semibold text-[#55694a]">Citizen feedback is represented by report descriptions, upvote totals and confirmation status.</p>
      </div>}

      <div className="space-y-3">
        <h3 className="text-sm font-black flex items-center gap-2"><ClipboardList className="w-4 h-4 text-[#1e7587]" />{role === 'SUPER_ADMIN' ? 'Escalated tickets across all wards' : role === 'DEPARTMENT_HEAD' ? 'Active resolution work' : 'Ward issue queue'}</h3>
        {actionable.length === 0 ? <p className="p-5 text-center bg-white rounded-xl border border-[#232b28]/15 text-sm font-bold text-[#55694a]">No tickets require action right now.</p> : actionable.map((item) => (
          <article key={item.id} className={`p-3.5 sm:p-4 bg-white border-2 rounded-xl ${item.priority === 'HIGH_PRIORITY' || item.upvote_count >= 25 ? 'border-[#dc2626]/60' : 'border-[#232b28]/15'}`}>
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
              <button type="button" onClick={() => onOpenSuggestion(item)} className="text-left min-w-0">
                <span className="text-[10px] font-mono font-black text-[#1e7587]">{item.id} · {item.ward_id}</span>
                <span className="block font-black text-sm mt-0.5">{item.title}</span>
                <span className="block text-xs text-[#55694a] mt-1">{item.category.replace(/_/g, ' ')} · ▲ {item.upvote_count} · {item.status.replace(/_/g, ' ')}</span>
              </button>
              {(item.priority === 'HIGH_PRIORITY' || item.upvote_count >= 25) && <span className="self-start px-2 py-1 rounded-full bg-red-100 text-red-800 text-[10px] font-black flex gap-1 items-center"><AlertTriangle className="w-3 h-3" />HIGH PRIORITY</span>}
            </div>

            {role === 'WARD_COUNCILLOR' && item.status === 'SUBMITTED' && <button type="button" disabled={busyId === item.id} onClick={() => void applyStatus(item, 'UNDER_REVIEW')} className="mt-3 comic-btn-cream px-3 py-1.5 text-xs font-black disabled:opacity-60">Move to review</button>}

            {role === 'DEPARTMENT_HEAD' && <div className="mt-3 space-y-2 border-t border-dashed border-[#232b28]/20 pt-3">
              <div className="flex flex-wrap gap-2">
                <label className="civic-btn-secondary px-2.5 py-1.5 text-[10px] font-black cursor-pointer">Before photo<input type="file" accept="image/*" className="sr-only" onChange={(event) => void changeProof(item.id, 'before', event.target.files?.[0])} /></label>
                <label className="civic-btn-secondary px-2.5 py-1.5 text-[10px] font-black cursor-pointer">After photo<input type="file" accept="image/*" className="sr-only" onChange={(event) => void changeProof(item.id, 'after', event.target.files?.[0])} /></label>
                {(proof[item.id]?.before || proof[item.id]?.after) && <span className="self-center text-[10px] font-bold text-[#15803d]">Evidence attached</span>}
              </div>
              <textarea rows={2} maxLength={1000} value={proof[item.id]?.notes || ''} onChange={(event) => updateNotes(item.id, event.target.value)} placeholder="Officer resolution notes" className="w-full p-2 border-2 border-[#232b28]/30 rounded-lg text-xs" />
              <div className="flex flex-wrap gap-2">
                {item.status !== 'IN_PROGRESS' && item.status !== 'RESOLVED_PENDING_CONFIRMATION' && <button type="button" disabled={busyId === item.id} onClick={() => void applyStatus(item, 'IN_PROGRESS')} className="comic-btn-cream px-3 py-1.5 text-xs font-black">Mark in progress</button>}
                {item.status !== 'RESOLVED_PENDING_CONFIRMATION' && <button type="button" disabled={busyId === item.id} onClick={() => void applyStatus(item, 'RESOLVED_PENDING_CONFIRMATION')} className="civic-btn-primary px-3 py-1.5 text-xs font-black disabled:opacity-60">{busyId === item.id ? 'Saving…' : 'Submit for citizen confirmation'}</button>}
              </div>
            </div>}

            {role === 'SUPER_ADMIN' && <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" disabled={busyId === item.id} onClick={() => void applyStatus(item, 'IN_PROGRESS')} className="comic-btn-cream px-3 py-1.5 text-xs font-black">Override: in progress</button>
              <button type="button" disabled={busyId === item.id} onClick={() => void applyStatus(item, 'REJECTED')} className="comic-btn-pink px-3 py-1.5 text-xs font-black">Reject ticket</button>
            </div>}
          </article>
        ))}
      </div>
    </section>
  );
};
