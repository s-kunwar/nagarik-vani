import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, FileText, Volume2 } from 'lucide-react';
import type { Suggestion } from '../types';
import { useLanguage } from '../context/LanguageContext';
import { speakCivicAnnouncement, stopSpeaking } from '../utils/speech';

interface MetricsOverviewProps {
  suggestions: Suggestion[];
}

export const MetricsOverview: React.FC<MetricsOverviewProps> = ({ suggestions }) => {
  const { language } = useLanguage();
  const [activeSpeechCard, setActiveSpeechCard] = useState<string | null>(null);
  const active = suggestions.filter((item) => !['CLOSED', 'REJECTED'].includes(item.status)).length;
  const completed = suggestions.filter((item) => item.status === 'CLOSED' || item.status === 'RESOLVED_PENDING_CONFIRMATION').length;
  const resolutionRate = suggestions.length ? Math.round((completed / suggestions.length) * 100) : 0;
  const escalations = suggestions.filter((item) => item.priority === 'HIGH_PRIORITY' || item.upvote_count >= 25).length;
  const overdue = suggestions.filter((item) => item.current_sla_status === 'OVERDUE').length;

  const speakMetric = (key: string, count: number) => {
    if (activeSpeechCard === key) {
      stopSpeaking();
      setActiveSpeechCard(null);
      return;
    }
    setActiveSpeechCard(key);
    speakCivicAnnouncement('wardAnnouncement', language, { ward: 'all', count }, () => setActiveSpeechCard(key), () => setActiveSpeechCard(null));
  };

  const cards = [
    { key: 'active', title: 'Active Civic Proposals', value: active.toString().padStart(2, '0'), desc: 'Open submissions across the civic register', foot: `${suggestions.length} total tickets`, icon: <FileText className="w-4 h-4" />, color: 'bg-[#1e7587]', spoken: active },
    { key: 'sla', title: 'SLA Resolution Rate', value: `${resolutionRate}%`, desc: 'Tickets resolved or awaiting citizen confirmation', foot: `${completed} resolutions submitted`, icon: <CheckCircle2 className="w-4 h-4" />, color: 'bg-[#38a169]', spoken: resolutionRate },
    { key: 'escalations', title: 'High Priority Escalations', value: escalations.toString().padStart(2, '0'), desc: 'Tickets with 25 or more community upvotes', foot: 'Urgent administrative review', icon: <AlertTriangle className="w-4 h-4" />, color: 'bg-[#d97706]', spoken: escalations },
    { key: 'overdue', title: 'Overdue Complaints', value: overdue.toString().padStart(2, '0'), desc: 'Current complaints past their approved deadline', foot: overdue ? 'Administrative escalation active' : 'No active SLA breaches', icon: <AlertTriangle className="w-4 h-4" />, color: 'bg-[#dc2626]', spoken: overdue },
  ];

  return (
    <div className="mb-6">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {cards.map((card) => <div key={card.key} className="comic-card p-4 sm:p-5 flex flex-col justify-between group bg-[#fffef9]">
          <div className="flex items-center justify-between gap-2 border-b-2 border-[#232b28]/15 pb-2 mb-2">
            <div className="flex items-center gap-2">
              <div className={`${card.color} p-2 rounded-xl text-white border-2 border-[#232b28] shadow-[1px_1px_0px_#232b28]`}>{card.icon}</div>
              <span className="text-xs font-black uppercase text-[#232b28] tracking-wider">{card.title}</span>
            </div>
            <button type="button" onClick={() => speakMetric(card.key, card.spoken)} className="p-1.5 rounded-lg border border-[#232b28] bg-[#f0f9ff] text-[#0369a1]" title={`Listen to ${card.title}`}><Volume2 className={`w-3.5 h-3.5 ${activeSpeechCard === card.key ? 'text-red-500 animate-bounce' : ''}`} /></button>
          </div>
          <div className="text-3xl sm:text-4xl font-black text-[#232b28] my-1 font-mono tabular-nums tracking-tight">{card.value}</div>
          <div className="text-xs text-[#55694a] font-bold leading-relaxed">{card.desc}</div>
          <div className="mt-3 pt-2 border-t-2 border-dashed border-[#232b28]/20 text-xs font-black text-[#1e7587] flex items-center justify-between"><span>{card.foot}</span></div>
        </div>)}
      </div>
    </div>
  );
};

export default MetricsOverview;
