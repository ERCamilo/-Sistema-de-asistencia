import {BatchedSaver} from '../modules/utils/BatchedSaver.js';
import * as guards from '../modules/services/RemoteApplyGuard.js';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const ticks=async()=>{for(let i=0;i<15;i++)await Promise.resolve();};
beforeEach(()=>{jest.useFakeTimers();window._isApplyingRemoteData=false;});
afterEach(()=>{jest.useRealTimers();});
test('generic saver serializes idle and forced flush without dropping next batch',async()=>{
    const gate=deferred(),flush=jest.fn().mockImplementationOnce(()=>gate.promise).mockResolvedValue(undefined);
    const saver=new BatchedSaver({flush});
    saver.add('a');const first=saver.flushNow();await ticks();
    saver.add('b');const second=saver.flushNow();await ticks();
    expect(flush).toHaveBeenCalledTimes(1);expect(saver.isActive).toBe(true);
    gate.resolve();await first;await second;await ticks();
    expect(flush.mock.calls.map(c=>c[0])).toEqual([['a'],['b']]);
    expect(saver.isActive).toBe(false);
});
test('an old flush cannot release the guard for a newly queued batch',async()=>{
    const gate=deferred(),save=jest.fn().mockImplementationOnce(()=>gate.promise).mockResolvedValue(true);
    const saver=guards.createRemoteAttendanceSaver({save});
    saver.add('a',{isCurrent:()=>true});const first=saver.flushNow();await ticks();
    saver.add('b',{isCurrent:()=>true});const second=saver.flushNow();await ticks();
    expect(save).toHaveBeenCalledTimes(1);expect(window._isApplyingRemoteData).toBe(true);
    gate.resolve(true);await first;await second;
    expect(save).toHaveBeenCalledTimes(2);expect(window._isApplyingRemoteData).toBe(false);
});
test('obsolete queued context is discarded; current independent date is persisted',async()=>{
    const save=jest.fn(async()=>true),saver=guards.createRemoteAttendanceSaver({save});
    let current=true;
    saver.add('a',{isCurrent:()=>current});current=false;
    saver.add('b',{isCurrent:()=>true});
    await saver.flushNow();
    expect(save).toHaveBeenCalledTimes(1);expect(save.mock.calls[0][0].dateKeys).toEqual(['b']);
    expect(window._isApplyingRemoteData).toBe(false);
});
test('context invalidation during a durable write is visible to its writer',async()=>{
    const gate=deferred();let current=true;
    const save=jest.fn(async options=>{await gate.promise;return options.ensureRemoteCurrent();});
    const error=jest.fn(),saver=guards.createRemoteAttendanceSaver({save,onError:error});
    saver.add('a',{isCurrent:()=>current});const flight=saver.flushNow();await ticks();
    current=false;expect(save.mock.calls[0][0].ensureRemoteCurrent()).toBe(false);
    gate.resolve();await flight;
    expect(window._isApplyingRemoteData).toBe(false);
});
test('cancel pending releases only its holds; failed durable save is reported',async()=>{
    const save=jest.fn(async()=>false),error=jest.fn(),other=guards.acquireRemoteApplyGuard();
    const saver=guards.createRemoteAttendanceSaver({save,onError:error});
    saver.add('a',{isCurrent:()=>true});saver.cancel();
    expect(save).not.toHaveBeenCalled();expect(window._isApplyingRemoteData).toBe(true);
    other();expect(window._isApplyingRemoteData).toBe(false);
    saver.add('b',{isCurrent:()=>true});await saver.flushNow();
    expect(error).toHaveBeenCalled();expect(window._isApplyingRemoteData).toBe(false);
});
test('burst is deduplicated into a single local date-scoped write',async()=>{
    const save=jest.fn(async()=>true),saver=guards.createRemoteAttendanceSaver({save});
    for(const date of ['a','b','a','c'])saver.add(date,{isCurrent:()=>true});
    await saver.flushNow();
    expect(save).toHaveBeenCalledTimes(1);expect(save.mock.calls[0][0].dateKeys).toEqual(['a','b','c']);
    expect(window._isApplyingRemoteData).toBe(false);
});
test('a validation that touched other domains keeps full persistence in a valid context',async()=>{
    const save=jest.fn(async()=>true),saver=guards.createRemoteAttendanceSaver({save});
    saver.add('a',{isCurrent:()=>true,fullState:true});
    await saver.flushNow();
    expect(save.mock.calls[0][0]).not.toHaveProperty('dateKeys');
    expect(save.mock.calls[0][0]).not.toHaveProperty('attendanceOnly');
    expect(window._isApplyingRemoteData).toBe(false);
});
