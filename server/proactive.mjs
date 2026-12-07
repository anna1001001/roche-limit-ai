export function createProactive({ store,isBusy,run,now = () => new Date(),random = Math.random }) {
  let running = false, controller;
  const delay = () => (90 + random()*90)*60000;
  function reset() {
    controller?.abort();
    const s = store.schedule(); store.setSchedule({ ...s,next_at:now().getTime()+delay() });
  }
  async function tick() {
    const settings = store.preferences(), date = now(), ms = date.getTime();
    if (!settings.proactive || running || isBusy()) return;
    let s = store.schedule();
    const day = [date.getFullYear(),date.getMonth()+1,date.getDate()].join('-');
    if (s.day !== day) s = { ...s,day,attempts:0,sent:0 };
    if (!s.next_at) { store.setSchedule({ ...s,next_at:ms+delay() }); return; }
    if (ms < s.next_at || s.sent >= 2 || s.attempts >= 4 || date.getHours() < 9 || date.getHours() >= 22) return;
    const last = store.latest(settings.proactiveConversation);
    // A proactive message always belongs to one chosen conversation, which must have started.
    if (!last || ms - Date.parse(last.replied_at || last.created_at) < 30*60000) return;
    running = true; controller = new AbortController();
    store.setSchedule({ ...s,next_at:ms+delay(),attempts:s.attempts+1 });
    store.logActivity('proactive','started','',settings.proactiveConversation);
    try {
      const delivered = await run(settings,controller.signal);
      store.logActivity('proactive',delivered?'sent':'quiet','',settings.proactiveConversation);
      if (delivered) { const latest = store.schedule(); store.setSchedule({ ...latest,sent:latest.sent+1 }); }
    } catch { store.logActivity('proactive',controller.signal.aborted?'cancelled':'failed','',settings.proactiveConversation); }
    finally { running = false; controller = null; }
  }
  return { tick,reset,stop:() => controller?.abort() };
}
