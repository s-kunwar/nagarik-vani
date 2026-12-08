export type SupportedLanguage = 'en' | 'kn' | 'te' | 'ta' | 'ml' | 'hi';

export type UserRole =
  | 'CITIZEN'
  | 'WARD_COUNCILLOR'
  | 'DEPARTMENT_HEAD'
  | 'SUPER_ADMIN';

export type CivicCategory = 'ROADS' | 'WASTE' | 'STREETLIGHTS' | 'WATER_SUPPLY';
export type SuggestionPriority = 'NORMAL' | 'HIGH_PRIORITY';
export type SuggestionStatus =
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'IN_PROGRESS'
  | 'RESOLVED_PENDING_CONFIRMATION'
  | 'CLOSED'
  | 'REJECTED'
  | 'REOPENED';

export type SlaStatus = 'ON_TRACK' | 'APPROACHING' | 'OVERDUE' | 'PAUSED' | 'RESOLVED';

export interface CitizenComplaintFeedback {
  id: string;
  complaint_id: string;
  citizen_id: string;
  resolution_quality: number;
  timeliness: number;
  communication: number;
  overall_satisfaction: number;
  genuinely_resolved: boolean;
  written_feedback?: string;
  created_at: string;
}

export interface DepartmentPerformanceWeights {
  sla: number;
  responsiveness: number;
  resolution: number;
  satisfaction: number;
  reliability: number;
}

export interface ComplaintTimelineEvent {
  id: string;
  complaint_id: string;
  event_type: string;
  previous_status?: SuggestionStatus;
  new_status?: SuggestionStatus;
  timestamp: string;
  actor_id: string;
  actor_role: UserRole;
  department: string;
  public_description: string;
  evidence_reference?: string;
  metadata?: Record<string, unknown>;
}

export interface SlaPolicySnapshot {
  policy_id: string;
  category: CivicCategory;
  department: string;
  priority: SuggestionPriority;
  duration_hours: number;
  calculation_mode: 'CALENDAR' | 'WORKING_HOURS';
  escalation_thresholds: {
    approaching_percent: number;
    overdue_percent: number;
    department_head_hours: number;
    administrative_hours: number;
  };
}

export interface DeadlineExtension {
  id: string;
  requested_by: string;
  requested_by_role: UserRole;
  reason: string;
  requested_duration_hours: number;
  requested_at: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  decided_by?: string;
  decided_at?: string;
  previous_deadline: string;
  new_deadline?: string;
}

export interface SlaPause {
  id: string;
  reason: string;
  started_at: string;
  resumed_at?: string;
  initiated_by: string;
  initiated_by_role: UserRole;
  duration_hours?: number;
}

export type VerificationStatus = 
  | 'location_submitted' 
  | 'location_matched' 
  | 'attendance_acknowledged' 
  | 'attendance_disputed'
  | 'verified' // legacy support
  | 'pending'
  | 'disputed';

export interface UserProfile {
  uid: string;
  phone: string;
  name: string;
  ward_id: string;
  role: UserRole;
  is_verified_voter: boolean;
  created_at: string;
}

export interface Suggestion {
  id: string;
  title: string;
  description: string;
  category: CivicCategory;
  ward_id: string;
  latitude: number;
  longitude: number;
  address_text: string;
  status: SuggestionStatus;
  priority: SuggestionPriority;
  upvote_count: number;
  upvoted_by?: string[];
  citizen_id: string;
  citizen_phone: string;
  is_anonymous: boolean;
  evidence_photo_url?: string;
  created_at: string;
  updated_at: string;
  resolved_by_officer_id?: string;
  before_image_url?: string;
  after_image_url?: string;
  officer_notes?: string;
  citizen_confirmed?: boolean;
  digital_signature_hash?: string;
  completion_timestamp?: string;
  assigned_department?: string;
  assigned_officer_id?: string;
  sla_policy_snapshot?: SlaPolicySnapshot;
  original_deadline?: string;
  current_deadline?: string;
  actual_resolution_timestamp?: string;
  total_elapsed_hours?: number;
  total_paused_hours?: number;
  current_sla_status?: SlaStatus;
  escalated_level?: 0 | 1 | 2 | 3;
  escalated_at?: string;
  timeline_events?: ComplaintTimelineEvent[];
  deadline_extensions?: DeadlineExtension[];
  sla_pauses?: SlaPause[];
  citizen_feedback?: CitizenComplaintFeedback[];
}

export interface Upvote {
  id: string;
  suggestion_id: string;
  user_id: string;
  created_at: string;
}

export interface ResolutionProof {
  suggestion_id: string;
  resolved_by_officer_id: string;
  before_image_url: string;
  after_image_url: string;
  officer_notes: string;
  citizen_confirmed: boolean;
  completion_timestamp: string;
  digital_signature_hash: string;
}

export interface WardSummaryProjection {
  ward_id: string;
  total_issues: number;
  resolved_rate: number;
  category_breakdown: Record<string, number>;
  high_priority_escalations: number;
  updated_at: string;
}

export interface DuplicateMatch {
  suggestionId: string;
  distanceMeters: number;
  title: string;
  category: CivicCategory;
}

export interface WorkLog {
  id: string;
  phone_number: string;
  worker_id?: string | number;
  latitude: number | null;
  longitude: number | null;
  message_type?: 'location' | 'text';
  raw_message: string;
  estimated_wage: number;
  agreed_wage?: number;
  agreed_daily_wage?: number;
  actual_wage_earned?: number;
  amount_paid?: number;
  outstanding_amount?: number;
  hours_worked?: number;
  created_at: string;
  date?: string;
  worker_name?: string;
  location_name?: string;
  location_method?: 'gps_device' | 'manual_preset' | 'telegraph';
  status: VerificationStatus;
  verification_status: VerificationStatus;
  verification_token: string;
  verification_hash?: string;
  token_hash?: string;
  verified_by?: number | null;
  verified_at?: string | null;
  is_demo?: boolean;
  dispute_case_id?: string;

  // Dual-Punch Shift Duration & Anti-Punch-and-Run Telemetry
  check_in_time?: string;
  check_out_time?: string;
  shift_status?: 'active_in_progress' | 'completed' | 'half_day' | 'overtime';
  gps_accuracy_meters?: number;
  telemetry_source?: 'hardware_gps' | 'cell_triangulated' | 'manual_preset' | 'telegraph';

  // Section 121 BSA / Estoppel 2-Hour Employer Acquiescence Window
  employer_notified_at?: string;
  dispute_window_expires_at?: string;
  estoppel_active?: boolean;

  // Section 9 & 11 BSA Corroborative Evidence
  peer_quorum_count?: number;

  // Tangible Work Proof Artifacts
  work_photo_url?: string;
  work_photo_hash?: string;

  // Section 63 BSA Custodian Certificate
  custodian_cert_id?: string;
  statutory_rule?: string;
}

export interface WorkerSummary {
  phoneNumber: string;
  totalDays: number; // Unique workdays
  totalEarnings: number;
  totalPaid: number;
  outstandingAmount: number;
  lastActive: string;
  locations: string[];
}

export interface DisputeRecord {
  id: string; // Case ID SS-XXXX
  workerPhone: string;
  contractorName: string;
  claimedAmount: number;
  workLocation?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  status: 'registered' | 'under_review' | 'assigned_to_ngo' | 'resolved';
  assignedTo?: string | null;
  isDemo?: boolean;
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'bot';
  text: string;
  timestamp: string;
  isLocationPin?: boolean;
  latitude?: number;
  longitude?: number;
  locationName?: string;
}

export interface CurrentUser {
  uid: string;
  email: string;
  name: string;
  role: UserRole;
  phoneNumber?: string;
}

export interface RegisteredLabour {
  id: string; // e.g. "SHR-2026-0814"
  name: string;
  phoneNumber: string;
  trade: string; // Mason, Helper, Carpenter, Painter, Electrician, Plumber, Loader, Bar Bender, etc.
  dailyWage: number;
  worksite: string;
  emergencyContact?: string;
  aadhaarLastFour?: string;
  registeredAt: string;
  notes?: string;
}

export interface ShiftState {
  isActive: boolean;
  shiftLogId?: string;
  checkInTime?: string;
  worksite?: string;
  elapsedHours?: number;
  projectedWage?: number;
  hourlyRate?: number;
}
