import fs from 'node:fs';
import path from 'node:path';
import type {
  DepartmentPerformanceWeights,
  Suggestion,
  UserRole,
} from '../types.ts';

export interface DepartmentPerformance {
  department: string;
  rank: number;
  overallScore: number;
  slaCompliance: number;
  responsiveness: number;
  resolutionEfficiency: number;
  citizenSatisfaction: number;
  reliability: number;
  totalComplaints: number;
  resolvedComplaints: number;
  overdueComplaints: number;
  reopenedComplaints: number;
  averageAcknowledgementHours: number | null;
  medianAcknowledgementHours: number | null;
  averageResolutionHours: number | null;
  medianResolutionHours: number | null;
  ratingCount: number;
  confidence: 'INSUFFICIENT_DATA' | 'LIMITED' | 'SUFFICIENT';
  rankMovement: number;
  explanation: string;
  categoryBreakdown: Record<string, number>;
  wardBreakdown: Record<string, number>;
}

const WEIGHTS_FILE = path.resolve('department_weights.json');
export let PERFORMANCE_WEIGHTS: DepartmentPerformanceWeights = {
  sla: 30,
  responsiveness: 20,
  resolution: 20,
  satisfaction: 20,
  reliability: 10,
};

try {
  if (fs.existsSync(WEIGHTS_FILE)) {
    const persisted = JSON.parse(fs.readFileSync(WEIGHTS_FILE, 'utf-8')) as DepartmentPerformanceWeights;
    if (Object.values(persisted).every((value) => Number.isFinite(value) && value >= 0) &&
        Object.values(persisted).reduce((sum, value) => sum + value, 0) === 100) {
      PERFORMANCE_WEIGHTS = persisted;
    }
  }
} catch (error) {
  console.warn('[DepartmentPerformance] Could not load weights:', error);
}

export function configurePerformanceWeights(weights: DepartmentPerformanceWeights): DepartmentPerformanceWeights {
  if (Object.values(weights).some((value) => !Number.isFinite(value) || value < 0)) {
    throw new Error('Performance weights must be non-negative numbers.');
  }
  const total = Object.values(weights).reduce((sum, value) => sum + value, 0);
  if (total !== 100) throw new Error('Performance weights must total 100.');
  PERFORMANCE_WEIGHTS = weights;
  const temp = `${WEIGHTS_FILE}.tmp.${Date.now()}`;
  fs.writeFileSync(temp, JSON.stringify(weights, null, 2), 'utf-8');
  fs.renameSync(temp, WEIGHTS_FILE);
  return weights;
}

const clamp = (value: number, minimum = 0, maximum = 100) => Math.min(maximum, Math.max(minimum, value));
const average = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

function inWindow(suggestion: Suggestion, from: Date, to: Date): boolean {
  const created = new Date(suggestion.created_at).getTime();
  return created >= from.getTime() && created <= to.getTime();
}

function acknowledgementHours(suggestion: Suggestion): number | null {
  const events = suggestion.timeline_events || [];
  const ack = events.find((event) => event.event_type === 'COMPLAINT_ACKNOWLEDGED');
  if (!ack) return null;
  return Math.max(0, (new Date(ack.timestamp).getTime() - new Date(suggestion.created_at).getTime()) / 3600000);
}

function resolutionHours(suggestion: Suggestion): number | null {
  if (!['CLOSED', 'RESOLVED_PENDING_CONFIRMATION'].includes(suggestion.status)) return null;
  const resolved = suggestion.actual_resolution_timestamp || suggestion.completion_timestamp;
  if (!resolved) return null;
  return Math.max(0, (new Date(resolved).getTime() - new Date(suggestion.created_at).getTime()) / 3600000);
}

function calculateDepartment(
  department: string,
  allSuggestions: Suggestion[],
  suggestions: Suggestion[],
  previousSuggestions: Suggestion[],
): DepartmentPerformance {
  const resolved = suggestions.filter((item) => item.status === 'CLOSED');
  const eligible = resolved.filter((item) => item.actual_resolution_timestamp || item.completion_timestamp);
  const withinSla = eligible.filter((item) => {
    const resolvedAt = item.actual_resolution_timestamp || item.completion_timestamp;
    return resolvedAt && item.original_deadline
      ? new Date(resolvedAt).getTime() <= new Date(item.original_deadline).getTime()
      : false;
  });
  const slaCompliance = eligible.length ? (withinSla.length / eligible.length) * 100 : 0;

  const acknowledgements = suggestions
    .map(acknowledgementHours)
    .filter((value): value is number => value !== null);
  const resolutions = suggestions
    .map(resolutionHours)
    .filter((value): value is number => value !== null);
  const avgAck = acknowledgements.length ? average(acknowledgements) : null;
  const medAck = median(acknowledgements);
  const avgResolution = resolutions.length ? average(resolutions) : null;
  const medResolution = median(resolutions);

  const responseTargets = suggestions.map((item) => {
    const acknowledgement = acknowledgementHours(item);
    if (acknowledgement === null) return null;
    const categoryTarget = item.category === 'ROADS' ? 72 : item.category === 'STREETLIGHTS' ? 48 : 24;
    return clamp(100 - (acknowledgement / (categoryTarget * 2)) * 100);
  }).filter((value): value is number => value !== null);
  const responsiveness = responseTargets.length ? average(responseTargets) : 0;

  const overdue = suggestions.filter((item) =>
    !['CLOSED', 'REJECTED'].includes(item.status) &&
    item.current_deadline &&
    new Date(item.current_deadline).getTime() < Date.now()
  );
  const resolutionScores = suggestions.map((item) => {
    const hours = resolutionHours(item);
    if (hours !== null && item.sla_policy_snapshot?.duration_hours) {
      return clamp(100 - ((hours / item.sla_policy_snapshot.duration_hours) - 1) * 50);
    }
    if (!['CLOSED', 'REJECTED'].includes(item.status) && item.created_at) {
      const ageHours = Math.max(0, (Date.now() - new Date(item.created_at).getTime()) / 3600000);
      const policyHours = item.sla_policy_snapshot?.duration_hours || 168;
      return clamp(100 - (ageHours / policyHours) * 50);
    }
    return null;
  }).filter((value): value is number => value !== null);
  const resolutionEfficiency = resolutionScores.length ? average(resolutionScores) : 0;

  const feedback = suggestions.flatMap((item) => item.citizen_feedback || []);
  const ratingCount = feedback.length;
  const ratingValues = feedback.map((item) => average([
    item.resolution_quality,
    item.timeliness,
    item.communication,
    item.overall_satisfaction,
  ]));
  const ratingSum = ratingValues.reduce((sum, value) => sum + value, 0);
  const globalMean = 3.5;
  const smoothingStrength = 5;
  const bayesianMean = ratingCount ? (ratingSum + globalMean * smoothingStrength) / (ratingCount + smoothingStrength) : globalMean;
  const citizenSatisfaction = clamp((bayesianMean / 5) * 100);

  const reopened = suggestions.filter((item) =>
    item.status === 'REOPENED' ||
    (item.timeline_events || []).some((event) => event.event_type === 'CITIZEN_REJECTED_RESOLUTION')
  ).length;
  const reopenedRate = eligible.length ? reopened / eligible.length : 0;
  const overdueRate = suggestions.length ? overdue.length / suggestions.length : 0;
  const unjustifiedExtensions = suggestions.reduce((count, item) =>
    count + (item.deadline_extensions || []).filter((extension) =>
      extension.status === 'APPROVED' && !extension.reason.trim()
    ).length, 0);
  const extensionPenalty = suggestions.length ? unjustifiedExtensions / suggestions.length : 0;
  const reliability = clamp(100 - reopenedRate * 40 - overdueRate * 40 - extensionPenalty * 20);

  const sampleSize = suggestions.length;
  const confidence = sampleSize >= 30 && ratingCount >= 5
    ? 'SUFFICIENT'
    : sampleSize >= 10
      ? 'LIMITED'
      : 'INSUFFICIENT_DATA';

  const previousResolved = previousSuggestions.filter((item) => item.status === 'CLOSED');
  const previousEligible = previousResolved.filter((item) => item.actual_resolution_timestamp || item.completion_timestamp);
  const previousWithin = previousEligible.filter((item) => {
    const resolvedAt = item.actual_resolution_timestamp || item.completion_timestamp;
    return resolvedAt && item.original_deadline
      ? new Date(resolvedAt).getTime() <= new Date(item.original_deadline).getTime()
      : false;
  });
  const previousSla = previousEligible.length ? (previousWithin.length / previousEligible.length) * 100 : 0;
  const previousOverallEstimate = clamp(previousSla * 0.3 + (previousEligible.length ? 70 : 50) * 0.7);

  const currentOverall = confidence === 'INSUFFICIENT_DATA'
    ? 0
    : clamp(
      slaCompliance * (PERFORMANCE_WEIGHTS.sla / 100) +
      responsiveness * (PERFORMANCE_WEIGHTS.responsiveness / 100) +
      resolutionEfficiency * (PERFORMANCE_WEIGHTS.resolution / 100) +
      citizenSatisfaction * (PERFORMANCE_WEIGHTS.satisfaction / 100) +
      reliability * (PERFORMANCE_WEIGHTS.reliability / 100)
    );

  const rankMovement = Math.round(currentOverall - previousOverallEstimate);
  const categoryBreakdown = suggestions.reduce<Record<string, number>>((result, item) => {
    result[item.category] = (result[item.category] || 0) + 1;
    return result;
  }, {});
  const wardBreakdown = suggestions.reduce<Record<string, number>>((result, item) => {
    result[item.ward_id] = (result[item.ward_id] || 0) + 1;
    return result;
  }, {});

  const positives: string[] = [];
  const negatives: string[] = [];
  if (slaCompliance >= 75) positives.push('strong SLA compliance');
  if (responsiveness >= 75) positives.push('fast acknowledgement times');
  if (citizenSatisfaction >= 75) positives.push('positive citizen feedback');
  if (slaCompliance < 60) negatives.push('low SLA compliance');
  if (reliability < 70) negatives.push('reopening or overdue issues');
  if (citizenSatisfaction < 60) negatives.push('weak citizen satisfaction');
  const explanation = confidence === 'INSUFFICIENT_DATA'
    ? `${department} does not have enough complaint data for a reliable ranking.`
    : `${department} scored ${Math.round(currentOverall)}/100. ` +
      (positives.length ? `Its ${positives.join(' and ')} contributed positively, ` : 'Its measured components provided limited positive contribution, ') +
      (negatives.length ? `while ${negatives.join(' and ')} reduced the overall rating.` : 'with no major measured weaknesses.');

  return {
    department,
    rank: 0,
    overallScore: Math.round(currentOverall * 10) / 10,
    slaCompliance: Math.round(slaCompliance * 10) / 10,
    responsiveness: Math.round(responsiveness * 10) / 10,
    resolutionEfficiency: Math.round(resolutionEfficiency * 10) / 10,
    citizenSatisfaction: Math.round(citizenSatisfaction * 10) / 10,
    reliability: Math.round(reliability * 10) / 10,
    totalComplaints: sampleSize,
    resolvedComplaints: resolved.length,
    overdueComplaints: overdue.length,
    reopenedComplaints: reopened,
    averageAcknowledgementHours: avgAck === null ? null : Math.round(avgAck * 10) / 10,
    medianAcknowledgementHours: medAck === null ? null : Math.round(medAck * 10) / 10,
    averageResolutionHours: avgResolution === null ? null : Math.round(avgResolution * 10) / 10,
    medianResolutionHours: medResolution === null ? null : Math.round(medResolution * 10) / 10,
    ratingCount,
    confidence,
    rankMovement,
    explanation,
    categoryBreakdown,
    wardBreakdown,
  };
}

export function calculateDepartmentRankings(
  suggestions: Suggestion[],
  options: { ward?: string; department?: string; category?: string; priority?: string; days?: number } = {},
  now = new Date(),
): DepartmentPerformance[] {
  let filtered = [...suggestions];
  if (options.ward) filtered = filtered.filter((item) => item.ward_id === options.ward);
  if (options.department) filtered = filtered.filter((item) => (item.assigned_department || item.sla_policy_snapshot?.department) === options.department);
  if (options.category) filtered = filtered.filter((item) => item.category === options.category);
  if (options.priority) filtered = filtered.filter((item) => item.priority === options.priority);
  const days = options.days && options.days > 0 ? options.days : 90;
  const currentFrom = new Date(now.getTime() - days * 86400000);
  const previousTo = new Date(currentFrom);
  const previousFrom = new Date(previousTo.getTime() - days * 86400000);
  const current = filtered.filter((item) => inWindow(item, currentFrom, now));
  const previous = filtered.filter((item) => inWindow(item, previousFrom, previousTo));

  const departmentNames = Array.from(new Set(filtered
    .map((item) => item.assigned_department || item.sla_policy_snapshot?.department)
    .filter((department): department is string => Boolean(department))));

  const rankings = departmentNames.map((department) => {
    const departmentCurrent = current.filter((item) => (item.assigned_department || item.sla_policy_snapshot?.department) === department);
    const departmentPrevious = previous.filter((item) => (item.assigned_department || item.sla_policy_snapshot?.department) === department);
    return calculateDepartment(department, filtered, departmentCurrent, departmentPrevious);
  });

  rankings.sort((a, b) =>
    b.overallScore - a.overallScore ||
    b.slaCompliance - a.slaCompliance ||
    a.department.localeCompare(b.department)
  );
  rankings.forEach((item, index) => { item.rank = item.confidence === 'INSUFFICIENT_DATA' ? 0 : index + 1; });
  return rankings;
}
