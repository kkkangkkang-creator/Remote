import {CONNECT_API_MAP} from '../../../slash-commands.js';
import { promptManager } from '../../../openai.js';
import { user_avatar, setUserAvatar } from '../../../personas.js';
import { SlashCommandParser } from '../../../slash-commands/SlashCommandParser.js';

export const ctx = () => SillyTavern.getContext();
export const save = () => ctx().saveSettingsDebounced();
export const copy = value => JSON.parse(JSON.stringify(value));
export const settings = () => ctx().extensionSettings.stRemote ??= {
    rooms: {}, versions: {}, sets: {}, combos: {}, stars: [], mode: 'both', size: 44,
};
export const avatar = () => user_avatar;
export const card = () => ctx().characters[ctx().characterId];
export const owner = () => ctx().groupId != null ? 'group:' + ctx().groupId : card()?.avatar;
export const key = () => ctx().getCurrentChatId() && owner() ? JSON.stringify([owner(),ctx().getCurrentChatId()]) : '';
export function room() {
    if (!key()) return {};
    return settings().rooms[key()] ??= {};
}
export const preset = () => ctx().getPresetManager()?.getSelectedPresetName() || '';
export const model = () => SlashCommandParser.commands.model?.callback({quiet:'true'}, '') || '';
export const models = () => SlashCommandParser.commands.model?.unnamedArgumentList?.[0]?.enumProvider?.()?.map(e => e.value).filter(Boolean) || [];
export const profiles = () => ctx().extensionSettings.connectionManager?.profiles || [];
export const profile = () => profiles().find(p=>p.id===ctx().extensionSettings.connectionManager.selectedProfile)?.name || '<None>';
export const personaNames = () => ctx().powerUserSettings.personas || {};
export const source = () => ctx().mainApi + '/' + (ctx().mainApi==='openai' ? ctx().chatCompletionSettings.chat_completion_source : ctx().textCompletionSettings?.type || '');
export const presetId = () => JSON.stringify([ctx().mainApi,preset()]);
export function order() {
    return ctx().mainApi==='openai' && promptManager?.activeCharacter ? promptManager.getPromptOrderForCharacter(promptManager.activeCharacter) : [];
}
export function switches() {
    return room().toggles?.[presetId()] || {};
}
export function setSwitches(next) {
    (room().toggles ??= {})[presetId()] = next;
    save();
}
export function apiName() {
    const c=ctx();
    return Object.keys(CONNECT_API_MAP).find(k=>{
        const config=CONNECT_API_MAP[k];
        return config.selected===c.mainApi && (!config.source || config.source===c.chatCompletionSettings.chat_completion_source)
            && (!config.type || config.type===c.textCompletionSettings?.type);
    }) || '';
}
export function snapshot() {
    return {api:apiName(),profile:profile(),preset:preset(),model:model(),source:source(),avatar:avatar()};
}
export function remember() {
    if(!key()) return;
    room().setup = snapshot();
    save();
}
export async function choose(field,value) {
    if(field==='profile') {
        if(value!=='<None>' && !profiles().some(p=>p.name===value)) throw Error('연결 프로필을 찾을 수 없어요.');
        await SlashCommandParser.commands.profile.callback({await:'true', timeout:'1500'},value);
        if(profile()!==value) throw Error('연결 프로필을 확인해 주세요.');
    } else if(field==='api') {
        if(!Object.hasOwn(CONNECT_API_MAP,value)) throw Error('저장된 API를 찾을 수 없어요.');
        await SlashCommandParser.commands.api.callback({quiet:'true'},value);
    } else if(field==='preset') {
        const pm=ctx().getPresetManager();
        if(!pm?.getAllPresets().includes(value)) throw Error('프리셋을 찾을 수 없어요.');
        await pm.selectPreset(pm.findPreset(value));
        if(preset()!==value) throw Error('프리셋 전환을 확인해 주세요.');
    } else if(field==='model') {
        if(!value.trim()) throw Error('모델명을 입력해 주세요.');
        if(models().length && !models().includes(value) && ctx().chatCompletionSettings?.chat_completion_source!=='custom') throw Error('현재 연결에 없는 모델이에요.');
        await SlashCommandParser.commands.model.callback({quiet:'true'},value);
        if(model()!==value) throw Error('모델을 적용하지 못했어요.');
    } else if(field==='avatar') {
        if(!Object.hasOwn(personaNames(),value)) throw Error('페르소나를 찾을 수 없어요.');
        await setUserAvatar(value,{toastPersonaNameChange:false});
    }
}
export async function restore(target,valid) {
    if(!target) return;
    const errors=[];
    for(const field of ['profile','api','preset','model','avatar']) {
        if(!valid()) return;
        if(!target[field] || snapshot()[field]===target[field]) continue;
        if(field==='model' && target.source!==source()) {
            errors.push('저장된 모델의 API와 현재 연결이 달라요.');
            continue;
        }
        try { await choose(field,target[field]); }
        catch(e) { errors.push(e.message); }
    }
    if(valid() && errors.length) throw Error(errors.join(' '));
}

export const fields = {
    description:'설명', personality:'성격', scenario:'시나리오', mes_example:'대화 예시',
    system_prompt:'메인 프롬프트', post_history_instructions:'히스토리 이후 지침',
};
export const subject = person => JSON.stringify([person?'persona':'card',person?avatar():owner()]);
export function original(person) {
    if(person) return {description:ctx().powerUserSettings.persona_description || ''};
    return Object.fromEntries(Object.keys(fields).map(k=>[k,card()?.[k] ?? card()?.data?.[k] ?? '']));
}
export function draft(person) {
    return room().edits?.[subject(person)] || {values:{},note:'',name:''};
}
export function effective(person) {
    const edit=draft(person);
    const data={...original(person),...edit.values};
    data.description=[data.description,edit.note].filter(Boolean).join('\n\n');
    return data;
}
export function storeDraft(person,value) {
    (room().edits ??= {})[subject(person)] = copy(value);
    save();
}
export function stamp() {
    const override=switches();
    return {...snapshot(),persona:draft(true).name,character:draft(false).name,
        toggles:Object.fromEntries(order().map(e=>[e.identifier,override[e.identifier]??!!e.enabled]))};
}
