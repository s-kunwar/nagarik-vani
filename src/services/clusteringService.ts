import type { CivicCategory, DuplicateMatch, Suggestion, SuggestionPriority } from '../types.ts';
import { getCivicSuggestions } from './atomicStorage.ts';

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export async function checkNearbyDuplicates(
  lat: number,
  lng: number,
  category: CivicCategory,
  radiusMeters = 100,
  suggestions: Suggestion[] = getCivicSuggestions()
): Promise<DuplicateMatch[]> {
  const candidates: DuplicateMatch[] = [];

  for (const suggestion of suggestions) {
    if (suggestion.category !== category) continue;
    if (suggestion.status === 'CLOSED' || suggestion.status === 'REJECTED') continue;
    const distance = haversineMeters(lat, lng, suggestion.latitude, suggestion.longitude);
    if (distance <= radiusMeters) {
      candidates.push({
        suggestionId: suggestion.id,
        distanceMeters: Number(distance.toFixed(1)),
        title: suggestion.title,
        category: suggestion.category,
      });
    }
  }

  return candidates.sort((a, b) => a.distanceMeters - b.distanceMeters);
}

export function evaluatePriorityEscalation(suggestion: Partial<Suggestion>): SuggestionPriority {
  if ((suggestion.upvote_count ?? 0) >= 25) return 'HIGH_PRIORITY';
  return suggestion.priority === 'HIGH_PRIORITY' ? 'HIGH_PRIORITY' : 'NORMAL';
}

export function getUrgentThreshold(): number {
  return 25;
}
