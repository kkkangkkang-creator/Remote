import {openDescriptions,descriptionsOpen,closeDescriptions} from './descriptions.js';
import {enableRoomEditor,syncRoomEditor,disableRoomEditor} from './room-editor.js';
import {historyRows,limitFor,limits,editHistory} from './history.js';
import {describeTrigger} from './triggers.js';
import {isGenerating} from '../../../../script.js';
import {promptManager} from '../../../openai.js';
import * as worldInfo from '../../../world-info.js';
import {getCharaFilename} from '../../../utils.js';
import {ctx,settings,current,room,key,owner,copy,save,avatar,card,profile,profiles,model,models,preset,presetId,
    order,switches,setSwitches,snapshot,remember,restore,choose,personaNames,listedAvatar,avatarFiles,invalidateAvatars,missingPersonas,externalVersions,original,subject,draft,storeDraft,effective} from './state.js';
import * as gen from './generation.js';
import {activationPatch,conditions,conditionOf,keyText,saveCopies} from './lore.js';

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
            'Remote 0.8.3', '최근 입력 · '+lastInput,
            '패널 · '+tabs[tab]+' '+Math.round(rect.width)+'×'+Math.round(rect.height),
            '플로팅 · '+(fab.hidden?'숨김':'표시'),
            '채팅 조회 · '+available(c.getCurrentChatId),
            '모델 조회 · '+available(c.getChatCompletionModel),
            '프리셋 조회 · '+available(c.getPresetManager),
            'QR · '+available(globalThis.quickReplyApi?.listChatSets),
            '월드인포 추적 · '+(settings().tracker===false?'OFF':'ON')+' · '+gen.lastActive().length+'개',
            '활성화 이벤트 · '+(c.eventTypes?.WORLD_INFO_ACTIVATED?'있음':'없음'),
            '최근 오류 · '+lastError,
        ].join('\n');
    }
    d.ontoggle=()=>{if(d.isConnected&&d.open)update();};
    action(d,'copy','진단 결과 복사',async()=>{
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
    if(altView&&!altView.canLeave())return;
    const y=main.scrollTop;
    draw();
    main.scrollTop=y;
    if(message && foot.className!=='error')status(message);
}
function open(i,source='패널'){
    if(altView&&!altView.canLeave())return;
    setQrOpen(false);
    hideQuick();
    lastInput=source+' · '+tabs[i];
    tab=i;
    panel.hidden=false;
    draw();
    main.scrollTop=0;
}
function close(force=false){
    if(force!==true&&altView&&!altView.canLeave())return false;
    releaseAlternates();
    panel.hidden=true; revision++;refreshPersons=null;
    panel.replaceChildren(); main=foot=menu=menuButton=caption=panelTitle=panelWarning=null;
    refreshBar();
}
let sessionBase, managed=false;
function signature(){ return JSON.stringify([ctx().mainApi,ctx().chatCompletionSettings?.chat_completion_source,model()]); }
function favorite(line,kind,id,label){
    const s=settings(), key=JSON.stringify([kind,id]);
    const pin=button(line,'',()=>{
        if(Object.hasOwn(s.pins||{},key))delete s.pins[key];
        else (s.pins??={})[key]=label;
        save();
        if(tab===0)rerender();else mark();
    },'star');
    function mark(){
        const pinned=Object.hasOwn(s.pins||{},key);
        pin.textContent=pinned?'★':'☆';
        pin.title=pinned?'홈에서 제거':'홈에 고정';
        pin.setAttribute('aria-label',label+' · '+pin.title);
        pin.setAttribute('aria-pressed',String(pinned));
    }
    mark();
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
        if(kind==='avatar'&&(!listedAvatar(id)||settings().hiddenAvatars?.includes(id)))continue;
        if(kind==='toggle'){
            currentOrder??=new Map(order().map(e=>[e.identifier,e.enabled]));
            overrides??=switches();
            const [group,k]=id;
            if(group!==presetId()||!currentOrder.has(k))continue;
            const line=row(p),on=overrides[k]??currentOrder.get(k);
            favorite(line,kind,id,label);
            flex(line,label);
            switchButton(line,label,on,v=>{setSwitches({...switches(),[k]:v});});
        } else {
            if(kind==='model' && id[0]!==ctx().chatCompletionSettings?.chat_completion_source)continue;
            const line=row(p);
            if(kind==='avatar'){
                line.hidden=true;
                avatarFiles().then(ids=>{if(line.isConnected)line.hidden=!!ids&&!ids.has(id);});
            }
            favorite(line,kind,id,label);
            button(line,({model:'모델',avatar:'페르소나',preset:'프리셋'})[kind]+' · '+label,
                ()=>change(kind,kind==='model'?id[1]:id),'grow item');
        }
    }
}

const title=()=>ctx().getCurrentChatId()||'채팅을 선택해 주세요';
const glyphs={
    pin:'M8 3h8M9 3v6l-4 4v2h14v-2l-4-4V3M12 15v6',
    alert:'M12 3 1.5 21h21L12 3z M12 9v5m0 3v.2',
    power:'M12 2v10 M6 6a9 9 0 1 0 12 0',
    folderPlus:'M3 6q0-2 2-2h5l2 3h7q2 0 2 2v9q0 2-2 2H5q-2 0-2-2z M9 13h6m-3-3v6',
    trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
    edit:'M14 5l5 5M4 15 16.5 2.5a1.5 1.5 0 0 1 2 0l3 3a1.5 1.5 0 0 1 0 2L9 20l-6 1z',
    close:'M6 6l12 12M18 6 6 18',
    eye:'M2 12Q12-3 22 12 12 27 2 12z M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
    hide:'M3 3l18 18 M10 5q7-1 12 7l-3 4 M6 6q-2 1-4 6 5 9 14 6 M9 9a4 4 0 0 0 6 6',
    refresh:'M20 9a8 8 0 0 0-14-3L3 9m0-6v6h6M4 15a8 8 0 0 0 14 3l3-3m0 6v-6h-6',
    play:'M6 4v16l13-8z',
    copy:'M9 9h12v12H9z M15 6V3H3v12h3',
    hash:'M10 3 6 21M18 3l-4 18M4 9h17M3 15h17',
    home:'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z',
    plug:'M9 3v5m6-5v5M6 8h12v3a6 6 0 0 1-12 0z M12 17v4',
    preset:'M3 7h4m4 0h10M3 17h10m4 0h4 M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M13 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
    person:'M8 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0 M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1',
    card:'M3 5h18v15H3z M7 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M6 16q3-5 6 0 M15 10h3m-3 4h3',
    book:'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
    bolt:'M13 2 4 14h7l-1 8 10-13h-8z',
    clock:'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l3 2',
    gear:'M10 2h4l.7 2.6 2 .9 2.4-1.1 2 3.5-2 1.9v4.4l2 1.9-2 3.5-2.4-1.1-2 .9L14 22h-4l-.7-2.6-2-.9-2.4 1.1-2-3.5 2-1.9V9.8l-2-1.9 2-3.5 2.4 1.1 2-.9z M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
    down:'m6 9 6 6 6-6', plus:'M5 12h14M12 5v14', back:'m11 5-7 7 7 7M4 12h16',
    undo:'M3 4v6h6M3 10a9 9 0 1 1 2 8',search:'M3 10a7 7 0 1 0 14 0 7 7 0 1 0-14 0M15 15l6 6',
};
function icon(parent,name){
    const item=node('span',parent,'','icon');
    item.setAttribute('aria-hidden','true');
    item.innerHTML='<svg viewBox="0 0 24 24"><path d="'+glyphs[name]+'"/></svg>';
    return item;
}
function action(p,symbol,label,fn,cls=''){
    const b=button(p,'',fn,'action '+cls);
    icon(b,symbol);
    b.title=label;b.setAttribute('aria-label',label);
    return b;
}
let dock,strip,quick,profileBtn,portrait,profileText,barLabels=[],lastPortrait;
function hideQuick(){
    if(quick.hidden)return;
    quick.hidden=true;
    profileBtn.setAttribute('aria-expanded','false');
    quick.replaceChildren();
}
function quickProfile(){
    setQrOpen(false);
    if(!quick.hidden)return hideQuick();
    const choices=readUI('연결 목록',profiles,[]);
    if(!choices.length)return open(1,'연결');
    if(!panel.hidden&&close()===false)return;
    quick.hidden=false;
    profileBtn.setAttribute('aria-expanded','true');
    icon(quick,'plug');
    const pick=select(quick,null,[['<None>','연결 프로필 없음'],...choices.map(p=>p.name)],profile(),v=>{
        hideQuick();return change('profile',v);
    });
    pick.setAttribute('aria-label','연결 프로필 전환');
    button(quick,'모델 설정',()=>open(1,'연결'),'plain');
    action(quick,'close','닫기',hideQuick);
}
function mountDock(){
    const chat=document.getElementById('chat'), shell=document.getElementById('sheld');
    const inline=settings().placement!=='fixed' && shell && chat?.parentElement===shell;
    const parent=inline?shell:document.body;
    if(dock.parentElement!==parent)parent.insertBefore(dock,inline?chat:null);
    dock.className=inline?'inline':'fixed';
}
function setFold(value){
    const s=settings();
    if(!!s.fold===value)return;
    hideQuick();
    s.fold=value;
    refreshBar();
    save();
}
function buildBar(){
    dock=node('div');dock.id='remote-dock';
    const scope=dock.attachShadow({mode:'open'});
    addStyles(scope);
    strip=node('div',scope);strip.id='strip';
    const slide=node('div',strip,'','slide');
    bar=node('div',slide);bar.id='bar';
    const left=node('div',bar,'','bar-main'),right=node('div',bar,'','bar-actions');
    const symbols=['home',null,'preset','person','card','book','bolt','clock','gear'];
    barLabels=[];
    barButtons=tabs.map((label,i)=>{
        const b=button(i>0&&i<3?left:right,'',()=>open(i,'탑바'),'tool tool-'+i);
        b.setAttribute('aria-label',label);
        if(i===3){
            portrait=node('img',b);portrait.alt='';portrait.hidden=true;
            portrait.onerror=()=>{portrait.hidden=true;};
        }
        if(symbols[i])icon(b,symbols[i]);
        barLabels.push(node('span',b,'',i===5?'count':'tool-label'));
        if(i===1||i===2)icon(b,'down');
        if(i===0){
            profileBtn=button(left,'',quickProfile,'profile');
            profileBtn.setAttribute('aria-expanded','false');
            icon(profileBtn,'plug');
            profileText=node('span',profileBtn,'','tool-label');
            icon(profileBtn,'down');
        }
        return b;
    });
    quick=node('div',strip,'','quick-profile');quick.hidden=true;
    fold=button(strip,'',()=>setFold(!settings().fold));
    fold.id='fold';
    fold.setAttribute('aria-controls','bar');
    node('span',fold,'','grip');
    warningButton=action(strip,'alert',warningText,()=>explainContext(),'context-alert');
    warningButton.hidden=true;
    strip.addEventListener('transitionend',panelInset);
    let start=null;
    strip.ontouchstart=e=>{
        const t=e.touches[0];
        start=e.target?.tagName!=='SELECT'&&e.touches.length===1?[t.clientX,t.clientY]:null;
    };
    strip.ontouchcancel=()=>{start=null;};
    strip.ontouchend=e=>{
        if(!start)return;
        const t=e.changedTouches[0],dx=t.clientX-start[0],dy=t.clientY-start[1];
        start=null;
        if(Math.abs(dy)<16 || Math.abs(dy)<=Math.abs(dx))return;
        if(e.cancelable)e.preventDefault();
        setFold(dy<0);
    };
    mountDock();
}
// Read the boundary SillyTavern computes while building a prompt. A partially
// loaded chat can put the marker on the oldest rendered row regardless of fit.
let awaitingPrompt='',truncated=false,warningButton,floatCount,floatWarning,panelWarning;
const warningText='컨텍스트 한도를 넘어 이전 대화 일부가 이번 요청에 포함되지 않았어.';
function contextOmitted(live=false){
    const c=ctx(),{chat,chatMetadata}=c;
    if(!Array.isArray(chat)||!chat.length||!key(c))return false;
    const boundary=Number(chatMetadata?.lastInContextMessageId);
    const marker=document.querySelector?.('#chat .mes.lastInContext');
    const id=Number(marker?.getAttribute('mesid')??NaN);
    // With zero messages in context the host's eq(-0) also selects the first row.
    const none=live&&boundary===chat.length;
    if(!none&&Number.isInteger(id)&&id>=0&&id<chat.length&&(id===0||marker!==document.querySelector('#chat .mes'))){
        for(let i=0;i<id;i++)if(chat[i]&&!chat[i].is_system)return true;
        return false;
    }
    if(!Number.isInteger(boundary)||boundary<=0||boundary>chat.length)return false;
    // Metadata counts hidden messages as well. Only report actual omitted dialogue.
    let hidden=0;
    for(const message of chat){
        if(!message||message.is_system)hidden++;
        if(hidden>=boundary)return false;
    }
    return true;
}
function explainContext(manual=true){
    if(globalThis.toastr?.warning)globalThis.toastr.warning(warningText,'Remote');
    else if(!panel.hidden)status(warningText,true);
    else if(manual)globalThis.alert?.(warningText);
}
function checkContext(live=false){
    const before=truncated;
    truncated=readUI('컨텍스트',()=>contextOmitted(live),false);
    refreshIndicators();
    // A missing toast library must never block prompt delivery with a modal.
    if(live&&!before&&!warningButton.hidden)explainContext(false);
}
function refreshIndicators(){
    const s=settings(),warn=truncated&&s.contextWarning!==false;
    warningButton.hidden=floatWarning.hidden=!warn;
    if(panelWarning)panelWarning.hidden=!warn;
    const count=s.tracker===false?'':String(readUI('월드인포',()=>gen.lastActive().length,0));
    const text=count?'월드인포 · 이번 응답 '+count+'개':'월드인포 · 추적 꺼짐';
    for(const badge of [floatCount,barLabels[5]]){
        badge.hidden=!count;
        if(badge.textContent!==count)badge.textContent=count;
    }
    const book=barButtons[5];
    book.title=text;book.setAttribute('aria-label',text);
    fab.title='채팅 리모컨 · '+text+(warn?' · '+warningText:'');
    fab.setAttribute('aria-label',fab.title);
}
function syncTheme(){
    let theme=settings().theme;
    if(!['light','dark'].includes(theme)){
        const style=globalThis.getComputedStyle?.(document.body);
        // Body text, not the chat wallpaper, indicates which contrast the host uses.
        const text=style?.getPropertyValue?.('--SmartThemeBodyColor')?.trim();
        const rgb=(text?.startsWith('rgb')?text:style?.color)?.match(/[\d.]+/g);
        const dark=rgb?.length>=3?rgb[0]*.299+rgb[1]*.587+rgb[2]*.114>145:
            globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches;
        theme=dark?'dark':'light';
    }
    for(const target of [host,dock,qrLauncher,qrDrawer]){
        if(target&&target.dataset.theme!==theme)target.dataset.theme=theme;
    }
}
function panelInset(){
    if(!panel||panel.hidden)return;
    const bottom=dock.hidden?0:dock.getBoundingClientRect().bottom-(window.visualViewport?.offsetTop||0);
    host.style.setProperty('--inset',(bottom>0?Math.ceil(bottom)+16:10)+'px');
}
function refreshBar(){
    if(!host)return;
    const s=settings(),top=Number.isFinite(s.top)?Math.max(0,Math.min(s.top,150)):44;
    dock.style.setProperty('--top',top+'px');
    host.style.setProperty('--top',top+'px');
    fab.hidden=s.mode==='bar';
    fab.style.width=fab.style.height=s.size+'px';
    dock.hidden=s.mode==='float';
    const folded=!!s.fold;
    strip.classList.toggle('collapsed',folded);
    bar.inert=folded;
    fold.title=folded?'탑바 펼치기':'탑바 접기';
    fold.setAttribute('aria-label',fold.title);
    fold.setAttribute('aria-expanded',String(!folded));
    syncTheme();
    refreshIndicators();
    panelInset();
    if(dock.hidden||folded)return;
    const display=(id,name)=>s.aliases?.[JSON.stringify([id,name])]||name;
    const connection=readUI('연결',profile);
    const profileName=connection&&connection!=='<None>'?connection:'기본 연결';
    if(profileText.textContent!==profileName){
        profileText.textContent=profileName;
        profileBtn.title='연결 프로필 · '+profileName;
    }
    const photo=readUI('페르소나',avatar);
    if(photo!==lastPortrait){
        portrait.hidden=!photo;
        if(photo)portrait.src='/thumbnail?type=persona&file='+encodeURIComponent(photo);
        lastPortrait=photo;
    }
    const items=['홈',display(1,readUI('모델',model))||'모델',display(2,readUI('프리셋',preset))||'프리셋',
        readUI('페르소나',()=>ctx().name1)||'페르소나','캐릭터',null,'QR','기록','설정'];
    const hidden=Array.isArray(s.hide)?s.hide:[];
    profileBtn.hidden=hidden.includes(1);
    barButtons.forEach((b,i)=>{
        b.hidden=i!==0&&(hidden.includes(i)||(i===6&&!!qrLauncher?.isConnected));
        const label=String(items[i]);
        if(i!==5&&barLabels[i].textContent!==label){
            barLabels[i].textContent=label;
            b.title=tabs[i]===label?label:tabs[i]+' · '+label;
            b.setAttribute('aria-label',b.title);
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
        await choose(field,value,valid);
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
    loreViews.clear();qrState={set:'',query:''};
    epoch++;
    gen.reset();
    if(!host)return;
    hideQuick();
    if(!dock.isConnected)mountDock();
    setQrOpen(false);mountQr();
    awaitingPrompt='';truncated=false;
    closeDescriptions();
    close(true);
    syncRoomEditor(true);
    checkContext();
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
    const p=box('');p.classList.add('home-summary');
    const line=row(p);
    node('strong',line,'이 채팅의 설정','grow');
    node('small',line,'자동 복원');
    switchButton(line,'자동 복원',!room().manual,on=>{
        room().manual=!on;managed=on;if(on)remember();save();
    });
    const connection=readUI('연결',profile);
    const summary=node('div',p,'','overview-links');
    const icons=['','plug','preset','person','card','book','bolt'];
    for(const [i,t] of [
        [1,(!connection||connection==='<None>'?'기본 연결':connection)+' · '+(readUI('모델',model)||'모델')],
        [2,readUI('프리셋',()=>preset()+' · 토글 '+Object.keys(switches()).length+'개 지정','프리셋 확인 필요')],
        [3,ctx().name1+' · '+(draft(true).name||'기본')],[4,draft(false).name||card()?.name||'기본'],
        [5,'활성 '+(gen.lastActive().length||0)+' · 수정 '+Object.keys(room().entries||{}).length+' · 추가 '+(room().added?.length||0)],
        [6,readUI('QR',()=>globalThis.quickReplyApi?.listChatSets?.().join(', '))||'세트 관리']]){
        const link=button(summary,'',()=>open(i),'summary-link');
        icon(link,icons[i]);node('strong',link,i===6?'빠른 답장':tabs[i]);
        node('span',link,t,'summary-value');
        icon(link,'down');
    }
    const actions=node('div',p,'','wrap');
    button(actions,'현재 조합 기억',()=>{room().manual=false;managed=true;remember();save();rerender('저장했어요.');},'primary');
    const fav=box('즐겨찾기');fav.classList.add('favorites');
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
        action(line,'trash','플레이 세트 삭제',()=>{if(confirm('세트를 지울까요?')){delete settings().sets[id];save();rerender();}},'warn');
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
    save();syncRoomEditor(true);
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
        action(line,'trash','토글 조합 삭제',()=>{if(confirm('토글 조합을 삭제할까?')){delete s.combos[id][label];save();rerender();}},'warn');
    }
    const q=box('이 채팅의 프롬프트');
    hint(q,'파란 선은 이 방에서 지정한 항목이에요. ↺를 누르면 프리셋 원본을 따라가요.');
    const list=searchable(q,'프롬프트 검색');
    for(const e of order()){
        const k=e.identifier, line=row(list);
        const label=promptManager.getPromptById(k)?.name||k;
        line.dataset.search=label;
        favorite(line,'toggle',[id,k],label);
        flex(line,label);
        const on=overrides[k]??e.enabled;
        const undo=action(line,'undo',label+' 원본 복원',()=>{
            delete overrides[k];
            setSwitches(overrides);
            toggle.setState(!!e.enabled);
            mark();
        },'undo');
        undo.setAttribute('aria-label',label+' 원본 복원');
        const toggle=switchButton(line,label,on,next=>{
            overrides[k]=next;
            setSwitches(overrides);
            mark();
        });
        function mark(){
            const hasOverride=Object.hasOwn(overrides,k);
            line.classList.toggle('changed',hasOverride);
            undo.hidden=!hasOverride;
        }
        mark();
    }
}
function genConfig(){const overrides=switches();return Object.fromEntries(order().map(e=>[e.identifier,overrides[e.identifier]??!!e.enabled]));}
let refreshPersons=null;
function personaPicker(){
    const p=box('페르소나 전환'),s=settings();
    const tools=row(p),search=input(tools,null);
    search.type='search';search.placeholder='이름 검색';search.setAttribute('aria-label','페르소나 검색');
    let hiddenOnly=false,files,request=0;
    const hidden=button(tools,'숨김',()=>{
        hiddenOnly=!hiddenOnly;search.value='';render();
    },'compact');
    hidden.hidden=true;
    action(tools,'refresh','실제 페르소나 목록 새로고침',()=>update(true));
    const list=node('div',p,'','people'),info=hint(p,'목록 확인 중…');
    const cleanup=node('details',p,'','cleanup');
    node('summary',cleanup,'남은 기록 정리');
    const missing=node('div',cleanup);
    cleanup.ontoggle=()=>{if(cleanup.open)showMissing();};
    function showMissing(){
        missing.replaceChildren();
        if(!files?.size||!files.has(avatar()))return hint(missing,'현재 페르소나와 파일 목록을 확인한 뒤 정리할 수 있어. 새로고침해 줘.');
        const records=missingPersonas(files);
        if(!records.size)return hint(missing,'파일 없이 남은 기록이 없어.');
        hint(missing,'파일이 없는 페르소나만 표시해. 원본 파일과 과거 대화·생성 기록은 유지돼.');
        for(const [id,record] of records){
            const line=row(missing);
            const name=personaNames()[id]||id;
            const label=flex(line,name);
            if(name!==id)node('small',label,id);
            const summary=x=>[...x.fields].map(([field,n])=>n>1?field+' '+n+'건':field).join(' · ');
            node('small',label,summary(record));
            action(line,'trash',name+' · 남은 기록 삭제',async b=>{
                b.disabled=true;
                const ticket=++request;
                invalidateAvatars();
                const live=await avatarFiles(true);
                if(ticket!==request||!b.isConnected||refreshPersons!==update)return;
                files=live;
                const fresh=missingPersonas(live).get(id);
                if(!fresh){
                    render();
                    return status('목록이 바뀌었거나 파일 상태를 확인할 수 없어. 삭제하지 않았어.',true);
                }
                b.disabled=false;
                if(!confirm(name+' ('+id+')\n'+summary(fresh)+'\n이 페르소나의 위 기록을 모두 삭제할까? 모든 방과 세트에 적용되고 되돌릴 수 없어.'))return;
                for(const remove of fresh.actions)remove();
                save();render();
                status('선택한 페르소나의 남은 기록을 삭제했어.');
            },'warn');
        }
    }
    function render(){
        if(cleanup.open)showMissing();
        if(files===undefined)return;
        const names=Object.entries(personaNames()).filter(([id])=>!files||files.has(id));
        const removed=new Set(s.hiddenAvatars||[]);
        const count=names.filter(([id])=>removed.has(id)).length;
        if(!count)hiddenOnly=false;
        hidden.hidden=!count;
        hidden.textContent=hiddenOnly?'목록으로':'숨김 '+count;
        hidden.classList.toggle('on',hiddenOnly);
        const term=search.value.trim().toLocaleLowerCase();
        list.replaceChildren();
        for(const [id,name] of names){
            const label=name||id;
            if(removed.has(id)!==hiddenOnly||!label.toLocaleLowerCase().includes(term))continue;
            const line=row(list);
            const img=node('img',line);
            img.alt='';img.loading='lazy';
            img.src='/thumbnail?type=persona&file='+encodeURIComponent(id);
            if(!hiddenOnly)favorite(line,'avatar',id,label);
            if(hiddenOnly)flex(line,label);
            else button(line,label,()=>change('avatar',id),'grow item '+(id===avatar()?'on':''));
            if(hiddenOnly||id!==avatar()){
                action(line,hiddenOnly?'eye':'hide',label+(hiddenOnly?' 다시 표시':' · Remote에서 숨기기'),()=>{
                    if(hiddenOnly)removed.delete(id);else removed.add(id);
                    s.hiddenAvatars=[...removed];save();render();
                    status(removed.has(id)?'Remote에서만 숨겼어. 숨김 목록에서 복구할 수 있어.':'목록에 다시 표시했어.');
                });
            }
        }
        info.textContent=!files?'실제 파일을 확인하지 못해 저장된 이름을 표시하고 있어.':
            !list.children.length?'표시할 페르소나가 없어.':hiddenOnly?'눈 아이콘을 누르면 다시 표시돼.':'';
        info.hidden=!info.textContent;
    }
    async function update(force){
        const ticket=++request;
        const result=await avatarFiles(force);
        if(ticket!==request||!p.isConnected||refreshPersons!==update)return;
        files=result;render();
    }
    refreshPersons=update;
    search.oninput=render;
    void update(true);
    if(ctx().mainApi!=='openai'||Number(ctx().powerUserSettings.persona_description_position)!==0)
        hint(p,'설명 교체는 채팅 완성의 프롬프트 방식에서 지원해. 그 외에는 추가 설명만 적용돼.');
}
// The character shortcut goes directly to the host popup, with no panel behind it.
const editorButtons=new Map();
function openEditorVersions(person){
    const c=ctx(),index=person?3:4;
    if(!person){
        const editing=document.getElementById('avatar_url_pole')?.value;
        if(c.menuType==='create'||c.groupId!=null||!card(c)||(editing&&editing!==card(c).avatar)){
            throw Error('이 캐릭터의 1인 채팅을 먼저 열어 줘.');
        }
    }
    if(person&&!avatar())throw Error('페르소나를 먼저 선택해 줘.');
    if(!key(c))throw Error('대체 설명을 적용할 채팅을 먼저 열어 줘.');
    if(!person&&(panel.hidden||tab!==4)){
        return openDescriptions({trigger:editorButtons.get(false)});
    }
    const current=main?.querySelector('.alt-trigger');
    if(panel.hidden||tab!==index||current?.dataset.subject!==subject(person)){
        open(index,'기본 편집창');
    }
    // A cancelled unsaved-edits prompt leaves the previous tab in place.
    if(tab!==index||altView)return;
    main?.querySelector('.alt-trigger')?.click();
}
function mountEditorButtons(){
    if(!host)return;
    const media=document.getElementById('character_open_media_overrides');
    const expand=document.querySelector?.('.editor_maximize[data-for="persona_description"]');
    for(const [person,anchor] of [[false,media],[true,expand]]){
        let b=editorButtons.get(person);
        if(!anchor?.parentElement){
            b?.remove();
            continue;
        }
        if(!b){
            b=button(null,'대체 설명',()=>openEditorVersions(person),'menu_button');
            b.id=person?'remote-persona-versions':'remote-character-versions';
            b.title=person?'페르소나 대체 설명':'캐릭터 대체 설명';
            b.setAttribute('aria-label',b.title);
            b.style.cssText='flex:none;align-self:center;margin-inline-start:3px;width:auto;height:auto;min-height:36px;padding:4px 8px;white-space:nowrap;font:inherit;font-size:.875em;touch-action:manipulation';
            if(window.matchMedia?.('(pointer:coarse), (max-width:600px)')?.matches)b.style.minHeight='44px';
            editorButtons.set(person,b);
        }
        if(anchor.nextElementSibling!==b)anchor.parentElement.insertBefore(b,anchor.nextSibling);
    }
}
let altView;
function releaseAlternates(){
    altView?.observer?.disconnect();
    altView?.cleanup();
    altView=null;
}
function showAlternates({person,base,edit,versions,id,choices,refresh,guard,canReplace,apply,text,note,trigger}){
    guard();
    const page=main,scroll=page.scrollTop;
    const previous=Array.from(page.children).filter(el=>!el.hidden);
    for(const el of previous)el.hidden=true;
    const view=node('div',page,'','alternates');
    const top=node('div',view,'','alt-header');
    const list=node('div',view,'','alt-list');
    const current=edit.values?.description??base;
    let editor,dirty=false,timer;
    const requests=new WeakMap();
    function canLeave(){
        return !dirty||confirm('저장하지 않은 버전 편집을 버릴까?');
    }
    function dismiss(){
        if(!canLeave())return;
        if(editor)return cancel();
        releaseAlternates();
        view.remove();
        for(const el of previous)el.hidden=false;
        page.scrollTop=scroll;
        trigger.focus({preventScroll:true});
        status('현재 채팅에 적용');
    }
    const counters=new WeakMap();
    const observer=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
        for(const e of entries)if(e.isIntersecting){
            observer.unobserve(e.target);
            counters.get(e.target)?.();
        }
    },{root:page}):null;
    altView={observer,dismiss,canLeave,cleanup:()=>clearTimeout(timer)};
    async function count(target,value){
        if(!target.isConnected)return;
        const request={};
        requests.set(target,request);
        let n;
        try{n=await ctx().getTokenCountAsync?.(value);}catch{}
        if(target.isConnected&&requests.get(target)===request)target.textContent=n==null?value.length+'자':n+' 토큰';
    }
    function use(version,message){
        const original=version.source==='원본';
        releaseAlternates();
        page.scrollTop=scroll;
        apply(original?'':version.name,original?{}:{description:version.description},
            message||(original?'이 방에 원본 설명을 적용했어.':'이 방에 설명을 적용했어.'));
        main.querySelector('.alt-trigger')?.focus({preventScroll:true});
    }
    const back=button(top,'설명 편집',dismiss,'alt-back');
    back.prepend(icon(back,'back'));
    const plus=button(top,'새 버전',b=>startEdit({name:'',description:''},b),'primary');
    plus.prepend(icon(plus,'plus'));
    function render(focusName){
        observer?.disconnect();
        list.replaceChildren();
        const active=choices.find(v=>v.description===current&&v.name===edit.name);
        const original={name:'원본 설명',description:base,source:'원본'};
        const selected=active||(!edit.name&&current===base?original:
            {name:edit.name||'이 방의 설명',description:current,source:'이 방'});
        let focus;
        const others=[original,...choices].filter(v=>v!==selected);
        for(const version of [selected,...others]){
            const applied=version===selected,remote=version.source==='Remote';
            const item=node('section',list,'','alt-card'+(applied?' active':''));
            const head=row(item);
            node('strong',head,version.name,'grow');
            if(applied)node('span',head,'✓ 적용 중','alt-active');
            const meta=row(item);
            node('small',meta,remote?'Remote 공용':version.source,'grow');
            const tokens=node('small',meta,'','alt-tokens');
            if(observer){
                counters.set(item,()=>count(tokens,version.description));
                observer.observe(item);
            }else void count(tokens,version.description);
            const preview=node('div',item,version.description||'설명 없음','alt-preview');
            const actions=node('div',item,'','alt-actions');
            if(version.description.length>80||version.description.split('\n',4).length>3){
                preview.classList.add('collapsed');
                const more=button(actions,'더보기',b=>{
                    const folded=preview.classList.toggle('collapsed');
                    b.textContent=folded?'더보기':'접기';
                    b.setAttribute('aria-expanded',String(!folded));
                    if(folded)item.scrollIntoView({block:'nearest'});
                },'plain');
                more.setAttribute('aria-expanded','false');
            }
            const editButton=button(actions,remote?'편집':'복사해서 편집',b=>startEdit(version,b),'edit-version');
            if(remote&&version.name===focusName)focus=editButton;
            if(!applied)button(actions,'이 방에 적용',()=>{if(canReplace())use(version);},'alt-use primary');
        }
        status('이 방에 적용해도 다른 채팅의 설명은 바뀌지 않아.');
        page.scrollTop=0;
        if(focus){
            focus.closest('section').scrollIntoView({block:'nearest'});
            focus.focus({preventScroll:true});
        }else back.focus({preventScroll:true});
    }
    function cancel(){
        const {origin,y,form}=editor;
        clearTimeout(timer);
        form.remove();
        editor=null;dirty=false;
        top.hidden=list.hidden=false;
        page.scrollTop=y;
        origin.focus({preventScroll:true});
        status('현재 채팅에 적용');
    }
    function startEdit(version,origin){
        guard();
        const remote=version.source==='Remote';
        const savedKey=remote?JSON.stringify(version.name):null;
        const form=node('section',view,'','alt-card editing');
        editor={form,origin,y:page.scrollTop};
        top.hidden=list.hidden=true;
        const head=row(form);
        node('strong',head,remote?'공용 버전 편집':version.source?'복사해서 편집':'새 공용 버전','grow');
        button(head,'취소',dismiss);
        const title=input(form,'버전 이름',version.name);
        title.placeholder='버전 이름 입력';
        title.setAttribute('aria-label','대체 설명 이름');
        if(!remote&&Object.hasOwn(versions,JSON.stringify(version.name))){
            const copyName=version.name+' 복사본';
            title.value=copyName;
            for(let i=2;Object.hasOwn(versions,JSON.stringify(title.value));i++)title.value=copyName+' '+i;
        }
        const body=input(form,'설명',version.description,true);
        body.placeholder='설명 입력';
        body.setAttribute('aria-label','대체 설명 본문');
        if(!version.source)button(form,'현재 설명 가져오기',()=>{
            if(body.value&&body.value!==text.value&&!confirm('작성 중인 내용을 현재 설명으로 바꿀까?'))return;
            body.value=text.value;
            body.oninput();
            body.focus();
        },'plain');
        const meta=row(form);
        if(remote)button(meta,'공용 버전 삭제',()=>{
            guard();
            if(!confirm('이 공용 버전을 삭제할까? 이미 적용한 채팅의 설명은 유지돼.'))return;
            delete versions[savedKey];
            save();refresh();cancel();render();
            status('공용 버전을 삭제했어. 이 방의 설명은 그대로야.');
        },'warn');
        const tokens=node('small',meta,'','alt-tokens');
        void count(tokens,body.value);
        const initialName=title.value;
        function changed(){dirty=title.value!==initialName||body.value!==version.description;}
        title.oninput=changed;
        body.oninput=()=>{
            changed();clearTimeout(timer);requests.delete(tokens);
            const value=body.value;
            tokens.textContent='…';
            timer=setTimeout(()=>{if(body.isConnected)void count(tokens,value);},350);
        };
        function commit(alsoApply){
            guard();
            const label=title.value.trim(),k=JSON.stringify(label);
            if(!label||k!==savedKey&&Object.hasOwn(versions,k)){
                title.focus();title.select();
                throw Error(!label?'버전 이름을 입력해 줘.':'같은 이름의 버전이 있어. 다른 이름을 입력해 줘.');
            }
            if(alsoApply&&!canReplace())return;
            const description=body.value;
            const data={...(savedKey?versions[savedKey]:{}),description};
            if(savedKey&&savedKey!==k)delete versions[savedKey];
            versions[k]=data;
            settings().versions[id]=versions;
            save();refresh();dirty=false;
            if(alsoApply)return use({name:label,description},'공용 버전에 저장하고 이 방에 적용했어.');
            cancel();render(label);
            status('공용 버전에만 저장했어. 이 방의 설명은 그대로야.');
        }
        const actions=node('div',form,'','alt-actions');
        button(actions,'공용에만 저장',()=>commit(false),'alt-save');
        button(actions,'저장 후 이 방에 적용',()=>commit(true),'primary');
        page.scrollTop=0;
        (remote?body:title).focus({preventScroll:true});
        if(!remote)title.select();
        status('공용 버전은 다른 채팅에서도 불러올 수 있어.');
    }
    render();
}
function profilesPage(person){
    if(person){
        personaPicker();
        if(!avatar())return;
    }else if(ctx().groupId!=null || !card())return hint(box('캐릭터'),'대체 설명은 1인 채팅에서만 쓸 수 있어.');
    const p=node('section',main,'','description-editor');
    const base=original(person).description,edit=draft(person),id=subject(person),chat=key();
    const versions=settings().versions[id]??={};
    const choices=[];
    const heading=row(p);
    node('strong',heading,'이 방의 설명','grow');
    const trigger=button(heading,'대체 설명 목록',()=>{
        if(person)return showAlternates({person,base,edit,versions,id,choices,refresh,guard,canReplace,apply,text,note,trigger});
        return openDescriptions({trigger,editor:{text,name,note,guard},finish:used=>{
            if(!trigger.isConnected)return;
            if(used){
                rerender('이 방의 설명을 바꿨어.');
                main?.querySelector('.alt-trigger')?.focus({preventScroll:true});
            }else refresh();
        }});
    },'alt-trigger');
    trigger.dataset.subject=id;
    trigger.title=person?'페르소나 대체 설명':'캐릭터 대체 설명';
    const line=row(p);
    const picker=select(line,null,[],'',k=>{
        if(!k)return;
        const version=choices[Number(k)];
        if(!version)return;
        if(!canReplace()){picker.value='';return;}
        apply(version.name,{description:version.description},version.source+'에서 이 방으로 불러왔어.');
    });
    picker.setAttribute('aria-label','버전 선택 즉시 이 방에 적용');
    function refresh(){
        choices.length=0;
        for(const [k,values] of Object.entries(versions)){
            const title=readUI('버전 이름',()=>JSON.parse(k));
            if(typeof title==='string'&&title)choices.push({name:title,source:'Remote',description:values?.description??base});
        }
        choices.push(...externalVersions(person));
        picker.replaceChildren();
        picker.add(new Option('버전 선택 시 바로 적용','',false,true));
        choices.forEach((v,i)=>picker.add(new Option(v.source+' · '+v.name,String(i))));
        picker.hidden=!choices.length;
    }
    button(line,'원본 복원',()=>{
        if(canReplace())apply('',{},'원본 설명으로 복원했어.');
    },'alt-reset');
    const name=input(p,'버전 이름',edit.name||'');
    name.placeholder='공용 버전으로 저장할 때 필수';
    name.setAttribute('aria-label','버전 이름');
    refresh();
    node('label',p,person?'페르소나 설명':'캐릭터 설명');
    const text=input(p,null,edit.values?.description??base,true);
    text.setAttribute('aria-label',person?'페르소나 설명':'설명');
    text.rows=5;
    const note=input(p,'이 방에서만 추가할 설명',edit.note||'',true);
    note.rows=2;note.classList.add('note');
    note.setAttribute('aria-label','이 방에서만 추가할 설명');
    const startText=text.value,startName=name.value;
    function guard(){
        if(chat!==key()||id!==subject(person))throw Error('대상이 바뀌었어. 탭을 다시 열어 줘.');
        if(!person){
            const latest=draft(false);
            if(latest.values?.description!==edit.values?.description||latest.note!==edit.note||latest.name!==edit.name)
                throw Error('기본 편집창에서 이 방의 설명이 바뀌었어. 캐릭터 탭을 다시 열어 줘.');
        }
    }
    function canReplace(){
        guard();
        return (text.value===startText&&name.value===startName)||confirm('편집 중인 설명과 버전 이름을 바꿀까? 추가 설명은 유지돼.');
    }
    function apply(label,values,message){
        guard();
        storeDraft(person,{name:label,values,note:note.value});
        if(!person)syncRoomEditor(true);
        rerender(message);
    }
    function values(){return text.value===base?{}:{description:text.value};}
    const info=row(p);
    const originalView=node('details',info,'','original grow');
    node('summary',originalView,'원본 보기');node('pre',originalView,base);
    if(ctx().getTokenCountAsync)button(info,'토큰 수 확인',async b=>{
        const total=await ctx().getTokenCountAsync([text.value,note.value].filter(Boolean).join('\n\n'));
        if(b.isConnected)status(total+' 토큰');
    },'plain');
    const ops=node('div',p,'','wrap save-actions');
    button(ops,'이 방에 저장',()=>apply(name.value.trim(),values(),'이 방에 저장했어.'),'primary');
    button(ops,'공용 저장 후 적용',()=>{
        guard();
        const title=name.value.trim(),k=JSON.stringify(title);
        if(!title)throw Error('버전 이름을 입력해 줘.');
        if(versions[k]&&!confirm('기존 Remote 공용 버전을 덮어쓸까?'))return;
        const next={...versions[k]};
        delete next.description;
        versions[k]={...next,...values()};
        settings().versions[id]=versions;
        apply(title,values(),'Remote 공용 버전과 현재 방에 저장했어.');
    });
    details(p,'저장된 설명 미리보기',effective(person).description);
}

// Browser-only view state, discarded on chat switches. Never saved with a chat.
const loreViews=new Map();
function loreState(){
    if(!loreViews.has(view))loreViews.set(view,{query:'',book:'',filter:'',expanded:new Map(),limits:new Map(),scroll:0});
    return loreViews.get(view);
}
function entryMode(e){
    return e.constant?'상시':e.vectorized?'벡터':'키워드';
}
function modeLight(parent,mode){
    const dot=node('span',parent,'','light');
    dot.dataset.mode=mode;
    dot.title=mode;
    dot.setAttribute('aria-hidden','true');
    return dot;
}
function entryTitle(e){
    return e.comment?.trim()||e.key?.join(', ')||'제목 없음';
}
function switchButton(parent,label,on,change){
    function paint(value){
        on=value;
        toggle.className='power '+(value?'enabled':'disabled');
        toggle.textContent=value?'ON':'OFF';
        toggle.setAttribute('aria-checked',String(value));
        toggle.setAttribute('aria-label',label);
        toggle.title=label+' · '+(value?'끄기':'켜기');
    }
    const toggle=button(parent,'',()=>{
        const next=!on;
        change(next);
        paint(next);
    });
    toggle.setState=paint;
    toggle.setAttribute('role','switch');
    paint(on);
    return toggle;
}
const bookName=name=>name===gen.localBook?'이 방 전용':name;
function setMembership(r,field,name,include){
    const names=new Set(r[field]);
    if(include)names.add(name);else names.delete(name);
    if(names.size)r[field]=[...names];else delete r[field];
}
function clearLocalBook(r){
    delete r.added;
    setMembership(r,'excluded',gen.localBook,false);
    for(const ui of loreViews.values()){
        if(ui.book===gen.localBook)ui.book='';
        ui.expanded.delete(gen.localBook);
        ui.limits.delete(gen.localBook);
    }
}
function refreshBooks(ui){
    ui.scroll=main.scrollTop;
    save();
    draw();
}
function bookSwitch(parent,r,name,ui){
    const toggle=switchButton(parent,bookName(name)+' · 책 전체',!r.excluded?.includes(name),on=>{
        setMembership(r,'excluded',name,!on);
        refreshBooks(ui);
    });
    icon(toggle,'power');
}
// Read link metadata directly. An empty book has no rows in getSortedEntries().
function baseBooks(c){
    const links=new Map();
    function add(name,source){
        if(!name)return;
        if(!links.has(name))links.set(name,[]);
        links.get(name).push(source);
    }
    add(c.chatMetadata?.[worldInfo.METADATA_KEY||'world_info'],'채팅');
    add(c.powerUserSettings?.persona_description_lorebook,'페르소나');
    add(card(c)?.data?.extensions?.world,'캐릭터');
    const file=card(c)&&getCharaFilename(c.characterId);
    const extra=file&&worldInfo.world_info?.charLore?.find(item=>item.name===file);
    for(const name of extra?.extraBooks||[])add(name,'캐릭터 추가');
    for(const name of worldInfo.selected_world_info||[])add(name,'공용');
    return links;
}
// Export never links a book or removes the room's originals.
function exportLore(label,getRows,onCreate){
    const rev=revision,id=key();
    const section=box(''),form=node('details',section);
    section.classList.add('lore-export');
    node('summary',form,label);
    form.ontoggle=()=>{
        if(!form.open||form.childElementCount>1)return;
        const names=[...gen.bookNames()].sort((a,b)=>a.localeCompare(b,'ko'));
        const choices=[['','새 책 만들기'],...names.map(name=>[name,'기존 책에 추가 · '+name])];
        const target=select(form,'저장할 곳',choices,'',name=>{newBook.hidden=!!name;});
        target.setAttribute('aria-label','저장할 곳');
        const newBook=node('div',form);
        const title=input(newBook,'새 책 이름');
        title.setAttribute('aria-label','새 책 이름');
        title.placeholder='월드인포 목록에 표시할 이름';
        hint(form,'현재 내용을 복사해. 이 방의 원본과 연결 설정은 그대로야. 연결된 책에 추가하면 두 번 적용될 수 있어.');
        const result=node('small',form);
        result.setAttribute('role','status');
        button(form,'월드인포로 저장',async b=>{
            const valid=()=>revision===rev&&key()===id&&b.isConnected;
            if(!valid()||b.disabled)return;
            const create=!target.value,name=target.value||title.value.trim().replace(/\.json$/i,'').trim();
            const rows=structuredClone(getRows());
            if(!name)throw Error('새 책 이름을 입력해 줘.');
            if(!create&&!confirm('‘'+name+'’에 엔트리 '+rows.length+'개를 추가할까? 기존 항목은 그대로 남아.'))return;
            b.disabled=target.disabled=title.disabled=true;
            result.textContent='저장 중…';
            try{
                const refreshed=await saveCopies(name,create,rows,valid);
                if(!valid())return;
                const message='‘'+name+'’에 '+rows.length+'개 저장했어.';
                result.textContent=message+(refreshed?'':' 책 목록을 새로고침해 줘.');
                if(create){
                    target.add(new Option('기존 책에 추가 · '+name,name));
                    title.value='';
                    if(refreshed)onCreate?.();
                }
                status(result.textContent);
            }catch(error){
                if(valid()){
                    result.textContent='';throw error;
                }
            }finally{b.disabled=target.disabled=title.disabled=false;}
        },'primary');
    };
}
function manageBooks(r,ui,rev){
    const c=ctx(),base=baseBooks(c),available=new Set(gen.bookNames());
    const linked=new Set([...(r.added?.length?[gen.localBook]:[]),...(r.books||[]),...base.keys()]);
    const choices=[...available].filter(n=>!linked.has(n)).sort((a,b)=>a.localeCompare(b,'ko'));
    const p=box('이 방에 추가 연결');
    if(choices.length){
        const find=row(p);
        const q=input(find,null,ui.query);
        q.type='search';q.placeholder='책 검색';q.setAttribute('aria-label','책 검색');
        const pick=select(find,null,[],'',v=>{plus.disabled=!v;});
        pick.setAttribute('aria-label','추가할 월드인포 책');
        const plus=action(find,'plus','선택한 책 연결',()=>{
            const name=pick.value;
            if(!choices.includes(name))return;
            setMembership(r,'books',name,true);
            setMembership(r,'excluded',name,false);
            ui.query='';
            refreshBooks(ui);
        },'primary');
        q.oninput=()=>{
            ui.query=q.value;
            const match=choices.filter(n=>n.toLocaleLowerCase().includes(q.value.trim().toLocaleLowerCase()));
            pick.replaceChildren();
            if(match.length!==1)pick.add(new Option(match.length?'책 선택 ('+match.length+')':'검색 결과 없음','',false,true));
            for(const n of match)pick.add(new Option(n,n,false,match.length===1));
            plus.disabled=!pick.value;
        };
        q.oninput();
    }else hint(p,available.size?'모든 책이 연결돼 있어.':'추가할 월드인포 책이 없어.');
    caption.textContent=linked.size+'권 · '+[...linked].filter(n=>!r.excluded?.includes(n)).length+'권 사용 중';
    if(r.added?.length)exportLore('이 방 전용 '+r.added.length+'개 모두 월드인포로 저장',()=>r.added,()=>{ui.scroll=main.scrollTop;draw();});
    const list=box('연결된 책 · '+linked.size);
    if(!linked.size)hint(list,'연결된 책이 없어. 위에서 책을 골라 +를 눌러 줘.');
    for(const name of linked){
        const line=node('div',list,'','row linked-book');
        const manual=r.books?.includes(name),local=name===gen.localBook;
        const sources=[...(base.get(name)||[])];
        if(manual)sources.unshift('추가 연결');
        if(local)sources.push('전용 엔트리 '+r.added.length+'개');
        else if(!available.has(name))sources.push('원본 없음');
        icon(line,manual?'person':'book');
        const label=flex(line,bookName(name));
        node('small',label,sources.join(' · '));
        if(manual)action(line,'close',name+' · 추가 연결 해제',()=>{
            setMembership(r,'books',name,false);
            if(!base.has(name))setMembership(r,'excluded',name,false);
            refreshBooks(ui);
        });
        bookSwitch(line,r,name,ui);
    }
    // Older versions allowed excluding books before they were linked.
    const pending=r.excluded?.filter(n=>!linked.has(n));
    if(pending?.length){
        const old=box('연결되지 않은 책의 제외 설정');
        for(const name of pending){
            const line=row(old);
            flex(line,name);
            button(line,'제외 해제',()=>{
                setMembership(r,'excluded',name,false);
                refreshBooks(ui);
            });
        }
    }
    status('이 방에만 적용 · × 추가 연결 해제 · 원본 유지');
    main.scrollTop=ui.scroll;
    main.onscroll=()=>{if(revision===rev)ui.scroll=main.scrollTop;};
}
async function lore(rev){
    const r=room(),ui=loreState(),scope=view;
    main.classList.add('lore');
    const toolbar=node('div',main,'','lore-tools');
    const filters=node('div',toolbar,'','lore-tabs');
    for(const v of ['이번 응답','전체','이 채팅','책 관리']){
        const b=button(filters,v,()=>{view=v;open(5);},v===view?'on':'');
        if(v===view)b.setAttribute('aria-current','page');
    }
    headerAction('plus','이 채팅에 엔트리 추가',()=>editLore(gen.newEntry(),true),'add primary');
    if(r.added?.length===0){
        clearLocalBook(r);
        save();
    }
    if(scope==='책 관리')return manageBooks(r,ui,rev);
    const loading=hint(main,'월드인포를 읽고 있어…');
    const active=new Set(gen.lastActive());
    const all=scope==='이번 응답'&&!active.size?[]:await worldInfo.getSortedEntries();
    if(rev!==revision)return;
    loading.remove();
    // The generation hook skips muted extra books. Read them only for browsing.
    const muted=r.books?.filter(name=>r.excluded?.includes(name));
    if(muted?.length&&(scope!=='이번 응답'||active.size)){
        const available=new Set(gen.bookNames()),loaded=new Set(all.map(e=>e.world));
        for(const name of muted){
            if(!available.has(name)||loaded.has(name))continue;
            const rows=await gen.readBook(name);
            if(rev!==revision)return;
            for(const e of rows)all.push({...e,...r.entries?.[gen.loreId(e)],disable:true});
        }
    }
    const seen=new Set(),books=new Map();
    const triggers=scope==='이번 응답'?gen.lastTriggers():null;
    const byId=new Map();
    for(const group of triggers?.values()||[]){
        for(const ref of group)if(ref.book)byId.set(ref.book,null);
    }
    const legacy=scope==='이번 응답'&&r.added?.length&&!all.some(e=>e.world==='Remote · 이 채팅');
    for(const e of all){
        const k=gen.loreId(e);
        if(seen.has(k))continue;
        seen.add(k);
        if(byId.has(k))byId.set(k,e);
        if(scope==='이번 응답'&&!active.has(k)){
            if(!legacy||e.world!==gen.localBook)continue;
            const oldId=JSON.stringify(['Remote · 이 채팅',e.uid]);
            if(!active.has(oldId))continue;
            seen.add(oldId);
        }
        if(scope==='이 채팅'&&!r.entries?.[k]&&e.world!==gen.localBook)continue;
        if(!books.has(e.world))books.set(e.world,[]);
        books.get(e.world).push(e);
    }
    const names=[...books.keys()].sort((a,b)=>Number(b===gen.localBook)-Number(a===gen.localBook));
    if(!books.has(ui.book))ui.book='';
    const find=node('div',toolbar,'','find');
    const search=node('div',find,'','search-field');
    icon(search,'search');
    const q=input(search,null,ui.query);
    q.type='search';q.placeholder='엔트리 검색';q.setAttribute('aria-label','엔트리 검색');
    const pick=select(find,null,[['','모든 책'],...names.map(n=>[n,bookName(n)])],ui.book,v=>{
        ui.book=v;
        if(v)ui.expanded.set(v,true);
        refresh();
    });
    pick.setAttribute('aria-label','월드인포 책');
    const legend=node('div',toolbar,'','legend');
    const modes=[];
    for(const mode of ['상시','키워드','벡터']){
        const b=button(legend,'',()=>{ui.filter=ui.filter===mode?'':mode;refresh();});
        modeLight(b,mode);node('span',b,mode);modes.push([b,mode]);
    }
    const powerFilter=select(legend,null,[['','모든 상태'],['ON','ON만'],['OFF','OFF만']],ui.power||'',v=>{ui.power=v;refresh();});
    powerFilter.setAttribute('aria-label','ON/OFF 필터');
    const list=node('div',main,'','book-list');
    if(scope==='이번 응답'&&settings().tracker===false)hint(main,'추적이 꺼져 있어 마지막 기록을 표시해.');
    if(scope==='이번 응답'&&[...active].some(k=>!seen.has(k)))hint(main,'연결이 해제된 엔트리는 목록에서 빠져.');
    status(triggers?.size?'표시된 위치는 생성 시 검사한 내용에서 추정했어.':'이 채팅에만 적용 · 다음 응답부터 반영');
    let timer;
    q.oninput=()=>{
        ui.query=q.value;clearTimeout(timer);
        timer=setTimeout(()=>{if(revision===rev)refresh();},120);
    };
    function refresh(){
        if(ui.query.trim()||ui.filter||ui.power)ui.expanded.clear();
        ui.scroll=0;main.scrollTop=0;render();
    }
    function render(){
        list.replaceChildren();
        for(const [b,mode] of modes){
            b.classList.toggle('selected',ui.filter===mode);
            b.setAttribute('aria-pressed',String(ui.filter===mode));
        }
        const query=ui.query.toLocaleLowerCase().trim();
        const groups=[];
        let count=0;
        for(const name of ui.book?[ui.book]:names){
            const rows=books.get(name).filter(e=>{
                if(ui.filter&&entryMode(e)!==ui.filter)return false;
                if(ui.power&&ui.power!==(e.disable?'OFF':'ON'))return false;
                return !query||[e.comment,e.world,e.key,e.keysecondary,e.content].join(' ').toLocaleLowerCase().includes(query);
            });
            if(!rows.length)continue;
            groups.push([name,rows]);count+=rows.length;
        }
        caption.textContent=groups.length+'권 · '+count+'개';
        if(!count){
            const empty=node('div',list,'','empty');
            icon(empty,'book');
            if(ui.filter||ui.power||ui.book||query){
                node('b',empty,'조건에 맞는 엔트리가 없어');
                button(empty,'필터 초기화',()=>{
                    ui.query=q.value=ui.book=pick.value=ui.filter=ui.power=powerFilter.value='';
                    ui.expanded.clear();refresh();
                });
            }else{
                node('b',empty,scope==='이번 응답'?'이번 응답에 기록된 엔트리가 없어':scope==='이 채팅'?'이 방에서 변경한 엔트리가 없어':'연결된 책에 엔트리가 없어');
                button(empty,scope==='전체'?'책 관리 열기':'전체 엔트리 보기',()=>{view=scope==='전체'?'책 관리':'전체';open(5);});
            }
            return;
        }
        let updateFold;
        const searching=!!(query||ui.filter||ui.power);
        const defaults=searching||scope!=='전체'||count<=40;
        const opened=(name,i)=>ui.expanded.get(name)??(i===0||(defaults&&i<6));
        if(groups.length>1){
            const anyOpen=()=>groups.some(([n],i)=>opened(n,i));
            const foldBooks=action(caption,'down','모두 접기',()=>{
                const next=!anyOpen();
                for(const [n] of groups)ui.expanded.set(n,next);
                render();
            },'fold-books');
            updateFold=()=>{
                const any=anyOpen();
                foldBooks.title=any?'모두 접기':'모두 펼치기';
                foldBooks.setAttribute('aria-label',foldBooks.title);
                foldBooks.setAttribute('aria-expanded',String(any));
            };
            updateFold();
        }
        groups.forEach(([name,rows],i)=>{
            const section=node('section',list,'','book');
            const excluded=r.excluded?.includes(name);
            section.classList.toggle('muted',!!excluded);
            const bar=node('div',section,'','book-bar');
            const header=button(bar,'',()=>{
                const next=body.hidden;
                ui.expanded.set(name,next);
                expand(next);
                updateFold?.();
            },'book-heading');
            icon(header,'down');icon(header,'book');
            node('span',header,bookName(name),'book-title');
            const total=node('span',header,'','book-total');
            let enabled=rows.reduce((n,e)=>n+Number(!e.disable),0);
            function updateTotal(){total.textContent=excluded?rows.length+'개':enabled+' / '+rows.length+' ON';}
            updateTotal();
            bookSwitch(bar,r,name,ui);
            const body=node('div',section,'','entries');
            let shown=0;
            function expand(value){
                body.hidden=!value;
                header.setAttribute('aria-expanded',String(value));
                if(value&&!shown)more(ui.limits.get(name)||32);
            }
            function more(limit){
                const end=Math.min(rows.length,limit);
                for(;shown<end;shown++)entryRow(rows[shown]);
                if(shown<rows.length)button(body,'더 보기 · '+shown+' / '+rows.length,b=>{
                    b.remove();ui.limits.set(name,shown+32);more(shown+32);
                },'more');
            }
            function entryRow(e){
                const k=gen.loreId(e),local=e.world===gen.localBook;
                const line=node('div',body,'','entry');
                const label=entryTitle(e),mode=entryMode(e);
                const edit=button(line,'',()=>editLore(e),'entry-edit');
                edit.setAttribute('aria-label',label+' · '+mode+' · 수정');
                modeLight(edit,mode);
                const copy=node('span',edit,'','entry-copy');
                if(triggers&&mode==='키워드'){
                    const title=e.comment?.trim()||'엔트리 #'+e.uid;
                    node('strong',copy,title);
                    const refs=triggers.get(k);
                    const descriptions=[];
                    if(!refs?.length)node('small',copy,'활성 위치 확인 불가');
                    for(const [i,ref] of (refs||[]).entries()){
                        const info=describeTrigger(ref,i?e.keysecondary:e.key,ctx(),byId);
                        const detail=node('small',copy,'','trigger-source');
                        const origin=(i?'보조 · ':'')+info.label;
                        node('span',detail,origin,'trigger-label');
                        if(info.hit){
                            const excerpt=node('span',detail,'','trigger-excerpt');
                            node('span',excerpt,info.before||'');
                            node('mark',excerpt,info.hit);
                            node('span',excerpt,info.after||'');
                        }
                        descriptions.push([origin,info.hit].filter(Boolean).join(' '));
                    }
                    edit.setAttribute('aria-label',[title,...descriptions,'수정'].join(' · '));
                }else{
                    node('strong',copy,label);
                    const keys=[...(e.key||[]),...(e.keysecondary||[])].join(' · ');
                    node('small',copy,mode+' · 순서 '+(e.order??100)+(mode!=='상시'&&keys?' · '+keys:''));
                }
                const undo=button(line,'',()=>{
                    const patch=r.entries?.[k];
                    if(!patch)return;
                    if(Object.keys(patch).some(key=>key!=='disable')&&!confirm('이 방에서 바꾼 내용과 ON/OFF를 모두 원본으로 되돌릴까?'))return;
                    delete r.entries[k];save();ui.scroll=main.scrollTop;open(5);
                },'undo');
                icon(undo,'undo');
                undo.title='이 방의 변경 취소';undo.setAttribute('aria-label',label+' · 원본 복원');
                const toggle=switchButton(line,label+' · 이 채팅',!e.disable,on=>{
                    if(excluded)throw Error('책을 먼저 켜 줘.');
                    if(local){
                        const target=r.added?.find(x=>x.uid===e.uid);
                        if(!target)throw Error('이 방의 엔트리를 찾지 못했어.');
                        target.disable=!on;
                    }else (r.entries??={})[k]={...r.entries[k],disable:!on};
                    e.disable=!on;enabled+=on?1:-1;
                    save();updateTotal();mark();
                    status('이 방에서 '+(on?'켰어.':'껐어.')+' 다음 응답부터 반영돼.');
                    if(ui.power)render();
                });
                toggle.disabled=!!excluded;
                function mark(){
                    line.classList.toggle('off',!!e.disable);
                    const changed=!local&&!!r.entries?.[k];
                    line.classList.toggle('overridden',changed);
                    undo.hidden=!changed;
                }
                mark();
            }
            expand(opened(name,i));
        });
    }
    render();
    main.scrollTop=ui.scroll;
    main.onscroll=()=>{if(revision===rev)ui.scroll=main.scrollTop;};
}
function editLore(e,fresh=false){
    const r=room(),local=e.world===gen.localBook;
    if(local&&!fresh){
        // The scanned view strips decorators and forces disable on muted books.
        e=r.added?.find(x=>x.uid===e.uid);
        if(!e)throw Error('이 방의 엔트리를 찾지 못했어.');
        e={...e,world:gen.localBook};
    }
    loreState().scroll=main.scrollTop;
    revision++;
    main.onscroll=null;
    main.scrollTop=0;
    panelTitle.querySelector('.add')?.remove();caption.textContent='';
    main.classList.remove('lore');
    main.replaceChildren();
    const back=button(main,'',()=>open(5),'back');
    icon(back,'back');node('span',back,view+' 목록');
    const p=box(fresh?'이 방에 엔트리 추가':bookName(e.world));
    const controls=row(p);
    flex(controls,'이 채팅에서 사용');
    let enabled=!e.disable;
    const excluded=room().excluded?.includes(e.world);
    const power=switchButton(controls,'이 채팅에서 사용',!excluded&&enabled,v=>{enabled=v;});
    power.disabled=!!excluded;
    if(excluded)hint(p,'책이 꺼져 있어. 책을 켜면 개별 설정이 적용돼.');
    const title=input(p,'제목',e.comment||'');
    const mode=select(p,'활성화 방식',['상시','키워드','벡터'],entryMode(e),syncMode);
    const keys=input(p,'기본 키워드 · 쉼표로 구분',keyText(e.key));
    const secondary=input(p,'조건 키워드 · 쉼표로 구분',keyText(e.keysecondary));
    secondary.setAttribute('aria-label','조건 키워드');
    const condition=select(p,'조건 방식',conditions,conditionOf(e),()=>{});
    condition.setAttribute('aria-label','조건 방식');
    const note=hint(p,'');
    function syncMode(){
        note.textContent=mode.value==='상시'?'상시 모드에서는 키워드 조건을 검사하지 않아.'
            :'기본 키워드가 맞을 때 조건을 검사해. 조건 키워드를 비우면 기본 키워드만 사용해.';
    }
    syncMode();
    const content=input(p,'내용',e.content||'',true);
    content.rows=9;
    const pos=select(p,'삽입 위치', [['0','캐릭터 앞'],['1','캐릭터 뒤'],['2','작가 노트 앞'],['3','작가 노트 뒤'],['4','깊이 지정'],['5','대화 예시 앞'],['6','대화 예시 뒤'],['7','아웃렛']],String(e.position??0),()=>{});
    const orderField=input(p,'순서 · 같은 분류에서 큰 숫자부터',e.order??100);
    orderField.type='number';orderField.setAttribute('aria-label','순서');
    const depth=input(p,'깊이',e.depth??4);
    depth.type='number';depth.min='0';
    function readPatch(){
        const activation=activationPatch(e,keys.value,secondary.value,condition.value,orderField.value);
        const patch={...activation,comment:title.value,constant:mode.value==='상시',
            vectorized:mode.value==='벡터',content:content.value,position:Number(pos.value),depth:Math.max(0,Number(depth.value)||0)};
        if(!excluded&&(fresh||enabled!==!e.disable))patch.disable=!enabled;
        return patch;
    }
    if(local)exportLore('이 엔트리를 월드인포로 저장',()=>[{...e,...readPatch()}]);
    const ops=node('div',main,'','wrap editor-actions'),k=gen.loreId(e);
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
        const patch=readPatch();
        if(fresh)(r.added??=[]).push({...e,...patch});
        else if(e.world===gen.localBook)Object.assign(r.added.find(x=>x.uid===e.uid),patch);
        else (r.entries??={})[k]={...r.entries[k],...patch};
        save();
        if(fresh){view='이 채팅';loreViews.delete(view);}
        open(5);
    },'primary');
    action(ops,'close','취소',()=>open(5));
    if(!fresh&&e.world===gen.localBook)action(ops,'trash','엔트리 삭제',()=>{
        const last=r.added.length===1;
        if(!confirm(last?'마지막 엔트리를 지우면 이 방 전용 책도 사라져. 삭제할까?':'이 방의 엔트리를 삭제할까?'))return;
        r.added=r.added.filter(x=>x.uid!==e.uid);
        if(!r.added.length)clearLocalBook(r);
        save();open(5);
    },'warn');
}
let qrState={set:'',query:''};
// The composer and the chat bar have different hosts. Keep the drawer independent
// of the main panel, but use the same QR renderer, editor and filters.
let qrLauncher,qrButton,qrDrawer,qrBody;
function setQrOpen(open){
    if(!qrDrawer)return;
    if(open&&!panel.hidden&&close()===false)return;
    qrDrawer.hidden=!open;
    qrButton.setAttribute('aria-expanded',String(open));
    qrButton.title=open?'QR 접기':'QR 펼치기';
    qrButton.setAttribute('aria-label',qrButton.title);
    if(!open){
        qrBody.replaceChildren();
        return;
    }
    hideQuick();
    qrBody.replaceChildren();
    qrBody.scrollTop=0;
    if(!key())return hint(qrBody,'먼저 채팅방을 열어 줘.');
    try{qrList(box('Quick Reply',qrBody),false,true);}
    catch(e){setQrOpen(false);throw e;}
}
function mountQr(){
    const form=document.getElementById('send_form');
    if(!form||settings().qrPlacement==='bar'){
        unmountQr();
        return;
    }
    const left=document.getElementById('leftSendForm')||form;
    if(!qrLauncher){
        qrLauncher=node('div');
        qrLauncher.id='remote-qr-launch';
        const launch=qrLauncher.attachShadow({mode:'open'});
        addStyles(launch);
        qrButton=button(launch,'QR',()=>setQrOpen(qrDrawer.hidden),'qr-trigger');
        qrDrawer=node('div');
        qrDrawer.id='remote-qr-drawer';
        const scope=qrDrawer.attachShadow({mode:'open'});
        addStyles(scope);
        qrBody=node('main',scope);
        qrBody.setAttribute('aria-label','Quick Reply');
        qrBody.onkeydown=e=>{if(e.key!=='Escape')e.stopPropagation();};
        setQrOpen(false);
    }
    if(qrLauncher.parentElement!==left)left.append(qrLauncher);
    if(qrDrawer.parentElement!==form)form.insertBefore(qrDrawer,form.firstChild||null);
}
function unmountQr(){
    qrLauncher?.remove();
    qrDrawer?.remove();
    qrLauncher=qrButton=qrDrawer=qrBody=null;
}
function qrList(p,onlyStars=false,drawer=false){
    const body=drawer?qrBody:main;
    const reload=()=>drawer?setQrOpen(true):open(6);
    const api=globalThis.quickReplyApi;
    if(!api)return hint(p,'실리태번 Quick Reply를 켜 줘.');
    const s=settings(),stars=new Set(s.stars);
    const starPairs=onlyStars?s.stars.map(savedPair).filter(pair=>pair.length):[];
    const sets=onlyStars?[...new Set(starPairs.map(([name])=>name))]:api.listSets();
    const ui=onlyStars?{set:'',query:''}:qrState;
    if(!sets.includes(ui.set))ui.set='';
    if(!onlyStars){
        p.classList.add('qr');
        const tools=node('div',p,'','qr-tools');
        const heading=drawer?node('div',tools,'','row qr-head'):null;
        if(drawer)node('strong',heading,'빠른 답장','grow');
        const filters=node('div',tools,'','find');
        const field=node('div',filters,'','search-field');icon(field,'search');
        const picker=select(filters,null,[['','모든 세트'],...sets],ui.set,v=>{
            ui.set=v;render();body.scrollTop=0;
        });
        picker.setAttribute('aria-label','QR 세트 선택');
        const search=input(field,null,ui.query);
        search.type='search';search.placeholder='QR 검색';
        search.setAttribute('aria-label','세트 · QR 이름 검색');
        search.oninput=()=>{ui.query=search.value;collapsed.clear();filter();body.scrollTop=0;};
        if(drawer)p.classList.add('drawer-content');
        const createSet=async b=>{
            const n=prompt('새 QR 세트 이름')?.trim();
            if(!n)return;
            if(api.listSets().includes(n))throw Error('같은 이름의 세트가 있어.');
            b.disabled=true;
            try{
                await api.createSet(n,{});
                if(!b.isConnected)return;
                ui.set=n;ui.query='';reload();
            }finally{b.disabled=false;}
        };
        if(drawer){
            action(heading,'folderPlus','새 QR 세트 만들기',createSet);
            action(heading,'close','QR 닫기',()=>setQrOpen(false));
        }else headerAction('folderPlus','새 QR 세트 만들기',createSet,'create-set');
    }
    const list=node('div',p,'','qr-list');
    const groups=[],collapsed=new Set();
    const empty=hint(p,'');
    function filter(){
        const term=ui.query.trim().toLocaleLowerCase();
        let found=false;
        for(const {set,heading,lines,wrap,expander} of groups){
            const open=!collapsed.has(set);
            expander?.setAttribute('aria-expanded',String(open));
            const entire=!term||set.toLocaleLowerCase().includes(term);
            let match=false;
            for(const line of lines){
                const visible=entire||line.dataset.search.includes(term);
                line.hidden=!visible||!open;
                if(visible)match=true;
            }
            if(heading)wrap.hidden=heading.hidden=!match&&!entire;
            if(match||(heading&&entire))found=true;
        }
        empty.hidden=found;
        if(!found)empty.textContent=onlyStars?'QR 탭에서 별을 눌러 고정할 수 있어.':term?'검색 결과가 없어.':'폴더＋로 새 세트를 만들어 봐.';
    }
    function render(){
        list.replaceChildren();
        groups.length=0;
        const chats=new Set(api.listChatSets()),globals=new Set(api.listGlobalSets?.()||[]);
        for(const set of ui.set?[ui.set]:sets){
            const replies=onlyStars?starPairs.filter(([n])=>n===set).map(([,id])=>api.getQrByLabel(set,id)):
                api.getSetByName?.(set)?.qrList||api.listQuickReplies(set).map(label=>api.getQrByLabel(set,label));
            const info={set,lines:[]};
            groups.push(info);
            if(!onlyStars){
                info.wrap=node('div',list,'','qr-group');
                const group=node('div',info.wrap,'','qr-set');
                info.heading=group;
                info.expander=button(group,'',()=>{
                    if(collapsed.has(info.set))collapsed.delete(info.set);else collapsed.add(info.set);
                    filter();
                },'grow qr-name');
                icon(info.expander,'down');node('strong',info.expander,set);
                const mode=(label,on,fn)=>{
                    const b=button(group,label+' '+(on?'ON':'OFF'),async()=>{await fn();if(b.isConnected)render();},on?'on':'');
                    b.setAttribute('aria-pressed',String(on));b.setAttribute('aria-label',set+' · '+label);
                };
                if(api.toggleGlobalSet)mode('공용',globals.has(set),()=>api.toggleGlobalSet(set));
                mode('이 방',chats.has(set),()=>api.toggleChatSet(set));
                action(group,'plus',set+'에 QR 추가',()=>editQr(api,set,null,drawer));
            }
            for(const qr of replies){
                if(!qr)continue;
                const label=qr.label||qr.title||set;
                const k=JSON.stringify([set,qr.id??qr.label]),star=stars.has(k);
                const line=node('div',info.wrap||list,'','qr-row');
                line.dataset.search=[qr.label,qr.title].join(' ').toLocaleLowerCase();
                info.lines.push(line);
                const fav=button(line,star?'★':'☆',()=>{
                    if(stars.has(k))stars.delete(k);else stars.add(k);
                    s.stars=[...stars];save();
                    if(onlyStars){rerender();return;}
                    fav.textContent=stars.has(k)?'★':'☆';
                    fav.setAttribute('aria-pressed',String(stars.has(k)));
                },'star');
                fav.setAttribute('aria-label',label+' 즐겨찾기');fav.setAttribute('aria-pressed',String(star));
                const run=button(line,'',async b=>{
                    if(busy||isGenerating())throw Error('설정 적용이나 생성이 끝난 뒤 실행해 줘.');
                    b.disabled=true;
                    try{
                        const run=api.executeQuickReply(set,qr.id??qr.label);
                        if(drawer&&b.isConnected)setQrOpen(false);
                        await run;
                    }finally{b.disabled=false;}
                },'qr-run grow');
                icon(run,'play');node('span',run,label);
                run.setAttribute('aria-label',label+' 실행');
                action(line,'edit',label+' 편집',()=>editQr(api,set,qr,drawer));
            }
        }
        filter();
    }
    render();
}
function editQr(api,set,qr,drawer=false){
    if(!drawer)panelTitle.querySelector('.create-set')?.remove();
    const body=drawer?qrBody:main;
    const back=()=>drawer?setQrOpen(true):open(tab);
    const done=()=>drawer?setQrOpen(true):open(6);
    body.replaceChildren();
    body.scrollTop=0;
    const p=box(set,body);
    hint(p,'QR 내용은 세트를 사용하는 모든 방에 반영돼요.');
    const label=input(p,'버튼 이름',qr?.label||'');
    const msg=input(p,'메시지 또는 명령어',qr?.message||'',true);
    msg.rows=9;
    const ops=node('div',p,'','wrap');
    button(ops,'저장',async b=>{
        const name=label.value.trim();
        if(!name || (name!==qr?.label && api.listQuickReplies(set).includes(name)))throw Error('중복되지 않는 이름을 입력해 주세요.');
        b.disabled=true;
        try{
            if(qr)await api.updateQuickReply(set,qr.id??qr.label,{newLabel:name,message:msg.value});
            else await api.createQuickReply(set,name,{message:msg.value});
            if(b.isConnected)done();
        }finally{b.disabled=false;}
    },'primary');
    action(ops,'close','취소',back);
    if(qr)action(ops,'trash','공용 QR 삭제',async b=>{
        if(confirm('모든 방에서 쓰는 공용 QR을 삭제할까?')){
            await api.deleteQuickReply(set,qr.id??qr.label);
            if(b.isConnected)done();
        }
    },'warn');
}
function historyPage(){
    const rev=revision,id=key(),page=main;
    const namesById=new Map((promptManager?.serviceSettings?.prompts||[]).map(p=>[p.identifier,p.name]));
    const valid=()=>!!host&&revision===rev&&main===page&&key()===id;
    let pinnedOnly=false,shown=20;
    function changeHistory(op,message,question){
        if(!valid())return;
        if(busy||isGenerating())throw Error('생성이나 저장이 끝난 뒤 다시 시도해 줘.');
        if(question&&!confirm(question))return;
        return enqueue(async sameChat=>{
            if(!valid())return;
            status('기록 저장 중…');
            try{
                await editHistory(ctx(),op);
            }catch(err){
                if(sameChat()&&valid())render();
                throw err;
            }
            if(!sameChat()||!valid())return;
            const y=op.pin?page.scrollTop:0;
            render();
            page.scrollTop=y;
            status(message);
        });
    }
    function render(){
        const c=ctx(),rows=historyRows(c),limit=limitFor(c);
        const pins=rows.filter(r=>r.data.pinned),ordinary=rows.length-pins.length;
        if(!pins.length)pinnedOnly=false;
        const list=pinnedOnly?pins:rows;
        page.replaceChildren();
        caption.textContent='일반 '+ordinary+' · 고정 '+pins.length;
        const controls=node('div',page,'','history-controls');
        const tools=row(controls);
        const pick=select(tools,null,limits.map(n=>[String(n),n?'최근 '+n+'개':'무제한']),String(limit),async value=>{
            pick.value=String(limit);
            const next=Number(value);
            if(next===limit)return;
            const drop=next?ordinary-next:0;
            await changeHistory({limit:next},'이 채팅의 보관 개수를 바꿨어.',
                drop>0?'고정 기록은 유지하고 오래된 일반 기록 '+drop+'개를 삭제할까? 되돌릴 수 없어.':'');
        });
        pick.setAttribute('aria-label','이 채팅의 기록 보관 개수');
        const filter=action(tools,'pin','고정 기록만 보기',()=>{
            pinnedOnly=!pinnedOnly;shown=20;render();page.scrollTop=0;
        },'history-filter'+(pinnedOnly?' on':''));
        node('span',filter,pins.length+'개');
        filter.setAttribute('aria-pressed',String(pinnedOnly));
        filter.disabled=!pins.length;
        const clear=action(tools,'trash','기록 비우기',()=>{
            choices.hidden=!choices.hidden;
            clear.setAttribute('aria-expanded',String(!choices.hidden));
        },'history-clear warn');
        node('span',clear,'비우기');
        clear.disabled=!rows.length&&!c.chatMetadata?.stRemote?.pool?.length;
        clear.setAttribute('aria-expanded','false');
        const choices=node('div',controls,'','clear-choices');
        choices.hidden=true;
        hint(choices,'이 채팅의 생성 기록만 지워. 메시지와 스와이프, 월드인포는 그대로 남아.');
        const buttons=node('div',choices,'','wrap');
        if(pins.length&&ordinary)button(buttons,'고정 제외 비우기',()=>changeHistory(
            {clear:'ordinary'},'고정 기록만 남겼어.',
            '고정 '+pins.length+'개를 남기고 일반 기록 '+ordinary+'개를 지울까? 되돌릴 수 없어.'));
        button(buttons,pins.length?'고정 포함 전체 비우기':'전체 비우기',()=>changeHistory(
            {clear:'all'},'이 채팅의 생성 기록을 비웠어.',
            '이 채팅의 '+(pins.length?'고정 '+pins.length+'개를 포함한 ':'')+'생성 기록을 모두 지울까? 되돌릴 수 없어.'),'warn');
        if(limit&&ordinary>limit){
            const notice=row(controls);
            flex(notice,'새 기록이 저장되면 고정 외 최근 '+limit+'개만 남아.');
            button(notice,'지금 정리',()=>changeHistory({},'오래된 기록을 정리했어.',
                '오래된 일반 기록 '+(ordinary-limit)+'개를 지울까? 되돌릴 수 없어.'));
        }
        status('이 채팅에만 적용 · 스와이프별 1개 · 고정은 한도 제외');
        if(!list.length)hint(box('응답별 생성 기록'),settings().history===false?
            '생성 기록이 꺼져 있어. 설정의 저장 및 복원에서 켤 수 있어.':'새 응답을 생성하면 여기에 기록돼.');
        let cursor=0;
        function more(){
            while(cursor<shown&&cursor<list.length){
                const row=list[cursor++];
                const {i,n,m,data}=row;
                const rec=gen.recordOf(m,n);
                const p=box('');p.classList.add('history-item');
                const top=node('div',p,'','row');
                const title='#'+i+' · 스와이프 '+(n+1);
                node('h3',top,title+'　'+(rec?.model||''),'grow');
                const pin=action(top,'pin',title+(data.pinned?' 고정 해제':' 고정'),()=>{
                    const drop=data.pinned&&limit&&ordinary>=limit;
                    return changeHistory({pin:row},data.pinned?'고정을 해제했어.':'이 기록을 고정했어.',
                        drop?'고정을 해제하면 오래된 일반 기록 '+(ordinary+1-limit)+'개가 삭제돼. 이 기록도 삭제될 수 있어. 계속할까?':'');
                },'history-pin'+(data.pinned?' on':''));
                pin.setAttribute('aria-pressed',String(!!data.pinned));
                if(!rec){hint(p,'저장된 조합을 찾을 수 없어.');continue;}
                const previous=list[cursor];
                const prev=previous&&gen.recordOf(previous.m,previous.n);
                renderRecord(p,rec,prev,m,n);
            }
            if(cursor<list.length)button(page,'이전 기록 더 보기',b=>{b.remove();shown+=20;more();},'more');
        }
        more();
    }
    function renderRecord(p,rec,prev,m,n){
        hint(p,[rec.profile,rec.preset,personaNames()[rec.avatar],rec.persona,rec.character].filter(Boolean).join(' · '));
        hint(p,(m.swipes?.[n]||m.mes||'').slice(0,100));
        const names=Object.entries(rec.toggles||{}).filter(([,v])=>v).map(([id])=>namesById.get(id)||id);
        details(p,'활성 토글 '+names.length+'개 · 월드인포 '+ (rec.count??rec.active?.length??0)+'개',names.join('\n'));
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
    render();
}
let settingsTab=0;
function optionsPage(){
    const s=settings();
    const nav=node('div',main,'','lore-tabs settings-tabs');
    const sections=['화면','탑바','저장 및 복원'].map((name,i)=>{
        const b=button(nav,name,()=>{settingsTab=i;open(8);},i===settingsTab?'on':'');
        if(i===settingsTab)b.setAttribute('aria-current','page');
        const section=node('div',main,'','options');
        section.hidden=i!==settingsTab;
        return section;
    });
    const [display,barOptions,storage]=sections;
    const p=box('화면 구성',display);
    const floating=box('플로팅 아이콘',display);
    const layout=node('div',p,'','inline-field');
    select(layout,'표시 방식',[['both','탑바 + 플로팅'],['bar','탑바만'],['float','플로팅만']],s.mode,v=>{s.mode=v;s.fold=false;position();refreshBar();save();});
    select(node('div',p,'','inline-field'),'탑바 위치',[['inline','채팅 바로 위'],['fixed','화면 위에 고정']],s.placement||'inline',v=>{
        s.placement=v;mountDock();refreshBar();save();rerender();
    });
    select(node('div',p,'','inline-field'),'QR 버튼 위치',[['input','입력창 왼쪽'],['bar','탑바']],s.qrPlacement||'input',v=>{
        s.qrPlacement=v;
        if(v==='bar')s.hide=s.hide?.filter(i=>i!==6);
        mountQr();save();rerender();
    });
    select(node('div',p,'','inline-field'),'테마',[['auto','실리태번에 맞춤'],['light','라이트'],['dark','다크']],s.theme||'auto',v=>{
        s.theme=v;syncTheme();save();
    });
    const warning=node('div',p,'','inline-field');
    flex(warning,'컨텍스트 누락 알림');
    switchButton(warning,'컨텍스트 누락 알림',s.contextWarning!==false,v=>{
        s.contextWarning=v;refreshIndicators();save();
    });
    for(const [k,label,value,min,max] of [['size','크기',36,26,72],['top','탑바 위 여백',44,0,150]]){
        if(k==='top'&&dock.className==='inline')continue;
        const wrap=node('div',k==='size'?floating:barOptions,'','slider');
        const title=node('div',wrap,'','row');
        flex(title,label);
        const out=node('strong',title,(s[k]??value)+' px');
        const slider=input(wrap,null,s[k]??value);
        slider.type='range';slider.min=min;slider.max=max;slider.value=s[k]??value;
        slider.setAttribute('aria-label',k==='size'?'플로팅 크기':label);
        slider.oninput=()=>{
            s[k]=Number(slider.value);out.textContent=s[k]+' px';save();position();refreshBar();
        };
    }
    const reset=action(floating,'undo','플로팅 아이콘 다시 표시 · 위치 초기화',()=>{
        if(s.mode==='bar')s.mode='both';
        delete s.pos;s.size=36;
        position();refreshBar();save();rerender('패널을 닫으면 오른쪽 아래에 아이콘이 보여.');
    },'reset');
    node('span',reset,'크기 · 위치 초기화');
    diagnostics(display);
    const shown=box('탑바에 표시할 항목',barOptions);
    const row=node('div',shown,'','wrap');
    tabs.forEach((name,i)=>{
        if(!i||(i===6&&qrLauncher?.isConnected))return;
        const visible=!s.hide?.includes(i);
        button(row,name,()=>{s.hide=visible?[...(s.hide||[]),i]:s.hide.filter(x=>x!==i);save();rerender();},visible?'on':'');
    });
    const alias=box('탑바에 표시할 이름',barOptions);
    for(const [id,title,value] of [[1,'모델',readUI('모델',model)],[2,'프리셋',readUI('프리셋',preset)]]){
        if(!value)continue;
        const k=JSON.stringify([id,value]);
        const el=input(alias,title+' · '+value,s.aliases?.[k]||'');
        el.placeholder='원래 이름 사용';
        el.onchange=()=>{(s.aliases??={})[k]=el.value.trim();save();refreshBar();};
    }
    const group=box('저장 및 복원',storage);
    for(const [flag,label] of [['history','생성 기록'],['tracker','월드인포 추적']]){
        const line=node('div',group,'','row');
        flex(line,label);
        const on=s[flag]!==false;
        switchButton(line,label,on,v=>{s[flag]=v;refreshIndicators();save();});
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
let panelTitle,caption,menu,menuButton;
function headerAction(symbol,label,fn,cls){
    const b=action(null,symbol,label,fn,cls);
    panelTitle.insertBefore(b,panelTitle.children[panelTitle.children.length-1]);
    return b;
}
function toggleMenu(){
    menu.hidden=!menu.hidden;
    menuButton.setAttribute('aria-expanded',String(!menu.hidden));
    if(menu.hidden)menuButton.focus();
    else menu.children[tab].focus();
}
function draw(){
    releaseAlternates();
    refreshPersons=null;
    const rev=++revision;
    panel.replaceChildren();
    panelTitle=node('header',panel);
    const brand=flex(panelTitle,'');
    const pageTitle=['리모컨','모델','프리셋','페르소나 설명','캐릭터 설명','월드인포','빠른 답장','기록','설정'][tab];
    menuButton=button(brand,pageTitle,toggleMenu,'page-title');
    icon(menuButton,'down');
    menuButton.setAttribute('aria-label',pageTitle+' · 메뉴');
    menuButton.setAttribute('aria-expanded','false');
    caption=node('small',brand);
    panelWarning=action(panelTitle,'alert',warningText,()=>explainContext(),'panel-alert');
    action(panelTitle,'close','닫기',close);
    menu=node('nav',panel);menu.hidden=true;
    tabs.forEach((t,i)=>{
        const b=button(menu,t,()=>open(i),tab===i?'on':'');
        if(i===tab)b.setAttribute('aria-current','page');
    });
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
    caption.textContent=readUI('화면 제목',()=>tab===3?ctx().name1:tab===4?card()?.name:tab===0?title():'');
    if(tab===8)status('화면 설정은 모든 채팅에 적용');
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
    panelInset();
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
    const {eventSource,eventTypes,event_types}=ctx(),event=(eventTypes||event_types)?.[name];
    if(!event)return;
    eventSource.on(event,fn);
    listeners.push(()=>eventSource.removeListener(event,fn));
}
function escape(e){
    if(e.key!=='Escape'||descriptionsOpen())return;
    if(!panel.hidden&&menu&&!menu.hidden){e.stopPropagation();toggleMenu();return;}
    if(altView){e.stopPropagation();altView.dismiss();return;}
    if(qrDrawer&&!qrDrawer.hidden){e.stopPropagation();setQrOpen(false);qrButton.focus();}
    else if(!quick.hidden){e.stopPropagation();hideQuick();profileBtn.focus();}
    else if(!panel.hidden){e.stopPropagation();close();}
}
function addStyles(scope){
    const css=node('link',scope);
    css.rel='stylesheet';css.href=new URL('./style.css?v=0.8.3',import.meta.url).href;
    css.onerror=()=>{if(css.isConnected)fail(Error('리모컨 스타일을 불러오지 못했어. 새로고침해 줘.'));};
}
export function onEnable(){
    if(host)return;
    invalidateAvatars();sessionBase=null;managed=false;
    host=node('div',document.body);
    host.id='st-remote';
    host.style.pointerEvents='none';
    root=host.attachShadow({mode:'open'});
    addStyles(root);
    // The host recreates its QR bar on set and chat changes, outside our shadow roots.
    const hideQrBar=node('style',document.head,'html body #qr--bar, #send_form #qr--bar { display: none !important; }');
    listeners.push(()=>hideQrBar.remove());
    buildBar();
    fab=node('button',root);fab.id='float';fab.type='button';fab.title='Remote';fab.setAttribute('aria-label','채팅 리모컨');
    fab.innerHTML='<svg viewBox="0 0 24 24"><path d="M3 6h3m6 0h9M3 12h10m6 0h2M3 18h3m6 0h9"/><circle cx="9" cy="6" r="2.5"/><circle cx="16" cy="12" r="2.5"/><circle cx="9" cy="18" r="2.5"/></svg>';
    floatCount=node('span',fab,'','count');
    floatWarning=icon(fab,'alert');floatWarning.classList.add('float-alert');
    panel=node('div',root);panel.id='panel';panel.hidden=true;panel.setAttribute('aria-label','Remote');
    draggable();position();
    window.addEventListener('resize',position);
    window.visualViewport?.addEventListener('resize',position);
    document.addEventListener('keydown',escape,true);
    if(typeof ResizeObserver==='function'){
        const observer=new ResizeObserver(panelInset);
        observer.observe(dock);
        listeners.push(()=>observer.disconnect());
    }
    globalThis.remoteReleaseCard=gen.capturePrompt;
    listen('CHAT_CHANGED',switchRoom);
    enableRoomEditor();
    const descriptionStyles=node('link',document.head);
    descriptionStyles.rel='stylesheet';
    descriptionStyles.href=new URL('./description-popup.css?v=0.8.3',import.meta.url).href;
    listeners.push(()=>descriptionStyles.remove());
    listen('CHARACTER_EDITOR_OPENED',()=>syncRoomEditor(true,true));
    listen('CHARACTER_EDITED',()=>syncRoomEditor());
    listen('CHARACTER_PAGE_LOADED',()=>syncRoomEditor());
    mountEditorButtons();
    for(const event of ['CHARACTER_EDITOR_OPENED','CHARACTER_PAGE_LOADED','PERSONA_CHANGED','CHAT_CHANGED']){
        listen(event,mountEditorButtons);
    }
    for(const event of ['PERSONA_DELETED','PERSONA_CREATED'])listen(event,()=>{
        invalidateAvatars();
        if(!panel.hidden&&tab===3)refreshPersons?.();
        else if(!panel.hidden&&tab===0)rerender();
    });
    listen('GENERATION_STARTED',async(type,opts,dry)=>{if(busy&&!dry)await queue;});
    listen('GENERATION_AFTER_COMMANDS',(type,opts,dry)=>{
        if(!dry)awaitingPrompt=['quiet','impersonate'].includes(type)?'':key();
        return gen.start(type,opts,dry);
    });
    listen('WORLDINFO_ENTRIES_LOADED',gen.applyLore);
    const updateTracker=()=>{
        refreshIndicators();
        if(!panel.hidden&&tab===5&&view==='이번 응답'&&main?.classList.contains('lore'))open(5);
    };
    listen('WORLDINFO_FORCE_ACTIVATE',gen.forceEntries);
    listen('WORLDINFO_SCAN_DONE',gen.scanned);
    listen('WORLD_INFO_ACTIVATED',rows=>{if(gen.activated(rows))updateTracker();});
    listen('GENERATE_AFTER_DATA',(data,dry)=>{
        if(gen.promptReady(data,dry))updateTracker();
        if(!dry&&awaitingPrompt&&awaitingPrompt===key()){
            awaitingPrompt='';
            checkContext(true);
        }
    });
    function refreshHistory(){
        if(!panel.hidden&&tab===7)rerender();
    }
    listen('MESSAGE_DELETED',()=>{checkContext();refreshHistory();});
    listen('MESSAGE_SWIPE_DELETED',refreshHistory);
    listen('MORE_MESSAGES_LOADED',()=>checkContext());
    listen('MESSAGE_RECEIVED',(i,t)=>{
        const before=gen.lastActive();
        const recorded=gen.received(i,t);
        if(recorded&&before!==gen.lastActive())updateTracker();
        else refreshBar();
        if(recorded)refreshHistory();
    });
    listen('GENERATION_STOPPED',()=>{awaitingPrompt='';gen.reset();});
    listen('GENERATION_ENDED',async()=>{
        awaitingPrompt='';
        if(!gen.addedSwipes())return;
        const run=epoch;
        try{
            await editHistory(ctx(),{});
            if(epoch===run)refreshHistory();
        }catch(e){if(epoch===run)fail(e);}
    });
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
    refreshPersons=null;invalidateAvatars();revision++;barButtons=[];barLabels=[];loreViews.clear();
    releaseAlternates();unmountQr();
    for(const b of editorButtons.values())b.remove();
    editorButtons.clear();
    closeDescriptions();
    disableRoomEditor();
    dock.remove();dock=strip=quick=profileBtn=profileText=portrait=lastPortrait=null;
    warningButton=floatCount=floatWarning=panelTitle=caption=menu=menuButton=panelWarning=null;
    awaitingPrompt='';truncated=false;
    host.remove();host=root=bar=fab=fold=panel=main=foot=null;
}
ctx().eventSource.on(ctx().eventTypes.APP_READY,onEnable);
