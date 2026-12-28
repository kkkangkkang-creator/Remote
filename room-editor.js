// The native textarea belongs to SillyTavern's character FormData. Keep it
// untouched even when a different character property is saved mid-edit.
import {ctx,card,key,draft,storeDraft} from './state.js';

const hostRules=`
#descriptionWrapper[data-remote-description="room"] > #description_textarea,
#descriptionWrapper[data-remote-description="room"] > .extension_token_counter:has([data-token-counter="description_textarea"]),
#descriptionWrapper[data-remote-description="room"] #description_div .editor_maximize[data-for="description_textarea"]{display:none!important}
#descriptionWrapper[data-remote-description] #description_div{flex-wrap:wrap}
`;
const editorRules=`
:host{display:block;min-width:0;color:var(--SmartThemeBodyColor,inherit);font:inherit}
*{box-sizing:border-box}
[hidden]{display:none!important}
.tools{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin:0 0 4px}
strong,button,small,label{font:inherit;font-size:.875em;line-height:1.4}
strong{margin-inline-end:auto;font-weight:650;overflow-wrap:anywhere}
textarea,button{color:inherit;background:var(--SmartThemeBlurTintColor,transparent);border:1px solid var(--SmartThemeBorderColor,currentColor);border-radius:6px;padding:6px 8px}
button{min-height:36px;cursor:pointer;touch-action:manipulation;word-break:keep-all}
button:hover,button:focus-visible{border-color:currentColor}
:focus-visible{outline:2px solid currentColor;outline-offset:1px}
textarea{display:block;width:100%;font:inherit;line-height:1.45;resize:vertical}
#body{height:29dvh;min-height:8em}
#body.large{height:60dvh}
label{display:block;margin:6px 0 3px}
small{display:block;text-align:end;font-variant-numeric:tabular-nums}
@media(pointer:coarse),(max-width:600px){button{min-height:44px;min-width:44px}textarea:focus{font-size:max(16px,1em)}}
`;

let mounted,observer,style;

function target(){
    const c=ctx(),form=document.getElementById('form_create');
    if(!form||form.getAttribute('actiontype')!=='editcharacter'||c.menuType==='create'||c.groupId!=null)return;
    const chat=key(c),avatar=card(c)?.avatar;
    if(!chat||!avatar||document.getElementById('avatar_url_pole')?.value!==avatar)return;
    const field=document.getElementById('description_textarea');
    if(field?.parentElement?.id!=='descriptionWrapper'||field.form!==form)return;
    return {chat,field};
}

function detach(){
    if(!mounted)return;
    mounted.dispose();
    mounted=null;
}
function mount({chat,field}){
    const wrap=field.parentElement;
    const host=document.createElement('div');
    host.id='remote-room-description';
    const root=host.attachShadow({mode:'open'});
    root.innerHTML=`<style>${editorRules}</style>
        <div class="tools">
            <strong id="scope"></strong>
            <button type="button" id="expand" aria-pressed="false">확대</button>
            <button type="button" id="switch">원본 편집</button>
        </div>
        <div id="fields">
            <textarea id="body" aria-label="이 방의 캐릭터 설명" rows="6"></textarea>
            <div id="extra"><label for="note">이 방의 추가 설명</label>
            <textarea id="note" rows="2"></textarea></div>
            <small id="count"></small>
        </div>`;
    const get=id=>root.getElementById(id);
    const body=get('body'),note=get('note'),scope=get('scope'),toggle=get('switch'),expand=get('expand');
    let original=false,timer,revision=0;
    function valid(){
        const active=target();
        return host.isConnected&&active?.chat===chat&&active.field===field;
    }
    function count(){
        const ticket=++revision;
        clearTimeout(timer);
        const value=[body.value,note.value].filter(Boolean).join('\n\n');
        get('count').textContent=value.length+'자';
        if(!ctx().getTokenCountAsync)return;
        timer=setTimeout(async()=>{
            try{
                const n=await ctx().getTokenCountAsync(value);
                if(ticket===revision&&host.isConnected)get('count').textContent=n+' 토큰';
            }catch{/* Keep the character count when the tokenizer is unavailable. */}
        },350);
    }
    function show(cardMode){
        original=cardMode;
        wrap.dataset.remoteDescription=original?'card':'room';
        get('fields').hidden=expand.hidden=original;
        toggle.textContent=original?'이 방으로':'원본 편집';
        scope.textContent=original?'카드 원본 · 공용':'이 방만 · 자동 저장';
        if(original)return;
        const edit=draft(false);
        const value=edit.values?.description??field.value;
        if(body.value!==value)body.value=value;
        if(note.value!==(edit.note||''))note.value=edit.note||'';
        get('extra').hidden=!note.value&&root.activeElement!==note;
        count();
    }
    toggle.onclick=()=>{
        if(!valid())return syncRoomEditor();
        show(!original);
        (original?field:body).focus();
    };
    expand.onclick=()=>{
        const large=body.classList.toggle('large');
        expand.textContent=large?'축소':'확대';
        expand.setAttribute('aria-pressed',String(large));
    };
    function write(e){
        e.stopPropagation();
        if(original||!valid())return syncRoomEditor();
        const edit=draft(false);
        const values={...edit.values};
        if(e.target===body){
            if(body.value===field.value)delete values.description;
            else values.description=body.value;
        }
        storeDraft(false,{...edit,values,note:note.value});
        count();
    }
    body.oninput=note.oninput=write;
    root.addEventListener('change',e=>e.stopPropagation());
    field.before(host);
    show(false);
    return {chat,field,host,show,dispose(){
        clearTimeout(timer);
        delete wrap.dataset.remoteDescription;
        host.remove();
    }};
}

export function syncRoomEditor(reset=false){
    if(!style)return;
    const next=target();
    if(!next)return detach();
    if(mounted?.host.isConnected&&mounted.chat===next.chat&&mounted.field===next.field){
        if(reset||next.field.parentElement.dataset.remoteDescription==='room')mounted.show(false);
        return;
    }
    detach();
    mounted=mount(next);
}
export function enableRoomEditor(){
    if(style)return;
    style=document.createElement('style');
    style.textContent=hostRules;
    document.head.append(style);
    const form=document.getElementById('form_create');
    if(form&&typeof MutationObserver==='function'){
        // The create-character page reuses the same form without opening an editor.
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
