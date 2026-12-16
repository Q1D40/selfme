import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";

/** Local-only CDP connection for owned QA windows. Never attaches to user browser tabs. */
export class DevTools {
  private next = 0;
  private pending = new Map<
    number,
    {
      resolve(value: unknown): void;
      reject(error: Error): void;
      timer: NodeJS.Timeout;
    }
  >();
  constructor(private socket: WebSocket) {
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (typeof message.id !== "number") return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error)
        pending.reject(new Error(JSON.stringify(message.error)));
      else pending.resolve(message.result);
    });
    socket.addEventListener("close", () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("检查连接已关闭。"));
      }
      this.pending.clear();
    });
  }
  async request<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    const id = ++this.next;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`UI inspection timed out: ${method}`));
      }, 15000);
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate<T>(expression: string): Promise<T> {
    const id = ++this.next;
    const reply = (await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(`安装包界面没有及时回应：${expression.slice(0, 240)}`),
        );
      }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(
        JSON.stringify({
          id,
          method: "Runtime.evaluate",
          params: { expression, awaitPromise: true, returnByValue: true },
        }),
      );
    })) as { result?: { value?: T }; exceptionDetails?: unknown };
    if (reply.exceptionDetails)
      throw new Error(JSON.stringify(reply.exceptionDetails));
    return reply.result?.value as T;
  }
  async capture(filename: string) {
    const id = ++this.next;
    const reply = (await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("截图超时。"));
      }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(
        JSON.stringify({
          id,
          method: "Page.captureScreenshot",
          params: { format: "png" },
        }),
      );
    })) as { data?: string };
    assert.ok(reply.data);
    await writeFile(filename, Buffer.from(reply.data, "base64"));
  }
  private async pointerEvent(
    type: "mouseMoved" | "mousePressed" | "mouseReleased",
    x: number,
    y: number,
  ) {
    const id = ++this.next;
    await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("测试窗口未响应鼠标移动。"));
      }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(
        JSON.stringify({
          id,
          method: "Input.dispatchMouseEvent",
          params: {
            type,
            x,
            y,
            ...(type === "mouseMoved"
              ? {}
              : {
                  button: "left",
                  buttons: type === "mousePressed" ? 1 : 0,
                  clickCount: 1,
                }),
          },
        }),
      );
    });
  }
  async pointerMove(x: number, y: number) {
    await this.pointerEvent("mouseMoved", x, y);
  }
  async pointerClick(x: number, y: number) {
    await this.pointerEvent("mousePressed", x, y);
    await this.pointerEvent("mouseReleased", x, y);
  }
  close() {
    this.socket.close();
  }
}
