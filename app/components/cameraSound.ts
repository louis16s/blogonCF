import { INTRO_DURATION_MS } from "./introState";

// Called from a user gesture only. Schedule remaining events on the audio clock.
export function cameraSound(stage: HTMLElement) {
  const audio = new AudioContext();
  const elapsed = Number(stage.getAnimations()[0]?.currentTime ?? 0) / 1000;
  const start = audio.currentTime - elapsed;
  const tick = (phase: number, pitch: number, duration: number, volume: number) => {
    const at = start + phase * INTRO_DURATION_MS / 1000;
    if (at < audio.currentTime) return;
    const buffer = audio.createBuffer(1, Math.ceil(audio.sampleRate * duration), audio.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) {
      const t = i / audio.sampleRate;
      const strike = Math.sin(2 * Math.PI * pitch * t) + (Math.random() - .5) * 1.4;
      samples[i] = strike * volume * Math.exp(-6 * t / duration);
    }
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(audio.destination);
    source.start(at);
  };
  for (let i = 0; i < 14; i++) tick(.15 + i * .0055, 920 + i * 31, .026, .035);
  tick(.23, 380, .085, .09);
  tick(.27, 510, .06, .055);
  for (let i = 0; i < 7; i++) tick(.30 + i * .04, 1550, .037, .045);
  tick(.8, 490, .055, .09);
  tick(.81, 190, .12, .12);
  tick(.843, 320, .075, .075);
  return audio;
}
