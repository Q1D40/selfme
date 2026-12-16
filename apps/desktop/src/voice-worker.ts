import { availableParallelism } from "node:os";
import path from "node:path";
import type { Reply } from "../../../packages/contracts/src/contracts.ts";
import {
  voiceErrors,
  voiceSampleRate,
} from "../../../packages/contracts/src/voice-input.ts";

type Handle = object;
interface SpeechAddon {
  createOnlineRecognizer(config: object): Handle;
  createOnlineStream(recognizer: Handle): Handle;
  acceptWaveformOnline(
    stream: Handle,
    wave: { samples: Float32Array; sampleRate: number },
  ): void;
  isOnlineStreamReady(recognizer: Handle, stream: Handle): boolean;
  decodeOnlineStream(recognizer: Handle, stream: Handle): void;
  getOnlineStreamResultAsJson(recognizer: Handle, stream: Handle): string;
  isEndpoint(recognizer: Handle, stream: Handle): boolean;
  reset(recognizer: Handle, stream: Handle): void;
  inputFinished(stream: Handle): void;
}

export type VoiceWorkerRequest =
  { type: "audio"; pcm: Uint8Array } | { type: "finish" };
export type VoiceWorkerEvent =
  | { type: "ready" }
  | { type: "text"; text: string; partial: string }
  | { type: "done"; reply: Reply<string> };

function joinText(first: string, second: string) {
  if (!first || !second) return first || second;
  const joinedWord = /[a-z\d.!?)]$/i.test(first) && /^[a-z\d(]/i.test(second);
  return first + (joinedWord ? " " : "") + second;
}

function preview(settled: string, current: string) {
  const symbols = Array.from(current);
  let boundary = Math.max(0, symbols.length - 6);
  const word = /[a-z\d_'-]/i;
  while (
    boundary > 0 &&
    word.test(symbols[boundary - 1]) &&
    word.test(symbols[boundary])
  )
    boundary--;
  const text = symbols.slice(0, boundary).join("");
  const combined = joinText(settled, current);
  const prefixLength = combined.length - current.length + text.length;
  return {
    text: combined.slice(0, prefixLength),
    partial: combined.slice(prefixLength),
  };
}

function start(send: (event: VoiceWorkerEvent) => void) {
  const [binary, weights] = process.argv.slice(2);
  const addon = require(binary) as SpeechAddon;
  const recognizer = addon.createOnlineRecognizer({
    featConfig: { sampleRate: voiceSampleRate, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: path.join(weights, "encoder.onnx"),
        decoder: path.join(weights, "decoder.onnx"),
        joiner: path.join(weights, "joiner.onnx"),
      },
      tokens: path.join(weights, "tokens.txt"),
      numThreads: Math.min(3, availableParallelism()),
      provider: "cpu",
      debug: 0,
    },
    decodingMethod: "modified_beam_search",
    maxActivePaths: 4,
    enableEndpoint: 1,
    rule1MinTrailingSilence: 2.4,
    rule2MinTrailingSilence: 0.85,
    rule3MinUtteranceLength: 40,
  });
  const stream = addon.createOnlineStream(recognizer);
  let settled = "";
  let last = { text: "", partial: "" };

  const waveform = (samples: Float32Array) =>
    addon.acceptWaveformOnline(stream, {
      samples,
      sampleRate: voiceSampleRate,
    });
  function decode() {
    while (addon.isOnlineStreamReady(recognizer, stream))
      addon.decodeOnlineStream(recognizer, stream);
    const result = JSON.parse(
      addon.getOnlineStreamResultAsJson(recognizer, stream),
    ) as { text: string };
    const text = result.text
      .replace(/<unk>/gi, "")
      .replace(/([，。！？；：、]) +(?=\p{Script=Han})/gu, "$1")
      .trim();
    return /[\p{L}\p{N}]/u.test(text) ? text : "";
  }

  return (request: VoiceWorkerRequest) => {
    if (request.type === "finish") {
      // Supply another chunk of right context so the recognizer can emit the last word.
      waveform(new Float32Array(voiceSampleRate));
      addon.inputFinished(stream);
      const text = joinText(settled, decode()).trim();
      send({
        type: "done",
        reply: text
          ? { ok: true, value: text }
          : { ok: false, error: voiceErrors.quiet },
      });
      return;
    }

    const view = new DataView(
      request.pcm.buffer,
      request.pcm.byteOffset,
      request.pcm.byteLength,
    );
    const samples = new Float32Array(view.byteLength / 2);
    for (let i = 0; i < samples.length; i++)
      samples[i] = view.getInt16(i * 2, true) / 32768;
    waveform(samples);
    const current = decode();
    const endpoint = addon.isEndpoint(recognizer, stream);
    if (endpoint) {
      settled = joinText(settled, current);
      addon.reset(recognizer, stream);
    }
    const next = preview(settled, endpoint ? "" : current);
    if (next.text !== last.text || next.partial !== last.partial) {
      last = next;
      send({ type: "text", ...next });
    }
  };
}

const port = process.parentPort;
if (port) {
  const send = (event: VoiceWorkerEvent) => port.postMessage(event);
  try {
    const receive = start(send);
    port.on("message", ({ data }: { data: VoiceWorkerRequest }) => {
      try {
        receive(data);
      } catch {
        send({
          type: "done",
          reply: { ok: false, error: voiceErrors.transcription },
        });
      }
    });
    send({ type: "ready" });
  } catch {
    send({
      type: "done",
      reply: { ok: false, error: voiceErrors.unavailable },
    });
  }
}
