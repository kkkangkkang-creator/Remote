import {ctx,card,key,subject,draft,storeDraft,original,externalVersions,settings,save} from './state.js';
import {syncRoomEditor} from './room-editor.js';

let currentPopup;
export const descriptionsOpen=()=>!!currentPopup;
export function closeDescriptions(){
    if(!currentPopup)return;
    const active=currentPopup;
    currentPopup=null;
    active.stop();
    void active.popup.completeCancelled();
}

// Only the version library is shared. Applying a version takes a snapshot for
// this chat, so later edits and deletions cannot silently rewrite other chats.
export async function openDescriptions({trigger,editor,finish}){
    if(currentPopup)return;
    const c=ctx(),chat=key(),id=subject(false);
    if(!chat||c.groupId!=null||!card()||c.menuType==='create')throw Error('캐릭터의 1인 채팅을 먼저 열어 줘.');
    editor?.guard();
    const base=original(false).description,initial=draft(false);
    const library=settings().versions[id]??{};
    const external=externalVersions(false);
    let body=editor?.text.value??initial.values?.description??base;
    let name=editor?.name.value??initial.name??'';
    const note=editor?.note.value??initial.note??'';
    let used=false,stopped=false;
    const rows=new Set();
    const root=document.createElement('div');
    root.className='remote-descriptions';
    function make(tag,parent,cls='',label=''){
        const el=document.createElement(tag);
        el.className=cls;el.textContent=label;parent.append(el);
        return el;
    }
    function valid(){
        return !stopped&&chat===key()&&id===subject(false)&&ctx().groupId==null;
    }
    function action(parent,label,fn,cls=''){
        const el=make('button',parent,'menu_button '+cls,label);
        el.type='button';
        el.onclick=()=>{if(valid())fn();};
        return el;
    }
    const header=make('div',root,'rd-head');
    make('strong',header,'',card().name+' · 대체 설명');
    const add=action(header,'＋ 새로 추가',()=>duplicate(),'rd-add');
    make('p',root,'rd-help','제목과 본문은 공용 버전에 자동 저장돼. 사용을 누르면 이 방의 설명만 바뀌어.');
    const info=make('div',root,'rd-info');
    const status=make('span',info);
    status.setAttribute('aria-live','polite');
    const keep=action(info,'현재 내용 저장',()=>duplicate());
    const restore=action(info,'원본 사용',()=>apply('',base,true));
    const list=make('div',root,'rd-list');
    function matching(){
        const matches=[...rows].filter(r=>r.text.value.trim()===body.trim());
        return matches.find(r=>r.label===name)||matches[0];
    }
    function mark(){
        const active=matching();
        for(const r of rows){
            const on=r===active;
            r.item.classList.toggle('rd-active',on);
            r.check.hidden=!on;
            r.use.disabled=on;
            r.use.textContent=on?'사용 중':'사용';
        }
        const modified=!active&&body!==base&&!!body.trim();
        info.classList.toggle('rd-modified',modified);
        status.textContent=modified?'현재 설명과 일치하는 버전이 없어.':active?'사용 중 · '+active.label:'카드 원본 사용 중';
        keep.hidden=!modified;
        restore.hidden=body===base&&!name;
    }
    function apply(label,description,reset=false){
        if(!matching()&&body!==base&&body.trim()&&body!==description&&
            !confirm('현재 설명이 버전 목록에 없어. 저장하지 않고 바꿀까?'))return;
        name=label;body=description;
        storeDraft(false,{name,values:reset?{}:{description},note});
        used=true;
        syncRoomEditor(true);
        mark();
    }
    function persist(){
        settings().versions[id]=library;
        save();
    }
    function duplicate(source){
        const description=source?.text.value??body;
        let i=Object.keys(library).length+1;
        while(Object.hasOwn(library,JSON.stringify('설명 '+i)))i++;
        const label='설명 '+i;
        library[JSON.stringify(label)]={description};
        persist();
        const row=append(label,description);
        mark();
        row.item.scrollIntoView({block:'nearest'});
        row.title.focus({preventScroll:true});row.title.select();
    }
    function append(label,description,foreign=false){
        const item=make('section',list,'rd-row');
        const line=make('div',item,'rd-line');
        const title=make('input',line,'text_pole rd-title');
        title.type='text';title.value=label;title.readOnly=foreign;
        title.setAttribute('aria-label','버전 이름');
        const check=make('span',line,'rd-check','✓');
        const use=action(line,'사용',()=>apply(row.label,text.value),'rd-use');
        const text=make('textarea',item,'text_pole rd-body');
        text.rows=7;text.value=description;text.readOnly=foreign;
        text.setAttribute('aria-label','대체 설명 본문');
        const meta=make('div',item,'rd-meta');
        const message=make('small',meta,'',foreign?'Alternate Fields · 읽기 전용':'');
        const tokens=make('small',meta);
        const row={item,label,title,text,use,check};
        rows.add(row);
        let revision=0,timer;
        function count(delay){
            clearTimeout(timer);
            const ticket=++revision,value=text.value;
            tokens.textContent=value.length+'자';
            if(!c.getTokenCountAsync)return;
            timer=setTimeout(async()=>{
                if(!valid()||!rows.has(row))return;
                try{
                    const n=await c.getTokenCountAsync(value);
                    if(ticket===revision&&valid()&&rows.has(row))tokens.textContent=n+' 토큰';
                }catch{/* Character count is already visible. */}
            },delay);
        }
        row.cleanup=()=>clearTimeout(timer);
        count(0);
        if(foreign){
            action(line,'복사',()=>duplicate(row));
            return row;
        }
        action(line,'삭제',()=>{
            if(!confirm('이 공용 버전을 삭제할까? 이미 적용한 방의 내용은 유지돼.'))return;
            delete library[JSON.stringify(row.label)];
            persist();row.cleanup();rows.delete(row);item.remove();mark();add.focus();
        },'rd-delete');
        title.oninput=()=>{
            if(!valid())return;
            const next=title.value.trim(),k=JSON.stringify(next),old=JSON.stringify(row.label);
            const invalid=!next||(old!==k&&Object.hasOwn(library,k));
            title.setAttribute('aria-invalid',String(invalid));
            message.textContent=invalid?'빈 이름이나 중복된 이름은 저장할 수 없어.':'';
            if(invalid||old===k||!Object.hasOwn(library,old))return;
            library[k]=library[old];delete library[old];row.label=next;
            persist();mark();
        };
        title.onblur=()=>{
            title.value=row.label;title.setAttribute('aria-invalid','false');message.textContent='';
        };
        text.oninput=()=>{
            if(!valid())return;
            const k=JSON.stringify(row.label);
            if(!Object.hasOwn(library,k))return;
            library[k]={...library[k],description:text.value};
            persist();count(350);mark();
        };
        return row;
    }
    for(const [k,value] of Object.entries(library)){
        let label;
        try{label=JSON.parse(k);}catch{continue;}
        if(typeof label==='string'&&label)append(label,value?.description??base);
    }
    if(!rows.size&&body.trim()){
        const first=name.trim()||'설명 1';
        library[JSON.stringify(first)]={description:body};
        persist();append(first,body);
    }
    for(const v of external)append(v.name,v.description,true);
    mark();
    const popup=new c.Popup(root,c.POPUP_TYPE.TEXT,'',{wide:true,large:true,allowVerticalScrolling:true,okButton:'닫기'});
    function stop(){stopped=true;for(const r of rows)r.cleanup();}
    currentPopup={popup,stop};
    try{await popup.show();}
    finally{
        if(currentPopup?.popup===popup)currentPopup=null;
        const same=valid();
        stop();
        if(same){
            finish?.(used);
            if(trigger?.isConnected)trigger.focus({preventScroll:true});
        }
    }
}
