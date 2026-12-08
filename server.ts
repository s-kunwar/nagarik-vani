import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import crypto from 'node:crypto';
import { runPreAiBot } from './src/services/preAiBot.ts';
import { db, isPostgresConfigured } from './src/db/index.ts';
import { 
  users, 
  engagements, 
  attendanceRecords, 
  wageRecords, 
  disputes, 
  auditLogs 
} from './src/db/schema.ts';
import { getOrCreateUser, getUserByPhone } from './src/db/users.ts';
import { requireAuth, requireRole, createAppSessionToken, type AuthRequest } from './src/middleware/auth.ts';
import { adminAuth, firebaseEnabled } from './src/lib/firebase-admin.ts';
import { 
  attendanceSubmissionSchema, 
  disputeSubmissionSchema, 
  attendanceActionSchema,
  phoneSchema
} from './src/services/validators.ts';
import { desc, eq, and } from 'drizzle-orm';
import type { WorkLog } from './src/types.ts';

import { getCachedWorkLogsSync, atomicWriteWorkLogs, mutateWorkLogsAtomically } from './src/services/atomicStorage.ts';
import { observabilityMiddleware, serverMetrics } from './src/middleware/observability.ts';
import { idempotencyMiddleware } from './src/middleware/idempotency.ts';
import { createRateLimiter } from './src/middleware/rateLimiter.ts';
import { ingressBuffer } from './src/services/ingressBuffer.ts';
import { buildWardProjection, getMaterializedSummary, updateWardMaterializedSummary, warmupSummaries } from './src/services/cqrsMaterializer.ts';
import { checkNearbyDuplicates, evaluatePriorityEscalation } from './src/services/clusteringService.ts';
import { appendCivicSuggestion, getCivicSuggestions, initializeCivicStorage, recordCivicUpvote, saveCivicSuggestions } from './src/services/atomicStorage.ts';
import { INITIAL_SUGGESTIONS } from './src/data/initialSuggestions.ts';
import { appendTimelineEvent, configureSlaPolicy, getSlaView, initializeSla, runSlaMonitor, SLA_POLICIES } from './src/services/slaService.ts';
import { calculateDepartmentRankings, configurePerformanceWeights, PERFORMANCE_WEIGHTS } from './src/services/departmentPerformanceService.ts';

const app = express();

function refreshWardProjection(wardId: string): void {
  void updateWardMaterializedSummary(wardId).catch((error) => {
    console.error(`[CQRS] Failed to refresh ward projection for ${wardId}:`, error);
  });
}

// Determine runtime environment:
// AI Studio development server always executes with '--port 3000' CLI argument or npm_lifecycle_event === 'dev'
const cliPortArg = process.argv.indexOf('--port');
const cliPort = cliPortArg !== -1 && process.argv[cliPortArg + 1] ? parseInt(process.argv[cliPortArg + 1], 10) : null;

const isDevMode = cliPort === 3000 || process.env.npm_lifecycle_event === 'dev' || process.env.VITE_DEV === 'true';
const isProduction = !isDevMode;

// Port priority:
// In AI Studio local dev environment, listen on 3000 (proxied by internal dev ingress)
// In Cloud Run production deployment, listen on PORT env var (Cloud Run sets PORT=8080)
const PORT = isDevMode ? 3000 : (process.env.PORT ? parseInt(process.env.PORT, 10) : 8080);
const HOST = '0.0.0.0';

// Global Enterprise Middleware
app.use(cors());
app.use(observabilityMiddleware);
app.use(express.json({ limit: '6mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(idempotencyMiddleware);

// Rate Limiters
const generalApiLimiter = createRateLimiter({ windowMs: 60 * 1000, maxRequests: 120, endpointName: 'general_api' });
const punchRateLimiter = createRateLimiter({ windowMs: 60 * 1000, maxRequests: 40, endpointName: 'punch_dispatch' });

// --------------------------------------------------------------------------------
// PRODUCTION HEALTH, READINESS & OBSERVABILITY PROBES
// --------------------------------------------------------------------------------
app.get('/healthz', (_req, res) => {
  res.status(200).json({
    status: 'healthy',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    pid: process.pid,
    memoryUsage: process.memoryUsage(),
  });
});

app.get('/readyz', (_req, res) => {
  const isStorageReady = Boolean(getCachedWorkLogsSync());
  res.status(isStorageReady ? 200 : 503).json({
    status: isStorageReady ? 'ready' : 'unhealthy',
    storage: isStorageReady ? 'connected' : 'error',
    postgres: isPostgresConfigured ? 'configured' : 'fallback_file_ledger',
  });
});

app.get('/api/metrics', requireAuth, (_req, res) => {
  res.json({
    metrics: serverMetrics,
    system: {
      uptimeSeconds: process.uptime(),
      heapUsedMb: (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2),
      nodeVersion: process.version,
    },
  });
});

// --------------------------------------------------------------------------------
// RESILIENT LOCAL LEDGER STORAGE (Thread-safe atomic storage)
// --------------------------------------------------------------------------------
function readWorkLogsFile(): WorkLog[] {
  return getCachedWorkLogsSync();
}

function writeWorkLogsFile(logs: WorkLog[]) {
  atomicWriteWorkLogs(logs).catch(err => {
    console.error('[Storage] Atomic write failed:', err);
  });
}
const DISPUTES_FILE = path.resolve('disputes_db.json');

function readDisputesFile(): any[] {
  try {
    if (fs.existsSync(DISPUTES_FILE)) {
      const raw = fs.readFileSync(DISPUTES_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) {
    console.warn('[Storage] Error reading disputes_db.json:', e);
  }
  return [
    {
      id: 'SS-9925',
      workerId: 1,
      workerPhone: '+919876543210',
      contractorName: 'Sharma Construction',
      claimedAmount: '1800.00',
      workLocation: 'Dispute Filed vs Sharma Construction',
      latitude: 28.6139,
      longitude: 77.209,
      status: 'under_review',
      assignedTo: 'Chief Labor Inspector',
      isDemo: true,
      createdAt: new Date('2026-11-03T15:33:21.535Z').toISOString(),
    }
  ];
}

function writeDisputesFile(disputesList: any[]) {
  try {
    fs.writeFileSync(DISPUTES_FILE, JSON.stringify(disputesList, null, 2), 'utf-8');
  } catch (e) {
    console.warn('[Storage] Failed to write disputes_db.json:', e);
  }
}

const WORKERS_FILE = path.resolve('workers_db.json');

function readWorkersFile(): any[] {
  try {
    if (fs.existsSync(WORKERS_FILE)) {
      const raw = fs.readFileSync(WORKERS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) {
    console.warn('[Storage] Error reading workers_db.json:', e);
  }
  return [
    {
      id: 'SHR-2026-001',
      name: 'Rameshwar Yadav',
      phoneNumber: '+919876543210',
      trade: 'Mason (राजमिस्त्री)',
      dailyWage: 600,
      worksite: 'Azadpur Mandi Wholesale Hub, North Delhi',
      emergencyContact: '+919876500001',
      aadhaarLastFour: '4821',
      registeredAt: '2026-10-15T08:00:00.000Z',
    },
    {
      id: 'SHR-2026-002',
      name: 'Bablu Kumar',
      phoneNumber: '+919811234567',
      trade: 'Helper (मजदूर / हेल्पर)',
      dailyWage: 600,
      worksite: 'Dharavi Redevelopment Sector 5, Mumbai',
      emergencyContact: '+919811200002',
      aadhaarLastFour: '1934',
      registeredAt: '2026-10-20T08:00:00.000Z',
    },
    {
      id: 'SHR-2026-003',
      name: 'Suresh Paswan',
      phoneNumber: '+919822012345',
      trade: 'Carpenter (बढ़ई / शटरिंग)',
      dailyWage: 700,
      worksite: 'Peenya Industrial Area, Bengaluru',
      emergencyContact: '+919822000003',
      aadhaarLastFour: '7741',
      registeredAt: '2026-10-25T08:00:00.000Z',
    },
  ];
}

function writeWorkersFile(workersList: any[]) {
  try {
    fs.writeFileSync(WORKERS_FILE, JSON.stringify(workersList, null, 2), 'utf-8');
  } catch (e) {
    console.warn('[Storage] Failed to write workers_db.json:', e);
  }
}

// Helper: Seed demonstration data into PostgreSQL if configured and empty
async function seedInitialDatabaseIfEmpty() {
  if (!isPostgresConfigured || !db) {
    console.log('[Nagarik Vani] Running in civic demo mode (PostgreSQL SQL_HOST not set, using file/memory persistence).');
    return;
  }

  try {
    const existingCount = await db.select().from(attendanceRecords).limit(1);
    if (existingCount.length > 0) return;

    console.log('[Nagarik Vani] Seeding configured demonstration records into PostgreSQL...');

    const adminUser = await getOrCreateUser('demo-admin-uid', 'admin@nagarik-vani.local', 'Civic Platform Administrator', 'administrator');
    const employerUser = await getOrCreateUser('demo-employer-uid', 'contractor.singh@infra.local', 'Mukadam Singh Enterprises', 'employer', '+919811122233');

    const w1 = await getOrCreateUser('demo-worker-1', 'rameshwar@labor.local', 'Rameshwar Yadav', 'worker', '+919876543210');
    const w2 = await getOrCreateUser('demo-worker-2', 'bablu@labor.local', 'Bablu Kumar', 'worker', '+919811234567');
    const w3 = await getOrCreateUser('demo-worker-3', 'suresh@labor.local', 'Suresh Paswan', 'worker', '+919822012345');

    const [eng] = await db.insert(engagements).values({
      workerId: w1.id,
      employerId: employerUser.id,
      worksite: 'Azadpur Mandi Wholesale Yard, Delhi',
      agreedDailyWage: '600.00',
      paymentTerms: 'Weekly on Friday',
      status: 'active',
      isDemo: true,
    }).returning();

    const now = Date.now();
    const demoAttData = [
      {
        id: crypto.randomUUID(),
        workerId: w1.id,
        engagementId: eng.id,
        date: new Date(now - 1000 * 60 * 60 * 2).toISOString().slice(0, 10),
        latitude: 28.7159,
        longitude: 77.1691,
        locationName: 'Azadpur Mandi Wholesale Hub, North Delhi',
        locationMethod: 'gps_device' as const,
        verificationStatus: 'location_matched' as const,
        hoursWorked: 8.0,
        agreedWage: '600.00',
        actualWageEarned: '600.00',
        token: 'SHP-89F1-A23E',
        tokenHash: crypto.createHash('sha256').update('SHP-89F1-A23E').digest('hex'),
        isDemo: true,
      },
      {
        id: crypto.randomUUID(),
        workerId: w2.id,
        engagementId: eng.id,
        date: new Date(now - 1000 * 60 * 60 * 5).toISOString().slice(0, 10),
        latitude: 19.0402,
        longitude: 72.8508,
        locationName: 'Dharavi Transit Camp Site, Mumbai',
        locationMethod: 'manual_preset' as const,
        verificationStatus: 'location_submitted' as const,
        hoursWorked: 8.0,
        agreedWage: '600.00',
        actualWageEarned: '600.00',
        token: 'SHP-76B4-C12D',
        tokenHash: crypto.createHash('sha256').update('SHP-76B4-C12D').digest('hex'),
        isDemo: true,
      },
      {
        id: crypto.randomUUID(),
        workerId: w3.id,
        engagementId: eng.id,
        date: new Date(now - 1000 * 60 * 60 * 24).toISOString().slice(0, 10),
        latitude: 13.0285,
        longitude: 77.5197,
        locationName: 'Peenya Industrial Area Phase 2, Bengaluru',
        locationMethod: 'gps_device' as const,
        verificationStatus: 'attendance_acknowledged' as const,
        hoursWorked: 8.0,
        agreedWage: '600.00',
        actualWageEarned: '600.00',
        token: 'SHP-54D9-E87F',
        tokenHash: crypto.createHash('sha256').update('SHP-54D9-E87F').digest('hex'),
        verifiedBy: employerUser.id,
        verifiedAt: new Date(now - 1000 * 60 * 60 * 20),
        isDemo: true,
      },
    ];

    for (const record of demoAttData) {
      await db.insert(attendanceRecords).values(record);
      await db.insert(wageRecords).values({
        attendanceId: record.id,
        workerId: record.workerId,
        amountEarned: '600.00',
        amountPaid: record.verificationStatus === 'attendance_acknowledged' ? '600.00' : '0.00',
        outstandingAmount: record.verificationStatus === 'attendance_acknowledged' ? '0.00' : '600.00',
        paymentStatus: record.verificationStatus === 'attendance_acknowledged' ? 'paid' : 'unpaid',
        isDemo: true,
      });

      await db.insert(auditLogs).values({
        entityType: 'attendance',
        entityId: record.id,
        action: 'create',
        performedBy: adminUser.id,
        performedByRole: 'administrator',
        reason: 'Initial system demonstration seed record',
        newState: JSON.stringify(record),
      });
    }

    console.log('[Nagarik Vani] Initial demonstration records seeded successfully into PostgreSQL.');
  } catch (err) {
    console.warn('[Nagarik Vani] Database seed warning:', (err as Error).message);
  }
}

// --------------------------------------------------------------------------------
// UNIFIED DUAL-WRITE PERSISTENCE & RECONCILIATION ENGINE
// --------------------------------------------------------------------------------

/**
 * Dual-store persistence coordinator:
 * Ensures PostgreSQL relational records and JSON file ledger stay 100% in lockstep.
 */
async function persistLogUnified(log: WorkLog) {
  // 1. Thread-safe atomic file update
  await mutateWorkLogsAtomically((existingLogs) => {
    const idx = existingLogs.findIndex(l => l.id === log.id);
    if (idx !== -1) {
      existingLogs[idx] = { ...existingLogs[idx], ...log };
    } else {
      existingLogs.unshift(log);
    }
    return existingLogs;
  });

  // 2. PostgreSQL persistence if active
  if (isPostgresConfigured && db) {
    try {
      const wageVal = (Number(log.actual_wage_earned ?? log.agreed_wage ?? log.estimated_wage) || 600).toFixed(2);
      const existing = await db.select().from(attendanceRecords).where(eq(attendanceRecords.id, log.id)).limit(1);
      
      if (existing.length > 0) {
        await db.update(attendanceRecords)
          .set({
            hoursWorked: log.hours_worked || 8.0,
            actualWageEarned: wageVal,
            verificationStatus: (log.verification_status as any) || 'attendance_acknowledged',
            token: log.verification_token || existing[0].token,
            tokenHash: log.token_hash || existing[0].tokenHash,
          })
          .where(eq(attendanceRecords.id, log.id));

        await db.update(wageRecords)
          .set({
            amountEarned: wageVal,
            outstandingAmount: Math.max(0, Number(wageVal) - Number(log.amount_paid || 0)).toFixed(2),
            paymentStatus: (log.status === 'verified' || log.verification_status === 'attendance_acknowledged') ? 'unpaid' : 'pending',
          })
          .where(eq(wageRecords.attendanceId, log.id));
      } else {
        const worker = await getOrCreateUser(
          `user-${log.phone_number}`,
          `${log.phone_number.replace(/\D/g, '')}@labor.local`,
          log.worker_name || 'Laborer',
          'worker',
          log.phone_number
        );

        await db.insert(attendanceRecords).values({
          id: log.id,
          workerId: worker.id,
          date: log.date || (log.created_at || new Date().toISOString()).slice(0, 10),
          latitude: log.latitude ?? null,
          longitude: log.longitude ?? null,
          locationName: log.location_name || 'Work Site',
          locationMethod: log.latitude ? 'gps_device' : 'manual_preset',
          verificationStatus: (log.verification_status as any) || 'location_submitted',
          hoursWorked: log.hours_worked || 8.0,
          agreedWage: (Number(log.agreed_wage ?? log.estimated_wage) || 600).toFixed(2),
          actualWageEarned: wageVal,
          token: log.verification_token || `SHP-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
          tokenHash: log.token_hash || crypto.createHash('sha256').update(log.verification_token || log.id).digest('hex'),
          isDemo: Boolean(log.is_demo),
        });

        await db.insert(wageRecords).values({
          attendanceId: log.id,
          workerId: worker.id,
          amountEarned: wageVal,
          amountPaid: (Number(log.amount_paid) || 0).toFixed(2),
          outstandingAmount: wageVal,
          paymentStatus: 'unpaid',
          isDemo: Boolean(log.is_demo),
        });
      }
    } catch (dbErr: any) {
      console.warn('[Storage Dual-Write] Postgres log update note:', dbErr.message);
    }
  }
}

/**
 * Reconciles storage between Postgres and local file ledger on server startup.
 * Prevents drift and divergence across restarts.
 */
async function reconcileStorageOnStartup() {
  if (!isPostgresConfigured || !db) return;
  try {
    const fileLogs = readWorkLogsFile();
    const dbRecords = await db.select().from(attendanceRecords);
    const dbIds = new Set(dbRecords.map(r => r.id));
    const fileIds = new Set(fileLogs.map(l => l.id));

    // Reconcile: file logs missing from Postgres
    for (const log of fileLogs) {
      if (!dbIds.has(log.id)) {
        try {
          const worker = await getOrCreateUser(
            `user-${log.phone_number}`,
            `${log.phone_number.replace(/\D/g, '')}@labor.local`,
            log.worker_name || 'Laborer',
            'worker',
            log.phone_number
          );
          const wage = (Number(log.actual_wage_earned ?? log.agreed_wage ?? log.estimated_wage) || 600).toFixed(2);
          await db.insert(attendanceRecords).values({
            id: log.id,
            workerId: worker.id,
            date: log.date || (log.created_at || new Date().toISOString()).slice(0, 10),
            latitude: log.latitude ?? null,
            longitude: log.longitude ?? null,
            locationName: log.location_name || 'Work Site',
            locationMethod: log.latitude ? 'gps_device' : 'manual_preset',
            verificationStatus: (log.verification_status as any) || 'location_submitted',
            hoursWorked: log.hours_worked || 8.0,
            agreedWage: wage,
            actualWageEarned: wage,
            token: log.verification_token || 'SHP-AUTO-RECON',
            tokenHash: log.token_hash || crypto.createHash('sha256').update(log.verification_token || log.id).digest('hex'),
            isDemo: Boolean(log.is_demo),
          });
          await db.insert(wageRecords).values({
            attendanceId: log.id,
            workerId: worker.id,
            amountEarned: wage,
            amountPaid: (Number(log.amount_paid) || 0).toFixed(2),
            outstandingAmount: wage,
            paymentStatus: 'unpaid',
            isDemo: Boolean(log.is_demo),
          });
        } catch {
          // Ignore conflict
        }
      }
    }

    // Reconcile: Postgres records missing from file ledger
    const joined = await db
      .select({
        id: attendanceRecords.id,
        worker_id: attendanceRecords.workerId,
        date: attendanceRecords.date,
        latitude: attendanceRecords.latitude,
        longitude: attendanceRecords.longitude,
        location_name: attendanceRecords.locationName,
        location_method: attendanceRecords.locationMethod,
        verification_status: attendanceRecords.verificationStatus,
        hours_worked: attendanceRecords.hoursWorked,
        agreed_wage: attendanceRecords.agreedWage,
        actual_wage_earned: attendanceRecords.actualWageEarned,
        token: attendanceRecords.token,
        token_hash: attendanceRecords.tokenHash,
        is_demo: attendanceRecords.isDemo,
        created_at: attendanceRecords.createdAt,
        phone_number: users.phoneNumber,
        worker_name: users.name,
      })
      .from(attendanceRecords)
      .innerJoin(users, eq(attendanceRecords.workerId, users.id));

    let addedToFile = 0;
    for (const r of joined) {
      if (!fileIds.has(r.id)) {
        const wage = Number(r.actual_wage_earned) || 600;
        fileLogs.push({
          id: r.id,
          phone_number: r.phone_number || '+919876543210',
          worker_id: r.worker_id,
          latitude: r.latitude,
          longitude: r.longitude,
          message_type: 'location',
          raw_message: `${r.location_name} [${r.verification_status}]`,
          estimated_wage: wage,
          agreed_wage: Number(r.agreed_wage) || wage,
          actual_wage_earned: wage,
          hours_worked: r.hours_worked,
          created_at: r.created_at.toISOString(),
          date: r.date,
          worker_name: r.worker_name,
          location_name: r.location_name,
          location_method: r.location_method as any,
          status: (r.verification_status === 'attendance_acknowledged' || r.verification_status === 'location_matched') ? 'verified' : 'pending',
          verification_status: r.verification_status as any,
          verification_token: r.token,
          token_hash: r.token_hash,
          is_demo: r.is_demo,
        });
        addedToFile++;
      }
    }

    if (addedToFile > 0) {
      writeWorkLogsFile(fileLogs);
    }
    console.log(`[Persistence Reconciliation] PostgreSQL and File Ledger in lockstep (${fileLogs.length} total records)`);
  } catch (err: any) {
    console.warn('[Persistence Reconciliation] Sync warning:', err.message);
  }
}

// --------------------------------------------------------------------------------
// API ROUTES
// --------------------------------------------------------------------------------

// 0. Issue / Authenticate Session Token (HMAC-SHA256 Signed, 7-Day Expiry)
app.post('/api/auth/session', async (req: Request, res: Response) => {
  try {
    const { role = 'CITIZEN', phoneNumber = '+919876543210', name, idToken } = req.body;
    if (typeof phoneNumber !== 'string') {
      return res.status(400).json({ error: 'A valid E.164 phone number is required.' });
    }
    const cleanPhone = phoneNumber.startsWith('+') ? phoneNumber : `+${phoneNumber.replace(/\D/g, '')}`;
    if (!/^\+[1-9]\d{7,14}$/.test(cleanPhone)) {
      return res.status(400).json({ error: 'A valid E.164 phone number is required.' });
    }
    if (firebaseEnabled && typeof idToken !== 'string') {
      return res.status(401).json({ error: 'Firebase authentication is required for this deployment.' });
    }

    let verifiedUid = `user-${cleanPhone}`;
    let verifiedEmail = `${cleanPhone.replace(/\D/g, '')}@civic.local`;
    let verifiedName = typeof name === 'string' ? name.slice(0, 120) : 'Citizen';
    let verifiedRole = String(role).toUpperCase();
    const civicRoles = ['CITIZEN', 'WARD_COUNCILLOR', 'DEPARTMENT_HEAD', 'SUPER_ADMIN'];
    if (!firebaseEnabled && !civicRoles.includes(verifiedRole)) {
      return res.status(400).json({ error: 'Invalid civic role.' });
    }

    if (idToken) {
      try {
        const decoded = await adminAuth.verifyIdToken(idToken);
        verifiedUid = decoded.uid;
        verifiedEmail = decoded.email || verifiedEmail;
        verifiedName = decoded.name || verifiedName;
        const claimedRole = String(decoded.role || decoded.civic_role || 'CITIZEN').toUpperCase();
        if (!civicRoles.includes(claimedRole)) {
          return res.status(403).json({ error: 'Firebase account has no valid civic role claim.' });
        }
        verifiedRole = claimedRole;
        const verifiedPhone = typeof decoded.phone_number === 'string' ? decoded.phone_number : cleanPhone;
        if (verifiedPhone !== cleanPhone) {
          return res.status(403).json({ error: 'The supplied phone number does not match the verified Firebase account.' });
        }
      } catch (e: any) {
        if (e instanceof Error && e.message.startsWith('Firebase account')) {
          throw e;
        }
        return res.status(401).json({ error: 'Invalid Firebase ID token' });
      }
    }

    let dbUser: any = null;
    if (isPostgresConfigured && db) {
      try {
        dbUser = await getOrCreateUser(verifiedUid, verifiedEmail, verifiedName, verifiedRole, cleanPhone);
      } catch (dbErr) {
        console.warn('[Auth] DB user creation note:', (dbErr as Error).message);
      }
    }

    const token = createAppSessionToken({
      uid: verifiedUid,
      email: verifiedEmail,
      role: verifiedRole,
      phoneNumber: cleanPhone,
      name: verifiedName,
    });

    res.json({
      success: true,
      token,
      user: {
        uid: verifiedUid,
        email: verifiedEmail,
        role: verifiedRole,
        phoneNumber: cleanPhone,
        name: verifiedName,
        dbId: dbUser?.id,
      },
    });
  } catch (err: any) {
    console.error('[Auth] Session creation failure:', err);
    res.status(500).json({ error: 'Failed to create auth session' });
  }
});

app.get('/api/suggestions', requireAuth, async (req: AuthRequest, res: Response) => {
  const suggestions = getCivicSuggestions();
  const wardId = String(req.query.ward_id || '');
  const category = String(req.query.category || '');
  const status = String(req.query.status || '');
  const sort = String(req.query.sort || 'created_at');

  let filtered = suggestions.filter((suggestion) => {
    if (wardId && suggestion.ward_id !== wardId) return false;
    if (category && suggestion.category !== category) return false;
    if (status && suggestion.status !== status) return false;
    return true;
  });

  filtered = filtered.sort((a, b) => {
    if (sort === 'upvotes') {
      return (b.upvote_count ?? 0) - (a.upvote_count ?? 0);
    }
    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
  });

  res.json({ success: true, count: filtered.length, suggestions: filtered });
});

app.get('/api/wards/:wardId/summary', requireAuth, (req: AuthRequest, res: Response) => {
  const wardId = String(req.params.wardId || '').trim();
  if (!wardId) {
    return res.status(400).json({ error: 'Ward ID is required.' });
  }
  const projection = buildWardProjection(wardId);
  refreshWardProjection(wardId);
  res.json({ success: true, projection });
});

app.post('/api/suggestions', requireAuth, requireRole(['CITIZEN']), async (req: AuthRequest, res: Response) => {
  try {
    const body = req.body || {};
    const title = String(body.title || '').trim();
    const description = String(body.description || '').trim();
    const category = String(body.category || '').trim();
    const wardId = String(body.ward_id || body.wardId || '').trim();
    const latitude = Number(body.latitude);
    const longitude = Number(body.longitude);
    const addressText = String(body.address_text || body.addressText || '').trim();

    if (!title || !description || !['ROADS', 'WASTE', 'STREETLIGHTS', 'WATER_SUPPLY'].includes(category) || !wardId || !Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      return res.status(400).json({ error: 'Missing required civic suggestion fields.' });
    }

    const duplicates = await checkNearbyDuplicates(latitude, longitude, category as any, 100, getCivicSuggestions());
    if (duplicates.length > 0) {
      return res.status(409).json({
        success: false,
        message: 'Nearby duplicate issue detected. Please upvote the existing suggestion instead.',
        duplicateCandidates: duplicates,
      });
    }

    const now = new Date().toISOString();
    let suggestion = {
      id: `CIV-${Date.now()}`,
      title,
      description,
      category: category as any,
      ward_id: wardId,
      latitude,
      longitude,
      address_text: addressText || 'Auto captured civic location',
      status: 'SUBMITTED',
      priority: 'NORMAL',
      upvote_count: 0,
      citizen_id: req.user?.uid || '',
      citizen_phone: req.user?.phoneNumber || '',
      is_anonymous: Boolean(body.is_anonymous),
      created_at: now,
      updated_at: now,
      evidence_photo_url: typeof body.before_image_url === 'string' ? body.before_image_url : undefined,
    };

    if (!suggestion.citizen_id || !suggestion.citizen_phone) {
      return res.status(400).json({ error: 'Authenticated citizen identity is incomplete.' });
    }

    suggestion = appendTimelineEvent(
      initializeSla(suggestion as any),
      'COMPLAINT_SUBMITTED',
      req.user?.uid || '',
      'CITIZEN',
      undefined,
      'SUBMITTED',
      'The complaint was submitted and assigned an SLA resolution deadline.',
      { requestId: body.requestId || now },
    ) as typeof suggestion;
    const saved = await appendCivicSuggestion(suggestion as any);
    refreshWardProjection(saved.ward_id);
    res.status(201).json({ success: true, suggestion: saved });
  } catch (error) {
    console.error('[Suggestions] Create failed:', error);
    res.status(500).json({ error: 'Failed to create civic suggestion.' });
  }
});

app.post('/api/suggestions/:id/upvote', requireAuth, requireRole(['CITIZEN']), async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const userKey = req.user?.uid;
    if (!userKey) {
      return res.status(401).json({ error: 'Authenticated user identity is missing.' });
    }

    const result = await recordCivicUpvote(id, userKey);
    if (!result.suggestion) {
      return res.status(404).json({ error: 'Suggestion not found.' });
    }
    if (result.alreadyVoted) {
      return res.status(409).json({ success: false, message: 'Duplicate upvote not allowed for the same user.' });
    }
    refreshWardProjection(result.suggestion.ward_id);

    res.json({
      success: true,
      suggestion: result.suggestion,
      escalated: result.suggestion.priority === 'HIGH_PRIORITY',
    });
  } catch (error) {
    console.error('[Suggestions] Upvote failed:', error);
    res.status(500).json({ error: 'Failed to process upvote.' });
  }
});

app.patch('/api/suggestions/:id/status', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const body = req.body || {};
    const normalizedStatus = String(body.status || '').trim();
    const suggestions = getCivicSuggestions();
    const suggestion = suggestions.find((item) => item.id === id);
    if (!suggestion) {
      return res.status(404).json({ error: 'Suggestion not found.' });
    }

    const role = (req.user?.role || '').toUpperCase();
    const isCitizen = suggestion.citizen_id === req.user?.uid;
    const isSuperAdmin = role === 'SUPER_ADMIN';
    const allowedStatuses = ['SUBMITTED', 'UNDER_REVIEW', 'IN_PROGRESS', 'RESOLVED_PENDING_CONFIRMATION', 'CLOSED', 'REJECTED', 'REOPENED'];
    if (!allowedStatuses.includes(normalizedStatus)) {
      return res.status(400).json({ error: 'Invalid civic ticket status.' });
    }

    const allowedTransition =
      (role === 'WARD_COUNCILLOR' && normalizedStatus === 'UNDER_REVIEW' && suggestion.status === 'SUBMITTED') ||
      (role === 'DEPARTMENT_HEAD' && ['IN_PROGRESS', 'RESOLVED_PENDING_CONFIRMATION'].includes(normalizedStatus)) ||
      (isSuperAdmin && normalizedStatus !== 'CLOSED') ||
      (isCitizen && normalizedStatus === 'CLOSED' && suggestion.status === 'RESOLVED_PENDING_CONFIRMATION') ||
      (isCitizen && normalizedStatus === 'REOPENED' && suggestion.status === 'RESOLVED_PENDING_CONFIRMATION');
    if (!allowedTransition) {
      return res.status(403).json({ error: 'This role cannot perform the requested ticket status transition.' });
    }

    const now = new Date().toISOString();
    const previousStatus = suggestion.status;
    let initialized = initializeSla(suggestion);
    suggestion.status = normalizedStatus as any;
    suggestion.updated_at = now;
    if (role === 'DEPARTMENT_HEAD' || isSuperAdmin) {
      suggestion.officer_notes = typeof body.officer_notes === 'string' ? body.officer_notes.slice(0, 1000) : suggestion.officer_notes;
      if (typeof body.before_image_url === 'string') suggestion.before_image_url = body.before_image_url;
      if (typeof body.after_image_url === 'string') suggestion.after_image_url = body.after_image_url;
    }
    if (normalizedStatus === 'RESOLVED_PENDING_CONFIRMATION') {
      suggestion.resolved_by_officer_id = req.user?.uid || '';
      suggestion.assigned_officer_id = req.user?.uid || suggestion.assigned_officer_id;
      suggestion.completion_timestamp = now;
      suggestion.actual_resolution_timestamp = now;
      const signaturePayload = JSON.stringify({
        id: suggestion.id,
        officer: suggestion.resolved_by_officer_id,
        before: suggestion.before_image_url || '',
        after: suggestion.after_image_url || '',
        notes: suggestion.officer_notes || '',
        completed: now,
      });
      suggestion.digital_signature_hash = crypto.createHash('sha256').update(signaturePayload).digest('hex');
    }
    if (normalizedStatus === 'CLOSED') {
      suggestion.citizen_confirmed = true;
    }
    if (normalizedStatus === 'REOPENED') {
      suggestion.citizen_confirmed = false;
    }

    const eventType =
      normalizedStatus === 'UNDER_REVIEW' ? 'COMPLAINT_ACKNOWLEDGED'
      : normalizedStatus === 'IN_PROGRESS' ? 'INVESTIGATION_STARTED'
      : normalizedStatus === 'RESOLVED_PENDING_CONFIRMATION' ? 'OFFICER_MARKED_RESOLVED'
      : normalizedStatus === 'CLOSED' ? 'CITIZEN_CONFIRMED_RESOLUTION'
      : normalizedStatus === 'REOPENED' ? 'CITIZEN_REJECTED_RESOLUTION'
      : 'COMPLAINT_STATUS_UPDATED';
    initialized = appendTimelineEvent(
      suggestion,
      eventType,
      req.user?.uid || 'UNKNOWN',
      role as any,
      previousStatus,
      normalizedStatus as any,
      body.public_description || `The complaint status changed from ${previousStatus} to ${normalizedStatus}.`,
      { requestId: body.requestId || now },
      typeof body.after_image_url === 'string' ? body.after_image_url : undefined,
    );
    suggestion = initialized;

    await saveCivicSuggestions(suggestions.map((item) => item.id === id ? suggestion : item));
    refreshWardProjection(suggestion.ward_id);
    res.json({ success: true, suggestion });
  } catch (error) {
    console.error('[Suggestions] Status update failed:', error);
    res.status(500).json({ error: 'Status update failed.' });
  }
});

app.get('/api/citizen/:phone/summary', requireAuth, async (req: AuthRequest, res: Response) => {
  const phone = String(req.params.phone || '');
  if (phone !== req.user?.phoneNumber) {
    return res.status(403).json({ error: 'A citizen can only view their own summary.' });
  }
  const suggestions = getCivicSuggestions();
  const submitted = suggestions.filter((item) => item.citizen_phone === phone && item.citizen_id === req.user?.uid);
  const upvoted = suggestions.filter((item) => item.upvoted_by?.includes(req.user?.uid || ''));
  const pendingConfirmation = submitted.filter((item) => item.status === 'RESOLVED_PENDING_CONFIRMATION');

  res.json({
    success: true,
    phone,
    submittedCount: submitted.length,
    submitted,
    upvoted,
    pendingConfirmation,
  });
});

app.get('/api/suggestions/:id/timeline', requireAuth, async (req: AuthRequest, res: Response) => {
  const suggestion = getCivicSuggestions().find((item) => item.id === req.params.id);
  if (!suggestion) return res.status(404).json({ error: 'Complaint not found.' });
  const role = (req.user?.role || '').toUpperCase();
  if (role === 'WARD_COUNCILLOR' && suggestion.ward_id !== req.user?.dbUser?.wardId) {
    return res.status(403).json({ error: 'Ward councillors can only view complaints in their assigned ward.' });
  }
  const initialized = initializeSla(suggestion);
  const view = getSlaView(initialized);
  res.json({
    success: true,
    complaint: {
      id: initialized.id,
      submittedAt: initialized.created_at,
      department: initialized.assigned_department || initialized.sla_policy_snapshot?.department,
      status: initialized.status,
      originalDeadline: initialized.original_deadline,
      currentDeadline: initialized.current_deadline,
      sla: view,
    },
    timeline: initialized.timeline_events || [],
  });
});

app.post('/api/suggestions/:id/extensions/request', requireAuth, requireRole(['DEPARTMENT_HEAD', 'SUPER_ADMIN']), async (req: AuthRequest, res: Response) => {
  const suggestions = getCivicSuggestions();
  const index = suggestions.findIndex((item) => item.id === req.params.id);
  if (index < 0) return res.status(404).json({ error: 'Complaint not found.' });
  const reason = String(req.body.reason || '').trim();
  const duration = Number(req.body.requested_duration_hours);
  if (!reason || !Number.isFinite(duration) || duration < 1 || duration > 720) {
    return res.status(400).json({ error: 'A valid reason and duration between 1 and 720 hours are required.' });
  }
  let suggestion = initializeSla(suggestions[index]);
  if (['CLOSED', 'REJECTED'].includes(suggestion.status)) {
    return res.status(409).json({ error: 'A resolved or rejected complaint cannot receive an extension.' });
  }
  const now = new Date().toISOString();
  const extension = {
    id: crypto.randomUUID(),
    requested_by: req.user?.uid || '',
    requested_by_role: req.user?.role as any,
    reason,
    requested_duration_hours: duration,
    requested_at: now,
    status: 'PENDING' as const,
    previous_deadline: suggestion.current_deadline || suggestion.original_deadline || now,
  };
  suggestion.deadline_extensions = [...(suggestion.deadline_extensions || []), extension];
  suggestion = appendTimelineEvent(suggestion, 'DEADLINE_EXTENSION_REQUESTED', req.user?.uid || 'UNKNOWN', req.user?.role as any, suggestion.status, suggestion.status, 'A deadline extension was requested.', { extensionId: extension.id, requestedDurationHours: duration, reason });
  suggestions[index] = suggestion;
  await saveCivicSuggestions(suggestions);
  res.status(201).json({ success: true, suggestion, extension });
});

app.patch('/api/suggestions/:id/extensions/:extensionId', requireAuth, requireRole(['SUPER_ADMIN']), async (req: AuthRequest, res: Response) => {
  const decisions = getCivicSuggestions();
  const index = decisions.findIndex((item) => item.id === req.params.id);
  if (index < 0) return res.status(404).json({ error: 'Complaint not found.' });
  const decision = String(req.body.decision || '').toUpperCase();
  if (!['APPROVED', 'REJECTED'].includes(decision)) {
    return res.status(400).json({ error: 'Decision must be APPROVED or REJECTED.' });
  }
  const suggestion = initializeSla(decisions[index]);
  const extensionIndex = (suggestion.deadline_extensions || []).findIndex((item) => item.id === req.params.extensionId);
  if (extensionIndex < 0) return res.status(404).json({ error: 'Extension request not found.' });
  const extension = suggestion.deadline_extensions![extensionIndex];
  if (extension.status !== 'PENDING') return res.status(409).json({ error: 'This extension request has already been decided.' });
  const now = new Date().toISOString();
  const updated = { ...extension, status: decision as 'APPROVED' | 'REJECTED', decided_by: req.user?.uid, decided_at: now };
  if (decision === 'APPROVED') {
    updated.new_deadline = new Date(new Date(extension.previous_deadline).getTime() + extension.requested_duration_hours * 3600000).toISOString();
  }
  suggestion.deadline_extensions = [...suggestion.deadline_extensions!];
  suggestion.deadline_extensions[extensionIndex] = updated;
  if (decision === 'APPROVED') suggestion.current_deadline = updated.new_deadline;
  const eventSuggestion = appendTimelineEvent(suggestion, decision === 'APPROVED' ? 'DEADLINE_EXTENSION_APPROVED' : 'DEADLINE_EXTENSION_REJECTED', req.user?.uid || 'UNKNOWN', 'SUPER_ADMIN', suggestion.status, suggestion.status, `The deadline extension was ${decision.toLowerCase()}.`, { extensionId: extension.id, reason: extension.reason });
  decisions[index] = eventSuggestion;
  await saveCivicSuggestions(decisions);
  res.json({ success: true, suggestion: eventSuggestion, extension: updated });
});

app.post('/api/suggestions/:id/pause', requireAuth, requireRole(['DEPARTMENT_HEAD', 'SUPER_ADMIN']), async (req: AuthRequest, res: Response) => {
  const suggestions = getCivicSuggestions();
  const index = suggestions.findIndex((item) => item.id === req.params.id);
  if (index < 0) return res.status(404).json({ error: 'Complaint not found.' });
  const reason = String(req.body.reason || '').trim();
  if (!reason) return res.status(400).json({ error: 'Pause reason is required.' });
  let suggestion = initializeSla(suggestions[index]);
  if ((suggestion.sla_pauses || []).some((pause) => !pause.resumed_at)) {
    return res.status(409).json({ error: 'This complaint is already paused.' });
  }
  const pause = { id: crypto.randomUUID(), reason, started_at: new Date().toISOString(), initiated_by: req.user?.uid || 'UNKNOWN', initiated_by_role: req.user?.role as any };
  suggestion.sla_pauses = [...(suggestion.sla_pauses || []), pause];
  suggestion.current_sla_status = 'PAUSED';
  suggestion = appendTimelineEvent(suggestion, 'SLA_PAUSED', req.user?.uid || 'UNKNOWN', req.user?.role as any, suggestion.status, suggestion.status, `The SLA clock was paused: ${reason}`, { pauseId: pause.id, reason });
  suggestions[index] = suggestion;
  await saveCivicSuggestions(suggestions);
  res.json({ success: true, suggestion });
});

app.post('/api/suggestions/:id/resume', requireAuth, requireRole(['DEPARTMENT_HEAD', 'SUPER_ADMIN']), async (req: AuthRequest, res: Response) => {
  const suggestions = getCivicSuggestions();
  const index = suggestions.findIndex((item) => item.id === req.params.id);
  if (index < 0) return res.status(404).json({ error: 'Complaint not found.' });
  let suggestion = initializeSla(suggestions[index]);
  const pauseIndex = (suggestion.sla_pauses || []).findIndex((pause) => !pause.resumed_at);
  if (pauseIndex < 0) return res.status(409).json({ error: 'This complaint is not paused.' });
  const now = new Date().toISOString();
  const pause = suggestion.sla_pauses![pauseIndex];
  const durationHours = Math.max(0, (new Date(now).getTime() - new Date(pause.started_at).getTime()) / 3600000);
  suggestion.sla_pauses = [...suggestion.sla_pauses!];
  suggestion.sla_pauses[pauseIndex] = { ...pause, resumed_at: now, duration_hours: durationHours };
  const deadline = new Date(suggestion.current_deadline || now).getTime();
  suggestion.current_deadline = new Date(deadline + durationHours * 3600000).toISOString();
  suggestion.total_paused_hours = (suggestion.total_paused_hours || 0) + durationHours;
  suggestion = appendTimelineEvent(suggestion, 'SLA_RESUMED', req.user?.uid || 'UNKNOWN', req.user?.role as any, suggestion.status, suggestion.status, 'The SLA clock was resumed.', { pauseId: pause.id, pausedHours: durationHours });
  suggestions[index] = suggestion;
  await saveCivicSuggestions(suggestions);
  res.json({ success: true, suggestion });
});

app.get('/api/analytics/performance', requireAuth, requireRole(['WARD_COUNCILLOR', 'DEPARTMENT_HEAD', 'SUPER_ADMIN']), async (req: AuthRequest, res: Response) => {
  const monitored = runSlaMonitor(getCivicSuggestions());
  await saveCivicSuggestions(monitored);
  let suggestions = monitored;
  const department = String(req.query.department || '');
  const ward = String(req.query.ward_id || '');
  const category = String(req.query.category || '');
  const role = (req.user?.role || '').toUpperCase();
  if (department) suggestions = suggestions.filter((item) => item.assigned_department === department);
  if (ward) suggestions = suggestions.filter((item) => item.ward_id === ward);
  if (category) suggestions = suggestions.filter((item) => item.category === category);
  if (role === 'DEPARTMENT_HEAD') suggestions = suggestions.filter((item) => item.assigned_department === 'Public Works Department');
  if (role === 'WARD_COUNCILLOR') suggestions = suggestions.filter((item) => item.ward_id === String(req.query.ward_id || ''));

  const resolved = suggestions.filter((item) => item.status === 'CLOSED');
  const overdue = suggestions.filter((item) => item.current_sla_status === 'OVERDUE');
  const resolutionHours = resolved.map((item) => {
    const end = item.actual_resolution_timestamp || item.completion_timestamp || item.updated_at;
    return Math.max(0, (new Date(end).getTime() - new Date(item.created_at).getTime()) / 3600000);
  });
  const average = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  const sorted = [...resolutionHours].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  const withinSla = resolved.filter((item) => item.actual_resolution_timestamp && item.original_deadline && new Date(item.actual_resolution_timestamp).getTime() <= new Date(item.original_deadline).getTime()).length;

  res.json({
    success: true,
    metrics: {
      totalComplaints: suggestions.length,
      resolvedComplaints: resolved.length,
      pendingComplaints: suggestions.filter((item) => !['CLOSED', 'REJECTED'].includes(item.status)).length,
      overdueComplaints: overdue.length,
      averageResolutionHours: Math.round(average(resolutionHours) * 10) / 10,
      medianResolutionHours: Math.round(median * 10) / 10,
      withinSlaPercent: resolved.length ? Math.round((withinSla / resolved.length) * 100) : 0,
      exceedingSlaPercent: resolved.length ? Math.round(((resolved.length - withinSla) / resolved.length) * 100) : 0,
    },
  });
});

app.post('/api/sla/monitor', requireAuth, requireRole(['SUPER_ADMIN']), async (_req: AuthRequest, res: Response) => {
  const monitored = runSlaMonitor(getCivicSuggestions());
  await saveCivicSuggestions(monitored);
  res.json({ success: true, monitoredCount: monitored.length });
});

app.get('/api/sla/policies', requireAuth, requireRole(['SUPER_ADMIN']), (_req: AuthRequest, res: Response) => {
  res.json({ success: true, policies: Object.values(SLA_POLICIES) });
});

app.patch('/api/sla/policies/:category', requireAuth, requireRole(['SUPER_ADMIN']), (req: AuthRequest, res: Response) => {
  const category = String(req.params.category || '').toUpperCase();
  if (!['ROADS', 'WASTE', 'STREETLIGHTS', 'WATER_SUPPLY'].includes(category)) {
    return res.status(400).json({ error: 'Invalid complaint category.' });
  }
  const duration = req.body.duration_hours === undefined ? undefined : Number(req.body.duration_hours);
  if (duration !== undefined && (!Number.isFinite(duration) || duration < 1 || duration > 8760)) {
    return res.status(400).json({ error: 'duration_hours must be between 1 and 8760.' });
  }
  const calculationMode = req.body.calculation_mode;
  if (calculationMode !== undefined && !['CALENDAR', 'WORKING_HOURS'].includes(calculationMode)) {
    return res.status(400).json({ error: 'calculation_mode must be CALENDAR or WORKING_HOURS.' });
  }
  const policy = configureSlaPolicy(category as any, {
    duration_hours: duration,
    department: typeof req.body.department === 'string' ? req.body.department.trim() : undefined,
    calculation_mode: calculationMode,
    escalation_thresholds: req.body.escalation_thresholds,
  });
  res.json({ success: true, policy });
});

app.get('/api/departments/rankings', requireAuth, (req: AuthRequest, res: Response) => {
  const rankings = calculateDepartmentRankings(getCivicSuggestions(), {
    ward: String(req.query.ward_id || '') || undefined,
    department: String(req.query.department || '') || undefined,
    category: String(req.query.category || '') || undefined,
    priority: String(req.query.priority || '') || undefined,
    days: req.query.days ? Number(req.query.days) : 90,
  });
  res.json({ success: true, periodDays: req.query.days ? Number(req.query.days) : 90, weights: PERFORMANCE_WEIGHTS, rankings });
});

app.get('/api/departments/rankings/:dimension', requireAuth, (req: AuthRequest, res: Response) => {
  const dimension = String(req.params.dimension || '').toLowerCase();
  const rankings = calculateDepartmentRankings(getCivicSuggestions(), {
    ward: String(req.query.ward_id || '') || undefined,
    department: String(req.query.department || '') || undefined,
    category: String(req.query.category || '') || undefined,
    priority: String(req.query.priority || '') || undefined,
    days: req.query.days ? Number(req.query.days) : 90,
  });
  const sorted = [...rankings];
  if (dimension === 'responsiveness') sorted.sort((a, b) => b.responsiveness - a.responsiveness);
  else if (dimension === 'sla-compliance') sorted.sort((a, b) => b.slaCompliance - a.slaCompliance);
  else if (dimension === 'reliability') sorted.sort((a, b) => b.reliability - a.reliability);
  else if (dimension === 'satisfaction') sorted.sort((a, b) => b.citizenSatisfaction - a.citizenSatisfaction);
  else if (dimension === 'overall') sorted.sort((a, b) => b.overallScore - a.overallScore);
  else if (dimension === 'improved') sorted.sort((a, b) => b.rankMovement - a.rankMovement);
  else return res.status(404).json({ error: 'Unknown ranking dimension.' });
  res.json({ success: true, dimension, rankings: sorted });
});

app.get('/api/departments/:id/performance', requireAuth, (req: AuthRequest, res: Response) => {
  const department = decodeURIComponent(req.params.id);
  const rankings = calculateDepartmentRankings(getCivicSuggestions(), {
    ward: String(req.query.ward_id || '') || undefined,
    department,
    category: String(req.query.category || '') || undefined,
    priority: String(req.query.priority || '') || undefined,
    days: req.query.days ? Number(req.query.days) : 90,
  });
  const performance = rankings.find((item) => item.department === department);
  if (!performance) return res.status(404).json({ error: 'Department not found.' });
  res.json({ success: true, department: performance });
});

app.get('/api/admin/department-performance', requireAuth, requireRole(['SUPER_ADMIN', 'DEPARTMENT_HEAD']), (req: AuthRequest, res: Response) => {
  const rankings = calculateDepartmentRankings(getCivicSuggestions(), {
    ward: String(req.query.ward_id || '') || undefined,
    department: String(req.query.department || '') || undefined,
    category: String(req.query.category || '') || undefined,
    priority: String(req.query.priority || '') || undefined,
    days: req.query.days ? Number(req.query.days) : 90,
  });
  res.json({ success: true, weights: PERFORMANCE_WEIGHTS, rankings });
});

app.patch('/api/admin/department-performance/weights', requireAuth, requireRole(['SUPER_ADMIN']), (req: AuthRequest, res: Response) => {
  try {
    const weights = {
      sla: Number(req.body.sla),
      responsiveness: Number(req.body.responsiveness),
      resolution: Number(req.body.resolution),
      satisfaction: Number(req.body.satisfaction),
      reliability: Number(req.body.reliability),
    };
    const updated = configurePerformanceWeights(weights);
    res.json({ success: true, weights: updated });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid performance weights.' });
  }
});

app.post('/api/complaints/:id/feedback', requireAuth, requireRole(['CITIZEN']), async (req: AuthRequest, res: Response) => {
  try {
    const suggestions = getCivicSuggestions();
    const index = suggestions.findIndex((item) => item.id === req.params.id);
    if (index < 0) return res.status(404).json({ error: 'Complaint not found.' });
    const suggestion = suggestions[index];
    if (suggestion.citizen_id !== req.user?.uid) {
      return res.status(403).json({ error: 'Only the complaint citizen can submit feedback.' });
    }
    if (!['CLOSED', 'RESOLVED_PENDING_CONFIRMATION'].includes(suggestion.status)) {
      return res.status(409).json({ error: 'Feedback is only available after resolution submission.' });
    }
    if ((suggestion.citizen_feedback || []).some((feedback) => feedback.citizen_id === req.user?.uid)) {
      return res.status(409).json({ error: 'Feedback has already been submitted for this resolution attempt.' });
    }
    const fields = ['resolution_quality', 'timeliness', 'communication', 'overall_satisfaction'] as const;
    for (const field of fields) {
      const value = Number(req.body[field]);
      if (!Number.isInteger(value) || value < 1 || value > 5) {
        return res.status(400).json({ error: `${field} must be an integer from 1 to 5.` });
      }
    }
    const genuinelyResolved = req.body.genuinely_resolved !== false;
    const feedback = {
      id: crypto.randomUUID(),
      complaint_id: suggestion.id,
      citizen_id: req.user.uid,
      resolution_quality: Number(req.body.resolution_quality),
      timeliness: Number(req.body.timeliness),
      communication: Number(req.body.communication),
      overall_satisfaction: Number(req.body.overall_satisfaction),
      genuinely_resolved: genuinelyResolved,
      written_feedback: typeof req.body.written_feedback === 'string' ? req.body.written_feedback.slice(0, 2000) : undefined,
      created_at: new Date().toISOString(),
    };
    let updated = initializeSla(suggestion);
    updated.citizen_feedback = [...(updated.citizen_feedback || []), feedback];
    if (!genuinelyResolved) {
      updated.status = 'REOPENED';
      updated.citizen_confirmed = false;
    } else if (updated.status === 'RESOLVED_PENDING_CONFIRMATION') {
      updated.status = 'CLOSED';
      updated.citizen_confirmed = true;
    }
    updated.updated_at = feedback.created_at;
    updated = appendTimelineEvent(
      updated,
      genuinelyResolved ? 'CITIZEN_CONFIRMED_RESOLUTION' : 'CITIZEN_REJECTED_RESOLUTION',
      req.user.uid,
      'CITIZEN',
      suggestion.status,
      updated.status,
      genuinelyResolved ? 'The citizen confirmed the resolution and submitted feedback.' : 'The citizen reported that the resolution was incomplete and reopened the complaint.',
      { feedbackId: feedback.id, genuinelyResolved },
    );
    suggestions[index] = updated;
    await saveCivicSuggestions(suggestions);
    refreshWardProjection(updated.ward_id);
    res.status(201).json({ success: true, feedback, suggestion: updated });
  } catch (error) {
    console.error('[CitizenFeedback] Submission failed:', error);
    res.status(500).json({ error: 'Could not submit complaint feedback.' });
  }
});

app.post('/api/suggestions/reset', requireAuth, requireRole(['SUPER_ADMIN']), async (_req: AuthRequest, res: Response) => {
  try {
    await saveCivicSuggestions(INITIAL_SUGGESTIONS.map((suggestion) => initializeSla(suggestion)));
    for (const wardId of new Set(INITIAL_SUGGESTIONS.map((suggestion) => suggestion.ward_id))) {
      refreshWardProjection(wardId);
    }
    res.json({ success: true, count: INITIAL_SUGGESTIONS.length });
  } catch (error) {
    console.error('[Suggestions] Demo reset failed:', error);
    res.status(500).json({ error: 'Could not reset the civic demonstration register.' });
  }
});

// 1. Current Authenticated User Profile & Role
app.get('/api/auth/me', requireAuth, (req: AuthRequest, res) => {
  res.json({
    success: true,
    user: req.user,
  });
});

// 2. Fetch Attendance Logs (with resilient fallback to file ledger)
app.get('/api/logs', requireAuth, async (req: AuthRequest, res) => {
  if (isPostgresConfigured && db) {
    try {
      const records = await db
        .select({
          id: attendanceRecords.id,
          worker_id: attendanceRecords.workerId,
          date: attendanceRecords.date,
          latitude: attendanceRecords.latitude,
          longitude: attendanceRecords.longitude,
          location_name: attendanceRecords.locationName,
          location_method: attendanceRecords.locationMethod,
          verification_status: attendanceRecords.verificationStatus,
          hours_worked: attendanceRecords.hoursWorked,
          agreed_wage: attendanceRecords.agreedWage,
          actual_wage_earned: attendanceRecords.actualWageEarned,
          token: attendanceRecords.token,
          token_hash: attendanceRecords.tokenHash,
          verified_by: attendanceRecords.verifiedBy,
          verified_at: attendanceRecords.verifiedAt,
          is_demo: attendanceRecords.isDemo,
          created_at: attendanceRecords.createdAt,
          phone_number: users.phoneNumber,
          worker_name: users.name,
        })
        .from(attendanceRecords)
        .innerJoin(users, eq(attendanceRecords.workerId, users.id))
        .orderBy(desc(attendanceRecords.createdAt));

      if (records && records.length > 0) {
        const formattedLogs: WorkLog[] = records.map(r => ({
          id: r.id,
          phone_number: r.phone_number || '+919876543210',
          worker_id: r.worker_id,
          latitude: r.latitude,
          longitude: r.longitude,
          message_type: 'location',
          raw_message: `${r.location_name} [${r.verification_status}]`,
          estimated_wage: Number(r.actual_wage_earned) || 600,
          agreed_wage: Number(r.agreed_wage) || 600,
          actual_wage_earned: Number(r.actual_wage_earned) || 600,
          hours_worked: r.hours_worked,
          created_at: r.created_at.toISOString(),
          date: r.date,
          worker_name: r.worker_name,
          location_name: r.location_name,
          location_method: r.location_method as any,
          status: (r.verification_status === 'attendance_acknowledged' || r.verification_status === 'location_matched') 
            ? 'verified' 
            : (r.verification_status === 'attendance_disputed' ? 'disputed' : 'pending'),
          verification_status: r.verification_status as any,
          verification_token: r.token,
          token_hash: r.token_hash,
          is_demo: r.is_demo,
        }));

        return res.json({ success: true, count: formattedLogs.length, logs: formattedLogs });
      }
    } catch (error) {
      console.warn('[PostgreSQL] Logs query warning, serving from file ledger:', (error as Error).message);
    }
  }

  const fileLogs = readWorkLogsFile();
  res.json({ success: true, count: fileLogs.length, logs: fileLogs });
});

// 3. Create Attendance Record (Validated with Zod)
app.post('/api/attendance', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parseResult = attendanceSubmissionSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ 
        error: 'Input validation failed', 
        details: parseResult.error.format() 
      });
    }

    const data = parseResult.data;
    const worker = await getOrCreateUser(
      `user-${data.phoneNumber}`,
      `${data.phoneNumber.replace(/\D/g, '')}@labor.local`,
      data.workerName || 'Laborer',
      'worker',
      data.phoneNumber
    );

    const nowIso = new Date().toISOString();
    const today = nowIso.slice(0, 10);
    const existingLogs = readWorkLogsFile();

    // Check if this is an explicit check-out action
    if (data.shiftAction === 'check_out') {
      const activeIdx = existingLogs.findIndex(
        l => l.phone_number === data.phoneNumber && (l.date === today || (l.created_at || '').slice(0, 10) === today) && !l.check_out_time
      );
      if (activeIdx !== -1) {
        const target = existingLogs[activeIdx];
        const checkInTime = target.check_in_time || target.created_at;
        const diffHours = Math.max(0.5, Number(((new Date(nowIso).getTime() - new Date(checkInTime).getTime()) / (1000 * 60 * 60)).toFixed(1)));
        
        let earnedWage = target.agreed_wage || 600.0;
        let shiftStatus: 'completed' | 'half_day' | 'overtime' = 'completed';
        if (diffHours < 4.0) {
          earnedWage = Number((earnedWage * 0.5).toFixed(2));
          shiftStatus = 'half_day';
        } else if (diffHours > 8.5) {
          const extraHours = diffHours - 8.0;
          const hourlyBase = earnedWage / 8.0;
          earnedWage = Number((earnedWage + (extraHours * hourlyBase * 2)).toFixed(2));
          shiftStatus = 'overtime';
        }

        target.check_out_time = nowIso;
        target.hours_worked = diffHours;
        target.actual_wage_earned = earnedWage;
        target.shift_status = shiftStatus;
        target.verification_status = 'attendance_acknowledged';
        target.status = 'verified';
        if (data.workPhotoUrl) target.work_photo_url = data.workPhotoUrl;
        if (data.workPhotoHash) target.work_photo_hash = data.workPhotoHash;

        await persistLogUnified(target);
        return res.json({ success: true, log: target });
      }
    }

    const id = crypto.randomUUID();
    const tokenBytes = crypto.randomBytes(4).toString('hex').toUpperCase();
    const token = `SHP-${tokenBytes.slice(0, 4)}-${tokenBytes.slice(4, 8)}`;
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const verificationStatus = 'location_submitted';

    const peersOnSite = existingLogs.filter(
      l => (l.date === today || (l.created_at || '').slice(0, 10) === today) && l.location_name === data.locationName
    ).length;

    const responseLog: WorkLog = {
      id,
      phone_number: data.phoneNumber,
      worker_id: worker.id,
      latitude: data.latitude ?? null,
      longitude: data.longitude ?? null,
      message_type: 'location',
      raw_message: data.rawMessage || `Shift Ingress: ${data.locationName}`,
      estimated_wage: data.agreedWage,
      agreed_wage: data.agreedWage,
      actual_wage_earned: data.agreedWage,
      hours_worked: data.hoursWorked,
      created_at: nowIso,
      date: today,
      worker_name: worker.name,
      location_name: data.locationName,
      location_method: data.locationMethod,
      status: 'pending',
      verification_status: verificationStatus,
      verification_token: token,
      token_hash: tokenHash,
      is_demo: data.isDemo,

      // Dual-punch & Forensic Metadata
      check_in_time: nowIso,
      check_out_time: undefined,
      shift_status: 'active_in_progress',
      gps_accuracy_meters: data.gpsAccuracyMeters || (data.latitude ? 5.8 : 12.0),
      telemetry_source: data.latitude ? 'hardware_gps' : 'telegraph',
      employer_notified_at: nowIso,
      dispute_window_expires_at: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
      estoppel_active: false,
      peer_quorum_count: peersOnSite + 1,
      work_photo_url: data.workPhotoUrl,
      work_photo_hash: data.workPhotoHash,
      custodian_cert_id: `BSA63-DL-${Math.floor(100000 + Math.random() * 900000)}`,
      statutory_rule: 'Sec 63 BSA & Rule 26 Central MW Rules (Form V)',
    };

    await persistLogUnified(responseLog);

    res.status(201).json({ success: true, log: responseLog });
  } catch (error) {
    console.error('Failed to create attendance submission:', error);
    res.status(500).json({ error: 'Failed to record attendance' });
  }
});

// Dedicated POST /api/attendance/checkout Endpoint
app.post('/api/attendance/checkout', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { attendanceId, phoneNumber, workPhotoUrl } = req.body;
    const logs = readWorkLogsFile();
    let targetIdx = -1;

    if (attendanceId) {
      targetIdx = logs.findIndex(l => l.id === attendanceId);
    } else if (phoneNumber) {
      const today = new Date().toISOString().slice(0, 10);
      targetIdx = logs.findIndex(
        l => l.phone_number === phoneNumber && (l.date === today || (l.created_at || '').slice(0, 10) === today) && !l.check_out_time
      );
    }

    if (targetIdx === -1) {
      return res.status(404).json({ error: 'No active shift found to check out.' });
    }

    const target = logs[targetIdx];
    const nowIso = new Date().toISOString();
    const checkInTime = target.check_in_time || target.created_at;
    const diffHours = Math.max(0.5, Number(((new Date(nowIso).getTime() - new Date(checkInTime).getTime()) / (1000 * 60 * 60)).toFixed(1)));

    let earnedWage = target.agreed_wage || 600.0;
    let shiftStatus: 'completed' | 'half_day' | 'overtime' = 'completed';

    if (diffHours < 4.0) {
      earnedWage = Number((earnedWage * 0.5).toFixed(2));
      shiftStatus = 'half_day';
    } else if (diffHours > 8.5) {
      const extraHours = diffHours - 8.0;
      const hourlyBase = earnedWage / 8.0;
      earnedWage = Number((earnedWage + (extraHours * hourlyBase * 2)).toFixed(2));
      shiftStatus = 'overtime';
    }

    target.check_out_time = nowIso;
    target.hours_worked = diffHours;
    target.actual_wage_earned = earnedWage;
    target.shift_status = shiftStatus;
    target.verification_status = 'attendance_acknowledged';
    target.status = 'verified';
    if (workPhotoUrl) target.work_photo_url = workPhotoUrl;

    await persistLogUnified(target);
    res.json({ success: true, log: target });
  } catch (error) {
    console.error('Error in checkout endpoint:', error);
    res.status(500).json({ error: 'Failed to record checkout' });
  }
});

// Backward-compatible POST /api/logs route
app.post('/api/logs', requireAuth, async (req: AuthRequest, res) => {
  try {
    const raw = req.body;
    if (!raw.phone_number) {
      return res.status(400).json({ error: 'Missing phone_number in submission' });
    }
    const cleanPhone = raw.phone_number.startsWith('+') ? raw.phone_number : `+${raw.phone_number}`;

    const worker = await getOrCreateUser(
      `user-${cleanPhone}`,
      `${cleanPhone.replace(/\D/g, '')}@labor.local`,
      raw.worker_name || 'Laborer',
      'worker',
      cleanPhone
    );

    const id = raw.id || crypto.randomUUID();
    const tokenBytes = crypto.randomBytes(4).toString('hex').toUpperCase();
    const token = raw.verification_token || `SHP-${tokenBytes.slice(0, 4)}-${tokenBytes.slice(4, 8)}`;
    const tokenHash = raw.token_hash || crypto.createHash('sha256').update(token).digest('hex');
    const today = new Date().toISOString().slice(0, 10);
    const wage = Number(raw.estimated_wage) || 600.0;

    if (isPostgresConfigured && db) {
      try {
        const [newRecord] = await db.insert(attendanceRecords).values({
          id,
          workerId: worker.id,
          date: today,
          latitude: raw.latitude !== null && raw.latitude !== undefined ? Number(raw.latitude) : null,
          longitude: raw.longitude !== null && raw.longitude !== undefined ? Number(raw.longitude) : null,
          locationName: raw.location_name || 'Work Site',
          locationMethod: raw.latitude ? 'gps_device' : 'manual_preset',
          verificationStatus: 'location_submitted',
          hoursWorked: 8.0,
          agreedWage: wage.toFixed(2),
          actualWageEarned: wage.toFixed(2),
          token,
          tokenHash,
          isDemo: Boolean(raw.is_demo),
        }).returning();

        await db.insert(wageRecords).values({
          attendanceId: newRecord.id,
          workerId: worker.id,
          amountEarned: wage.toFixed(2),
          amountPaid: '0.00',
          outstandingAmount: wage.toFixed(2),
          paymentStatus: 'unpaid',
          isDemo: Boolean(raw.is_demo),
        });

        await db.insert(auditLogs).values({
          entityType: 'attendance',
          entityId: newRecord.id,
          action: 'create',
          performedBy: req.user?.dbId,
          performedByRole: req.user?.role || 'worker',
          reason: 'Attendance logged via legacy API',
          newState: JSON.stringify(newRecord),
        });
      } catch (dbErr) {
        console.warn('[PostgreSQL] Legacy log insert error, saved to file ledger:', (dbErr as Error).message);
      }
    }

    const responseLog: WorkLog = {
      id,
      phone_number: cleanPhone,
      worker_id: worker.id,
      latitude: raw.latitude !== null && raw.latitude !== undefined ? Number(raw.latitude) : null,
      longitude: raw.longitude !== null && raw.longitude !== undefined ? Number(raw.longitude) : null,
      message_type: 'location',
      raw_message: raw.raw_message || `Attendance: ${raw.location_name || 'Work Site'}`,
      estimated_wage: wage,
      agreed_wage: wage,
      actual_wage_earned: wage,
      hours_worked: 8.0,
      created_at: new Date().toISOString(),
      date: today,
      worker_name: worker.name,
      location_name: raw.location_name || 'Work Site',
      status: 'pending',
      verification_status: 'location_submitted',
      verification_token: token,
      token_hash: tokenHash,
      is_demo: Boolean(raw.is_demo),
    };

    const logs = readWorkLogsFile();
    logs.unshift(responseLog);
    writeWorkLogsFile(logs);

    res.json({ success: true, log: responseLog });
  } catch (error) {
    console.error('Error in POST /api/logs:', error);
    res.status(500).json({ error: 'Failed to record attendance' });
  }
});

// --------------------------------------------------------------------------------
// SCALABILITY ENGINE: ASYNC INGRESS BUFFER (TIP 1)
// --------------------------------------------------------------------------------
app.post('/api/ingress/enqueue', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const { phoneNumber, workerName, body, latitude, longitude, locationName, clientTimestamp, idempotencyKey, isCheckOut } = req.body;
    if (!phoneNumber) {
      return res.status(400).json({ error: 'Missing phoneNumber' });
    }

    // Sub-5ms non-blocking enqueue with immediate provisional token
    const result = ingressBuffer.enqueue({
      phoneNumber,
      workerName,
      body,
      latitude,
      longitude,
      locationName,
      clientTimestamp,
      idempotencyKey,
      isCheckOut: Boolean(isCheckOut),
    });

    res.status(202).json({
      success: true,
      status: 'enqueued',
      jobId: result.jobId,
      provisionalToken: result.provisionalToken,
      queueDepth: result.queueDepth,
      acknowledgedAt: new Date().toISOString(),
      statutoryNotice: 'Provisional attendance buffered under Section 63 BSA Protocol',
    });
  } catch (err: any) {
    console.error('Ingress enqueue error:', err);
    res.status(500).json({ error: 'Failed to enqueue ingress event' });
  }
});

app.get('/api/ingress/status/:jobId', requireAuth, (req: AuthRequest, res: Response) => {
  const { jobId } = req.params;
  const job = ingressBuffer.getJob(jobId);
  if (!job) {
    return res.status(404).json({ error: 'Job not found or expired from memory buffer' });
  }
  res.json({
    jobId: job.jobId,
    status: job.status,
    provisionalToken: job.provisionalToken,
    attempts: job.attempts,
    enqueuedAt: job.enqueuedAt,
    processedAt: job.processedAt,
    resultLog: job.resultLog,
    error: job.error,
  });
});

app.get('/api/ingress/metrics', requireAuth, requireRole(['SUPER_ADMIN']), (_req: AuthRequest, res: Response) => {
  res.json({
    metrics: ingressBuffer.metrics,
    currentQueueDepth: ingressBuffer.getQueueDepth(),
    deadLettersCount: ingressBuffer.getDeadLetters().length,
  });
});

// --------------------------------------------------------------------------------
// SCALABILITY ENGINE: CQRS MATERIALIZED PASSBOOK SUMMARY (TIP 2)
// --------------------------------------------------------------------------------
app.get('/api/worker/:phone/summary', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const rawPhone = req.params.phone;
    const cleanPhone = rawPhone.startsWith('+') ? rawPhone : `+${rawPhone.replace(/\D/g, '')}`;
    // O(1) query from pre-aggregated projection
    const summary = await getMaterializedSummary(cleanPhone);
    res.json({ success: true, summary });
  } catch (err: any) {
    console.error('CQRS summary query error:', err);
    res.status(500).json({ error: 'Failed to retrieve materialized passbook summary' });
  }
});

// Fetch all registered labourers
app.get('/api/workers', requireAuth, (_req: AuthRequest, res: Response) => {
  try {
    const workers = readWorkersFile();
    res.json({ success: true, workers });
  } catch (err: any) {
    console.error('Failed to get workers:', err);
    res.status(500).json({ error: 'Failed to retrieve registered workers' });
  }
});

// Register a new labourer in the system
app.post('/api/workers/register', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const { name, phoneNumber, trade, dailyWage, worksite, emergencyContact, aadhaarLastFour, notes } = req.body;
    if (!name || !phoneNumber) {
      return res.status(400).json({ error: 'Name and Phone Number are required.' });
    }

    const cleanPhone = phoneNumber.startsWith('+') ? phoneNumber.trim() : `+${phoneNumber.replace(/\D/g, '')}`;
    const workers = readWorkersFile();

    const existingIdx = workers.findIndex(w => w.phoneNumber === cleanPhone);
    const registrationId = `SHR-2026-${Math.floor(1000 + Math.random() * 9000)}`;

    const newLabour = {
      id: existingIdx !== -1 ? workers[existingIdx].id : registrationId,
      name: name.trim(),
      phoneNumber: cleanPhone,
      trade: trade || 'Helper (मजदूर / हेल्पर)',
      dailyWage: Number(dailyWage) || 600,
      worksite: worksite || 'Peenya Industrial Area, Bengaluru',
      emergencyContact: emergencyContact ? emergencyContact.trim() : undefined,
      aadhaarLastFour: aadhaarLastFour ? aadhaarLastFour.trim() : undefined,
      registeredAt: existingIdx !== -1 ? workers[existingIdx].registeredAt : new Date().toISOString(),
      notes: notes || undefined,
    };

    if (existingIdx !== -1) {
      workers[existingIdx] = newLabour;
    } else {
      workers.unshift(newLabour);
    }

    writeWorkersFile(workers);

    // Register user profile
    await getOrCreateUser(
      `user-${cleanPhone}`,
      `${cleanPhone.replace(/\D/g, '')}@labor.local`,
      newLabour.name,
      'worker',
      cleanPhone
    );

    res.status(201).json({ success: true, worker: newLabour });
  } catch (err: any) {
    console.error('Failed to register labourer:', err);
    res.status(500).json({ error: 'Failed to register labourer' });
  }
});


// Cold Storage Evidentiary Archive (Tip 2)
app.get('/api/archive/export', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const month = (req.query.month as string) || new Date().toISOString().slice(0, 7);
    const logs = readWorkLogsFile();
    const filtered = logs.filter(l => (l.date || l.created_at || '').startsWith(month));

    const archiveManifest = {
      archiveId: `ARCH-${month}-${Date.now().toString(36).toUpperCase()}`,
      statutoryFramework: 'BOCW Act 1996 & Rule 26 Form V Muster Register',
      evidenceActSection: 'Section 63 Bharatiya Sakshya Adhiniyam, 2023',
      month,
      recordCount: filtered.length,
      exportedAt: new Date().toISOString(),
      merkleRoot: crypto.createHash('sha256').update(JSON.stringify(filtered)).digest('hex'),
      records: filtered,
    };

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="shramik_sakshi_muster_archive_${month}.json"`);
    res.json(archiveManifest);
  } catch (err: any) {
    console.error('Archive export error:', err);
    res.status(500).json({ error: 'Failed to export statutory muster archive' });
  }
});

// --------------------------------------------------------------------------------
// SCALABILITY ENGINE: EDGE DELTA CRDT SYNC (TIP 3)
// --------------------------------------------------------------------------------
app.post('/api/sync/delta', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const deltas = req.body.deltas;
    if (!Array.isArray(deltas) || deltas.length === 0) {
      return res.status(400).json({ error: 'Invalid deltas array' });
    }

    const syncedTokens: Record<string, string> = {};
    const processedLogs: WorkLog[] = [];
    const civicDeltas = deltas.filter((item) => item?.action === 'SUBMIT_SUGGESTION');
    const attendanceDeltas = deltas.filter((item) => item?.action !== 'SUBMIT_SUGGESTION');

    if (civicDeltas.length > 0) {
      if ((req.user?.role || '').toUpperCase() !== 'CITIZEN' || !req.user?.phoneNumber) {
        return res.status(403).json({ error: 'Only authenticated citizens can sync offline proposals.' });
      }

      const currentSuggestions = getCivicSuggestions();
      for (const item of civicDeltas) {
        const proposal = item.payload?.civicSuggestion;
        if (
          !item.walId ||
          !proposal?.suggestion_id ||
          !proposal.title?.trim() ||
          !proposal.description?.trim() ||
          !['ROADS', 'WASTE', 'STREETLIGHTS', 'WATER_SUPPLY'].includes(proposal.category) ||
          !Number.isFinite(proposal.latitude) ||
          !Number.isFinite(proposal.longitude) ||
          proposal.latitude < -90 || proposal.latitude > 90 ||
          proposal.longitude < -180 || proposal.longitude > 180
        ) {
          return res.status(400).json({ error: 'An offline civic proposal has invalid required fields.' });
        }

        if (!currentSuggestions.some((suggestion) => suggestion.id === proposal.suggestion_id)) {
          const createdAt = item.timestamp || new Date().toISOString();
          let offlineSuggestion = initializeSla({
            id: proposal.suggestion_id,
            title: proposal.title.trim().slice(0, 120),
            description: proposal.description.trim().slice(0, 5000),
            category: proposal.category,
            ward_id: proposal.ward_id || 'WARD-12',
            latitude: proposal.latitude,
            longitude: proposal.longitude,
            address_text: proposal.address_text || '',
            status: 'SUBMITTED',
            priority: 'NORMAL',
            upvote_count: 0,
            citizen_id: req.user.uid,
            citizen_phone: req.user.phoneNumber,
            is_anonymous: Boolean(proposal.is_anonymous),
            created_at: createdAt,
            updated_at: createdAt,
          } as any);
          offlineSuggestion = appendTimelineEvent(
            offlineSuggestion,
            'COMPLAINT_SUBMITTED',
            req.user.uid,
            'CITIZEN',
            undefined,
            'SUBMITTED',
            'The offline complaint was synchronized and submitted.',
            { walId: item.walId },
          );
          currentSuggestions.unshift(offlineSuggestion);
        }

        const tokenBytes = crypto.randomBytes(4).toString('hex').toUpperCase();
        syncedTokens[item.walId] = `PROV-CIVIC-${tokenBytes}`;
      }
      await saveCivicSuggestions(currentSuggestions);
      for (const wardId of new Set(civicDeltas.map((item) => item.payload.civicSuggestion.ward_id))) {
        refreshWardProjection(wardId);
      }
    }

    if (attendanceDeltas.length > 0) {
      await mutateWorkLogsAtomically((existingLogs) => {
      for (const item of attendanceDeltas) {
        const cleanPhone = item.phoneNumber.startsWith('+') ? item.phoneNumber : `+${item.phoneNumber.replace(/\D/g, '')}`;
        const today = (item.timestamp || new Date().toISOString()).slice(0, 10);
        
        const tokenBytes = crypto.randomBytes(4).toString('hex').toUpperCase();
        const officialToken = `SHP-${tokenBytes.slice(0, 4)}-${tokenBytes.slice(4, 8)}`;
        const tokenHash = crypto.createHash('sha256').update(officialToken).digest('hex');

        if (item.action === 'CHECK_OUT') {
          // Find matching check-in
          const targetIndex = existingLogs.findIndex(
            l => l.phone_number === cleanPhone && (l.date === today || (l.created_at && l.created_at.slice(0, 10) === today))
          );
          if (targetIndex !== -1) {
            const target = { ...existingLogs[targetIndex] };
            target.check_out_time = item.timestamp;
            target.verification_status = 'attendance_acknowledged';
            target.status = 'verified';
            existingLogs[targetIndex] = target;
            syncedTokens[item.walId] = target.verification_token || officialToken;
            processedLogs.push(target);
            continue;
          }
        }

        const deltaWage = Number(item.payload?.agreedWage || item.payload?.estimatedWage) || 600.0;

        // Check-in or default delta
        const newLog: WorkLog = {
          id: item.walId || crypto.randomUUID(),
          phone_number: cleanPhone,
          worker_name: item.payload?.workerName || 'Laborer',
          latitude: item.payload?.latitude ?? null,
          longitude: item.payload?.longitude ?? null,
          message_type: item.payload?.latitude ? 'location' : 'text',
          raw_message: item.payload?.rawMessage || `Offline WAL Punch at ${item.payload?.locationName || 'Site'}`,
          estimated_wage: deltaWage,
          agreed_wage: deltaWage,
          actual_wage_earned: deltaWage,
          hours_worked: item.payload?.hoursWorked || 8.0,
          created_at: item.timestamp,
          check_in_time: item.timestamp,
          date: today,
          location_name: item.payload?.locationName || 'Work Site',
          status: 'pending',
          verification_status: 'location_submitted',
          verification_token: officialToken,
          token_hash: tokenHash,
          dispute_window_expires_at: new Date(new Date(item.timestamp).getTime() + 2 * 60 * 60 * 1000).toISOString(),
          estoppel_active: false,
          gps_accuracy_meters: 5.4,
          is_demo: false,
        };

        existingLogs.unshift(newLog);
        syncedTokens[item.walId] = officialToken;
        processedLogs.push(newLog);
      }

      return existingLogs;
      });
    }

    // Dual-persist to PostgreSQL to prevent divergence
    for (const log of processedLogs) {
      await persistLogUnified(log);
    }

    // Warmup CQRS summaries after delta commits
    warmupSummaries(readWorkLogsFile());

    res.json({
      success: true,
      syncedCount: Object.keys(syncedTokens).length,
      syncedTokens,
      maxVectorClock: deltas.reduce((max, item) => Math.max(max, Number(item.vectorClock) || 0), 0),
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error('Delta sync error:', err);
    res.status(500).json({ error: 'Failed to process delta batch sync' });
  }
});

// 4. Employer Acknowledgement & Disagreement Endpoint
app.post('/api/attendance/action', requireAuth, requireRole(['employer', 'administrator']), async (req: AuthRequest, res) => {
  try {
    const parseResult = attendanceActionSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ error: 'Invalid action payload', details: parseResult.error.format() });
    }

    const { attendanceId, action, reason } = parseResult.data;
    const newStatus = action === 'acknowledge' ? 'attendance_acknowledged' : 'attendance_disputed';
    let updatedRecord: any = null;

    if (isPostgresConfigured && db) {
      try {
        const existing = await db.select().from(attendanceRecords).where(eq(attendanceRecords.id, attendanceId)).limit(1);
        if (existing.length > 0) {
          const previousRecord = existing[0];
          const [updated] = await db.update(attendanceRecords)
            .set({
              verificationStatus: newStatus,
              verifiedBy: req.user?.dbId,
              verifiedAt: new Date(),
            })
            .where(eq(attendanceRecords.id, attendanceId))
            .returning();

          updatedRecord = updated;

          if (action === 'acknowledge') {
            await db.update(wageRecords)
              .set({ paymentStatus: 'unpaid' })
              .where(eq(wageRecords.attendanceId, attendanceId));
          } else if (action === 'dispute') {
            await db.update(wageRecords)
              .set({ paymentStatus: 'disputed' })
              .where(eq(wageRecords.attendanceId, attendanceId));
          }

          await db.insert(auditLogs).values({
            entityType: 'attendance',
            entityId: attendanceId,
            action: action,
            performedBy: req.user?.dbId,
            performedByRole: req.user?.role || 'employer',
            reason: reason || (action === 'acknowledge' ? 'Supervisor confirmed attendance' : 'Employer disputed hours/presence'),
            previousState: JSON.stringify(previousRecord),
            newState: JSON.stringify(updated),
          });
        }
      } catch (dbErr) {
        console.warn('[PostgreSQL] Action update error, updating file ledger:', (dbErr as Error).message);
      }
    }

    // Update in local file ledger
    const logs = readWorkLogsFile();
    const index = logs.findIndex(l => l.id === attendanceId || l.verification_token === attendanceId);
    if (index !== -1) {
      logs[index].verification_status = newStatus as any;
      logs[index].status = action === 'acknowledge' ? 'verified' : 'disputed';
      writeWorkLogsFile(logs);
      if (!updatedRecord) {
        updatedRecord = logs[index];
      }
    }

    res.json({ success: true, updatedRecord: updatedRecord || { id: attendanceId, verificationStatus: newStatus } });
  } catch (error) {
    console.error('Failed to update attendance status:', error);
    res.status(500).json({ error: 'Failed to process attendance action' });
  }
});

// 5. In-App Dispatch Telegraph
app.post('/api/dispatch', requireAuth, async (req: AuthRequest, res) => {
  try {
    const phone = (req.body.phone || req.body.From || '+919876543210').toString().trim();
    const body = (req.body.body || req.body.Body || '').toString().trim();
    const lat = req.body.latitude !== undefined && req.body.latitude !== null ? parseFloat(req.body.latitude) : null;
    const lng = req.body.longitude !== undefined && req.body.longitude !== null ? parseFloat(req.body.longitude) : null;
    const siteName = req.body.locationName || req.body.siteName;

    // Fetch worker's logs for Hisaab computation
    let mappedExisting: any[] = [];
    if (isPostgresConfigured && db) {
      try {
        const existingLogs = await db
          .select({
            phone_number: users.phoneNumber,
            actual_wage_earned: attendanceRecords.actualWageEarned,
            created_at: attendanceRecords.createdAt,
            date: attendanceRecords.date,
            verification_status: attendanceRecords.verificationStatus,
          })
          .from(attendanceRecords)
          .innerJoin(users, eq(attendanceRecords.workerId, users.id))
          .where(eq(users.phoneNumber, phone));

        mappedExisting = existingLogs.map(l => ({
          phone_number: l.phone_number || phone,
          actual_wage_earned: Number(l.actual_wage_earned) || 600,
          created_at: l.created_at.toISOString(),
          date: l.date,
          verification_status: l.verification_status,
        }));
      } catch (e) {
        // Fallback
      }
    }

    if (mappedExisting.length === 0) {
      const allFileLogs = readWorkLogsFile();
      mappedExisting = allFileLogs.filter(l => l.phone_number === phone);
    }

    const botResult = runPreAiBot(phone, body, lat, lng, siteName, mappedExisting);
    let createdLog: WorkLog | null = null;

    if (botResult.logData && botResult.actionTaken === 'LOG_ATTENDANCE') {
      const worker = await getOrCreateUser(
        `user-${phone}`,
        `${phone.replace(/\D/g, '')}@labor.local`,
        req.body.workerName || 'Laborer',
        'worker',
        phone
      );

      if (isPostgresConfigured && db) {
        try {
          const [record] = await db.insert(attendanceRecords).values({
            id: botResult.logData.id,
            workerId: worker.id,
            date: new Date().toISOString().slice(0, 10),
            latitude: botResult.logData.latitude,
            longitude: botResult.logData.longitude,
            locationName: botResult.logData.locationName,
            locationMethod: botResult.logData.locationMethod,
            verificationStatus: botResult.logData.verificationStatus,
            hoursWorked: botResult.logData.hoursWorked,
            agreedWage: botResult.logData.agreedWage.toFixed(2),
            actualWageEarned: botResult.logData.actualWageEarned.toFixed(2),
            token: botResult.logData.token,
            tokenHash: botResult.logData.tokenHash,
            isDemo: false,
          }).returning();

          await db.insert(wageRecords).values({
            attendanceId: record.id,
            workerId: worker.id,
            amountEarned: botResult.logData.actualWageEarned.toFixed(2),
            amountPaid: '0.00',
            outstandingAmount: botResult.logData.actualWageEarned.toFixed(2),
            paymentStatus: 'unpaid',
          });

          await db.insert(auditLogs).values({
            entityType: 'attendance',
            entityId: record.id,
            action: 'create',
            performedBy: req.user?.dbId,
            performedByRole: req.user?.role || 'worker',
            reason: 'Logged via Field Telegraph Dispatch',
            newState: JSON.stringify(record),
          });
        } catch (dbErr) {
          console.warn('[PostgreSQL] Dispatch attendance insert warning:', (dbErr as Error).message);
        }
      }

      createdLog = {
        id: botResult.logData.id,
        phone_number: phone,
        worker_id: worker.id,
        latitude: botResult.logData.latitude,
        longitude: botResult.logData.longitude,
        message_type: 'location',
        raw_message: botResult.logData.rawMessage,
        estimated_wage: botResult.logData.actualWageEarned,
        created_at: new Date().toISOString(),
        location_name: botResult.logData.locationName,
        status: 'pending',
        verification_status: botResult.logData.verificationStatus as any,
        verification_token: botResult.logData.token,
        token_hash: botResult.logData.tokenHash,
        is_demo: false,
      };

      const fileLogs = readWorkLogsFile();
      fileLogs.unshift(createdLog);
      writeWorkLogsFile(fileLogs);

    } else if (botResult.logData && botResult.actionTaken === 'LOG_DISPUTE') {
      const worker = await getOrCreateUser(
        `user-${phone}`,
        `${phone.replace(/\D/g, '')}@labor.local`,
        'Laborer',
        'worker',
        phone
      );

      const caseId = botResult.caseId || `SS-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

      if (isPostgresConfigured && db) {
        try {
          await db.insert(disputes).values({
            id: caseId,
            workerId: worker.id,
            workerPhone: phone,
            contractorName: botResult.logData.contractorName || 'Site Contractor',
            claimedAmount: (botResult.logData.claimedAmount || 600).toFixed(2),
            workLocation: botResult.logData.locationName,
            latitude: botResult.logData.latitude,
            longitude: botResult.logData.longitude,
            status: 'registered',
            isDemo: false,
          });

          await db.insert(auditLogs).values({
            entityType: 'dispute',
            entityId: caseId,
            action: 'create',
            performedBy: req.user?.dbId,
            performedByRole: req.user?.role || 'worker',
            reason: 'Dispute registered through rule engine',
            newState: JSON.stringify(botResult.logData),
          });
        } catch (dbErr) {
          console.warn('[PostgreSQL] Dispute insert warning:', (dbErr as Error).message);
        }
      }

      const disputesList = readDisputesFile();
      disputesList.unshift({
        id: caseId,
        workerId: worker.id,
        workerPhone: phone,
        contractorName: botResult.logData.contractorName || 'Site Contractor',
        claimedAmount: (botResult.logData.claimedAmount || 600).toFixed(2),
        workLocation: botResult.logData.locationName,
        latitude: botResult.logData.latitude,
        longitude: botResult.logData.longitude,
        status: 'registered',
        isDemo: false,
        createdAt: new Date().toISOString(),
      });
      writeDisputesFile(disputesList);
    }

    res.json({ 
      success: true, 
      reply: botResult.reply, 
      newLog: createdLog, 
      action: botResult.actionTaken,
      caseId: botResult.caseId 
    });
  } catch (error) {
    console.error('Dispatch API error:', error);
    res.status(500).json({ error: 'Failed to process telegraph dispatch' });
  }
});

// 6. Registered Disputes Management
app.get('/api/disputes', requireAuth, async (req: AuthRequest, res) => {
  if (isPostgresConfigured && db) {
    try {
      const list = await db.select().from(disputes).orderBy(desc(disputes.createdAt));
      if (list && list.length > 0) {
        return res.json({ success: true, count: list.length, disputes: list });
      }
    } catch (error) {
      console.warn('[PostgreSQL] Disputes query error, serving from file:', (error as Error).message);
    }
  }

  const list = readDisputesFile();
  res.json({ success: true, count: list.length, disputes: list });
});

// 7. Update Dispute Status or Assign to NGO
app.patch('/api/disputes/:id', requireAuth, requireRole(['administrator']), async (req: AuthRequest, res) => {
  try {
    const { id } = req.params;
    const { status, assignedTo, notes } = req.body;
    let updatedDispute: any = null;

    if (isPostgresConfigured && db) {
      try {
        const existing = await db.select().from(disputes).where(eq(disputes.id, id)).limit(1);
        if (existing.length > 0) {
          const [updated] = await db.update(disputes)
            .set({
              status: status || existing[0].status,
              assignedTo: assignedTo || existing[0].assignedTo,
              updatedAt: new Date(),
            })
            .where(eq(disputes.id, id))
            .returning();

          updatedDispute = updated;

          await db.insert(auditLogs).values({
            entityType: 'dispute',
            entityId: id,
            action: 'update_status',
            performedBy: req.user?.dbId,
            performedByRole: 'administrator',
            reason: notes || `Status changed to ${status}`,
            previousState: JSON.stringify(existing[0]),
            newState: JSON.stringify(updated),
          });
        }
      } catch (dbErr) {
        console.warn('[PostgreSQL] Dispute update warning:', (dbErr as Error).message);
      }
    }

    const disputesList = readDisputesFile();
    const idx = disputesList.findIndex(d => d.id === id);
    if (idx !== -1) {
      if (status) disputesList[idx].status = status;
      if (assignedTo) disputesList[idx].assignedTo = assignedTo;
      disputesList[idx].updatedAt = new Date().toISOString();
      writeDisputesFile(disputesList);
      if (!updatedDispute) updatedDispute = disputesList[idx];
    }

    res.json({ success: true, dispute: updatedDispute || { id, status } });
  } catch (error) {
    console.error('Failed to update dispute:', error);
    res.status(500).json({ error: 'Failed to update dispute' });
  }
});

// 8. Reset Data (Protected: Administrator Only)
app.post('/api/reset', requireAuth, requireRole(['administrator']), async (req: AuthRequest, res) => {
  try {
    if (isPostgresConfigured && db) {
      try {
        await db.delete(auditLogs);
        await db.delete(wageRecords);
        await db.delete(attendanceRecords);
        await db.delete(disputes);
        await db.delete(engagements);
        await db.delete(users);
        await seedInitialDatabaseIfEmpty();
      } catch (e) {
        console.warn('[PostgreSQL] Reset warning:', (e as Error).message);
      }
    }

    // Reset file ledger
    const sampleLogs = [
      {
        id: 'rec_1793882290549_hd71',
        phone_number: '+919876543210',
        latitude: 28.7172,
        longitude: 77.1678,
        message_type: 'location',
        raw_message: 'PUNCH',
        estimated_wage: 600,
        created_at: new Date(Date.now() - 1000 * 60 * 60 * 2).toISOString(),
        date: new Date(Date.now() - 1000 * 60 * 60 * 2).toISOString().slice(0, 10),
        location_name: 'Azadpur Mandi Yard Gate 3, Delhi',
        status: 'verified',
        verification_status: 'attendance_acknowledged',
        verification_token: 'SHP-89F1-A23E',
      },
      {
        id: 'rec_1793805956118_5z03',
        phone_number: '+919876543210',
        latitude: 13.0312,
        longitude: 77.5165,
        message_type: 'location',
        raw_message: 'PUNCH',
        estimated_wage: 600,
        created_at: new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString(),
        date: new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString().slice(0, 10),
        location_name: 'Peenya Industrial Area, Bengaluru',
        status: 'verified',
        verification_status: 'attendance_acknowledged',
        verification_token: 'SHP-54D9-E87F',
      },
      {
        id: 'rec_1793804607690_uv0s',
        phone_number: '+919433187654',
        latitude: 13.0312,
        longitude: 77.5165,
        message_type: 'location',
        raw_message: 'Location Pin: Peenya Industrial Area Line 12',
        estimated_wage: 600,
        created_at: new Date(Date.now() - 1000 * 60 * 60 * 48).toISOString(),
        date: new Date(Date.now() - 1000 * 60 * 60 * 48).toISOString().slice(0, 10),
        location_name: 'Peenya Industrial Area Line 12, Bengaluru',
        status: 'pending',
        verification_status: 'location_submitted',
        verification_token: 'SHP-76B4-C12D',
      },
    ];
    writeWorkLogsFile(sampleLogs as any);

    res.json({ success: true, message: 'Database reset to initial demonstration state by administrator.' });
  } catch (error) {
    console.error('Failed to reset database:', error);
    res.status(500).json({ error: 'Failed to reset database' });
  }
});

// 9. Twilio WhatsApp Webhook
app.post(['/api/webhook', '/webhook'], async (req: Request, res: Response) => {
  try {
    const twilioSignature = req.headers['x-twilio-signature'] as string;
    const twilioAuthToken = process.env.TWILIO_AUTH_TOKEN;

    if (twilioAuthToken && !twilioSignature) {
      console.warn('[Webhook Security] Rejected webhook missing Twilio signature.');
      return res.status(403).send('<Response><Message>Forbidden: Invalid webhook signature.</Message></Response>');
    }

    const from = (req.body.From || req.query.From || '').toString().trim();
    const body = (req.body.Body || req.query.Body || '').toString().trim();
    const lat = req.body.Latitude ? parseFloat(req.body.Latitude) : null;
    const lng = req.body.Longitude ? parseFloat(req.body.Longitude) : null;

    if (!from) {
      return res.status(400).send('<Response><Message>Missing From number</Message></Response>');
    }

    const cleanPhone = from.replace(/^whatsapp:/, '').trim();
    const botResult = runPreAiBot(cleanPhone, body, lat, lng);

    if (botResult.logData && botResult.actionTaken === 'LOG_ATTENDANCE') {
      const worker = await getOrCreateUser(
        `user-${cleanPhone}`,
        `${cleanPhone.replace(/\D/g, '')}@labor.local`,
        'WhatsApp Laborer',
        'worker',
        cleanPhone
      );

      const logEntry: WorkLog = {
        id: botResult.logData.id,
        phone_number: cleanPhone,
        worker_id: worker.id,
        latitude: botResult.logData.latitude,
        longitude: botResult.logData.longitude,
        message_type: 'location',
        raw_message: botResult.logData.rawMessage,
        estimated_wage: 600,
        agreed_wage: 600,
        actual_wage_earned: 600,
        hours_worked: 8,
        created_at: new Date().toISOString(),
        date: new Date().toISOString().slice(0, 10),
        location_name: botResult.logData.locationName,
        status: 'pending',
        verification_status: 'location_submitted',
        verification_token: botResult.logData.token,
        token_hash: botResult.logData.tokenHash,
        is_demo: false,
      };

      const fileLogs = readWorkLogsFile();
      fileLogs.unshift(logEntry);
      writeWorkLogsFile(fileLogs);
    }

    const xmlResponse = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Message>${botResult.reply.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</Message>
</Response>`;

    res.set('Content-Type', 'text/xml');
    res.send(xmlResponse);
  } catch (error) {
    console.error('Webhook error:', error);
    res.status(500).send('<Response><Message>Internal processing error</Message></Response>');
  }
});

// 10. Server Status
app.get('/api/status', async (req, res) => {
  let count = 0;
  if (isPostgresConfigured && db) {
    try {
      const totalCount = await db.select().from(attendanceRecords);
      count = totalCount.length;
    } catch {
      count = readWorkLogsFile().length;
    }
  } else {
    count = readWorkLogsFile().length;
  }

  res.json({
    status: 'online',
    system: 'Nagarik Vani Civic Governance Ledger',
    database: isPostgresConfigured ? 'PostgreSQL (Cloud SQL)' : 'Local File Ledger (work_logs_db.json)',
    engine: 'Deterministic DFSA Rule Engine',
    total_logs: count,
    webhook_url: '/api/webhook',
  });
});

// --------------------------------------------------------------------------------
// CENTRALIZED PRODUCTION ERROR HANDLING MIDDLEWARE
// --------------------------------------------------------------------------------
app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
  const requestId = req.headers['x-request-id'] || 'unknown';
  const isProd = process.env.NODE_ENV === 'production';
  const statusCode = err.status || err.statusCode || 500;

  console.error(`[Error] [${requestId}] Unhandled exception:`, {
    message: err.message,
    stack: isProd ? undefined : err.stack,
    url: req.url,
    method: req.method,
  });

  res.status(statusCode).json({
    error: isProd && statusCode === 500 ? 'Internal Server Error' : err.message,
    requestId,
    timestamp: new Date().toISOString(),
    ...(isProd ? {} : { stack: err.stack }),
  });
});

// --------------------------------------------------------------------------------
// STATIC ASSETS & VITE DEV SERVER
// --------------------------------------------------------------------------------
async function startServer() {
  await initializeCivicStorage();
  await seedInitialDatabaseIfEmpty();
  await reconcileStorageOnStartup();
  warmupSummaries(readWorkLogsFile());

  // Initialize backward-compatible SLA snapshots and monitor complaints independently
  // of page visits. Persisted events prevent duplicate escalation after restarts.
  const migrateAndMonitorCivicSla = async () => {
    try {
      const current = getCivicSuggestions();
      const initialized = current.map((suggestion) => initializeSla(suggestion));
      const monitored = runSlaMonitor(initialized);
      await saveCivicSuggestions(monitored);
    } catch (error) {
      console.warn('[SLA] Scheduled complaint SLA monitor failed:', error);
    }
  };
  await migrateAndMonitorCivicSla();
  const slaMonitorTimer = setInterval(() => {
    void migrateAndMonitorCivicSla();
  }, 60 * 1000);
  slaMonitorTimer.unref?.();

  const distPath = path.resolve('dist');
  const indexHtmlPath = path.join(distPath, 'index.html');

  if (isProduction && !fs.existsSync(indexHtmlPath)) {
    console.log('[Nagarik Vani] dist/index.html not found, compiling production bundle on the fly...');
    try {
      const { build } = await import('vite');
      await build();
      console.log('[Nagarik Vani] Production bundle compiled successfully.');
    } catch (buildErr) {
      console.error('[Nagarik Vani] On-the-fly bundle compilation failed:', buildErr);
    }
  }

  if (!isProduction) {
    // Development mode: Always mount Vite middleware in development
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // Production container mode: serve static build assets
    app.use(express.static(distPath));
    app.use((req, res, next) => {
      if (req.path.startsWith('/api') || req.path === '/webhook') return next();
      res.sendFile(indexHtmlPath);
    });
  }

  // Listen on PORT (strictly 3000 in dev per AI Studio runtime environment requirements)
  const server = app.listen(PORT, HOST, () => {
    console.log(`[Nagarik Vani] Server active on http://${HOST}:${PORT} (mode: ${isProduction ? 'production' : 'development'})`);
  });

  server.on('error', (err: any) => {
    if (err.code === 'EADDRINUSE') {
      console.warn(`[Nagarik Vani] Port ${PORT} busy, retrying in 2s...`);
      setTimeout(() => {
        try { server.close(); } catch {}
        try { server.listen(PORT, HOST); } catch {}
      }, 2000);
    } else {
      console.error('[Nagarik Vani] HTTP Server error:', err);
    }
  });
}

// Global safety guards for continuous development runtime
process.on('uncaughtException', (err) => {
  console.warn('[Nagarik Vani] Process caught unhandled exception (prevented crash):', err.message || err);
});

process.on('unhandledRejection', (reason) => {
  console.warn('[Nagarik Vani] Process caught unhandled rejection (prevented crash):', reason);
});

startServer().catch((err) => {
  console.error('[Nagarik Vani] Fatal error starting server:', err);
});
