/** Keeps streaming progress separate from content replacement and native IME input. */
export class OutlineRenderQueue {
  private signature = "";
  private composing = false;
  private pending: { signature: string; render: () => void } | null = null;

  reset(): void {
    this.signature = "";
    this.composing = false;
    this.pending = null;
  }
  beginComposition(): void {
    this.composing = true;
  }
  /** Called after compositionend's final input event has been delivered. */
  finishComposition(): void {
    this.composing = false;
    const pending = this.pending;
    this.pending = null;
    if (pending) this.commit(pending.signature, pending.render);
  }
  request(
    signature: string,
    render: () => void,
    updateActivity: () => void,
  ): void {
    if (signature === this.signature) {
      this.pending = null;
      updateActivity();
      return;
    }
    if (this.composing) {
      this.pending = { signature, render };
      updateActivity();
      return;
    }
    this.pending = null;
    this.commit(signature, render);
  }
  private commit(signature: string, render: () => void): void {
    render();
    this.signature = signature;
  }
}
