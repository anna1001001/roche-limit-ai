import {registerCatalog,t,uiText,uiAttr} from './i18n.js';

registerCatalog({
 '本对话的功能':'Story features',
 '这条故事的随笔、纸条和微信分别保存。':'Writings, notes and WeChat belong to this story.',
 '写作邀请':'Writing invitations',
 '语音通话':'Voice call',
 '请选择有效故事。':'Choose an available story.',
});

export function initConversationHub({getConversation,openFeature}){
 const make=(tag,cls)=>{const n=document.createElement(tag);n.className=cls;return n;};
 const link=make('link','');link.rel='stylesheet';link.href='/conversation-hub.css';document.head.append(link);
 const button=make('button','icon-button story-features-trigger');button.type='button';uiAttr(button,'aria-label','本对话的功能');uiAttr(button,'title','本对话的功能');
 button.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect class="story-feature-accent" x="14" y="14" width="7" height="7" rx="2"/></svg>';
 document.querySelector('.chat-toolbar .settings-trigger').before(button);
 const dialog=make('dialog','conversation-hub'),heading=make('div','dialog-heading'),title=uiText(make('h2',''),'本对话的功能'),close=uiText(make('button','text-button'),'关闭');
 close.type='button';close.onclick=()=>dialog.close();title.id='conversation-hub-title';dialog.setAttribute('aria-labelledby',title.id);heading.append(title,close);
 const source=make('p','story-hub-source'),help=uiText(make('p','settings-help'),'这条故事的随笔、纸条和微信分别保存。'),actions=make('div','story-hub-actions');
 dialog.append(heading,source,help,actions);document.body.append(dialog);
 let generation=0,conversation;
 for(const [feature,label] of [['wechat','微信'],['diary','随笔'],['notes','小纸条'],['phonograph','留声机'],['calls','通话记录'],['phone','语音通话'],['writing','写作邀请']]){
  const action=uiText(make('button','secondary-button'),label);action.type='button';action.dataset.storyFeature=feature;
  action.onclick=()=>{if(!conversation)return;const selected=conversation;dialog.close();openFeature(feature,selected);};actions.append(action);
 }
 dialog.addEventListener('close',()=>generation++);
 button.onclick=async()=>{
  conversation=null;const selected=getConversation(),current=++generation;source.textContent=t('正在读取…');for(const action of actions.children)action.disabled=true;dialog.showModal();
  try{
   const response=await fetch('/api/conversations');if(!response.ok)throw Error('请选择有效故事。');const data=await response.json();
   if(current!==generation||!dialog.open)return;
   const story=data.conversations.find(c=>c.id===selected);if(!story)throw Error('请选择有效故事。');
   conversation=story.id;source.textContent=story.title;for(const action of actions.children)action.disabled=false;
  }catch(error){if(current===generation&&dialog.open)source.textContent=t(error.message);}
 };
 return {close:()=>dialog.close()};
}
