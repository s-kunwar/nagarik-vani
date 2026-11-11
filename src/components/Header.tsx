import React, { useState } from 'react';
import { RefreshCw, Globe, ShieldCheck, Printer, Volume2, VolumeX, CheckCircle2, Smartphone, DownloadCloud, UserPlus, Clock } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { SupportedLanguage, UserRole } from '../types';
import { speakCivicAnnouncement, speakText, stopSpeaking } from '../utils/speech';

interface HeaderProps {
  onOpenRegisterLabour?: () => void;
  onRefresh: () => void;
  onOpenTutorial?: (role?: 'worker' | 'admin') => void;
  onPrintPassbook?: () => void;
  userRole?: UserRole;
  onSwitchRole?: (role: UserRole) => void;
  isZenMode?: boolean;
  onToggleZenMode?: () => void;
  onOpenInstallModal?: () => void;
  isAppInstalled?: boolean;
  activeShiftWorker?: string | null;
  activeSuggestions?: number;
  slaResolutionRate?: number;
  isVerifiedVoter?: boolean;
}


const LANGUAGES: Array<{ code: SupportedLanguage; label: string; native: string }> = [
  { code: 'en', label: 'English', native: 'English' },
  { code: 'hi', label: 'Hindi', native: 'हिंदी' },
  { code: 'kn', label: 'Kannada', native: 'ಕನ್ನಡ' },
  { code: 'te', label: 'Telugu', native: 'తెలుగు' },
  { code: 'ta', label: 'Tamil', native: 'தமிழ்' },
  { code: 'ml', label: 'Malayalam', native: 'മലയാളം' },
];

export const Header: React.FC<HeaderProps> = ({ 
  onOpenRegisterLabour, 
  onRefresh, 
  onOpenTutorial,
  onPrintPassbook,
  userRole = 'CITIZEN',
  onSwitchRole,
  isZenMode = false,
  onToggleZenMode,
  onOpenInstallModal,
  isAppInstalled = false,
  activeShiftWorker,
  activeSuggestions = 0,
  slaResolutionRate = 0,
  isVerifiedVoter = false,
}) => {

  const { language, setLanguage, t } = useLanguage();
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);

  const handlePrint = () => {
    if (onPrintPassbook) {
      onPrintPassbook();
    } else {
      window.print();
    }
  };

  const handleToggleAudio = () => {
    if (isPlayingAudio) {
      stopSpeaking();
      setIsPlayingAudio(false);
      return;
    }

    setIsPlayingAudio(true);
    const started = speakCivicAnnouncement(
      'welcome',
      language,
      {},
      () => setIsPlayingAudio(true),
      () => setIsPlayingAudio(false)
    );
    if (!started) setIsPlayingAudio(false);
  };

  return (
    <header className="mb-6 comic-card p-4 sm:p-5 overflow-hidden relative bg-[#fffdfa]/95 backdrop-blur-xs">
      {/* Scalloped Trim across Header */}
      <div className="roof-scallops-pink -mx-4 sm:-mx-5 -mt-4 sm:-mt-5 mb-3" />

      {/* Top Regulatory Identity Row */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-1 mb-4 border-b-2 border-[#232b28]/15 pb-3">
        <div className="flex items-center gap-2.5 flex-wrap">
          {/* Official Registry Badge */}
          <span className="bg-[#1b4332] text-white text-[11px] font-black px-2.5 py-1 rounded-lg tracking-wider flex items-center gap-1.5 shadow-[2px_2px_0px_#232b28] border border-[#232b28]">
            <ShieldCheck className="w-3.5 h-3.5 text-[#c29437]" />
            <span>NAGARIK VANI • CIVIC GOVERNANCE LEDGER</span>
          </span>
          <span className="text-xs text-[#2e7d32] font-black tracking-tight flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5 text-[#2e7d32]" />
            <span>DIGITAL GOVERNANCE &amp; CIVIC TRANSPARENCY LEDGER</span>
          </span>
          <span
            className="rounded-lg border border-[#92400e] bg-[#fff7ed] px-2 py-1 text-[10px] font-black tracking-wide text-[#92400e]"
            title="The current local register contains fictional demonstration proposals."
          >
            PRESENTATION DEMO · FICTIONAL DATA
          </span>
        </div>

        {/* Top Controls: Voice Read-Aloud, Role Switcher & Language Selector */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Voice Read-Aloud Button for Illiterate and Low-Literacy Workers */}
          <button
            onClick={handleToggleAudio}
            className={`px-3 py-1.5 rounded-xl border-2 border-[#232b28] text-xs font-black flex items-center gap-1.5 cursor-pointer shadow-[2px_2px_0px_#232b28] transition-all active:scale-95 ${
              isPlayingAudio
                ? 'bg-[#ef4444] text-white animate-pulse'
                : 'bg-[#fef3c7] hover:bg-[#fde68a] text-[#19231f]'
            }`}
            title="Listen to voice instructions"
            aria-label="Listen to voice guide"
          >
            {isPlayingAudio ? (
              <>
                <VolumeX className="w-4 h-4 text-white" />
                <span>Stop Voice (रोकें)</span>
              </>
            ) : (
              <>
                <Volume2 className="w-4 h-4 text-[#1b4332]" />
                <span>🔊 Listen (बोलकर सुनें)</span>
              </>
            )}
          </button>

          {/* Role Switcher */}
          {onSwitchRole && (
            <div className="flex items-center gap-1 bg-[#fef3c7] px-2 py-1 rounded-xl border-2 border-[#232b28] shadow-[2px_2px_0px_#232b28]">
              <span className="text-[10px] font-black text-[#232b28] uppercase tracking-wide">Role:</span>
              <select
                value={userRole}
                onChange={(e) => onSwitchRole(e.target.value as UserRole)}
                className="bg-white text-[#19231f] text-xs font-black border border-[#232b28] rounded-lg px-2 py-0.5 cursor-pointer focus:outline-none"
                aria-label="Switch civic role"
              >
                <option value="CITIZEN">Citizen</option>
                <option value="WARD_COUNCILLOR">Ward Councillor</option>
                <option value="DEPARTMENT_HEAD">Department Head</option>
                <option value="SUPER_ADMIN">Super Admin</option>
              </select>
              <span className={`text-[10px] font-black px-2 py-1 rounded-lg border ${isVerifiedVoter ? 'bg-[#dcfce7] text-[#166534] border-[#166534]' : 'bg-[#fffbeb] text-[#92400e] border-[#92400e]'}`}>
                {isVerifiedVoter ? '✓ Verified voter' : 'Voter verification pending'}
              </span>
            </div>
          )}

          {/* Language Selector with Native Glyphs */}
          <div className="flex items-center gap-1 bg-[#d8f1e9] px-2 py-1 rounded-xl border-2 border-[#232b28] shadow-[2px_2px_0px_#232b28]">
            <Globe className="w-3.5 h-3.5 text-[#1b4332] shrink-0" />
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value as SupportedLanguage)}
              className="bg-white text-[#19231f] text-xs font-black border border-[#232b28] rounded-lg px-2 py-0.5 cursor-pointer focus:outline-none"
              aria-label="Select Language"
            >
              {LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.native} ({lang.label})
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Main Title & Action Row */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl lg:text-3xl font-black text-[#19231f] tracking-tight">
              Nagarik Vani (नागरिक वाणी)
            </h1>
            <span className="rubber-stamp-verified text-[10px]">
              ✓ CIVIC TICKETS • PUBLICLY TRACKABLE
            </span>
          </div>
          <p className="text-xs sm:text-sm text-[#3d4a44] mt-1 leading-relaxed max-w-3xl font-bold">
            Digital Governance &amp; Civic Transparency Ledger
          </p>
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-2 flex-wrap shrink-0">
          {/* Print the active civic register */}
          <button
            onClick={handlePrint}
            className="civic-btn-secondary px-3 py-2 text-xs font-black flex items-center gap-1.5 cursor-pointer"
            title="Print the civic register"
          >
            <Printer className="w-4 h-4 text-[#1b4332]" />
            <span>Print Register</span>
          </button>

          {/* Sync Button */}
          <button
            onClick={onRefresh}
            className="civic-btn-secondary px-3 py-2 text-xs font-black flex items-center gap-1.5 cursor-pointer"
            title="Refresh records"
          >
            <RefreshCw className="w-4 h-4 text-[#1b4332]" />
            <span>Refresh</span>
          </button>

          {/* Android App Download & Install Button */}
          {onOpenInstallModal && (
            <button
              onClick={onOpenInstallModal}
              className="bg-[#2e7d32] hover:bg-[#236b27] text-white px-3.5 py-2 text-xs font-black rounded-xl border-2 border-[#1c2421] shadow-[2px_2px_0px_#1c2421] flex items-center gap-1.5 cursor-pointer active:scale-95 transition-transform"
              title="Install official Android App on phone"
            >
              <Smartphone className="w-4 h-4 text-[#c29437]" />
              <span>{isAppInstalled ? '✓ App on Phone' : '📲 Download App (ऐप डाउनलोड)'}</span>
            </button>
          )}

        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-4">
        <div className="bg-[#eaf4fb] border-2 border-[#1e7587] rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
          <span className="text-[11px] font-black uppercase tracking-wide text-[#164e63]">Active Civic Proposals</span>
          <strong className="font-mono text-lg text-[#164e63]">{activeSuggestions}</strong>
        </div>
        <div className="bg-[#fff8e6] border-2 border-[#b45309] rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
          <span className="text-[11px] font-black uppercase tracking-wide text-[#78350f]">SLA Resolution Rate %</span>
          <strong className="font-mono text-lg text-[#78350f]">{slaResolutionRate.toFixed(1)}%</strong>
        </div>
      </div>

      {/* Reassuring Plain Status Indicator */}
      <div className="mt-3 pt-2.5 border-t border-dashed border-[#1c2421]/20 flex flex-wrap items-center justify-between gap-2 text-xs text-[#3d4a44]">
        <div className="flex items-center gap-2">
          <span className={`w-2.5 h-2.5 rounded-full inline-block ${activeShiftWorker ? 'bg-[#059669] animate-ping' : 'bg-[#1b4332] animate-pulse'}`} />
          <span className="font-black text-[#19231f]">
            {activeShiftWorker
              ? `ACTIVE WARD: ${activeShiftWorker}`
              : 'CITIZEN REPORTS • WARD REVIEW • DEPARTMENT RESOLUTION'}
          </span>
        </div>
        <div className="flex items-center gap-3 font-bold text-xs text-[#2e7d32]">
          <span>✓ Location-tagged reports</span>
          <span className="text-[#1c2421]/30">·</span>
          <span>✓ Community upvotes</span>
          <span className="text-[#1c2421]/30">·</span>
          <span>✓ Resolution audit trail</span>
        </div>
      </div>

    </header>
  );
};

export default Header;
