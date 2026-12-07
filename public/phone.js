import {t as uiT,uiText,uiAttr,uiTextDyn,uiAttrDyn,uiLocale,onLanguageChange} from './i18n.js';
import './i18n-chat.js';
import './i18n-media.js';
import {createPhoneTurn} from './phone-turns.js';
import {storyPicker,storySelection} from './story-scope.js';

let showPhone;
export function openPhone(conversation){return showPhone?.(conversation);}

// A tenth of a second of 8 kHz 16-bit mono silence as WAV (the page's media-src allows blob: but not data:).
export function silentWav(samples = 800) {
  const buffer = new ArrayBuffer(44 + samples * 2), view = new DataView(buffer), text = (at, value) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); text(8, 'WAVE'); text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true); view.setUint32(28, 16000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, samples * 2, true);
  return buffer;
}
// Reply playback on the call screen. The state (idle, loading, playing, paused, blocked) is published on
// player.dataset.state for look-call.js. iOS Safari rejects play() outside a tap unless the element was unlocked
// inside one: a rejected start waits for a tap ("blocked") and is never reported as an interrupted reply.
export function createReplyPlayer(player, {report = () => {}} = {}) {
  let playingId = null, audibleId = null, blockedId = null;
  const set = state => { if (player.dataset.state !== state) player.dataset.state = state; };
  // play() must run synchronously inside the tap that asked for it.
  const attempt = () => { try { return Promise.resolve(player.play()); } catch (e) { return Promise.reject(e); } };
  function start(id) {
    playingId = id; audibleId = null; blockedId = null; set('loading');
    return attempt().then(() => {
      if (playingId !== id) return 'stale';
      audibleId = id; set('playing'); report(id, 'playing'); return 'playing';
    }, error => {
      if (playingId !== id) return 'stale';
      playingId = null;
      if (error?.name === 'NotAllowedError') { blockedId = id; set('blocked'); return 'blocked'; }
      set('idle'); return 'failed';
    });
  }
  set('idle');
  return {
    get playingId() { return playingId; },
    get blockedId() { return blockedId; },
    play(id, src) { player.src = src; return start(id); },
    toggle() {
      if (blockedId) return start(blockedId);
      const id = playingId;
      if (!id || audibleId !== id) return Promise.resolve(id ? 'loading' : 'idle');
      if (!player.paused) { player.pause(); set('paused'); return Promise.resolve('paused'); }
      return attempt().then(() => { if (playingId === id) set('playing'); return 'playing'; }, () => { if (playingId === id) set('paused'); return 'paused'; });
    },
    // The system or another app paused the reply.
    paused() { if (playingId && audibleId === playingId && !player.ended) set('paused'); },
    ended() { const id = playingId; if (!id) return false; playingId = audibleId = null; set('idle'); report(id, 'heard'); return true; },
    // Hang-up or 打断: only audio that actually started counts as interrupted.
    stop({quiet = false} = {}) {
      const id = playingId, heard = Boolean(id) && audibleId === id;
      playingId = audibleId = blockedId = null; player.pause(); set('idle');
      if (heard && !quiet) report(id, 'interrupted');
      return heard;
    }
  };
}

export function initPhone({conversation, csrf, isBusy}) {
  const $ = s => document.querySelector(s);
  let call = null, live = false, stream, context, analyser, recording = null, pendingAudio = null;
  let vadTimer, pollTimer, beatTimer, polling = false, uploading = null, silent = null;
  // Dialling: three rings, then a short "connected" tone; replies and listening wait for it.
  let ringing = null, connected = true;
  let storySelect,storyList=[],storyRun=0,dialing=false,dialRun=0;
  const played = new Set(), rows = new Map();
  const api = async data => {
    const r = await fetch('/api/phone', {method:'POST', headers:{'content-type':'application/json','x-csrf-token':csrf()}, body:JSON.stringify(data)});
    const v = await r.json(); if (!r.ok) throw Error(v.error || '通话请求失败'); return v;
  };
  const dialog = document.createElement('dialog');
  dialog.id = 'phone-dialog';
  dialog.innerHTML = "<div class=\"dialog-heading\"><h2><span data-i18n=\"语音电话\">语音电话</span></h2><button type=\"button\" id=\"phone-close\" class=\"text-button\"><span data-i18n=\"关闭\">关闭</span></button></div>"
    + "<p class=\"settings-help\"><span data-i18n=\"绑定当前故事的人设与记忆。通话文字独立保存，不自动进入剧情、记忆或统计。语音由 ElevenLabs 识别与朗读，文字发给当前 Claude 连接；使用手机需 HTTPS。\">绑定当前故事的人设与记忆。通话文字独立保存，不自动进入剧情、记忆或统计。语音由 ElevenLabs 识别与朗读，文字发给当前 Claude 连接；使用手机需 HTTPS。</span></p>"
    + "<div class=\"phone-pacing\"><label for=\"phone-turn-mode\"><span data-i18n=\"什么时候让他接话\">什么时候让他接话</span></label><select id=\"phone-turn-mode\" aria-describedby=\"phone-turn-help\"><option value=\"5000\" data-i18n=\"停顿 5 秒后 · 从容\">停顿 5 秒后 · 从容</option><option value=\"8000\" data-i18n=\"停顿 8 秒后 · 慢慢想\">停顿 8 秒后 · 慢慢想</option><option value=\"3000\" data-i18n=\"停顿 3 秒后 · 紧凑\">停顿 3 秒后 · 紧凑</option><option value=\"manual\" data-i18n=\"由我点「说完了」\">由我点「说完了」</option></select><p id=\"phone-turn-help\" class=\"settings-help\"></p></div>"
    + "<button type=\"button\" id=\"phone-start\" class=\"primary-button\"><span data-i18n=\"拨打电话\">拨打电话</span></button>"
    + "<div class=\"phone-controls\" hidden><button type=\"button\" id=\"phone-finish\" class=\"primary-button\" disabled><span data-i18n=\"说完了\">说完了</span></button><button type=\"button\" id=\"phone-interrupt\" class=\"text-button\"><span data-i18n=\"打断 / 继续说\">打断 / 继续说</span></button><button type=\"button\" id=\"phone-end\" class=\"text-button\"><span data-i18n=\"挂断\">挂断</span></button></div>"
    + '<p id="phone-status" role="status"></p><audio id="phone-player" hidden></audio><div id="phone-lines"></div>'
    + "<p class=\"settings-help\"><span data-i18n=\"单段录音约两分钟；达到上限会暂停，等你确认发送。历史通话请到首页「通话记录」查看。\">单段录音约两分钟；达到上限会暂停，等你确认发送。历史通话请到首页「通话记录」查看。</span></p>";
  document.body.append(dialog);
  const storyHost=document.createElement('div');storyHost.className='phone-story';dialog.querySelector('.dialog-heading').after(storyHost);
  let lastStatus;
  const status = source => { if(lastStatus===source)return;lastStatus=source;uiTextDyn($('#phone-status'),typeof source==='function'?source:()=>uiT(source)); };
  const player = $('#phone-player'), pacing = $('#phone-turn-mode'), finish = $('#phone-finish');
  // The native <audio> stays hidden: a streamed reply has no duration, so iOS drew it as a grey "直播" bar.
  // look-call.js shows the reply state and sends taps back as roche-phone-toggle.
  const reply = createReplyPlayer(player, {report: (lineId, value) => api({action:'playback',lineId,value}).catch(() => {})});
  try { const saved = localStorage.getItem('roche-phone-turn-mode'); if (['3000','5000','8000','manual'].includes(saved)) pacing.value = saved; } catch {}
  function paceHelp() {
    uiTextDyn($('#phone-turn-help'),()=>pacing.value === 'manual'
      ? uiT('中间可以停下来想，点「说完了」才发送。这台设备会记住你的选择。')
      : uiT('没开口时会一直等你；开口后安静 ') + Number(pacing.value) / 1000 + uiT(' 秒才发送。也可点「说完了」立即发送。'));
  }
  paceHelp();
  pacing.onchange = () => {
    try { localStorage.setItem('roche-phone-turn-mode', pacing.value); } catch {}
    recording?.turn.configure(pacing.value, performance.now()); paceHelp();
  };
  const button = document.createElement('button'); button.className = 'icon-button phone-call-trigger'; button.type = 'button'; uiAttrDyn(button,'title',()=>uiT('语音电话')); uiAttrDyn(button,'aria-label',()=>uiT('语音电话'));
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 3 4 1 1 5-2 2a15 15 0 0 0 5 5l2-2 5 1 1 4c-1 3-5 3-9 1C6 17 2 11 3 6Z" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';
  $('.chat-header .settings-trigger').before(button);

  function discardRecording() {
    clearInterval(vadTimer);
    const current = recording; recording = null;
    if (current) { current.recorder.onstop = null; current.recorder.ondataavailable = null; if (current.recorder.state === 'recording') current.recorder.stop(); }
  }
  function stopMic() {
    discardRecording(); pendingAudio = null; finish.disabled = true;
    stream?.getTracks().forEach(t => t.stop()); stream = null; context?.close().catch(() => {}); context = null;
  }
  function stopRecording(reason) {
    if (!recording || recording.stopping) return;
    recording.stopping = true; recording.reason = reason; clearInterval(vadTimer); finish.disabled = true; recording.recorder.stop();
  }
  async function sendAudio() {
    if (!live || uploading || !pendingAudio) return;
    const draft = pendingAudio; uploading = draft; finish.disabled = true; status('正在识别并保存…');
    try {
      const audio = await new Promise((resolve,reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(',')[1]); r.onerror = reject; r.readAsDataURL(draft.blob); });
      if (!live || call?.id !== draft.callId) return;
      await api({action:'speak',id:draft.callId,utteranceId:draft.id,audio,mime:draft.blob.type});
      if (!live || call?.id !== draft.callId) return;
      pendingAudio = null; status('Claude 正在回应…');
    } catch (e) {
      if (live && call?.id === draft.callId) status(()=>uiT('{error}。这段录音还在，点「说完了」重试。',{error:uiT(e.message)}));
    } finally {
      if (uploading === draft) uploading = null;
      if (live && call?.id === draft.callId) { finish.disabled = !pendingAudio; await poll(); }
    }
  }
  function finishUtterance() {
    if (pendingAudio) { sendAudio(); return; }
    if (!recording || recording.stopping) return;
    // A deliberate tap also accepts quiet speech that the local detector missed.
    stopRecording('manual');
  }
  function listen() {
    if (!live || reply.playingId || reply.blockedId || uploading || pendingAudio || !stream || recording) return;
    const mime = ['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(stream, {...(mime ? {mimeType:mime} : {}), audioBitsPerSecond:64000});
    const current = {recorder:rec,callId:call.id,turn:createPhoneTurn(performance.now(),pacing.value),chunks:[],bytes:0,reason:null,stopping:false};
    recording = current;
    rec.ondataavailable = e => {
      if (recording !== current || !e.data.size) return;
      current.chunks.push(e.data); current.bytes += e.data.size;
      if (current.bytes >= 4 * 1024 * 1024 && !current.stopping) stopRecording('limit');
    };
    rec.onstop = () => {
      if (recording !== current || !live || call?.id !== current.callId) return;
      clearInterval(vadTimer); recording = null;
      if (current.reason === 'recycle') { listen(); return; }
      const blob = new Blob(current.chunks, {type:rec.mimeType});
      if (!blob.size) { listen(); return; }
      pendingAudio = {blob,callId:current.callId,id:crypto.randomUUID()};
      if (current.reason === 'limit') { finish.disabled = false; status('这段已录满，录音已暂停。点「说完了」发送后可以接着说。'); }
      else sendAudio();
    };
    rec.onerror = () => { if (recording === current) hangup(); };
    rec.start(1000); finish.disabled = false; status('正在听，慢慢想，准备好了再说…');
    const values = new Uint8Array(analyser.fftSize);
    vadTimer = setInterval(() => {
      analyser.getByteTimeDomainData(values); let sum = 0; for (const n of values) sum += (n - 128) ** 2;
      const result = current.turn.sample(Math.sqrt(sum / values.length), performance.now());
      if (result.action !== 'listen') { stopRecording(result.action); return; }
      status(result.phase === 'waiting' ? '正在听，慢慢想，准备好了再说…' : result.phase === 'speaking' ? '听到了，你可以继续说…' : pacing.value === 'manual' ? '还在听，想好了接着说；说完再点按钮。' : '还在听，你可以继续说，也可以点「说完了」。');
    },100);
  }
  async function poll() {
    if (!call || polling) return;
    const id = call.id; polling = true;
    try {
      const r = await fetch('/api/phone?id=' + encodeURIComponent(id)); if (!r.ok) throw Error('通话记录暂时无法读取');
      const data = await r.json(); if (call?.id !== id) return; call = data.call;
      paintLines(data.lines);
      if (live && call.status !== 'active') { await hangup(false); return; }
      if (live && connected) {
        const next = data.lines.find(l => l.role === 'assistant' && l.hasAudio && !played.has(l.id));
        if (next && !reply.playingId && !reply.blockedId) playLine(next.id);
        else if (!data.busy && !reply.playingId && !reply.blockedId && !uploading) listen();
      }
    } catch (e) { status(e.message); } finally { polling = false; }
  }
  // Lines update in place: new text types out, and the newest line scrolls into view
  // unless User scrolled the transcript herself in the last few seconds.
  function paintLines(lines) {
    const root = $('#phone-lines'), keep = new Set(lines.map(l => l.id));
    for (const [id, r] of rows) if (!keep.has(id) || !root.contains(r.row)) { clearInterval(r.timer); rows.delete(id); r.row.remove(); }
    let changed = null;
    for (const l of lines) {
      let r = rows.get(l.id);
      if (!r) {
        const row = document.createElement('div'); row.className = 'phone-line';
        const label = document.createElement('small'), text = document.createElement('p');
        row.append(label, text); root.append(row); r = {row, label, text, shown: '', timer: null, play: null}; rows.set(l.id, r);
      }
      uiTextDyn(r.label,()=>(l.role === 'user' ? uiT('我') : l.role === 'assistant' ? 'Claude' : uiT('系统')) + ' · ' + (l.status === 'pending' ? uiT('正在生成') : l.status === 'interrupted' ? uiT('未完成') : uiT('已保存')) + (l.role === 'assistant' ? ' · ' + ({heard:uiT('已播放'),playing:uiT('播放状态待确认'),interrupted:uiT('播放被打断'),not_played:uiT('未播放')}[l.playback]) : ''));
      if (l.hasAudio && !r.play) { r.play = document.createElement('button'); r.play.className = 'text-button'; uiTextDyn(r.play,()=>uiT('播放录音')); r.play.onclick = () => playLine(l.id); r.row.append(r.play); }
      const full = l.text || '';
      if (full !== r.target) { r.target = full; typeOut(r, live); changed = r; }
    }
    if (changed) follow();
  }
  // One instant jump to the bottom of the dialog (its own scroll box); no smooth scrolling that
  // fights the typing, and nothing at all while User is reading back.
  // The box that actually scrolls differs by layout (dialog, an inner panel or the page), so find it.
  function scroller() {
    for (let el = $('#phone-lines'); el && el !== document.body; el = el.parentElement) {
      const y = getComputedStyle(el).overflowY;
      if ((y === 'auto' || y === 'scroll') && el.scrollHeight > el.clientHeight + 1) return el;
    }
    return document.scrollingElement;
  }
  // Pinned while the view sits at the bottom; scrolling up unpins, scrolling back down pins again.
  let pinned = true;
  document.addEventListener('scroll', e => {
    const box = e.target === document ? document.scrollingElement : e.target;
    if (box === scroller()) pinned = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  }, true);
  function follow() { if (!live || !pinned) return; const box = scroller(); box.scrollTop = box.scrollHeight; }
  function typeOut(r, animate) {
    clearInterval(r.timer);
    const full = r.target, from = full.startsWith(r.shown) ? r.shown.length : 0;
    if (!animate || matchMedia('(prefers-reduced-motion: reduce)').matches) { r.shown = full; r.text.textContent = full; return; }
    let at = from; const step = Math.max(1, Math.ceil((full.length - from) / 60));
    r.timer = setInterval(() => {
      at = Math.min(full.length, at + step); r.shown = full.slice(0, at); r.text.textContent = r.shown;
      follow();
      if (at >= full.length) clearInterval(r.timer);
    }, 28);
  }
  function connectTone() {
    try {
      const t = context.currentTime, gain = context.createGain(); gain.connect(context.destination);
      for (const [freq, start, length] of [[660, 0, .09], [990, .12, .16]]) {
        const osc = context.createOscillator(); osc.frequency.value = freq; osc.connect(gain);
        gain.gain.setValueAtTime(0.0001, t + start); gain.gain.exponentialRampToValueAtTime(0.18, t + start + .02); gain.gain.exponentialRampToValueAtTime(0.0001, t + start + length);
        osc.start(t + start); osc.stop(t + start + length + .02);
      }
    } catch {}
  }
  function playLine(id) {
    if (pendingAudio || uploading || recording?.turn.spoke || recording?.stopping) { status('请先点「说完了」发送这段录音，再播放。'); return; }
    discardRecording(); finish.disabled = true; played.add(id);
    reply.play(id, '/api/phone/audio/' + encodeURIComponent(id)).then(result => {
      if (result === 'blocked') status('他的回复到了，轻点下方就能听。');
      else if (result === 'failed') { status('这段回复没能播放，稍后可在通话记录里重听。'); if (live) poll(); }
    });
  }
  player.onended = () => { reply.ended(); if (live) poll(); };
  player.addEventListener('pause', () => reply.paused());
  player.addEventListener('roche-phone-toggle', () => {
    const waiting = reply.blockedId;
    reply.toggle().then(result => { if (waiting && result === 'playing') status('正在播放他的回复…'); });
  });
  // iOS Safari lets this element start replies from the poll loop only after it played once inside a tap.
  function unlockPlayback() {
    if (reply.playingId) return;
    try {
      silent ||= URL.createObjectURL(new Blob([silentWav()], {type:'audio/wav'}));
      player.src = silent;
      player.play()?.then(() => { if (player.src === silent) player.pause(); }, () => {});
    } catch {}
  }
  // Started inside the 拨打电话 tap so iOS allows it; resolves when the rings finish (or fail).
  function startRing() {
    connected = false;
    return new Promise(resolve => {
      try {
        // The safety limit follows the file's own length (13.2 s now), so it never cuts the last ring.
        ringing = new Audio('/sounds/dialing.mp3'); ringing.onended = ringing.onerror = () => resolve();
        let limit = setTimeout(resolve, 30000);
        ringing.onloadedmetadata = () => { if (Number.isFinite(ringing?.duration)) { clearTimeout(limit); limit = setTimeout(resolve, ringing.duration * 1000 + 1500); } };
        ringing.play()?.catch(() => resolve());
      } catch { resolve(); }
    });
  }
  function stopRing() { if (ringing) { ringing.onended = ringing.onerror = null; ringing.pause(); ringing = null; } connected = true; }
  async function hangup(send = true) {
    ++dialRun;dialing=false;if(storySelect)storySelect.disabled=false;
    live = false; clearInterval(pollTimer); clearInterval(beatTimer); stopMic(); reply.stop(); stopRing();
    if (send && call) await api({action:'end',id:call.id,reason:document.hidden ? 'interrupted' : 'ended'}).catch(() => {});
    $('.phone-controls').hidden = true; $('#phone-start').hidden = false;
    status('通话已结束。请在首页「通话记录」回看；最后未完成识别的语音可能缺失。'); if (!polling) await poll();
  }
  const syncStory=()=>{
    dialog.dataset.conversation=storySelect?.value||'';
    dialog.dataset.conversationTitle=storyList.find(c=>c.id===storySelect?.value)?.title||'';
    document.dispatchEvent(new CustomEvent('roche-phone-story',{detail:{conversation:dialog.dataset.conversation,title:dialog.dataset.conversationTitle}}));
  };
  showPhone=async initial=>{
    if(live||dialing){dialog.showModal();return;}
    const run=++storyRun;call=null;pinned=true;for(const r of rows.values())clearInterval(r.timer);rows.clear();$('#phone-lines').replaceChildren();reply.stop({quiet:true});status('');
    const preferred=initial??conversation();storySelect=null;storyHost.replaceChildren();dialog.dataset.conversation=preferred||'';dialog.dataset.conversationTitle='';$('#phone-start').disabled=true;dialog.showModal();
    try{
      const response=await fetch('/api/conversations'),data=await response.json();if(!response.ok)throw Error(data.error);if(run!==storyRun||!dialog.open)return;
      storyList=data.conversations;const picker=storyPicker({conversations:storyList,value:storySelection(storyList,preferred),id:'phone-story',onChange:syncStory});storySelect=picker.select;storyHost.append(picker.label);syncStory();
    }catch(e){if(run===storyRun)status(e.message);}finally{if(run===storyRun)$('#phone-start').disabled=false;}
  };
  button.onclick=()=>openPhone();
  document.addEventListener('roche-open-phone',event=>openPhone(typeof event.detail==='string'?event.detail:event.detail?.conversation));
  $('#phone-close').onclick = async () => { ++storyRun;if (live||dialing) await hangup(); dialog.close(); };
  dialog.addEventListener('cancel',e => { ++storyRun;if (live||dialing) { e.preventDefault(); hangup().then(() => dialog.close()); } });
  $('#phone-start').onclick = async () => {
    if (isBusy()) { status('请等当前回复完成。'); return; }
    const selectedStory=storySelect?.value;if(!storyList.some(c=>c.id===selectedStory)){status('请选择仍然存在的故事。');return;}
    const run=++dialRun;dialing=true;storySelect.disabled=true;syncStory();
    const b = $('#phone-start'); b.disabled = true;
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw Error('麦克风需要HTTPS或本机localhost，请使用Roche手机HTTPS地址。');
      // Still inside the tap, before any await: unlock reply playback and start the audio context.
      unlockPlayback(); context = new AudioContext(); context.resume().catch(() => {});
      const rang = startRing();
      const requestedStream = await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}});
      if(run!==dialRun){requestedStream.getTracks().forEach(t=>t.stop());return;}stream=requestedStream;
      for (const track of stream.getAudioTracks()) { track.onended = () => { if (live) hangup(); }; track.onmute = () => { if (live) hangup(); }; }
      await context.resume(); analyser = context.createAnalyser(); analyser.fftSize = 1024; context.createMediaStreamSource(stream).connect(analyser);
      if(run!==dialRun)return;
      const started=await api({action:'start',conversation:selectedStory});
      if(run!==dialRun){await api({action:'end',id:started.id,reason:'interrupted'}).catch(()=>{});return;}
      call=started;live = true; played.clear(); b.hidden = true; $('.phone-controls').hidden = false;
      pollTimer = setInterval(poll,1200); beatTimer = setInterval(() => api({action:'beat',id:call.id}).catch(() => hangup(false)),15000);
      status('正在拨号…'); const greeting = api({action:'greet',id:call.id}).catch(e => { status(e.message); });
      await rang; if (!live) return; stopRing(); connectTone(); status('已接通，等 Claude 开口…');
      await greeting; await poll();
    } catch (e) { if(run===dialRun){stopMic(); stopRing(); status(e.message);} } finally { if(run===dialRun){dialing=false;b.disabled = false;storySelect.disabled=live;} }
  };
  finish.onclick = finishUtterance; $('#phone-end').onclick = () => hangup();
  $('#phone-interrupt').onclick = async () => {
    try { reply.stop(); await api({action:'interrupt',id:call.id}); if (!recording && !pendingAudio && !uploading) status('已打断，准备继续听…'); }
    catch (e) { status(e.message); }
  };
  document.addEventListener('visibilitychange',() => { if (document.hidden && live) hangup(); });
  window.addEventListener('pagehide',() => { if (live && call) { fetch('/api/phone',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf()},body:JSON.stringify({action:'end',id:call.id,reason:'interrupted'}),keepalive:true}); stopMic(); } });
}
