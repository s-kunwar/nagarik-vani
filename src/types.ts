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
  | 'REJECTED';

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
