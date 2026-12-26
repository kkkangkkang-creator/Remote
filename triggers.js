// The host announces which entries passed, not the matched spans. Reconstruct
// locations for those entries only, without running macros or prompt filters twice.
import * as wi from '../../../world-info.js';
import {getStringHash} from '../../../utils.js';

const id=e=>JSON.stringify([e.world,e.uid]);
const minScan=wi.scan_state?.MIN_ACTIVATIONS??3;
const maxDepth=wi.MAX_SCAN_DEPTH??1000;
const fields=[
    ['matchPersonaDescription','페르소나 설명'],
    ['matchCharacterDescription','캐릭터 설명'],
    ['matchCharacterPersonality','캐릭터 성격'],
    ['matchCharacterDepthPrompt','캐릭터 심층 프롬프트'],
    ['matchScenario','시나리오'],
    ['matchCreatorNotes','제작자 메모'],
];
function expand(text,c){
    return String(text??'').replace(/{{(char|user)}}/gi,(_,name)=>name.toLowerCase()==='user'?c.name1:c.name2);
}
function rawFields(c){
    const ch=c.characters?.[c.characterId],data=ch?.data;
    return [c.powerUserSettings?.persona_description,ch?.description??data?.description,
        ch?.personality??data?.personality,data?.extensions?.depth_prompt?.prompt,
        c.chatMetadata?.scenario||ch?.scenario||data?.scenario,data?.creator_notes];
}
function* chatSources(c,core,type){
    const chat=c.chat;
    let i=chat.length-1-(type==='swipe'?1:0);
    // The interceptor array excludes hidden messages and may contain tool calls
    // or text transformed by other extensions. Never assign their array index as a chat ID.
    for(let j=core?core.length-1:i;j>=0;j--){
        const m=core?core[j]:chat[j];
        if(!m||(!core&&m.is_system))continue;
        while(i>=0&&chat[i]?.is_system&&!chat[i]?.extra?.tool_invocations)i--;
        const original=m.original_mes??m.mes;
        const matches=x=>x&&(x===m||x.mes===original&&x.is_user===m.is_user&&
            (!m.send_date||x.send_date===m.send_date));
        let index=-1;
        // Allow removals by a later interceptor without searching the entire history.
        for(let k=i;k>=0&&k>i-16;k--)if(matches(chat[k])){index=k;i=k-1;break;}
        const prefix=(wi.world_info_include_names??true)&&m.name?m.name+': ':'';
        const raw=prefix+(m.mes??'');
        yield {text:raw.trim(),prefix:prefix.length-(raw.length-raw.trimStart().length),
            index,kind:m.is_system?'도구':m.is_user?'내 메시지':'캐릭터 메시지'};
    }
}

// SillyTavern scans newest first, separates sources with a control character,
// and checks primary keys in their configured order, including regex keys.
function findHit(parts,keys,e,c){
    if(!Array.isArray(keys)||!keys.length||!parts.length)return;
    let buffer;
    for(let k=0;k<keys.length;k++){
        const needle=expand(keys[k],c).trim();
        if(!needle||typeof keys[k]!=='string')continue;
        if(needle.includes('{{'))return; // Dynamic macro. A second evaluation may change state.
        const regex=wi.parseRegexFromString?.(needle);
        if(regex){
            buffer??='\x01'+parts.map(p=>p.text).join('\n\x01');
            const match=regex.exec(buffer);
            if(!match)continue;
            let offset=1;
            for(const part of parts){
                const start=match.index-offset;
                if(start>=0&&start+match[0].length<=part.text.length)return {part,start,length:match[0].length,k};
                offset+=part.text.length+2;
            }
            return;
        }
        const sensitive=e.caseSensitive??wi.world_info_case_sensitive;
        const term=sensitive?needle:needle.toLowerCase();
        const whole=(e.matchWholeWords??wi.world_info_match_whole_words)&&!(/\s/.test(term));
        for(const part of parts){
            const text=sensitive?part.text:(part.lower??=part.text.toLowerCase());
            let start=text.indexOf(term);
            while(start>=0){
                if(!whole||(!/\w/.test(text[start-1]||'')&&!/\w/.test(text[start+term.length]||''))){
                    return {part,start,length:term.length,k};
                }
                start=text.indexOf(term,start+1);
            }
        }
    }
}
function locate(parts,keys,e,c){
    const hit=findHit(parts,keys,e,c);
    if(!hit)return;
    const {part,start,length,k}=hit;
    const ref={kind:part.kind,k,keyHash:getStringHash(keys[k])};
    if(part.book)ref.book=part.book;
    if(part.index>=0){
        const msg=c.chat[part.index];
        ref.index=part.index;
        if(start<part.prefix)ref.kind+=' 이름';
        else if(msg?.mes&&length>0){
            const at=start-part.prefix;
            if(msg.mes.slice(at,at+length)===part.text.slice(start,start+length)){
                ref.at=at;ref.length=length;
                ref.hash=part.hash??=getStringHash(msg.mes);
            }
        }
    }
    return ref;
}
export class TriggerTrace{
    constructor(type){
        this.type=type;
        this.found=new Map();
        this.prior=[];
        this.chat=[];
        this.skew=0;
    }
    capture(core,c){
        // Keep the live reference until the scan so later interceptors are included.
        this.core=core;
        this.fields=rawFields(c);
    }
    scan(payload,c,forced){
        const state=payload.state?.current;
        if(state===minScan)this.skew++;
        const entries=payload.activated?.entries?.values?.()||[];
        for(const e of entries){
            const key=id(e);
            if(this.found.has(key))continue;
            this.found.set(key,null);
            if(e.constant)continue;
            if(e.decorators?.includes('@@activate')||forced.has(key)){
                this.found.set(key,[{kind:'강제 활성화'}]);continue;
            }
            if(payload.timedEffects?.isEffectActive?.('sticky',e)){
                this.found.set(key,[{kind:'이전 활성화 유지'}]);continue;
            }
            const depth=Math.min(maxDepth,e.scanDepth??((wi.world_info_depth??2)+this.skew));
            if(!(depth>0)||!e.key?.length)continue;
            // Subsequent passes may request a deeper scan. Reuse the prefix and
            // only format additional messages when a key actually needs them.
            this.sources??=chatSources(c,this.core,this.type);
            while(this.chat.length<Math.floor(depth)){
                const item=this.sources.next();
                if(item.done)break;
                this.chat.push(item.value);
            }
            const parts=this.chat.slice(0,depth);
            const values=this.fields??=rawFields(c);
            fields.forEach(([flag,kind],i)=>{
                if(e[flag]&&values[i])parts.push({kind,text:expand(values[i],c).trim()});
            });
            this.prompts??=Object.values(c.extensionPrompts||{})
                .filter(p=>p?.scan&&p.value&&!p.filter)
                .map(p=>({kind:'추가 프롬프트',text:expand(p.value,c)}));
            parts.push(...this.prompts);
            if(state!==minScan)parts.push(...this.prior);
            const primary=locate(parts,e.key,e,c);
            if(!primary)continue;
            const refs=[primary];
            // NOT ANY / NOT ALL have no positive secondary trigger to show.
            if(e.selective&&[0,3].includes(e.selectiveLogic??0)){
                const secondary=locate(parts,e.keysecondary,e,c);
                if(secondary)refs.push(secondary);
            }
            this.found.set(key,refs);
        }
        // The current pass cannot cause itself. Only subsequent passes see this text.
        for(const e of payload.new?.successful||[]){
            if(!e.preventRecursion&&e.content)this.prior.push({kind:'재귀',book:id(e),text:e.content});
        }
    }
}

// Only references survive the latest scan. Re-read the excerpt from the original
// message for display, and suppress it after a swipe, edit or deletion.
export function describeTrigger(ref,keys,c,byId){
    let label=ref.kind;
    if(ref.index>=0)label+=' #'+ref.index;
    if(ref.book){
        const source=byId.get(ref.book);
        label+=' · '+(source?.comment||source?.world||'이전 엔트리');
    }
    if(Number.isInteger(ref.at)&&ref.at>=0&&Number.isInteger(ref.length)&&ref.length>0){
        const text=c.chat[ref.index]?.mes;
        if(typeof text!=='string'||getStringHash(text)!==ref.hash)return {label:'원문 변경 · 위치 확인 불가'};
        const end=ref.at+ref.length;
        return {label,before:(ref.at>10?'…':'')+text.slice(Math.max(0,ref.at-10),ref.at),
            hit:text.slice(ref.at,Math.min(end,ref.at+48))+(ref.length>48?'…':''),
            after:text.slice(end,end+10)+(text.length>end+10?'…':'')};
    }
    const key=keys?.[ref.k];
    const plain=key&&getStringHash(key)===ref.keyHash&&!wi.parseRegexFromString?.(key);
    return {label,hit:plain?key:''};
}
