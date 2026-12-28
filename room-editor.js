// Keep the native textarea, its expand control and keyboard shortcuts. The card
// editor saves the entire form, even for unrelated edits, so isolate FormData too.
import {ctx,card,key,draft,storeDraft} from './state.js';

const rules=`
#descriptionWrapper[data-remote-description] #description_div{flex-wrap:wrap}
#descriptionWrapper[data-remote-description="room"] > .extension_token_counter:has([data-token-counter="description_textarea"]){display:none!important}
#remote-description-tools{display:flex;align-items:center;flex-wrap:wrap;gap:6px;font-size:.875em}
#remote-description-tools strong{margin-inline-end:auto;overflow-wrap:anywhere}
#remote-description-tools button{font:inherit;min-height:36px;width:auto;padding:4px 8px;margin:0}
#remote-description-tools small{font:inherit;font-variant-numeric:tabular-nums}
#remote-description-note{font:inherit;text-align:start}
#remote-description-note[hidden],#remote-description-tools [hidden]{display:none!important}
#remote-description-note textarea{display:block;width:100%;min-height:4em;resize:vertical;margin-top:4px}
@media(pointer:coarse),(max-width:600px){#remote-description-tools button{min-height:44px}}
`;
let mounted,observer,style;
function target(){
    const c=ctx(),form=document.getElementById('form_create');
    if(!form||form.getAttribute('actiontype')!=='editcharacter'||c.menuType==='create'||c.groupId!=null)return;
    const chat=key(c),avatar=card(c)?.avatar;
    if(!chat||!avatar||document.getElementById('avatar_url_pole')?.value!==avatar)return;
    const field=document.getElementById('description_textarea');
    if(field?.parentElement?.id!=='descriptionWrapper'||field.form!==form||field.name!=='description')return;
    return {chat,field,form,avatar};
}
function detach(){
    if(!mounted)return;
    mounted.dispose();
    mounted=null;
}
function mount({chat,field,form,avatar}){
    const wrap=field.parentElement;
    const tools=document.createElement('div');
    tools.id='remote-description-tools';
    const scope=document.createElement('strong'),counter=document.createElement('small');
    const toggle=document.createElement('button');
    toggle.className='menu_button';toggle.type='button';
    tools.append(scope,counter,toggle);
    const extra=document.createElement('label'),note=document.createElement('textarea');
    extra.id='remote-description-note';extra.textContent='이 방의 추가 설명';
    note.rows=2;note.className='text_pole';
    extra.append(note);
    // Snapshot the native value before displaying the first room overlay.
    let base=field.value,shown=base,original=false,timer,revision=0;
    function valid(){
        const active=target();
        return tools.isConnected&&active?.chat===chat&&active.field===field;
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
                if(ticket===revision&&tools.isConnected)counter.textContent=n+' 토큰';
            }catch{/* Keep the character count when the tokenizer is unavailable. */}
        },350);
    }
    function show(cardMode,loaded=false){
        // Repeated editor-open notifications can arrive after the overlay was set.
        if(original||(loaded&&field.value!==shown))base=field.value;
        original=cardMode;
        wrap.dataset.remoteDescription=original?'card':'room';
        toggle.textContent=original?'이 방으로':'원본 편집';
        scope.textContent=original?'카드 원본 · 공용':'이 방만 · 자동 저장';
        const edit=draft(false);
        shown=original?base:(edit.values?.description??base);
        if(field.value!==shown)field.value=shown;
        counter.hidden=original;
        if(note.value!==(edit.note||''))note.value=edit.note||'';
        extra.hidden=original||(!note.value&&document.activeElement!==note);
        if(!original)count();
    }
    toggle.onclick=()=>{
        if(!valid())return syncRoomEditor();
        show(!original);
        field.focus();
    };
    function write(e){
        if(original)return;
        if(!valid()){
            if(form.getAttribute('actiontype')==='editcharacter'&&document.getElementById('avatar_url_pole')?.value===avatar)
                e.stopImmediatePropagation();
            return;
        }
        // Do not run the host's card autosave handler for a room-only input.
        e.stopImmediatePropagation();
        const edit=draft(false),values={...edit.values};
        if(e.target===field){
            shown=field.value;
            if(shown===base)delete values.description;
            else values.description=shown;
        }
        storeDraft(false,{...edit,values,note:note.value});
        count();
    }
    function protectCard(e){
        if(!original&&form.getAttribute('actiontype')==='editcharacter'&&e.formData.get('avatar_url')===avatar)
            e.formData.set('description',base);
    }
    field.before(tools);field.after(extra);
    form.addEventListener('formdata',protectCard);
    field.addEventListener('input',write,true);
    note.oninput=write;
    // The expanded ST editor uses a jQuery synthetic input on some versions.
    const jq=globalThis.jQuery?.(field);
    function synthetic(e){if(!e.originalEvent)write(e);}
    jq?.on('input.stRemoteRoom',synthetic);
    show(false);
    return {chat,field,tools,show,dispose(){
        clearTimeout(timer);
        form.removeEventListener('formdata',protectCard);
        field.removeEventListener('input',write,true);
        jq?.off('input.stRemoteRoom',synthetic);
        note.oninput=null;
        if(!original&&field.value===shown&&form.getAttribute('actiontype')==='editcharacter'
            &&document.getElementById('avatar_url_pole')?.value===avatar)field.value=base;
        delete wrap.dataset.remoteDescription;
        tools.remove();extra.remove();
    }};
}
export function syncRoomEditor(reset=false,loaded=false){
    if(!style)return;
    const next=target();
    if(!next)return detach();
    if(mounted?.tools.isConnected&&mounted.chat===next.chat&&mounted.field===next.field){
        if(reset||next.field.parentElement.dataset.remoteDescription==='room')mounted.show(false,loaded);
        return;
    }
    detach();
    mounted=mount(next);
}
export function enableRoomEditor(){
    if(style)return;
    style=document.createElement('style');
    style.textContent=rules;
    document.head.append(style);
    const form=document.getElementById('form_create');
    if(form&&typeof MutationObserver==='function'){
        observer=new MutationObserver(()=>syncRoomEditor());
        observer.observe(form,{attributes:true,attributeFilter:['actiontype']});
    }
    syncRoomEditor();
}
export function disableRoomEditor(){
    observer?.disconnect();observer=null;
    detach();
    style?.remove();style=null;
}
