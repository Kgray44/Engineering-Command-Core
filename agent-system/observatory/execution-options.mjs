// Qualified against the signed-in Windows App Server catalog and exact Cloud provider readbacks.
const effort = Object.freeze(['low','medium','high','xhigh','max']);
const fullEffort = Object.freeze([...effort,'ultra']);
const local = Object.freeze({
    'gpt-6.2-sol': { label: 'GPT-6.2 Sol', thinking: fullEffort },
    'gpt-6.2-astra': { label: 'GPT-6.2 Astra', thinking: fullEffort },
    'gpt-6.1-terra': { label: 'GPT-6.1 Terra', thinking: fullEffort },
    'gpt-6.1-sol': { label: 'GPT-6.1 Sol', thinking: fullEffort },
    'gpt-6-astra': { label: 'GPT-6 Astra', thinking: fullEffort },
    'gpt-6-sol': { label: 'GPT-6 Sol', thinking: fullEffort },
    'gpt-6-luna': { label: 'GPT-6 Luna', thinking: fullEffort },
    'gpt-5.6-luna': { label: 'GPT-5.6 Luna', thinking: effort },
});
export const executionOptions = Object.freeze({
  codex: local,
  codex_cloud: Object.freeze(Object.fromEntries(Object.entries(local).map(([id,{label}])=>
    [id,{label,thinking:[]}]))),
});
export const allowedThinking = Object.freeze([...effort,'ultra']);
export function validateExecutionSettings(executor, model, thinking) {
  const catalog=executionOptions[executor];
  if (!catalog || (model!=null && (typeof model!=='string'||!Object.hasOwn(catalog,model))))
    throw Error('Model unavailable for this executor');
  if (thinking!=null && (executor!=='codex'||typeof thinking!=='string'||
    !(model==null?allowedThinking:catalog[model].thinking).includes(thinking)))
    throw Error('Thinking level unavailable for this executor or model');
}
