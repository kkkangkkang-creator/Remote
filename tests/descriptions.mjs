import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// Run the actual panel handlers with a small DOM and independent, in-memory rooms.
const source=readFileSync(new URL('../index.js',import.meta.url),'utf8');
const part=(from,to)=>source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from)));
const panel=new Function('document','Option','confirm','c',`
    const personaPicker=()=>{},avatar=()=>"test",main=document.main,ctx=()=>c,key=()=>c.room,subject=()=>c.id;
    const settings=()=>c,save=()=>{},card=()=>c,original=()=>c,draft=()=>c.edit;
    const readUI=(_,get)=>get(),effective=()=>c,externalVersions=()=>c.external;
    const fail=e=>{c.error=e.message;},status=()=>{};
    const storeDraft=(_,v)=>{c.edit=v;},syncRoomEditor=()=>{};
    const openDescriptions=({editor})=>{editor.guard();c.opened=true;};
    const icon=()=>document.createElement('span');
    function rerender(){releaseAlternates();main.replaceChildren();profilesPage(c.person);}
    ${part('const node=', 'function status(')}
    ${part('function button(', 'function searchable(')}
    ${part('function details(', 'function rerender(')}
    ${part('let altView;', '// Browser-only view state')}
    rerender();
    return ()=>altView.dismiss();
`);
class Element {
    constructor(tag){
        this.tag=tag;this.children=[];this.dataset={};this.scrollTop=0;
        this.classList={add:s=>this.className+=' '+s};
    }
    setAttribute(k,v){this[k]=v;}
    add(el){this.append(el);}
    append(el){el.remove();this.children.push(el);el.parent=this;}
    prepend(el){el.remove();this.children.unshift(el);el.parent=this;}
    replaceChildren(){for(const el of [...this.children])el.remove();}
    remove(){
        if(this.parent)this.parent.children.splice(this.parent.children.indexOf(this),1);
        this.parent=null;
    }
    get isConnected(){return this.tag==='main'||!!this.parent?.isConnected;}
    visible(){return this.hidden?[]:[this,...this.children.flatMap(el=>el.visible())];}
    querySelector(cls){return this.visible().find(el=>el.className===cls.slice(1));}
    closest(tag){return this.tag===tag?this:this.parent.closest(tag);}
    scrollIntoView(){}
    select(){}
    focus(){this.focused=true;}
}
async function fixture(person=true){
    const main=new Element('main');
    const c={person,room:'room',id:'card',description:'원본 본문',accept:true,
        versions:{card:{'"여름"':{description:'여름 본문'}}},
        edit:{name:'여름',values:{description:'여름 본문'},note:'방 메모'},
        external:[{source:'Alternate Fields',name:'가을',description:'가을 본문'}]};
    const escape=panel({main,createElement:t=>new Element(t)},class extends Element{},()=>c.accept,c);
    const find=(s,i=0)=>main.visible().filter(el=>el.tag==='button'&&el.textContent===s)[i];
    const click=(s,i)=>find(s,i).onclick();
    const field=s=>main.visible().find(el=>el['aria-label']===s);
    const fill=(s,v)=>{const el=field(s);el.value=v;el.oninput?.();};
    await click('대체 설명 목록');
    return {c,click,field,fill,escape,find,main};
}
test('saving a shared edit keeps the applied snapshot until explicitly applied',async()=>{
    const {c,click,fill,main,find}=await fixture();
    assert.equal(find('공용 버전 삭제'),undefined);
    await click('편집');
    fill('대체 설명 본문','수정 본문');
    await click('공용에만 저장');
    assert.equal(c.edit.values.description,'여름 본문');
    assert.equal(c.versions.card['"여름"'].description,'수정 본문');
    const active=main.visible().filter(e=>e.className==='alt-card active');
    assert.equal(active.length,1);
    assert.equal(active[0].querySelector('.alt-preview').textContent,'여름 본문');
    await click('이 방에 적용',1);
    assert.deepEqual(c.edit,{name:'여름',values:{description:'수정 본문'},note:'방 메모'});
    await click('원본 복원');
    assert.deepEqual(c.edit,{name:'',values:{},note:'방 메모'});
});
test('external copies preserve the original and validate duplicate names before saving',async()=>{
    const {c,click,fill,field}=await fixture();
    await click('복사해서 편집',1);
    assert.equal(field('대체 설명 본문').value,'가을 본문');
    fill('대체 설명 이름','여름');
    await click('저장 후 이 방에 적용');
    assert.match(c.error,/같은 이름/);
    fill('대체 설명 이름','겨울');
    fill('대체 설명 본문','겨울 본문');
    await click('저장 후 이 방에 적용');
    assert.equal(c.external[0].description,'가을 본문');
    assert.equal(c.edit.values.description,'겨울 본문');
    assert.equal(c.versions.card['"겨울"'].description,'겨울 본문');
});
test('cancel and Escape preserve unsaved parent text, focus and scroll position',async()=>{
    const {c,click,escape,field,fill,find,main}=await fixture();
    escape();
    fill('페르소나 설명','임시 본문');
    main.scrollTop=24;
    await click('대체 설명 목록');
    await click('새 버전');
    await click('현재 설명 가져오기');
    c.accept=false;
    escape();
    assert.equal(field('대체 설명 본문').value,'임시 본문');
    c.accept=true;
    await click('취소');
    assert.ok(find('새 버전').focused);
    escape();
    assert.equal(main.scrollTop,24);
    assert.ok(find('대체 설명 목록').focused);
    assert.equal(field('페르소나 설명').value,'임시 본문');
    assert.equal(c.edit.values.description,'여름 본문');
});
test('deletion requires confirmation and leaves the current room untouched',async()=>{
    const {c,click}=await fixture();
    await click('편집');
    c.accept=false;
    await click('공용 버전 삭제');
    assert.ok(c.versions.card['"여름"']);
    c.accept=true;
    await click('공용 버전 삭제');
    assert.deepEqual(c.versions.card,{});
    assert.equal(c.edit.values.description,'여름 본문');
});
test('a room change blocks both saving and applying',async()=>{
    const {c,click,fill}=await fixture();
    await click('편집');
    fill('대체 설명 이름','다른 이름');
    c.room='next';
    await click('저장 후 이 방에 적용');
    assert.match(c.error,/대상이 바뀌었어/);
    assert.deepEqual(Object.keys(c.versions.card),['"여름"']);
    assert.equal(c.edit.name,'여름');
});

test('a stale panel cannot overwrite a newer inline edit',async()=>{
    const {c,click}=await fixture(false);
    assert.ok(c.opened);
    c.edit={...c.edit,values:{description:'새 본문'}};
    await click('대체 설명 목록');
    assert.match(c.error,/기본 편집창/);
    assert.equal(c.edit.values.description,'새 본문');
});
