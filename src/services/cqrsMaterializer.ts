import type { Suggestion, WardSummaryProjection, WorkLog, WorkerSummary } from '../types.ts';
import { adminDb } from '../lib/firebase-admin.ts';
import { getCachedWorkLogsSync, getCivicSuggestions } from './atomicStorage.ts';

// In-memory cache for O(1) instantaneous passbook reads
const summaryCache = new Map<string, WorkerSummary>();

/**
 * Updates or increments the materialized summary for a worker when a log is committed.
 * Adheres to CQRS principles: write model updates read projection asynchronously.
 */
export async function updateWorkerMaterializedSummary(log: WorkLog): Promise<WorkerSummary> {
  const phone = log.phone_number;
  const allLogs = getCachedWorkLogsSync();
  const workerLogs = allLogs.filter((l) => l.phone_number === phone);
  if (!workerLogs.some((l) => l.id === log.id)) {
    workerLogs.push(log);
  }

  // Compute summary from worker's logs
  const uniqueDates = new Set(workerLogs.map((l) => (l.date || l.created_at || '').slice(0, 10)));
  const totalDays = uniqueDates.size;
  const totalEarnings = workerLogs.reduce(
    (acc, curr) => acc + (Number(curr.actual_wage_earned ?? curr.estimated_wage) || 600),
    0
  );
  const totalPaid = workerLogs.reduce((acc, curr) => acc + (Number(curr.amount_paid) || 0), 0);
  const outstandingAmount = Math.max(0, totalEarnings - totalPaid);
  const locations = Array.from(new Set(workerLogs.map((l) => l.location_name).filter((loc): loc is string => Boolean(loc))));
  const lastActive = workerLogs.length > 0 ? workerLogs[0].created_at : new Date().toISOString();

  const summary: WorkerSummary = {
    phoneNumber: phone,
    totalDays,
    totalEarnings,
    totalPaid,
    outstandingAmount,
    lastActive,
    locations,
  };

  // 1. Update in-memory fast tier
  summaryCache.set(phone, summary);

  // 2. Persist to Firestore Hot Tier in background (non-blocking)
  if (adminDb) {
    try {
      const sanitizedPhone = phone.replace(/[^a-zA-Z0-9_+]/g, '_');
      await adminDb.collection('worker_summaries').doc(sanitizedPhone).set({
        ...summary,
        lastUpdated: new Date().toISOString(),
      }, { merge: true });
    } catch (err: any) {
      // Non-fatal if offline or Firestore permissions pending
      console.warn(`[CQRS] Firestore projection sync note for ${phone}:`, err.message || err);
    }
  }

  return summary;
}

/**
 * Retrieve the pre-computed materialized summary in O(1) time.
 */
export async function getMaterializedSummary(phoneNumber: string): Promise<WorkerSummary> {
  // Check fast cache first
  const cached = summaryCache.get(phoneNumber);
  if (cached) {
    return cached;
  }

  // Check Firestore Hot Tier
  if (adminDb) {
    try {
      const sanitizedPhone = phoneNumber.replace(/[^a-zA-Z0-9_+]/g, '_');
      const snap = await adminDb.collection('worker_summaries').doc(sanitizedPhone).get();
      if (snap.exists) {
        const data = snap.data() as WorkerSummary;
        summaryCache.set(phoneNumber, data);
        return data;
      }
    } catch (err) {
      // Fall through to calculation
    }
  }

  // Cold calculation fallback and cache populate
  const allLogs = getCachedWorkLogsSync();
  const workerLogs = allLogs.filter((l) => l.phone_number === phoneNumber);

  const uniqueDates = new Set(workerLogs.map((l) => (l.date || l.created_at || '').slice(0, 10)));
  const totalDays = uniqueDates.size;
  const totalEarnings = workerLogs.reduce(
    (acc, curr) => acc + (Number(curr.actual_wage_earned ?? curr.estimated_wage) || 600),
    0
  );
  const totalPaid = workerLogs.reduce((acc, curr) => acc + (Number(curr.amount_paid) || 0), 0);
  const outstandingAmount = Math.max(0, totalEarnings - totalPaid);
  const locations = Array.from(new Set(workerLogs.map((l) => l.location_name).filter((loc): loc is string => Boolean(loc))));
  const lastActive = workerLogs.length > 0 ? workerLogs[0].created_at : new Date().toISOString();

  const summary: WorkerSummary = {
    phoneNumber,
    totalDays,
    totalEarnings,
    totalPaid,
    outstandingAmount,
    lastActive,
    locations,
  };

  summaryCache.set(phoneNumber, summary);
  return summary;
}

/**
 * Bulk warm-up all worker summaries on boot.
 */
export function warmupSummaries(logs: WorkLog[]): void {
  const phoneNumbers = new Set(logs.map((l) => l.phone_number));
  for (const phone of phoneNumbers) {
    const workerLogs = logs.filter((l) => l.phone_number === phone);
    const uniqueDates = new Set(workerLogs.map((l) => (l.date || l.created_at || '').slice(0, 10)));
    const totalDays = uniqueDates.size;
    const totalEarnings = workerLogs.reduce(
      (acc, curr) => acc + (Number(curr.actual_wage_earned ?? curr.estimated_wage) || 600),
      0
    );
    const totalPaid = workerLogs.reduce((acc, curr) => acc + (Number(curr.amount_paid) || 0), 0);
    const outstandingAmount = Math.max(0, totalEarnings - totalPaid);
    const locations = Array.from(new Set(workerLogs.map((l) => l.location_name).filter((loc): loc is string => Boolean(loc))));
    const lastActive = workerLogs.length > 0 ? workerLogs[0].created_at : new Date().toISOString();

    summaryCache.set(phone, {
      phoneNumber: phone,
      totalDays,
      totalEarnings,
      totalPaid,
      outstandingAmount,
      lastActive,
      locations,
    });
  }
}

export function buildWardProjection(wardId: string, suggestions: Suggestion[] = getCivicSuggestions()): WardSummaryProjection {
  const wardIssues = suggestions.filter((item) => item.ward_id === wardId);
  const categoryBreakdown: Record<string, number> = { ROADS: 0, WASTE: 0, STREETLIGHTS: 0, WATER_SUPPLY: 0 };
  let resolved = 0;
  let highPriority = 0;
  for (const suggestion of wardIssues) {
    categoryBreakdown[suggestion.category] = (categoryBreakdown[suggestion.category] || 0) + 1;
    if (suggestion.status === 'CLOSED' || suggestion.status === 'RESOLVED_PENDING_CONFIRMATION') resolved++;
    if (suggestion.priority === 'HIGH_PRIORITY' || suggestion.upvote_count >= 25) highPriority++;
  }

  const total_issues = wardIssues.length;
  const resolved_rate = total_issues > 0 ? Number(((resolved / total_issues) * 100).toFixed(2)) : 0;

  return {
    ward_id: wardId,
    total_issues: total_issues,
    resolved_rate: resolved_rate,
    category_breakdown: categoryBreakdown,
    high_priority_escalations: highPriority,
    updated_at: new Date().toISOString(),
  };
}

export async function updateWardMaterializedSummary(wardId: string, suggestions: Suggestion[] = getCivicSuggestions()): Promise<WardSummaryProjection> {
  const summary = buildWardProjection(wardId, suggestions);
  if (adminDb) {
    try {
      await adminDb.collection('ward_summary_projections').doc(wardId).set(summary, { merge: true });
    } catch (err) {
      console.warn('[CQRS] Ward projection sync note:', err);
    }
  }
  return summary;
}

export async function getWardSummary(wardId: string): Promise<WardSummaryProjection> {
  const summary = buildWardProjection(wardId);
  if (adminDb) {
    try {
      const snap = await adminDb.collection('ward_summary_projections').doc(wardId).get();
      if (snap.exists) {
        return snap.data() as WardSummaryProjection;
      }
    } catch (err) {
      console.warn('[CQRS] Ward summary read note:', err);
    }
  }
  return summary;
}
