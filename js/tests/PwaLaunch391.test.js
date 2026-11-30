const fs=require('fs'),path=require('path'),vm=require('vm');
const {Response}=vm.runInThisContext('({Response})');
const root=path.resolve(__dirname,'../..');
const manifest=JSON.parse(fs.readFileSync(path.join(root,'manifest.json')));
function worker(scope='https://app.test/') {
    const sandbox={URL,Response,self:{registration:{scope},addEventListener(){}},importScripts(){}};
    vm.runInNewContext(fs.readFileSync(path.join(root,'sw.js'),'utf8'),sandbox);
    return sandbox.safeShellNavigationResponse;
}
function followed(url,type='text/html',status=200) {
    const r=new Response('shell',{status,headers:{'Content-Type':type,'X-Test':'preserved'}});
    Object.defineProperties(r,{redirected:{value:true},url:{value:url}});
    return r;
}
test('legacy installation identity stays the same, all launch entry points use the scope root',()=>{
    expect(manifest.id).toBe('./index.html');
    expect(manifest.scope).toBe('./');
    expect(manifest.start_url).toBe('./');
    expect(manifest.shortcuts.map(x=>x.url)).toEqual(['./?tab=attendance','./?tab=dashboard']);
    expect(manifest.file_handlers[0].action).toBe('./');
});
test.each(['https://app.test/','https://app.test/nested/'])('normalizes followed same-scope HTML in %s',async scope=>{
    const original=followed(scope);
    const result=worker(scope)({url:scope+'index.html?tab=attendance'},original);
    expect(result.redirected).toBe(false);
    expect(result.status).toBe(200);
    expect(result.headers.get('X-Test')).toBe('preserved');
    expect(await result.text()).toBe('shell');
});
test.each([
    ['https://external.test/','text/html',200],
    ['https://app.test/other/','text/html',200],
    ['https://app.test/','text/javascript',200],
    ['https://app.test/','text/html',404]
])('does not rewrite unrelated redirects (%s, %s, %s)',(url,type,status)=>{
    const response=followed(url,type,status);
    expect(worker()({url:'https://app.test/index.html'},response)).toBe(response);
});
test('non-redirected responses remain untouched',()=>{
    const response=new Response('root');
    expect(worker()({url:'https://app.test/'},response)).toBe(response);
});
