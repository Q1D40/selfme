import { useEffect, useState } from "react";
import { renderAsync } from "docx-preview";
import { DesignIcon } from "./DesignIcon.tsx";
import { useT } from "./localization.tsx";
import { ResourcePreviewNotice } from "./ResourcePreviewNotice.tsx";

async function documentMarkup(data: Blob) {
  const document = window.document.implementation.createHTMLDocument();
  const { head, body } = document;
  const policy = document.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";
  const viewport = document.createElement("meta");
  viewport.name = "viewport";
  viewport.content = "width=device-width, initial-scale=1";
  await renderAsync(data, body, head, {
    breakPages: true,
    ignoreLastRenderedPageBreak: false,
    useBase64URL: true,
    renderAltChunks: false,
  });
  if (!body.querySelector("section.docx")) throw new Error();
  for (const page of body.querySelectorAll<HTMLElement>("section.docx")) {
    const width = page.style.width;
    if (/^\d+(?:\.\d+)?(?:pt|px|in|cm|mm)$/.test(width))
      page.style.setProperty("--preview-word-page-width", width);
  }
  for (const node of body.querySelectorAll(
    "script,iframe,object,embed,base,meta,link,form,foreignObject,animate,animateTransform,set",
  ))
    node.remove();
  for (const node of body.querySelectorAll("a")) {
    node.removeAttribute("href");
    node.removeAttribute("xlink:href");
  }
  const surface = document.createElement("style");
  surface.textContent =
    "html{background:#e9ecef;color:#191d22}body{margin:0} .docx-wrapper{min-height:100vh;box-sizing:border-box;padding:16px!important;background:transparent!important} .docx-wrapper>section.docx{zoom:clamp(.35,calc((100vw - 32px)/var(--preview-word-page-width,816px)),1)}";
  head.prepend(policy, viewport);
  head.append(surface);
  return "<!doctype html>" + document.documentElement.outerHTML;
}

export default function WordPreview({
  url,
  onOpen,
}: {
  url: string;
  onOpen?: () => void;
}) {
  const tr = useT();
  const [markup, setMarkup] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setMarkup("");
    setFailed(false);
    void (async () => {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data = await response.blob();
        if (controller.signal.aborted) return;
        const result = await documentMarkup(data);
        if (!controller.signal.aborted) setMarkup(result);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    })();
    return () => controller.abort();
  }, [url]);
  if (failed)
    return (
      <ResourcePreviewNotice
        message="无法预览此 Word 文档，请用系统应用打开。"
        onOpen={onOpen}
      />
    );
  if (!markup) return <ResourcePreviewNotice />;
  return (
    <section className="resource-word" aria-label={tr("Word 预览")}>
      <div className="resource-view-tools resource-word-tools">
        <DesignIcon name="file" />
        <span>{tr("Word 预览")}</span>
        {onOpen && (
          <button type="button" className="collaboration-link" onClick={onOpen}>
            {tr("在系统应用中核对版式")}
          </button>
        )}
      </div>
      <iframe
        className="resource-word-frame"
        title={tr("Word 文档内容")}
        sandbox=""
        srcDoc={markup}
      />
    </section>
  );
}
