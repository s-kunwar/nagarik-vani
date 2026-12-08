import { fetchWithAuth } from './auth';

export interface DepartmentPerformanceView {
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

export async function loadDepartmentRankings(filters: Record<string, string | number> = {}) {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== '' && value !== undefined) params.set(key, String(value));
  });
  const response = await fetchWithAuth(`/api/departments/rankings${params.size ? `?${params}` : ''}`);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'Could not load department rankings.');
  }
  return response.json() as Promise<{ success: boolean; periodDays: number; weights: Record<string, number>; rankings: DepartmentPerformanceView[] }>;
}

export async function submitComplaintFeedback(
  complaintId: string,
  feedback: {
    resolution_quality: number;
    timeliness: number;
    communication: number;
    overall_satisfaction: number;
    genuinely_resolved: boolean;
    written_feedback?: string;
  },
) {
  const response = await fetchWithAuth(`/api/complaints/${encodeURIComponent(complaintId)}/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(feedback),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'Could not submit complaint feedback.');
  }
  return response.json();
}
