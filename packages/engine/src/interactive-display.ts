/** One physical display. A controller may hold it through a foreground action
 * and a handoff at once. Each release closes only its own reservation. */
export class InteractiveDisplay {
  private owner?: string;
  private reservations = new Set<symbol>();

  get busy() {
    return this.reservations.size > 0;
  }

  availableTo(owner: string) {
    return !this.busy || this.owner === owner;
  }

  acquire(owner: string) {
    if (!this.availableTo(owner)) return;
    const token = Symbol();
    this.owner = owner;
    this.reservations.add(token);
    return () => {
      if (this.reservations.delete(token) && !this.busy) this.owner = undefined;
    };
  }
}
