import { useDeferredValue, useEffect, useRef, useState } from "react";
import {
  getDocument,
  PDFWorker,
  TextLayer,
  type PDFDocumentProxy,
} from "pdfjs-dist";
import PdfWorkerPort from "pdfjs-dist/build/pdf.worker.min.mjs?worker&inline";
import { DesignIcon } from "./DesignIcon.tsx";
import { useT } from "./localization.tsx";
import { ResourcePreviewNotice } from "./ResourcePreviewNotice.tsx";

const pdfReadLimit = 72 * 1024 * 1024;

export default function PdfPreview({
  url,
  size,
  onOpen,
  onQuotePage,
}: {
  url: string;
  size: number;
  onOpen?: () => void;
  onQuotePage?: (page: number, text: string) => void;
}) {
  const tr = useT();
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [error, setError] = useState("");
  const [pageIndex, setPageIndex] = useState(1);
  const [visiblePage, setVisiblePage] = useState<number>();
  const [jump, setJump] = useState("1");
  const [zoom, setZoom] = useState(0);
  const [width, setWidth] = useState(0);
  const [query, setQuery] = useState("");
  const needle = useDeferredValue(query.trim().toLowerCase());
  const [search, setSearch] = useState<{
    query: string;
    pages: number[];
    done: boolean;
  }>();
  const viewport = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const extracted = useRef(new Map<number, string>());

  useEffect(() => {
    setError("");
    setPdf(undefined);
    setVisiblePage(undefined);
    if (size > pdfReadLimit) {
      setError("此 PDF 较大，请用系统应用打开。");
      return;
    }
    const controller = new AbortController();
    let worker: PDFWorker | undefined;
    let port: Worker | undefined;
    let loading: ReturnType<typeof getDocument> | undefined;
    void (async () => {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data = await response.arrayBuffer();
        if (controller.signal.aborted) return;
        port = new PdfWorkerPort();
        worker = PDFWorker.create({ port });
        const assets = new URL("pdf-preview/", document.baseURI);
        loading = getDocument({
          data,
          worker,
          cMapUrl: new URL("cmaps/", assets).href,
          cMapPacked: true,
          standardFontDataUrl: new URL("standard_fonts/", assets).href,
          iccUrl: new URL("iccs/", assets).href,
          wasmUrl: new URL("wasm/", assets).href,
          useWorkerFetch: false,
          useWasm: false,
          enableXfa: false,
          maxImageSize: 48_000_000,
        });
        const loadedPdf = await loading.promise;
        if (!controller.signal.aborted) {
          extracted.current.clear();
          setPdf(loadedPdf);
        }
      } catch (cause) {
        if (!controller.signal.aborted)
          setError(
            cause instanceof Error && cause.name === "PasswordException"
              ? "此 PDF 有密码保护，请用系统应用打开。"
              : "无法读取此 PDF。",
          );
      }
    })();
    return () => {
      controller.abort();
      void Promise.resolve(loading?.destroy())
        .catch(() => {})
        .finally(() => {
          worker?.destroy();
          port?.terminate();
        });
    };
  }, [url, size]);

  useEffect(() => {
    if (!pdf || !viewport.current) return;
    const element = viewport.current;
    const observe = new ResizeObserver(() => setWidth(element.clientWidth));
    observe.observe(element);
    return () => observe.disconnect();
  }, [pdf]);

  useEffect(() => {
    if (!pdf || !paper.current || !width) return;
    const root = paper.current;
    let active = true;
    let render:
      ReturnType<Awaited<ReturnType<typeof pdf.getPage>>["render"]> | undefined;
    let layer: TextLayer | undefined;
    void (async () => {
      try {
        const page = await pdf.getPage(pageIndex);
        if (!active) return;
        const original = page.getViewport({ scale: 1 });
        const fit = Math.max(
          0.16,
          Math.min(1.8, (width - 36) / original.width),
        );
        const area = page.getViewport({ scale: zoom ? zoom / 100 : fit });
        const ratio = Math.min(
          devicePixelRatio || 1,
          2,
          Math.sqrt(16_000_000 / (area.width * area.height)),
        );
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.floor(area.width * ratio));
        canvas.height = Math.max(1, Math.floor(area.height * ratio));
        canvas.style.width = `${area.width}px`;
        canvas.style.height = `${area.height}px`;
        const text = document.createElement("div");
        text.className = "textLayer";
        text.style.setProperty("--total-scale-factor", String(area.scale));
        const sheet = document.createElement("div");
        sheet.className = "resource-pdf-sheet";
        sheet.dataset.quotePage = String(pageIndex);
        sheet.style.width = `${area.width}px`;
        sheet.style.height = `${area.height}px`;
        sheet.append(canvas, text);
        render = page.render({
          canvas,
          viewport: area,
          transform: [ratio, 0, 0, ratio, 0, 0],
          annotationMode: 0,
          background: "#ffffff",
        });
        await render.promise;
        if (!active) return;
        root.replaceChildren(sheet);
        layer = new TextLayer({
          textContentSource: page.streamTextContent(),
          container: text,
          viewport: area,
        });
        await layer.render().catch(() => {});
        if (active) setVisiblePage(pageIndex);
      } catch {
        if (active) setError("无法读取此 PDF。");
      }
    })();
    return () => {
      active = false;
      render?.cancel();
      layer?.cancel();
    };
  }, [pdf, pageIndex, zoom, width]);

  useEffect(() => {
    if (!pdf || !needle) return;
    let active = true;
    const pages: number[] = [];
    setSearch({ query: needle, pages, done: false });
    void (async () => {
      for (let index = 1; index <= pdf.numPages && active; index++) {
        let text = extracted.current.get(index);
        if (text === undefined) {
          const page = await pdf.getPage(index);
          const content = await page.getTextContent();
          text = content.items
            .map((item) =>
              "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "",
            )
            .join("");
          if (!active) return;
          if (index <= 240) extracted.current.set(index, text);
        }
        if (text.toLowerCase().includes(needle)) pages.push(index);
      }
      if (active) setSearch({ query: needle, pages: [...pages], done: true });
    })().catch(() => {
      if (active) setSearch({ query: needle, pages: [...pages], done: true });
    });
    return () => {
      active = false;
    };
  }, [pdf, needle]);

  function go(value: number) {
    if (!pdf) return;
    const next = Math.max(
      1,
      Math.min(
        pdf.numPages,
        Number.isFinite(value) ? Math.round(value) : pageIndex,
      ),
    );
    if (next !== pageIndex) viewport.current?.scrollTo(0, 0);
    setPageIndex(next);
    setJump(String(next));
  }
  function nextMatch(back: boolean) {
    if (!search?.done || search.query !== needle) return;
    const pages = search.pages;
    const next = back
      ? (pages.findLast((page) => page < pageIndex) ?? pages.at(-1))
      : (pages.find((page) => page > pageIndex) ?? pages[0]);
    if (next !== undefined) go(next);
  }
  if (error) return <ResourcePreviewNotice message={error} onOpen={onOpen} />;
  if (!pdf) return <ResourcePreviewNotice />;
  const relevantSearch =
    needle && search?.query === needle ? search : undefined;
  return (
    <section className="resource-pdf" aria-label={tr("PDF 预览")}>
      <div className="resource-view-tools">
        <button
          type="button"
          className="ui-icon-button"
          aria-label={tr("上一页")}
          disabled={pageIndex <= 1}
          onClick={() => go(pageIndex - 1)}
        >
          <DesignIcon name="chevron-left" />
        </button>
        <form
          className="resource-pdf-page-number"
          onSubmit={(event) => {
            event.preventDefault();
            go(Number(jump));
          }}
        >
          <input
            aria-label={tr("页码")}
            type="text"
            inputMode="numeric"
            value={jump}
            onChange={(event) => setJump(event.target.value)}
            onBlur={() => go(Number(jump))}
          />
          <span>/ {pdf.numPages}</span>
        </form>
        <button
          type="button"
          className="ui-icon-button"
          aria-label={tr("下一页")}
          disabled={pageIndex >= pdf.numPages}
          onClick={() => go(pageIndex + 1)}
        >
          <DesignIcon name="chevron-right" />
        </button>
        {onQuotePage && (
          <button
            type="button"
            className="ui-icon-button"
            aria-label={tr("引用当前页")}
            data-tooltip={tr("引用当前页")}
            disabled={visiblePage !== pageIndex}
            onClick={() =>
              onQuotePage(
                pageIndex,
                paper.current?.querySelector(".textLayer")?.textContent ?? "",
              )
            }
          >
            <DesignIcon name="link" />
          </button>
        )}
        <span className="resource-tools-divider" />
        <select
          aria-label={tr("缩放")}
          value={zoom}
          onChange={(event) => setZoom(Number(event.target.value))}
        >
          <option value="0">{tr("适应宽度")}</option>
          {[75, 100, 125, 150, 200].map((scale) => (
            <option key={scale} value={scale}>
              {scale}%
            </option>
          ))}
        </select>
        <form
          className="resource-find-field"
          onSubmit={(event) => {
            event.preventDefault();
            nextMatch(false);
          }}
        >
          <DesignIcon name="search" />
          <input
            type="search"
            aria-label={tr("查找 PDF 文字")}
            placeholder={tr("查找文字")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </form>
        {needle && (
          <>
            <small className="resource-search-count" role="status">
              {relevantSearch?.done
                ? relevantSearch.pages.length
                  ? tr("{0} 页匹配", relevantSearch.pages.length)
                  : tr("未找到匹配内容")
                : tr("正在查找…")}
            </small>
            <button
              type="button"
              className="ui-icon-button"
              aria-label={tr("上一个匹配页")}
              disabled={!relevantSearch?.done || !relevantSearch.pages.length}
              onClick={() => nextMatch(true)}
            >
              <DesignIcon name="chevron-up" />
            </button>
            <button
              type="button"
              className="ui-icon-button"
              aria-label={tr("下一个匹配页")}
              disabled={!relevantSearch?.done || !relevantSearch.pages.length}
              onClick={() => nextMatch(false)}
            >
              <DesignIcon name="chevron-down" />
            </button>
          </>
        )}
      </div>
      <div
        className="resource-pdf-scroll"
        ref={viewport}
        tabIndex={0}
        aria-label={tr("当前页")}
      >
        <div className="resource-pdf-paper" ref={paper} />
      </div>
    </section>
  );
}
