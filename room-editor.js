// Keep the native textarea, its expand control and keyboard shortcuts. The card
// editor saves the entire form, even for unrelated edits, so isolate FormData too.
import {ctx,card,key,avatar,original as baseDescription} from './state.js';
import {draft,writeBody,writeNote,watchVersions} from './version-store.js';

const rules=`
#descriptionWrapper[data-remote-description="room"] > .extension_token_counter:has([data-token-counter="description_textarea"]){display:none!important}
.remote-description-tools{display:flex;align-items:center;gap:4px;width:100%;min-width:0;font-size:.875em;white-space:nowrap}
.remote-description-tools strong{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.remote-description-tools small{flex:none;margin-inline-end:4px;font:inherit;font-variant-numeric:tabular-nums}
.remote-description-tools button.menu_button{display:grid;place-items:center;position:relative;box-sizing:border-box;flex:none;width:30px;height:30px;min-width:0;min-height:0;padding:0;margin:0;font-size:15px;line-height:1;touch-action:manipulation}
.remote-description-tools button:focus-visible{outline:2px solid currentColor;outline-offset:1px}
.remote-description-tools button[aria-pressed="true"]{border-color:currentColor}
.remote-description-note{font:inherit;text-align:start}
.remote-description-note[hidden],.remote-description-tools [hidden]{display:none!important}
.remote-description-note textarea{display:block;width:100%;min-height:4em;resize:vertical;margin-top:4px}
@media(pointer:coarse),(max-width:600px){
    .remote-description-tools{min-height:40px;gap:6px}
    .remote-description-tools button.menu_button{width:32px;height:32px}
    .remote-description-tools button::before{content:"";position:absolute;inset:-4px -3px}
}
`;
const mounts=new Map();
let observer,style,unwatch,openVersions;
function toolButton(){
    const button=document.createElement('button');
    button.className='menu_button';button.type='button';
    const glyph=document.createElement('i');
    glyph.setAttribute('aria-hidden','true');
    button.append(glyph);
    function set(name,label){
        glyph.className='fa-solid fa-'+name;
        button.title=label;
        button.setAttribute('aria-label',label);
    }
    return {button,set};
}
function target(person){
    if(person){
        const field=document.getElementById('persona_description');
        if(field&&avatar()&&key())return {chat:key(),field,avatar:avatar()};
        return;
    }
    const c=ctx(),form=document.getElementById('form_create');
    if(!form||form.getAttribute('actiontype')!=='editcharacter'||c.menuType==='create'||c.groupId!=null)return;
    const chat=key(c),who=card(c)?.avatar;
    if(!chat||!who||document.getElementById('avatar_url_pole')?.value!==who)return;
    const field=document.getElementById('description_textarea');
    if(field?.parentElement?.id!=='descriptionWrapper'||field.form!==form||field.name!=='description')return;
    return {chat,field,form,avatar:who};
}
function detach(person){
    mounts.get(person)?.dispose();
    mounts.delete(person);
}
function mount(person,{chat,field,form,avatar}){
    const wrap=field.parentElement;
    const tools=document.createElement('div');
    tools.className='remote-description-tools';
    const scope=document.createElement('strong'),counter=document.createElement('small');
    const toggle=toolButton(),versions=toolButton();
    versions.button.id=person?'remote-persona-versions':'remote-character-versions';
    versions.set('layer-group',person?'페르소나 대체 설명 설정':'캐릭터 대체 설명 설정');
    tools.append(scope,counter,toggle.button,versions.button);
    const extra=document.createElement('label'),note=document.createElement('textarea');
    extra.className='remote-description-note';extra.textContent='이 방의 추가 설명';
    note.rows=2;note.className='text_pole';
    extra.append(note);
    // Snapshot the native value before displaying the first room overlay.
    let base=person?baseDescription(true).description:field.value,shown=base,original=false,timer,revision=0;
    function valid(){
        const active=target(person);
        return tools.isConnected&&active?.chat===chat&&active.field===field&&active.avatar===avatar;
    }
    function count(){
        const ticket=++revision;
        clearTimeout(timer);
        const value=[field.value,note.value].filter(Boolean).join('\n\n');
        counter.textContent=value.length+'자';
        if(!ctx().getTokenCountAsync)return;
        timer=setTimeout(async()=>{
            try{
                const n=await ctx().getTokenCountAsync(value);
                if(ticket===revision&&tools.isConnected){
                    counter.textContent=n+' 토큰';
                    if(person){
                        const native=document.getElementById('persona_description_token_count');
                        if(native)native.textContent=String(n);
                    }
                }
            }catch{/* Keep the character count when the tokenizer is unavailable. */}
        },350);
    }
    function show(cardMode,loaded=false){
        // Repeated editor-open notifications can arrive after the overlay was set.
        if(person)base=baseDescription(true).description;
        else if(original||(loaded&&field.value!==shown))base=field.value;
        original=cardMode;
        wrap.dataset.remoteDescription=original?'card':'room';
        toggle.set(original?'arrow-left':'pencil',original?'이 방의 설명으로 돌아가기':'원본 편집');
        toggle.button.setAttribute('aria-pressed',String(original));
        const edit=draft(person);
        scope.textContent=original?'원본 편집 중':edit.versionId?'적용 중 · '+edit.name:'수정 시 새 버전';
        scope.title=scope.textContent;
        shown=original?base:(edit.values?.description??base);
        if(field.value!==shown)field.value=shown;
        counter.hidden=original||person;
        if(note.value!==(edit.note||''))note.value=edit.note||'';
        extra.hidden=original||(!note.value&&document.activeElement!==note);
        if(!original)count();
    }
    versions.button.onclick=()=>{
        if(!valid())return syncRoomEditor();
        openVersions(person);
    };
    toggle.button.onclick=()=>{
        if(!valid())return syncRoomEditor();
        show(!original);
        field.focus();
    };
    function write(e){
        if(original)return;
        if(!valid()){
            if(form&&form.getAttribute('actiontype')==='editcharacter'&&document.getElementById('avatar_url_pole')?.value===avatar)
                e.stopImmediatePropagation();
            return;
        }
        // Do not run the host's card autosave handler for a room-only input.
        e.stopImmediatePropagation();
        try{
            if(e.target===field){
                shown=field.value;
                writeBody(person,shown);
            }else writeNote(person,note.value);
        }catch(error){
            globalThis.toastr?.error(error.message,'Remote');
            show(false);
        }
    }
    function protectCard(e){
        if(!original&&form.getAttribute('actiontype')==='editcharacter'&&e.formData.get('avatar_url')===avatar)
            e.formData.set('description',base);
    }
    field.before(tools);field.after(extra);
    form?.addEventListener('formdata',protectCard);
    field.addEventListener('input',write,true);
    note.oninput=write;
    // The expanded ST editor uses a jQuery synthetic input on some versions.
    // The host's maximized editor uses jQuery.trigger after setting .value.
    // Catch its native input first, before the global persona handler can save it.
    function expanded(e){
        if(original||!field.id||!e.target?.classList?.contains('maximized_textarea')||
            e.target.dataset.for!==field.id||!valid())return;
        e.stopImmediatePropagation();
        field.value=e.target.value;
        field.dispatchEvent(new Event('input',{bubbles:true}));
    }
    document.addEventListener('input',expanded,true);
    const jq=globalThis.jQuery?.(field);
    function synthetic(e){if(!e.originalEvent)write(e);}
    jq?.on('input.stRemoteRoom',synthetic);
    show(false);
    return {chat,field,avatar,tools,show,dispose(){
        clearTimeout(timer);
        form?.removeEventListener('formdata',protectCard);
        field.removeEventListener('input',write,true);
        document.removeEventListener('input',expanded,true);
        jq?.off('input.stRemoteRoom',synthetic);
        note.oninput=null;
        if(person&&!original&&field.value===shown)field.value=baseDescription(true).description;
        if(!person&&!original&&field.value===shown&&form.getAttribute('actiontype')==='editcharacter'
            &&document.getElementById('avatar_url_pole')?.value===avatar)field.value=base;
        delete wrap.dataset.remoteDescription;
        tools.remove();extra.remove();
    }};
}
function syncOne(person,reset,loaded=false){
    if(!style)return;
    const next=target(person),mounted=mounts.get(person);
    if(!next)return detach(person);
    if(mounted?.tools.isConnected&&mounted.chat===next.chat&&mounted.field===next.field&&mounted.avatar===next.avatar){
        if(reset||next.field.parentElement.dataset.remoteDescription==='room')mounted.show(false,loaded);
        return;
    }
    detach(person);
    mounts.set(person,mount(person,next));
}
export function syncRoomEditor(reset=false,loaded=false){
    syncOne(false,reset,loaded);
    syncOne(true,reset&&!loaded);
}
export function enableRoomEditor(onOpenVersions){
    if(style)return;
    openVersions=onOpenVersions;
    style=document.createElement('style');
    style.textContent=rules;
    document.head.append(style);
    unwatch=watchVersions((person,reason)=>{
        if(reason!=='save'&&reason!=='add')syncOne(person,true);
    });
    const form=document.getElementById('form_create');
    if(form&&typeof MutationObserver==='function'){
        observer=new MutationObserver(()=>syncRoomEditor());
        observer.observe(form,{attributes:true,attributeFilter:['actiontype']});
    }
    syncRoomEditor();
}
export function disableRoomEditor(){
    observer?.disconnect();observer=null;
    unwatch?.();unwatch=null;
    detach(false);detach(true);
    style?.remove();style=null;openVersions=null;
}
