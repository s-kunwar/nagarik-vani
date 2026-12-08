import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Copy, MapPin, Printer, ShieldCheck, X } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import type { Suggestion } from '../types';
import { loadComplaintTimeline } from '../services/civicApi';
import { submitComplaintFeedback } from '../services/departmentApi';

interface DigitalReceiptModalProps {
  suggestion: Suggestion | null;
  onClose: () => void;
  canConfirmResolution?: boolean;
  onConfirmResolution?: (id: string) => Promise<void>;
  onRejectResolution?: (id: string) => Promise<void>;
  onFeedbackSubmitted?: (suggestion: Suggestion) => void;
}

const formatDate = (value?: string) => value
  ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
  : 'Pending';

export const DigitalReceiptModal: React.FC<DigitalReceiptModalProps> = ({
  suggestion,
  onClose,
  canConfirmResolution = false,
  onConfirmResolution,
  onRejectResolution,
  onFeedbackSubmitted,
}) => {
  const [signature, setSignature] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [timeline, setTimeline] = useState<Awaited<ReturnType<typeof loadComplaintTimeline>> | null>(null);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [resolutionQuality, setResolutionQuality] = useState(5);
  const [timeliness, setTimeliness] = useState(5);
  const [communication, setCommunication] = useState(5);
  const [overallSatisfaction, setOverallSatisfaction] = useState(5);
  const [genuinelyResolved, setGenuinelyResolved] = useState(true);
  const [writtenFeedback, setWrittenFeedback] = useState('');

  useEffect(() => {
    if (!suggestion) {
      setTimeline(null);
      return;
    }
    let active = true;
    setTimelineLoading(true);
    void loadComplaintTimeline(suggestion.id)
      .then((value) => { if (active) setTimeline(value); })
      .catch((timelineError) => { if (active) setError(timelineError instanceof Error ? timelineError.message : 'Could not load complaint timeline.'); })
      .finally(() => { if (active) setTimelineLoading(false); });
    return () => { active = false; };
  }, [suggestion?.id]);

  useEffect(() => {
    let active = true;
    if (!suggestion) {
      setSignature('');
      return;
    }
    if (suggestion.digital_signature_hash) {
      setSignature(suggestion.digital_signature_hash);
      return;
    }
    const canonical = JSON.stringify({
      id: suggestion.id,
      category: suggestion.category,
      status: suggestion.status,
      ward: suggestion.ward_id,
      completed: suggestion.completion_timestamp || '',
    });
    if (globalThis.crypto?.subtle) {
      globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical))
        .then((buffer) => {
          if (active) setSignature(Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join(''));
        })
        .catch((digestError) => {
          console.error('[ResolutionCertificate] SHA-256 calculation failed:', digestError);
          if (active) setError('Could not generate the local SHA-256 verification stamp.');
        });
    } else {
      setError('This browser does not support SHA-256 verification stamps.');
    }
    return () => { active = false; };
  }, [suggestion]);

  if (!suggestion) return null;

  const confirm = async () => {
    if (!onConfirmResolution) return;
    setBusy(true);
    setError('');
    try {
      await onConfirmResolution(suggestion.id);
    } catch (confirmError) {
      setError(confirmError instanceof Error ? confirmError.message : 'Could not confirm resolution.');
    } finally {
      setBusy(false);
    }
  };

  const rejectResolution = async () => {
    if (!onRejectResolution) return;
    setBusy(true);
    setError('');
    try {
      await onRejectResolution(suggestion.id);
    } catch (rejectError) {
      setError(rejectError instanceof Error ? rejectError.message : 'Could not reopen the complaint.');
    } finally {
      setBusy(false);
    }
  };

  const submitFeedback = async () => {
    if (!suggestion) return;
    setBusy(true);
    setError('');
    try {
      const result = await submitComplaintFeedback(suggestion.id, {
        resolution_quality: resolutionQuality,
        timeliness,
        communication,
        overall_satisfaction: overallSatisfaction,
        genuinely_resolved: genuinelyResolved,
        written_feedback: writtenFeedback,
      });
      onFeedbackSubmitted?.(result.suggestion);
    } catch (feedbackError) {
      setError(feedbackError instanceof Error ? feedbackError.message : 'Could not submit feedback.');
    } finally {
      setBusy(false);
    }
  };

  const copyDetails = async () => {
    const details = [
      'NAGARIK VANI — OFFICIAL MUNICIPAL RESOLUTION CERTIFICATE',
      `Ticket: ${suggestion.id}`,
      `Title: ${suggestion.title}`,
      `Category: ${suggestion.category}`,
      `Ward: ${suggestion.ward_id}`,
      `Status: ${suggestion.status}`,
      `Submitted: ${formatDate(suggestion.created_at)}`,
      `Completed: ${formatDate(suggestion.completion_timestamp)}`,
      `Officer notes: ${suggestion.officer_notes || 'No resolution notes recorded.'}`,
      `SHA-256: ${signature || 'Calculating'}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(details);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch (copyError) {
      setError(copyError instanceof Error ? copyError.message : 'Clipboard access was denied.');
    }
  };

  const qrPayload = JSON.stringify({
    ticket: suggestion.id,
    status: suggestion.status,
    ward: suggestion.ward_id,
    signature,
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-[#1c2421]/75 backdrop-blur-xs overflow-y-auto font-sans">
      <article className="vellum-sheet max-w-2xl w-full p-5 sm:p-6 relative text-[#19231f] my-auto animate-in fade-in zoom-in-95 duration-150 shadow-2xl rounded-2xl max-h-[92vh] overflow-y-auto">
        <button type="button" onClick={onClose} className="absolute top-4 right-4 p-2 rounded-xl hover:bg-[#f4ede0] text-[#19231f] border-2 border-[#1c2421]" aria-label="Close certificate"><X className="w-5 h-5" /></button>
        <header className="pb-3 mb-4 border-b-2 border-[#1c2421]/20 pr-12">
          <div className="flex items-center gap-2 flex-wrap mb-2">
            <span className="bg-[#1b4332] text-white px-3 py-1 rounded-lg text-xs font-black uppercase tracking-wider flex items-center gap-1.5"><ShieldCheck className="w-4 h-4 text-[#c29437]" />Official Municipal Resolution Certificate</span>
            <span className="rubber-stamp-verified text-xs">{suggestion.status.replace(/_/g, ' ')}</span>
          </div>
          <h2 className="text-xl sm:text-2xl font-black tracking-tight">{suggestion.title}</h2>
          <p className="text-xs sm:text-sm text-[#3d4a44] font-bold mt-1">{suggestion.id} · {suggestion.ward_id} · {suggestion.category.replace(/_/g, ' ')}</p>
        </header>

        {error && <div role="alert" className="mb-3 p-2.5 bg-red-50 text-red-800 border border-red-400 rounded-xl text-xs font-bold flex gap-2"><AlertCircle className="w-4 h-4 shrink-0" />{error}</div>}

        <section className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
          <div className="sm:col-span-2 space-y-3">
            <div className="p-3 bg-white border border-[#1c2421]/20 rounded-xl">
              <h3 className="text-xs font-black uppercase text-[#1b4332] mb-1">Proposal details</h3>
              <p className="text-sm">{suggestion.description}</p>
              <p className="mt-2 text-xs font-bold text-[#55694a] flex items-center gap-1"><MapPin className="w-3.5 h-3.5" />{suggestion.address_text}</p>
            </div>
            <div className="p-3 bg-white border border-[#1c2421]/20 rounded-xl">
              <div className="flex items-center justify-between gap-2 mb-2">
                <h3 className="text-xs font-black uppercase text-[#1b4332]">SLA accountability</h3>
                {timeline?.complaint.sla && <span className={`text-[10px] font-black px-2 py-1 rounded-full ${
                  timeline.complaint.sla.state === 'RESOLVED' ? 'bg-[#dbeafe] text-[#1d4ed8]'
                    : timeline.complaint.sla.state === 'OVERDUE' ? 'bg-red-100 text-red-800'
                    : timeline.complaint.sla.state === 'APPROACHING' ? 'bg-yellow-100 text-yellow-800'
                    : timeline.complaint.sla.state === 'PAUSED' ? 'bg-gray-200 text-gray-700'
                    : 'bg-green-100 text-green-800'
                }`}>{timeline.complaint.sla.state.replace(/_/g, ' ')}</span>}
              </div>
              {timelineLoading && <p className="text-xs text-[#55694a]">Loading accountability details…</p>}
              {timeline?.complaint.sla && (
                <>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <p><b>Submitted:</b><br />{formatDate(timeline.complaint.submittedAt)}</p>
                    <p><b>Department:</b><br />{timeline.complaint.department || 'Not assigned'}</p>
                    <p><b>Original deadline:</b><br />{formatDate(timeline.complaint.originalDeadline)}</p>
                    <p><b>Approved deadline:</b><br />{formatDate(timeline.complaint.currentDeadline)}</p>
                  </div>
                  <div className="mt-3">
                    <div className="flex justify-between text-[10px] font-black uppercase mb-1">
                      <span>SLA consumed</span><span>{Math.round(timeline.complaint.sla.percentConsumed)}%</span>
                    </div>
                    <div className="h-2 rounded-full bg-[#e5e7eb] overflow-hidden">
                      <div
                        className={`h-full ${timeline.complaint.sla.state === 'OVERDUE' ? 'bg-red-600' : timeline.complaint.sla.state === 'APPROACHING' ? 'bg-yellow-500' : 'bg-green-600'}`}
                        style={{ width: `${Math.min(100, timeline.complaint.sla.percentConsumed)}%` }}
                      />
                    </div>
                    <p className="mt-2 text-xs font-bold text-[#55694a]">
                      {timeline.complaint.sla.remainingHours >= 0
                        ? `${Math.ceil(timeline.complaint.sla.remainingHours)} hours remaining`
                        : `Deadline passed by ${Math.ceil(Math.abs(timeline.complaint.sla.remainingHours))} hours`}
                    </p>
                  </div>
                </>
              )}
            </div>
            <div className="p-3 bg-white border border-[#1c2421]/20 rounded-xl">
              <h3 className="text-xs font-black uppercase text-[#1b4332] mb-2">Ticket timeline</h3>
              <ol className="space-y-2 text-xs">
                <li className="flex gap-2"><CheckCircle2 className="w-4 h-4 text-[#1b8a52]" /><span><b>Submitted</b> · {formatDate(suggestion.created_at)}</span></li>
                {['UNDER_REVIEW', 'IN_PROGRESS', 'RESOLVED_PENDING_CONFIRMATION', 'CLOSED'].includes(suggestion.status) && <li className="flex gap-2"><CheckCircle2 className="w-4 h-4 text-[#1e7587]" /><span><b>Ward review</b> · Status: {suggestion.status.replace(/_/g, ' ')}</span></li>}
                {suggestion.completion_timestamp && <li className="flex gap-2"><CheckCircle2 className="w-4 h-4 text-[#d97706]" /><span><b>Resolution submitted</b> · {formatDate(suggestion.completion_timestamp)}</span></li>}
                {suggestion.status === 'CLOSED' && <li className="flex gap-2"><CheckCircle2 className="w-4 h-4 text-[#16a34a]" /><span><b>Citizen confirmed and closed</b> · {formatDate(suggestion.updated_at)}</span></li>}
                {timeline?.timeline.map((event) => (
                  <li key={event.id} className="flex gap-2 border-t border-[#1c2421]/10 pt-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0 text-[#1e7587]" />
                    <span><b>{event.event_type.replace(/_/g, ' ')}</b> · {formatDate(event.timestamp)}<br />{event.public_description}</span>
                  </li>
                ))}
              </ol>
            </div>
            <div className="p-3 bg-white border border-[#1c2421]/20 rounded-xl">
              <h3 className="text-xs font-black uppercase text-[#1b4332] mb-1">Ward Officer Resolution Notes</h3>
              <p className="text-sm">{suggestion.officer_notes || 'No officer resolution notes have been added.'}</p>
            </div>
            {canConfirmResolution && ['CLOSED', 'RESOLVED_PENDING_CONFIRMATION'].includes(suggestion.status) && (
              <div className="p-3 bg-[#eff6f0] border border-[#1b4332]/30 rounded-xl">
                <h3 className="text-xs font-black uppercase text-[#1b4332] mb-2">Citizen resolution feedback</h3>
                <div className="grid grid-cols-2 gap-2">
                  {([
                    ['Resolution quality', resolutionQuality, setResolutionQuality],
                    ['Timeliness', timeliness, setTimeliness],
                    ['Communication', communication, setCommunication],
                    ['Overall satisfaction', overallSatisfaction, setOverallSatisfaction],
                  ] as [string, number, React.Dispatch<React.SetStateAction<number>>][]).map(([label, value, setter]) => (
                    <label key={String(label)} className="text-[10px] font-black text-[#55694a]">
                      {label}
                      <select value={Number(value)} onChange={(event) => (setter as React.Dispatch<React.SetStateAction<number>>)(Number(event.target.value))} className="mt-1 block w-full p-2 border border-[#232b28]/30 rounded-lg bg-white text-xs">
                        {[1, 2, 3, 4, 5].map((rating) => <option key={rating} value={rating}>{rating} / 5</option>)}
                      </select>
                    </label>
                  ))}
                </div>
                <label className="mt-2 flex items-center gap-2 text-xs font-bold">
                  <input type="checkbox" checked={genuinelyResolved} onChange={(event) => setGenuinelyResolved(event.target.checked)} />
                  This issue is genuinely resolved
                </label>
                <textarea value={writtenFeedback} onChange={(event) => setWrittenFeedback(event.target.value)} maxLength={2000} rows={2} placeholder="Optional feedback" className="mt-2 w-full p-2 border border-[#232b28]/30 rounded-lg text-xs" />
                <button type="button" onClick={() => void submitFeedback()} disabled={busy} className="mt-2 civic-btn-primary px-3 py-2 text-xs font-black disabled:opacity-60">{busy ? 'Submitting…' : genuinelyResolved ? 'Submit feedback & confirm' : 'Submit feedback & reopen complaint'}</button>
              </div>
            )}
          </div>
          <div className="flex flex-col items-center justify-center p-3 bg-white border border-[#1c2421]/25 rounded-2xl text-center">
            <div className="p-2 bg-white border border-[#1c2421]/30 rounded-xl mb-2"><QRCodeSVG value={qrPayload} size={112} level="M" /></div>
            <span className="text-xs font-mono font-black text-[#1b4332]">TICKET VERIFICATION</span>
            <span className="text-[10px] text-[#55694a] font-bold mt-1">Scan to review ticket details</span>
          </div>
        </section>

        <section className="mb-4">
          <h3 className="text-xs font-black uppercase text-[#1b4332] mb-2">Resolution proof</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[
              { label: 'Before', url: suggestion.before_image_url },
              { label: 'After', url: suggestion.after_image_url },
            ].map(({ label, url }) => (
              <div key={label} className="min-h-28 bg-white border border-[#1c2421]/20 rounded-xl overflow-hidden">
                <div className="px-3 py-1.5 bg-[#f4ede0] text-[10px] font-black uppercase">{label} photo</div>
                {url ? <img src={url} alt={`${label} evidence for ${suggestion.id}`} className="w-full max-h-48 object-cover" /> : <p className="p-4 text-xs text-[#55694a]">No {label.toLowerCase()} photo attached.</p>}
              </div>
            ))}
          </div>
        </section>

        <div className="p-3 bg-[#f4ede0] rounded-xl mb-4">
          <div className="text-[10px] font-black uppercase text-[#1b4332]">SHA-256 cryptographic stamp</div>
          <code className="block mt-1 text-[10px] sm:text-xs break-all">{signature || 'Calculating verification digest…'}</code>
          {suggestion.resolved_by_officer_id && <div className="mt-2 text-[10px] font-bold text-[#55694a]">Officer: {suggestion.resolved_by_officer_id} · Upvotes: {suggestion.upvote_count}</div>}
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t-2 border-[#1c2421]/20">
          <button type="button" onClick={() => void copyDetails()} className="civic-btn-secondary px-3.5 py-2 text-xs font-black flex items-center gap-1.5"><Copy className="w-4 h-4" />{copied ? 'Copied' : 'Copy certificate'}</button>
          <div className="flex flex-wrap gap-2">
            {canConfirmResolution && suggestion.status === 'RESOLVED_PENDING_CONFIRMATION' && <button type="button" onClick={() => void confirm()} disabled={busy} className="civic-btn-primary px-4 py-2 text-xs font-black disabled:opacity-60">{busy ? 'Confirming…' : 'Confirm Resolution & Close Ticket'}</button>}
            {canConfirmResolution && suggestion.status === 'RESOLVED_PENDING_CONFIRMATION' && <button type="button" onClick={() => void rejectResolution()} disabled={busy || !onRejectResolution} className="civic-btn-secondary px-4 py-2 text-xs font-black disabled:opacity-60">Reject & Reopen</button>}
            <button type="button" onClick={() => window.print()} className="civic-btn-secondary px-3.5 py-2 text-xs font-black flex items-center gap-1.5"><Printer className="w-4 h-4" />Print</button>
            <button type="button" onClick={onClose} className="civic-btn-secondary px-4 py-2 text-xs font-black">Close</button>
          </div>
        </footer>
      </article>
    </div>
  );
};

export default DigitalReceiptModal;
