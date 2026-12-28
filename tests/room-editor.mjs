import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './description-fixture.mjs';

for(const person of [false,true]){
    const type=person?'persona':'card';
    test(type+' keeps the pencil and versions together when switching editing modes',()=>{
        const {api,native,persona,opened,switchTo}=fixture();
        const field=person?persona:native;
        const row=field.tools;
        const [scope,counter,edit,versions]=row.children;
        assert.equal(row.children.length,4);
        assert.equal(counter.hidden,person);
        assert.equal(edit.type,'button');
        assert.equal(versions.type,'button');
        assert.equal(edit['aria-label'],'원본 편집');
        assert.equal(edit.find('fa-pencil').length,1);
        assert.equal(versions.find('fa-layer-group').length,1);
        assert.equal(versions['aria-label'],person?'페르소나 대체 설명 설정':'캐릭터 대체 설명 설정');
        edit.onclick();
        assert.equal(scope.textContent,'원본 편집 중');
        assert.equal(edit.find('fa-arrow-left').length,1);
        assert.equal(edit['aria-label'],'이 방의 설명으로 돌아가기');
        assert.equal(edit['aria-pressed'],'true');
        edit.onclick();
        api.syncRoomEditor();
        assert.equal(field.tools,row);
        assert.equal(edit['aria-pressed'],'false');
        assert.equal(edit.find('fa-pencil').length,1);
        versions.onclick();
        assert.deepEqual(opened,[person]);
        switchTo('two');
        assert.ok(!row.isConnected);
        versions.onclick();
        assert.deepEqual(opened,[person]);
        field.tools.children[3].onclick();
        assert.deepEqual(opened,[person,person]);
        api.disableRoomEditor();
        assert.ok(!field.tools.isConnected);
    });
    test(type+' native field follows the room and forks once across shared chats',async()=>{
        const {api,input,c,card,p,native,persona,switchTo,submitted}=fixture();
        const field=person?persona:native;
        const first=api.addVersion(person);
        api.selectVersion(person,first.id);
        input(field,'작은 정원');
        assert.equal(api.versionList(person).length,1);
        api.writeNote(person,'저녁');
        switchTo('two');
        assert.equal(field.value,person?'기본 소개':'카드 본문');
        api.selectVersion(person,first.id);
        assert.equal(field.value,'작은 정원');
        input(field,'온');input(field,'온실');input(field,'큰 온실');
        assert.equal(api.versionList(person).length,2);
        assert.notEqual(api.draft(person).versionId,first.id);
        assert.equal(api.effective(person).description,'큰 온실');
        assert.equal(api.current().edits[api.subject(person)].values.description,undefined);
        assert.equal(submitted(),'카드 본문');
        await api.flushVersions();
        switchTo('one');
        assert.equal(field.value,'작은 정원');
        assert.equal(api.effective(person).description,'작은 정원\n\n저녁');
        assert.equal(api.draft(person).versionId,first.id);
        switchTo('two');assert.equal(field.value,'큰 온실');
        assert.equal(p.persona_description,'기본 소개');assert.equal(card.description,'카드 본문');
        assert.deepEqual(p.persona_descriptions['guest.png'].connections,['preserved']);
        const list=person?p.persona_descriptions['guest.png'].remote_descriptions:card.data.extensions.alternate_fields.alt_descriptions;
        assert.deepEqual(list.map(e=>e.content),['작은 정원','큰 온실']);
        assert.deepEqual(c.extensionSettings.stRemote.versions,{});
        api.disableRoomEditor();assert.equal(native.value,'카드 본문');assert.equal(persona.value,'기본 소개');
    });
}
test('direct edits of base create a version and never enter the card form',async()=>{
    const {api,native,input,submitted}=fixture();
    input(native,'다른 본문');input(native,'');
    assert.equal(api.draft(false).values.description,'');
    assert.equal(api.versionList(false).length,1);
    assert.equal(submitted(),'카드 본문');
    native.value='카드 본문';api.syncRoomEditor(true,true);
    assert.equal(native.value,'');
    const toggle=native.tools.children[2];
    toggle.onclick();assert.equal(native.value,'카드 본문');
    input(native,'새 원본');assert.equal(submitted(),'새 원본');
    toggle.onclick();assert.equal(native.value,'');assert.equal(submitted(),'새 원본');
    api.disableRoomEditor();assert.equal(native.value,'새 원본');
    await api.flushVersions();
});
test('group, creation, wrong avatar and missing chat release the native field',()=>{
    for(const change of [f=>f.c.groupId='g',f=>f.form.mode='createcharacter',f=>f.avatar.value='other.png',
        f=>f.c.room='',f=>f.c.menuType='create']){
        const f=fixture();change(f);f.api.syncRoomEditor();
        assert.equal(f.wrap.dataset.remoteDescription,undefined);
        assert.equal(f.native.value,'카드 본문');assert.deepEqual(f.native.handlers,{});
    }
});
test('persona switch and prompt resolution keep the stored original and position',async()=>{
    const {api,input,persona,p,personas,c,gen}=fixture();
    input(persona,'여행자');api.writeNote(true,'점심');
    for(const position of [0,2,4]){
        p.persona_description_position=position;
        gen.start('normal',{},true);
        assert.equal(p.persona_description.trim(),'여행자\n\n점심');
        assert.equal(p.persona_descriptions['guest.png'].description,'기본 소개');
        assert.equal(JSON.parse(JSON.stringify(p)).persona_description,'기본 소개');
        gen.finish();assert.equal(p.persona_description,'기본 소개');
    }
    personas.user_avatar='other.png';p.persona_description='다른 소개';api.syncRoomEditor(true);
    assert.equal(persona.value,'다른 소개');input(persona,'방문자');
    personas.user_avatar='guest.png';p.persona_description='기본 소개';api.syncRoomEditor(true);
    assert.equal(persona.value,'여행자');
    assert.equal(c.characters[0].description,'카드 본문');
});

test('expanded editor follows the same fork rule and unregisters on disable',async()=>{
    const {api,expanded,native,persona,p,submitted,switchTo}=fixture();
    for(const [person,field] of [[false,native],[true,persona]]){
        switchTo('one');
        const entry=api.addVersion(person);
        api.selectVersion(person,entry.id);
        switchTo('two');api.selectVersion(person,entry.id);
        assert.equal(expanded(field,'모종'),true);
        assert.equal(expanded(field,'모종과 씨앗'),true);
        assert.equal(api.versionList(person).length,2);
        assert.equal(field.value,'모종과 씨앗');
        assert.equal(submitted(),'카드 본문');
        assert.equal(p.persona_descriptions['guest.png'].description,'기본 소개');
    }
    api.disableRoomEditor();
    assert.equal(expanded(persona,'늦은 입력'),false);
    await api.flushVersions();
});
