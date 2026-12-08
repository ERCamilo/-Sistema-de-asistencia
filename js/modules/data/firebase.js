import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
// 🔇 Firebase Analytics desactivado (2026-05-17):
// - No se usaba en la aplicación (variable nunca leída)
// - Añadía ~70-100ms al arranque
// - Bloqueado por Tracking Prevention en Edge/Brave (logs "ERR_BLOCKED_BY_CLIENT")
// Para reactivarlo: descomentar el import y la línea `getAnalytics(app)` abajo.
// import { getAnalytics } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-analytics.js";
import { getFirestore, doc, getDoc as sdk_getDoc, getDocFromServer as sdk_getDocFromServer, setDoc as sdk_setDoc, updateDoc as sdk_updateDoc, deleteDoc as sdk_deleteDoc, collection, serverTimestamp, query as sdk_query, orderBy, limit, getDocs as sdk_getDocs, Timestamp, onSnapshot as sdk_onSnapshot, where, documentId, writeBatch as sdk_writeBatch, runTransaction as sdk_runTransaction, startAfter } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { getStorage, ref, uploadString, getDownloadURL, deleteObject, getBlob } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-storage.js";

import { instrumentFirestore } from '../services/diagnostics/TrackedFirestore.js';
import { firestoreTracker } from '../services/diagnostics/FirestoreTracking.js';
import { firebaseConfig } from '../config/Config.js';

const app = initializeApp(firebaseConfig);
// const analytics = getAnalytics(app);  // 🔇 Desactivado — ver nota arriba
const db = getFirestore(app);
const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
const storage = getStorage(app);
// Local-only account attribution; no additional Firestore operations.
try { onAuthStateChanged(auth, user => firestoreTracker.setAuthenticatedAccount(user?.uid ?? null)); } catch (_) {}

const { getDoc, getDocFromServer, getDocs, setDoc, updateDoc, deleteDoc, query, onSnapshot, writeBatch, runTransaction } = instrumentFirestore({
    getDoc: sdk_getDoc, getDocFromServer: sdk_getDocFromServer, getDocs: sdk_getDocs, setDoc: sdk_setDoc, updateDoc: sdk_updateDoc, deleteDoc: sdk_deleteDoc, query: sdk_query, onSnapshot: sdk_onSnapshot, writeBatch: sdk_writeBatch, runTransaction: sdk_runTransaction
}, firestoreTracker, Date.now, {getCurrentUid:()=>auth.currentUser?.uid ?? null});


export { 
    app, db, auth, storage, googleProvider,
    // Auth functions
    signInWithPopup, signOut, onAuthStateChanged,
    // Firestore functions
    doc, getDoc, getDocFromServer, setDoc, updateDoc, deleteDoc, collection, serverTimestamp, query, orderBy, limit, getDocs, Timestamp, onSnapshot, where, documentId, writeBatch, runTransaction, startAfter,
    // Storage functions
    ref, uploadString, getDownloadURL, deleteObject, getBlob
};
