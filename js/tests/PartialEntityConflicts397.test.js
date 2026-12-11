import {auth,runTransaction,setDoc} from '../modules/data/firebase.js';
import {PositionRepository} from '../modules/services/PositionRepository.js';
import {LeaderRepository} from '../modules/services/LeaderRepository.js';

beforeEach(()=>{jest.clearAllMocks();auth.currentUser={uid:'fixture-A'};});
afterEach(()=>{jest.restoreAllMocks();auth.currentUser=null;});
test.each([['position',PositionRepository],['leader',LeaderRepository]])('F02.4c.2: %s stale local data does not overwrite a newer remote document',async(_,repo)=>{
    const remote={id:'x',name:'new remote',updatedAt:2000};
    const write=jest.fn();
    const read=jest.fn().mockResolvedValue({exists:()=>true,data:()=>remote});
    runTransaction.mockImplementationOnce(async(_db,fn)=>fn({get:read,set:write}));
    const result=await repo.saveMany([{id:'x',name:'old local',updatedAt:1000}],{mergeRemote:true,verifiedBatch:true});
    expect(result).toMatchObject({written:0,saved:[],failed:[{id:'x',code:'failed-precondition',reviewReason:'remote-newer'}]});
    expect(write).not.toHaveBeenCalled();expect(setDoc).not.toHaveBeenCalled();
});
test.each([['position',PositionRepository],['leader',LeaderRepository]])('F02.4c.2: %s failed remote read cannot fall back to a blind write',async(_,repo)=>{
    const err=Object.assign(Error('offline'),{code:'unavailable'});
    runTransaction.mockImplementationOnce(async(_db,fn)=>fn({get:async()=>{throw err;},set:jest.fn()}));
    const result=await repo.saveMany([{id:'x',name:'edited',updatedAt:1000}],{mergeRemote:true,verifiedBatch:true});
    expect(result).toMatchObject({written:0,saved:[],failed:[{id:'x',code:'unavailable'}]});
    expect(setDoc).not.toHaveBeenCalled();
});

test.each([['position',PositionRepository],['leader',LeaderRepository]])('F02.4c.2: %s valid newer edit commits inside the transaction',async(_,repo)=>{
    const remote={id:'x',name:'old remote',updatedAt:1000};
    const local={id:'x',name:'new local',updatedAt:2000};
    const write=jest.fn();
    runTransaction.mockImplementationOnce(async(_db,fn)=>fn({get:async()=>({exists:()=>true,data:()=>remote}),set:write}));
    const result=await repo.saveMany([local],{mergeRemote:true});
    expect(result).toMatchObject({written:1,saved:[local],failed:[]});
    expect(write).toHaveBeenCalledWith(expect.anything(),local,{merge:true});
    expect(setDoc).not.toHaveBeenCalled();
});
