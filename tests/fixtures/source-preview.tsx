import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  PreviewPanel,
  type PreviewDocument,
} from "../../apps/studio/src/PreviewPanel.tsx";
import { DesignIconSprite } from "../../apps/studio/src/DesignIcon.tsx";
import { outlineSourceIdentity } from "../../apps/studio/src/preview-documents.ts";
import type { ResourceView } from "../../packages/contracts/src/contracts.ts";
import "../../apps/studio/src/styles.css";
import "../../apps/studio/src/app-shell.css";

type Source = Extract<ResourceView, { kind: "text" | "markdown" }>;
declare global {
  interface Window {
    previewFixture: Source[];
    previewTest: {
      open(index: number): void;
      extra(count: number): void;
      select(index: number): void;
      state(): { active: string | null; paths: string[]; visible: boolean };
      probePaths(width: number): void;
      resizePaths(width: number): void;
    };
  }
}
let serial = 0;
function Fixture() {
  const [tabs, setTabs] = useState<PreviewDocument[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const [maximized, setMaximized] = useState(false);
  function open(document: PreviewDocument) {
    setTabs((previous) =>
      previous.some((tab) => tab.path === document.path)
        ? previous.map((tab) => (tab.path === document.path ? document : tab))
        : [...previous, document],
    );
    setActive(document.path);
    setVisible(true);
  }
  window.previewTest = {
    open(index) {
      const resource = window.previewFixture[index]!;
      const identity = resource.source
        ? outlineSourceIdentity(
            resource.source.projectId,
            resource.source.sourceVersion,
            resource.path,
          )
        : resource.path;
      open({
        ...resource,
        path: identity,
        filePath: resource.path,
        locateRequest: ++serial,
      });
    },
    extra(count) {
      for (let i = 0; i < count; i++)
        open({
          kind: "text",
          path: `/notes/very-long-overflow-preview-file-${i}.ts`,
          content: `export const count = ${i};`,
          title: `第 ${i} 个文件`,
          truncated: false,
          baseUrl: "",
        });
    },
    select(index) {
      setActive(tabs[index]!.path);
    },
    state: () => ({ active, paths: tabs.map((tab) => tab.path), visible }),
    probePaths(width) {
      document.getElementById("path-probes")?.remove();
      const host = document.createElement("div");
      host.id = "path-probes";
      Object.assign(host.style, {
        position: "fixed",
        left: "10px",
        top: "10px",
        width: `${width}px`,
      });
      const siblings = [
        "/repo/packages/client/deeply/nested/shared/src/index.ts",
        "/repo/packages/server/deeply/nested/shared/src/index.ts",
      ];
      const examples = [
        {
          path: "/repo/src/modules/courses/components/Editor.tsx",
          roots: ["/repo"],
        },
        ...siblings.map((path) => ({
          path,
          roots: ["/repo"],
          peers: siblings,
        })),
        {
          path: "/repo/src/课程👩‍💻设计与课程导出功能非常长的组件文件.test.tsx",
          roots: ["/repo"],
        },
        {
          path: "C:\\Users\\me\\Projects\\App\\src\\components\\Editor.tsx",
          roots: ["C:\\Users\\me\\Projects\\App"],
        },
      ];
      for (let i = 0; i < examples.length; i++) {
        const original = window.SelfMePathDisplay.create(examples[i]!);
        original.dataset.probe = String(i);
        Object.assign(original.style, {
          width: "100%",
          font: "12px monospace",
          height: "24px",
        });
        // Workbench previews clone their source DOM; observers must bind to the mounted copy.
        host.append(original.cloneNode(true));
      }
      document.body.append(host);
    },
    resizePaths(width) {
      document.getElementById("path-probes")!.style.width = `${width}px`;
    },
  };
  return (
    <>
      <DesignIconSprite />
      <div
        style={{ height: "100vh", width: "100vw", padding: 8 }}
        data-preview-visible={visible}
        hidden={!visible}
      >
        <PreviewPanel
          tabs={tabs}
          activePath={active}
          visible={visible}
          maximized={maximized}
          onSelect={setActive}
          onClose={(path) => {
            const index = tabs.findIndex((tab) => tab.path === path),
              remaining = tabs.filter((tab) => tab.path !== path);
            setTabs(remaining);
            if (active === path)
              setActive(
                remaining[Math.min(index, remaining.length - 1)]?.path ?? null,
              );
            if (!remaining.length) setVisible(false);
          }}
          onCollapse={() => setVisible(false)}
          onToggleMaximize={() => setMaximized((value) => !value)}
          onFollowLink={() => {}}
        />
      </div>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
