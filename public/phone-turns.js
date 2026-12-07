// Local turn detection only: silence is not a new user message.
export function createPhoneTurn(startedAt, preference = '5000') {
  let mode = preference, candidateAt = null, firstVoice = null, lastVoice = null;
  return {
    get spoke() { return firstVoice !== null; },
    configure(value, now) { mode = value; if (lastVoice !== null) lastVoice = now; },
    sample(rms, now) {
      // In manual mode retain even very quiet speech instead of recycling it.
      if (mode === 'manual' && now - startedAt >= 120000) return { action: 'limit', phase: 'paused' };
      if (rms > 5) {
        candidateAt ??= now;
        // Two adjacent samples reject a single click without losing the audio onset.
        if (firstVoice === null && now - candidateAt >= 100) firstVoice = candidateAt;
        if (firstVoice !== null) lastVoice = now;
      } else candidateAt = null;
      if (firstVoice === null) return { action: mode !== 'manual' && now - startedAt >= 30000 && candidateAt === null ? 'recycle' : 'listen', phase: 'waiting' };
      if (now - firstVoice >= 120000) return { action: 'limit', phase: 'paused' };
      const quietFor = now - lastVoice;
      if (mode !== 'manual' && quietFor >= (Number(mode) || 5000)) return { action: 'send', phase: 'paused' };
      return { action: 'listen', phase: quietFor >= 800 ? 'paused' : 'speaking' };
    }
  };
}
