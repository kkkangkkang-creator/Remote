import {CONNECT_API_MAP} from '../../../slash-commands.js';
import { promptManager } from '../../../openai.js';
import * as personas from '../../../personas.js';
import { SlashCommandParser } from '../../../slash-commands/SlashCommandParser.js';

export const ctx = () => SillyTavern.getContext();
export const save = () => ctx().saveSettingsDebounced();
export const copy = value => JSON.parse(JSON.stringify(value));
export function settings() {
    const s=ctx().extensionSettings.stRemote ??= {};
    s.rooms??={}; s.versions??={}; s.sets??={}; s.combos??={}; s.stars??=[];
    if(!['both','bar','float'].includes(s.mode))s.mode='both';
    if(!s.compactSize){
        if(s.size===44)s.size=36;
        s.compactSize=true;
    }
    if(!Number.isFinite(s.size)||s.size<26||s.size>72)s.size=36;
    return s;
}
export const avatar = () => personas.user_avatar;
export const card = (c=ctx()) => c.characters[c.characterId];
export const owner = (c=ctx()) => c.groupId != null ? 'group:' + c.groupId : card(c)?.avatar;
export function key(c=ctx()) {
    const id=c.getCurrentChatId(), who=owner(c);
    return id && who ? JSON.stringify([who,id]) : '';
}
export function current(c=ctx()) { return c.extensionSettings.stRemote?.rooms?.[key(c)]; }
export function room() {
    const id=key();
    return id ? (settings().rooms[id] ??= {}) : {};
}
export const preset = () => ctx().getPresetManager()?.getSelectedPresetName() || '';
export function model(){
    const c=ctx();
    if(c.mainApi==='openai' && c.getChatCompletionModel) return c.getChatCompletionModel() || '';
    return SlashCommandParser.commands.model?.callback({quiet:'true'}, '') || '';
}
export const models = () => SlashCommandParser.commands.model?.unnamedArgumentList?.[0]?.enumProvider?.()?.map(e => e.value).filter(Boolean) || [];
export const profiles = () => ctx().extensionSettings.connectionManager?.profiles || [];
export const profile = () => profiles().find(p=>p.id===ctx().extensionSettings.connectionManager.selectedProfile)?.name || '<None>';
export const personaNames = () => ctx().powerUserSettings.personas || {};
// Reconcile stale power-user records with the actual files, without modifying either.
let avatarCache=null,avatarRequest,avatarEpoch=0;
export function invalidateAvatars(){
    avatarEpoch++;avatarCache=null;avatarRequest=null;
}
export function listedAvatar(id){
    return Object.hasOwn(personaNames(),id)&&(!avatarCache||avatarCache.ids.has(id));
}
export async function avatarFiles(force=false){
    if(avatarRequest)return avatarRequest;
    if(!force&&avatarCache&&Date.now()-avatarCache.time<30000)return avatarCache.ids;
    const epoch=avatarEpoch;
    avatarRequest=(async()=>{
        try{
            const ids=await personas.getUserAvatars(false);
            if(epoch!==avatarEpoch||!Array.isArray(ids)||!ids.every(id=>typeof id==='string'))return null;
            avatarCache={ids:new Set(ids),time:Date.now()};
            return avatarCache.ids;
        }catch{return null;}
    })();
    try{return await avatarRequest;}
    finally{if(epoch===avatarEpoch)avatarRequest=null;}
}
// Reconcile only when the cleanup view is open. Never edit historical messages,
// other extensions, or files. The caller checks the live avatar list again on delete.
export function missingPersonas(files){
    const c=ctx(),p=c.powerUserSettings,s=settings(),missing=new Map();
    if(!files?.size||!files.has(avatar()))return missing;
    function add(id,kind,remove){
        if(typeof id!=='string'||!id||files.has(id)||id===avatar())return;
        if(!missing.has(id))missing.set(id,{fields:new Map(),actions:[]});
        const {fields,actions}=missing.get(id);
        fields.set(kind,(fields.get(kind)||0)+1);
        actions.push(remove);
    }
    for(const [field,label] of [['personas','이름'],['persona_descriptions','설명·연결 정보']]){
        for(const id of Object.keys(p[field]||{}))add(id,label,()=>delete p[field][id]);
    }
    add(p.default_persona,'기본 페르소나 지정',()=>{p.default_persona=null;});
    add(c.chatMetadata?.persona,'현재 채팅 잠금',()=>{
        delete c.chatMetadata.persona;
        c.saveMetadataDebounced?.();
    });
    function collect(obj,kind,label){
        for(const key of Object.keys(obj||{})){
            let pair;
            try{pair=JSON.parse(key);}catch{continue;}
            if(Array.isArray(pair)&&pair[0]===kind)add(pair[1],label,()=>delete obj[key]);
        }
    }
    collect(s.versions,'persona','Remote 공용 버전');
    collect(s.pins,'avatar','즐겨찾기');
    for(const id of s.hiddenAvatars||[])add(id,'숨김',()=>{s.hiddenAvatars=s.hiddenAvatars.filter(x=>x!==id);});
    add(s.defaultSetup?.avatar,'새 방 기본값',()=>delete s.defaultSetup.avatar);
    for(const group of [s.rooms,s.sets]){
        for(const item of Object.values(group)){
            collect(item?.edits,'persona','방·세트 설명');
            add(item?.setup?.avatar,'방·세트 지정',()=>delete item.setup.avatar);
        }
    }
    return missing;
}
export const source = () => ctx().mainApi + '/' + (ctx().mainApi==='openai' ? ctx().chatCompletionSettings.chat_completion_source : ctx().textCompletionSettings?.type || '');
export const presetId = () => JSON.stringify([ctx().mainApi,preset()]);
export function order() {
    return ctx().mainApi==='openai' && promptManager?.activeCharacter ? promptManager.getPromptOrderForCharacter(promptManager.activeCharacter) : [];
}
export function switches() {
    return current()?.toggles?.[presetId()] || {};
}
export function setSwitches(next) {
    (room().toggles ??= {})[presetId()] = next;
    save();
}
export function apiName() {
    const c=ctx();
    return Object.keys(CONNECT_API_MAP).find(k=>{
        const config=CONNECT_API_MAP[k];
        return config.selected===c.mainApi && (!config.source || config.source===c.chatCompletionSettings.chat_completion_source)
            && (!config.type || config.type===c.textCompletionSettings?.type);
    }) || '';
}
export function snapshot() {
    return {api:apiName(),profile:profile(),preset:preset(),model:model(),source:source(),avatar:avatar()};
}
export function remember() {
    if(!key()) return;
    const next=snapshot();
    if(JSON.stringify(current()?.setup)===JSON.stringify(next))return;
    room().setup = next;
    save();
}
export async function choose(field,value,valid=()=>true) {
    if(field==='profile') {
        if(value!=='<None>' && !profiles().some(p=>p.name===value)) throw Error('연결 프로필을 찾을 수 없어요.');
        await SlashCommandParser.commands.profile.callback({await:'true', timeout:'1500'},value);
        if(profile()!==value) throw Error('연결 프로필을 확인해 주세요.');
    } else if(field==='api') {
        if(!Object.hasOwn(CONNECT_API_MAP,value)) throw Error('저장된 API를 찾을 수 없어요.');
        await SlashCommandParser.commands.api.callback({quiet:'true'},value);
    } else if(field==='preset') {
        const pm=ctx().getPresetManager();
        if(!pm?.getAllPresets().includes(value)) throw Error('프리셋을 찾을 수 없어요.');
        await pm.selectPreset(pm.findPreset(value));
        if(preset()!==value) throw Error('프리셋 전환을 확인해 주세요.');
    } else if(field==='model') {
        if(!value.trim()) throw Error('모델명을 입력해 주세요.');
        const available=models();
        if(available.length && !available.includes(value) && ctx().chatCompletionSettings?.chat_completion_source!=='custom') throw Error('현재 연결에 없는 모델이에요.');
        await SlashCommandParser.commands.model.callback({quiet:'true'},value);
        if(model()!==value) throw Error('모델을 적용하지 못했어요.');
    } else if(field==='avatar') {
        const files=await avatarFiles();
        if(!valid())return;
        if((files&&!files.has(value))||!listedAvatar(value)) throw Error('페르소나를 찾을 수 없어요.');
        await personas.setUserAvatar(value,{toastPersonaNameChange:false});
    }
}
export async function restore(target,valid) {
    if(!target) return;
    const errors=[];
    for(const [field,read] of Object.entries({profile,api:apiName,preset,model,avatar})) {
        if(!valid()) return;
        if(!target[field] || read()===target[field]) continue;
        if(field==='model' && target.source!==source()) {
            errors.push('저장된 모델의 API와 현재 연결이 달라요.');
            continue;
        }
        try { await choose(field,target[field],valid); }
        catch(e) { errors.push(e.message); }
    }
    if(valid() && errors.length) throw Error(errors.join(' '));
}

export const subject = person => JSON.stringify([person?'persona':'card',person?avatar():owner()]);
export function original(person) {
    if(person) return {description:ctx().powerUserSettings.persona_description || ''};
    return {description:card()?.description??card()?.data?.description??''};
}
// Read other extensions' data in place. Store a snapshot only when the user picks a version.
export function externalVersions(person){
    const result=[];
    function collect(source,items){
        if(!Array.isArray(items))return;
        for(const [i,item] of items.entries()){
            const text=typeof item==='string'?item:person?item?.text:item?.content??item?.description;
            if(typeof text!=='string')continue;
            const name=String((person?item?.name:item?.title)||'').trim()||'버전 '+(i+1);
            if(!result.some(v=>v.name===name&&v.description===text))result.push({source,name,description:text});
        }
    }
    if(person)collect('TopSlideBar',ctx().extensionSettings.topSlideBar?.personaVariants?.[avatar()]);
    else{
        const ext=card()?.data?.extensions;
        collect('Alternate Fields',ext?.alternate_fields?.alt_descriptions);
        collect('Alternate Fields',ext?.alternate_descriptions);
    }
    return result;
}
export function draft(person) {
    return current()?.edits?.[subject(person)] || {values:{},note:'',name:''};
}
export function effective(person) {
    const edit=draft(person);
    // Older drafts may have additional fields. Only the description belongs to Remote now.
    const data={description:edit.values?.description??original(person).description};
    data.description=[data.description,edit.note].filter(Boolean).join('\n\n');
    return data;
}
export function storeDraft(person,value) {
    const edits=room().edits??={},id=subject(person);
    const next=copy(value);
    if(!person&&edits[id]?.values){
        const {description,...retired}=edits[id].values;
        next.values={...retired,...next.values};
    }
    edits[id]=next;
    save();
}
// Validate live toggle values on every send, but reuse the snapshot if nothing changed.
let previous, previousLength;
export function stamp() {
    const override=switches(), rows=order();
    const info={...snapshot(),persona:draft(true).name,character:draft(false).name};
    const enabled=e=>override[e.identifier]??!!e.enabled;
    if(previous && rows.length===previousLength &&
        Object.keys(info).every(k=>info[k]===previous[k]) &&
        rows.every(e=>previous.toggles[e.identifier]===enabled(e)))return previous;
    previousLength=rows.length;
    previous={...info,toggles:Object.fromEntries(rows.map(e=>[e.identifier,enabled(e)]))};
    return previous;
}
