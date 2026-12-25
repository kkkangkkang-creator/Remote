import {isGenerating} from '../../../../script.js';
import {promptManager} from '../../../openai.js';
import {getSortedEntries} from '../../../world-info.js';
import {ctx,settings,current,room,key,owner,copy,save,avatar,card,profile,profiles,model,models,preset,presetId,
    order,switches,setSwitches,snapshot,remember,restore,choose,personaNames,fields,original,subject,draft,storeDraft,effective} from './state.js';
import * as gen from './generation.js';

const tabs=['홈','모델','프리셋','페르소나','캐릭터','월드인포','QR','기록','설정'];
let host,root,bar,fab,panel,main,foot,fold,tab=0,view='이번 응답',revision=0,epoch=0,queue=Promise.resolve(),busy=0;
const listeners=[];
const node=(tag,parent,txt='',cls='')=>{
    const el=document.createElement(tag);
    el.className=cls;
    if(txt!==undefined) el.textContent=txt;
    parent?.append(el);
    return el;
};
const row=p=>node('div',p,'','row');
const flex=(p,t)=>node('div',p,t,'grow');
const hint=(p,t)=>node('p',p,t);
const box=(title,parent=main)=>{
    const p=node('section',parent);
    if(title) node('h3',p,title);
    return p;
};
function status(text,error=false){
    if(!foot) return;
    foot.className=error?'error':'';
    foot.textContent=text;
}
// Keep the last failure in memory. Never include user content in copied diagnostics.
let lastError='없음',lastInput='없음',barButtons=[];
function record(stage,e){
    const type=e instanceof TypeError?'TypeError':e instanceof ReferenceError?'ReferenceError':'Error';
    lastError=stage+' · '+type;
}
function readUI(stage,read,fallback=''){
    try{return read()??fallback;}
    catch(e){record(stage,e);return fallback;}
}
function fail(e){
    record(tabs[tab]+' 조작',e);
    console.warn('[Remote]',e);
    const message=e?.message||'작업을 완료하지 못했어.';
    status(message,true);
    if(panel?.hidden||!foot)globalThis.toastr?.warning(message,'Remote');
}
function diagnostics(parent){
    const d=node('details',parent);
    node('summary',d,'리모컨 진단');
    const report=node('pre',d);
    function update(){
        const c=readUI('연동',ctx,{});
        const available=fn=>typeof fn==='function'?'있음':'없음';
        const rect=panel.getBoundingClientRect();
        report.textContent=[
            'Remote 0.2.1', '최근 입력 · '+lastInput,
            '패널 · '+tabs[tab]+' '+Math.round(rect.width)+'×'+Math.round(rect.height),
            '플로팅 · '+(fab.hidden?'숨김':'표시'),
            '채팅 조회 · '+available(c.getCurrentChatId),
            '모델 조회 · '+available(c.getChatCompletionModel),
            '프리셋 조회 · '+available(c.getPresetManager),
            'QR · '+available(globalThis.quickReplyApi?.listChatSets),
            '최근 오류 · '+lastError,
        ].join('\n');
    }
    d.ontoggle=()=>{if(d.isConnected&&d.open)update();};
    button(d,'진단 결과 복사',async()=>{
        update();
        try{await navigator.clipboard.writeText(report.textContent);status('진단 결과를 복사했어.');}
        catch{status('복사가 제한돼 있어. 위 내용을 직접 선택해 줘.',true);}
    });
}
function button(p,t,fn,cls=''){
    const b=node('button',p,t,cls);
    b.type='button';
    b.onclick=async()=>{
        if(!b.isConnected) return;
        try{await fn(b);}catch(e){fail(e);}
    };
    return b;
}
function input(p,label,value='',area=false){
    if(label)node('label',p,label);
    const e=node(area?'textarea':'input',p);
    e.value=value;
    return e;
}
function select(p,label,values,current,onchange){
    if(label)node('label',p,label);
    const s=node('select',p);
    for(const v of values){
        const [id,title]=Array.isArray(v)?v:[v,v];
        s.add(new Option(title,id,false,id===current));
    }
    s.onchange=async()=>{try{await onchange(s.value);}catch(e){fail(e);}};
    return s;
}
function searchable(p,placeholder){
    const q=input(p);
    q.placeholder=placeholder;
    const list=node('div',p);
    list.style.marginTop='9px';
    q.oninput=()=>{for(const item of list.children)item.hidden=!(item.dataset.search||item.textContent).toLowerCase().includes(q.value.trim().toLowerCase());};
    return list;
}
function details(p,label,text){
    const d=node('details',p);
    node('summary',d,label);
    node('pre',d,text);
}
function rerender(message){
    if(!host || panel.hidden || !main)return;
    const y=main.scrollTop;
    draw();
    main.scrollTop=y;
    if(message && foot.className!=='error')status(message);
}
function open(i,source='패널'){
    lastInput=source+' · '+tabs[i];
    tab=i;
    panel.hidden=false;
    draw();
    main.scrollTop=0;
}
function close(){
    panel.hidden=true; revision++;
    panel.replaceChildren(); main=foot=null;
    refreshBar();
}
let sessionBase, managed=false;
function signature(){ return JSON.stringify([ctx().mainApi,ctx().chatCompletionSettings?.chat_completion_source,model()]); }
function favorite(line,kind,id,label){
    const s=settings(), key=JSON.stringify([kind,id]), pinned=s.pins?.[key];
    button(line,pinned?'★':'☆',()=>{
        if(pinned)delete s.pins[key];
        else (s.pins??={})[key]=label;
        save();rerender();
    },'star').title='홈에 고정';
}
function savedPair(id){
    const pair=readUI('저장 항목',()=>JSON.parse(id));
    return Array.isArray(pair)&&pair.length===2?pair:[];
}
function shortcuts(p){
    let currentOrder,overrides;
    for(const [key,label] of Object.entries(settings().pins||{})){
        const [kind,id]=savedPair(key);
        if(!['toggle','model','avatar','preset'].includes(kind))continue;
        if(kind==='toggle'){
            currentOrder??=new Map(order().map(e=>[e.identifier,e.enabled]));
            overrides??=switches();
            const [group,k]=id;
            if(group!==presetId()||!currentOrder.has(k))continue;
            const line=row(p),on=overrides[k]??currentOrder.get(k);
            favorite(line,kind,id,label);
            flex(line,label);
            button(line,on?'ON':'OFF',()=>{setSwitches({...overrides,[k]:!on});rerender();},on?'on':'');
        } else {
            if(kind==='model' && id[0]!==ctx().chatCompletionSettings?.chat_completion_source)continue;
            const line=row(p);
            favorite(line,kind,id,label);
            button(line,({model:'모델',avatar:'페르소나',preset:'프리셋'})[kind]+' · '+label,
                ()=>change(kind,kind==='model'?id[1]:id),'grow item');
        }
    }
}

const title=()=>ctx().getCurrentChatId()||'채팅을 선택해 주세요';
function buildBar(){
    barButtons=tabs.map((label,i)=>{
        const b=button(bar,'',()=>open(i,'탑바'));
        b.setAttribute('aria-label',label);
        return b;
    });
    button(bar,'⌃',()=>{settings().fold=true;refreshBar();save();}).setAttribute('aria-label','접기');
}
function refreshBar(){
    if(!host)return;
    const s=settings();
    const top=Number.isFinite(s.top)?Math.max(0,Math.min(s.top,150)):44;
    host.style.setProperty('--top',top+'px');
    fab.hidden=s.mode==='bar';
    fab.style.width=fab.style.height=s.size+'px';
    const folded=!!s.fold;
    bar.hidden=s.mode==='float'||folded;
    fold.hidden=s.mode==='float'||!folded;
    if(bar.hidden)return;
    const display=(id,name)=>s.aliases?.[JSON.stringify([id,name])]||name;
    const items=['☰',display(1,readUI('모델',model))||'모델',display(2,readUI('프리셋',preset))||'프리셋',
        readUI('페르소나',()=>ctx().name1)||'페르소나','캐릭터','책 '+readUI('월드인포',()=>gen.lastActive().length,0),'QR','기록','⚙'];
    barButtons.forEach((b,i)=>{
        const hidden=i!==0 && Array.isArray(s.hide) && s.hide.includes(i);
        if(b.hidden!==hidden)b.hidden=hidden;
        const label=String(items[i]);
        if(b.textContent!==label){
            b.textContent=label;
            b.title=tabs[i]+' · '+label;
        }
        b.classList.toggle('on',!panel.hidden&&i===tab);
    });
}
function enqueue(work) {
    const run=epoch,id=key();
    const valid=()=>run===epoch && key()===id && !!host;
    busy++;
    queue=queue.then(async()=>{
        if(!valid())return;
        status('설정 적용 중…');
        try {await work(valid);}
        catch(e){if(valid())fail(e);}
    }).finally(()=>{busy--;refreshBar();});
    return queue;
}
function change(field,value) {
    if(isGenerating()) throw Error('응답 생성이 끝난 뒤 변경해 주세요.');
    return enqueue(async valid=>{
        sessionBase??=snapshot();
        await choose(field,value);
        if(valid() && field==='model'){
            const linked=settings().links?.[signature()];
            if(linked && linked!==preset()){
                await choose('preset',linked);
                if(valid() && model()!==value)await choose('model',value);
            }
        }
        if(valid()){
            if(!current()?.manual){managed=true;remember();}
            if(!panel.hidden)rerender('이 채팅에 적용했어요.');
        }
    });
}
function switchRoom(){
    epoch++;
    gen.reset();
    if(!host)return;
    close();
    if(!readUI('채팅 조회',key))return;
    const s=settings(),r=current();
    if(r?.manual){managed=false;return;}
    const target=r?.setup || s.defaultSetup || (managed?sessionBase:null);
    managed=!!r?.setup;
    if(!target)return;
    if(!sessionBase){
        sessionBase=readUI('복원 전 설정',snapshot,null);
        if(!sessionBase)return;
    }
    const desired={...target};
    if(!r?.setup)desired.avatar=ctx().chatMetadata?.persona||target.avatar;
    for(const field of s.ignore||[])delete desired[field];
    if(s.ignore?.includes('profile'))delete desired.api;
    enqueue(async valid=>{
        await restore(desired,valid);
        if(valid()&&!panel.hidden)rerender('설정을 불러왔어요.');
    });
}
function home(){
    const p=box('이 채팅의 설정');
    const connection=readUI('연결',profile);
    for(const [i,t] of [
        [1,(!connection||connection==='<None>'?'기본 연결':connection)+' · '+(readUI('모델',model)||'모델')],
        [2,readUI('프리셋',()=>preset()+' · 토글 '+Object.keys(switches()).length+'개 지정','프리셋 확인 필요')],
        [3,ctx().name1+' · '+(draft(true).name||'기본')],[4,draft(false).name||card()?.name||'기본'],
        [5,'활성 '+(gen.lastActive().length||0)+' · 수정 '+Object.keys(room().entries||{}).length+' · 추가 '+(room().added?.length||0)],
        [6,readUI('QR',()=>globalThis.quickReplyApi?.listChatSets?.().join(', '))||'세트 관리']]){
        const line=row(p);
        button(line,tabs[i]+'　 '+t,()=>open(i),'grow item');
    }
    const actions=node('div',p,'','wrap');
    button(actions,'현재 조합 기억',()=>{room().manual=false;managed=true;remember();save();rerender('저장했어요.');},'primary');
    button(actions,room().manual?'자동 복원 꺼짐':'자동 복원 켜짐',()=>{room().manual=!room().manual;managed=!room().manual;if(managed)remember();save();rerender();},room().manual?'':'on');
    hint(p,'리모컨에서 전환한 연결·모델·프리셋·페르소나를 기억해요. 실리태번에서 직접 변경한 조합은 여기서 저장하세요.');
    const fav=box('즐겨찾기');
    try{shortcuts(fav);}catch(e){record('즐겨찾기',e);hint(fav,'일부 즐겨찾기를 불러오지 못했어.');}
    if(settings().stars.length){
        try{qrList(fav,true);}catch(e){record('QR',e);hint(fav,'QR을 불러오지 못했어.');}
    }
    if(!settings().stars.length&&!Object.keys(settings().pins||{}).length)hint(fav,'모델 · 프리셋 · 토글 · 페르소나 · QR에서 ☆을 눌러 고정해 보세요.');
    const sets=box('플레이 세트');
    const name=input(sets,null);
    name.placeholder='새 세트 이름';
    button(sets,'현재 방 설정을 세트로 저장',()=>{
        const label=name.value.trim();
        if(!label)throw Error('이름을 입력해 주세요.');
        const id=JSON.stringify([owner(),label]);
        if(settings().sets[id]&&!confirm('같은 이름의 세트를 덮어쓸까요?'))return;
        settings().sets[id]=bundle();
        save();rerender('세트를 저장했어요.');
    });
    const who=owner(),here=key();
    for(const [id,data] of Object.entries(settings().sets)){
        const [person,label]=savedPair(id);
        if(person!==who)continue;
        const line=row(sets);
        button(line,label,()=>importRoom(data),'grow item');
        button(line,'삭제',()=>{if(confirm('세트를 지울까요?')){delete settings().sets[id];save();rerender();}},'warn');
    }
    const others=[];
    for(const id of Object.keys(settings().rooms)){
        if(id===here)continue;
        const [person,label]=savedPair(id);
        if(person===who)others.push([id,label]);
    }
    if(others.length)select(sets,'같은 캐릭터의 다른 방에서 가져오기',[['','채팅 선택'],...others],'',k=>{if(k)importRoom(settings().rooms[k]);});
    hint(sets,'연결 조합과 토글, 프로필, 월드인포 변경분을 복사해요. QR 세트는 플레이 세트에만 포함돼요.');
}
function bundle(){
    const {last,manual,...rest}=room();
    return copy({...rest,setup:snapshot(),qr:globalThis.quickReplyApi?.listChatSets()});
}
function importRoom(data){
    if(isGenerating())throw Error('응답 생성이 끝난 뒤 시도해 주세요.');
    if(!confirm('이 방의 리모컨 설정을 교체할까요? 채팅 내용은 유지돼요.'))return;
    const {qr,last,manual,...next}=copy(data);
    const api=globalThis.quickReplyApi;
    sessionBase??=snapshot(); managed=true;
    settings().rooms[key()]={...next,last:room().last};
    save();
    if(qr&&api){
        for(const n of api.listChatSets())if(!qr.includes(n))api.removeChatSet(n);
        for(const n of qr)if(api.listSets().includes(n)&&!api.listChatSets().includes(n))api.addChatSet(n);
    }
    return enqueue(async valid=>{await restore(next.setup||settings().defaultSetup,valid);if(valid())rerender('불러왔어요.');});
}
function connections(){
    const p=box('연결 프로필');
    select(p,null,[['<None>','연결 프로필 없음'],...profiles().map(v=>v.name)],profile(),v=>change('profile',v));
    const m=box('모델');
    const line=row(m);
    const field=input(line,null,model());
    button(line,'적용',()=>change('model',field.value.trim()),'primary');
    const list=searchable(m,'모델 검색');
    const selected=model(),src=ctx().chatCompletionSettings?.chat_completion_source;
    for(const name of new Set(models())){
        const line=row(list);
        favorite(line,'model',[src,name],name);
        button(line,name,()=>change('model',name),'grow item '+(name===selected?'on':''));
    }
    const group=box('모델과 프리셋 연결'),id=signature(),s=settings();
    select(group,selected,[['','자동 전환 안 함'],...readUI('프리셋 목록',()=>ctx().getPresetManager()?.getAllPresets(),[])],s.links?.[id]||'',v=>{
        (s.links??={})[id]=v;save();status('모델 연결을 저장했어요.');
    });
    hint(group,'리모컨에서 이 모델을 직접 선택할 때 적용해요. 방에 저장해 둔 조합이 우선이에요.');
    if(!list.children.length)hint(m,'사용 중인 API가 모델 목록을 제공하지 않으면 직접 입력하세요.');
}
function prompts(){
    const p=box('프리셋');
    const choice=row(p);
    select(choice,null,ctx().getPresetManager()?.getAllPresets()||[],preset(),v=>change('preset',v));
    if(preset())favorite(choice,'preset',preset(),preset());
    if(!order().length)return hint(p,'토글은 채팅 완성 프리셋에서 사용할 수 있어요.');
    const overrides=switches(),s=settings(),id=presetId();
    const ops=node('div',p,'','wrap');
    button(ops,'토글 조합 저장',()=>{
        const name=prompt('토글 조합 이름')?.trim();
        if(!name)return;
        (s.combos[id]??={})[JSON.stringify(name)]=genConfig();
        save();rerender('토글 조합을 저장했어요.');
    });
    button(ops,'기본값으로',()=>{setSwitches({});rerender();});
    for(const [label,data] of Object.entries(s.combos[id]||{})){
        const line=row(p);
        button(line,JSON.parse(label),()=>{setSwitches(copy(data));rerender();},'grow item');
        button(line,'삭제',()=>{delete s.combos[id][label];save();rerender();});
    }
    const q=box('이 채팅의 프롬프트');
    hint(q,'파란 선은 이 방에서 지정한 항목이에요. ↺를 누르면 프리셋 원본을 따라가요.');
    const list=searchable(q,'프롬프트 검색');
    for(const e of order()){
        const k=e.identifier, line=row(list);
        const label=promptManager.getPromptById(k)?.name||k;
        favorite(line,'toggle',[id,k],label);
        flex(line,label);
        const on=overrides[k]??e.enabled;
        const b=button(line,on?'ON':'OFF',()=>{
            overrides[k]=!on;setSwitches(overrides);rerender();
        },on?'on':'');
        b.setAttribute('aria-label',label+' 전환');
        if(Object.hasOwn(overrides,k)){
            line.classList.add('changed');
            button(line,'↺',()=>{delete overrides[k];setSwitches(overrides);rerender();});
        }
    }
}
function genConfig(){const overrides=switches();return Object.fromEntries(order().map(e=>[e.identifier,overrides[e.identifier]??!!e.enabled]));}
function profilesPage(person){
    if(person){
        const p=box('페르소나 전환');
        const list=searchable(p,'이름 검색');
        list.style.maxHeight='175px';list.style.overflow='auto';
        for(const [id,name] of Object.entries(personaNames())){
            const line=row(list);
            const img=node('img',line);
            favorite(line,'avatar',id,name||id);
            img.src='/thumbnail?type=persona&file='+encodeURIComponent(id);
            img.alt=''; img.loading='lazy';
            button(line,name||id,()=>change('avatar',id),'grow item '+(id===avatar()?'on':''));
        }
        if(!avatar())return;
        if(ctx().mainApi!=='openai'||Number(ctx().powerUserSettings.persona_description_position)!==0)
            hint(p,'설명 교체는 채팅 완성에서 페르소나 위치가 프롬프트일 때 지원해요. 그 외에는 추가 설정만 적용돼요.');
    }else if(ctx().groupId!=null || !card())return hint(box('캐릭터'),'캐릭터 대체 프로필은 1인 채팅에서 사용할 수 있어요.');
    const p=box(person?'페르소나 버전':'캐릭터 버전');
    const base=original(person),edit=draft(person),id=subject(person);
    const versions=settings().versions[id]||{};
    const choices=[['','버전 불러오기'],...Object.keys(versions).map(k=>[k,JSON.parse(k)])];
    const line=row(p);
    select(line,null,choices,'',k=>{if(k){storeDraft(person,{...edit,values:versions[k],name:JSON.parse(k)});rerender('이 방에 복사했어요.');}});
    button(line,'원본 복원',()=>{storeDraft(person,{...edit,values:{},name:''});rerender();});
    if(!person)hint(p,'실리태번 채팅별 시나리오·예시와 캐릭터 프롬프트 허용 설정이 우선해요.');
    const name=input(p,'버전 이름',edit.name);
    const inputs={};
    for(const [k,v] of Object.entries(base)){
        const d=node('details',p);
        d.open=person||k==='description';
        node('summary',d,fields[k]+(k in edit.values?' · 수정됨':''));
        inputs[k]=input(d,null,edit.values[k]??v,true);
        inputs[k].rows=6;
        details(d,'원본 보기',v);
        button(d,'이 항목 복원',()=>{inputs[k].value=v;},'plain');
    }
    const note=input(p,'이 방에서만 추가할 설명',edit.note,true);
    const data=()=>({name:name.value.trim(),note:note.value,values:Object.fromEntries(Object.entries(inputs)
        .filter(([k,e])=>e.value!==base[k]).map(([k,e])=>[k,e.value]))});
    const ops=node('div',p,'','wrap');
    if(ctx().getTokenCountAsync)button(ops,'토큰 수 확인',async b=>{
        const value=data();
        const total=await ctx().getTokenCountAsync([...Object.values({...base,...value.values}),value.note].filter(Boolean).join('\n\n'));
        if(b.isConnected)b.textContent=total+' 토큰 · 다시 계산';
    });
    button(ops,'이 방에 저장',()=>{storeDraft(person,data());rerender('이 방에 저장했어요.');},'primary');
    button(ops,'공용 버전 저장',()=>{
        const value=data(), k=JSON.stringify(value.name);
        if(!value.name)throw Error('버전 이름을 입력해 주세요.');
        if(versions[k]&&!confirm('기존 공용 버전을 덮어쓸까요?'))return;
        versions[k]=value.values;
        settings().versions[id]=versions;
        storeDraft(person,value);rerender('공용 버전과 현재 방에 저장했어요.');
    });
    button(ops,'버전 삭제',()=>{
        const k=JSON.stringify(name.value.trim());
        if(!versions[k])throw Error('저장된 버전 이름을 입력해 주세요.');
        if(confirm('공용 버전만 삭제할까요?')){delete versions[k];save();rerender();}
    },'warn');
    hint(p,'원본과 다른 필드만 버전에 저장해요. 추가 설명은 이 방에만 남아요.');
    details(p,'저장된 설명 미리보기',effective(person).description);
}

async function lore(rev){
    const r=room(), filters=node('div',main,'','wrap');
    for(const v of ['이번 응답','전체','이 채팅','책 관리'])button(filters,v,()=>{view=v;open(5);},v===view?'on':'');
    button(filters,'＋ 추가',()=>editLore(gen.newEntry(),true),'primary');

    if(view==='책 관리'){
        const p=box('월드인포 연결');
        hint(p,'기본은 실리태번의 연결 상태를 따라가요. 제외하면 이 방에서 해당 책 전체를 꺼요.');
        const list=searchable(p,'책 검색');
        for(const n of ctx().getWorldInfoNames()){
            const line=row(list);
            flex(line,n);
            const val=r.excluded?.includes(n)?'제외':r.books?.includes(n)?'연결':'기본';
            const pick=select(line,null,['기본','연결','제외'],val,v=>{
                for(const [k,label] of [['books','연결'],['excluded','제외']]){
                    r[k]=(r[k]||[]).filter(x=>x!==n);
                    if(v===label)r[k].push(n);
                }
                save();rerender('책 설정을 저장했어요.');
            });
            pick.style.width='90px';
        }
        return;
    }
    const loading=hint(main,'월드인포를 읽고 있어요…');
    const active=new Set(gen.lastActive()),entries=r.entries??={};
    const all=view==='이번 응답'&&!active.size?[]:await getSortedEntries();
    if(rev!==revision)return;
    loading.remove();
    const p=box(view==='이번 응답'?'마지막 응답에서 활성화된 항목':view);
    if(settings().tracker===false)hint(p,'추적이 꺼져 있어 마지막으로 추적한 결과가 표시돼요.');
    const q=input(p);
    q.placeholder='책 · 제목 · 키워드 · 본문 검색';
    const list=node('div',p);
    const seen=new Set(),filtered=[];
    for(const e of all){
        const k=gen.loreId(e);
        if(seen.has(k))continue;
        seen.add(k);
        if(view==='이번 응답'&&!active.has(k))continue;
        if(view==='이 채팅'&&!entries[k]&&e.world!==gen.localBook)continue;
        filtered.push(e);
    }
    function render(rows,offset=0){
        list.replaceChildren();
        const page=row(list);
        if(offset)button(page,'이전',()=>render(rows,offset-40));
        flex(page,rows.length ? (offset+1)+'–'+Math.min(offset+40,rows.length)+' / '+rows.length : '표시할 항목이 없어요.');
        if(rows.length>offset+40)button(page,'다음',()=>render(rows,offset+40));
        for(const entry of rows.slice(offset,offset+40)){
        const e={...entry};
        const k=gen.loreId(e),local=e.world===gen.localBook;
        const block=node('div',list,'','box');
        const title=e.comment||e.key?.join(', ')||'제목 없음';
        block.dataset.search=[title,e.world,e.key,e.content].join(' ');
        node('small',block,e.world+' · '+(e.constant?'상시':e.vectorized?'벡터':'키워드')+(entries[k]?' · 이 방에서 수정':''));
        const line=row(block);
        button(line,title,()=>editLore(e),'grow item');
        button(line,e.disable?'OFF':'ON',b=>{
            if(r.excluded?.includes(e.world))throw Error('책 관리에서 제외를 먼저 해제하세요.');
            if(local)r.added.find(x=>gen.loreId(x)===k).disable=!e.disable;
            else (r.entries??={})[k]={...entries[k],disable:!e.disable};
            e.disable=!e.disable;
            b.textContent=e.disable?'OFF':'ON';
            b.className=e.disable?'':'on';
            if(!local)undo.hidden=false;
            save();status('이 방에서만 변경했어요.');
        },e.disable?'':'on');
        const undo=button(line,'↺',()=>{delete r.entries[k];save();rerender();});
        undo.hidden=!entries[k];
    }
    }
    let timer;
    q.oninput=()=>{
        clearTimeout(timer);
        timer=setTimeout(()=>{
            if(revision!==rev)return;
            const term=q.value.trim().toLowerCase();
            render(term?filtered.filter(e=>[e.comment,e.world,e.key,e.content].join(' ').toLowerCase().includes(term)):filtered);
        },120);
    };
    render(filtered);
    if(view==='이번 응답' && [...active].some(k=>!seen.has(k)))hint(p,'현재 연결되지 않은 항목은 목록에서 빠져요.');
}
function editLore(e,fresh=false){
    revision++;
    main.replaceChildren();
    const p=box(fresh?'이 방에 엔트리 추가':e.world);
    const title=input(p,'제목',e.comment||'');
    const keys=input(p,'키워드 · 쉼표로 구분',e.key?.join(', ')||'');
    const mode=select(p,'활성화 방식',['상시','키워드','벡터'],e.constant?'상시':e.vectorized?'벡터':'키워드',()=>{});
    const content=input(p,'내용',e.content||'',true);
    content.rows=9;
    const pos=select(p,'삽입 위치', [['0','캐릭터 앞'],['1','캐릭터 뒤'],['2','작가 노트 앞'],['3','작가 노트 뒤'],['4','깊이 지정'],['5','대화 예시 앞'],['6','대화 예시 뒤'],['7','아웃렛']],String(e.position??0),()=>{});
    const depth=input(p,'깊이',e.depth??4);
    depth.type='number';depth.min='0';
    const ops=node('div',p,'','wrap'),r=room(),k=gen.loreId(e);
    if(!fresh && e.world!==gen.localBook){
        button(ops,'원본 비교',async b=>{
            const rev=revision;
            const book=await ctx().loadWorldInfo(e.world);
            if(revision!==rev||!b.isConnected)return;
            const base=book?.entries?.[e.uid];
            if(!base)throw Error('원본을 찾을 수 없어요.');
            b.remove();
            node('label',p,'원본 · '+(base.comment||e.world));
            node('pre',p,base.content||'');
        });
    }
    button(ops,'이 방에 저장',()=>{
        const patch={comment:title.value,key:keys.value.split(',').map(x=>x.trim()).filter(Boolean),constant:mode.value==='상시',
            vectorized:mode.value==='벡터',content:content.value,position:Number(pos.value),depth:Math.max(0,Number(depth.value)||0)};
        if(fresh)(r.added??=[]).push({...e,...patch});
        else if(e.world===gen.localBook)Object.assign(r.added.find(x=>gen.loreId(x)===k),patch);
        else (r.entries??={})[k]={...r.entries[k],...patch};
        save();view='이 채팅';open(5);
    },'primary');
    button(ops,'취소',()=>open(5));
    if(!fresh&&e.world===gen.localBook)button(ops,'삭제',()=>{
        if(confirm('이 방의 엔트리를 삭제할까요?')){r.added=r.added.filter(x=>gen.loreId(x)!==k);save();open(5);}
    },'warn');
}
function qrList(p,onlyStars=false){
    const api=globalThis.quickReplyApi;
    if(!api)return hint(p,'실리태번 Quick Reply를 켜 주세요.');
    const s=settings(), stars=new Set(s.stars);
    const starPairs=onlyStars?s.stars.map(savedPair).filter(pair=>pair.length):[];
    const sets=onlyStars?[...new Set(starPairs.map(([name])=>name))]:api.listSets();
    const chats=new Set(api.listChatSets());
    const globalSets=new Set(api.listGlobalSets?.()||[]);
    if(!onlyStars){
        const ops=row(p),name=input(ops);
        name.placeholder='새 세트 이름';
        button(ops,'세트 추가',async()=>{
            const n=name.value.trim();
            if(!n||sets.includes(n))throw Error('새 이름을 입력해 주세요.');
            await api.createSet(n,{});rerender();
        });
    }
    const list=onlyStars?p:searchable(p,'세트 · QR 검색');
    let count=0;
    for(const set of sets){
        if(!onlyStars){
            const line=row(list);
            flex(line,set);
            const active=chats.has(set);
            if(api.toggleGlobalSet){
                const shared=globalSets.has(set);
                button(line,shared?'공용 ON':'공용 OFF',()=>{api.toggleGlobalSet(set);rerender();},shared?'on':'');
            }
            button(line,active?'이 방 ON':'이 방 OFF',()=>{api.toggleChatSet(set);rerender();},active?'on':'');
            button(line,'＋ QR',()=>editQr(api,set));
        }
        const replies=onlyStars ? starPairs.filter(([n])=>n===set).map(([,id])=>api.getQrByLabel(set,id))
            : api.getSetByName?.(set)?.qrList || api.listQuickReplies(set).map(label=>api.getQrByLabel(set,label));
        for(const qr of replies){
            const label=qr?.label;
            if(!qr)continue;
            const k=JSON.stringify([set,qr.id??label]),star=stars.has(k);
            if(onlyStars&&!star)continue;
            count++;
            const line=row(list);
            line.dataset.search=set+' '+label;
            button(line,star?'★':'☆',()=>{s.stars=star?s.stars.filter(x=>x!==k):[...s.stars,k];save();rerender();},'star');
            button(line,'▶ '+(label||qr.title||set),async b=>{
                if(busy||isGenerating())throw Error('설정 적용이나 생성이 끝난 뒤 실행하세요.');
                b.disabled=true;
                try{await api.executeQuickReply(set,qr.id??label);}finally{b.disabled=false;}
            },'grow item');
            button(line,'편집',()=>editQr(api,set,qr));
        }
    }
    if(!count)hint(p,onlyStars?'QR 탭에서 ☆을 눌러 여기에 고정하세요.':'등록된 QR이 없어요.');
}
function editQr(api,set,qr){
    main.replaceChildren();
    const p=box(set);
    hint(p,'QR 내용은 세트를 사용하는 모든 방에 반영돼요.');
    const label=input(p,'버튼 이름',qr?.label||'');
    const msg=input(p,'메시지 또는 명령어',qr?.message||'',true);
    msg.rows=9;
    const ops=node('div',p,'','wrap');
    button(ops,'저장',async()=>{
        const name=label.value.trim();
        if(!name || (name!==qr?.label && api.listQuickReplies(set).includes(name)))throw Error('중복되지 않는 이름을 입력해 주세요.');
        if(qr)await api.updateQuickReply(set,qr.id??qr.label,{newLabel:name,message:msg.value});
        else await api.createQuickReply(set,name,{message:msg.value});
        open(6);
    },'primary');
    button(ops,'취소',()=>open(tab));
    if(qr)button(ops,'삭제',async()=>{
        if(confirm('공용 QR을 삭제할까요?')){await api.deleteQuickReply(set,qr.id??qr.label);open(6);}
    },'warn');
}
function historyPage(){
    const chat=ctx().chat;
    const namesById=new Map((promptManager?.serviceSettings?.prompts||[]).map(p=>[p.identifier,p.name]));
    let count=0;
    function* records(){
    for(let i=chat.length-1;i>=0;i--){
        const m=chat[i];
        if(m.is_user)continue;
        for(let n=0;n<Math.max(1,m.swipes?.length||0);n++){
            const rec=gen.recordOf(m,n);
            if(rec)yield {rec,i,n,m};
        }
    }
    }
    const iterator=records();
    let next=iterator.next();
    function more(){
        for(let j=0;j<20&&!next.done;j++){
            const {rec,i,n,m}=next.value;
            next=iterator.next();
            if(!rec)continue;
            count++;
            const p=box('#'+i+' · 스와이프 '+(n+1)+'　'+rec.model);
            hint(p,[rec.profile,rec.preset,personaNames()[rec.avatar],rec.persona,rec.character].filter(Boolean).join(' · '));
            hint(p,(m.swipes?.[n]||m.mes||'').slice(0,100));
            const names=Object.entries(rec.toggles||{}).filter(([,v])=>v).map(([id])=>namesById.get(id)||id);
            details(p,'활성 토글 '+names.length+'개 · 월드인포 '+ (rec.count??rec.active?.length??0)+'개',names.join('\n'));
            const prev=next.value?.rec;
            if(prev){
                const diffs=['model','preset','profile','avatar'].filter(k=>prev[k]!==rec[k]).map(k=>[prev[k],rec[k]].join(' → '));
                const toggles=Object.keys(rec.toggles||{}).filter(k=>rec.toggles[k]!==prev.toggles?.[k]);
                if(toggles.length)diffs.push('토글 '+toggles.length+'개 변경');
                if(diffs.length)hint(p,diffs.join(' · '));
            }
            button(p,'연결 · 모델 · 프리셋 · 토글 · 페르소나 복원',()=>{
                if(isGenerating()||!confirm('표시된 생성 조합을 적용할까요? 프로필 본문과 월드인포는 유지돼요.'))return;
                return enqueue(async valid=>{
                    sessionBase??=snapshot();managed=true;
                    await restore(rec,valid);
                    if(!valid())return;
                    if(rec.preset===preset())setSwitches(copy(rec.toggles||{}));
                    remember();rerender('조합을 복원했어요.');
                });
            });
        }
        if(!next.done)button(main,'이전 기록 더 보기',b=>{b.remove();more();});
    }
    more();
    if(!count)hint(box('응답별 생성 기록'),'설치 후 생성한 응답과 스와이프가 여기에 표시돼요.');
}
function optionsPage(){
    const s=settings(),p=box('화면');
    select(p,'표시 방식',[['both','탑바 + 플로팅'],['bar','탑바만'],['float','플로팅만']],s.mode,v=>{s.mode=v;s.fold=false;position();refreshBar();save();});
    button(p,'플로팅 아이콘 다시 표시 · 위치 초기화',()=>{
        if(s.mode==='bar')s.mode='both';
        delete s.pos;s.size=44;
        position();refreshBar();save();rerender('패널을 닫으면 오른쪽 아래에 아이콘이 보여.');
    });
    diagnostics(p);
    for(const [k,label,value,min,max] of [['size','플로팅 크기',44,30,72],['top','탑바 위 여백',44,0,150]]){
        const slider=input(p,label,s[k]??value);
        slider.type='range';slider.min=min;slider.max=max;
        slider.oninput=()=>{s[k]=Number(slider.value);save();position();refreshBar();};
    }
    node('label',p,'탑바에 표시할 항목');
    const row=node('div',p,'','wrap');
    tabs.forEach((name,i)=>{
        if(!i)return;
        const visible=!s.hide?.includes(i);
        button(row,name,()=>{s.hide=visible?[...(s.hide||[]),i]:s.hide.filter(x=>x!==i);save();rerender();},visible?'on':'');
    });
    const alias=box('탑바에 표시할 이름');
    for(const [id,title,value] of [[1,'모델',readUI('모델',model)],[2,'프리셋',readUI('프리셋',preset)]]){
        if(!value)continue;
        const k=JSON.stringify([id,value]);
        const el=input(alias,title+' · '+value,s.aliases?.[k]||'');
        el.placeholder='원래 이름 사용';
        el.onchange=()=>{(s.aliases??={})[k]=el.value.trim();save();refreshBar();};
    }
    const group=box('저장 및 복원');
    for(const [flag,label] of [['history','생성 기록'],['tracker','월드인포 추적']]){
        const line=node('div',group,'','row');
        flex(line,label);
        const on=s[flag]!==false;
        button(line,on?'ON':'OFF',()=>{s[flag]=!on;save();rerender();},on?'on':'');
    }
    hint(group,'기록을 꺼도 기존 기록과 이 방에서 수정한 내용은 유지돼요.');
    node('label',group,'채팅 전환 시 자동 복원할 항목');
    const choices=node('div',group,'','wrap');
    for(const [id,label] of Object.entries({profile:'연결 및 API',model:'모델',preset:'프리셋',avatar:'페르소나'})){
        const use=!s.ignore?.includes(id);
        button(choices,label,()=>{s.ignore=use?[...(s.ignore||[]),id]:s.ignore.filter(k=>k!==id);save();rerender();},use?'on':'');
    }
    hint(group,'연결 프로필이나 프리셋 자체에 포함된 설정은 함께 바뀔 수 있어요.');
    hint(group,'새 방 기본 조합 · '+[s.defaultSetup?.profile,s.defaultSetup?.model,s.defaultSetup?.preset,readUI('페르소나',()=>personaNames()[s.defaultSetup?.avatar])].filter(Boolean).join(' / '));
    button(group,'현재 조합을 새 방 기본값으로',()=>{s.defaultSetup=snapshot();save();rerender('저장했어요.');});
    if(s.defaultSetup)button(group,'기본 조합 해제',()=>{delete s.defaultSetup;save();rerender();});
    hint(group,'방 설정은 실리태번 확장 설정에 캐릭터와 채팅 파일명으로 구분해 저장해요. 채팅 이름 변경 전에 플레이 세트를 저장해 두세요.');
    button(group,'이 채팅의 리모컨 설정 초기화',()=>{
        if(key()&&confirm('이 방의 토글, 프로필 편집, 전용 월드인포까지 삭제할까요?')){
            delete s.rooms[key()];save();switchRoom();
        }
    },'warn');
}
function draw(){
    const rev=++revision;
    panel.replaceChildren();
    const head=node('header',panel),brand=flex(head,'');
    node('b',brand,'Remote');
    const caption=node('small',brand);
    button(head,'닫기 ×',close,'plain');
    const nav=node('nav',panel);
    tabs.forEach((t,i)=>button(nav,t,()=>open(i),tab===i?'on':''));
    main=node('main',panel);
    foot=node('footer',panel);
    foot.setAttribute('aria-live','polite');
    status(busy?'설정 적용 중…':tab===6?'▶ 실행　·　편집은 공용 QR에 반영돼요.':'현재 채팅에 적용');
    // Keep navigation usable even if an integration fails or an earlier request finishes late.
    const failed=e=>{
        if(!host||rev!==revision||panel.hidden)return;
        record(tabs[tab]+' 화면',e);
        console.warn('[Remote]',e);
        main.replaceChildren();
        const p=box(tabs[tab]+' 화면을 불러오지 못했어.');
        hint(p,e?.message||'연결 상태를 확인한 뒤 다시 시도해 줘.');
        button(p,'다시 시도',()=>open(tab),'primary');
        diagnostics(p);
        status('다른 탭을 열거나 다시 시도해 줘.',true);
    };
    caption.textContent=readUI('채팅 제목',title,'채팅 리모컨');
    readUI('탑바',refreshBar);
    try{
        if(tab!==8&&!key())return hint(box('채팅 리모컨'),'먼저 채팅방을 열어 주세요.');
        const page=[home,connections,prompts,()=>profilesPage(true),()=>profilesPage(false),()=>lore(rev),()=>qrList(box('Quick Reply')),historyPage,optionsPage][tab];
        Promise.resolve(page()).catch(failed);
    }catch(e){failed(e);}
}
function position(){
    if(!host)return;
    const v=window.visualViewport;
    const w=v?.width||innerWidth,h=v?.height||innerHeight;
    Object.assign(host.style,{left:(v?.offsetLeft||0)+'px',top:(v?.offsetTop||0)+'px',width:w+'px',height:h+'px'});
    const {size,pos}=settings();
    const valid=Array.isArray(pos)&&pos.length===2&&pos.every(Number.isFinite);
    const x=valid?pos[0]*w:w-size-14, y=valid?pos[1]*h:h*0.82-size;
    fab.style.left=Math.max(6,Math.min(w-size-6,x))+'px';
    fab.style.top=Math.max(6,Math.min(h-size-6,y))+'px';
}
function draggable(){
    let drag,moved=false;
    fab.onpointerdown=e=>{
        if(e.button!==0||e.isPrimary===false)return;
        const rect=fab.getBoundingClientRect();
        drag=[e.clientX,e.clientY,rect.left,rect.top,e.pointerId];moved=false;
        fab.setPointerCapture(e.pointerId);
    };
    fab.onpointermove=e=>{
        if(!drag||drag[4]!==e.pointerId)return;
        const dx=e.clientX-drag[0],dy=e.clientY-drag[1];
        if(!moved&&Math.hypot(dx,dy)<5)return;
        moved=true;
        const v=window.visualViewport;
        settings().pos=[(drag[2]+dx-(v?.offsetLeft||0))/(v?.width||innerWidth),
            (drag[3]+dy-(v?.offsetTop||0))/(v?.height||innerHeight)];
        position();
    };
    fab.onpointerup=fab.onpointercancel=e=>{if(drag?.[4]===e.pointerId){drag=null;if(moved)save();}};
    fab.onclick=e=>{
        const dragged=moved&&e.detail;
        moved=false;
        if(dragged)return;
        try{panel.hidden?open(tab,'플로팅'):close();}catch(err){fail(err);}
    };
}
function listen(name,fn){
    const {eventSource,eventTypes}=ctx(),event=eventTypes[name];
    if(!event)return;
    eventSource.on(event,fn);
    listeners.push(()=>eventSource.removeListener(event,fn));
}
function escape(e){if(e.key==='Escape'&&!panel.hidden){e.stopPropagation();close();}}
export function onEnable(){
    if(host)return;
    sessionBase=null;managed=false;
    host=node('div',document.body);
    host.id='st-remote';
    host.style.pointerEvents='none';
    root=host.attachShadow({mode:'open'});
    const css=node('link',root);
    css.rel='stylesheet';css.href=new URL('./style.css?v=0.2.1',import.meta.url).href;
    css.onerror=()=>{if(css.isConnected)fail(Error('리모컨 스타일을 불러오지 못했어. 새로고침해 줘.'));};
    bar=node('div',root);bar.id='bar';buildBar();
    fold=button(root,'⌄',()=>{settings().fold=false;refreshBar();save();});fold.id='fold';
    fab=node('button',root);fab.id='float';fab.type='button';fab.title='Remote';fab.setAttribute('aria-label','채팅 리모컨');
    fab.innerHTML='<svg viewBox="0 0 24 24"><path d="M3 6h3m6 0h9M3 12h10m6 0h2M3 18h3m6 0h9"/><circle cx="9" cy="6" r="2.5"/><circle cx="16" cy="12" r="2.5"/><circle cx="9" cy="18" r="2.5"/></svg>';
    panel=node('div',root);panel.id='panel';panel.hidden=true;panel.setAttribute('aria-label','Remote');
    draggable();position();
    window.addEventListener('resize',position);
    window.visualViewport?.addEventListener('resize',position);
    document.addEventListener('keydown',escape,true);
    globalThis.remoteReleaseCard=gen.releaseCard;
    listen('CHAT_CHANGED',switchRoom);
    listen('GENERATION_STARTED',async(type,opts,dry)=>{if(busy&&!dry)await queue;});
    listen('GENERATION_AFTER_COMMANDS',gen.start);
    listen('WORLDINFO_ENTRIES_LOADED',gen.applyLore);
    listen('WORLD_INFO_ACTIVATED',gen.activated);
    listen('MESSAGE_RECEIVED',(i,t)=>{gen.received(i,t);refreshBar();});
    listen('GENERATION_STOPPED',gen.reset);
    for(const event of ['GENERATION_ENDED','CHAT_COMPLETION_PROMPT_READY','GENERATE_AFTER_COMBINE_PROMPTS'])listen(event,gen.finish);
    for(const event of ['PERSONA_CHANGED','OAI_PRESET_CHANGED_AFTER','CONNECTION_PROFILE_LOADED','SETTINGS_UPDATED','MESSAGE_SWIPED'])listen(event,refreshBar);
    switchRoom();
}
export function onDisable(){
    if(!host)return;
    epoch++;
    gen.reset();
    for(const remove of listeners.splice(0))remove();
    window.removeEventListener('resize',position);
    window.visualViewport?.removeEventListener('resize',position);
    document.removeEventListener('keydown',escape,true);
    delete globalThis.remoteReleaseCard;
    revision++;barButtons=[];
    host.remove();host=root=bar=fab=fold=panel=main=foot=null;
}
ctx().eventSource.on(ctx().eventTypes.APP_READY,onEnable);
