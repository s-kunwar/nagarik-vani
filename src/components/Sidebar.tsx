import React from 'react';
import { MapPin, RotateCcw, ShieldCheck, Smartphone, Users } from 'lucide-react';
import type { UserRole } from '../types';

interface SidebarProps {
  wards: string[];
  selectedWard: string;
  onSelectWard: (ward: string) => void;
  userRole: UserRole;
  onQuickPropose: () => void;
  onResetData: () => void;
  onOpenInstallModal?: () => void;
  isAppInstalled?: boolean;
}

export const Sidebar: React.FC<SidebarProps> = ({
  wards,
  selectedWard,
  onSelectWard,
  userRole,
  onQuickPropose,
  onResetData,
  onOpenInstallModal,
  isAppInstalled = false,
}) => (
  <aside className="w-full lg:w-72 shrink-0 comic-card p-4 sm:p-5 space-y-4 no-print overflow-hidden bg-[#fffdfa]">
    <div className="roof-scallops-gold -mx-4 sm:-mx-5 -mt-4 sm:-mt-5 mb-3" />
    <div className="border-b-2 border-[#232b28]/15 pb-2.5">
      <h2 className="text-sm font-black text-[#19231f] uppercase tracking-wider flex items-center gap-2"><Users className="w-4 h-4 text-[#1b4332]" />Ward command panel</h2>
      <p className="text-xs text-[#3d4a44] mt-0.5 font-bold">Choose a ward to review local proposals and progress.</p>
    </div>

    <div className="bg-[#fcfbf7] border-2 border-[#1c2421]/30 rounded-xl p-3">
      <label className="block text-xs font-black text-[#19231f] mb-2 flex items-center justify-between">
        <span>Active ward</span>
        <span className="text-xs bg-white text-[#1b4332] px-2 py-0.5 rounded-lg font-mono font-black border border-[#1c2421]/40">{wards.length} available</span>
      </label>
      <select value={selectedWard} onChange={(event) => onSelectWard(event.target.value)} className="w-full px-3 py-2 bg-white border-2 border-[#1c2421] rounded-xl text-xs sm:text-sm font-black text-[#19231f] focus:outline-none cursor-pointer shadow-sm">
        {wards.map((ward) => <option key={ward} value={ward}>{ward}</option>)}
      </select>
    </div>

    <div className="space-y-2.5">
      <button type="button" onClick={onQuickPropose} className="civic-btn-primary w-full inline-flex items-center justify-center gap-2 px-3.5 py-3 text-xs sm:text-sm font-black shadow-md"><MapPin className="w-4 h-4 text-[#c29437]" />📍 Pin an issue or proposal</button>
      {onOpenInstallModal && <button type="button" onClick={onOpenInstallModal} className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs sm:text-sm font-black bg-[#2e7d32] hover:bg-[#236b27] text-white rounded-xl border-2 border-[#1c2421] shadow-[2px_2px_0px_#1c2421]"><Smartphone className="w-4 h-4 text-[#c29437]" />{isAppInstalled ? '✓ App installed' : 'Install Nagarik Vani'}</button>}
    </div>

    <div className="bg-[#f0f4ea] border-2 border-[#1b4332]/30 rounded-xl p-3.5 text-xs text-[#19231f]">
      <div className="font-black text-[#1b4332] text-xs uppercase mb-2 flex items-center gap-2"><ShieldCheck className="w-4 h-4" />Your civic role: {String(userRole).replace(/_/g, ' ')}</div>
      <ol className="list-decimal list-inside space-y-1.5 text-xs text-[#2d3a33] leading-relaxed font-bold">
        <li>Pin the issue on the ward map.</li>
        <li>Check for a similar open ticket nearby.</li>
        <li>Follow updates and confirm completed work.</li>
      </ol>
    </div>

    {userRole === 'SUPER_ADMIN' && <div className="pt-2 border-t border-dashed border-[#1c2421]/20">
      <button type="button" onClick={onResetData} className="w-full inline-flex items-center justify-center gap-1.5 py-2 text-xs text-[#3d4a44] hover:text-[#9b2226] font-bold transition-colors"><RotateCcw className="w-3.5 h-3.5" />Reset local demo data</button>
    </div>}
  </aside>
);
