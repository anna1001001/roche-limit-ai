// LOOK chat page (F-Chat): header layout, status dot and conversation name. User asked for no feature
// shortcuts (待填坑, 记忆) in the chat header; those pages open from Home.
// Only moves or adds controls; every existing button keeps its own handler.
const $ = s => document.querySelector(s);
const make = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
export const statusState = text => /^(?:已连接|Connected)$/.test(text) ? 'online' : /正在|回复|Replying|Typing/.test(text) ? 'busy' : /中断|失败|重新登录|failed|lost|sign-in/i.test(text) ? 'error' : 'offline';
export function initLookChat({conversationTitle}) {
 const header = $('.chat-header'), toolbar = header?.querySelector('.chat-toolbar');
 if (!toolbar || header.classList.contains('look-chat-header')) return;
 header.classList.add('look-chat-header');
 // Calls sit at the top right, outside the tool pill.
 const call = toolbar.querySelector('.phone-call-trigger');
 if (call) { call.classList.add('look-call'); header.append(call); }
 const status = $('#connection-status'), line = make('div', 'look-status-line'), title = make('span', 'look-chat-title');
 status.before(line); line.append(status, title);
 const count = header.querySelector('.chat-character-count'); if (count) line.append(count);
 const paintStatus = () => { status.dataset.state = statusState(status.textContent); };
 new MutationObserver(paintStatus).observe(status, {childList: true, characterData: true, subtree: true}); paintStatus();
 const paintTitle = async () => { try { title.textContent = await conversationTitle() || ''; } catch { title.textContent = ''; } };
 new MutationObserver(() => { if (!$('#chat-view').hidden) paintTitle(); }).observe($('#chat-view'), {attributes: true, attributeFilter: ['hidden']});
 paintTitle();
}
