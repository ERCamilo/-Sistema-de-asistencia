const {classMethodSource}=require('./helpers/sourceMethod.cjs');
test('extracts the whole actual method, even after long comments and nested braces',()=>{
    const source='class Other { async createSnapshot(){wrong();} }\nclass FirebaseService { async createSnapshot(){ /*'+('x'.repeat(20000))+'*/ if(true){ const x="}"; gzipToBase64(x); } } async deleteSnapshot(){wrong();} }';
    const body=classMethodSource(source,'FirebaseService','createSnapshot');
    expect(body).toContain('gzipToBase64(x)');
    expect(body).not.toContain('wrong()');
    expect(body).not.toContain('deleteSnapshot');
});
test.each(['class FirebaseService {}','class FirebaseService { createSnapshot(){} createSnapshot(){} }','class Other {createSnapshot(){}}'])('missing or ambiguous method fails closed',source=>{
    expect(()=>classMethodSource(source,'FirebaseService','createSnapshot')).toThrow();
});
