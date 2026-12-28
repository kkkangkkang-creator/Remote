import * as wi from '../../../world-info.js';
import {getSanitizedFilename} from '../../../utils.js';
import {ctx} from './state.js';

// Values are SillyTavern's world_info_logic, including the two distinct negations.
export const conditions=[
    ['0','AND ANY · 하나 이상 일치'],
    ['3','AND ALL · 모두 일치'],
    ['2','NOT ANY · 하나도 일치하지 않음'],
    ['1','NOT ALL · 하나 이상 불일치'],
    ['off','조건 사용 안 함'],
];
export const conditionOf=e=>e.selective===false?'off':String(e.selectiveLogic??0);
export const keyText=keys=>keys?.join(', ')||'';

// Keep untouched keys verbatim (including literal commas in imported books).
// Only override the new fields on a linked book if the user edited them.
export function activationPatch(e,primary,secondary,condition,order){
    if(!order.trim()||!Number.isFinite(Number(order)))throw Error('순서에 숫자를 입력해 줘.');
    const patch={key:primary===keyText(e.key)?[...(e.key||[])]:wi.splitKeywordsAndRegexes(primary)};
    const edited=secondary!==keyText(e.keysecondary);
    if(edited)patch.keysecondary=wi.splitKeywordsAndRegexes(secondary);
    if(edited||condition!==conditionOf(e)){
        patch.selective=condition!=='off';
        if(patch.selective)patch.selectiveLogic=Number(condition);
    }
    if(Number(order)!==Number(e.order))patch.order=Number(order);
    return patch;
}

export function appendCopies(name,book,rows){
    if(!rows.length)throw Error('저장할 엔트리가 없어.');
    if(!book?.entries||typeof book.entries!=='object')throw Error('대상 책을 읽지 못했어.');
    let index=Object.values(book.entries).reduce((max,e)=>Math.max(max,e?.displayIndex??-1),-1);
    for(const source of rows){
        const entry=wi.createWorldInfoEntry(name,book);
        if(!entry)throw Error('새 엔트리 번호를 만들 수 없어.');
        const copy=structuredClone(source);
        for(const field of ['uid','world','hash','decorators','displayIndex'])delete copy[field];
        Object.assign(entry,copy,{displayIndex:++index});
    }
    return book;
}

async function request(path,data){
    const response=await fetch('/api/worldinfo/'+path,{
        method:'POST',headers:ctx().getRequestHeaders(),body:JSON.stringify(data),cache:'no-store',
    });
    if(!response.ok)throw Error('월드인포 요청 실패 ('+response.status+'). 책 목록을 확인해 줘.');
    return response.json();
}

// Use a checked write: the host's immediate save cancels pending editor saves
// (even for other books) and updates the cache before checking the HTTP result.
export async function saveCopies(name,create,rows,valid){
    if(!name.trim())throw Error('책 이름을 입력해 줘.');
    if(create&&(name==='.'||name==='..'||await getSanitizedFilename(name+'.json')!==name+'.json')){
        throw Error('책 이름에 파일명으로 쓸 수 없는 문자가 있어.');
    }
    if(!valid())return;
    const names=(await request('list',{})).map(file=>file.file_id);
    let book={entries:{}};
    if(create){
        if(names.some(n=>n.localeCompare(name,undefined,{sensitivity:'base'})===0)){
            throw Error('같은 이름의 책이 있어. 새 이름을 쓰거나 기존 책에 추가해 줘.');
        }
    }else{
        if(!names.includes(name))throw Error('대상 책이 없어. 책 목록을 다시 확인해 줘.');
        book=await request('get',{name});
        const cached=wi.worldInfoCache.get(name);
        if(cached&&JSON.stringify(cached)!==JSON.stringify(book)){
            throw Error('편집 중이거나 다른 곳에서 바뀐 책이야. 저장 상태를 확인하고 다시 시도해 줘.');
        }
    }
    if(!valid())return;
    appendCopies(name,book,rows);
    const result=await request('edit',{name,data:book});
    if(!result?.ok)throw Error('저장 결과를 확인하지 못했어. 책 목록을 확인해 줘.');
    wi.worldInfoCache.set(name,book);
    try{
        if(create)await wi.updateWorldInfoList();
        else wi.reloadEditor(name);
        const c=ctx();
        await c.eventSource.emit((c.eventTypes||c.event_types).WORLDINFO_UPDATED,name,book);
        return !create||wi.world_names.includes(name);
    }catch{
        // The write already succeeded. Do not suggest repeating an append.
        return false;
    }
}
