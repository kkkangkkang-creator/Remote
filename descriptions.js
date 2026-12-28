import {ctx,subject,key,original} from './state.js';
import {draft,versionList,addVersion,editVersion,selectVersion,removeVersion,writeNote,writeBody,watchVersions,cardSaveState,flushVersions} from './version-store.js';

// One compact list for both native shortcuts and both Remote tabs.
export function descriptionList(person,main,{node,button,icon,status}){
    const chat=key(),who=subject(person);
    const root=node('div',main,'','rd');
    const bar=node('div',root,'','rd-bar');
    const heading=node('strong',bar,'','grow');
    const retry=button(bar,'저장 재시도',()=>flushVersions(),'warn');
    const add=button(bar,'새 버전',()=>local(()=>{
        const next=addVersion(person);
        render(next.id,true);
        message('현재 설명을 복제했어.');
    }),'rd-add');
    add.prepend(icon(add,'plus'));
    const list=node('div',root,'','rd-list');
    const extra=node('details',root,'','rd-extra');
    const summary=node('summary',extra);
    const note=node('textarea',extra);
    note.rows=3;note.placeholder='이 채팅에서만 본문 뒤에 추가할 내용';
    note.setAttribute('aria-label','이 방의 추가 설명');
    const base=original(person).description;
    let expanded,busy=false,disposed=false,timer,sequence=0;
    const valid=()=>!disposed&&root.isConnected&&chat===key()&&who===subject(person);
    function local(fn){
        if(!valid())return;
        busy=true;
        try{return fn();}finally{busy=false;}
    }
    function message(text){
        const state=!person&&cardSaveState();
        retry.hidden=state!=='error';
        if(!retry.hidden)return status('카드 저장 실패 · 변경 내용이 아직 저장되지 않았어.',true);
        status(text||(state==='saving'?'카드 저장 중…':person?'페르소나에 자동 저장':'카드에 자동 저장 · 내보낼 때 포함'));
    }
    function updateNote(){
        const value=draft(person).note||'';
        if(note.value!==value)note.value=value;
        summary.textContent='이 방의 추가 설명'+(value?' · '+value.length+'자':'');
    }
    note.oninput=()=>local(()=>{writeNote(person,note.value);updateNote();message('추가 설명은 이 방에만 저장돼.');});
    function mark(){
        const edit=draft(person);
        const active=edit.versionId??(edit.values.description!==undefined?'@room':'@base');
        for(const line of list.children){
            const selected=line.dataset.version===active;
            line.classList.toggle('rd-active',selected);
            const use=line.querySelector('.rd-use');
            use.textContent=selected?'✓ 적용 중':'적용';
            use.disabled=selected;
            const label=line.querySelector('.rd-name').textContent;
            use.setAttribute('aria-label',label+(selected?' 적용 중':' 적용'));
            line.querySelector('.rd-remove').setAttribute('aria-label',label+' 삭제');
            use.setAttribute('aria-pressed',String(selected));
        }
        heading.textContent='설명 목록 · '+list.children.length;
    }
    function collapse(){
        if(!expanded)return false;
        const {toggle,box}=expanded;
        expanded=null;
        clearTimeout(timer);sequence++;
        box.remove();toggle.setAttribute('aria-expanded','false');
        toggle.focus({preventScroll:true});
        message();
        return true;
    }
    function expand(line,toggle,item,selectName){
        const same=expanded?.toggle===toggle;
        collapse();
        if(same)return;
        toggle.setAttribute('aria-expanded','true');
        const box=node('div',line,'','rd-editor');
        expanded={toggle,box,line};
        const title=node('input',box);
        title.type='text';title.value=item.name;
        title.setAttribute('aria-label','버전 이름');
        title.hidden=item.id==='@base'||item.id==='@room';
        const text=node('textarea',box);
        text.rows=6;text.value=item.description;
        text.setAttribute('aria-label','설명 본문');
        const meta=node('div',box,'','row');
        const source=node('small',meta,'','grow');
        const tokens=node('small',meta);
        function origin(){
            source.textContent=item.id==='@base'?'수정하면 새 버전으로 저장돼.':
                item.id==='@room'?'이 방에 남은 본문 · 수정 시 새 버전':
                item.source==='remote'?'이전 Remote 버전':item.source==='top'?'TopSlideBar':
                person?'페르소나에 자동 저장':'카드에 자동 저장';
        }
        function count(){
            const ticket=++sequence,value=text.value;
            clearTimeout(timer);
            tokens.textContent=value.length+'자';
            if(!ctx().getTokenCountAsync)return;
            timer=setTimeout(async()=>{
                try{
                    const n=await ctx().getTokenCountAsync(value);
                    if(valid()&&ticket===sequence)tokens.textContent=n+' 토큰';
                }catch{/* Keep character count. */}
            },350);
        }
        function change(patch){
            if(!valid()||expanded?.line!==line)return;
            try{
                const old={...item};
                const next=local(()=>item.id==='@room'?writeBody(person,patch.description):
                    editVersion(person,item.id==='@base'?null:item.id,patch));
                if(!next)return;
                const fork=old.id!==next.id;
                Object.assign(item,next);
                if(fork){
                    item.source='main';
                    if(old.id!=='@room'&&versionList(person).some(v=>v.id===old.id))makeRow(old,line);
                    if(old.id==='@base')makeRow(old,line);
                    title.hidden=false;
                    line.querySelector('.rd-remove').hidden=false;
                    line.dataset.version=next.id;
                }
                if(!patch.name)title.value=next.name;
                toggle.querySelector('.rd-name').textContent=next.name;
                toggle.title=next.name;
                title.setAttribute('aria-invalid','false');
                mark();origin();message(fork?'새 버전을 이 방에만 적용했어.':'');
            }catch(err){
                if('name' in patch)title.setAttribute('aria-invalid','true');
                status(err.message,true);
            }
        }
        title.onchange=()=>{change({name:title.value});title.value=item.name;};
        title.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();title.blur();}};
        text.oninput=()=>{change({description:text.value});count();};
        origin();count();
        if(selectName){title.focus({preventScroll:true});title.select();}
        line.scrollIntoView({block:'nearest'});
    }
    function makeRow(item,before){
        const line=node('div',list,'','rd-item');
        if(before)list.insertBefore(line,before);
        line.dataset.version=item.id;
        const head=node('div',line,'','rd-line');
        const toggle=button(head,'',()=>expand(line,toggle,item),'rd-toggle');
        toggle.setAttribute('aria-expanded','false');
        icon(toggle,'down');
        node('span',toggle,item.name,'rd-name');
        toggle.title=item.name;
        button(head,'적용',()=>local(()=>{
            const edit=draft(person);
            if(edit.values.description!==undefined&&!edit.versionId&&!confirm('목록에 없는 이 방의 본문을 바꿀까? 추가 설명은 유지돼.'))return;
            selectVersion(person,item.id==='@base'?null:item.id);
            if(list.querySelector('[data-version="@room"]'))render();
            else mark();
            message('이 방에 적용했어.');
        }),'rd-use');
        const del=button(head,'삭제',()=>local(()=>{
            const target=item.source==='remote'?'이전 Remote 목록':item.source==='top'?'TopSlideBar':person?'페르소나':'캐릭터 카드';
            if(!confirm(target+'에서 「'+item.name+'」 버전을 삭제할까? 연결된 방에는 현재 본문이 남아.'))return;
            removeVersion(person,item.id);
            render();add.focus({preventScroll:true});message();
        }),'rd-remove');
        del.hidden=item.id==='@base'||item.id==='@room';
        return {line,toggle};
    }
    function render(openId,selectName=false){
        clearTimeout(timer);sequence++;expanded=null;
        list.replaceChildren();
        makeRow({id:'@base',name:person?'페르소나 원본':'카드 원본',description:base});
        const edit=draft(person);
        if(!edit.versionId&&edit.values.description!==undefined)
            makeRow({id:'@room',name:edit.name||'이 방의 설명',description:edit.values.description});
        let target;
        for(const item of versionList(person)){
            const controls=makeRow(item);
            if(item.id===openId)target={...controls,item};
        }
        updateNote();mark();message();
        if(target)expand(target.line,target.toggle,target.item,selectName);
    }
    const unsubscribe=watchVersions((kind,reason)=>{
        if(kind!==person||!valid()||busy)return;
        if(reason==='save')return message();
        if(reason==='note')return updateNote();
        render();
    });
    render();
    return {collapse,dispose(){disposed=true;unsubscribe();clearTimeout(timer);}};
}
