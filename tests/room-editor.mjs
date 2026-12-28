import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8')
    .replace(/^import .*;$/gm,'').replace(/^export /gm,'');
const create=new Function('document','SillyTavern','personas',source('state.js')+'\n'+source('room-editor.js')+
    '\nreturn {enableRoomEditor,disableRoomEditor,syncRoomEditor,draft,storeDraft,effective};');

function fixture(){
    const card={avatar:'garden.png',description:'카드 본문'};
    const context={characters:[card],characterId:0,extensionSettings:{},getCurrentChatId:()=>context.room,
        room:'one',menuType:'character_edit',saveSettingsDebounced(){}};
    const wrap={id:'descriptionWrapper',dataset:{}};
    const form={mode:'editcharacter',getAttribute:()=>form.mode};
    let active;
    const native={form,parentElement:wrap,value:card.description,before(el){active=el;el.isConnected=true;},focus(){}};
    const avatar={value:card.avatar};
    const ids={form_create:form,description_textarea:native,avatar_url_pole:avatar};
    const document={head:{append(){}},getElementById:id=>ids[id],createElement:()=>({
        remove(){this.isConnected=false;},
        attachShadow(){
            const entries={};
            return this.root={addEventListener(){},set innerHTML(html){
                for(const [,id] of html.matchAll(/ id="(\w+)"/g))entries[id]={value:'',focus(){}};
            },getElementById:id=>entries[id]};
        },
    })};
    const api=create(document,{getContext:()=>context},{user_avatar:'guest.png'});
    api.enableRoomEditor();
    const get=id=>active.root.getElementById(id);
    const input=(el,value)=>{el.value=value;el.oninput({target:el,stopPropagation(){}});};
    return {api,get,input,context,native,wrap,avatar,form};
}

test('each chat has its own editable description without mutating the card or native field',()=>{
    const {api,get,input,context,native}=fixture();
    const old=get('body');
    assert.equal(old.value,native.value);
    input(old,'작은 정원');
    context.room='two';
    api.syncRoomEditor(true);
    assert.equal(get('body').value,'카드 본문');
    input(get('body'),'온실');
    input(old,'지연 입력');
    assert.equal(api.effective(false).description,'온실');
    context.room='one';
    api.syncRoomEditor(true);
    assert.equal(get('body').value,'작은 정원');
    assert.equal(native.value,'카드 본문');
    assert.equal(context.characters[0].description,'카드 본문');
    assert.equal(api.draft(true).values.description,undefined);
});
test('Remote version changes, extra notes and restore stay synchronized',()=>{
    const {api,get,input,context}=fixture();
    api.storeDraft(false,{name:'식물원',values:{description:'봄',legacy:'보존'},note:'오후'});
    api.syncRoomEditor(true);
    assert.equal(get('body').value,'봄');
    assert.equal(get('note').value,'오후');
    input(get('body'),'여름');
    input(get('note'),'아침');
    assert.equal(api.effective(false).description,'여름\n\n아침');
    assert.equal(api.draft(false).values.legacy,'보존');
    assert.equal(api.draft(false).name,'식물원');
    assert.deepEqual(context.extensionSettings.stRemote.versions,{});
    input(get('body'),'');
    assert.equal(api.draft(false).values.description,'');
    input(get('body'),'카드 본문');
    assert.equal(Object.hasOwn(api.draft(false).values,'description'),false);
    api.storeDraft(false,{name:'',values:{},note:''});
    api.syncRoomEditor(true);
    assert.equal(get('body').value,'카드 본문');
    assert.ok(get('extra').hidden);
});
test('original mode is explicit, room changes and disable restore the right controls',()=>{
    const {api,get,input,context,wrap,native}=fixture();
    input(get('body'),'방 본문');
    get('switch').onclick();
    assert.equal(wrap.dataset.remoteDescription,'card');
    assert.ok(get('fields').hidden);
    native.value='새 원본';
    get('switch').onclick();
    assert.equal(get('body').value,'방 본문');
    get('switch').onclick();
    context.room='two';
    api.syncRoomEditor(true);
    assert.equal(wrap.dataset.remoteDescription,'room');
    assert.equal(get('body').value,'새 원본');
    api.disableRoomEditor();
    assert.equal(wrap.dataset.remoteDescription,undefined);
    assert.equal(native.value,'새 원본');
});
test('group chats, creation, a different editor and missing chat leave the native editor in place',()=>{
    for(const change of [f=>f.context.groupId='g',f=>f.form.mode='createcharacter',
        f=>f.avatar.value='other.png',f=>f.context.room='',f=>f.context.menuType='create']){
        const f=fixture(),body=f.get('body');
        change(f);
        f.input(body,'지연 입력');
        assert.equal(f.wrap.dataset.remoteDescription,undefined);
        assert.equal(f.native.value,'카드 본문');
        assert.equal(f.context.extensionSettings.stRemote,undefined);
    }
});
