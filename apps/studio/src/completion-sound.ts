/** A short, soft pair of notes with no media file or playback controls. */
export async function playCompletionSound(
  requireGesture = true,
): Promise<void> {
  // A browser workbench may only play once the user has interacted with it.
  if (requireGesture && !navigator.userActivation?.hasBeenActive) return;
  const audio = new AudioContext();
  try {
    if (audio.state === "suspended") await audio.resume();
    const size = Math.ceil(audio.sampleRate * 0.38);
    const buffer = audio.createBuffer(1, size, audio.sampleRate);
    const samples = buffer.getChannelData(0);
    for (const [offset, pitch, volume] of [
      [0, 587.33, 0.11],
      [0.105, 783.99, 0.085],
    ]) {
      const start = Math.floor(offset * audio.sampleRate);
      for (let index = start; index < size; index++) {
        const elapsed = (index - start) / audio.sampleRate;
        const phase = 2 * Math.PI * pitch * elapsed;
        const envelope =
          Math.min(elapsed / 0.014, 1) *
          Math.exp(-elapsed * 20) *
          Math.min((size - 1 - index) / (audio.sampleRate * 0.045), 1);
        samples[index] +=
          volume * envelope * (Math.sin(phase) + 0.12 * Math.sin(phase * 2));
      }
    }
    const sound = audio.createBufferSource();
    sound.buffer = buffer;
    sound.connect(audio.destination);
    await new Promise<void>((resolve) => {
      sound.onended = () => resolve();
      sound.start();
    });
  } finally {
    await audio.close();
  }
}
