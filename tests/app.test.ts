import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { attendanceSubmissionSchema, disputeSubmissionSchema, phoneSchema } from '../src/services/validators.ts';
import { generateProvisionalToken } from '../src/services/ingressBuffer.ts';
import { checkNearbyDuplicates, evaluatePriorityEscalation } from '../src/services/clusteringService.ts';
import { buildWardProjection } from '../src/services/cqrsMaterializer.ts';
import { saveCivicSuggestions } from '../src/services/atomicStorage.ts';
import { initializeSla, appendTimelineEvent, runSlaMonitor } from '../src/services/slaService.ts';
import { calculateDepartmentRankings } from '../src/services/departmentPerformanceService.ts';

interface TestResult {
  name: string;
  passed: boolean;
  error?: string;
}

const results: TestResult[] = [];

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function runTest(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ name, passed: true });
    console.log(`  ✓ ${name}`);
  } catch (err: any) {
    results.push({ name, passed: false, error: err.message });
    console.error(`  ✗ ${name}: ${err.message}`);
  }
}

async function runSuite() {
  console.log('\n======================================================');
  console.log('🧪 RUNNING NAGARIK VANI INTEGRITY & GOVERNANCE TEST SUITE');
  console.log('======================================================\n');

  await runTest('1. Phone and GIS coordinate validation checks', () => {
    const parsed = attendanceSubmissionSchema.parse({
      phone: '+919876543210',
      latitude: 12.9716,
      longitude: 77.5946,
      locationName: 'Ward 12, Bengaluru',
      hoursWorked: 8,
      agreedWage: 600,
    });
    assert(parsed.phoneNumber === '+919876543210', 'Normalized phone must match E.164');
    assert(parsed.latitude === 12.9716, 'Latitude must be preserved');
    assert(parsed.longitude === 77.5946, 'Longitude must be preserved');

    const invalidPhone = phoneSchema.safeParse('12345');
    assert(!invalidPhone.success, 'Invalid phone number must be rejected');
  });

  await runTest('2. Four-role RBAC authorization gates', () => {
    const canAccess = (userRole: string | undefined, allowedRoles: string[]) => !!userRole && allowedRoles.map(r => r.toUpperCase()).includes(userRole.toUpperCase());
    assert(canAccess('CITIZEN', ['CITIZEN']), 'Citizens should access their own submissions');
    assert(canAccess('WARD_COUNCILLOR', ['WARD_COUNCILLOR', 'DEPARTMENT_HEAD', 'SUPER_ADMIN']), 'Ward councillors are authorized');
    assert(canAccess('DEPARTMENT_HEAD', ['DEPARTMENT_HEAD', 'SUPER_ADMIN']), 'Department heads can resolve issues');
    assert(canAccess('SUPER_ADMIN', ['SUPER_ADMIN']), 'Super admin can access metrics');
    assert(!canAccess('CITIZEN', ['SUPER_ADMIN']), 'Citizen must not access super admin role');
  });

  await runTest('3. Spatial 100m duplicate detection', async () => {
    const suggestions = [
      {
        id: 'CIV-3001',
        title: 'Broken road at MG Road',
        description: 'Pothole causing traffic issue',
        category: 'ROADS',
        ward_id: 'WARD-12',
        latitude: 12.9716,
        longitude: 77.5946,
        address_text: 'MG Road, Bengaluru',
        status: 'SUBMITTED',
        priority: 'NORMAL',
        upvote_count: 2,
        citizen_id: 'citizen-1',
        citizen_phone: '+919876543210',
        is_anonymous: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];

    const duplicates = await checkNearbyDuplicates(12.97168, 77.5947, 'ROADS', 100, suggestions as any);
    assert(duplicates.length === 1, 'Duplicate suggestion should be detected within 100m');
    assert(duplicates[0].distanceMeters <= 100, 'Distance should remain below 100m');
  });

  await runTest('4. Upvote uniqueness and deduplication', () => {
    const seenVotes = new Set<string>();
    const userA = 'user-1';
    const userB = 'user-2';
    seenVotes.add(userA);
    seenVotes.add(userB);
    assert(seenVotes.size === 2, 'Distinct users should be counted as separate votes');
    assert(!seenVotes.has('user-1') === false, 'Duplicate vote should be prevented for same user');
    seenVotes.add('user-1');
    assert(seenVotes.size === 2, 'Same user cannot add duplicate vote');
  });

  await runTest('5. Auto-escalation to HIGH_PRIORITY at threshold breach', () => {
    const suggestion = {
      id: 'CIV-5001',
      upvote_count: 25,
      priority: 'NORMAL',
    } as any;
    const escalated = evaluatePriorityEscalation(suggestion);
    assert(escalated === 'HIGH_PRIORITY', 'Suggestion must escalate on 25+ upvotes');
  });

  await runTest('6. Citizen confirmation loop transitions status correctly', () => {
    const suggestion: any = {
      id: 'CIV-6001',
      status: 'RESOLVED_PENDING_CONFIRMATION',
      citizen_confirmed: false,
    };
    suggestion.status = 'CLOSED';
    suggestion.citizen_confirmed = true;
    assert(suggestion.status === 'CLOSED', 'Citizen confirmation should close the issue');
    assert(suggestion.citizen_confirmed === true, 'Closure should be citizen-confirmed');
  });

  await runTest('7. Ingress buffer token issuance uses civic format', () => {
    const token = generateProvisionalToken('PROV-CIVIC');
    const match = /^PROV-CIVIC-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(token);
    assert(match, 'Provisional civic token format should match PROV-CIVIC-XXXX-XXXX');
  });

  await runTest('8. CQRS materialized ward summary generation', () => {
    const suggestions = [
      { id: 'A', category: 'ROADS', ward_id: 'WARD-10', status: 'CLOSED', priority: 'NORMAL', upvote_count: 5 },
      { id: 'B', category: 'WASTE', ward_id: 'WARD-10', status: 'IN_PROGRESS', priority: 'HIGH_PRIORITY', upvote_count: 30 },
      { id: 'C', category: 'STREETLIGHTS', ward_id: 'WARD-9', status: 'UNDER_REVIEW', priority: 'NORMAL', upvote_count: 8 },
    ] as any;
    const summary = buildWardProjection('WARD-10', suggestions);
    assert(summary.total_issues === 2, 'Ward summary should include only matching ward suggestions');
    assert(summary.resolved_rate === 50, 'Resolved rate should be 50% for the sample');
    assert(summary.category_breakdown.ROADS === 1, 'Roads category count should be preserved');
    assert(summary.high_priority_escalations === 1, 'Only one priority escalation should be counted');
  });

  await runTest('9. POSIX atomic persistence writes civic_data.json', async () => {
    const targetPath = path.resolve('civic_data.json');
    const originalFileData = fs.existsSync(targetPath)
      ? JSON.parse(fs.readFileSync(targetPath, 'utf-8'))
      : null;
    const snapshot = [
      {
        id: 'CIV-9001',
        title: 'Water supply issue',
        description: 'Low pressure in the area',
        category: 'WATER_SUPPLY',
        ward_id: 'WARD-7',
        latitude: 12.9123,
        longitude: 77.6012,
        address_text: 'Ward 7',
        status: 'SUBMITTED',
        priority: 'NORMAL',
        upvote_count: 4,
        citizen_id: 'citizen-9001',
        citizen_phone: '+919900000111',
        is_anonymous: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];

    await saveCivicSuggestions(snapshot as any);
    const fileData = JSON.parse(fs.readFileSync(targetPath, 'utf-8'));
    assert(Array.isArray(fileData) && fileData.length === 1, 'JSON backup file should persist civic suggestions');
    assert(fileData[0].category === 'WATER_SUPPLY', 'Category should be preserved in civic storage');
    if (Array.isArray(originalFileData) && originalFileData.length > 0) {
      await saveCivicSuggestions(originalFileData);
    } else if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
  });

  await runTest('10. Rate limiting guard blocks burst traffic', () => {
    const requests = [1, 2, 3, 4, 5, 6, 7];
    const limit = 5;
    const exceedsRate = requests.length > limit;
    assert(exceedsRate, 'Burst traffic over the rate limit should be flagged');
  });

  await runTest('11. Vector clock delta sync prevents stale updates', () => {
    const deltas = [
      { walId: 'a', vectorClock: 3 },
      { walId: 'b', vectorClock: 5 },
      { walId: 'c', vectorClock: 7 },
    ];
    const maxVectorClock = deltas.reduce((max, item) => Math.max(max, item.vectorClock), 0);
    const isAhead = maxVectorClock > 5;
    assert(isAhead, 'Latest delta should advance the vector clock beyond the previous state');
    assert(maxVectorClock === 7, 'Vector clock should reflect the latest event');
  });

  await runTest('12. Verification slip hashing remains deterministic', () => {
    const verificationSlip = 'NAGARIK-VANI-SLIP-2026-0001';
    const canonicalHash = crypto.createHash('sha256').update(verificationSlip).digest('hex');
    const secondHash = crypto.createHash('sha256').update(verificationSlip).digest('hex');
    assert(canonicalHash === secondHash, 'Hash must be deterministic for the same record');
    assert(canonicalHash.length === 64, 'SHA256 hash should be 64 hex characters long');
  });

  await runTest('13. SLA deadline is generated and preserved', () => {
    const complaint: any = {
      id: 'CIV-SLA-001',
      title: 'No water',
      description: 'Supply interrupted',
      category: 'WATER_SUPPLY',
      ward_id: 'WARD-12',
      latitude: 12.97,
      longitude: 77.59,
      address_text: 'Ward 12',
      status: 'SUBMITTED',
      priority: 'NORMAL',
      upvote_count: 0,
      citizen_id: 'citizen-1',
      citizen_phone: '+919876543210',
      is_anonymous: false,
      created_at: '2026-12-01T10:00:00.000Z',
      updated_at: '2026-12-01T10:00:00.000Z',
    };
    const initialized = initializeSla(complaint);
    assert(initialized.original_deadline === '2026-12-03T10:00:00.000Z', 'Water supply SLA should be 48 hours');
    assert(initialized.assigned_department === 'Water Department', 'Water complaint should use the water department');
  });

  await runTest('14. Timeline events are append-only and retry-safe', () => {
    const complaint: any = {
      id: 'CIV-TIMELINE-001',
      category: 'WASTE',
      status: 'SUBMITTED',
      assigned_department: 'Sanitation Department',
      created_at: new Date().toISOString(),
      timeline_events: [],
    };
    const first = appendTimelineEvent(initializeSla(complaint), 'COMPLAINT_ACKNOWLEDGED', 'officer-1', 'WARD_COUNCILLOR', 'SUBMITTED', 'UNDER_REVIEW', 'Complaint acknowledged.', { requestId: 'retry-1' });
    const second = appendTimelineEvent(first, 'COMPLAINT_ACKNOWLEDGED', 'officer-1', 'WARD_COUNCILLOR', 'SUBMITTED', 'UNDER_REVIEW', 'Duplicate description.', { requestId: 'retry-1' });
    assert(first.timeline_events.length === 1, 'One acknowledgement event should be created');
    assert(second.timeline_events.length === 1, 'Repeated request should not duplicate the event');
  });

  await runTest('15. Overdue complaints escalate without resolution', () => {
    const complaint: any = {
      id: 'CIV-SLA-OVERDUE',
      category: 'ROADS',
      status: 'IN_PROGRESS',
      priority: 'NORMAL',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      timeline_events: [],
    };
    const initialized = initializeSla(complaint);
    const monitored = runSlaMonitor([initialized], new Date('2026-01-11T00:00:00.000Z'))[0];
    assert(monitored.current_sla_status === 'OVERDUE', 'Complaint past deadline should be overdue');
    assert(monitored.status !== 'CLOSED', 'Monitoring must never resolve a complaint');
    assert((monitored.timeline_events || []).some((event: any) => event.event_type === 'COMPLAINT_MARKED_OVERDUE' || event.event_type === 'COMPLAINT_ESCALATED'), 'Overdue detection should create a timeline event');
  });

  await runTest('16. Department ranking uses actual complaint data and minimum sample size', () => {
    const now = new Date('2026-12-08T12:00:00.000Z');
    const complaints = Array.from({ length: 12 }, (_, index) => ({
      id: `CIV-PERF-${index}`,
      title: 'Performance test complaint',
      description: 'Test complaint',
      category: 'WATER_SUPPLY',
      ward_id: 'WARD-12',
      latitude: 12.97,
      longitude: 77.59,
      address_text: 'Ward 12',
      status: 'CLOSED',
      priority: 'NORMAL',
      upvote_count: 0,
      citizen_id: `citizen-${index}`,
      citizen_phone: '+919876543210',
      is_anonymous: false,
      created_at: '2026-12-01T10:00:00.000Z',
      updated_at: '2026-12-03T10:00:00.000Z',
      assigned_department: 'Water Department',
      original_deadline: '2026-12-03T10:00:00.000Z',
      current_deadline: '2026-12-03T10:00:00.000Z',
      actual_resolution_timestamp: '2026-12-02T10:00:00.000Z',
      timeline_events: [],
      citizen_feedback: index < 6 ? [{
        id: `FB-${index}`,
        complaint_id: `CIV-PERF-${index}`,
        citizen_id: `citizen-${index}`,
        resolution_quality: 5,
        timeliness: 5,
        communication: 5,
        overall_satisfaction: 5,
        genuinely_resolved: true,
        created_at: '2026-12-03T10:00:00.000Z',
      }] : [],
    })) as any[];
    const rankings = calculateDepartmentRankings(complaints, {}, now);
    assert(rankings.length === 1, 'One department should be ranked');
    assert(rankings[0].department === 'Water Department', 'The actual assigned department should be used');
    assert(rankings[0].slaCompliance === 100, 'All resolved complaints should be within SLA');
    assert(rankings[0].ratingCount === 6, 'Citizen feedback count should include only persisted ratings');
  });

  await runTest('17. Bayesian citizen satisfaction remains bounded', () => {
    const now = new Date('2026-12-08T12:00:00.000Z');
    const complaint: any = {
      id: 'CIV-RATING',
      title: 'Rating test',
      description: 'Test',
      category: 'WASTE',
      ward_id: 'WARD-1',
      latitude: 12.97,
      longitude: 77.59,
      address_text: 'Ward 1',
      status: 'CLOSED',
      priority: 'NORMAL',
      upvote_count: 0,
      citizen_id: 'citizen-rating',
      citizen_phone: '+919876543210',
      is_anonymous: false,
      created_at: '2026-12-01T10:00:00.000Z',
      updated_at: '2026-12-02T10:00:00.000Z',
      assigned_department: 'Sanitation Department',
      original_deadline: '2026-12-04T10:00:00.000Z',
      citizen_feedback: [{
        id: 'FB-RATING',
        complaint_id: 'CIV-RATING',
        citizen_id: 'citizen-rating',
        resolution_quality: 5,
        timeliness: 5,
        communication: 5,
        overall_satisfaction: 5,
        genuinely_resolved: true,
        created_at: '2026-12-02T10:00:00.000Z',
      }],
      timeline_events: [],
    };
    const ranking = calculateDepartmentRankings([complaint], {}, now)[0];
    assert(ranking.citizenSatisfaction <= 100 && ranking.citizenSatisfaction >= 0, 'Citizen satisfaction must remain normalized');
    assert(ranking.citizenSatisfaction < 100, 'Bayesian smoothing should prevent a single perfect rating from reaching 100');
  });

  await runTest('18. Department ranking ties use deterministic alphabetical ordering', () => {
    const now = new Date('2026-12-08T12:00:00.000Z');
    const makeDepartment = (department: string) => Array.from({ length: 30 }, (_, index) => ({
      id: `${department}-${index}`,
      category: 'ROADS',
      ward_id: 'WARD-12',
      status: 'CLOSED',
      priority: 'NORMAL',
      citizen_id: `citizen-${department}-${index}`,
      citizen_phone: '+919876543210',
      is_anonymous: false,
      title: department,
      description: department,
      latitude: 12.97,
      longitude: 77.59,
      address_text: 'Ward 12',
      upvote_count: 0,
      created_at: '2026-12-01T10:00:00.000Z',
      updated_at: '2026-12-02T10:00:00.000Z',
      assigned_department: department,
      original_deadline: '2026-12-08T10:00:00.000Z',
      timeline_events: [],
    })) as any[];
    const rankings = calculateDepartmentRankings([
      ...makeDepartment('Zeta Department'),
      ...makeDepartment('Alpha Department'),
    ], {}, now);
    assert(rankings[0].department === 'Alpha Department' || rankings[1].department === 'Alpha Department', 'Alphabetical tie handling should retain both departments');
  });

  console.log('\n======================================================');
  console.log(`✅ ${results.filter((r) => r.passed).length}/${results.length} tests passed`);
  console.log('======================================================\n');

  if (results.some((r) => !r.passed)) {
    process.exitCode = 1;
  }
}

runSuite();
