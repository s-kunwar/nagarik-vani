import 'dotenv/config';
import { db, isPostgresConfigured } from './index.ts';
import { civicUsers, suggestions } from './schema.ts';
import { INITIAL_SUGGESTIONS } from '../data/initialSuggestions.ts';

const demonstrationUsers = [
  { uid: 'seed-citizen-1', phone: '+919876543210', name: 'Ananya Rao', wardId: 'WARD-12', role: 'CITIZEN', isVerifiedVoter: true },
  { uid: 'seed-councillor-1', phone: '+919876543211', name: 'Ward Councillor Demo', wardId: 'WARD-12', role: 'WARD_COUNCILLOR', isVerifiedVoter: false },
  { uid: 'seed-department-head-1', phone: '+919876543212', name: 'Department Head Demo', wardId: 'WARD-12', role: 'DEPARTMENT_HEAD', isVerifiedVoter: false },
  { uid: 'seed-super-admin-1', phone: '+919876543213', name: 'Super Admin Demo', wardId: 'WARD-00', role: 'SUPER_ADMIN', isVerifiedVoter: false },
];

async function seed(): Promise<void> {
  if (!isPostgresConfigured || !db) {
    throw new Error('SQL_HOST and SQL credentials must be configured before running the PostgreSQL seed.');
  }

  for (const user of demonstrationUsers) {
    await db.insert(civicUsers).values(user).onConflictDoUpdate({
      target: civicUsers.uid,
      set: {
        phone: user.phone,
        name: user.name,
        wardId: user.wardId,
        role: user.role,
        isVerifiedVoter: user.isVerifiedVoter,
      },
    });
  }

  for (const suggestion of INITIAL_SUGGESTIONS) {
    await db.insert(suggestions).values({
      id: suggestion.id,
      title: suggestion.title,
      description: suggestion.description,
      category: suggestion.category,
      wardId: suggestion.ward_id,
      latitude: suggestion.latitude,
      longitude: suggestion.longitude,
      addressText: suggestion.address_text,
      status: suggestion.status,
      priority: suggestion.priority,
      upvoteCount: suggestion.upvote_count,
      citizenId: suggestion.citizen_id,
      citizenPhone: suggestion.citizen_phone,
      isAnonymous: suggestion.is_anonymous,
      createdAt: new Date(suggestion.created_at),
      updatedAt: new Date(suggestion.updated_at),
      resolvedByOfficerId: suggestion.resolved_by_officer_id || null,
      beforeImageUrl: suggestion.before_image_url || null,
      afterImageUrl: suggestion.after_image_url || null,
      officerNotes: suggestion.officer_notes || null,
      citizenConfirmed: suggestion.citizen_confirmed ?? false,
      digitalSignatureHash: suggestion.digital_signature_hash || null,
      completionTimestamp: suggestion.completion_timestamp ? new Date(suggestion.completion_timestamp) : null,
    }).onConflictDoUpdate({
      target: suggestions.id,
      set: {
        title: suggestion.title,
        description: suggestion.description,
        status: suggestion.status,
        priority: suggestion.priority,
        upvoteCount: suggestion.upvote_count,
        updatedAt: new Date(suggestion.updated_at),
      },
    });
  }

  console.log(`Seeded ${demonstrationUsers.length} civic roles and ${INITIAL_SUGGESTIONS.length} demonstration suggestions.`);
}

seed()
  .catch((error) => {
    console.error('[DatabaseSeed] Failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    const pool = (globalThis as typeof globalThis & { _postgresPool?: { end: () => Promise<void> } })._postgresPool;
    await pool?.end();
  });
