// Preserve Firebase's public argument/return contracts. No extra SDK reads,
// listeners, writes or transaction attempts are introduced by diagnostics.
const COLLECTIONS = new Set(['employees','positions','leaders','attendance','pettyCash','cashPeriods','projects','projectsV1','projectRegistryV1','projectAliasesV1','payrollClosures','payrollClosureClaims','snapshots']);
export function instrumentFirestore(sdk, tracker, now=Date.now, {getCurrentUid}={}) {
    const targets=new WeakMap();
    const capture=()=>{try{return getCurrentUid?tracker.captureAccountContext?.(getCurrentUid())??null:undefined;}catch(_){return null;}};
    const same=(a,b)=>{try{return tracker.sameAccountContext?.(a,b)===true;}catch(_){return false;}};
    const emit=(event,context)=>{try {if(context===undefined)tracker.record(event);else tracker.record(event,context);} catch (_) {}};
    const emitter=context=>event=>emit(event,context);
    const moduleOf=target=>{
        try {
            if(targets.has(target)) return targets.get(target);
            const path=target?.path;
            if(typeof path!=='string') return 'other';
            const parts=path.split('/');
            if(parts[0]!=='users') return 'other';
            if(parts[2]==='data') return parts[3]==='settings'?'settings':'mirror';
            return COLLECTIONS.has(parts[2])?parts[2]:'other';
        } catch (_) {return 'other';}
    };
    const observed=snap=>{
        try {
            const docs=typeof snap?.size==='number'?snap.size:typeof snap?.exists==='function'?(snap.exists()?1:0):0;
            const m=snap?.metadata;
            return {documents:docs,outcome:m?.hasPendingWrites?'pending':m?.fromCache===true?'cache':m?.fromCache===false?'server':'unknown'};
        } catch (_) {return {documents:0,outcome:'unknown'};}
    };
    function timed(operation, target, call, read=false, reason='direct', context=capture(), purpose) {
        const publish=emitter(context);
        const emit=purpose===undefined?publish:event=>publish({...event,purpose});
        const module=moduleOf(target), start=now();
        emit({module,operation,reason,outcome:'attempt'});
        try {
            const result=call();
            return Promise.resolve(result).then(value=>{
                emit({module,operation,reason,durationMs:now()-start,...(read?observed(value):{outcome:'ok',documents:1})});
                return value;
            },error=>{emit({module,operation,reason,outcome:'error',error:error?.code||'unknown',durationMs:now()-start});throw error;});
        } catch(error) {emit({module,operation,reason,outcome:'error',error:error?.code||'unknown'});throw error;}
    }
    const wrappers={};
    for(const operation of ['getDoc','getDocFromServer','getDocs','setDoc','updateDoc','deleteDoc']) {
        wrappers[operation]=(...args)=>timed(operation,args[0],()=>sdk[operation](...args),operation.startsWith('get'));
    }
    // Explicit per-invocation purpose. No ambient async scope or SDK argument changes.
    wrappers.getDocs.withPurpose=(purpose,...args)=>timed('getDocs',args[0],()=>sdk.getDocs(...args),true,'direct',capture(),purpose);
    wrappers.query=(...args)=>{
        const q=sdk.query(...args);
        try {targets.set(q,moduleOf(args[0]));} catch (_) {}
        return q;
    };
    wrappers.onSnapshot=(...args)=>{
        const emit=emitter(capture());
        const module=moduleOf(args[0]);
        // Current SA call sites use next/error callbacks. Also handle observer
        // overload and SnapshotListenOptions, without synthesizing callbacks.
        let i=1;
        if(args[i] && typeof args[i]==='object' && !('next' in args[i] || 'error' in args[i] || 'complete' in args[i])) i++;
        const original=args[i];
        let first=true, closed=false;
        const close=()=>{if(!closed){closed=true;emit({module,operation:'listen',outcome:'stop'});}};
        const delivery=snap=>{
            try {
                const info=observed(snap);
                let reason=first?'initial':'delivery';
                if(!first && typeof snap?.docChanges==='function') {
                    const changes=snap.docChanges();
                    info.documents=changes.filter(c=>c.type!=='removed').length;
                    info.removed=changes.filter(c=>c.type==='removed').length;
                    reason=changes.length?'change':'metadata';
                }
                emit({module,operation:'listen-delivery',reason,...info});
                first=false;
            } catch (_) {}
        };
        const failWith=fail=>function(err){
            if(!closed){emit({module,operation:'listen',outcome:'error',error:err?.code||'unknown'});close();}
            if(typeof fail==='function') return fail.call(this,err);
            // Preserve the default visibility of unhandled listener failures
            // without logging sensitive SDK error text.
            console.error('Firestore listener terminated:',module);
        };
        if(typeof original==='function'){
            args[i]=function(snap){delivery(snap);return original.call(this,snap);};
            args[i+1]=failWith(args[i+1]);
        } else if(original && typeof original==='object'){
            args[i]={
                next:typeof original.next==='function'?snap=>{delivery(snap);return original.next(snap);}:undefined,
                error:failWith(typeof original.error==='function'?original.error.bind(original):undefined),
                complete:typeof original.complete==='function'?original.complete.bind(original):undefined
            };
        }
        emit({module,operation:'listen',outcome:'start'});
        try {
            const unsubscribe=sdk.onSnapshot(...args);
            return ()=>{try{return unsubscribe();}finally{close();}};
        } catch(error){emit({module,operation:'listen',outcome:'error',error:error?.code||'unknown'});close();throw error;}
    };
    function trackedWriter(writer, kind, writes, context) {
        let proxy;
        proxy=new Proxy(writer,{get(target,prop){
            const method=Reflect.get(target,prop,target);
            if(typeof method!=='function') return method;
            if(prop==='get' && kind==='transaction') return (...args)=>timed('transaction-read',args[0],()=>method.apply(target,args),true,'transaction',context);
            if(['set','update','delete'].includes(prop)) return (...args)=>{
                const result=method.apply(target,args);
                const module=moduleOf(args[0]); writes[module]=(writes[module]||0)+1;
                return result===target?proxy:result;
            };
            if(prop==='commit' && kind==='batch') return (...args)=>{const current=capture();return finishCommit('batch',writes,()=>method.apply(target,args),current===undefined?undefined:same(context,current)?current:null);};
            return method.bind(target);
        }});
        return proxy;
    }
    function finishCommit(kind,writes,call,context){
        const emit=emitter(context);
        const start=now();
        const publish=(outcome,error)=>{for(const [module,n] of Object.entries(writes)) emit({module,operation:kind+'-write',reason:kind,outcome,documents:outcome==='ok'?n:0,count:n,...(error?{error:error.code||'unknown'}:{})});};
        emit({module:'sync',operation:kind,outcome:'attempt'});
        try {return Promise.resolve(call()).then(value=>{publish('ok');emit({module:'sync',operation:kind,outcome:'ok',durationMs:now()-start});return value;},
            error=>{publish('error',error);emit({module:'sync',operation:kind,outcome:'error',error:error?.code||'unknown',durationMs:now()-start});throw error;});}
        catch(error){publish('error',error);emit({module:'sync',operation:kind,outcome:'error',error:error?.code||'unknown'});throw error;}
    }
    wrappers.writeBatch=(...args)=>trackedWriter(sdk.writeBatch(...args),'batch',{},capture());
    wrappers.runTransaction=(db,fn,...options)=>{
        const writes={},context=capture(),emit=emitter(context);
        return finishCommit('transaction',writes,()=>sdk.runTransaction(db,tx=>{
            // SDK may call the callback more than once. Only final committed
            // attempt contributes write confirmations; reads remain attempts.
            for(const key of Object.keys(writes)) delete writes[key];
            emit({module:'sync',operation:'transaction',outcome:'start',reason:'transaction'});
            return fn(trackedWriter(tx,'transaction',writes,context));
        },...options),context);
    };
    return wrappers;
}
