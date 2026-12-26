// Chat-local history. The active swipe may be stored twice, with separate
// deserialized copies in message.extra and swipe_info[n].extra.
export const limits=[30,50,100,300,500,0];
export function limitFor(c){
    const saved=c.chatMetadata?.stRemote?.historyLimit;
    return limits.includes(saved)?saved:50;
}
export function rawRecord(m,n){
    return (n===(m.swipe_id??0)?m.extra?.stRemote:null) || m.swipe_info?.[n]?.extra?.stRemote;
}
export function historyRows(c){
    const rows=[];
    for(let i=c.chat.length-1;i>=0;i--){
        const m=c.chat[i];
        if(!m)continue;
        const active=m.swipe_id??0;
        const add=n=>{
            const data=rawRecord(m,n);
            if(data)rows.push({m,i,n,data});
        };
        const length=m.swipe_info?.length||0;
        if(active>=length)add(active);
        for(let n=length-1;n>=0;n--)add(n);
    }
    // Older versions did not timestamp records. Preserve reverse message
    // and swipe order for those records and for simultaneous alternatives.
    return rows.sort((a,b)=>(b.data.created||0)-(a.data.created||0));
}
function rewrite(row,value,assign){
    const {m,n}=row;
    const extras=[m.swipe_info?.[n]?.extra];
    if(n===(m.swipe_id??0))extras.push(m.extra);
    for(const extra of extras){
        if(extra&&(value||extra.stRemote))assign(extra,'stRemote',value);
    }
}

// Keep only configurations still in use. Never mutate a pool in place: the
// generation cache is keyed by its identity. Pin state belongs to the swipe.
function compact(meta,kept,assign){
    const pool=meta?.pool;
    if(!Array.isArray(pool)||!pool.length)return;
    const used=new Set(kept.map(r=>r.data.ref));
    const next=[],indices=new Map(),refs=new Map();
    for(let i=0;i<pool.length;i++){
        if(!used.has(i)||!pool[i])continue;
        const signature=JSON.stringify(pool[i]);
        if(!indices.has(signature)){
            indices.set(signature,next.length);
            next.push(pool[i]);
        }
        refs.set(i,indices.get(signature));
    }
    if(next.length===pool.length)return;
    for(const row of kept){
        const ref=refs.get(row.data.ref);
        if(ref!==undefined&&ref!==row.data.ref)rewrite(row,{...row.data,ref},assign);
    }
    assign(meta,'pool',next.length?next:undefined);
}

// Explicit operations have a rollback journal for failed chat saves. Automatic
// pruning runs synchronously before SillyTavern's normal response save.
function apply(c,rows,op,assign){
    let meta=c.chatMetadata?.stRemote;
    if(op.limit!==undefined){
        if(!limits.includes(op.limit)||!c.chatMetadata)throw Error('이 채팅에 보관 설정을 저장할 수 없어.');
        if(!meta)assign(c.chatMetadata,'stRemote',meta={});
        assign(meta,'historyLimit',op.limit);
    }
    if(op.pin){
        const row=rows.find(r=>r.m===op.pin.m&&r.n===op.pin.n&&r.data===op.pin.data);
        if(!row)throw Error('기록이 바뀌었어. 목록을 다시 열어 줘.');
        const updated={...row.data};
        if(updated.pinned)delete updated.pinned;
        else updated.pinned=true;
        rewrite(row,updated,assign);
        row.data=updated;
        // Pinning an old record before the first cleanup must not remove
        // other old records the user might still want to pin.
        if(updated.pinned)return;
    }
    const max=limitFor(c);
    let ordinary=0;
    const kept=[];
    for(const row of rows){
        const keep=row.data.pinned?op.clear!=='all':
            !op.clear&&(!max||++ordinary<=max);
        if(keep)kept.push(row);
        else rewrite(row,undefined,assign);
    }
    compact(meta,kept,assign);
}
function setField(obj,k,value){
    if(value===undefined)delete obj[k];
    else obj[k]=value;
}
export function pruneHistory(c){
    if(limitFor(c))apply(c,historyRows(c),{},setField);
}
export async function editHistory(c,op){
    const save=c.saveChat??c.saveMetadata;
    if(typeof save!=='function')throw Error('이 채팅을 저장할 수 없어.');
    const undo=[];
    function assign(obj,k,value){
        if(obj[k]===value)return;
        undo.push([obj,k,obj[k],value]);
        setField(obj,k,value);
    }
    try{
        apply(c,historyRows(c),op,assign);
        if(undo.length&&await save.call(c)===false)throw Error();
    }catch{
        for(const [obj,k,old,value] of undo.reverse())if(obj[k]===value)setField(obj,k,old);
        throw Error('기록 변경을 저장하지 못했어. 채팅을 확인하고 다시 시도해 줘.');
    }
}
