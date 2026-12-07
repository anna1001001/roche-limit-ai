import {registerCatalog,t,uiText,uiAttr} from './i18n.js';

registerCatalog({
 '故事':'Story','全部故事':'All stories','未关联来源':'Unassigned','请选择故事':'Choose a story',
 '来源故事已不可用':'Source story unavailable','仅在所选故事中留下纸条。':'This note belongs to the selected story.',
 '未关联来源的内容仅供你阅读，不会交给故事中的模型。':'Unassigned content is only for you to browse; it is not shared with a story’s model.',
 '请选择仍然存在的故事。':'Choose an available story.',
 '请先选择仍然存在的故事，才能留下随笔或纸条。':'Choose an available story before saving a writing or note.',
 '只能改动本故事写下的小纸条。':'Only notes written in this story can be changed.',
});

// Keep an explicit unavailable selection visible; never silently replace its story.
export function storySelection(conversations,initial,{browse=false}={}){
 if(conversations.some(c=>c.id===initial)||(browse&&['all','unassigned'].includes(initial)))return initial;
 return initial|| (browse?'all':'');
}
export function storyPicker({conversations,value,browse=false,onChange,id}){
 const label=document.createElement('label');label.className='name-field story-scope-picker';
 label.style.minWidth='0';label.style.maxWidth='100%';
 const caption=uiText(document.createElement('span'),'故事'),select=document.createElement('select');
 if(id)select.id=id;uiAttr(select,'aria-label','故事');select.style.maxWidth='100%';
 const systemOption=(text,value)=>{const option=uiText(document.createElement('option'),text);option.value=value;return option;};
 if(browse)select.append(systemOption('全部故事','all'),systemOption('未关联来源','unassigned'));
 else select.append(systemOption('请选择故事',''));
 for(const c of conversations)select.append(new Option(c.title,c.id));
 if(value&&!Array.from(select.options).some(o=>o.value===value)){const missing=systemOption('来源故事已不可用',value);missing.disabled=true;select.append(missing);}
 select.value=value||'';select.onchange=()=>onChange?.(select.value);
 label.append(caption,select);return {label,select};
}
export function storySourceLabel(entry,conversations){
 const source=entry?.data?.sourceConversation;
 return !source?t('未关联来源'):conversations.find(c=>c.id===source)?.title||t('来源故事已不可用');
}
