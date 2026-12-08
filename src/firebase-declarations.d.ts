declare module 'firebase-admin/app' {
  export const getApps: (...args: any[]) => any[];
  export function initializeApp(options?: any): any;
  export function cert(options: any): any;
}

declare module 'firebase-admin/auth' {
  export function getAuth(app?: any): any;
}

declare module 'firebase-admin/database' {
  export function getDatabase(app?: any): any;
}

declare module 'firebase-admin/firestore' {
  export function getFirestore(app?: any, databaseId?: string): any;
}

declare module 'firebase/auth' {
  export function getAuth(app?: any): any;
  export class GoogleAuthProvider {
    constructor();
  }
}

declare module 'firebase/database' {
  export function getDatabase(app?: any): any;
}
