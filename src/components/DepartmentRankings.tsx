import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowDown, ArrowUp, Building2, CheckCircle2, Minus, Trophy } from 'lucide-react';
import { loadDepartmentRankings, type DepartmentPerformanceView } from '../services/departmentApi';

interface DepartmentRankingsProps {
  wards: string[];
  selectedWard: string;
  categories: string[];
}

const periodLabels: Record<number, string> = { 90: '90 days', 180: '6 months', 365: '12 months' };

export const DepartmentRankings: React.FC<DepartmentRankingsProps> = ({ wards, selectedWard, categories }) => {
  const [rankings, setRankings] = useState<DepartmentPerformanceView[]>([]);
  const [weights, setWeights] = useState<Record<string, number>>({});
  const [period, setPeriod] = useState(90);
  const [ward, setWard] = useState(selectedWard);
  const [department, setDepartment] = useState('');
  const [category, setCategory] = useState('');
  const [priority, setPriority] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<DepartmentPerformanceView | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    void loadDepartmentRankings({ ward_id: ward, department, category, priority, days: period })
      .then((data) => {
        if (!active) return;
        setRankings(data.rankings);
        setWeights(data.weights);
        setSelected((current) => data.rankings.find((item) => item.department === current?.department) || data.rankings[0] || null);
      })
      .catch((loadError) => { if (active) setError(loadError instanceof Error ? loadError.message : 'Could not load rankings.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [ward, department, category, priority, period]);

  const departmentNames = useMemo(() => Array.from(new Set(rankings.map((item) => item.department))), [rankings]);

  const movementIcon = (movement: number) => movement > 1
    ? <ArrowUp className="w-3.5 h-3.5 text-green-700" />
    : movement < -1
      ? <ArrowDown className="w-3.5 h-3.5 text-red-700" />
      : <Minus className="w-3.5 h-3.5 text-[#55694a]" />;

  return (
    <section className="comic-card p-4 sm:p-5 bg-[#fffef9]" aria-labelledby="department-rankings-title">
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 border-b-2 border-[#232b28]/15 pb-4 mb-4">
        <div>
          <p className="text-[10px] font-black uppercase tracking-[0.2em] text-[#1e7587]">Public accountability</p>
          <h2 id="department-rankings-title" className="text-xl sm:text-2xl font-black text-[#19231f] flex items-center gap-2"><Trophy className="w-5 h-5 text-[#c29437]" />Department rankings</h2>
        </div>
        <div className="flex flex-wrap gap-2">
          <select value={period} onChange={(event) => setPeriod(Number(event.target.value))} className="p-2 border-2 border-[#232b28]/30 rounded-lg text-xs font-black">
            {Object.entries(periodLabels).map(([days, label]) => <option key={days} value={days}>{label}</option>)}
          </select>
          <select value={ward} onChange={(event) => setWard(event.target.value)} className="p-2 border-2 border-[#232b28]/30 rounded-lg text-xs font-black">
            <option value="">All wards</option>
            {wards.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
          <select value={department} onChange={(event) => setDepartment(event.target.value)} className="p-2 border-2 border-[#232b28]/30 rounded-lg text-xs font-black">
            <option value="">All departments</option>
            {departmentNames.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </div>
      </header>

      <div className="flex flex-wrap gap-2 mb-4">
        <select value={category} onChange={(event) => setCategory(event.target.value)} className="p-2 border-2 border-[#232b28]/20 rounded-lg text-xs font-bold">
          <option value="">All categories</option>
          {categories.map((item) => <option key={item} value={item}>{item.replace(/_/g, ' ')}</option>)}
        </select>
        <select value={priority} onChange={(event) => setPriority(event.target.value)} className="p-2 border-2 border-[#232b28]/20 rounded-lg text-xs font-bold">
          <option value="">All priorities</option>
          <option value="NORMAL">Normal</option>
          <option value="HIGH_PRIORITY">High priority</option>
        </select>
      </div>

      {loading && <p className="text-sm font-bold text-[#55694a]">Calculating department performance…</p>}
      {error && <p role="alert" className="p-3 border border-red-400 bg-red-50 text-red-800 rounded-xl text-sm font-bold">{error}</p>}

      {!loading && !error && (
        <div className="grid grid-cols-1 xl:grid-cols-[1.45fr_.55fr] gap-4">
          <div className="space-y-3">
            {rankings.length === 0 && <p className="text-sm font-bold text-[#55694a]">No department complaint data is available for this filter.</p>}
            {rankings.map((item) => (
              <button
                type="button"
                key={item.department}
                onClick={() => setSelected(item)}
                className={`w-full text-left p-3.5 rounded-xl border-2 transition-colors ${selected?.department === item.department ? 'border-[#1b4332] bg-[#eff6f0]' : 'border-[#232b28]/15 bg-white hover:border-[#1b4332]/60'}`}
              >
                <div className="flex items-start gap-3">
                  <div className={`w-12 h-12 shrink-0 rounded-xl border-2 border-[#232b28] flex items-center justify-center font-black ${item.confidence === 'SUFFICIENT' ? 'bg-[#c29437] text-[#19231f]' : 'bg-[#e5e7eb] text-[#55694a]'}`}>
                    {item.confidence === 'INSUFFICIENT_DATA' ? '—' : `#${item.rank}`}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-black text-sm sm:text-base truncate"><Building2 className="w-4 h-4 inline mr-1" />{item.department}</span>
                      <span className="font-mono text-xl sm:text-2xl font-black">{item.overallScore.toFixed(1)}<small className="text-xs">/100</small></span>
                    </div>
                    {item.confidence === 'INSUFFICIENT_DATA'
                      ? <span className="inline-flex items-center gap-1 mt-2 px-2 py-1 rounded-full bg-gray-200 text-gray-700 text-[10px] font-black"><AlertTriangle className="w-3 h-3" />Insufficient data</span>
                      : <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px] font-bold text-[#55694a]">
                        <span>SLA <b className="text-[#19231f]">{item.slaCompliance}%</b></span>
                        <span>Responsive <b className="text-[#19231f]">{item.responsiveness}</b></span>
                        <span>Reliability <b className="text-[#19231f]">{item.reliability}</b></span>
                        <span>Ratings <b className="text-[#19231f]">{item.ratingCount}</b></span>
                      </div>}
                  </div>
                </div>
              </button>
            ))}
          </div>

          {selected && (
            <aside className="p-4 rounded-xl border-2 border-[#232b28]/20 bg-white">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-[10px] font-black uppercase text-[#55694a]">Department report</p>
                  <h3 className="font-black text-base mt-1">{selected.department}</h3>
                </div>
                <span className="inline-flex items-center gap-1 text-xs font-black">{movementIcon(selected.rankMovement)}{selected.rankMovement > 0 ? '+' : ''}{selected.rankMovement}</span>
              </div>
              <p className="mt-3 text-xs leading-relaxed font-bold text-[#55694a]">{selected.explanation}</p>
              <dl className="mt-4 grid grid-cols-2 gap-2 text-xs">
                <div className="p-2.5 bg-[#f4f7f2] rounded-lg"><dt className="text-[#55694a]">Complaints</dt><dd className="font-mono font-black text-lg">{selected.totalComplaints}</dd></div>
                <div className="p-2.5 bg-[#eff6ff] rounded-lg"><dt className="text-[#55694a]">Resolved</dt><dd className="font-mono font-black text-lg">{selected.resolvedComplaints}</dd></div>
                <div className="p-2.5 bg-red-50 rounded-lg"><dt className="text-[#55694a]">Overdue</dt><dd className="font-mono font-black text-lg text-red-700">{selected.overdueComplaints}</dd></div>
                <div className="p-2.5 bg-yellow-50 rounded-lg"><dt className="text-[#55694a]">Reopened</dt><dd className="font-mono font-black text-lg">{selected.reopenedComplaints}</dd></div>
              </dl>
              <div className="mt-4 space-y-2">
                {[
                  ['SLA compliance', selected.slaCompliance],
                  ['Responsiveness', selected.responsiveness],
                  ['Resolution efficiency', selected.resolutionEfficiency],
                  ['Citizen satisfaction', selected.citizenSatisfaction],
                  ['Reliability', selected.reliability],
                ].map(([label, value]) => (
                  <div key={String(label)}>
                    <div className="flex justify-between text-[10px] font-black mb-1"><span>{label}</span><span>{Number(value).toFixed(1)}</span></div>
                    <div className="h-2 bg-[#e5e7eb] rounded-full overflow-hidden"><div className="h-full bg-[#1b4332]" style={{ width: `${value}%` }} /></div>
                  </div>
                ))}
              </div>
              <p className="mt-4 text-[10px] font-bold text-[#55694a] border-t border-dashed border-[#232b28]/20 pt-3">
                Confidence: {selected.confidence.replace(/_/g, ' ')} · {selected.ratingCount} valid citizen ratings
              </p>
            </aside>
          )}
        </div>
      )}
      <footer className="mt-4 pt-3 border-t border-dashed border-[#232b28]/20 text-[10px] font-bold text-[#55694a]">
        Weights: SLA {weights.sla ?? 30}% · Responsiveness {weights.responsiveness ?? 20}% · Resolution {weights.resolution ?? 20}% · Satisfaction {weights.satisfaction ?? 20}% · Reliability {weights.reliability ?? 10}% · Minimum 30 complaints and 5 ratings for sufficient public data.
      </footer>
    </section>
  );
};

export default DepartmentRankings;
