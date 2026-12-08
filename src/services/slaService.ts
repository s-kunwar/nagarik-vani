import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CivicCategory,
  ComplaintTimelineEvent,
  SlaPause,
  SlaPolicySnapshot,
  Suggestion,
  SuggestionPriority,
  SuggestionStatus,
  SlaStatus,
  UserRole,
} from '../types.ts';

export const SLA_POLICIES: Record<CivicCategory, SlaPolicySnapshot> = {
  WATER_SUPPLY: {
    policy_id: 'SLA-WATER-2D',
    category: 'WATER_SUPPLY',
    department: 'Water Department',
    priority: 'NORMAL',
    duration_hours: 48,
    calculation_mode: 'CALENDAR',
    escalation_thresholds: { approaching_percent: 75, overdue_percent: 100, department_head_hours: 24, administrative_hours: 72 },
  },
  WASTE: {
    policy_id: 'SLA-WASTE-3D',
    category: 'WASTE',
    department: 'Sanitation Department',
    priority: 'NORMAL',
    duration_hours: 72,
    calculation_mode: 'CALENDAR',
    escalation_thresholds: { approaching_percent: 75, overdue_percent: 100, department_head_hours: 24, administrative_hours: 72 },
  },
  ROADS: {
    policy_id: 'SLA-ROADS-7D',
    category: 'ROADS',
    department: 'Public Works Department',
    priority: 'NORMAL',
    duration_hours: 168,
    calculation_mode: 'CALENDAR',
    escalation_thresholds: { approaching_percent: 75, overdue_percent: 100, department_head_hours: 24, administrative_hours: 72 },
  },
  STREETLIGHTS: {
    policy_id: 'SLA-STREETLIGHT-5D',
    category: 'STREETLIGHTS',
    department: 'Electrical Department',
    priority: 'NORMAL',
    duration_hours: 120,
    calculation_mode: 'CALENDAR',
    escalation_thresholds: { approaching_percent: 75, overdue_percent: 100, department_head_hours: 24, administrative_hours: 72 },
  },
};

const DRAINAGE_POLICY: SlaPolicySnapshot = {
  policy_id: 'SLA-DRAINAGE-3D',
  category: 'WASTE',
  department: 'Drainage Department',
  priority: 'NORMAL',
  duration_hours: 72,
  calculation_mode: 'CALENDAR',
  escalation_thresholds: { approaching_percent: 75, overdue_percent: 100, department_head_hours: 24, administrative_hours: 72 },
};

const SLA_POLICIES_FILE = path.resolve('sla_policies.json');
try {
  if (fs.existsSync(SLA_POLICIES_FILE)) {
    const persisted = JSON.parse(fs.readFileSync(SLA_POLICIES_FILE, 'utf-8')) as Partial<Record<CivicCategory, SlaPolicySnapshot>>;
    for (const [category, policy] of Object.entries(persisted)) {
      if (policy) SLA_POLICIES[category as CivicCategory] = policy;
    }
  }
} catch (error) {
  console.warn('[SLA] Could not load persisted SLA policies:', error);
}

export function getDepartmentForCategory(category: CivicCategory): string {
  return SLA_POLICIES[category]?.department || 'Civic Administration';
}

export function resolveSlaPolicy(category: CivicCategory, priority: SuggestionPriority = 'NORMAL'): SlaPolicySnapshot {
  const base = category === 'WASTE' ? DRAINAGE_POLICY : SLA_POLICIES[category];
  const duration_hours = priority === 'HIGH_PRIORITY'
    ? Math.max(24, Math.round(base.duration_hours * 0.5))
    : base.duration_hours;
  return { ...base, priority, duration_hours };
}

export function configureSlaPolicy(category: CivicCategory, updates: {
  duration_hours?: number;
  department?: string;
  calculation_mode?: 'CALENDAR' | 'WORKING_HOURS';
  escalation_thresholds?: SlaPolicySnapshot['escalation_thresholds'];
}): SlaPolicySnapshot {
  const existing = SLA_POLICIES[category];
  const updated: SlaPolicySnapshot = {
    ...existing,
    ...(updates.duration_hours ? { duration_hours: updates.duration_hours } : {}),
    ...(updates.department ? { department: updates.department } : {}),
    ...(updates.calculation_mode ? { calculation_mode: updates.calculation_mode } : {}),
    ...(updates.escalation_thresholds ? { escalation_thresholds: updates.escalation_thresholds } : {}),
  };
  SLA_POLICIES[category] = updated;
  try {
    const tempFile = `${SLA_POLICIES_FILE}.tmp.${Date.now()}`;
    fs.writeFileSync(tempFile, JSON.stringify(SLA_POLICIES, null, 2), 'utf-8');
    fs.renameSync(tempFile, SLA_POLICIES_FILE);
  } catch (error) {
    console.error('[SLA] Could not persist updated policy:', error);
  }
  return updated;
}

export function addCalendarHours(start: string | Date, hours: number): string {
  return new Date(new Date(start).getTime() + hours * 60 * 60 * 1000).toISOString();
}

export function addWorkingHours(start: string | Date, hours: number): string {
  const cursor = new Date(start);
  let remaining = hours;
  while (remaining > 0) {
    if (cursor.getDay() === 0 || cursor.getDay() === 6) {
      cursor.setDate(cursor.getDate() + (cursor.getDay() === 6 ? 2 : 1));
      cursor.setHours(9, 0, 0, 0);
      continue;
    }
    if (cursor.getHours() >= 18) {
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(9, 0, 0, 0);
      continue;
    }
    if (cursor.getHours() < 9) cursor.setHours(9, 0, 0, 0);
    const end = new Date(cursor);
    end.setHours(18, 0, 0, 0);
    const available = (end.getTime() - cursor.getTime()) / 3600000;
    const consumed = Math.min(remaining, available);
    cursor.setTime(cursor.getTime() + consumed * 3600000);
    remaining -= consumed;
  }
  return cursor.toISOString();
}

export function applyPauseTime(deadline: string, pauses: SlaPause[] = []): string {
  let shifted = new Date(deadline).getTime();
  for (const pause of pauses) {
    if (!pause.started_at) continue;
    const end = pause.resumed_at ? new Date(pause.resumed_at).getTime() : Date.now();
    const duration = Math.max(0, end - new Date(pause.started_at).getTime());
    shifted += duration;
  }
  return new Date(shifted).toISOString();
}

export function initializeSla(suggestion: Suggestion): Suggestion {
  if (suggestion.sla_policy_snapshot && suggestion.original_deadline) return suggestion;
  const policy = resolveSlaPolicy(suggestion.category, suggestion.priority);
  const submittedAt = suggestion.created_at || new Date().toISOString();
  const original = policy.calculation_mode === 'WORKING_HOURS'
    ? addWorkingHours(submittedAt, policy.duration_hours)
    : addCalendarHours(submittedAt, policy.duration_hours);
  return {
    ...suggestion,
    assigned_department: suggestion.assigned_department || policy.department,
    sla_policy_snapshot: policy,
    original_deadline: suggestion.original_deadline || original,
    current_deadline: suggestion.current_deadline || original,
    total_elapsed_hours: 0,
    total_paused_hours: 0,
    current_sla_status: 'ON_TRACK',
    escalated_level: 0,
    timeline_events: suggestion.timeline_events || [],
    deadline_extensions: suggestion.deadline_extensions || [],
    sla_pauses: suggestion.sla_pauses || [],
  };
}

export function appendTimelineEvent(
  suggestion: Suggestion,
  eventType: string,
  actorId: string,
  actorRole: UserRole,
  previousStatus: SuggestionStatus | undefined,
  newStatus: SuggestionStatus | undefined,
  publicDescription: string,
  metadata: Record<string, unknown> = {},
  evidenceReference?: string,
): Suggestion {
  const events = suggestion.timeline_events || [];
  const eventKey = `${suggestion.id}:${eventType}:${newStatus || ''}:${previousStatus || ''}`;
  const retryKey = typeof metadata.requestId === 'string'
    ? `${suggestion.id}:${eventType}:${metadata.requestId}`
    : eventKey;
  const duplicate = events.some((event) => event.metadata?.requestId
    ? `${suggestion.id}:${event.event_type}:${event.metadata.requestId}` === retryKey
    : event.event_type === eventType && event.new_status === newStatus && event.timestamp === metadata.timestamp);
  if (duplicate) return suggestion;
  const event: ComplaintTimelineEvent = {
    id: crypto.randomUUID(),
    complaint_id: suggestion.id,
    event_type: eventType,
    previous_status: previousStatus,
    new_status: newStatus,
    timestamp: new Date().toISOString(),
    actor_id: actorId,
    actor_role: actorRole,
    department: suggestion.assigned_department || getDepartmentForCategory(suggestion.category),
    public_description: publicDescription,
    evidence_reference: evidenceReference,
    metadata,
  };
  return { ...suggestion, timeline_events: [...events, event] };
}

export function getSlaView(suggestion: Suggestion, now = new Date()) {
  const initialized = initializeSla(suggestion);
  const submitted = new Date(initialized.created_at).getTime();
  const deadline = new Date(initialized.current_deadline || submitted).getTime();
  const activePaused = (initialized.sla_pauses || []).find((pause) => !pause.resumed_at);
  const pausedHours = (initialized.sla_pauses || []).reduce((total, pause) => {
    const end = pause.resumed_at ? new Date(pause.resumed_at).getTime() : now.getTime();
    return total + Math.max(0, (end - new Date(pause.started_at).getTime()) / 3600000);
  }, 0);
  const elapsedHours = Math.max(0, (now.getTime() - submitted) / 3600000 - pausedHours);
  const durationHours = initialized.sla_policy_snapshot?.duration_hours || 0;
  const percentConsumed = durationHours ? Math.min(100, (elapsedHours / durationHours) * 100) : 0;
  const remainingHours = (deadline - now.getTime()) / 3600000;
  const resolved = ['CLOSED', 'REJECTED'].includes(initialized.status);
  const overdue = !resolved && now.getTime() > deadline;
  const approaching = !resolved && !overdue && percentConsumed >= (initialized.sla_policy_snapshot?.escalation_thresholds.approaching_percent || 75);
  const state: SlaStatus = resolved ? 'RESOLVED' : activePaused ? 'PAUSED' : overdue ? 'OVERDUE' : approaching ? 'APPROACHING' : 'ON_TRACK';
  return {
    state,
    elapsedHours,
    remainingHours,
    pausedHours,
    percentConsumed,
    originalDeadline: initialized.original_deadline,
    currentDeadline: initialized.current_deadline,
  };
}

export function runSlaMonitor(suggestions: Suggestion[], now = new Date()) {
  return suggestions.map((suggestion) => {
    const initialized = initializeSla(suggestion);
    if (['CLOSED', 'REJECTED'].includes(initialized.status)) {
      return { ...initialized, current_sla_status: 'RESOLVED' as const };
    }
    const view = getSlaView(initialized, now);
    let next: Suggestion = {
      ...initialized,
      current_sla_status: view.state,
      total_elapsed_hours: Math.round(view.elapsedHours * 10) / 10,
      total_paused_hours: Math.round(view.pausedHours * 10) / 10,
    };
    const deadline = new Date(next.current_deadline || now).getTime();
    const overdueHours = Math.max(0, (now.getTime() - deadline) / 3600000);
    let level: 0 | 1 | 2 | 3 = next.escalated_level || 0;
    if (overdueHours >= (next.sla_policy_snapshot?.escalation_thresholds.administrative_hours || 72)) level = 3;
    else if (overdueHours >= (next.sla_policy_snapshot?.escalation_thresholds.department_head_hours || 24)) level = 2;
    else if (view.state === 'OVERDUE') level = Math.max(level, 1) as 1;
    if (level > (next.escalated_level || 0)) {
      next = appendTimelineEvent(
        next,
        level >= 3 ? 'COMPLAINT_ESCALATED' : 'COMPLAINT_MARKED_OVERDUE',
        'SYSTEM',
        'SUPER_ADMIN',
        next.status,
        next.status,
        level >= 3
          ? 'The complaint exceeded 72 hours overdue and was escalated to administrative authority.'
          : 'The complaint resolution deadline has passed.',
        { escalation_level: level, responsible_department: next.assigned_department },
      );
      next.escalated_level = level;
      next.escalated_at = now.toISOString();
    }
    return next;
  });
}
