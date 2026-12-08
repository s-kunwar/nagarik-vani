import React, { useEffect, useMemo, useState } from 'react';
import type { Suggestion, SuggestionStatus, UserRole } from './types';
import { Header } from './components/Header';
import { NetworkSyncRibbon } from './components/NetworkSyncRibbon';
import { Sidebar } from './components/Sidebar';
import { FieldTelegraphStation } from './components/FieldTelegraphStation';
import { MetricsOverview } from './components/MetricsOverview';
import { WorkerProfile } from './components/WorkerProfile';
import { LiveMap } from './components/LiveMap';
import { LedgerTable } from './components/LedgerTable';
import { DigitalReceiptModal } from './components/DigitalReceiptModal';
import { AndroidInstallModal } from './components/AndroidInstallModal';
import { usePWAInstall } from './hooks/usePWAInstall';
import { LanguageProvider } from './context/LanguageContext';
import { fetchWithAuth, obtainAuthSession } from './services/auth';
import { loadCivicSuggestions, submitCivicSuggestion, updateCivicSuggestion, upvoteCivicSuggestion, type NewSuggestion } from './services/civicApi';
import { INITIAL_SUGGESTIONS } from './data/initialSuggestions';
import { BoidsCanvas } from './components/BoidsCanvas';
import { DepartmentRankings } from './components/DepartmentRankings';

type ActiveViewTab = 'all' | 'propose' | 'dashboard' | 'ledger' | 'map' | 'rankings';
const DEMO_CITIZEN_PHONE = '+919876543210';

const AppContent: React.FC = () => {
  const [suggestions, setSuggestions] = useState<Suggestion[]>(INITIAL_SUGGESTIONS);
  const [userRole, setUserRole] = useState<UserRole>('CITIZEN');
  const [selectedWard, setSelectedWard] = useState('WARD-12');
  const [selectedSuggestion, setSelectedSuggestion] = useState<Suggestion | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveViewTab>('all');
  const [isZenMode, setIsZenMode] = useState(false);
  const [isInstallModalOpen, setIsInstallModalOpen] = useState(false);
  const isVerifiedVoter = false;
  const { isInstalled, canInstall, isAndroid, promptInstall } = usePWAInstall();

  const wards = useMemo(() => Array.from(new Set(suggestions.map((item) => item.ward_id))).sort(), [suggestions]);
  const activeTickets = suggestions.filter((item) => !['CLOSED', 'REJECTED'].includes(item.status)).length;
  const completeTickets = suggestions.filter((item) => item.status === 'CLOSED' || item.status === 'RESOLVED_PENDING_CONFIRMATION').length;
  const slaResolutionRate = suggestions.length ? (completeTickets / suggestions.length) * 100 : 0;
  const currentUserId = typeof localStorage !== 'undefined' ? localStorage.getItem('nagarik_vani_user_id') || `user-${DEMO_CITIZEN_PHONE}` : `user-${DEMO_CITIZEN_PHONE}`;

  const fetchSuggestions = async () => {
    const records = await loadCivicSuggestions();
    setSuggestions(records);
  };

  useEffect(() => {
    obtainAuthSession(userRole, DEMO_CITIZEN_PHONE, 'Nagarik Vani Demo User')
      .catch((error) => console.warn('[App] Authentication session could not be refreshed:', error));
    void fetchSuggestions();
    const interval = window.setInterval(() => void fetchSuggestions(), 15000);
    return () => window.clearInterval(interval);
  }, [userRole]);

  const showToast = (message: string) => {
    setToastMessage(message);
    window.setTimeout(() => setToastMessage(null), 4000);
  };

  const handleUpvote = async (id: string) => {
    const before = suggestions.find((item) => item.id === id);
    if (!before) throw new Error('Ticket was not found in the current register.');
    setSuggestions((current) => current.map((item) => item.id === id
      ? { ...item, upvote_count: item.upvote_count + 1, priority: item.upvote_count + 1 >= 25 ? 'HIGH_PRIORITY' : item.priority }
      : item));
    try {
      const updated = await upvoteCivicSuggestion(id);
      setSuggestions((current) => current.map((item) => item.id === id ? updated : item));
    } catch (error) {
      setSuggestions((current) => current.map((item) => item.id === id ? before : item));
      throw error;
    }
  };

  const handleSubmitSuggestion = async (input: NewSuggestion) => {
    const result = await submitCivicSuggestion(input);
    if (result.suggestion) {
      setSuggestions((current) => [result.suggestion!, ...current.filter((item) => item.id !== result.suggestion!.id)]);
      showToast(`Ticket ${result.suggestion.id} submitted to ${result.suggestion.ward_id}.`);
    }
    return result;
  };

  const handleStatusUpdate = async (id: string, status: SuggestionStatus, updates: Partial<Suggestion> = {}) => {
    const previous = suggestions.find((item) => item.id === id);
    if (!previous) throw new Error('Ticket was not found.');
    const optimistic = { ...previous, ...updates, status, updated_at: new Date().toISOString() };
    setSuggestions((current) => current.map((item) => item.id === id ? optimistic : item));
    try {
      const updated = await updateCivicSuggestion(id, status, updates);
      setSuggestions((current) => current.map((item) => item.id === id ? updated : item));
      if (selectedSuggestion?.id === id) setSelectedSuggestion(updated);
      showToast(`${id} is now ${status.replace(/_/g, ' ').toLowerCase()}.`);
    } catch (error) {
      setSuggestions((current) => current.map((item) => item.id === id ? previous : item));
      throw error;
    }
  };

  const handleResetData = async () => {
    if (userRole !== 'SUPER_ADMIN' || !window.confirm('Reset civic tickets to the five demonstration records?')) return;
    try {
      const response = await fetchWithAuth('/api/suggestions/reset', { method: 'POST' });
      if (!response.ok) throw new Error(`Reset failed (${response.status})`);
      await fetchSuggestions();
      showToast('Civic register restored to demonstration data.');
    } catch (error) {
      console.error('[App] Civic demo reset failed:', error);
      showToast(error instanceof Error ? error.message : 'Civic data reset failed.');
    }
  };

  const openSuggestion = (suggestion: Suggestion) => setSelectedSuggestion(suggestion);
  const showProposalDesk = activeTab === 'all' || activeTab === 'propose';
  const showDashboard = activeTab === 'all' || activeTab === 'dashboard';
  const showLedger = activeTab === 'all' || activeTab === 'ledger';
  const showMap = activeTab === 'all' || activeTab === 'map';
  const showRankings = activeTab === 'all' || activeTab === 'rankings';

  return (
    <div className="min-h-screen relative font-sans flex flex-col selection:bg-[#c29437] selection:text-[#19231f]">
      <BoidsCanvas opacity={isZenMode ? 1 : 0.96} />
      {toastMessage && <div role="status" className="fixed top-5 right-5 z-50 bg-[#fffef9] text-[#232b28] px-4 py-3 border-[2.5px] border-[#232b28] rounded-[225px_15px_255px_15px/15px_255px_15px_225px] shadow-[4px_4px_0px_#232b28] text-sm font-black flex items-center gap-2.5 animate-bounce"><span className="w-2.5 h-2.5 rounded-full bg-[#38a169]" />{toastMessage}</div>}

      <div className={`relative z-10 max-w-7xl mx-auto w-full px-3 sm:px-6 lg:px-8 py-5 flex-1 flex flex-col transition-all duration-500 ${isZenMode ? 'opacity-15 hover:opacity-100 pointer-events-none hover:pointer-events-auto' : 'opacity-100'}`}>
        <Header
          onRefresh={() => void fetchSuggestions()}
          onPrintPassbook={() => window.print()}
          userRole={userRole}
          onSwitchRole={setUserRole}
          isZenMode={isZenMode}
          onToggleZenMode={() => setIsZenMode((current) => !current)}
          onOpenInstallModal={() => setIsInstallModalOpen(true)}
          isAppInstalled={isInstalled}
          activeShiftWorker={selectedWard}
          activeSuggestions={activeTickets}
          slaResolutionRate={slaResolutionRate}
          isVerifiedVoter={isVerifiedVoter}
        />
        <NetworkSyncRibbon userRole={userRole} onSyncCompleted={() => void fetchSuggestions()} />
        <MetricsOverview suggestions={suggestions} />

        <nav className="flex items-center gap-2 overflow-x-auto pb-3 mb-6 scrollbar-thin" aria-label="Civic platform views">
          {([
            ['propose', '📍 Pin & propose'],
            ['dashboard', '📊 Role dashboard'],
            ['ledger', '📋 Civic ledger'],
            ['map', '🗺️ Issue map'],
            ['rankings', '🏛️ Department rankings'],
            ['all', '🏛️ All-in-one'],
          ] as const).map(([tab, label]) => <button key={tab} type="button" onClick={() => setActiveTab(tab)} className={`px-4 py-2.5 text-xs sm:text-sm font-black whitespace-nowrap transition-all rounded-2xl border-2 border-[#232b28] ${activeTab === tab ? 'bg-[#1b4332] text-white shadow-[3px_3px_0px_#232b28]' : 'comic-btn-cream text-[#232b28]'}`}>{label}</button>)}
        </nav>

        <div className="flex flex-col lg:flex-row gap-6 items-start flex-1">
          <Sidebar
            wards={wards}
            selectedWard={selectedWard}
            onSelectWard={setSelectedWard}
            userRole={userRole}
            onQuickPropose={() => setActiveTab('propose')}
            onResetData={() => void handleResetData()}
            onOpenInstallModal={() => setIsInstallModalOpen(true)}
            isAppInstalled={isInstalled}
          />

          <main className="flex-1 w-full min-w-0 space-y-6">
            {showProposalDesk && <FieldTelegraphStation
              suggestions={suggestions}
              wardId={selectedWard}
              citizenId={currentUserId}
              citizenPhone={DEMO_CITIZEN_PHONE}
              onSubmitSuggestion={handleSubmitSuggestion}
              onUpvote={handleUpvote}
              onOpenSuggestion={openSuggestion}
            />}
            {showDashboard && <WorkerProfile
              suggestions={suggestions}
              userRole={userRole}
              wardId={selectedWard}
              onStatusUpdate={handleStatusUpdate}
              onOpenSuggestion={openSuggestion}
            />}
            {showLedger && <LedgerTable
              suggestions={suggestions}
              userRole={userRole}
              onOpenSuggestion={openSuggestion}
              onUpvote={handleUpvote}
            />}
            {showMap && <LiveMap suggestions={suggestions} onOpenSuggestion={openSuggestion} onUpvote={handleUpvote} />}
            {showRankings && <DepartmentRankings
              wards={wards}
              selectedWard={selectedWard}
              categories={['ROADS', 'WASTE', 'STREETLIGHTS', 'WATER_SUPPLY']}
            />}
          </main>
        </div>

        <footer className="mt-12 py-3 px-4 bg-[#f4ede0] border border-[#1b4332]/40 rounded shadow-sm text-center text-xs sm:text-sm font-mono font-bold text-[#19231f] flex flex-col sm:flex-row items-center justify-between gap-2">
          <strong>Nagarik Vani · Digital Governance &amp; Civic Transparency Ledger</strong>
          <span className="text-[#1b4332] font-mono font-bold">Citizen reports · Ward response · Public accountability</span>
        </footer>
      </div>

      {!isInstalled && <div className="fixed bottom-3 left-3 right-3 sm:left-auto sm:right-6 sm:bottom-6 z-40 max-w-sm bg-[#1b4332] text-white p-3 rounded-2xl border-3 border-[#1c2421] shadow-[5px_5px_0px_#1c2421] flex items-center justify-between gap-3 no-print">
        <div className="min-w-0"><div className="text-xs font-black tracking-wide truncate">📲 Install Nagarik Vani</div><div className="text-[11px] text-[#e0ede5] font-bold truncate">Offline-ready civic access</div></div>
        <button type="button" onClick={() => setIsInstallModalOpen(true)} className="px-3 py-1.5 bg-[#2e7d32] text-white text-xs font-black rounded-xl border border-white/60 shrink-0">{isAndroid ? 'Install' : 'Add app'}</button>
      </div>}

      <DigitalReceiptModal
        suggestion={selectedSuggestion}
        onClose={() => setSelectedSuggestion(null)}
        canConfirmResolution={userRole === 'CITIZEN' && selectedSuggestion?.citizen_id === currentUserId}
        onConfirmResolution={(id) => handleStatusUpdate(id, 'CLOSED')}
        onRejectResolution={(id) => handleStatusUpdate(id, 'REOPENED')}
        onFeedbackSubmitted={(updated) => {
          setSuggestions((current) => current.map((item) => item.id === updated.id ? updated : item));
          setSelectedSuggestion(updated);
          showToast(updated.status === 'REOPENED' ? 'Feedback submitted. The complaint was reopened.' : 'Feedback submitted. Department ratings will be updated.');
        }}
      />
      <AndroidInstallModal
        isOpen={isInstallModalOpen}
        onClose={() => setIsInstallModalOpen(false)}
        canInstall={canInstall}
        isInstalled={isInstalled}
        isAndroid={isAndroid}
        onTriggerInstall={promptInstall}
      />
    </div>
  );
};

export const App: React.FC = () => <LanguageProvider><AppContent /></LanguageProvider>;
export default App;
