import { randomUUID } from "node:crypto";
import { mkdir, realpath, stat, rmdir } from "node:fs/promises";
import path from "node:path";
import type {
  CoreCommand,
  CommandResult,
  Conversation,
  Project,
  OrganizationScope,
} from "../../contracts/src/contracts.ts";
import { setMessageBookmark } from "../../contracts/src/contracts.ts";
import { Store } from "./store.ts";
import { reviseMemorySourceAvailability } from "./project-memory.ts";

const now = () => new Date().toISOString();
const active = new Set(["starting", "running", "pausing", "awaiting_input"]);
const directories = (project: Project) =>
  project.directories ?? (project.path ? [project.path] : []);
export const scopeOf = (conversation: Conversation) =>
  conversation.scopeId ?? conversation.projectId!;
export const isOrganizationCommand = (command: CoreCommand) =>
  /^(project\.(create|update|archive|pin|remove|restore)|conversation\.(rename|assign|archive|bookmark|pin|delete|restore)|organization\.)/.test(
    command.type,
  );
type OrganizationCommand = Extract<
  CoreCommand,
  {
    type:
      | "project.create"
      | "project.update"
      | "project.archive"
      | "project.pin"
      | "project.remove"
      | "project.restore"
      | "conversation.rename"
      | "conversation.assign"
      | "conversation.archive"
      | "conversation.bookmark"
      | "conversation.pin"
      | "conversation.delete"
      | "conversation.restore"
      | "organization.sort"
      | "organization.reorder"
      | "organization.drop";
  }
>;

/** Organization changes membership, never historical run provenance or disk files. */
export class Organization {
  constructor(
    private store: Store,
    private workspaceRoot: string,
  ) {}

  project(id: string): Project {
    const value = this.store.project(id);
    if (value.internal || value.removedAt) throw new Error("项目不存在。");
    return value;
  }
  conversation(id: string): Conversation {
    const value = this.store.conversation(id);
    if (value.deletedAt) throw new Error("对话已删除。");
    return value;
  }
  assertEditable(conversation: Conversation): void {
    if (
      conversation.archivedAt ||
      (conversation.projectId &&
        this.project(conversation.projectId).archivedAt)
    )
      throw new Error("对话或所属项目已归档，请先恢复。");
  }
  assertIdle(conversationId: string): void {
    if (
      this.store
        .runsByConversation(conversationId)
        .some((run) => active.has(run.status))
    )
      throw new Error("请先停止当前工作并处理未完成的请求，再调整对话。");
  }
  private assertProjectIdle(projectId: string): void {
    for (const conversation of this.store.conversations(projectId))
      this.assertIdle(conversation.id);
  }
  async validateDirectories(values: string[]): Promise<string[]> {
    const result: string[] = [];
    for (const value of values) {
      if (!path.isAbsolute(value))
        throw new Error("请选择文件夹的真实绝对路径。");
      const resolved = await realpath(value);
      if (!(await stat(resolved)).isDirectory())
        throw new Error("所选位置不是文件夹。");
      if (!result.includes(resolved)) result.push(resolved);
    }
    return result;
  }
  async privateScope(
    conversationId: string,
    retainedCwd?: string,
  ): Promise<Project> {
    const cwd = retainedCwd || path.join(this.workspaceRoot, conversationId);
    if (!retainedCwd) await mkdir(cwd, { recursive: true, mode: 0o700 });
    const resolved = retainedCwd || (await realpath(cwd));
    if (!retainedCwd && !(await stat(resolved)).isDirectory())
      throw new Error("对话工作目录不可用。");
    const value: Project = {
      id: randomUUID(),
      name: "独立对话工作区",
      path: resolved,
      directories: [resolved],
      internal: true,
      createdAt: now(),
      updatedAt: now(),
    };
    return value;
  }
  private newPinOrder(): number {
    return (
      Math.min(
        0,
        ...this.store.projects().map((p) => p.pinnedOrder ?? 0),
        ...this.store.conversations().map((c) => c.pinnedOrder ?? 0),
      ) - 1
    );
  }
  private assessment(
    conversation: Conversation,
    projectId: string | null,
  ): CommandResult["assignment"] {
    if (projectId) {
      const target = this.project(projectId);
      if (target.archivedAt) throw new Error("目标项目已归档，请先恢复。");
    }
    this.assertIdle(conversation.id);
    const risk =
      conversation.projectId !== projectId &&
      this.store
        .runsByConversation(conversation.id)
        .some(
          (run) =>
            !!run.threadId ||
            this.store
              .contextBundles(conversation.id)
              .some((bundle) => bundle.state === "delivered"),
        );
    return {
      requiresConfirmation: risk,
      fromProjectId: conversation.projectId,
      toProjectId: projectId,
      description:
        "移动后保留这段对话自身的消息和原工作目录；后续使用新原生会话，不会继承其他对话的旧项目背景。旧执行记录可查阅，但不能在新归属下直接接续。",
    };
  }
  private async prepareAssignment(
    conversationId: string,
    projectId: string | null,
    confirmed?: boolean,
    expectedProjectId?: string | null,
  ): Promise<{
    assessment: NonNullable<CommandResult["assignment"]>;
    apply: () => void;
  }> {
    const conversation = this.conversation(conversationId);
    if (
      expectedProjectId !== undefined &&
      conversation.projectId !== expectedProjectId
    )
      throw new Error("对话归属已变化，请重新选择。");
    const assessment = this.assessment(conversation, projectId)!;
    if (conversation.projectId === projectId)
      return {
        assessment: { ...assessment, requiresConfirmation: false },
        apply() {},
      };
    if (assessment.requiresConfirmation && !confirmed)
      return { assessment, apply() {} };
    if (assessment.requiresConfirmation && expectedProjectId === undefined)
      throw new Error("请先核对当前归属，再确认移动。");
    const targetScope = projectId
      ? this.project(projectId)
      : await this.privateScope(
          conversation.id,
          conversation.cwd || this.store.project(scopeOf(conversation)).path,
        );
    return {
      assessment: { ...assessment, requiresConfirmation: false },
      apply: () => {
        const current = this.conversation(conversationId);
        if (
          current.projectId !== conversation.projectId ||
          current.threadId !== conversation.threadId
        )
          throw new Error("对话已变化，请重新确认移动。");
        this.assessment(current, projectId);
        if (targetScope.internal) this.store.putProject(targetScope);
        this.store.moveConversation({
          ...current,
          projectId,
          scopeId: targetScope.id,
          cwd: current.cwd || this.store.project(scopeOf(current)).path,
          threadId: null,
          nativeSessions: {},
          nativePermissions: {},
          executionEpoch: (current.executionEpoch ?? 0) + 1,
          updatedAt: now(),
        });
      },
    };
  }
  private entries(
    scope: OrganizationScope,
    projectId?: string,
  ): Array<{ key: string; record: Project | Conversation }> {
    const projects = this.store
      .projects()
      .filter((p) => !p.internal && !p.removedAt && !p.archivedAt);
    const conversations = this.store
      .conversations()
      .filter(
        (c) =>
          !c.deletedAt &&
          !c.archivedAt &&
          (!c.projectId || !this.store.project(c.projectId).archivedAt),
      );
    const values =
      scope === "pinned"
        ? [
            ...projects
              .filter((p) => p.pinnedAt)
              .map((record) => ({ key: `project:${record.id}`, record })),
            ...conversations
              .filter((c) => c.pinnedAt)
              .map((record) => ({ key: `conversation:${record.id}`, record })),
          ]
        : scope === "projects"
          ? projects
              .filter((p) => !p.pinnedAt)
              .map((record) => ({ key: `project:${record.id}`, record }))
          : conversations
              .filter((c) => !c.pinnedAt && c.projectId === (projectId ?? null))
              .map((record) => ({ key: `conversation:${record.id}`, record }));
    const field = scope === "pinned" ? "pinnedOrder" : "manualOrder";
    return values.sort(
      (a, b) =>
        (a.record[field] ?? 0) - (b.record[field] ?? 0) ||
        a.record.createdAt.localeCompare(b.record.createdAt),
    );
  }
  private reorder(
    scope: OrganizationScope,
    entries: string[],
    projectId?: string,
  ): void {
    const available = this.entries(scope, projectId),
      keys = new Set(available.map((item) => item.key));
    if (
      new Set(entries).size !== entries.length ||
      entries.some((key) => !keys.has(key))
    )
      throw new Error("排序内容已变化，请重新操作。");
    const ordered = [
      ...entries,
      ...available
        .map((item) => item.key)
        .filter((key) => !entries.includes(key)),
    ];
    const field = scope === "pinned" ? "pinnedOrder" : "manualOrder";
    ordered.forEach((key, index) => {
      const item = available.find((value) => value.key === key)!;
      const record = { ...item.record, [field]: index };
      if (key.startsWith("project:")) this.store.putProject(record as Project);
      else this.store.putConversation(record as Conversation);
    });
    const preferences = this.store.organization();
    preferences.sort[scope] = "manual";
    this.store.putOrganization(preferences);
  }

  async command(
    command: OrganizationCommand,
    hash: string,
  ): Promise<Omit<CommandResult, "snapshot"> & { contextProjects?: string[] }> {
    let result: Omit<CommandResult, "snapshot"> & {
      contextProjects?: string[];
    } = {};
    let apply: () => void = () => {};
    let createdDirectory: string | undefined;
    if (command.type === "project.create") {
      let values = await this.validateDirectories(command.directories);
      if (command.createDirectory) {
        if (values.length)
          throw new Error("选择已有目录与新建默认目录不能同时提交。");
        const destination = command.createDirectory.path;
        if (!path.isAbsolute(destination))
          throw new Error("创建目录需要绝对路径。");
        await mkdir(path.dirname(destination), {
          recursive: true,
          mode: 0o700,
        });
        await mkdir(destination, { recursive: false, mode: 0o700 });
        createdDirectory = destination;
        values = await this.validateDirectories([destination]);
      }
      if (!values.length)
        throw new Error("请选择项目目录，或确认新建项目目录。");
      const project: Project = {
        id: randomUUID(),
        name: command.name,
        path: values[0],
        directories: values,
        createdAt: now(),
        updatedAt: now(),
        manualOrder: this.store.projects().length,
      };
      result.projectId = project.id;
      apply = () => this.store.putProject(project);
    } else if (command.type === "project.update") {
      const values = await this.validateDirectories(command.directories);
      result.projectId = command.projectId;
      apply = () => {
        const project = this.project(command.projectId);
        if (
          JSON.stringify(directories(project).slice().sort()) !==
          JSON.stringify(values.slice().sort())
        ) {
          this.assertProjectIdle(project.id);
          if (project.archivedAt)
            throw new Error("项目已归档，恢复后再调整目录。");
        }
        this.store.putProject({
          ...project,
          name: command.name,
          directories: values,
          path: values[0] ?? "",
          updatedAt: now(),
        });
      };
    } else if (
      command.type === "project.archive" ||
      command.type === "project.pin"
    ) {
      result.projectId = command.projectId;
      apply = () => {
        const project = this.project(command.projectId);
        if (command.type === "project.archive") {
          this.assertProjectIdle(project.id);
          project.archivedAt = command.archived ? now() : null;
        } else {
          project.pinnedAt = command.pinned ? now() : null;
          if (command.pinned) project.pinnedOrder = this.newPinOrder();
        }
        project.updatedAt = now();
        this.store.putProject(project);
      };
    } else if (command.type === "project.remove") {
      const project = this.project(command.projectId);
      this.assertProjectIdle(project.id);
      const members = this.store
        .conversations(project.id)
        .filter((c) => !c.deletedAt);
      const plans = await Promise.all(
        members.map((c) =>
          this.prepareAssignment(c.id, null, true, project.id),
        ),
      );
      result.projectId = project.id;
      apply = () => {
        this.assertProjectIdle(project.id);
        for (const plan of plans) plan.apply();
        const removalMembers = members.map((c) => {
          const detached = this.conversation(c.id);
          return {
            conversationId: c.id,
            scopeId: scopeOf(c),
            cwd: c.cwd || project.path,
            threadId: c.threadId,
            epoch: c.executionEpoch ?? 0,
            detachedScopeId: scopeOf(detached),
            detachedEpoch: detached.executionEpoch ?? 0,
            runCount: this.store.runsByConversation(c.id, true).length,
          };
        });
        this.store.putProject({
          ...this.project(project.id),
          removedAt: now(),
          updatedAt: now(),
          removalMembers,
        });
      };
    } else if (command.type === "project.restore") {
      result.projectId = command.projectId;
      apply = () => {
        const project = this.store.project(command.projectId);
        if (project.internal) throw new Error("项目不存在。");
        if (!project.removedAt) return;
        this.store.putProject({
          ...project,
          removedAt: null,
          updatedAt: now(),
        });
        for (const member of project.removalMembers ?? []) {
          const c = this.store
            .conversations()
            .find((value) => value.id === member.conversationId);
          if (
            !c ||
            c.deletedAt ||
            c.projectId ||
            scopeOf(c) !== member.detachedScopeId ||
            (c.executionEpoch ?? 0) !== member.detachedEpoch ||
            this.store.runsByConversation(c.id, true).length !== member.runCount
          )
            continue;
          this.assertIdle(c.id);
          this.store.moveConversation({
            ...c,
            projectId: project.id,
            scopeId: member.scopeId,
            cwd: member.cwd,
            threadId: member.threadId,
            executionEpoch: member.epoch,
            updatedAt: now(),
          });
        }
      };
    } else if (command.type === "conversation.assign") {
      const plan = await this.prepareAssignment(
        command.conversationId,
        command.projectId,
        command.confirmed,
        command.expectedProjectId,
      );
      result = {
        conversationId: command.conversationId,
        assignment: plan.assessment,
      };
      if (plan.assessment.requiresConfirmation) return result;
      apply = plan.apply;
    } else if (command.type === "conversation.restore") {
      const conversation = this.store.conversation(command.conversationId);
      const unavailableOwner =
        conversation.projectId &&
        this.store.project(conversation.projectId).removedAt;
      const privateProject = unavailableOwner
        ? await this.privateScope(
            conversation.id,
            conversation.cwd || this.store.project(scopeOf(conversation)).path,
          )
        : null;
      result.conversationId = conversation.id;
      apply = () => {
        const current = this.store.conversation(conversation.id);
        if (!current.deletedAt) return;
        if (privateProject) {
          this.store.putProject(privateProject);
          this.store.moveConversation({
            ...current,
            deletedAt: null,
            projectId: null,
            scopeId: privateProject.id,
            threadId: null,
            nativeSessions: {},
            nativePermissions: {},
            executionEpoch: (current.executionEpoch ?? 0) + 1,
            updatedAt: now(),
          });
        } else
          this.store.putConversation({
            ...current,
            deletedAt: null,
            updatedAt: now(),
          });
        result.contextProjects = reviseMemorySourceAvailability(
          this.store,
          current.id,
        );
      };
    } else if (command.type.startsWith("conversation.")) {
      const value = command as Extract<
        OrganizationCommand,
        { conversationId: string }
      >;
      result.conversationId = value.conversationId;
      apply = () => {
        const conversation =
          value.type === "conversation.restore"
            ? this.store.conversation(value.conversationId)
            : this.conversation(value.conversationId);
        if (value.type === "conversation.restore")
          conversation.deletedAt = null;
        if (value.type === "conversation.bookmark") {
          // A queued request keeps its ID when promoted to a turn or adjustment.
          const pending = this.store.pendingRunningMessage(value.inputId);
          const input = pending
            ? {
                id: pending.id,
                runId: pending.afterRunId,
                kind: "supplement" as const,
              }
            : this.store.input(value.inputId);
          setMessageBookmark(
            conversation,
            input ? this.store.run(input.runId) : undefined,
            input,
            value.bookmarked,
          );
          this.store.putConversation(conversation);
          return;
        }
        if (value.type === "conversation.rename")
          conversation.title = value.title;
        if (value.type === "conversation.archive") {
          this.assertIdle(conversation.id);
          conversation.archivedAt = value.archived ? now() : null;
        }
        if (value.type === "conversation.pin") {
          conversation.pinnedAt = value.pinned ? now() : null;
          if (value.pinned) conversation.pinnedOrder = this.newPinOrder();
        }
        if (value.type === "conversation.delete") {
          this.assertIdle(conversation.id);
          conversation.deletedAt = now();
        }
        conversation.updatedAt = now();
        this.store.putConversation(conversation);
        if (value.type === "conversation.delete")
          result.contextProjects = reviseMemorySourceAvailability(
            this.store,
            conversation.id,
          );
      };
    } else if (command.type === "organization.sort") {
      apply = () => {
        const preferences = this.store.organization();
        preferences.sort[command.scope] = command.mode;
        this.store.putOrganization(preferences);
      };
    } else if (command.type === "organization.reorder")
      apply = () =>
        this.reorder(command.scope, command.entries, command.projectId);
    else if (command.type === "organization.drop") {
      const conversation =
        command.kind === "conversation" ? this.conversation(command.id) : null;
      const plan =
        conversation &&
        command.projectId !== undefined &&
        command.projectId !== conversation.projectId
          ? await this.prepareAssignment(
              conversation.id,
              command.projectId,
              command.confirmed,
              command.expectedProjectId,
            )
          : null;
      if (plan?.assessment.requiresConfirmation)
        return {
          conversationId: conversation!.id,
          assignment: plan.assessment,
        };
      if (command.kind === "project") result.projectId = command.id;
      else result.conversationId = command.id;
      apply = () => {
        if (command.kind === "project") {
          if (command.scope === "conversations")
            throw new Error("项目不能移入对话分组。");
          const project = this.project(command.id);
          if (project.archivedAt) throw new Error("项目已归档。");
          project.pinnedAt =
            command.scope === "pinned" ? project.pinnedAt || now() : null;
          if (project.pinnedAt && project.pinnedOrder === undefined)
            project.pinnedOrder = this.newPinOrder();
          this.store.putProject(project);
        } else {
          plan?.apply();
          const current = this.conversation(command.id);
          this.assertEditable(current);
          current.pinnedAt =
            command.scope === "pinned" ? current.pinnedAt || now() : null;
          if (current.pinnedAt && current.pinnedOrder === undefined)
            current.pinnedOrder = this.newPinOrder();
          this.store.putConversation(current);
        }
        const key = `${command.kind}:${command.id}`,
          values = this.entries(command.scope, command.projectId ?? undefined)
            .map((item) => item.key)
            .filter((value) => value !== key);
        if (command.before && !values.includes(command.before))
          throw new Error("拖放目标已变化，请重新操作。");
        values.splice(
          command.before ? values.indexOf(command.before) : values.length,
          0,
          key,
        );
        this.reorder(command.scope, values, command.projectId ?? undefined);
      };
    }
    try {
      this.store.transaction(() => {
        apply();
        this.store.event(null, command.type, {
          projectId: result.projectId,
          conversationId: result.conversationId,
        });
        this.store.putReceipt(
          command.commandId,
          command.type,
          result.projectId ?? result.conversationId ?? "",
          hash,
        );
      });
    } catch (error) {
      if (createdDirectory) await rmdir(createdDirectory).catch(() => {});
      throw error;
    }
    return result;
  }
}
