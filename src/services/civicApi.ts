import type { CivicCategory, Suggestion, SuggestionStatus } from '../types';
import { INITIAL_SUGGESTIONS } from '../data/initialSuggestions';
import { fetchWithAuth } from './auth';
import { appendOfflineWal } from './offlineWal';

const STORAGE_KEY = 'nagarik_vani_suggestions_v1';
const VOTES_KEY = 'nagarik_vani_local_votes_v1';

export type NewSuggestion = Pick<
  Suggestion,
  'title' | 'description' | 'category' | 'ward_id' | 'latitude' | 'longitude' | 'address_text' | 'citizen_id' | 'citizen_phone' | 'is_anonymous'
> & Partial<Pick<Suggestion, 'before_image_url'>>;

function readLocalSuggestions(): Suggestion[] {
  if (typeof localStorage === 'undefined') return INITIAL_SUGGESTIONS;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return INITIAL_SUGGESTIONS;
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed as Suggestion[] : INITIAL_SUGGESTIONS;
  } catch (error) {
    console.warn('[CivicAPI] Could not read local suggestion cache:', error);
    return INITIAL_SUGGESTIONS;
  }
}

function writeLocalSuggestions(suggestions: Suggestion[]): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(suggestions));
}

export async function loadCivicSuggestions(): Promise<Suggestion[]> {
  try {
    const response = await fetchWithAuth('/api/suggestions');
    if (!response.ok) throw new Error(`Suggestion request failed (${response.status})`);
    const data = await response.json() as { suggestions?: Suggestion[] };
    if (!Array.isArray(data.suggestions)) throw new Error('Suggestion response has an invalid shape');
    writeLocalSuggestions(data.suggestions);
    return data.suggestions;
  } catch (error) {
    console.warn('[CivicAPI] Using local suggestion cache:', error);
    return readLocalSuggestions();
  }
}

export async function submitCivicSuggestion(input: NewSuggestion): Promise<{ suggestion?: Suggestion; duplicates?: Array<{ suggestionId: string; distanceMeters: number; title: string; category: Suggestion['category'] }> }> {
  try {
    const response = await fetchWithAuth('/api/suggestions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const data = await response.json();
    if (response.status === 409) {
      return { duplicates: data.duplicateCandidates || [] };
    }
    if (!response.ok || !data.suggestion) {
      throw new Error(data.error || `Suggestion submission failed (${response.status})`);
    }
    const suggestions = [data.suggestion as Suggestion, ...readLocalSuggestions().filter((item) => item.id !== data.suggestion.id)];
    writeLocalSuggestions(suggestions);
    return { suggestion: data.suggestion as Suggestion };
  } catch (error) {
    if (typeof navigator !== 'undefined' && navigator.onLine) throw error;

    const now = new Date().toISOString();
    const suggestionId = `CIV-${Date.now()}`;
    await appendOfflineWal('SUBMIT_SUGGESTION', input.citizen_phone, {
      latitude: input.latitude,
      longitude: input.longitude,
      civicSuggestion: {
        suggestion_id: suggestionId,
        title: input.title,
        description: input.description,
        category: input.category,
        ward_id: input.ward_id,
        latitude: input.latitude,
        longitude: input.longitude,
        address_text: input.address_text,
        is_anonymous: input.is_anonymous,
      },
    });
    const suggestion: Suggestion = {
      ...input,
      id: suggestionId,
      status: 'SUBMITTED',
      priority: 'NORMAL',
      upvote_count: 0,
      created_at: now,
      updated_at: now,
    };
    writeLocalSuggestions([suggestion, ...readLocalSuggestions()]);
    return { suggestion };
  }
}

export async function upvoteCivicSuggestion(id: string): Promise<Suggestion> {
  const response = await fetchWithAuth(`/api/suggestions/${encodeURIComponent(id)}/upvote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  if (response.ok) {
    const data = await response.json() as { suggestion: Suggestion };
    return data.suggestion;
  }
  if (response.status !== 404 && response.status !== 409 && typeof navigator !== 'undefined' && !navigator.onLine) {
    return upvoteLocal(id);
  }
  const data = await response.json().catch(() => ({}));
  throw new Error(data.message || data.error || `Upvote failed (${response.status})`);
}

function upvoteLocal(id: string): Suggestion {
  const userId = localStorage.getItem('nagarik_vani_user_id') || 'citizen-demo';
  const votes: string[] = JSON.parse(localStorage.getItem(VOTES_KEY) || '[]');
  if (votes.includes(`${id}:${userId}`)) throw new Error('You have already upvoted this ticket.');
  const suggestion = readLocalSuggestions().find((item) => item.id === id);
  if (!suggestion) throw new Error('Suggestion not found.');
  votes.push(`${id}:${userId}`);
  localStorage.setItem(VOTES_KEY, JSON.stringify(votes));
  suggestion.upvote_count += 1;
  if (suggestion.upvote_count >= 25) suggestion.priority = 'HIGH_PRIORITY';
  suggestion.updated_at = new Date().toISOString();
  writeLocalSuggestions(readLocalSuggestions().map((item) => item.id === id ? suggestion : item));
  return suggestion;
}

export async function updateCivicSuggestion(
  id: string,
  status: SuggestionStatus,
  updates: Partial<Suggestion> = {}
): Promise<Suggestion> {
  const response = await fetchWithAuth(`/api/suggestions/${encodeURIComponent(id)}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, ...updates }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `Status update failed (${response.status})`);
  }
  const data = await response.json() as { suggestion: Suggestion };
  writeLocalSuggestions(readLocalSuggestions().map((item) => item.id === id ? data.suggestion : item));
  return data.suggestion;
}

export async function loadComplaintTimeline(id: string): Promise<{
  complaint: {
    id: string;
    submittedAt: string;
    department?: string;
    status: SuggestionStatus;
    originalDeadline?: string;
    currentDeadline?: string;
    sla: {
      state: 'ON_TRACK' | 'APPROACHING' | 'OVERDUE' | 'PAUSED' | 'RESOLVED';
      elapsedHours: number;
      remainingHours: number;
      pausedHours: number;
      percentConsumed: number;
    };
  };
  timeline: Array<{
    id: string;
    event_type: string;
    timestamp: string;
    public_description: string;
    evidence_reference?: string;
  }>;
}> {
  const response = await fetchWithAuth(`/api/suggestions/${encodeURIComponent(id)}/timeline`);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'Could not load complaint timeline.');
  }
  return response.json();
}

export function getCategoryLabel(category: CivicCategory): string {
  return ({
    ROADS: 'Roads',
    WASTE: 'Waste',
    STREETLIGHTS: 'Streetlights',
    WATER_SUPPLY: 'Water supply',
  })[category];
}
