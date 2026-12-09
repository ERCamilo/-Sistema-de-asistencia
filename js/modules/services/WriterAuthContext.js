import {auth,onAuthStateChanged} from '../data/firebase.js';
let _firebaseAuthGeneration=0,_firebaseLastAuthUid=auth?.currentUser?.uid??null;
function _syncFirebaseAuthGeneration(){const u=auth?.currentUser?.uid??null;if(u!==_firebaseLastAuthUid){_firebaseAuthGeneration++;_firebaseLastAuthUid=u;}}
export function _captureAuthIdentity(){_syncFirebaseAuthGeneration();return{expectedUid:auth?.currentUser?.uid??null,expectedGeneration:_firebaseAuthGeneration};}
export function _isCapturedAuthCurrent(c){_syncFirebaseAuthGeneration();return!!c&&c.expectedUid!=null&&c.expectedUid===(auth?.currentUser?.uid??null)&&c.expectedGeneration===_firebaseAuthGeneration;}
try{if(typeof onAuthStateChanged==='function'&&auth)onAuthStateChanged(auth,u=>{const uid=u?.uid??null;if(uid!==_firebaseLastAuthUid){_firebaseAuthGeneration++;_firebaseLastAuthUid=uid;}});}catch(_){}
try{if(auth&&typeof auth==='object'){let _a=auth.currentUser;_firebaseLastAuthUid=_a?.uid??null;Object.defineProperty(auth,'currentUser',{get(){return _a;},set(v){const n=v?.uid??null,o=_a?.uid??null;if(n!==o){_firebaseAuthGeneration++;_firebaseLastAuthUid=n;}_a=v;},configurable:true,enumerable:true});}}catch(_){}
// Shared session fence for remote writers outside this service.
export function captureWriterAuth(){return _captureAuthIdentity();}
export function assertWriterAuth(context){
    if(!_isCapturedAuthCurrent(context))throw Object.assign(Error('La sesión cambió.'),{code:'unauthenticated'});
}
export async function assertWriterCurrent(context,fence){
    assertWriterAuth(context);
    if(fence&&!await fence())throw Object.assign(Error('Se perdió el permiso de sincronización.'),{code:'aborted'});
    assertWriterAuth(context);
}
export function _testGetAuthGeneration(){return _firebaseAuthGeneration;}
export function _testResetAuthGeneration(){_firebaseAuthGeneration=0;_firebaseLastAuthUid=auth?.currentUser?.uid??null;}
export function _testBumpAuthGenerationForTest(uid){const n=uid==null?null:String(uid);if(n!==_firebaseLastAuthUid){_firebaseAuthGeneration++;_firebaseLastAuthUid=n;}return _firebaseAuthGeneration;}
