import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

// Isolate the extension modules so each case has its own host, settings and timers.
function load(file,env){
    const source=readFileSync(new URL('../'+file+'.js',import.meta.url),'utf8');
    const names=[...source.matchAll(/^export (?:async )?(?:function|const|class) (\w+)/gm)].map(m=>m[1]);
    const js=source.replace(/^import .*;$/gm,'').replace(/^export /gm,'');
    return new Function(...Object.keys(env),js+'\nreturn {'+names+'};')(...Object.values(env));
}
class Element{
    constructor(tag){
        this.tag=tag;this.dataset={};this.value='';this.children=[];this.handlers={};this.className='';
        this.classList={toggle:(k,on)=>{
            const classes=new Set(this.className.split(' '));if(on)classes.add(k);else classes.delete(k);
            this.className=[...classes].join(' ');
        }};
    }
    setAttribute(k,v){this[k]=v;}
    addEventListener(k,fn){this.handlers[k]=fn;}
    removeEventListener(k,fn){if(this.handlers[k]===fn)delete this.handlers[k];}
    dispatchEvent(e){this.handlers[e.type]?.({target:this,stopImmediatePropagation(){}});}
    append(...els){for(const el of els){el.parent=this;this.children.push(el);}}
    prepend(el){el.parent=this;this.children.unshift(el);}
    insertBefore(el,before){el.remove();el.parent=this;this.children.splice(this.children.indexOf(before),0,el);}
    replaceChildren(){for(const el of this.children)el.parent=null;this.children=[];}
    remove(){if(this.parent)this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;this.connected=false;}
    get isConnected(){return this.connected||this.parent?.isConnected;}
    before(el){this.tools=el;el.connected=true;}
    after(el){this.extra=el;el.connected=true;}
    all(){return [this,...this.children.flatMap(el=>el.all())];}
    find(cls){return this.all().filter(el=>el.className.split(' ').includes(cls));}
    querySelector(q){return q.startsWith('.')?this.find(q.slice(1))[0]:this.all().find(e=>e.dataset.version==='@room');}
    focus(){}
    select(){}
    scrollIntoView(){}
}
export function fixture(){
    const card={avatar:'garden.png',name:'정원사',description:'카드 본문',data:{extensions:{}}};
    const personas={user_avatar:'guest.png'};
    const p={personas:{'guest.png':'방문객'},persona_description:'기본 소개',persona_description_position:0,
        persona_descriptions:{'guest.png':{description:'기본 소개',connections:['preserved']}}};
    const writes=[];
    const c={characters:[card],characterId:0,extensionSettings:{},getCurrentChatId:()=>c.room,
        chat:[],chatMetadata:{},chatCompletionSettings:{chat_completion_source:'custom'},getChatCompletionModel:()=>'',
        getPresetManager:()=>null,room:'one',mainApi:'openai',menuType:'character_edit',powerUserSettings:p,saveSettingsDebounced(){},accept:true,
        async writeExtensionFieldBulk(avatars,key,value){
            assert.deepEqual(avatars,[card.avatar]);
            writes.push({key,value:structuredClone(value)});
            await c.pause?.();
            if(c.fail)return {updated:[],failed:avatars};
            card.data.extensions[key]=structuredClone(value);
            return {updated:avatars,failed:[]};
        }};
    const wrap={id:'descriptionWrapper',dataset:{}};
    const form=new Element('form');
    form.mode='editcharacter';form.getAttribute=()=>form.mode;
    const native=Object.assign(new Element('textarea'),{form,parentElement:wrap,value:card.description,name:'description'});
    const persona=Object.assign(new Element('textarea'),{parentElement:{dataset:{}},value:p.persona_description});
    const avatar={value:card.avatar};
    const ids={form_create:form,description_textarea:native,avatar_url_pole:avatar,persona_description:persona};
    for(const [id,el] of Object.entries(ids))el.id=id;
    const captures=new Set();
    const document={head:new Element('head'),getElementById:id=>ids[id],createElement:t=>new Element(t),
        addEventListener:(_,fn)=>captures.add(fn),removeEventListener:(_,fn)=>captures.delete(fn)};
    function expanded(field,value){
        const target={classList:{contains:k=>k==='maximized_textarea'},dataset:{for:field.id},value};
        let handled=false;
        for(const fn of captures)fn({target,stopImmediatePropagation(){handled=true;}});
        return handled;
    }
    const env={document,personas,SillyTavern:{getContext:()=>c},confirm:()=>c.accept};
    const state=load('state',{...env,CONNECT_API_MAP:{},promptManager:null});
    const versions=load('version-store',state);
    const rooms=load('room-editor',{...env,...state,baseDescription:state.original,...versions});
    const ui=load('descriptions',{...env,...state,...versions});
    const {TriggerTrace}=load('triggers',{wi:{},getStringHash:s=>s.length});
    const gen=load('generation',{...state,...versions,promptManager:null,TriggerTrace});
    const api={...state,...versions,...rooms,...ui};
    const opened=[];
    api.enableRoomEditor(person=>opened.push(person));
    const input=(el,value)=>{
        el.value=value;
        const fn=el.handlers.input||el.oninput;
        fn?.({target:el,stopImmediatePropagation(){}});
    };
    function submitted(){
        const formData=new FormData();
        formData.set('avatar_url',avatar.value);formData.set('description',native.value);
        form.handlers.formdata?.({formData});
        return formData.get('description');
    }
    function panel(person){
        const main=new Element('main');main.connected=true;
        const node=(tag,parent,text='',cls='')=>{
            const el=new Element(tag);el.textContent=text;el.className=cls;parent?.append(el);return el;
        };
        const button=(parent,label,fn,cls)=>{
            const el=node('button',parent,label,cls);
            el.onclick=()=>{if(!el.disabled&&el.isConnected)return fn(el);};return el;
        };
        const control=api.descriptionList(person,main,{node,button,icon:()=>new Element('svg'),status:t=>main.status=t});
        return Object.assign(main,control);
    }
    function switchTo(name){c.room=name;api.syncRoomEditor(true);}
    return {api,input,expanded,opened,c,card,p,native,persona,wrap,avatar,form,submitted,panel,switchTo,writes,gen,personas};
}
