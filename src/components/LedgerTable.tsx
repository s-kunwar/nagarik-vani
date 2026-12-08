import React, { useMemo, useState } from 'react';
import { AlertCircle, ArrowUpDown, Download, FileText, MapPin, Search, ThumbsUp } from 'lucide-react';
import type { Suggestion } from '../types';
import { getCategoryLabel } from '../services/civicApi';

interface LedgerTableProps {
  suggestions: Suggestion[];
  onOpenSuggestion: (suggestion: Suggestion) => void;
  onUpvote: (id: string) => Promise<void>;
  userRole?: string;
}

const STATUS_STYLES: Record<Suggestion['status'], string> = {
  SUBMITTED: 'bg-[#fef9c3] text-[#854d0e] border-[#ca8a04]',
  UNDER_REVIEW: 'bg-[#fef9c3] text-[#854d0e] border-[#ca8a04]',
  IN_PROGRESS: 'bg-[#dbeafe] text-[#1d4ed8] border-[#2563eb]',
  RESOLVED_PENDING_CONFIRMATION: 'bg-[#ffedd5] text-[#9a3412] border-[#ea580c]',
  CLOSED: 'bg-[#dcfce7] text-[#166534] border-[#16a34a]',
  REJECTED: 'bg-[#f3f4f6] text-[#374151] border-[#6b7280]',
  REOPENED: 'bg-[#dbeafe] text-[#1d4ed8] border-[#2563eb]',
};

const STATUS_LABELS: Record<Suggestion['status'], string> = {
  SUBMITTED: 'SUBMITTED',
  UNDER_REVIEW: 'UNDER REVIEW',
  IN_PROGRESS: 'IN PROGRESS',
  RESOLVED_PENDING_CONFIRMATION: 'RESOLVED PENDING CONFIRMATION',
  CLOSED: 'CLOSED',
  REJECTED: 'REJECTED',
  REOPENED: 'REOPENED',
};

export const LedgerTable: React.FC<LedgerTableProps> = ({ suggestions, onOpenSuggestion, onUpvote, userRole = 'CITIZEN' }) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [sortByVotes, setSortByVotes] = useState(true);
  const [optimisticVotes, setOptimisticVotes] = useState<Record<string, number>>({});
  const [votingIds, setVotingIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');

  const rows = useMemo(() => suggestions
    .filter((item) => `${item.id} ${item.title} ${item.address_text} ${item.ward_id} ${item.category}`.toLowerCase().includes(searchTerm.toLowerCase()))
    .sort((a, b) => sortByVotes
      ? (b.upvote_count - a.upvote_count) || new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      : new Date(b.created_at).getTime() - new Date(a.created_at).getTime()), [suggestions, searchTerm, sortByVotes]);

  const exportCSV = () => {
    const headers = ['Ticket ID', 'Category', 'Title', 'Location', 'Upvotes', 'Status', 'Ward', 'Priority'];
    const content = [
      headers.join(','),
      ...rows.map((item) => [
        item.id,
        item.category,
        `"${item.title.replace(/"/g, '""')}"`,
        `"${item.address_text.replace(/"/g, '""')}"`,
        item.upvote_count,
        item.status,
        item.ward_id,
        item.priority,
      ].join(',')),
    ].join('\n');
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8;' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `nagarik-vani-tickets-${Date.now()}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const vote = async (item: Suggestion) => {
    if (votingIds.has(item.id)) return;
    setError('');
    setVotingIds((current) => new Set(current).add(item.id));
    setOptimisticVotes((current) => ({ ...current, [item.id]: (current[item.id] ?? item.upvote_count) + 1 }));
    try {
      await onUpvote(item.id);
      setOptimisticVotes((current) => {
        const next = { ...current };
        delete next[item.id];
        return next;
      });
    } catch (voteError) {
      setOptimisticVotes((current) => {
        const next = { ...current };
        delete next[item.id];
        return next;
      });
      setError(voteError instanceof Error ? voteError.message : 'Upvote could not be recorded.');
    } finally {
      setVotingIds((current) => {
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
    }
  };

  return (
    <div className="comic-card rounded-2xl p-4 sm:p-6 shadow-md overflow-hidden bg-[#fffdfa]">
      <div className="roof-scallops -mx-4 sm:-mx-6 -mt-4 sm:-mt-6 mb-4" />
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 mb-5 border-b-2 border-[#232b28]/15 pb-3.5">
        <div>
          <div className="flex items-center gap-2.5 mb-1.5 flex-wrap">
            <span className="bg-[#1e7587] text-white border-2 border-[#232b28] text-[11px] font-black px-2.5 py-0.5 rounded-full">PUBLIC CIVIC REGISTER</span>
            <span className="text-xs font-mono font-black text-[#2f855a]">{rows.length} Tickets</span>
            {userRole.toUpperCase() === 'SUPER_ADMIN' && <span className="bg-[#fee2e2] text-[#991b1b] border border-[#991b1b] text-[10px] font-black px-2 py-0.5 rounded-full">ADMIN TRIAGE</span>}
          </div>
          <h3 className="text-xl sm:text-2xl font-black text-[#232b28]">Municipal Transparency Ledger</h3>
          <p className="text-xs sm:text-sm text-[#55694a] mt-0.5 font-semibold">Track every report from submission through citizen-confirmed closure.</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap shrink-0">
          <label className="relative min-w-[220px]">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[#1e7587]" />
            <input type="search" placeholder="Search tickets, wards…" value={searchTerm} onChange={(event) => setSearchTerm(event.target.value)} className="w-full pl-9 pr-3 py-2 bg-white border-2 border-[#232b28] rounded-xl text-xs sm:text-sm font-bold text-[#232b28] placeholder-[#7d8f78] focus:outline-none shadow-[2px_2px_0px_#232b28]" />
          </label>
          <button type="button" onClick={() => setSortByVotes((current) => !current)} className="comic-btn-cream inline-flex items-center gap-1.5 px-3 py-2 text-xs font-black"><ArrowUpDown className="w-3.5 h-3.5 text-[#1e7587]" /><span>{sortByVotes ? 'Most supported' : 'Newest first'}</span></button>
          <button type="button" onClick={exportCSV} className="comic-btn-teal inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-black"><Download className="w-3.5 h-3.5" />Export CSV</button>
        </div>
      </div>
      {error && <div role="alert" className="mb-3 p-2.5 rounded-xl border border-red-500 bg-red-50 text-xs font-bold text-red-800 flex items-center gap-2"><AlertCircle className="w-4 h-4" />{error}</div>}
      <div className="overflow-x-auto comic-inset rounded-2xl bg-white">
        <table className="w-full text-left text-xs sm:text-sm border-collapse">
          <thead><tr className="bg-[#d8f1e9] text-[#232b28] font-black border-b-2 border-[#232b28] text-[10px] sm:text-xs uppercase tracking-wider">
            <th className="py-3.5 px-3.5 whitespace-nowrap">Ticket ID</th>
            <th className="py-3.5 px-3.5 whitespace-nowrap">Category</th>
            <th className="py-3.5 px-3.5 min-w-[220px]">Title &amp; Location</th>
            <th className="py-3.5 px-3.5 text-center whitespace-nowrap">Upvotes</th>
            <th className="py-3.5 px-3.5 text-center whitespace-nowrap">Status Stamp</th>
            <th className="py-3.5 px-3.5 whitespace-nowrap">Assigned Role</th>
            <th className="py-3.5 px-3.5 text-center whitespace-nowrap">Action</th>
          </tr></thead>
          <tbody className="divide-y-2 divide-[#232b28]/10 text-[#232b28]">
            {rows.length === 0 ? <tr><td colSpan={7} className="py-10 text-center text-sm font-bold text-[#55694a]">No civic tickets match this search.</td></tr> : rows.map((item) => (
              <tr key={item.id} className="hover:bg-[#f4efe6] transition-colors duration-150 font-bold">
                <td className="py-3.5 px-3.5 font-mono font-black text-[#1f5f61] whitespace-nowrap">{item.id}{item.priority === 'HIGH_PRIORITY' && <span className="block mt-1 text-[9px] text-red-700">HIGH PRIORITY</span>}</td>
                <td className="py-3.5 px-3.5 whitespace-nowrap">{getCategoryLabel(item.category)}</td>
                <td className="py-3.5 px-3.5 min-w-[220px] max-w-sm">
                  <div className="font-black leading-snug">{item.title}</div>
                  <div className="flex items-center gap-1.5 mt-1 text-[11px] text-[#55694a]"><MapPin className="w-3 h-3 shrink-0" /><span className="line-clamp-1">{item.address_text} · {item.ward_id}</span></div>
                </td>
                <td className="py-3.5 px-3.5 text-center whitespace-nowrap">
                  <button type="button" disabled={votingIds.has(item.id)} onClick={() => void vote(item)} className="comic-btn-cream px-2.5 py-1.5 text-xs font-black inline-flex items-center gap-1 disabled:opacity-60" aria-label={`Upvote ${item.title}`}><ThumbsUp className="w-3.5 h-3.5" />{optimisticVotes[item.id] ?? item.upvote_count}</button>
                </td>
                <td className="py-3.5 px-3.5 text-center">
                  <span className={`inline-flex border-2 rounded-full px-2.5 py-1 text-[9px] sm:text-[10px] font-black uppercase whitespace-nowrap ${STATUS_STYLES[item.status]}`}>{STATUS_LABELS[item.status]}</span>
                </td>
                <td className="py-3.5 px-3.5 whitespace-nowrap text-xs text-[#475569]">{item.resolved_by_officer_id ? 'Department Head' : 'Ward Councillor'}</td>
                <td className="py-3.5 px-3.5 text-center whitespace-nowrap">
                  <button type="button" onClick={() => onOpenSuggestion(item)} className="comic-btn-pink px-3 py-1.5 text-xs font-black inline-flex items-center gap-1"><FileText className="w-3.5 h-3.5" />View ticket</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
