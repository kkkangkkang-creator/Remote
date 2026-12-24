import {promptManager} from '../../../openai.js';
import {newWorldInfoEntryTemplate} from '../../../world-info.js';
import {ctx, key, room, draft, effective, switches, stamp, save, card} from './state.js';

export const loreId = e => JSON.stringify([e.world,e.uid]);
export const localBook='Remote · 이 채팅';
export const newEntry = () => ({...structuredClone(newWorldInfoEntryTemplate),world:localBook,
    uid:Date.now(),constant:true,disable:false,comment:'',content:'',key:[]});

export async function applyLore(groups) {
    const id=key();
    if(!id) return;
    const {books=[],excluded=[],entries={},added=[]}=room();
    const seen=new Set(Object.values(groups).flat().map(loreId));
    for(const name of books) {
        if(!ctx().getWorldInfoNames().includes(name)) continue;
        const book=await ctx().loadWorldInfo(name);
        if(key()!==id) return;
        for(const entry of Object.values(book?.entries || {})) {
            const row={...entry,world:name};
            if(!seen.has(loreId(row))) groups.chatLore.push(row);
        }
    }
    groups.chatLore.push(...structuredClone(added));
    for(const list of Object.values(groups)) {
        if(!Array.isArray(list)) continue;
        for(let i=0;i<list.length;i++) {
            const e=list[i], patch=entries[loreId(e)];
            if(patch || excluded.includes(e.world)) list[i]={...e,...patch,disable:excluded.includes(e.world)|| (patch?.disable??e.disable)};
        }
    }
}

// Substitute a transient card during field resolution. Never edit the saved card object.
let release=()=>{}, unhook=()=>{}, timer, pending;
export function releaseCard(){ release(); release=()=>{}; }
export function finish() {
    clearTimeout(timer);
    releaseCard();
    unhook();
    unhook=()=>{};
    ctx().setExtensionPrompt('stRemotePersona','',0,0);
}
export function reset() { finish(); pending=null; }
function substituteCard() {
    const c=ctx(), base=card(), edit=draft(false);
    if(!base || c.groupId!=null || (!edit.note && !Object.keys(edit.values).length)) return;
    const data=effective(false), index=c.characterId;
    const temp={...base,...data,data:{...base.data,...data}};
    c.characters[index]=temp;
    release=()=>{ if(c.characters[index]===temp) c.characters[index]=base; };
}
function hookPromptManager(pm,person,overrides) {
    const order=pm.getPromptOrderForCharacter, prepare=pm.preparePrompt;
    function filtered(...args) {
        const list=order.apply(this,args);
        return list.map(e=>Object.hasOwn(overrides,e.identifier)?{...e,enabled:overrides[e.identifier]}:e);
    }
    function replace(p,...args) {
        if(p.identifier==='personaDescription' && person!==undefined) p={...p,content:person};
        return prepare.call(this,p,...args);
    }
    pm.getPromptOrderForCharacter=filtered;
    pm.preparePrompt=replace;
    unhook=()=>{
        if(pm.getPromptOrderForCharacter===filtered) pm.getPromptOrderForCharacter=order;
        if(pm.preparePrompt===replace) pm.preparePrompt=prepare;
    };
}
export function start(type,options,dry) {
    finish();
    if(!key()) return;
    if(!dry && !['quiet','impersonate'].includes(type)) pending={id:key(),config:stamp(),active:[]};
    const p=ctx().powerUserSettings, edit=draft(true);
    const cc=ctx().mainApi==='openai' && promptManager;
    let person;
    if(edit.note || 'description' in edit.values) {
        const full=effective(true).description;
        if(cc && Number(p.persona_description_position)===0 && p.persona_description) person=full;
        else ctx().setExtensionPrompt('stRemotePersona',p.persona_description?edit.note:full,0,0,true);
    }
    if(cc && (person!==undefined || Object.keys(switches()).length)) hookPromptManager(cc,person,switches());
    substituteCard();
    timer=setTimeout(finish,60000);
}
export function activated(rows) {
    if(pending?.id===key()) pending.active=rows.map(loreId);
}
export function received(index,type) {
    const msg=ctx().chat[index];
    if(!msg || msg.is_user || msg.is_system || type==='first_message' || !pending || pending.id!==key()) return;
    const swipe=msg.swipe_id??0;
    const record={...pending.config,active:pending.active};
    (msg.extra??={}).stRemote=record;
    if(msg.swipe_info?.[swipe]) (msg.swipe_info[swipe].extra??={}).stRemote=record;
    room().last=record.active;
    save();
    pending=null;
}
