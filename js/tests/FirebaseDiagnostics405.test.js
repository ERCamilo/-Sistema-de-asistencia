import {buildFirebaseDiagnostics} from '../modules/features/diagnostics/FirebaseDiagnosticsModel.js';

const now=Date.UTC(2026,11,2,18),day=Math.floor(now/86400000);
const count=(events,documents=0,removed=0)=>({events,documents,removed});
const row=(session,d,counters,recent=[],overflowEvents=0)=>({session,day:d,counters,recent,overflowEvents});
const report={storageStatus:'saved',retention:{historyAtCapacity:true},sessions:[
 row('old',day-2,{'employees|getDocs|server|direct':count(1,86),'cashPeriods|setDoc|ok|direct':count(1,1)}),
 row('current',day,{'employees|getDocs|cache|direct':count(1,10),'attendance|listen-delivery|server|change':count(1,8,2),'attendance|listen-delivery|pending|change':count(1,3),'sync|transaction|ok|direct':count(1),'employees|transaction-write|ok|transaction':count(3,3),'attendance|batch-write|ok|batch':count(5,5),'attendance|deleteDoc|ok|direct':count(1,1),'sync|transaction|error|direct|aborted':count(1),'employees|transaction-write|error|transaction|aborted':count(3),'sync|integrity|ok|repair':count(191),'sync|network|ok|offline':count(2),'sync|save-request|start|post-integrity':count(4),'sync|save-execute|start|post-integrity':count(2)},[{at:now,module:'attendance',operation:'getDocs',outcome:'server',reason:'direct',documents:8}],7)
]};
test('observations and confirmations are not double-counted; source and removed counts stay distinct',()=>{
    const m=buildFirebaseDiagnostics(report,'today','reads',now),t=m.totals;
    expect(t).toMatchObject({reads:21,writes:9,errors:1,fixes:191,removed:2,offline:2,saveRequests:4,saveExecutes:2,overflow:7,origins:{server:8,cache:10,pending:3,unknown:0}});
    expect(m.categories.reduce((a,b)=>a+b.value,0)).toBe(21);
    expect(m.historyAtCapacity).toBe(true);
});
test('week keeps unknown days distinct from measured zero and preserves totals in each category',()=>{
    const m=buildFirebaseDiagnostics(report,'week','writes',now);
    expect(m.days).toHaveLength(7);expect(m.days[4]).toMatchObject({hasData:true,total:1});expect(m.days[5]).toMatchObject({hasData:false,total:0});expect(m.days[6]).toMatchObject({hasData:true,total:9});
    expect(m.totals.writes).toBe(10);expect(m.days.reduce((s,d)=>s+d.vals.reduce((a,b)=>a+b,0),0)).toBe(10);
    expect(m.breakdown.map(b=>b.id)).toContain('cashPeriods');
});
test('current session and empty periods are honest; untrusted category names are not surfaced',()=>{
    expect(buildFirebaseDiagnostics(report,'session','reads',now).totals.reads).toBe(21);
    expect(buildFirebaseDiagnostics({sessions:[]},'week','reads',now)).toMatchObject({sessions:0,categories:[],totals:{reads:0,writes:0}});
    const m=buildFirebaseDiagnostics({sessions:[row('x',day,{'private-uid|getDocs|server|direct':count(1,2)})]},'today','reads',now);
    expect(m.breakdown).toEqual([{id:'other',label:'Otros',value:2}]);
});

test('session graph and all counters share the latest seven retained days',()=>{
    const rows=[row('s',day-7,{'employees|getDocs|server|direct':count(1,10)}),row('s',day,{'employees|getDocs|server|direct':count(1,25)})];
    const m=buildFirebaseDiagnostics({sessions:rows},'session','reads',now);
    expect(m.days.at(-1)).toMatchObject({day,hasData:true,total:25});
    expect(m.totals.reads).toBe(25);
    expect(m.days.reduce((a,b)=>a+b.total,0)).toBe(m.totals.reads);
    expect(m.sessionWindowLimited).toBe(true);
});
test('session includes the retained future date after clock rollback',()=>{
    const m=buildFirebaseDiagnostics({sessions:[row('s',day+1,{'employees|getDocs|server|direct':count(1,30)})]},'session','reads',now);
    expect(m.clockWarning).toBe(true);
    expect(m.days.at(-1)).toMatchObject({day:day+1,total:30,hasData:true});
    expect(m.days.reduce((a,b)=>a+b.total,0)).toBe(m.totals.reads);
});
test('remaining collections and recent events preserve totals and omit arbitrary strings',()=>{
    const modules=['employees','attendance','pettyCash','cashPeriods','positions','leaders','projects'];
    const counters=Object.fromEntries(modules.map((m,i)=>[m+'|getDocs|server|direct',count(1,i+1)]));
    const recent=Array.from({length:110},(_,i)=>({at:now+i,module:'private-id',operation:'private-op',outcome:'private-outcome',reason:'private-reason'}));
    const m=buildFirebaseDiagnostics({sessions:[row('s',day,counters,recent)]},'today','reads',now);
    expect(m.categories).toHaveLength(6);
    expect(m.categories.at(-1)).toMatchObject({id:'remaining',value:3});
    expect(m.days[0].vals.reduce((a,b)=>a+b,0)).toBe(28);
    expect(m.timeline).toHaveLength(100);
    expect(m.timeline[0].at).toBe(now+109);
    expect(JSON.stringify(m.timeline)).not.toContain('private-');
});

test('inactive retained session outside seven days has no samples, not measured zero',()=>{
    const m=buildFirebaseDiagnostics({sessions:[row('s',day-7,{'employees|getDocs|server|direct':count(1,10)})]},'session','reads',now);
    expect(m.sessionWindowLimited).toBe(true);
    expect(m.sessions).toBe(0);
    expect(m.days).toHaveLength(7);
    expect(m.days.every(d=>!d.hasData)).toBe(true);
    expect(m.totals.reads).toBe(0);
    expect(m.timeline).toHaveLength(0);
});
