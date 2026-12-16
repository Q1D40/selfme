import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { ResourceView } from "../../../packages/contracts/src/contracts.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { ResourcePreviewNotice } from "./ResourcePreviewNotice.tsx";
import { useT } from "./localization.tsx";

const PdfPreview = lazy(() => import("./PdfPreview.tsx"));
const WordPreview = lazy(() => import("./WordPreview.tsx"));
type Asset = Extract<ResourceView, { kind: "asset" }>;
type Archive = Extract<ResourceView, { kind: "archive" }>;

export function AssetPreview({
  asset,
  onOpen,
  onQuotePage,
  visible,
}: {
  asset: Asset;
  onQuotePage?: (page: number, text: string) => void;
  onOpen?: () => void;
  visible: boolean;
}) {
  const tr = useT();
  const [error, setError] = useState(false);
  const [zoom, setZoom] = useState(0);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const media = useRef<HTMLMediaElement>(null);
  useEffect(() => {
    if (!visible) media.current?.pause();
  }, [visible]);
  const src = asset.previewUrl;
  if (asset.previewError || !src || error)
    return (
      <ResourcePreviewNotice
        message={
          asset.previewError ||
          (error && (asset.format === "audio" || asset.format === "video")
            ? "无法播放此文件，请用系统应用打开。"
            : "无法读取此文件。重新打开可加载最新版本。")
        }
        onOpen={onOpen}
      />
    );
  switch (asset.format) {
    case "pdf":
      return (
        <Suspense fallback={<ResourcePreviewNotice />}>
          <PdfPreview
            url={src}
            size={asset.size}
            onOpen={onOpen}
            onQuotePage={onQuotePage}
          />
        </Suspense>
      );
    case "word":
      return (
        <Suspense fallback={<ResourcePreviewNotice />}>
          <WordPreview url={src} onOpen={onOpen} />
        </Suspense>
      );
    case "video":
      return (
        <div className="resource-media-stage">
          <video
            ref={(node) => {
              media.current = node;
            }}
            src={src}
            controls
            playsInline
            preload="metadata"
            aria-label={asset.title}
            onError={() => setError(true)}
          />
        </div>
      );
    case "audio":
      return (
        <div className="resource-media-stage resource-audio-stage">
          <div className="resource-audio">
            <span className="resource-audio-mark">
              <DesignIcon name="play" />
            </span>
            <p title={asset.title}>{asset.title}</p>
            <audio
              ref={(node) => {
                media.current = node;
              }}
              src={src}
              controls
              preload="metadata"
              aria-label={asset.title}
              onError={() => setError(true)}
            />
          </div>
        </div>
      );
    case "image":
      return (
        <section className="resource-image" aria-label={tr("图片预览")}>
          <div className="resource-view-tools">
            <DesignIcon name="image" />
            {!!dimensions.width && (
              <span title={asset.title}>
                {dimensions.width} × {dimensions.height}
              </span>
            )}
            <select
              aria-label={tr("缩放")}
              value={zoom}
              onChange={(event) => setZoom(Number(event.target.value))}
            >
              <option value="0">{tr("适应窗口")}</option>
              {[50, 100, 150, 200, 300].map((scale) => (
                <option key={scale} value={scale}>
                  {scale === 100 ? tr("原尺寸") : scale + "%"}
                </option>
              ))}
            </select>
          </div>
          <div className="resource-image-scroll" tabIndex={0}>
            <div className="resource-image-mat" data-fit={!zoom}>
              <img
                src={src}
                alt={asset.title}
                draggable={false}
                style={
                  zoom && dimensions.width
                    ? { width: (dimensions.width * zoom) / 100 }
                    : undefined
                }
                onLoad={(event) =>
                  setDimensions({
                    width: event.currentTarget.naturalWidth,
                    height: event.currentTarget.naturalHeight,
                  })
                }
                onError={() => setError(true)}
              />
            </div>
          </div>
        </section>
      );
  }
}

export function ArchivePreview({ archive }: { archive: Archive }) {
  const tr = useT();
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(180);
  if (archive.previewError)
    return <ResourcePreviewNotice message={archive.previewError} />;
  const needle = query.trim().toLowerCase();
  const entries = needle
    ? archive.entries.filter((entry) =>
        entry.name.toLowerCase().includes(needle),
      )
    : archive.entries;
  const size = (bytes: number) =>
    new Intl.NumberFormat(undefined, {
      style: "unit",
      unit:
        bytes >= 1_000_000 ? "megabyte" : bytes >= 1_000 ? "kilobyte" : "byte",
      unitDisplay: "short",
      maximumFractionDigits: 1,
    }).format(
      bytes / (bytes >= 1_000_000 ? 1_000_000 : bytes >= 1_000 ? 1_000 : 1),
    );
  return (
    <div className="resource-archive">
      <div className="resource-view-tools">
        <DesignIcon name="archive" />
        <span>{tr("{0} 项", archive.entryCount)}</span>
        <label className="resource-find-field">
          <DesignIcon name="search" />
          <input
            type="search"
            aria-label={tr("查找压缩包内容")}
            placeholder={tr("查找文件")}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setShown(180);
            }}
          />
        </label>
      </div>
      <ul className="resource-archive-list">
        {entries.slice(0, shown).map((entry, index) => (
          <li key={index}>
            <DesignIcon name={entry.folder ? "folder" : "file"} />
            <span title={entry.name}>{entry.name}</span>
            {!entry.folder && <small>{size(entry.size)}</small>}
          </li>
        ))}
      </ul>
      {!entries.length && (
        <p className="resource-inline-note">
          {tr(needle ? "未找到匹配内容" : "压缩包为空")}
        </p>
      )}
      {shown < entries.length && (
        <button
          type="button"
          className="collaboration-link resource-show-more"
          onClick={() => setShown(shown + 180)}
        >
          {tr("显示更多")}
        </button>
      )}
      {archive.entryCount > archive.entries.length && (
        <p className="resource-inline-note">
          {tr("已显示压缩包的前 {0} 项。", archive.entries.length)}
        </p>
      )}
    </div>
  );
}
