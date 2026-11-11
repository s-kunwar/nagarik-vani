import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getDatabase } from 'firebase-admin/database';
import { getFirestore } from 'firebase-admin/firestore';

const projectId = process.env.FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT;
const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n');
const databaseId = process.env.FIRESTORE_DATABASE_ID;
export const firebaseEnabled = Boolean(projectId);

const app = getApps()[0] || initializeApp({
    ...(projectId ? { projectId } : {}),
    ...(clientEmail && privateKey ? { credential: cert({ projectId, clientEmail, privateKey }) } : {}),
    ...(process.env.FIREBASE_DATABASE_URL ? { databaseURL: process.env.FIREBASE_DATABASE_URL } : {}),
  });

export const adminAuth = getAuth();
export const adminDb = firebaseEnabled
  ? getFirestore(app, databaseId || '(default)')
  : null;
export const adminRealtimeDb = firebaseEnabled && process.env.FIREBASE_DATABASE_URL
  ? getDatabase(app)
  : null;
