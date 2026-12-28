import {ctx,settings,current,room,key,save,avatar,card,subject,original,snapshot,switches,order} from './state.js';

// The native card API replaces one extension field at a time. Serialize saves
// per avatar, including input bursts that span a chat change.
const pending=new Map(),updates=new Set();
export function watchVersions(fn){updates.add(fn);return ()=>updates.delete(fn);}
function notify(person,reason){for(const fn of updates)fn(person,reason);}
const cardKey=old=>old?'alternate_descriptions':'alternate_fields';
function listFrom(ext,old){
    return old?ext?.alternate_descriptions:ext?.alternate_fields?.alt_descriptions;
}
function rawCard(c,who){
    return c.characters.find(ch=>ch?.avatar===who);
}
function liveItems(person,source){
    const c=ctx(),who=person?avatar():card()?.avatar;
    if(source==='top')return c.extensionSettings.topSlideBar?.personaVariants?.[who];
    if(person)return c.powerUserSettings.persona_descriptions?.[who]?.remote_descriptions;
    const old=source==='legacy';
    return pending.get(who)?.changes.get(old)?.items??listFrom(card()?.data?.extensions,old);
}
export function cardSaveState(){
    const job=pending.get(card()?.avatar);
    return job?.error?'error':job?'saving':'';
}
async function drain(job){
    if(pending.get(job.who)!==job)return;
    if(job.writing)return job.writing;
    clearTimeout(job.timer);
    job.error=null;
    job.writing=(async()=>{
        while(job.changes.size){
            const [old,change]=job.changes.entries().next().value;
            const c=ctx(),who=job.who,ch=rawCard(c,who);
            if(!ch||!who)throw Error('저장할 캐릭터 카드를 찾을 수 없어.');
            const ext=ch.data?.extensions||{};
            if(JSON.stringify(listFrom(ext,old)??[])!==change.before)
                throw Error('카드의 버전 목록이 바뀌어서 덮어쓰지 않았어.');
            const name=cardKey(old),items=change.items;
            const value=old?items:{...ext.alternate_fields,alt_descriptions:items};
            if(typeof c.writeExtensionFieldBulk!=='function')throw Error('카드 저장을 지원하는 실리태번 버전이 필요해.');
            const result=await c.writeExtensionFieldBulk([who],name,value);
            if(!result?.updated?.includes(who))throw Error('카드에 저장하지 못했어.');
            const latest=job.changes.get(old);
            if(latest===change)job.changes.delete(old);
            else latest.before=JSON.stringify(items);
        }
        // Only retire a pre-card Remote record after the card write succeeds.
        for(const {library,k,originalValue} of job.moves.values()){
            if(library[k]===originalValue)delete library[k];
        }
        if(job.moves.size)save();
        clearTimeout(job.timer);
        pending.delete(job.who);
    })().catch(error=>{
        job.error=error;
        globalThis.toastr?.error(error.message,'Remote');
    }).finally(()=>{
        job.writing=null;
        if(card()?.avatar===job.who)notify(false,'save');
    });
    return job.writing;
}
export async function flushVersions(){
    await Promise.all([...pending.values()].map(drain));
}
function queueCard(source,items,immediate){
    const who=card()?.avatar,old=source==='legacy';
    if(!who||ctx().groupId!=null)throw Error('1인 채팅을 열어 줘.');
    const job=pending.get(who)??{who,changes:new Map(),moves:new Map()};
    pending.set(who,job);
    const before=job.changes.get(old)?.before??JSON.stringify(listFrom(card()?.data?.extensions,old)??[]);
    job.changes.set(old,{before,items});
    clearTimeout(job.timer);
    if(job.writing)return;
    if(immediate)void drain(job);
    else job.timer=setTimeout(()=>void drain(job),500);
}
function storeItems(person,source,items,immediate){
    if(!person)return queueCard(source,items,immediate);
    if(source==='top'){
        ctx().extensionSettings.topSlideBar.personaVariants[avatar()]=items;
    }else{
        const p=ctx().powerUserSettings;
        const records=p.persona_descriptions??={};
        const record=records[avatar()]??={description:p.persona_description||'',position:p.persona_description_position??0,
            depth:p.persona_description_depth??2,role:p.persona_description_role??0,lorebook:p.persona_description_lorebook||'',connections:[],title:''};
        record.remote_descriptions=items;
    }
    save();
}
function uid(){
    return globalThis.crypto?.randomUUID?.()??ctx().uuidv4?.()??Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
}
export function versionList(person){
    const result=[];
    for(const source of ['main',person?'top':'legacy']){
        const items=liveItems(person,source);
        if(!Array.isArray(items))continue;
        const seen=new Map();
        items.forEach((item,index)=>{
            const description=typeof item==='string'?item:source==='top'?item?.text:item?.content??item?.description;
            if(typeof description!=='string')return;
            const name=String((source==='top'?item?.name:item?.title)||'').trim()||'버전 '+(index+1);
            const rank=seen.get(name)||0;
            seen.set(name,rank+1);
            const id=typeof item?.remoteId==='string'&&item.remoteId&&!item.remoteId.startsWith('@')?item.remoteId:JSON.stringify([source,name,rank]);
            result.push({source,index,name,description,id});
        });
    }
    for(const [k,v] of Object.entries(settings().versions[subject(person)]||{})){
        if(!person&&pending.get(card()?.avatar)?.moves.has(k))continue;
        let name;
        try{name=JSON.parse(k);}catch{continue;}
        if(typeof name!=='string'||!name)continue;
        result.push({source:'remote',id:'remote:'+k,name,description:v?.description??original(person).description});
    }
    return result;
}
function linked(edit,rows){
    if(!edit||edit.detached)return;
    if(edit.versionId)return rows.find(v=>v.id===edit.versionId);
    // Old Remote snapshots are links only when both stored fields still match.
    if(!edit.name||typeof edit.values?.description!=='string')return;
    const matches=rows.filter(v=>v.name===edit.name&&v.description===edit.values.description);
    return matches.length===1?matches[0]:undefined;
}
export function draft(person){
    const saved=current()?.edits?.[subject(person)]??{values:{},note:'',name:''};
    const row=(saved.versionId||saved.name)&&linked(saved,versionList(person));
    if(row)return {...saved,versionId:row.id,name:row.name,values:{...saved.values,description:row.description}};
    return {...saved,versionId:undefined,name:saved.versionId?'':saved.name,values:saved.values||{}};
}
export function effective(person){
    const edit=draft(person);
    return {description:[edit.values.description??original(person).description,edit.note].filter(Boolean).join('\n\n')};
}
function link(edit,row){
    const {description,...other}=edit.values||{};
    edit.values=other;
    delete edit.detached;
    if(row){
        edit.versionId=row.id;edit.name=row.name;
    }else{
        delete edit.versionId;edit.name='';
    }
}
function here(person){
    if(!key()||(!person&&ctx().groupId!=null)||person&&!avatar())throw Error('설명을 적용할 채팅을 먼저 열어 줘.');
    const edits=room().edits??={};
    return edits[subject(person)]??={values:{},note:'',name:''};
}
function references(person,row,rows,includeSets=false){
    const k=subject(person),s=settings(),found=[];
    for(const group of includeSets?[s.rooms,s.sets]:[s.rooms]){
        for(const target of Object.values(group)){
            const edit=target?.edits?.[k];
            if(edit&&linked(edit,rows)?.id===row.id)found.push(edit);
        }
    }
    return found;
}
export function selectVersion(person,id){
    const row=id?versionList(person).find(v=>v.id===id):null;
    if(id&&!row)throw Error('목록이 바뀌었어. 다시 열어 줘.');
    link(here(person),row);save();notify(person,'apply');
}
export function writeNote(person,value){
    here(person).note=value;
    save();notify(person,'note');
}
function unique(rows,base){
    const names=new Set(rows.map(v=>v.name));
    let name=base;
    for(let i=2;names.has(name);i++)name=base+' '+i;
    return name;
}
function replace(person,row,next,immediate){
    const source=row?.source??'main';
    const items=[...(liveItems(person,source)??[])];
    const index=row?.index??items.length;
    if(!next){
        // Old arrays may have no identifiers or even no titles. Preserve each
        // surviving link across index shifts, including duplicate names.
        for(const other of versionList(person)){
            if(other.source!==source||other.index<=index)continue;
            const old=items[other.index];
            if(old?.remoteId)continue;
            const data=typeof old==='object'?old:{};
            items[other.index]=source==='top'?{...data,name:other.name,text:other.description,remoteId:other.id}:
                {...data,title:other.name,content:other.description,remoteId:other.id};
        }
        items.splice(index,1);
    }
    else{
        const raw=typeof items[index]==='object'?items[index]:{};
        items[index]=source==='top'?{...raw,name:next.name,text:next.description,remoteId:next.id}:
            {...raw,title:next.name,content:next.description,remoteId:next.id};
    }
    storeItems(person,source,items,immediate);
}
export function addVersion(person){
    const rows=versionList(person);
    const next={id:uid(),name:unique(rows,'설명 '+(rows.length+1)),description:draft(person).values.description??original(person).description};
    replace(person,null,next,true);
    notify(person,'add');
    return next;
}
export function editVersion(person,id,patch){
    const rows=versionList(person),row=id?rows.find(v=>v.id===id):null;
    if(id&&!row)throw Error('버전을 다시 열어 줘.');
    const edit=here(person);
    const refs=row?references(person,row,rows):[];
    if(row&&(!('name' in patch)||patch.name.trim()===row.name)&&
        (!('description' in patch)||patch.description===row.description))return row;
    const fork=!row||refs.length>1;
    const move=row?.source==='remote'&&!fork;
    const description=patch.description??row?.description??original(person).description;
    const name=patch.name?.trim()||(fork?unique(rows,(row?.name||edit.name||'원본')+' 복사본'):row.name);
    if(patch.name!==undefined&&!patch.name.trim())throw Error('버전 이름을 입력해 줘.');
    if(rows.some(v=>v.id!==id&&v.name===name)&&name!==row?.name)throw Error('같은 이름의 버전이 있어.');
    const next={name,description,id:fork||move?uid():id};
    if(fork){
        replace(person,null,next,false);
        link(edit,next);
    }else{
        const targets=references(person,row,rows,true);
        replace(person,move?null:row,next,false);
        if(move){
            const library=settings().versions[subject(person)],k=JSON.stringify(row.name);
            if(person)delete library[k];
            else pending.get(card().avatar).moves.set(k,{library,k,originalValue:library[k]});
        }
        for(const target of targets)link(target,next);
    }
    save();notify(person,fork?'fork':'edit');
    return next;
}
export function writeBody(person,description){
    const edit=draft(person);
    if(description===(edit.values.description??original(person).description))return;
    return editVersion(person,edit.versionId,{description});
}
export function removeVersion(person,id){
    const rows=versionList(person),row=rows.find(v=>v.id===id);
    if(!row)throw Error('버전을 다시 열어 줘.');
    const refs=references(person,row,rows,true);
    if(row.source==='remote')delete settings().versions[subject(person)][JSON.stringify(row.name)];
    else replace(person,row,null,true);
    for(const edit of refs){
        link(edit,null);
        edit.detached=true;edit.values.description=row.description;
    }
    save();notify(person,'delete');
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
