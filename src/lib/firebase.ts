import { initializeApp } from 'firebase/app'
import { getAuth } from 'firebase/auth'
import { getFirestore } from 'firebase/firestore'

const firebaseConfig = {
  apiKey: 'AIzaSyD5Y9M1YE7An35dJg4vRg_dkJRIriLDltQ',
  authDomain: 'connectoros-pilot.firebaseapp.com',
  projectId: 'connectoros-pilot',
  storageBucket: 'connectoros-pilot.firebasestorage.app',
  messagingSenderId: '96479643679',
  appId: '1:96479643679:web:8e5475532e15ee8037ed2a',
}

export const app = initializeApp(firebaseConfig)
export const auth = getAuth(app)
export const db = getFirestore(app, 'ai-studio-native1apigatewa-6c5bd397-7be3-4ba2-9821-7e3bdb294087')
