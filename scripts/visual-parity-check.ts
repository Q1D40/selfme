import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ShellUICheckOptions } from "./shell-ui-check.ts";

const appDirectory = fileURLToPath(new URL("../", import.meta.url));
const defaultRenderer = path.join(appDirectory, "apps/studio/src");
export type VisualSurface =
  | "composer"
  | "tools"
  | "menu"
  | "browser"
  | "search"
  | "project"
  | "rename"
  | "confirmation"
  | "archive"
  | "outline"
  | "outline-entry"
  | "outline-context";
export interface VisualRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface VisualNode {
  tag: string;
  role: string | null;
  state: Record<string, string | null>;
  /** Position relative to the containing surface, in CSS pixels. */
  rect: VisualRect;
  styles: Record<string, string>;
}
export interface VisualSurfaceSnapshot {
  title: string;
  bounds: VisualRect;
  nodes: Record<string, VisualNode>;
  backdrop: Record<string, string>;
  focus: {
    within: boolean;
    node: string | null;
    tag: string;
    role: string | null;
  };
}
export interface VisualParitySnapshot {
  schema: 1;
  label: string;
  viewport: { width: number; height: number; scale: number };
  theme: string | null;
  surfaces: Partial<Record<VisualSurface, VisualSurfaceSnapshot | null>>;
}
export interface VisualDifference {
  path: string;
  expected: unknown;
  actual: unknown;
}

/**
 * Read the actually rendered DOM. Call with equal viewport/theme/content/state
 * on the workbench and installed app; this does not inject fixture DOM or IPC.
 */
export async function captureVisualParity(
  evaluate: ShellUICheckOptions["evaluate"],
  {
    label = "",
    surface,
    roots,
  }: {
    label?: string;
    surface?: VisualSurface;
    roots?: Partial<Record<VisualSurface, string>>;
  } = {},
): Promise<VisualParitySnapshot> {
  return evaluate<VisualParitySnapshot>(`(async()=>{
    await document.fonts.ready;
    // Compare settled visual states even when an owned reference window is
    // backgrounded. Infinite activity indicators keep their normal behavior.
    document.documentElement.getBoundingClientRect();
    for(const animation of document.getAnimations()){
      if(animation.playState==='running'&&Number.isFinite(animation.effect?.getComputedTiming().endTime)){
        try{animation.finish()}catch{}
      }
    }
    const options=${JSON.stringify({ label, surface, roots })};
    const visible=e=>!!e.getClientRects().length&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';
    const dialogs=Array.from(document.querySelectorAll('dialog[open]')).filter(visible);
    const title=e=>(e.querySelector('h1,h2')?.textContent||e.getAttribute('aria-label')||'').trim();
    const classify=e=>e.matches('.global-search-dialog')?'search':e.matches('[data-confirmation]')?'confirmation':e.matches('.archive-manager-dialog')?'archive':['重命名对话','Rename conversation'].includes(title(e))?'rename':e.matches('.project-dialog')||['新建项目','项目设置','New project','Project settings'].includes(title(e))?'project':null;
    const names=options.surface?[options.surface]:['search','project','rename','confirmation','archive','outline','outline-entry','outline-context'];
    const standalone={browser:'.app-settings-page',outline:'#product-outline-workspace','outline-entry':'[data-project-outline][aria-current="page"]','outline-context':'#collaboration-context-row,.collaboration-context-row'};
    const properties=['display','position','box-sizing','background-color','color','opacity','visibility','pointer-events','fill','stroke','stroke-width','transform','border-top-width','border-top-style','border-top-color','border-right-width','border-bottom-width','border-bottom-color','border-left-width','border-top-left-radius','border-top-right-radius','border-bottom-right-radius','border-bottom-left-radius','box-shadow','backdrop-filter','-webkit-backdrop-filter','font-family','font-size','font-weight','line-height','padding-top','padding-right','padding-bottom','padding-left','margin-top','margin-right','margin-bottom','margin-left','gap','row-gap','column-gap','align-items','justify-content','flex-direction','min-width','max-width','min-height','max-height','overflow-x','overflow-y','outline-style','outline-width','outline-color','outline-offset'];
    const selectors={
      header:'header', title:'h1,h2', body:'.global-search-body,.project-dialog-content,.organization-form-body,#project-dialog-content,.ui-confirm-body,.organization-confirm-copy,.archive-manager-body',
      footer:'.global-search-bottom,.organization-dialog-actions,.dialog-actions,.ui-confirm-footer',
      primary:'button.ui-button--primary,button.ui-button--danger,button.primary,button.organization-danger',
      secondary:'.organization-dialog-actions button.secondary,.dialog-actions button.ui-button--ghost,.ui-confirm-footer button.ui-button--ghost',
      close:'button[aria-label="关闭搜索"],button[aria-label="关闭"],button.archive-manager-close',
      field:'input:not([hidden]),textarea:not([hidden])',
      directory:'.organization-directory-action,.organization-directory-add',
      directoryRow:'.organization-directory-row', directoryName:'.organization-directory-copy > span', directoryParent:'.organization-directory-parent',
      searchResult:'.global-search-result', searchArchive:'.global-search-archive',
      archiveRecord:'.archive-record', archiveSearch:'.archive-manager-search input',
    };
    const outlineSelectors={
      header:'.product-outline-workspace-header',title:'#product-outline-project',subtitle:'#product-outline-title',body:'#product-outline-body',
      content:'.product-outline',banner:'.product-outline-banner',cancel:'[data-outline-cancel]',coverage:'.product-outline-coverage',empty:'.product-outline-empty',emptyTitle:'.product-outline-empty h3',
      primary:'.product-outline-empty button',toolbar:'.product-outline-toolbar',description:'.product-outline-intro > p',meta:'.product-outline-meta',
      tools:'.product-outline-tools',refresh:'.product-outline-update',search:'.product-outline-search',field:'.product-outline-search-field input',
      searchField:'.product-outline-search-field',searchCount:'.product-outline-search-count',index:'.product-outline-index',noMatches:'.product-outline-no-results',
      changes:'.product-outline-changes',footnote:'.product-outline-footnote',
    };
    const outlineRepeated=[['group','.product-outline-group'],['groupTitle','.product-outline-group > h3'],['feature','.product-outline-feature'],['featureHeading','.product-outline-feature-heading'],['featureCopy','.product-outline-feature-copy'],['review','.product-outline-review'],['featureBody','.product-outline-feature-body'],['detailGrid','.product-outline-detail-grid'],['detailSection','.product-outline-detail-section'],['disclosure','.product-outline-disclosure'],['evidence','.product-outline-evidence'],['check','.product-outline-check'],['checkState','.product-outline-check-state'],['source','.product-outline-source'],['action','[data-outline-action]'],['recordNote','.product-outline-record-note']];
    const surfaces={};
    Object.assign(standalone,{composer:'.composer',tools:'.developer-tool-directory'});
    for(const name of names){
      const selector=options.roots?.[name]||standalone[name];
      const root=selector?Array.from(document.querySelectorAll(selector)).filter(visible).at(-1):dialogs.filter(e=>classify(e)===name).at(-1);
      if(!root){if(options.surface===name)throw new Error('Required visual surface is not visible: '+name);surfaces[name]=null;continue}
      const bounds=root.getBoundingClientRect(), nodes={}, elements=new Map();
      const sample=(key,e)=>{
        if(!e||!visible(e))return;
        const r=e.getBoundingClientRect(),s=getComputedStyle(e),state={};
        for(const attr of ['aria-pressed','aria-selected','aria-checked','aria-current','aria-expanded','aria-disabled','aria-invalid','disabled','open','data-outline-status','data-review-status','data-status','data-result','data-selected','data-outline-action','href'])state[attr]=e.getAttribute(attr);
        nodes[key]={tag:['body','header','footer'].includes(key)?'container':e.tagName.toLowerCase(),role:e.getAttribute('role')||(e.tagName==='DIALOG'?'dialog':null),state,rect:{x:r.x-bounds.x,y:r.y-bounds.y,width:r.width,height:r.height},styles:Object.fromEntries(properties.map(p=>[p,s.getPropertyValue(p)]))};
        elements.set(e,key);
      };
      sample('root',root);
      if(['composer','menu','tools'].includes(name)){
        Array.from(root.querySelectorAll('button,img,[role="menuitem"],.developer-tool-entry-status,textarea')).filter(visible).forEach((e,i)=>sample('control:'+i,e));
      }
      const singular=name==='browser'?{title:'h1',body:'.browser-settings',status:'.browser-connection-status',value:'.browser-settings .ui-select',check:'.browser-check-button',result:'.browser-connection-row'}:name==='outline'?outlineSelectors:name==='outline-entry'?{icon:'.ui-icon',symbol:'use'}:name==='outline-context'?{project:'#product-outline-project-context,.conversation-project-control',context:'#product-outline-context,.product-outline-context',label:'.product-outline-context-label',remove:'.product-outline-context-clear'}:selectors;
      for(const [key,selector] of Object.entries(singular))sample(key,Array.from(root.querySelectorAll(selector)).find(visible));
      const repeated=name==='browser'?[['row','.ui-setting-row'],['label','.ui-setting-title'],['hint','.ui-hint'],['select','.ui-select']]:name==='outline'?outlineRepeated:name==='outline-context'?[['icon','.ui-icon'],['symbol','use']]:[['filter','.global-search-filter'],['quickAction','.global-search-action'],['archiveFilter','.archive-manager-filter'],['menuItem','.ui-popup-item']];
      for(const [group,selector] of repeated)Array.from(root.querySelectorAll(selector)).filter(visible).forEach((e,i)=>sample(group+':'+i,e));
      const active=document.activeElement, pseudo=getComputedStyle(root,'::backdrop');
      surfaces[name]={title:title(root),bounds:{x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height},nodes,backdrop:Object.fromEntries(['background-color','backdrop-filter'].map(p=>[p,pseudo.getPropertyValue(p)])),focus:{within:root.contains(active),node:elements.get(active)||null,tag:active?.tagName.toLowerCase()||'',role:active?.getAttribute('role')||null}};
    }
    return {schema:1,label:options.label,viewport:{width:innerWidth,height:innerHeight,scale:devicePixelRatio},theme:document.documentElement.dataset.theme||null,surfaces};
  })()`);
}

/** Optional real-pointer opening step, following the installed shell checks. */
export async function captureVisualState(
  {
    evaluate,
    pointerClick,
    pointerMove,
  }: Pick<ShellUICheckOptions, "evaluate" | "pointerClick"> &
    Partial<Pick<ShellUICheckOptions, "pointerMove">>,
  options: {
    label?: string;
    surface?: VisualSurface;
    openSelector?: string;
    roots?: Partial<Record<VisualSurface, string>>;
  } = {},
): Promise<VisualParitySnapshot> {
  if (options.openSelector) {
    const point = await evaluate<{ x: number; y: number }>(`(()=>{
      const e=document.querySelector(${JSON.stringify(options.openSelector)});
      if(!e||!e.getClientRects().length||e.disabled)throw new Error('Visual check opening control is unavailable');
      const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};
    })()`);
    await pointerMove?.(point.x, point.y);
    await pointerClick(point.x, point.y);
  }
  return captureVisualParity(evaluate, options);
}

/** Compare matching real UI states; dynamic copy is recorded but not compared. */
export function compareVisualParity(
  expected: VisualParitySnapshot,
  actual: VisualParitySnapshot,
  {
    tolerance = 0.75,
    comparePosition = false,
    ignore = [],
  }: {
    tolerance?: number;
    comparePosition?: boolean;
    ignore?: readonly string[];
  } = {},
): VisualDifference[] {
  const differences: VisualDifference[] = [];
  const ignored = (key: string) =>
    ignore.some((prefix) => key === prefix || key.startsWith(`${prefix}.`));
  const compare = (key: string, a: unknown, b: unknown) => {
    if (ignored(key) || a === b) return;
    if (
      typeof a === "number" &&
      typeof b === "number" &&
      Math.abs(a - b) <= tolerance
    )
      return;
    if (typeof a === "string" && typeof b === "string") {
      const first = a.match(/^(-?\d+(?:\.\d+)?)(px)?$/),
        second = b.match(/^(-?\d+(?:\.\d+)?)(px)?$/);
      if (
        first &&
        second &&
        first[2] === second[2] &&
        Math.abs(Number(first[1]) - Number(second[1])) <= tolerance
      )
        return;
    }
    differences.push({ path: key, expected: a, actual: b });
  };
  compare("viewport.width", expected.viewport.width, actual.viewport.width);
  compare("viewport.height", expected.viewport.height, actual.viewport.height);
  compare("viewport.scale", expected.viewport.scale, actual.viewport.scale);
  compare("theme", expected.theme, actual.theme);
  // Geometry from two different viewport sizes is not a valid parity baseline.
  if (differences.length) return differences;
  for (const name of Object.keys(expected.surfaces) as VisualSurface[]) {
    const before = expected.surfaces[name],
      after = actual.surfaces[name],
      prefix = `surfaces.${name}`;
    if (!before || !after) {
      compare(prefix, before ? "visible" : null, after ? "visible" : null);
      continue;
    }
    for (const dimension of [
      "width",
      "height",
      ...(comparePosition ? ["x", "y"] : []),
    ] as (keyof VisualRect)[])
      compare(
        `${prefix}.bounds.${dimension}`,
        before.bounds[dimension],
        after.bounds[dimension],
      );
    for (const [property, value] of Object.entries(before.backdrop))
      compare(
        `${prefix}.backdrop.${property}`,
        value,
        after.backdrop[property],
      );
    for (const field of ["within", "node", "tag", "role"] as const)
      compare(
        `${prefix}.focus.${field}`,
        before.focus[field],
        after.focus[field],
      );
    const nodes = new Set([
      ...Object.keys(before.nodes),
      ...Object.keys(after.nodes),
    ]);
    for (const key of nodes) {
      const a = before.nodes[key],
        b = after.nodes[key],
        node = `${prefix}.nodes.${key}`;
      if (!a || !b) {
        compare(node, a ? "visible" : null, b ? "visible" : null);
        continue;
      }
      compare(`${node}.tag`, a.tag, b.tag);
      compare(`${node}.role`, a.role, b.role);
      for (const [field, value] of Object.entries(a.state))
        compare(`${node}.state.${field}`, value, b.state[field]);
      for (const dimension of ["x", "y", "width", "height"] as const)
        compare(
          `${node}.rect.${dimension}`,
          a.rect[dimension],
          b.rect[dimension],
        );
      for (const [property, value] of Object.entries(a.styles)) {
        // Auto margins and explicit centering offsets may produce the same
        // visible geometry. Check root bounds rather than that mechanism.
        if (key === "root" && property.startsWith("margin-")) continue;
        if (
          property.startsWith("outline-") &&
          property !== "outline-style" &&
          ["none", "hidden"].includes(a.styles["outline-style"]) &&
          ["none", "hidden"].includes(b.styles["outline-style"])
        )
          continue;
        compare(`${node}.styles.${property}`, value, b.styles[property]);
      }
    }
  }
  return differences;
}

async function filesIn(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await filesIn(file)));
    else if (entry.isFile()) files.push(file);
  }
  return files;
}
const withoutComments = (value: string) =>
  value.replace(/\/\*[\s\S]*?\*\//g, (comment) =>
    comment.replace(/[^\n]/g, " "),
  );
export interface VisualTokenProblem {
  file: string;
  line: number;
  variable: string;
}

/** Unknown tokens without a CSS fallback fail. This is a spelling/reference
 * guard, not proof that a scoped variable is available on every DOM node. */
export async function checkVisualTokenReferences({
  rendererDirectory = defaultRenderer,
}: { rendererDirectory?: string } = {}): Promise<VisualTokenProblem[]> {
  const files = (await filesIn(rendererDirectory)).filter((file) =>
    /\.(?:css|tsx?)$/.test(file),
  );
  const sources = await Promise.all(
    files.map(async (file) => ({
      file,
      text: withoutComments(await readFile(file, "utf8")),
    })),
  );
  const definitions = new Set<string>();
  for (const { file, text } of sources) {
    if (file.endsWith(".css"))
      for (const match of text.matchAll(/(--[\w-]+)\s*:/g))
        definitions.add(match[1]);
    else {
      for (const match of text.matchAll(
        /(?:setProperty\(\s*|["'])(--[\w-]+)["']\s*[:,]/g,
      ))
        definitions.add(match[1]);
      for (const match of text.matchAll(/setProperty\(\s*["'](--[\w-]+)["']/g))
        definitions.add(match[1]);
    }
  }
  const problems: VisualTokenProblem[] = [];
  for (const { file, text } of sources.filter((source) =>
    source.file.endsWith(".css"),
  )) {
    for (const match of text.matchAll(/var\(\s*(--[\w-]+)\s*([,)])/g)) {
      if (match[2] === "," || definitions.has(match[1])) continue;
      problems.push({
        file: path.relative(rendererDirectory, file),
        line: text.slice(0, match.index).split("\n").length,
        variable: match[1],
      });
    }
  }
  return problems;
}
export interface CanonicalStyleReport {
  checked: string[];
  missing: string[];
  different: string[];
  sourceUnavailable: string[];
  importProblems: string[];
}
export async function checkCanonicalVisualStyles({
  rendererDirectory = defaultRenderer,
}: { rendererDirectory?: string } = {}): Promise<CanonicalStyleReport> {
  const report: CanonicalStyleReport = {
    checked: [],
    missing: [],
    different: [],
    sourceUnavailable: [],
    importProblems: [],
  };
  const files = [
    "tokens",
    "components",
    "capabilities",
    "project-evolution",
    "archive-manager",
    "global-search",
    "project-dialogs",
    "conversation-activity",
    "code-preview",
    "activity-approval",
    "product-experience",
    "product-outline",
    "conversation-permissions",
  ].map((name) => [name, `design-${name}.css`]);
  for (const [, file] of files) {
    try {
      const css = await readFile(path.join(rendererDirectory, file), "utf8");
      if (!withoutComments(css).trim()) report.different.push(file);
      report.checked.push(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      report.missing.push(file);
    }
  }
  let sheet = "";
  try {
    sheet = withoutComments(
      await readFile(path.join(rendererDirectory, "styles.css"), "utf8"),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    report.importProblems.push("styles.css is missing");
  }
  const imports = [
    ...sheet.matchAll(/@import\s+(?:url\(\s*)?["']([^"']+)["']/g),
  ].map((match) => path.posix.basename(match[1]));
  for (const [, generated] of files) {
    const count = imports.filter((name) => name === generated).length;
    if (count !== 1)
      report.importProblems.push(
        `${generated} must be imported exactly once by styles.css (found ${count})`,
      );
  }
  const base = imports.indexOf("design-components.css"),
    tokens = imports.indexOf("design-tokens.css");
  if (tokens >= 0 && base >= 0 && tokens > base)
    report.importProblems.push(
      "design-tokens.css must load before design-components.css",
    );
  for (const [, generated] of files.slice(2)) {
    const index = imports.indexOf(generated);
    if (base >= 0 && index >= 0 && base > index)
      report.importProblems.push(
        `design-components.css must load before ${generated}`,
      );
  }
  return report;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [tokens, styles] = await Promise.all([
    checkVisualTokenReferences(),
    checkCanonicalVisualStyles(),
  ]);
  console.log(JSON.stringify({ tokens, styles }, null, 2));
  if (
    tokens.length ||
    styles.missing.length ||
    styles.different.length ||
    styles.importProblems.length
  )
    process.exitCode = 1;
}
