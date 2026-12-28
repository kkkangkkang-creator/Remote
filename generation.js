import {rawRecord,pruneHistory} from './history.js';
import {TriggerTrace} from './triggers.js';
import {promptManager} from '../../../openai.js';
import * as worldInfo from '../../../world-info.js';
import {ctx, key, switches, current, settings, card, avatar} from './state.js';
import {draft,effective,stamp} from './version-store.js';

export const loreId = e => JSON.stringify([e.world,e.uid]);
// A slash cannot occur in a SillyTavern filename. Only room.added supplies this book.
// Older rooms store a display name in each row, so assign the virtual ID on the copy.
export const localBook='Remote / 이 방 전용';
export const bookNames=()=>ctx().getWorldInfoNames?.()??worldInfo.world_names??[];
export async function readBook(name){
    const book=await ctx().loadWorldInfo(name);
    return Object.values(book?.entries||{}).map(entry=>({...entry,world:name}));
}
export const newEntry = () => ({...structuredClone(worldInfo.newWorldInfoEntryTemplate),world:localBook,
    uid:Date.now(),constant:true,disable:false,comment:'',content:'',key:[]});

export async function applyLore(groups) {
    const r=current();
    if(!r) return;
    const {books=[],excluded=[],entries,added=[]}=r;
    const patches=entries && Object.keys(entries).length;
    if(!books.length && !excluded.length && !patches && !added.length)return;
    if(books.length) {
        const id=key(), names=new Set(bookNames());
        const linked=new Set();
        for(const list of Object.values(groups)) for(const e of list) linked.add(e.world);
        const extra=books.filter(name=>names.has(name)&&!linked.has(name)&&!excluded.includes(name));
        // Limit simultaneous loads and preserve configured lore order even if
        // the last request finishes first. Never reuse books across sends.
        const limit=3;
        for(let i=0;i<extra.length;i+=limit) {
            const loaded=await Promise.allSettled(extra.slice(i,i+limit).map(readBook));
            if(key()!==id) return;
            for(const result of loaded){
                if(result.status==='rejected')throw result.reason;
                for(const entry of result.value)groups.chatLore.push(entry);
            }
        }
    }
    if(added.length)for(const entry of structuredClone(added)){
        entry.world=localBook;
        groups.chatLore.push(entry);
    }
    if(!patches && !excluded.length)return;
    const disabled=new Set(excluded), byBook=new Map();
    if(patches)for(const [id,patch] of Object.entries(entries)){
        const [book,uid]=JSON.parse(id);
        if(!byBook.has(book))byBook.set(book,new Map());
        byBook.get(book).set(uid,patch);
    }
    for(const list of Object.values(groups)) {
        for(let i=0;i<list.length;i++) {
            const e=list[i], patch=byBook.get(e.world)?.get(e.uid);
            if(patch || disabled.has(e.world)) list[i]={...e,...patch,disable:disabled.has(e.world)|| (patch?.disable??e.disable)};
        }
    }
}

// Substitute a transient card during field resolution. Never edit the saved card object.
let release=()=>{}, releasePersona=()=>{}, unhook=()=>{}, timer, pending, scanning=false;
let buildingDry;
export function finish() {
    clearTimeout(timer);
    buildingDry=undefined;
    release();release=()=>{};
    unhook();
    unhook=()=>{};
    releasePersona();releasePersona=()=>{};
}
let batch;
const forced=new Set();
export function forceEntries(rows){
    if(!rows?.[Symbol.iterator])return;
    for(const e of rows)if(e?.world!=null&&e.uid!=null)forced.add(loreId(e));
}
export function capturePrompt(chat){
    // Interceptors run BEFORE world info, prompt macros and the Chat Completion
    // persona slot. Only capture here. GENERATE_AFTER_DATA ends field resolution.
    if(tracking()&&Array.isArray(chat))pending.trace?.capture(chat,ctx());
}
export function reset() { finish(); batch=null; pending=null; scanning=false; forced.clear(); }
function substituteCard() {
    const c=ctx(), base=card(), edit=draft(false);
    if(!base || c.groupId!=null || (!edit.note && !Object.hasOwn(edit.values||{},'description'))) return;
    const data=effective(false), index=c.characterId;
    const temp={...base,...data,data:{...base.data,...data}};
    // A room switch or an in-flight extension save can update these while
    // macros are still being resolved. Keep the original card in sync.
    for(const prop of ['chat','json_data']){
        if(Object.hasOwn(base,prop))Object.defineProperty(temp,prop,{
            enumerable:true,configurable:true,get:()=>base[prop],set:value=>{base[prop]=value;},
        });
    }
    c.characters[index]=temp;
    release=()=>{ if(c.characters[index]===temp) c.characters[index]=base; };
}
function hookPromptManager(pm,overrides) {
    const order=pm.getPromptOrderForCharacter;
    let prior, result;
    function filtered(...args) {
        const list=order.apply(this,args);
        if(list===prior)return result;
        prior=list;
        return result=list.map(e=>Object.hasOwn(overrides,e.identifier)?{...e,enabled:overrides[e.identifier]}:e);
    }
    pm.getPromptOrderForCharacter=filtered;
    unhook=()=>{
        if(pm.getPromptOrderForCharacter===filtered)pm.getPromptOrderForCharacter=order;
    };
}
function substitutePersona(){
    const p=ctx().powerUserSettings,edit=draft(true);
    if(!p||(!edit.note&&!Object.hasOwn(edit.values,'description')))return;
    // Let the host resolve macros and placement exactly once. Never modify
    // the persona's stored descriptor or restore over a later persona switch.
    const base=p.persona_description,active=avatar();
    const value=effective(true).description;
    if(value===base)return;
    // ST's macro engine expects a primitive string, including for an empty
    // override. A settings save during prompt assembly must still get the base.
    const previous=Object.getOwnPropertyDescriptor(p,'toJSON'),serialize=p.toJSON;
    const live=()=>avatar()===active&&p.persona_description===value;
    function savedSettings(key){
        const data=live()?{...p,persona_description:base}:p;
        return typeof serialize==='function'?serialize.call(data,key):data;
    }
    Object.defineProperty(p,'toJSON',{configurable:true,value:savedSettings});
    p.persona_description=value;
    releasePersona=()=>{
        if(live())p.persona_description=base;
        if(p.toJSON===savedSettings){
            if(previous)Object.defineProperty(p,'toJSON',previous);
            else delete p.toJSON;
        }
    };
}
export function start(type,options,dry) {
    // Token previews can run inside a live request. They share its fields
    // and must not release them when the shorter preview finishes.
    if(dry&&buildingDry===false)return;
    finish();
    const c=ctx(), id=key(c);
    if(!id) return;
    const r=current(c), s=settings();
    if(!dry){
        batch=null;
        scanning=!['quiet','impersonate'].includes(type);
        if(scanning){
            pending=s.history===false&&s.tracker===false?null:{id,config:null,track:s.tracker!==false,active:null};
            if(pending?.track)pending.trace=new TriggerTrace(type);
            // An unavailable preset/model must not prevent tracking World Info.
            if(s.history!==false){
                try{pending.config=stamp();}
                catch(e){console.warn('[Remote] 생성 설정을 읽지 못해 이번 기록을 건너뛰었어.',e);}
            }
        }
    }
    if(!r?.edits && !r?.toggles)return;
    if(!dry&&c.onlineStatus==='no_connection')return;
    buildingDry=!!dry;
    timer=setTimeout(finish,60000);
    try{
        const overrides=switches();
        if(c.mainApi==='openai'&&promptManager&&Object.keys(overrides).length)hookPromptManager(promptManager,overrides);
        substituteCard();
        substitutePersona();
    }catch(error){
        finish();
        throw error;
    }
}
// Publish on activation, before streaming finishes. SillyTavern emits no
// WORLD_INFO_ACTIVATED for zero hits, so finalize that case at prompt delivery.
function publish(rows){
    const c=ctx(),entries=new Map();
    for(const e of rows)if(e?.world!=null&&e.uid!=null)entries.set(loreId(e),e);
    // Some hosts only emit the final activation event.
    if(!pending.scanned&&scanning)tracePass({activated:{entries}});
    pending.active=[...entries.keys()];
    const meta=c.chatMetadata?(c.chatMetadata.stRemote??={}):current(c);
    if(meta){
        meta.last=pending.active;
        const hits=pending.active.map(k=>pending.trace?.found.get(k)??null);
        if(hits.some(Boolean))meta.triggers=hits;
        else delete meta.triggers;
    }
    delete pending.trace;
    delete pending.scanned;
    forced.clear();
    return true;
}
function tracking(){
    return scanning&&pending?.track&&pending.id===key();
}
function tracePass(payload){
    // A malformed entry must not interrupt generation or the activation counter.
    try{pending.trace?.scan(payload,ctx(),forced);}
    catch{delete pending.trace;}
}
export function scanned(payload){
    if(!tracking()||pending.active)return;
    pending.scanned=payload?.activated?.entries;
    tracePass(payload);
}
export function activated(rows){
    const values=rows?.values?.();
    if(tracking()&&values)return publish(values);
}
export function promptReady(data,dry){
    if(buildingDry===!!dry)finish();
    if(dry)return;
    if(!scanning){forced.clear();return;}
    const changed=tracking()&&!pending.active&&publish(pending.scanned?.values?.()||[]);
    forced.clear();scanning=false;
    return changed;
}
// Store each distinct preset combination once per chat, even across swipes.
// Only the most recent activation list is needed by the tracker.
const indices=new WeakMap();
function intern(pool,config){
    let cache=indices.get(pool);
    if(!cache){
        cache={index:new Map(),last:null};
        indices.set(pool,cache);
        // Bound work on the first response after opening a long chat.
        for(let i=Math.max(0,pool.length-64);i<pool.length;i++)cache.index.set(JSON.stringify(pool[i]),i);
    }
    if(config===cache.last)return cache.ref;
    const signature=JSON.stringify(config);
    if(!cache.index.has(signature)){
        cache.index.set(signature,pool.length);
        pool.push(config);
    }
    cache.last=config;
    cache.ref=cache.index.get(signature);
    return cache.ref;
}
export function lastActive(){
    return ctx().chatMetadata?.stRemote?.last ?? current()?.last ?? [];
}
export function lastTriggers(){
    const meta=ctx().chatMetadata?.stRemote??current();
    const refs=new Map();
    if(!Array.isArray(meta?.triggers)||!Array.isArray(meta.last)||meta.triggers.length!==meta.last.length)return refs;
    meta.last.forEach((id,i)=>{
        const group=meta.triggers[i];
        if(Array.isArray(group)&&group.length&&group.every(ref=>typeof ref?.kind==='string'))refs.set(id,group);
    });
    return refs;
}
export function recordOf(msg,n){
    const data=rawRecord(msg,n);
    if(!data || data.ref===undefined)return data;
    const config=ctx().chatMetadata?.stRemote?.pool?.[data.ref];
    return config ? {...config,count:data.count,pinned:data.pinned} : null;
}
export function received(index,type) {
    if(!pending)return;
    const c=ctx(),msg=c.chat[index];
    if(!msg || msg.is_user || msg.is_system || ['first_message','quiet','impersonate'].includes(type) || pending.id!==key(c))return;
    if(pending.track&&!pending.active)publish(pending.scanned?.values?.()||[]);
    const {config,active}=pending;
    pending=null;scanning=false;
    const meta=c.chatMetadata ? (c.chatMetadata.stRemote??={}) : null;
    if(active && meta)meta.last=active;
    if(!config)return !!active;
    const swipe=msg.swipe_id??0;
    const record=meta?{ref:intern(meta.pool??=[],config),count:active?.length}: {...config,active};
    record.created=Date.now();
    if(['continue','append','appendFinal'].includes(type)&&rawRecord(msg,swipe)?.pinned)record.pinned=true;
    (msg.extra??={}).stRemote=record;
    if(msg.swipe_info?.[swipe]) (msg.swipe_info[swipe].extra??={}).stRemote=record;
    pruneHistory(c);
    batch={id:key(c),index,msg,length:Math.max(swipe+1,msg.swipe_info?.length||0)};
    return true;
}
// Non-streaming multi-response completions can append cloned swipe records
// after MESSAGE_RECEIVED. Normal single responses need no second save.
export function addedSwipes(){
    const b=batch;
    batch=null;
    if(!b)return false;
    const c=ctx();
    return key(c)===b.id&&c.chat[b.index]===b.msg&&b.msg.swipe_info?.length>b.length;
}
