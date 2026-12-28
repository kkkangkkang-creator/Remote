import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8')
    .replace(/^import .*;$/gm,'').replace(/^export /gm,'');
const create=new Function('document','SillyTavern','personas','confirm',
    ['state.js','room-editor.js','descriptions.js'].map(source).join('\n')+
    '\nreturn {enableRoomEditor,disableRoomEditor,syncRoomEditor,draft,storeDraft,effective,openDescriptions,closeDescriptions,descriptionsOpen};');

class Element{
    constructor(tag){
        this.tag=tag;this.dataset={};this.value='';this.children=[];this.listeners={};
        this.classList={toggle:()=>{}};
    }
    setAttribute(k,v){this[k]=v;}
    addEventListener(k,fn){this.listeners[k]=fn;}
    removeEventListener(k,fn){if(this.listeners[k]===fn)delete this.listeners[k];}
    append(...els){this.children.push(...els);}
    remove(){this.isConnected=false;}
    before(el){this.tools=el;el.isConnected=true;}
    after(el){this.extra=el;el.isConnected=true;}
    visible(){return this.hidden||this.isConnected===false?[]:[this,...this.children.flatMap(el=>el.visible())];}
    focus(){}
    select(){}
    scrollIntoView(){}
}
function fixture(){
    const card={avatar:'garden.png',name:'정원사',description:'카드 본문'};
    const context={characters:[card],characterId:0,extensionSettings:{},getCurrentChatId:()=>context.room,
        room:'one',menuType:'character_edit',saveSettingsDebounced(){},POPUP_TYPE:{TEXT:1},accept:true};
    context.Popup=class{
        constructor(root){context.root=root;context.popup=this;}
        show(){return new Promise(resolve=>this.done=resolve);}
        completeCancelled(){this.done();}
    };
    const wrap={id:'descriptionWrapper',dataset:{}};
    const form=new Element('form');
    form.mode='editcharacter';form.getAttribute=()=>form.mode;
    const native=Object.assign(new Element('textarea'),{form,parentElement:wrap,value:card.description,name:'description'});
    const avatar={value:card.avatar};
    const ids={form_create:form,description_textarea:native,avatar_url_pole:avatar};
    const document={head:new Element('head'),getElementById:id=>ids[id],createElement:t=>new Element(t)};
    const api=create(document,{getContext:()=>context},{user_avatar:'guest.png'},()=>context.accept);
    api.enableRoomEditor();
    const input=(el,value)=>{
        el.value=value;
        const fn=el.listeners.input||el.oninput;
        fn?.({target:el,stopImmediatePropagation(){}});
    };
    function submitted(){
        const formData=new FormData();
        formData.set('avatar_url',avatar.value);
        formData.set('description',native.value);
        form.listeners.formdata?.({formData});
        return formData.get('description');
    }
    const find=(tag,label,i=0)=>context.root.visible().filter(el=>el.tag===tag&&(!label||el.textContent===label))[i];
    const click=(label,i)=>find('button',label,i).onclick();
    return {api,input,context,native,wrap,avatar,form,submitted,find,click};
}

test('real field follows chats, but the character form and card retain the original',()=>{
    const {api,input,context,native,submitted}=fixture();
    assert.equal(native.value,'카드 본문');
    input(native,'작은 정원');
    assert.equal(submitted(),'카드 본문');
    context.room='two';api.syncRoomEditor(true);
    assert.equal(native.value,'카드 본문');
    input(native,'온실');
    assert.equal(api.effective(false).description,'온실');
    context.room='one';api.syncRoomEditor(true);
    assert.equal(native.value,'작은 정원');
    assert.equal(submitted(),'카드 본문');
    assert.equal(context.characters[0].description,'카드 본문');
    assert.equal(api.draft(true).values.description,undefined);
    api.disableRoomEditor();
    assert.equal(native.value,'카드 본문');
    assert.deepEqual(native.listeners,{});
});
test('Remote version changes, extra notes and restore stay synchronized',()=>{
    const {api,input,context,native}=fixture();
    api.storeDraft(false,{name:'식물원',values:{description:'봄',legacy:'보존'},note:'오후'});
    api.syncRoomEditor(true);
    assert.equal(native.value,'봄');
    const note=native.extra.children[0];
    assert.equal(note.value,'오후');
    input(native,'여름');
    input(note,'아침');
    assert.equal(api.effective(false).description,'여름\n\n아침');
    assert.equal(api.draft(false).values.legacy,'보존');
    assert.equal(api.draft(false).name,'식물원');
    assert.deepEqual(context.extensionSettings.stRemote.versions,{});
    input(native,'');
    assert.equal(api.draft(false).values.description,'');
    input(native,'카드 본문');
    assert.equal(Object.hasOwn(api.draft(false).values,'description'),false);
    api.storeDraft(false,{name:'',values:{},note:''});
    api.syncRoomEditor(true);
    assert.equal(native.value,'카드 본문');
    assert.ok(native.extra.hidden);
});
test('explicit original editing, repeated opens and disable restore the right value',()=>{
    const {api,input,context,wrap,native,submitted}=fixture();
    input(native,'방 본문');
    native.value='카드 본문';
    api.syncRoomEditor(true,true);
    assert.equal(native.value,'방 본문');
    api.syncRoomEditor(true,true);
    assert.equal(submitted(),'카드 본문');
    const toggle=native.tools.children[2];
    toggle.onclick();
    assert.equal(wrap.dataset.remoteDescription,'card');
    assert.equal(native.value,'카드 본문');
    input(native,'새 원본');
    assert.equal(submitted(),'새 원본');
    toggle.onclick();
    assert.equal(native.value,'방 본문');
    assert.equal(submitted(),'새 원본');
    context.room='two';api.syncRoomEditor(true);
    assert.equal(wrap.dataset.remoteDescription,'room');
    assert.equal(native.value,'새 원본');
    api.disableRoomEditor();
    assert.equal(wrap.dataset.remoteDescription,undefined);
    assert.equal(native.value,'새 원본');
});
test('group, creation, wrong avatar and missing chat do not accept room writes',()=>{
    for(const change of [f=>f.context.groupId='g',f=>f.form.mode='createcharacter',
        f=>f.avatar.value='other.png',f=>f.context.room='',f=>f.context.menuType='create']){
        const f=fixture();
        change(f);f.api.syncRoomEditor();
        assert.equal(f.wrap.dataset.remoteDescription,undefined);
        assert.equal(f.native.value,'카드 본문');
        assert.equal(f.context.extensionSettings.stRemote,undefined);
    }
});
test('first snapshot, duplicate, inline auto-save, Use without closing and restore',async()=>{
    const {api,context,native,click,input,find,submitted}=fixture();
    const opened=api.openDescriptions({});
    assert.equal(find('textarea').value,'카드 본문');
    click('＋ 새로 추가');
    const text=find('textarea',null,1);
    assert.equal(text.value,'카드 본문');
    input(find('input',null,1),'가을');
    input(text,'가을 풍경');
    assert.equal(native.value,'카드 본문');
    click('사용');
    assert.equal(native.value,'가을 풍경');
    assert.equal(submitted(),'카드 본문');
    assert.ok(api.descriptionsOpen());
    input(text,'가을 하늘');
    assert.equal(native.value,'가을 풍경');
    assert.ok(find('button','현재 내용 저장'));
    context.accept=false;
    click('사용',1);
    assert.equal(native.value,'가을 풍경');
    context.accept=true;
    click('현재 내용 저장');
    assert.equal(find('textarea',null,2).value,'가을 풍경');
    click('사용',1);
    assert.equal(native.value,'가을 하늘');
    click('원본 사용');
    assert.equal(native.value,'카드 본문');
    context.popup.completeCancelled();await opened;
    assert.ok(!api.descriptionsOpen());
    const next=api.openDescriptions({});
    assert.equal(find('textarea',null,1).value,'가을 하늘');
    click('삭제',1);
    assert.equal(native.value,'카드 본문');
    api.closeDescriptions();await next;
});
test('popup respects stale chat, duplicate names and existing notes',async()=>{
    const {api,context,native,click,input,find}=fixture();
    api.storeDraft(false,{name:'',values:{description:'봄'},note:'안개'});
    api.syncRoomEditor(true);
    const opened=api.openDescriptions({});
    click('＋ 새로 추가');
    const title=find('input',null,1);
    input(title,'설명 1');title.onblur();
    assert.equal(title.value,'설명 2');
    input(find('textarea',null,1),'여름');
    click('사용');
    assert.equal(api.effective(false).description,'여름\n\n안개');
    const late=find('button','사용');
    context.room='three';api.syncRoomEditor(true);
    late.onclick();
    assert.equal(native.value,'카드 본문');
    api.closeDescriptions();await opened;
});

test('existing external versions can be used or copied without modifying their source',async()=>{
    const {api,context,native,click,input,find,submitted}=fixture();
    const external={title:'외부 버전',content:'기존 설명'};
    context.characters[0].data={extensions:{alternate_fields:{alt_descriptions:[external]}}};
    const opened=api.openDescriptions({});
    assert.equal(find('textarea',null,1).readOnly,true);
    click('사용');
    assert.equal(native.value,'기존 설명');
    assert.equal(submitted(),'카드 본문');
    click('복사');
    input(find('textarea',null,2),'복사본 편집');
    assert.equal(external.content,'기존 설명');
    assert.equal(native.value,'기존 설명');
    api.closeDescriptions();await opened;
});
