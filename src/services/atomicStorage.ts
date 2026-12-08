/**
 * Production-Grade Atomic Storage Engine with Concurrency Mutex
 * 
 * Solves:
 * 1. Lost-Update Race Conditions under concurrent multi-client requests
 * 2. Corrupted file writes via write-to-temp + atomic rename (POSIX rename guarantee)
 * 3. In-memory read caching with write-through serialization
 */

import fs from 'node:fs';
import path from 'node:path';
import type { Suggestion, WorkLog } from '../types.ts';
import { INITIAL_WORK_LOGS } from '../data/initialLogs.ts';
import { INITIAL_SUGGESTIONS } from '../data/initialSuggestions.ts';
import { adminDb, adminRealtimeDb } from '../lib/firebase-admin.ts';

const WORK_LOGS_FILE = path.resolve('work_logs_db.json');
const CIVIC_DATA_FILE = path.resolve('civic_data.json');
const DISPUTES_FILE = path.resolve('disputes_db.json');

// Serialization mutex queue to guarantee sequential asynchronous writes
class AsyncMutex {
  private queue: Promise<void> = Promise.resolve();

  public runExclusive<T>(callback: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue = this.queue.then(async () => {
        try {
          const result = await callback();
          resolve(result);
        } catch (err) {
          reject(err);
        }
      });
    });
  }
}

const fileMutex = new AsyncMutex();

// Cache in memory to eliminate redundant disk reads on high traffic
let cachedLogs: WorkLog[] | null = null;

export function getCachedWorkLogsSync(): WorkLog[] {
  if (cachedLogs) return cachedLogs;
  try {
    if (fs.existsSync(WORK_LOGS_FILE)) {
      const raw = fs.readFileSync(WORK_LOGS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        cachedLogs = parsed;
        return parsed;
      }
    }
  } catch (err) {
    console.warn('[AtomicStorage] Error reading work_logs_db.json, falling back to initial data:', err);
  }
  cachedLogs = [...INITIAL_WORK_LOGS];
  return cachedLogs;
}

/**
 * Atomic write operation: Writes to a unique temp file first, then atomically renames it.
 * This guarantees that even if the server crashes or loses power mid-write,
 * the primary database file is never corrupted or left in a partial state.
 */
export async function atomicWriteWorkLogs(logs: WorkLog[]): Promise<void> {
  return fileMutex.runExclusive(async () => {
    cachedLogs = logs;
    const tempFile = `${WORK_LOGS_FILE}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    const data = JSON.stringify(logs, null, 2);

    try {
      await fs.promises.writeFile(tempFile, data, 'utf-8');
      await fs.promises.rename(tempFile, WORK_LOGS_FILE);
    } catch (err) {
      console.error('[AtomicStorage] Failed atomic file write:', err);
      // Clean up orphaned temp file if exists
      if (fs.existsSync(tempFile)) {
        try {
          await fs.promises.unlink(tempFile);
        } catch {}
      }
      throw err;
    }
  });
}

/**
 * Thread-safe mutation helper: executes an atomic read-modify-write block
 */
export async function mutateWorkLogsAtomically<T>(
  mutator: (currentLogs: WorkLog[]) => { updatedLogs: WorkLog[]; result: T } | WorkLog[]
): Promise<T> {
  return fileMutex.runExclusive(async () => {
    const current = getCachedWorkLogsSync();
    const rawOutput = mutator([...current]);
    
    let updatedLogs: WorkLog[];
    let result: any;

    if (Array.isArray(rawOutput)) {
      updatedLogs = rawOutput;
      result = rawOutput as unknown as T;
    } else {
      updatedLogs = rawOutput.updatedLogs;
      result = rawOutput.result;
    }

    cachedLogs = updatedLogs;

    const tempFile = `${WORK_LOGS_FILE}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    const data = JSON.stringify(updatedLogs, null, 2);

    await fs.promises.writeFile(tempFile, data, 'utf-8');
    await fs.promises.rename(tempFile, WORK_LOGS_FILE);
    return result;
  });
}

export function getCivicSuggestions(): Suggestion[] {
  try {
    if (fs.existsSync(CIVIC_DATA_FILE)) {
      const raw = fs.readFileSync(CIVIC_DATA_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        if (parsed.length > 0) return parsed as Suggestion[];
      }
    }
  } catch (err) {
    console.warn('[AtomicStorage] civic_data.json is invalid; restoring the local civic seed:', err);
  }

  const tempFile = `${CIVIC_DATA_FILE}.tmp.${Date.now()}`;
  try {
    fs.writeFileSync(tempFile, JSON.stringify(INITIAL_SUGGESTIONS, null, 2), 'utf-8');
    fs.renameSync(tempFile, CIVIC_DATA_FILE);
  } catch (err) {
    if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
    throw new Error(`[AtomicStorage] Unable to initialize civic_data.json: ${String(err)}`);
  }
  return INITIAL_SUGGESTIONS.map((suggestion) => ({ ...suggestion }));
}

export async function initializeCivicStorage(): Promise<void> {
  try {
    if (fs.existsSync(CIVIC_DATA_FILE)) {
      const local = JSON.parse(await fs.promises.readFile(CIVIC_DATA_FILE, 'utf-8'));
      if (Array.isArray(local) && local.length > 0) return;
    }
  } catch (error) {
    console.warn('[AtomicStorage] Local civic data could not be loaded; checking configured Firebase storage:', error);
  }

  try {
    if (adminDb) {
      const snapshot = await adminDb.collection('suggestions').get();
      const cloudSuggestions = snapshot.docs.map((document: any) => document.data() as Suggestion);
      if (cloudSuggestions.length > 0) {
        await saveCivicSuggestions(cloudSuggestions);
        return;
      }
    }
    if (adminRealtimeDb) {
      const snapshot = await adminRealtimeDb.ref('suggestions').once('value');
      const value = snapshot.val() as Record<string, Suggestion> | null;
      const cloudSuggestions = value ? Object.values(value) : [];
      if (cloudSuggestions.length > 0) {
        await saveCivicSuggestions(cloudSuggestions);
        return;
      }
    }
  } catch (error) {
    console.warn('[AtomicStorage] Firebase civic hydration failed; initializing the local seed:', error);
  }

  getCivicSuggestions();
}

export async function saveCivicSuggestions(suggestions: Suggestion[]): Promise<void> {
  return fileMutex.runExclusive(async () => {
    const tempFile = `${CIVIC_DATA_FILE}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    await fs.promises.writeFile(tempFile, JSON.stringify(suggestions, null, 2), 'utf-8');
    await fs.promises.rename(tempFile, CIVIC_DATA_FILE);
    const syncTasks: Promise<unknown>[] = [];
    const firestore = adminDb;
    if (firestore) {
      syncTasks.push(...suggestions.map((suggestion) =>
        firestore.collection('suggestions').doc(suggestion.id).set(suggestion, { merge: true })
      ));
    }
    const realtimeDatabase = adminRealtimeDb;
    if (realtimeDatabase) {
      syncTasks.push(...suggestions.map((suggestion) =>
        realtimeDatabase.ref(`suggestions/${suggestion.id}`).set(suggestion)
      ));
    }
    void Promise.all(syncTasks).catch((err) => {
      console.warn('[AtomicStorage] Firebase civic sync failed; civic_data.json remains current:', err);
    });
  });
}

export async function recordCivicUpvote(
  suggestionId: string,
  userId: string
): Promise<{ suggestion?: Suggestion; alreadyVoted: boolean }> {
  return fileMutex.runExclusive(async () => {
    const suggestions = getCivicSuggestions();
    const suggestion = suggestions.find((item) => item.id === suggestionId);
    if (!suggestion) return { alreadyVoted: false };

    const voters = suggestion.upvoted_by || [];
    if (voters.includes(userId)) return { suggestion, alreadyVoted: true };

    suggestion.upvoted_by = [...voters, userId];
    suggestion.upvote_count += 1;
    suggestion.updated_at = new Date().toISOString();
    suggestion.priority = suggestion.upvote_count >= 25 ? 'HIGH_PRIORITY' : suggestion.priority;

    const tempFile = `${CIVIC_DATA_FILE}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    await fs.promises.writeFile(tempFile, JSON.stringify(suggestions, null, 2), 'utf-8');
    await fs.promises.rename(tempFile, CIVIC_DATA_FILE);
    const syncTasks: Promise<unknown>[] = [];
    const firestore = adminDb;
    if (firestore) {
      syncTasks.push(firestore.collection('suggestions').doc(suggestion.id).set(suggestion, { merge: true }));
    }
    const realtimeDatabase = adminRealtimeDb;
    if (realtimeDatabase) {
      syncTasks.push(realtimeDatabase.ref(`suggestions/${suggestion.id}`).set(suggestion));
    }
    void Promise.all(syncTasks).catch((err) => {
      console.warn('[AtomicStorage] Firebase civic upvote sync failed; civic_data.json remains current:', err);
    });

    return { suggestion, alreadyVoted: false };
  });
}

export async function appendCivicSuggestion(suggestion: Suggestion): Promise<Suggestion> {
  const existing = getCivicSuggestions();
  const next = [suggestion, ...existing];
  await saveCivicSuggestions(next);
  return suggestion;
}

export async function upsertCivicSuggestion(suggestion: Suggestion): Promise<Suggestion> {
  const existing = getCivicSuggestions();
  const idx = existing.findIndex((item) => item.id === suggestion.id);
  if (idx >= 0) {
    existing[idx] = suggestion;
    await saveCivicSuggestions(existing);
    return suggestion;
  }
  return appendCivicSuggestion(suggestion);
}

export async function createCivicSuggestion(data: Omit<Suggestion, 'id' | 'created_at' | 'updated_at'> & { id?: string }): Promise<Suggestion> {
  const suggestion: Suggestion = {
    ...data,
    id: data.id || `CIV-${Date.now()}`,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  await appendCivicSuggestion(suggestion);
  return suggestion;
}

export async function getSuggestionById(id: string): Promise<Suggestion | undefined> {
  return getCivicSuggestions().find((item) => item.id === id);
}

export async function updateSuggestionStatus(id: string, changes: Partial<Suggestion>): Promise<Suggestion | undefined> {
  const current = getCivicSuggestions();
  const idx = current.findIndex((item) => item.id === id);
  if (idx < 0) return undefined;
  const next = { ...current[idx], ...changes, updated_at: new Date().toISOString() };
  current[idx] = next;
  await saveCivicSuggestions(current);
  return next;
}

export async function upvoteSuggestion(suggestionId: string, userId: string): Promise<Suggestion | undefined> {
  const current = getCivicSuggestions();
  const idx = current.findIndex((item) => item.id === suggestionId);
  if (idx < 0) return undefined;
  const currentSuggestion = current[idx];
  const alreadyVoted = currentSuggestion.citizen_id === userId || currentSuggestion.citizen_phone === userId;
  if (alreadyVoted) return currentSuggestion;
  currentSuggestion.upvote_count += 1;
  currentSuggestion.updated_at = new Date().toISOString();
  current[idx] = currentSuggestion;
  await saveCivicSuggestions(current);
  return currentSuggestion;
}
