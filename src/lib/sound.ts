let audioCtx: AudioContext | null = null;
let sfxEnabled = true;

export function setSfxEnabled(enabled: boolean): void {
  sfxEnabled = enabled;
}

export function isSfxEnabled(): boolean {
  return sfxEnabled;
}

export function unlockAudio(): void {
  try {
    if (!audioCtx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume();
    }
  } catch {
    // AudioContext unavailable
  }
}

function playTone(
  freq: number,
  dur: number,
  type: OscillatorType = 'sine',
  vol = 0.08,
  slideTo: number | null = null
): void {
  if (!sfxEnabled) return;
  try {
    unlockAudio();
    if (!audioCtx) return;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    if (slideTo) {
      osc.frequency.exponentialRampToValueAtTime(slideTo, audioCtx.currentTime + dur);
    }
    gain.gain.setValueAtTime(vol, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + dur);
  } catch {
    // Ignore WebAudio restrictions
  }
}

export const sfx = {
  pressYou: () => playTone(520, 0.08, 'triangle', 0.11, 760),
  pressBot: () => playTone(320, 0.05, 'sine', 0.035, 280),
  lateTick: (secLeft: number) =>
    playTone(secLeft <= 2 ? 980 : 720, 0.06, 'square', 0.055, secLeft <= 2 ? 840 : 640),
  crash: () => playTone(165, 0.32, 'sawtooth', 0.14, 38),
  win: () => {
    playTone(523, 0.11, 'triangle', 0.11);
    setTimeout(() => playTone(659, 0.11, 'triangle', 0.11), 85);
    setTimeout(() => playTone(784, 0.22, 'triangle', 0.13), 170);
  },
};
