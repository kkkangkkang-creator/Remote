import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './description-fixture.mjs';

for(const person of [false,true]){
    test((person?'persona':'card')+' shows compact rows and expands exactly one editable body',async()=>{
        const {api,input,panel,switchTo}=fixture();
        const first=api.addVersion(person);
        api.selectVersion(person,first.id);
        switchTo('two');api.selectVersion(person,first.id);
        const page=panel(person);
        assert.equal(page.find('rd-editor').length,0);
        const row=page.find('rd-line')[1];
        assert.deepEqual(row.children.map(e=>e.className),['rd-toggle','rd-use','rd-remove']);
        row.children[0].onclick();
        const field=page.find('rd-editor')[0].children[1];
        input(field,'숲');input(field,'숲길');
        assert.equal(page.find('rd-line').length,3);
        assert.equal(page.find('rd-editor').length,1);
        assert.equal(api.versionList(person).length,2);
        assert.equal(api.draft(person).values.description,'숲길');
        const name=page.find('rd-editor')[0].children[0];
        name.value='긴 이름'.repeat(20);name.onchange();
        assert.equal(api.draft(person).name,name.value);
        page.find('rd-toggle')[1].onclick();
        assert.equal(page.find('rd-editor').length,1);
        page.find('rd-toggle')[1].onclick();
        assert.equal(page.find('rd-editor').length,0);
        page.find('rd-add')[0].onclick();
        assert.equal(page.find('rd-editor')[0].children[1].value,'숲길');
        assert.equal(api.versionList(person).length,3);
        assert.ok(page.collapse());
        page.dispose();await api.flushVersions();
        switchTo('one');assert.equal(api.draft(person).versionId,first.id);
        assert.notEqual(api.draft(person).values.description,'숲길');
    });
}
test('existing Alternate Fields and legacy arrays are editable, with scoped deletion',async()=>{
    const {api,card,panel,c,input,writes}=fixture();
    const ext=card.data.extensions;
    ext.alternate_fields={alt_descriptions:[{title:'가을',content:'단풍',tag:7}],alt_scenarios:['마을']};
    ext.alternate_descriptions=['옛 설명'];
    const page=panel(false);
    page.find('rd-use')[1].onclick();
    assert.equal(api.draft(false).values.description,'단풍');
    page.find('rd-toggle')[1].onclick();
    input(page.find('rd-editor')[0].children[1],'낙엽');
    await api.flushVersions();
    assert.equal(ext.alternate_fields.alt_descriptions[0].content,'낙엽');
    assert.equal(ext.alternate_fields.alt_descriptions[0].tag,7);
    c.accept=false;page.find('rd-remove')[1].onclick();
    assert.equal(api.versionList(false).length,2);
    c.accept=true;page.find('rd-remove')[1].onclick();
    await api.flushVersions();
    assert.deepEqual(ext.alternate_fields.alt_descriptions,[]);
    assert.deepEqual(ext.alternate_fields.alt_scenarios,['마을']);
    assert.equal(api.draft(false).values.description,'낙엽');
    api.removeVersion(false,api.versionList(false)[0].id);
    await api.flushVersions();
    assert.deepEqual(ext.alternate_descriptions,[]);
    assert.equal(writes.at(-1).key,'alternate_descriptions');
    page.dispose();panel(false);
    assert.equal(api.versionList(false).length,0);
});
test('TopSlideBar and old Remote versions remain available and deletable',()=>{
    const {api,c}=fixture();
    c.extensionSettings.topSlideBar={personaVariants:{'guest.png':[{name:'여름',text:'햇살'}]}};
    api.settings().versions[api.subject(true)]={'"봄"':{description:'벚꽃'}};
    const [top,local]=api.versionList(true);
    api.selectVersion(true,top.id);
    api.removeVersion(true,local.id);api.removeVersion(true,top.id);
    assert.deepEqual(api.versionList(true),[]);
    assert.equal(api.effective(true).description,'햇살');
});
test('old snapshots fork only when both name and body match, stale panel cannot change another chat',async()=>{
    const {api,c,card,panel,switchTo}=fixture();
    card.data.extensions.alternate_fields={alt_descriptions:[{title:'봄',content:'정원'}]};
    const k=api.subject(false);
    for(const room of ['one','two','three']){
        c.room=room;api.room().edits={[k]:{name:'봄',values:{description:room==='three'?'다른 글':'정원'},note:''}};
    }
    switchTo('one');const page=panel(false);
    api.writeBody(false,'화단');
    const late=page.find('rd-remove')[1];
    switchTo('two');late.onclick();assert.equal(api.effective(false).description,'정원');
    switchTo('three');assert.equal(api.effective(false).description,'다른 글');
    await api.flushVersions();assert.equal(api.versionList(false).length,2);
});
test('in-flight card edits are serialized and stay with their target',async()=>{
    const {api,card,c,writes}=fixture();
    let release;
    c.pause=()=>new Promise(resolve=>{release=resolve;c.pause=null;});
    const first=api.addVersion(false);
    api.editVersion(false,first.id,{description:'다음 내용'});
    c.characters.push({avatar:'river.png',data:{extensions:{}}});
    c.characterId=1;
    release();await api.flushVersions();
    assert.equal(writes.length,2);
    assert.equal(card.data.extensions.alternate_fields.alt_descriptions[0].content,'다음 내용');
    assert.deepEqual(c.characters[1].data.extensions,{});
});
test('failure reports unsaved edits and permits retry',async()=>{
    const {api,card,c}=fixture();c.fail=true;
    api.addVersion(false);await api.flushVersions();
    assert.equal(api.cardSaveState(),'error');
    assert.equal(card.data.extensions.alternate_fields,undefined);
    c.fail=false;await api.flushVersions();
    assert.equal(api.cardSaveState(),'');
    assert.equal(card.data.extensions.alternate_fields.alt_descriptions.length,1);
});
test('a legacy Remote record is retained until the replacement card write succeeds',async()=>{
    const {api,c,card}=fixture();
    const old=api.settings().versions[api.subject(false)]={'"보관본"':{description:'기존 원고'}};
    api.selectVersion(false,api.versionList(false)[0].id);
    c.fail=true;
    api.writeBody(false,'수정한 원고');
    await api.flushVersions();
    assert.equal(old['"보관본"'].description,'기존 원고');
    c.fail=false;await api.flushVersions();
    assert.deepEqual(old,{});
    assert.equal(card.data.extensions.alternate_fields.alt_descriptions[0].content,'수정한 원고');
    assert.equal(api.effective(false).description,'수정한 원고');
});
test('deleting one legacy entry keeps the remaining links stable after a reload',async()=>{
    const {api,card}=fixture();
    card.data.extensions.alternate_descriptions=['꽃','나무'];
    const [a,b]=api.versionList(false);
    api.selectVersion(false,b.id);
    api.removeVersion(false,a.id);await api.flushVersions();
    assert.equal(api.effective(false).description,'나무');
    assert.equal(api.draft(false).versionId,b.id);
});
test('generation reads the linked character version and restores the original afterwards',async()=>{
    const {api,gen,c,card}=fixture();
    api.writeBody(false,'온실');api.writeNote(false,'아침');
    await api.flushVersions();
    gen.start('normal',{},true);
    assert.equal(c.characters[0].description,'온실\n\n아침');
    assert.equal(card.description,'카드 본문');
    gen.promptReady({},true);
    assert.equal(c.characters[0],card);
});

// Mirror ST's Generate order. Only real sends run interceptors, and the
// Chat Completion persona marker and preset macros read the fields afterwards.
test('real sends keep both room versions through late persona and macro reads',async()=>{
    const {api,c,gen,p,card,submitted,switchTo}=fixture();
    api.writeBody(false,'정원 관리인');api.writeNote(false,'오전 근무');
    api.writeBody(true,'조경사');api.writeNote(true,'새 모자');
    await api.flushVersions();
    const character='정원 관리인\n\n오전 근무',persona='조경사\n\n새 모자';
    for(const type of ['normal','swipe','regenerate','continue']){
        try{
            gen.start(type,{},false);
            const early=c.characters[0].description.trim();
            gen.capturePrompt([]);
            const prompt=[early,p.persona_description,c.characters[0].description.trim(),p.persona_description.trim()];
            assert.deepEqual(prompt,[character,persona,character,persona]);
            assert.equal(c.characters[0].data.description,character);
            assert.equal(JSON.parse(JSON.stringify({power_user:p})).power_user.persona_description,'기본 소개');
            assert.equal(submitted(),'카드 본문');
            gen.promptReady({prompt},false);
            assert.equal(c.characters[0],card);
            assert.equal(p.persona_description,'기본 소개');
            assert.ok(!Object.hasOwn(p,'toJSON'));
        }finally{gen.reset();}
    }
    switchTo('two');
    gen.start('normal',{},false);
    gen.capturePrompt([]);
    assert.equal(c.characters[0],card);
    assert.equal(p.persona_description,'기본 소개');
    gen.promptReady({},false);
});
test('token preview inside a real send cannot release the active descriptions',async()=>{
    const {api,c,gen,p,card}=fixture();
    api.writeBody(false,'유리 온실');api.writeBody(true,'');
    await api.flushVersions();
    try{
        gen.start('normal',{},false);
        gen.capturePrompt([]);
        gen.start('normal',{},true);
        gen.promptReady({},true);
        assert.equal(c.characters[0].description,'유리 온실');
        assert.equal(p.persona_description,'');
        assert.equal(JSON.parse(JSON.stringify(p)).persona_description,'기본 소개');
    }finally{gen.reset();}
    assert.equal(c.characters[0],card);
    assert.equal(p.persona_description,'기본 소개');
});
test('aborting preserves a newer persona, chat selection and pending card writes',async()=>{
    const {api,c,gen,p,card,personas}=fixture();
    card.chat='one';card.json_data='{}';
    api.writeBody(false,'겨울 정원');api.writeBody(true,'관리자');
    await api.flushVersions();
    gen.start('normal',{},false);
    gen.capturePrompt([]);
    c.characters[0].chat='two';
    c.characters[0].json_data='{"updated":true}';
    personas.user_avatar='other.png';
    p.persona_description='새 방문자';
    gen.reset();
    assert.equal(c.characters[0],card);
    assert.equal(card.chat,'two');
    assert.equal(card.json_data,'{"updated":true}');
    assert.equal(p.persona_description,'새 방문자');
    assert.ok(!Object.hasOwn(p,'toJSON'));
});
