import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8')
    .replace(/^import .*;$/gm,'').replace(/^export /gm,'');
const makeLore=new Function('wi','ctx','getSanitizedFilename','fetch',source('lore.js')+
    '\nreturn {activationPatch,conditionOf,conditions,saveCopies};');
const apply=new Function('current',source('generation.js')+'\nreturn applyLore;');

function fixture(){
    const books=new Map(),events=[],cache=new Map(),writes=[];
    const wi={
        worldInfoCache:cache,
        splitKeywordsAndRegexes:s=>s.split(',').map(x=>x.trim()).filter(Boolean),
        createWorldInfoEntry(name,book){
            let uid=0;
            while(uid in book.entries)uid++;
            return book.entries[uid]={uid,order:100};
        },
        updateWorldInfoList(){wi.world_names=[...books.keys()];},
        reloadEditor(name){events.push(['reload',name]);},
    };
    const ctx=()=>({getRequestHeaders:()=>({}),eventTypes:{WORLDINFO_UPDATED:'update'},
        eventSource:{emit:(...args)=>events.push(args)}});
    const host={books,cache,writes,events,wi,valid:true,fail:false};
    async function request(url,options){
        const {name,data}=JSON.parse(options.body);
        const ok=value=>({ok:true,json:async()=>structuredClone(value)});
        switch(url){
            case '/api/worldinfo/list':return ok([...books.keys()].map(file_id=>({file_id})));
            case '/api/worldinfo/get':return ok(books.get(name));
            case '/api/worldinfo/edit':
                if(host.fail)return {ok:false,status:500};
                writes.push(name);books.set(name,data);return ok({ok:true});
            default:throw Error(url);
        }
    }
    return Object.assign(host,makeLore(wi,ctx,async s=>s.replaceAll('/',''),request));
}
const rows=[{world:'Remote / 이 방 전용',uid:101,comment:'First',content:'@@activate\nFirst',key:['A'],
    keysecondary:['X','Y'],selective:true,selectiveLogic:3,order:0,position:4,depth:2,disable:false,hash:1,decorators:[]},
    {uid:102,comment:'Second',content:'B',order:400,disable:true}];
const valid=()=>true;

test('all four conditions, zero order and cleared keys reach the native generation hook',async()=>{
    const {activationPatch,conditions}=fixture();
    assert.deepEqual(conditions.map(([id])=>id),['0','3','2','1','off']);
    for(const logic of [0,1,2,3]){
        const patch=activationPatch({order:100},'A, B','X, Y',String(logic),'0');
        const groups={chatLore:[],globalLore:[{world:'linked',uid:2}]};
        await apply(()=>({added:[{uid:1,...patch}],entries:{'["linked",2]':patch}}))(groups);
        for(const entry of [groups.chatLore[0],groups.globalLore[0]]){
            assert.deepEqual(entry.key,['A','B']);
            assert.deepEqual(entry.keysecondary,['X','Y']);
            assert.equal(entry.selective,true);
            assert.equal(entry.selectiveLogic,logic);
            assert.equal(entry.order,0);
        }
    }
    assert.deepEqual(activationPatch(rows[0],'A','','3','15').keysecondary,[]);
    assert.equal(activationPatch(rows[0],'A','X, Y','off','0').selective,false);
    assert.throws(()=>activationPatch({},'','','0',''),/숫자/);
});

test('untouched linked conditions and imported keys are preserved',()=>{
    const {activationPatch,conditionOf}=fixture();
    const entry={...rows[0],key:['a,b'],keysecondary:['/a{1,3}/','c,d']};
    assert.deepEqual(activationPatch(entry,'a,b','/a{1,3}/, c,d',conditionOf(entry),'0'),{key:['a,b']});
});

test('copy all to a new book without mutating or connecting the originals',async()=>{
    const f=fixture(),before=structuredClone(rows);
    assert.equal(await f.saveCopies('New',true,rows,valid),true);
    const book=f.books.get('New');
    assert.deepEqual(Object.keys(book.entries),['0','1']);
    const {world,hash,decorators,...expected}=rows[0];
    assert.deepEqual(book.entries[0],{...expected,uid:0,displayIndex:0});
    assert.equal(book.entries[1].disable,true);
    assert.equal(book.entries[1].order,400);
    assert.deepEqual(rows,before);
    assert.deepEqual(f.cache.get('New'),book);
    assert.deepEqual(f.wi.world_names,['New']);
    assert.deepEqual(f.events,[['update','New',book]]);
});

test('append to an existing book without replacing entries or metadata',async()=>{
    const f=fixture(),book={extensions:{other:true},entries:{0:{uid:0,displayIndex:7},2:{uid:2,content:'kept'}}};
    f.books.set('Old',book);f.cache.set('Old',structuredClone(book));
    await f.saveCopies('Old',false,[rows[0]],valid);
    const result=f.books.get('Old');
    assert.deepEqual(result.extensions,book.extensions);
    assert.deepEqual(result.entries[0],book.entries[0]);
    assert.deepEqual(result.entries[2],book.entries[2]);
    assert.equal(result.entries[1].uid,1);
    assert.equal(result.entries[1].displayIndex,8);
    assert.deepEqual(f.events[0],['reload','Old']);
});

test('reject conflicts, missing books, invalid filenames and a switched room before writing',async()=>{
    const f=fixture();
    f.books.set('Old',{entries:{}});
    await assert.rejects(f.saveCopies('old',true,rows,valid),/같은 이름/);
    await assert.rejects(f.saveCopies('Missing',false,rows,valid),/대상 책/);
    await assert.rejects(f.saveCopies('bad/name',true,rows,valid),/파일명/);
    f.cache.set('Old',{entries:{0:{content:'unsaved'}}});
    await assert.rejects(f.saveCopies('Old',false,rows,valid),/편집 중/);
    let count=0;
    await f.saveCopies('New',true,rows,()=>++count===1);
    assert.deepEqual(f.writes,[]);
});

test('a failed write does not publish, a failed refresh does not repeat a successful write',async()=>{
    const f=fixture();f.fail=true;
    await assert.rejects(f.saveCopies('New',true,rows,valid),/500/);
    assert.equal(f.cache.size,0);
    assert.deepEqual(f.events,[]);
    f.fail=false;
    f.wi.updateWorldInfoList=()=>{throw Error('offline');};
    assert.equal(await f.saveCopies('New',true,rows,valid),false);
    assert.deepEqual(f.writes,['New']);
});
