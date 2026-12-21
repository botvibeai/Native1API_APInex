import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { getApp, getApps, initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'

type FirebaseAppletConfig = {
  projectId?: string
  firestoreDatabaseId?: string
}

function loadFirebaseAppletConfig(): FirebaseAppletConfig {
  const candidates = [
    resolve(process.cwd(), 'firebase-applet-config.json'),
    resolve(import.meta.dirname ?? process.cwd(), '../firebase-applet-config.json'),
  ]
  for (const configPath of candidates) {
    if (!existsSync(configPath)) continue
    try {
      return JSON.parse(readFileSync(configPath, 'utf8')) as FirebaseAppletConfig
    } catch {
      /* ignore malformed config and try next */
    }
  }
  return {}
}

const appletConfig = loadFirebaseAppletConfig()
const projectId =
  process.env.FIREBASE_PROJECT_ID?.trim() ||
  process.env.GOOGLE_CLOUD_PROJECT?.trim() ||
  appletConfig.projectId ||
  'connectoros-pilot'

export const adminApp = getApps().length ? getApp() : initializeApp({ projectId })

const databaseId =
  process.env.FIRESTORE_DATABASE_ID?.trim() || appletConfig.firestoreDatabaseId?.trim() || ''

export const adminDb =
  databaseId && databaseId !== '(default)'
    ? getFirestore(adminApp, databaseId)
    : getFirestore(adminApp)

export const adminAuth = getAuth(adminApp)
