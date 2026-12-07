// Provider prefixes do not change the underlying model's request requirements.
export function isOpus55(model=''){
 return /^claude-opus-5-5(?:-\d{8})?$/.test(model.split('/').at(-1));
}
export function isFable52(model=''){
 return /^claude-fable-5-2(?:-\d{8})?$/.test(model.split('/').at(-1));
}
export const alwaysThinking=model=>isOpus55(model)||isFable52(model);
export function requiredThinking(model,enabled=false){
 return alwaysThinking(model)?{thinking:{type:'adaptive'},output_config:{effort:enabled?'medium':'low'}}:{};
}
