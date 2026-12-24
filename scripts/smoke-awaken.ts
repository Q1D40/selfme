/** Two local WebRTC peers. The production client gets oscillator tracks and
 * synthetic PNGs only. No external API, real mic, screen or credentials. */
import { build } from "esbuild";
import { chromium, _electron, type Page } from "playwright-core";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installedBrowser } from "../packages/engine/src/browser-policy.ts";
import type { LiveRTC } from "../apps/studio/src/awaken-rtc.ts";
const code = await build({
  entryPoints: ["apps/studio/src/awaken-rtc.ts"],
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "AwakenPeer",
  write: false,
});
const bundle =
  "globalThis.__name = value => value;\n" + code.outputFiles[0].text;
const args = [
  "--mute-audio",
  "--disable-audio-output",
  "--use-fake-device-for-media-stream",
  "--autoplay-policy=no-user-gesture-required",
];
async function runChromium() {
  const browser = await chromium.launch({
    executablePath: installedBrowser(),
    chromiumSandbox: true,
    headless: true,
    args,
  });
  try {
    const page = await browser.newPage({ permissions: ["microphone"] });
    await page.route("**/*", (r) =>
      r.request().url() === "http://127.0.0.1:29999/"
        ? r.fulfill({
            contentType: "text/html",
            body: "<title>Awaken local loop</title>",
          })
        : r.abort(),
    );
    await page.goto("http://127.0.0.1:29999/");
    await page.addScriptTag({ content: bundle });
    await verify(page, "Chromium");
  } finally {
    await browser.close();
  }
}

// Also exercise the actual Electron codec stack with an isolated, hidden
// window. A browser-only run can miss macOS hardware encoder stalls.
async function runElectron() {
  const dir = await mkdtemp(join(tmpdir(), "selfme-awaken-rtc-"));
  try {
    const html = await readFile("apps/studio/src/index.html", "utf8");
    const policy = html.match(
      /<meta\s+http-equiv="Content-Security-Policy"[^>]*>/i,
    )?.[0];
    assert.ok(policy);
    await writeFile(join(dir, "peer.js"), bundle);
    await writeFile(
      join(dir, "test.html"),
      policy + '<script src="./peer.js"></script>',
    );
    const main = join(dir, "main.cjs");
    await writeFile(
      main,
      `
      const {app,BrowserWindow}=require("electron");
      app.setPath("userData",__dirname);
      app.setPath("sessionData",__dirname);
      app.dock?.hide();
      app.commandLine.appendSwitch("mute-audio");
      app.commandLine.appendSwitch("disable-audio-output");
      app.whenReady().then(()=>{
        const win=new BrowserWindow({show:false,webPreferences:{
          contextIsolation:true,sandbox:true,nodeIntegration:false,backgroundThrottling:false
        }});
        win.webContents.setAudioMuted(true);
        win.webContents.session.setPermissionRequestHandler((_wc,_perm,allow)=>allow(false));
        win.loadFile(__dirname+"/test.html");
      });
    `,
    );
    const electron = await _electron.launch({
      executablePath: createRequire(import.meta.url)("electron") as string,
      args: [main, ...args],
      timeout: 15000,
    });
    try {
      const page = await electron.firstWindow({ timeout: 10000 });
      await page.waitForFunction(() => "AwakenPeer" in window, undefined, {
        timeout: 10000,
      });
      await verify(page, "Electron");
    } finally {
      await electron.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function verify(page: Page, runtime: string) {
  const result = await page.evaluate(async () => {
    // WebRTC needs a playback clock to decode the incoming tracks. Use
    // a null output device, a muted window and zero element volume.
    const sinks: HTMLAudioElement[] = [];
    const NativeAudio = window.Audio;
    Object.defineProperty(window, "Audio", {
      value: function SilentOutput() {
        const sink = new NativeAudio();
        sinks.push(sink);
        return sink;
      },
    });
    const { AwakenPeer } = window as unknown as {
      AwakenPeer: { LiveRTC: typeof LiveRTC };
    };
    const rtc = new AwakenPeer.LiveRTC();
    const server = new RTCPeerConnection();
    const context = new AudioContext();
    await context.resume();
    const makeAudio = (frequency: number) => {
      const source = context.createOscillator(),
        dest = context.createMediaStreamDestination();
      source.frequency.value = frequency;
      source.connect(dest);
      source.start();
      return dest.stream;
    };
    const mic = makeAudio(330);
    const replacement = makeAudio(550);
    const late = makeAudio(660);
    let nextInput = async () => mic;
    const remote = makeAudio(440);
    const pause = (n: number) =>
      new Promise((resolve) => setTimeout(resolve, n));
    const wait = async (test: () => boolean, label: string) => {
      for (let n = 0; n < 125; n++) {
        if (test()) return;
        await pause(40);
      }
      throw Error(
        "Loopback timeout: " +
          label +
          " " +
          JSON.stringify({ fromPeer, started, microphone, replied, failure }),
      );
    };
    let captured = false,
      started = false,
      replied = false,
      microphone = false,
      closed = false,
      frames = 0,
      resumedFrames = 0,
      fromPeer = false;
    let failure = "",
      connections = 0;
    const inputs: MediaStreamConstraints[] = [];
    let receivingAudio = false;
    const messages: string[] = [];
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async (constraints: MediaStreamConstraints) => {
        inputs.push(constraints);
        if (typeof constraints.audio !== "object" || constraints.video)
          throw Error("bad input");
        const device = constraints.audio.deviceId;
        if (
          !device ||
          typeof device !== "object" ||
          !("exact" in device) ||
          device.exact !== "selected"
        )
          throw Error("Wrong microphone");
        captured = true;
        return nextInput();
      },
    });
    server.ondatachannel = (e) => {
      if (e.channel.label !== "oai-events") throw Error("Unexpected channel");
      const respond = () => {
        e.channel.send(
          JSON.stringify({ type: "session.started", session: { id: "local" } }),
        );
        e.channel.send(
          JSON.stringify({
            type: "session.input_transcript.delta",
            delta: "hello",
          }),
        );
      };
      if (e.channel.readyState === "open") respond();
      else e.channel.onopen = respond;
      e.channel.onmessage = ({ data }) => {
        const packet = JSON.parse(data);
        messages.push(packet.type);
        if (packet.type === "session.close") {
          closed = true;
          e.channel.send(JSON.stringify({ type: "session.closed" }));
        }
      };
    };
    server.ontrack = (e) => {
      if (e.track.kind === "audio") {
        const input = context.createMediaStreamSource(
          new MediaStream([e.track]),
        );
        const meter = context.createAnalyser();
        const values = new Float32Array(meter.fftSize);
        input.connect(meter);
        const timer = setInterval(() => {
          meter.getFloatTimeDomainData(values);
          receivingAudio = values.some((v) => v > 0.01);
          if (receivingAudio) fromPeer = true;
          if (closed) clearInterval(timer);
        }, 25);
        return;
      }
      const screen = document.createElement("video");
      screen.muted = true;
      screen.srcObject = new MediaStream([e.track]);
      const inspect = () => {
        const target = document.createElement("canvas"),
          ctx = target.getContext("2d")!;
        ctx.drawImage(screen, 0, 0);
        const pixel = ctx.getImageData(10, 10, 1, 1).data;
        if (pixel[1] > 160 && pixel[2] < 180) frames++;
        if (pixel[1] > 160 && pixel[2] > 200) resumedFrames++;
        if (!closed) screen.requestVideoFrameCallback(inspect);
      };
      screen.requestVideoFrameCallback(inspect);
      void screen.play();
    };
    try {
      // The settings probe must complete the Live handshake with zero
      // microphone acquisition and without ever publishing a video frame.
      const check = new AwakenPeer.LiveRTC();
      const probePeer = new RTCPeerConnection();
      let probeAudio = false;
      try {
        probePeer.ondatachannel = ({ channel }) => {
          const send = () =>
            channel.send(JSON.stringify({ type: "session.started" }));
          if (channel.readyState === "open") send();
          else channel.onopen = send;
          channel.onmessage = ({ data }) => {
            if (JSON.parse(data).type === "session.close")
              channel.send(JSON.stringify({ type: "session.closed" }));
          };
        };
        await check.start({
          id: crypto.randomUUID(),
          locale: "en",
          device: "",
          probe: true,
          signal: new AbortController().signal,
          levels: () => {
            probeAudio = true;
          },
          event() {},
          failed: (reason) => {
            failure = reason;
          },
          host: {
            subscribe: () => () => {},
            async command(c) {
              if (c.type !== "connect" || captured)
                throw Error("Unexpected setup capture");
              await probePeer.setRemoteDescription({
                type: "offer",
                sdp: c.sdp,
              });
              await probePeer.setLocalDescription(
                await probePeer.createAnswer(),
              );
              await wait(
                () => probePeer.iceGatheringState === "complete",
                "probe ICE",
              );
              return { ok: true, sdp: probePeer.localDescription!.sdp };
            },
          },
        });
        if (captured || probeAudio) throw Error("Setup probe used audio");
      } finally {
        check.close();
        probePeer.close();
      }
      await rtc.start({
        id: crypto.randomUUID(),
        locale: "en",
        device: "selected",
        signal: new AbortController().signal,
        levels: (a, b) => {
          if (a > 0.03) microphone = true;
          if (b > 0.03) replied = true;
        },
        event: (p) => {
          if (p.delta === "hello") started = true;
        },
        failed: (error) => {
          failure = error;
        },
        host: {
          subscribe: () => () => {},
          async command(c) {
            if (c.type !== "connect" || c.key || !c.sdp.includes("H264"))
              throw Error("Missing H.264 video offer");
            connections++;
            if (mic.getAudioTracks()[0].enabled)
              throw Error("Microphone streaming before ready");
            await server.setRemoteDescription({ type: "offer", sdp: c.sdp });
            server.addTrack(remote.getAudioTracks()[0], remote);
            await server.setLocalDescription(await server.createAnswer());
            await wait(
              () => server.iceGatheringState === "complete",
              "local ICE",
            );
            return { ok: true, sdp: server.localDescription!.sdp };
          },
        },
      });
      if (!rtc.enableMicrophone()) throw Error("No initial mic");
      await wait(
        () => fromPeer && started && microphone && replied,
        "two-way audio " + failure,
      );
      if (!sinks.length || sinks.some((sink) => sink.volume !== 0))
        throw Error("Unsolicited remote playback");
      rtc.releaseMicrophone();
      if (
        mic.getAudioTracks()[0].readyState !== "ended" ||
        rtc.enableMicrophone()
      )
        throw Error("Microphone was not released");
      rtc.send({ type: "session.input_audio.mute" });
      await wait(() => !receivingAudio, "old audio stopped");
      // No fallback to a different physical mic when the selected input is gone.
      nextInput = async () => {
        throw new DOMException("gone", "NotFoundError");
      };
      const unavailable = await rtc
        .prepareMicrophone(new AbortController().signal)
        .then(
          () => false,
          () => true,
        );
      if (!unavailable || inputs.length !== 2 || rtc.enableMicrophone())
        throw Error("Missing input did not stay off");
      // A cancelled request may return after a newer one has succeeded.
      const pending = Promise.withResolvers<MediaStream>();
      nextInput = () => pending.promise;
      const abort = new AbortController();
      const cancelled = rtc.prepareMicrophone(abort.signal).then(
        () => false,
        () => true,
      );
      abort.abort();
      rtc.releaseMicrophone();
      nextInput = async () => replacement;
      await rtc.prepareMicrophone(new AbortController().signal);
      pending.resolve(late);
      if (!(await cancelled) || late.getTracks()[0].readyState !== "ended")
        throw Error("Late microphone remained open");
      microphone = false;
      if (replacement.getAudioTracks()[0].enabled || !rtc.enableMicrophone())
        throw Error("Replacement mic was not gated");
      rtc.send({ type: "session.input_audio.unmute" });
      await wait(
        () => receivingAudio && microphone,
        "new input and level meter",
      );
      if (connections !== 1) throw Error("Unexpected extra connection");
      const canvas = document.createElement("canvas");
      canvas.width = 1200;
      canvas.height = 800;
      const ctx = canvas.getContext("2d")!;
      const stream = async (color: string) => {
        for (let i = 0; i < 8; i++) {
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = "black";
          ctx.font = "100px sans-serif";
          ctx.fillText(String(i), 60, 120);
          if (!(await rtc.video(canvas.toDataURL().split(",")[1])))
            throw Error("Cannot send video");
          await pause(430);
        }
      };
      await stream("#22ec81");
      if (frames < 3) throw Error("Window feed stalled: " + frames);
      await rtc.video(null);
      // Delayed pre-pause frames must not count towards the resume check.
      await stream("#42fbfd");
      if (resumedFrames < 3)
        throw Error("Window feed stalled after resume: " + resumedFrames);
      rtc.close();
      await wait(() => closed, "session.close");
      return {
        failure,
        inputCalls: inputs.length,
        started,
        captured,
        frames,
        resumedFrames,
        microphone,
        replied,
        fromPeer,
        messages,
        ended: replacement.getAudioTracks()[0].readyState,
      };
    } finally {
      rtc.close();
      server.close();
      await context.close();
      for (const track of [
        ...mic.getTracks(),
        ...replacement.getTracks(),
        ...late.getTracks(),
        ...remote.getTracks(),
      ])
        track.stop();
    }
  });
  const { frames, resumedFrames, ...status } = result;
  assert.deepEqual(status, {
    failure: "",
    inputCalls: 4,
    started: true,
    captured: true,
    microphone: true,
    replied: true,
    fromPeer: true,
    messages: [
      "session.input_audio.mute",
      "session.input_audio.unmute",
      "session.close",
    ],
    ended: "ended",
  });
  console.log(
    `Awaken ${runtime} loopback passed: capture-free setup, two-way audio, H.264 frames ${frames} before pause and ${resumedFrames} after resume, mic release, unavailable device, late cancellation, reconnect on same session, end.`,
  );
}
await runElectron();
await runChromium();
