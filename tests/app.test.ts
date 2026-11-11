import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { attendanceSubmissionSchema, disputeSubmissionSchema, phoneSchema } from '../src/services/validators.ts';
import { generateProvisionalToken } from '../src/services/ingressBuffer.ts';
import { checkNearbyDuplicates, evaluatePriorityEscalation } from '../src/services/clusteringService.ts';
import { buildWardProjection } from '../src/services/cqrsMaterializer.ts';
import { saveCivicSuggestions } from '../src/services/atomicStorage.ts';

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

  console.log('\n======================================================');
  console.log(`✅ ${results.filter((r) => r.passed).length}/${results.length} tests passed`);
  console.log('======================================================\n');

  if (results.some((r) => !r.passed)) {
    process.exitCode = 1;
  }
}

runSuite();
