import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Exercise production functions with a small stand-in for the host modules.
function source(file) {
    return readFileSync(new URL('../'+file,import.meta.url),'utf8')
        .replace(/^import .*;$/gm,'').replace(/^export /gm,'');
}
const TriggerTrace = new Function('wi','getStringHash',source('triggers.js')+'\nreturn TriggerTrace;')({},s=>s.length);
const scan = (trace,c,entries,state=1) => trace.scan({state:{current:state},activated:{entries}},c,new Set());
test('only reads the requested prefix and extends it once for deeper scans',()=>{
    let reads=0;
    const chat=Array.from({length:1000},(_,i)=>({mes:'line '+i,get name(){reads++;return '';}}));
    const c={chat}, trace=new TriggerTrace('normal');
    trace.capture(chat,c);
    scan(trace,c,[{uid:1,key:['line 998']},{uid:2,key:['line 997']}]);
    assert.equal(reads,2);
    assert.equal(trace.found.get('[null,1]')[0].index,998);
    assert.equal(trace.found.get('[null,2]'),null);
    scan(trace,c,[{uid:3,key:['line 997']}],3);
    assert.equal(trace.found.get('[null,3]')[0].index,997);
    scan(trace,c,[{uid:4,scanDepth:5,key:['line 995']},{uid:5,scanDepth:1,key:['line 995']}]);
    assert.equal(reads,5);
    assert.equal(trace.found.get('[null,4]')[0].index,995);
    assert.equal(trace.found.get('[null,5]'),null);
});
test('hidden messages, swipe and transformed text retain source IDs',()=>{
    const c={chat:[{mes:'red'},{mes:'grey',is_system:true},{mes:'green'},{mes:'blue'}]};
    const trace=new TriggerTrace('swipe');
    scan(trace,c,[{uid:1,key:['red'],selective:true,keysecondary:['green']},{uid:2,key:['blue']}]);
    assert.deepEqual(trace.found.get('[null,1]').map(r=>r.index),[0,2]);
    assert.equal(trace.found.get('[null,2]'),null);
    const changed=new TriggerTrace('normal');
    changed.capture([{mes:'gold',original_mes:'green'}],c);
    scan(changed,c,[{uid:3,key:['gold']}]);
    const hit=changed.found.get('[null,3]')[0];
    assert.equal(hit.index,2);
    assert.equal(hit.at,undefined);
});
const makeApply=new Function('ctx','current','key',source('generation.js')+'\nreturn applyLore;');
test('parallel extra books keep configured order, exclusions and overrides',async()=>{
    const room={books:['a','b','linked','skip','c','d','absent'],excluded:['skip'],entries:{'["b",1]':{content:'patched'}}};
    let active=0,peak=0;
    const ctx=()=>({getWorldInfoNames:()=>room.books.slice(0,-1),async loadWorldInfo(name){
        peak=Math.max(peak,++active);
        await new Promise(done=>setTimeout(done,name==='a'?15:1));
        active--;
        return {entries:[{uid:1,content:name}]};
    }});
    const groups={chatLore:[],globalLore:[{world:'linked'}]};
    await makeApply(ctx,()=>room,()=>1)(groups);
    assert.equal(peak,3);
    assert.deepEqual(groups.chatLore.map(e=>e.content),['a','patched','c','d']);
});
test('chat change while loading drops the in-flight batch',async()=>{
    let id=1;
    const ctx=()=>({getWorldInfoNames:()=>['a'],async loadWorldInfo(){id++;return {entries:[{uid:1}]};}});
    const groups={chatLore:[]};
    await makeApply(ctx,()=>({books:['a'],added:[{uid:3}]}),()=>id)(groups);
    assert.deepEqual(groups.chatLore,[]);
});
test('a failed book preserves the same successful prefix as sequential loads',async()=>{
    const books=['a','b','c'];
    const ctx=()=>({getWorldInfoNames:()=>books,async loadWorldInfo(name){
        if(name==='b')throw new Error('missing book');
        return {entries:[{uid:1}]};
    }});
    const groups={chatLore:[]};
    await assert.rejects(makeApply(ctx,()=>({books}),()=>1)(groups),/missing book/);
    assert.deepEqual(groups.chatLore.map(e=>e.world),['a']);
});
