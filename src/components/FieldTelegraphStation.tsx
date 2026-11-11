import React, { useMemo, useState } from 'react';
import { AlertTriangle, Camera, CheckCircle2, Flame, MapPin, Navigation, ThumbsUp } from 'lucide-react';
import type { CivicCategory, DuplicateMatch, Suggestion } from '../types';
import type { NewSuggestion } from '../services/civicApi';
import { getCategoryLabel } from '../services/civicApi';

interface FieldTelegraphStationProps {
  suggestions: Suggestion[];
  wardId: string;
  citizenId: string;
  citizenPhone: string;
  onSubmitSuggestion: (input: NewSuggestion) => Promise<{ suggestion?: Suggestion; duplicates?: DuplicateMatch[] }>;
  onUpvote: (id: string) => Promise<void>;
  onOpenSuggestion: (suggestion: Suggestion) => void;
}

const CATEGORIES: Array<{ value: CivicCategory; icon: string }> = [
  { value: 'ROADS', icon: '🛣️' },
  { value: 'WASTE', icon: '♻️' },
  { value: 'STREETLIGHTS', icon: '💡' },
  { value: 'WATER_SUPPLY', icon: '💧' },
];

function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const radians = (value: number) => value * Math.PI / 180;
  const dLat = radians(lat2 - lat1);
  const dLng = radians(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export const FieldTelegraphStation: React.FC<FieldTelegraphStationProps> = ({
  suggestions,
  wardId,
  citizenId,
  citizenPhone,
  onSubmitSuggestion,
  onUpvote,
  onOpenSuggestion,
}) => {
  const [activePanel, setActivePanel] = useState<'propose' | 'trending'>('propose');
  const [step, setStep] = useState<1 | 2>(1);
  const [category, setCategory] = useState<CivicCategory>('ROADS');
  const [latitude, setLatitude] = useState('12.9716');
  const [longitude, setLongitude] = useState('77.5946');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [photo, setPhoto] = useState('');
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [duplicates, setDuplicates] = useState<DuplicateMatch[]>([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const trending = useMemo(
    () => [...suggestions].sort((a, b) => b.upvote_count - a.upvote_count).slice(0, 12),
    [suggestions]
  );

  const locateMe = () => {
    if (!navigator.geolocation) {
      setError('Location is unavailable. Enter coordinates or use the suggested ward location.');
      return;
    }
    setError('');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setLatitude(coords.latitude.toFixed(6));
        setLongitude(coords.longitude.toFixed(6));
      },
      (reason) => setError(`Could not read location: ${reason.message}`),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const choosePhoto = (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Choose an image file.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('Photo must be 2 MB or smaller.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setPhoto(String(reader.result || ''));
    reader.onerror = () => setError('Could not read the selected photo.');
    reader.readAsDataURL(file);
  };

  const checkDuplicates = () => {
    const lat = Number(latitude);
    const lng = Number(longitude);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      setError('Enter valid latitude and longitude coordinates.');
      return;
    }
    const matches = suggestions
      .filter((item) => item.category === category && !['CLOSED', 'REJECTED'].includes(item.status))
      .map((item) => ({ suggestionId: item.id, distanceMeters: distanceMeters(lat, lng, item.latitude, item.longitude), title: item.title, category: item.category }))
      .filter((item) => item.distanceMeters <= 100)
      .sort((a, b) => a.distanceMeters - b.distanceMeters);
    setDuplicates(matches);
    setError('');
    if (matches.length === 0) setStep(2);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!title.trim() || !description.trim()) {
      setError('Add a short title and describe the civic issue.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await onSubmitSuggestion({
        title: title.trim(),
        description: description.trim(),
        category,
        ward_id: wardId,
        latitude: Number(latitude),
        longitude: Number(longitude),
        address_text: `${Number(latitude).toFixed(5)}, ${Number(longitude).toFixed(5)}`,
        citizen_id: citizenId,
        citizen_phone: citizenPhone,
        is_anonymous: isAnonymous,
        ...(photo ? { before_image_url: photo } : {}),
      });
      if (result.duplicates?.length) {
        setDuplicates(result.duplicates);
        setStep(1);
        setNotice('A nearby proposal already covers this issue. Add your support to it instead.');
        return;
      }
      if (!result.suggestion) throw new Error('The server did not return a created ticket.');
      setTitle('');
      setDescription('');
      setPhoto('');
      setStep(1);
      setNotice(`Ticket ${result.suggestion.id} submitted to ${wardId}.`);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Unable to submit proposal.');
    } finally {
      setBusy(false);
    }
  };

  const handleUpvote = async (id: string) => {
    setError('');
    try {
      await onUpvote(id);
    } catch (upvoteError) {
      setError(upvoteError instanceof Error ? upvoteError.message : 'Unable to record upvote.');
    }
  };

  return (
    <section className="comic-card rounded-2xl p-4 sm:p-6 mb-6 overflow-hidden bg-[#fffdfa]">
      <div className="roof-scallops-green -mx-4 sm:-mx-6 -mt-4 sm:-mt-6 mb-4" />
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b-2 border-[#232b28]/15 pb-3.5 mb-5">
        <div>
          <span className="bg-[#1e7587] text-white border-2 border-[#232b28] text-[11px] font-black px-2.5 py-0.5 rounded-full">WARD {wardId}</span>
          <h2 className="text-xl sm:text-2xl font-black text-[#232b28] mt-2">Civic Proposal Desk</h2>
          <p className="text-xs sm:text-sm text-[#4d5e46] mt-1 font-bold">Pin local needs, share evidence and help your ward prioritize action.</p>
        </div>
        <div className="flex gap-2" role="tablist" aria-label="Civic proposal desk">
          <button type="button" role="tab" aria-selected={activePanel === 'propose'} onClick={() => setActivePanel('propose')} className={`px-3 py-2 text-xs font-black rounded-xl border-2 border-[#232b28] ${activePanel === 'propose' ? 'bg-[#1b4332] text-white' : 'bg-[#fef3c7] text-[#19231f]'}`}>
            📍 Pin &amp; Propose
          </button>
          <button type="button" role="tab" aria-selected={activePanel === 'trending'} onClick={() => setActivePanel('trending')} className={`px-3 py-2 text-xs font-black rounded-xl border-2 border-[#232b28] ${activePanel === 'trending' ? 'bg-[#b45309] text-white' : 'bg-[#fef3c7] text-[#19231f]'}`}>
            🔥 Trending
          </button>
        </div>
      </div>

      {notice && <div role="status" className="mb-4 p-3 rounded-xl border-2 border-[#15803d] bg-[#f0fdf4] text-sm font-bold text-[#14532d] flex items-center gap-2"><CheckCircle2 className="w-4 h-4 shrink-0" />{notice}<button type="button" onClick={() => setNotice('')} className="ml-auto underline">Dismiss</button></div>}
      {error && <div role="alert" className="mb-4 p-3 rounded-xl border-2 border-[#b91c1c] bg-[#fef2f2] text-sm font-bold text-[#7f1d1d]">{error}</div>}

      {activePanel === 'propose' ? (
        <div className="comic-inset rounded-2xl bg-white p-4 sm:p-5">
          <div className="flex items-center gap-2 mb-4">
            <span className={`w-7 h-7 rounded-full grid place-items-center text-xs font-black border-2 ${step === 1 ? 'bg-[#1b4332] text-white border-[#232b28]' : 'bg-[#d8f1e9] text-[#1b4332] border-[#1b4332]'}`}>1</span>
            <span className="h-0.5 w-8 bg-[#a7b3a5]" />
            <span className={`w-7 h-7 rounded-full grid place-items-center text-xs font-black border-2 ${step === 2 ? 'bg-[#1b4332] text-white border-[#232b28]' : 'bg-white text-[#55694a] border-[#a7b3a5]'}`}>2</span>
            <span className="text-xs font-black text-[#55694a]">{step === 1 ? 'Location & category' : 'Photo & description'}</span>
          </div>

          {step === 1 ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="text-xs font-black text-[#19231f]">Issue category
                  <select value={category} onChange={(event) => setCategory(event.target.value as CivicCategory)} className="mt-1 w-full p-2.5 border-2 border-[#232b28] rounded-xl bg-white text-sm">
                    {CATEGORIES.map((item) => <option value={item.value} key={item.value}>{item.icon} {getCategoryLabel(item.value)}</option>)}
                  </select>
                </label>
                <div className="flex items-end">
                  <button type="button" onClick={locateMe} className="civic-btn-secondary w-full px-3 py-2.5 text-xs font-black flex items-center justify-center gap-2">
                    <Navigation className="w-4 h-4" /> Use my GPS location
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="text-xs font-black text-[#19231f]">Latitude<input type="number" step="any" min="-90" max="90" value={latitude} onChange={(event) => setLatitude(event.target.value)} className="mt-1 w-full p-2.5 border-2 border-[#232b28] rounded-xl font-mono" /></label>
                <label className="text-xs font-black text-[#19231f]">Longitude<input type="number" step="any" min="-180" max="180" value={longitude} onChange={(event) => setLongitude(event.target.value)} className="mt-1 w-full p-2.5 border-2 border-[#232b28] rounded-xl font-mono" /></label>
              </div>
              <p className="text-xs font-semibold text-[#55694a] flex items-center gap-1.5"><MapPin className="w-3.5 h-3.5" /> Location pin will be checked against open proposals within 100 metres.</p>
              <button type="button" onClick={checkDuplicates} className="civic-btn-primary px-4 py-2.5 text-sm font-black">Continue to issue details →</button>
              {duplicates.length > 0 && (
                <div className="mt-3 p-3 rounded-xl border-2 border-[#d97706] bg-[#fffbeb]">
                  <div className="flex items-center gap-2 text-sm font-black text-[#92400e]"><AlertTriangle className="w-4 h-4" /> Similar issue nearby — support an existing ticket</div>
                  {duplicates.map((match) => {
                    const item = suggestions.find((suggestion) => suggestion.id === match.suggestionId);
                    return <div key={match.suggestionId} className="mt-2 flex flex-wrap items-center justify-between gap-2 p-2 bg-white rounded-lg border border-[#d97706]/50">
                      <button type="button" onClick={() => item && onOpenSuggestion(item)} className="text-left text-xs font-bold underline">{match.title} · {Math.round(match.distanceMeters)} m</button>
                      <button type="button" onClick={() => void handleUpvote(match.suggestionId)} className="comic-btn-cream px-2.5 py-1 text-xs font-black"><ThumbsUp className="inline w-3 h-3 mr-1" />Upvote</button>
                    </div>;
                  })}
                  <button type="button" onClick={() => { setDuplicates([]); setStep(2); }} className="mt-2 text-xs font-bold underline">This is a different issue — continue anyway</button>
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-3">
              <label className="block text-xs font-black">Proposal title<input maxLength={120} required value={title} onChange={(event) => setTitle(event.target.value)} className="mt-1 w-full p-2.5 border-2 border-[#232b28] rounded-xl text-sm" placeholder="What needs attention?" /></label>
              <label className="block text-xs font-black">Description<textarea maxLength={2000} required rows={4} value={description} onChange={(event) => setDescription(event.target.value)} className="mt-1 w-full p-2.5 border-2 border-[#232b28] rounded-xl text-sm" placeholder="Describe the issue, impact and useful context." /></label>
              <div className="flex flex-wrap items-center gap-3">
                <label className="civic-btn-secondary px-3 py-2 text-xs font-black flex items-center gap-2 cursor-pointer"><Camera className="w-4 h-4" />Add a photo<input type="file" accept="image/*" capture="environment" className="sr-only" onChange={(event) => choosePhoto(event.target.files?.[0])} /></label>
                {photo && <span className="text-xs font-bold text-[#15803d]">Photo attached</span>}
                <label className="ml-auto flex items-center gap-2 text-xs font-bold"><input type="checkbox" checked={isAnonymous} onChange={(event) => setIsAnonymous(event.target.checked)} /> Submit anonymously</label>
              </div>
              <div className="flex flex-wrap gap-2 pt-2">
                <button type="button" onClick={() => setStep(1)} className="civic-btn-secondary px-4 py-2.5 text-sm font-black">← Back</button>
                <button type="submit" disabled={busy} className="civic-btn-primary px-4 py-2.5 text-sm font-black disabled:opacity-60">{busy ? 'Submitting…' : 'Submit proposal'}</button>
              </div>
            </form>
          )}
        </div>
      ) : (
        <div className="max-h-[34rem] overflow-y-auto space-y-3 pr-1">
          {trending.length === 0 ? <p className="py-8 text-center text-sm font-bold text-[#55694a]">No proposals are available yet.</p> : trending.map((suggestion) => (
            <article key={suggestion.id} className="p-3 sm:p-4 bg-white border-2 border-[#232b28]/20 rounded-xl flex items-start gap-3">
              <div className="text-2xl">{CATEGORIES.find((item) => item.value === suggestion.category)?.icon}</div>
              <div className="min-w-0 flex-1">
                <button type="button" onClick={() => onOpenSuggestion(suggestion)} className="text-left font-black text-sm text-[#19231f] hover:underline">{suggestion.title}</button>
                <p className="mt-1 text-xs text-[#55694a] line-clamp-2">{suggestion.description}</p>
                <div className="mt-2 flex flex-wrap gap-2 text-[10px] font-black uppercase text-[#1e7587]"><span>{getCategoryLabel(suggestion.category)}</span><span>·</span><span>{suggestion.ward_id}</span><span>·</span><span>{suggestion.status.replace(/_/g, ' ')}</span></div>
              </div>
              <button type="button" onClick={() => void handleUpvote(suggestion.id)} className="comic-btn-cream shrink-0 px-2.5 py-2 text-xs font-black flex items-center gap-1"><ThumbsUp className="w-3.5 h-3.5" />{suggestion.upvote_count}</button>
            </article>
          ))}
          <div className="text-[11px] text-[#92400e] font-black flex items-center gap-1"><Flame className="w-3.5 h-3.5" />High support proposals are automatically escalated for priority review.</div>
        </div>
      )}
    </section>
  );
};

export default FieldTelegraphStation;
