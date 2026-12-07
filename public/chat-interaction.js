export function initChatViewport(input,scroller,viewport=window.visualViewport){
 const root=document.documentElement,shell=document.querySelector('.app-shell'),vv=viewport;
 let scheduled=false,baseline=window.innerHeight,layoutWidth=window.innerWidth;
 let pinned=scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<24,savedTop=scroller.scrollTop;
 scroller.addEventListener('scroll',()=>{savedTop=scroller.scrollTop;pinned=scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<24;},{passive:true});
 const restore=()=>{shell.style.height='';shell.style.transform='';root.classList.remove('chat-keyboard-open','chat-input-focused');};
 function sync(){scheduled=false;
  const focused=document.activeElement===input&&!input.closest('[hidden]');
  // Keyboard geometry may arrive after blur (or belong to another screen's input).
  // Let the normal CSS viewport own the whole app again before reading stale offsets.
  if(!matchMedia('(max-width: 680px), (pointer: coarse)').matches||!focused){restore();if(layoutWidth!==window.innerWidth){layoutWidth=window.innerWidth;baseline=window.innerHeight;}else baseline=Math.max(baseline,window.innerHeight);return;}
  if(vv&&Math.abs(vv.scale-1)>.05)return;
  const following=pinned,readingTop=savedTop;
  const height=vv?.height??window.innerHeight,top=vv?.offsetTop??0;
  if(!Number.isFinite(height)||height<=0||!Number.isFinite(top)){restore();return;}
  if(layoutWidth!==window.innerWidth){layoutWidth=window.innerWidth;baseline=window.innerHeight;}
  // Duo shrinks innerHeight with the keyboard, but clientHeight still describes
  // the layout being panned. Clamping against innerHeight would discard its offset.
  const layoutHeight=Math.max(root.clientHeight,baseline,window.innerHeight);
  const keyboard=layoutHeight-height>120;
  if(!keyboard){restore();return;}
  root.classList.add('chat-input-focused');
  const alert=document.querySelector('#subscription-alert'),alertHeight=alert&&!alert.hidden?alert.getBoundingClientRect().height:0;
  shell.style.height=`${Math.max(0,Math.round(height-alertHeight))}px`;shell.style.transform=`translateY(${Math.round(Math.max(0,Math.min(top,Math.max(0,layoutHeight-height))))}px)`;
  root.classList.toggle('chat-keyboard-open',keyboard);
  scroller.scrollTop=following?scroller.scrollHeight:readingTop;
 }
 const update=()=>{if(!scheduled){scheduled=true;requestAnimationFrame(sync);}};
 vv?.addEventListener('resize',update);vv?.addEventListener('scroll',update);window.addEventListener('resize',update);window.addEventListener('scroll',update,{passive:true});window.addEventListener('pageshow',update);document.addEventListener('visibilitychange',update);
 window.addEventListener('roche-subscription-alert-resize',update);
 input.addEventListener('focus',update);input.addEventListener('blur',()=>{restore();update();});sync();
 const send=document.querySelector('#send-button');send.addEventListener('pointerdown',e=>{if(document.activeElement===input)e.preventDefault();});

}

export function initVisibleScrollbar(scroller){
 const rail=document.createElement('div'),thumb=document.createElement('div');rail.className='chat-scrollbar';thumb.className='chat-scrollbar-thumb';rail.append(thumb);rail.setAttribute('aria-hidden','true');scroller.parentElement.append(rail);
 let frame=0,drag=null;
 const update=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>{const track=Math.max(0,scroller.clientHeight-16),range=Math.max(0,scroller.scrollHeight-scroller.clientHeight);rail.style.top=(scroller.offsetTop+8)+'px';rail.style.height=track+'px';rail.hidden=!track||!range;if(!range)return;const height=Math.min(track,Math.max(96,track*scroller.clientHeight/scroller.scrollHeight)),travel=track-height;thumb.style.height=height+'px';thumb.style.transform=`translateY(${travel*scroller.scrollTop/range}px)`;});};
 const seek=clientY=>{const rect=rail.getBoundingClientRect(),height=thumb.getBoundingClientRect().height,travel=Math.max(1,rect.height-height),top=Math.max(0,Math.min(travel,clientY-rect.top-height/2));scroller.scrollTop=top/travel*(scroller.scrollHeight-scroller.clientHeight);};
 rail.addEventListener('pointerdown',event=>{event.preventDefault();if(event.target===thumb){const rect=thumb.getBoundingClientRect();drag={offset:event.clientY-rect.top};thumb.setPointerCapture(event.pointerId);}else seek(event.clientY);});
 thumb.addEventListener('pointermove',event=>{if(!drag)return;const rect=rail.getBoundingClientRect(),height=thumb.getBoundingClientRect().height,travel=Math.max(1,rect.height-height),top=Math.max(0,Math.min(travel,event.clientY-rect.top-drag.offset));scroller.scrollTop=top/travel*(scroller.scrollHeight-scroller.clientHeight);});
 const stop=()=>{drag=null;};thumb.addEventListener('pointerup',stop);thumb.addEventListener('pointercancel',stop);
 scroller.addEventListener('scroll',update,{passive:true});window.addEventListener('resize',update);new ResizeObserver(update).observe(scroller);new MutationObserver(update).observe(scroller,{childList:true,subtree:true,characterData:true});update();
 return {update};
}

export function misplacedComposition(snapshot,current,data){
 if(!snapshot||!data||snapshot.start!==snapshot.end||snapshot.start<1)return null;
 const {value,start}=snapshot;if(value[start-1]!=='，'||!/^\s*[A-Za-z0-9]/u.test(value.slice(start)))return null;
 const expected=value.slice(0,start)+data+value.slice(start),misplaced=value.slice(0,start-1)+data+value.slice(start-1);
 return current===misplaced&&current!==expected?{start:start-1,end:start+data.length,text:'，'+data,caret:start+data.length}:null;
}
export function initComposerInput(input,{update,submit}={}){
 let composing=false,scheduled=false,pending=false,snapshot=null,committed=null;
 const schedule=()=>{
  pending=true;
  if(scheduled||composing)return;
  scheduled=true;
  requestAnimationFrame(()=>{scheduled=false;if(composing)return;if(committed){const fix=misplacedComposition(snapshot,input.value,committed);if(fix&&typeof input.setRangeText==='function'){input.setRangeText(fix.text,fix.start,fix.end,'end');input.setSelectionRange(fix.caret,fix.caret);input.dispatchEvent(new Event('input',{bubbles:true}));}committed=null;snapshot=null;}pending=false;update?.();});
 };
 input.addEventListener('compositionstart',()=>{snapshot={value:input.value,start:input.selectionStart,end:input.selectionEnd};committed=null;composing=true;pending=true;});
 input.addEventListener('compositionend',event=>{composing=false;committed=event.data||null;schedule();});
 input.addEventListener('input',event=>{
  if(event.isComposing||composing){pending=true;return;}
  schedule();
 });
 input.addEventListener('keydown',event=>{
  if(event.key!=='Enter'||!event.shiftKey||event.ctrlKey||event.altKey||event.metaKey||event.isComposing||composing||event.keyCode===229)return;
  event.preventDefault();submit?.();
 });
 return {flush(){if(pending&&!composing)schedule();},get composing(){return composing;}};
}

export function initTextareaAutosize(input,{maximum=164}={}){
 const probe=input.cloneNode(false);
 probe.removeAttribute('id');probe.removeAttribute('name');probe.removeAttribute('aria-label');probe.tabIndex=-1;probe.setAttribute('aria-hidden','true');
 Object.assign(probe.style,{position:'fixed',left:'-10000px',top:'0',visibility:'hidden',pointerEvents:'none',overflow:'hidden',minHeight:'0',maxHeight:'none',height:'0',transform:'none'});
 document.body.append(probe);
 const resize=()=>{
  const style=getComputedStyle(input),width=input.getBoundingClientRect().width;
  if(!width)return false;
  for(const name of ['boxSizing','fontFamily','fontSize','fontStyle','fontWeight','fontStretch','letterSpacing','lineHeight','paddingTop','paddingRight','paddingBottom','paddingLeft','borderTopWidth','borderRightWidth','borderBottomWidth','borderLeftWidth','wordSpacing','textIndent','textTransform','whiteSpace','overflowWrap','wordBreak','tabSize'])probe.style[name]=style[name];
  probe.style.width=`${width}px`;probe.value=input.value;probe.style.height='0';
  const floor=Number.parseFloat(style.minHeight)||0,limit=typeof maximum==='function'?maximum():maximum,target=Math.min(limit,Math.max(floor,probe.scrollHeight));
  const current=Number.parseFloat(input.style.height)||input.getBoundingClientRect().height;
  if(Math.abs(current-target)<1)return false;
  const top=input.scrollTop;input.style.height=`${target}px`;input.scrollTop=Math.min(top,Math.max(0,input.scrollHeight-input.clientHeight));return true;
 };
 // Hidden chats have no measurable width. Measure again when shown or rewrapped.
 let lastWidth;
 const observer=new ResizeObserver(([entry])=>{
  const width=entry.contentRect.width;
  if(width===lastWidth)return;
  lastWidth=width;
  if(width>0)resize();
 });
 observer.observe(input);
 return {resize,destroy(){observer.disconnect();probe.remove();}};
}

// Edge swipe back. The real parent view (not a copy, so its own LOOK styles apply) slides in underneath,
// inert, with a parallax from -30% and a dim layer that fades by opacity; the pure helpers are unit tested.
export const EDGE_PARALLAX=.3,EDGE_DIM=.18,EDGE_FLICK=.5;
export function edgeFrame(dx,width,{parallax=true}={}){const x=Math.max(0,Math.min(width,dx)),left=width-x;return {page:x,parent:parallax?-left*EDGE_PARALLAX:0,shade:width?EDGE_DIM*left/width:0};}
// px/ms over the last 100 ms; bursts shorter than a frame (synthetic or coalesced events) count as still.
export function edgeVelocity(samples,now){const recent=samples.filter(s=>now-s.t<=100);if(recent.length<2)return 0;const a=recent[0],b=recent.at(-1),dt=b.t-a.t;return dt>=16?(b.x-a.x)/dt:0;}
// A quick flick commits below the distance threshold; flicking back cancels past it.
export function edgeCommit(dx,velocity,width){if(velocity>=EDGE_FLICK)return dx>0;if(velocity<=-EDGE_FLICK*.6)return false;return dx>Math.min(120,width*.3);}
export function edgeSettleMs(from,to,width){return Math.round(250+70*Math.min(1,Math.abs(to-from)/Math.max(1,width)));}
const EDGE_MOVED=['position','left','top','width','height','margin','z-index','pointer-events','overflow','transform','will-change'];
export function initEdgeBack(navigate){
 let gesture,settling=false,frame=0;
 const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches,shift=x=>`translate3d(${x}px,0,0)`;
 function paint(g){frame=0;const f=edgeFrame(g.dx,g.width,{parallax:!g.still});g.node.style.transform=shift(f.page);if(g.parent){g.parent.style.transform=shift(f.parent);g.shade.style.opacity=f.shade;}}
 function own(g){
  g.owned=true;const {node,parent}=g,rect=node.getBoundingClientRect();g.width=parent?rect.width||innerWidth:innerWidth;g.still=reduced();
  node.classList.add('edge-moving');if(g.overlay)node.classList.add('edge-overlay');node.style.willChange='transform';if(!g.overlay)node.style.zIndex='3';
  if(!parent)return;
  g.saved=EDGE_MOVED.map(name=>[name,parent.style.getPropertyValue(name),parent.style.getPropertyPriority(name)]);g.inert=parent.inert;g.aria=parent.getAttribute('aria-hidden');
  Object.assign(parent.style,{position:'absolute',left:'0px',top:'0px',width:rect.width+'px',height:rect.height+'px',margin:'0',zIndex:'1',pointerEvents:'none',overflow:'hidden',willChange:'transform'});
  parent.inert=true;parent.setAttribute('aria-hidden','true');parent.classList.add('edge-parent');parent.hidden=false;
  const at=parent.getBoundingClientRect(),left=(rect.left-at.left)+'px',top=(rect.top-at.top)+'px';parent.style.left=left;parent.style.top=top;
  const shade=document.createElement('div');shade.className='edge-shade';shade.setAttribute('aria-hidden','true');Object.assign(shade.style,{left,top,width:rect.width+'px',height:rect.height+'px'});parent.after(shade);g.shade=shade;
  paint(g);
 }
 function clean(g,committed){
  if(g.cleaned)return;g.cleaned=true;cancelAnimationFrame(frame);frame=0;for(const a of g.animations||[])a.cancel();
  const {node,parent}=g;node.style.transform='';node.style.willChange='';node.style.zIndex='';node.classList.remove('edge-moving');node.classList.remove('edge-overlay');
  if(parent){if(!committed)parent.hidden=true;for(const [name,value,priority] of g.saved)value?parent.style.setProperty(name,value,priority):parent.style.removeProperty(name);parent.inert=g.inert;if(g.aria===null)parent.removeAttribute('aria-hidden');else parent.setAttribute('aria-hidden',g.aria);parent.classList.remove('edge-parent');g.shade.remove();}
  settling=false;
 }
 function settle(g,commit){
  settling=true;cancelAnimationFrame(frame);frame=0;const end=commit?g.width:0,finish=()=>{try{if(commit)g.go();}finally{clean(g,commit);}};
  if(g.still){finish();return;}
  const from=edgeFrame(g.dx,g.width),to=edgeFrame(end,g.width),timing={duration:edgeSettleMs(g.dx,end,g.width),easing:'cubic-bezier(.2,.8,.2,1)',fill:'forwards'};
  g.animations=[g.node.animate([{transform:shift(from.page)},{transform:shift(to.page)}],timing)];
  if(g.parent)g.animations.push(g.parent.animate([{transform:shift(from.parent)},{transform:shift(to.parent)}],timing),g.shade.animate([{opacity:from.shade},{opacity:to.shade}],timing));
  Promise.all(g.animations.map(a=>a.finished)).then(finish,()=>clean(g,false));
 }
 document.addEventListener('touchstart',e=>{
  if(settling||gesture)return;const t=e.touches[0];if(e.touches.length!==1||t.clientX>28||e.target.closest('.map-picker,input,textarea,select,#crop-canvas'))return;
  const dialog=[...document.querySelectorAll('dialog[open]')].at(-1);
  const wx=document.querySelector('#wechat-view'),wxOpen=wx&&!wx.hidden;
  if(!dialog&&wxOpen&&wx.querySelector('.wx-actions'))return;
  const overlay=!dialog&&wxOpen?([...wx.querySelectorAll('.wx-sheet,.wx-preview')].at(-1)||wx):null;
  const node=dialog||overlay||[...document.querySelectorAll('#chat-view,#chat-list-view,#space-view')].find(n=>!n.hidden);if(!node)return;
  const parent=dialog||overlay?null:document.querySelector(node.id==='chat-view'?'#chat-list-view':'#home-view');
  gesture={node,overlay:Boolean(overlay),parent:parent===node||!parent?.hidden?null:parent,x:t.clientX,y:t.clientY,dx:0,width:innerWidth,owned:false,samples:[{x:t.clientX,t:performance.now()}],go:()=>{if(overlay){overlay.dispatchEvent(new Event('roche-back',{bubbles:true,cancelable:true}));}else if(dialog){if(dialog.dispatchEvent(new Event('roche-back',{cancelable:true})))dialog.close();}else navigate(node.id==='chat-view'?'chat':'home');}};
 },{passive:true});
 document.addEventListener('touchmove',e=>{
  const g=gesture;if(!g)return;if(e.touches.length!==1){gesture=null;if(g.owned)settle(g,false);return;}
  const t=e.touches[0],dx=t.clientX-g.x,dy=t.clientY-g.y;g.samples.push({x:t.clientX,t:performance.now()});if(g.samples.length>12)g.samples.shift();
  if(!g.owned&&Math.abs(dy)>16&&Math.abs(dy)>Math.abs(dx)){gesture=null;return;}
  if(!g.owned&&dx>10&&dx>Math.abs(dy)*1.4)own(g);
  if(g.owned){if(e.cancelable)e.preventDefault();g.dx=Math.max(0,Math.min(g.width,dx));if(!frame)frame=requestAnimationFrame(()=>paint(g));}
 },{passive:false});
 document.addEventListener('touchend',e=>{const g=gesture;gesture=null;if(!g?.owned)return;const t=e.changedTouches?.[0],now=performance.now();if(t)g.samples.push({x:t.clientX,t:now});settle(g,edgeCommit(g.dx,edgeVelocity(g.samples,now),g.width));},{passive:true});
 document.addEventListener('touchcancel',()=>{const g=gesture;gesture=null;if(g?.owned)settle(g,false);},{passive:true});
}

// Remember content before a resize: mobile app-switch animations can temporarily
// widen the column and clamp scrollTop before visibilitychange even fires.
export function initReadingPosition(scroller,getContext){
 let anchor=null,geometry='',expected=null;
 const size=()=>`${scroller.clientWidth}:${scroller.clientHeight}`;
 const visible=()=>scroller.clientWidth>0&&scroller.clientHeight>0&&!scroller.closest('[hidden]');
 const pieces=turn=>[...turn.querySelectorAll('.bubble p,.bubble li,.bubble pre,.bubble h1,.bubble h2,.bubble h3,.bubble blockquote')];
 function capture(){
  if(document.hidden||!visible())return;
  const top=scroller.getBoundingClientRect().top,turn=[...scroller.querySelectorAll('.turn')].find(n=>n.getBoundingClientRect().bottom>top);
  if(!turn)return;
  const children=pieces(turn),index=children.findIndex(n=>n.getBoundingClientRect().bottom>top),node=children[index]||turn,rect=node.getBoundingClientRect();
  anchor={context:getContext(),id:turn.dataset.id,index,offset:rect.top-top,height:rect.height,width:scroller.clientWidth,pinned:scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<24};
  geometry=size();expected=null;
 }
 function restore(){
  if(!visible())return;
  if(!anchor||anchor.context!==getContext()){anchor=null;capture();return;}
  geometry=size();
  const turn=[...scroller.querySelectorAll('.turn')].find(n=>n.dataset.id===anchor.id);
  if(!turn){anchor=null;capture();return;}
  const node=pieces(turn)[anchor.index]||turn,rect=node.getBoundingClientRect();
  const offset=anchor.width===scroller.clientWidth?anchor.offset:anchor.offset*Math.min(4,rect.height/Math.max(1,anchor.height));
  const target=anchor.pinned?scroller.scrollHeight:scroller.scrollTop+rect.top-scroller.getBoundingClientRect().top-offset;
  scroller.scrollTop=target;expected=scroller.scrollTop;
 }
 scroller.addEventListener('scroll',()=>{
  // A resize-induced clamp must not replace the pre-resize bookmark.
  if(size()!==geometry||document.hidden)return;
  if(expected!==null&&Math.abs(scroller.scrollTop-expected)<1){expected=null;return;}
  capture();
 },{passive:true});
 new ResizeObserver(()=>{if(size()!==geometry)restore();}).observe(scroller);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)restore();});
 window.addEventListener('pageshow',restore);
 return {sync(){if(!anchor||anchor.context!==getContext()){anchor=null;capture();}}};
}
