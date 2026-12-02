import "server-only";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { createOwnerAuthorizer } from "@/features/auth/owner-auth";

const appName = "taxi-vila-admin";

export function firebaseAdminConfigured() {
  return Boolean(process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY && !process.env.FIREBASE_AUTH_EMULATOR_HOST);
}

export function getFirebaseAdminApp() {
  // Never accept emulator-issued unsigned tokens in this production authorizer.
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST) throw Object.assign(new Error("AUTH_EMULATOR_NOT_ALLOWED"), { code: "app/auth-emulator-not-allowed" });
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (!projectId || !clientEmail || !privateKey) throw Object.assign(new Error("FIREBASE_NOT_CONFIGURED"), { code: "app/missing-credentials" });
  return getApps().find(app => app.name === appName) || initializeApp({
    credential: cert({ projectId, clientEmail, privateKey }), projectId,
  }, appName);
}

async function verifyToken(token: string) {
  // Checks signature, audience/issuer, expiry, revoked sessions and disabled users.
  return getAuth(getFirebaseAdminApp()).verifyIdToken(token, true);
}

export const authorizeOwner = createOwnerAuthorizer(verifyToken, () => process.env.FIREBASE_OWNER_UID);
