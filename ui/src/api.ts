import type {
  AcceptInviteResponse,
  ApiError,
  AssignableRole,
  AiEditState,
  DesignList,
  EditMessageRequest,
  EditMessageResponse,
  DesignReadResult,
  DesignVersionList,
  DesignWriteResult,
  FolderDesignResult,
  ChatGptPollResponse,
  ContextContent,
  ConflictPick,
  TaskMake,
  ContextKind,
  ContextVersionList,
  ChatGptStartResponse,
  ChatGptUsage,
  ImageUrlsResponse,
  FolderListResult,
  GitStatusResult,
  GitTextResult,
  FolderReadResult,
  OpenRouterUsage,
  InvitePreview,
  KeysResponse,
  McpRemoteAuthInput,
  McpRemoteList,
  SourceRead,
  McpRemoteServer,
  ModelsResponse,
  PendingInvite,
  PluginPreview,
  ProviderId,
  AiSideChatMode,
  SendMessageRequest,
  SendMessageResponse,
  SkillFull,
  SkillInput,
  SkillsList,
  SmartSettings,
  SummarizeRequest,
  SupabaseLink,
  SupabaseProjectOption,
  SupabaseSection,
  SupabaseSectionData,
  SupabaseState,
  VercelLink,
  VercelProjectOption,
  VercelSection,
  VercelSectionData,
  VercelState,
} from "@mc/shared";
import { projectDesignSlug } from "@mc/shared";
import { config } from "./config.ts";
import { supabase } from "./supabase.ts";

/** An error from the chat server with a message that is safe to show, and the server's short code when it has one. */
export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** The slug in a project design's address, for its URL. Anything else names no design. */
const designSlugOf = (path: string) => encodeURIComponent(projectDesignSlug(path) ?? "-");

async function call<T>(method: string, path: string, body?: unknown, opts: { auth?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (token) headers.authorization = `Bearer ${token}`;
  else if (opts.auth !== false) throw new ApiRequestError("You are signed out.", 401);
  let res: Response;
  try {
    res = await fetch(`${config.serverUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiRequestError("Could not reach the chat server. Is it running?", 0);
  }
  const json = (await res.json().catch(() => ({}))) as T & Partial<ApiError> & { code?: string };
  if (!res.ok) throw new ApiRequestError(json.error ?? `Request failed (${res.status})`, res.status, json.code);
  return json;
}

/** POSTs a file as the request body. Same errors as `call`. */
async function sendFile<T>(path: string, file: Blob): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ApiRequestError("You are signed out.", 401);
  let res: Response;
  try {
    res = await fetch(`${config.serverUrl}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": file.type || "application/octet-stream" }, body: file });
  } catch {
    throw new ApiRequestError("Could not reach the chat server. Is it running?", 0);
  }
  const json = (await res.json().catch(() => ({}))) as T & Partial<ApiError>;
  if (!res.ok) throw new ApiRequestError(json.error ?? `Request failed (${res.status})`, res.status);
  return json;
}

/** GETs a file as it is. Same errors as `call`. */
async function getFile(path: string): Promise<Blob> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ApiRequestError("You are signed out.", 401);
  let res: Response;
  try {
    res = await fetch(`${config.serverUrl}${path}`, { headers: { authorization: `Bearer ${token}` } });
  } catch {
    throw new ApiRequestError("Could not reach the chat server. Is it running?", 0);
  }
  if (!res.ok) throw new ApiRequestError(((await res.json().catch(() => ({}))) as Partial<ApiError>).error ?? `Request failed (${res.status})`, res.status);
  return res.blob();
}

export type InviteRow = Omit<PendingInvite, "token"> & { link: string };
export type InviteCreated = { id: string; link: string; expires_at: string; emailed: boolean };

/** The place a skill call is about: a project's, or (no project) the person's own. */
const skillScope = (projectId?: string) => (projectId ? `?project=${projectId}` : "");

export const api = {
  // Skills and plugins (saved instructions for the AI). Text only; `project` is a project they are in, or leave it out for their own.
  skills: (projectId?: string) => call<SkillsList>("GET", `/api/skills${skillScope(projectId)}`),
  skill: (id: string, projectId?: string) => call<SkillFull>("GET", `/api/skills/${id}${skillScope(projectId)}`),
  addSkill: (input: SkillInput, projectId?: string) => call<{ id: string }>("POST", `/api/skills${skillScope(projectId)}`, input),
  saveSkill: (id: string, input: SkillInput, projectId?: string) => call<{ ok: true }>("PUT", `/api/skills/${id}${skillScope(projectId)}`, input),
  setSkill: (id: string, body: { enabled?: boolean; auto_use?: boolean }, projectId?: string) => call<{ ok: true }>("PATCH", `/api/skills/${id}${skillScope(projectId)}`, body),
  deleteSkill: (id: string, projectId?: string) => call<{ ok: true }>("DELETE", `/api/skills/${id}${skillScope(projectId)}`),
  /** Looks inside a plugin file. Nothing is saved. */
  previewPlugin: (file: Blob, projectId?: string) => sendFile<PluginPreview>(`/api/skills/plugins/preview${skillScope(projectId)}`, file),
  installPlugin: (file: Blob, skills: string[], projectId?: string) => sendFile<{ id: string }>(`/api/skills/plugins?${projectId ? `project=${projectId}&` : ""}skills=${encodeURIComponent(skills.join(","))}`, file),
  setPlugin: (id: string, enabled: boolean, projectId?: string) => call<{ ok: true }>("PATCH", `/api/skills/plugins/${id}${skillScope(projectId)}`, { enabled }),
  deletePlugin: (id: string, projectId?: string) => call<{ ok: true }>("DELETE", `/api/skills/plugins/${id}${skillScope(projectId)}`),

  // Remote MCP servers (connected tools the chat server calls for you; secrets are write-only)
  mcpServers: () => call<McpRemoteList>("GET", "/api/mcp/servers"),
  mcpAdd: (body: { name: string; url: string; auth: McpRemoteAuthInput }) => call<McpRemoteServer>("POST", "/api/mcp/servers", body),
  mcpSet: (id: string, body: { enabled?: boolean; allTools?: boolean; tool?: { name: string; enabled: boolean } }) => call<McpRemoteServer>("PATCH", `/api/mcp/servers/${id}`, body),
  mcpToken: (id: string, value: string) => call<McpRemoteServer>("PUT", `/api/mcp/servers/${id}/token`, { value }),
  mcpDelete: (id: string) => call<{ ok: true }>("DELETE", `/api/mcp/servers/${id}`),
  mcpRetry: (id: string) => call<McpRemoteServer>("POST", `/api/mcp/servers/${id}/retry`),
  mcpSignIn: (id: string) => call<{ url: string | null }>("POST", `/api/mcp/servers/${id}/oauth/start`),
  /** One read for a panel: the person's own remote server, one read-only tool. A refusal comes back as `{ ok: false, need }`. */
  mcpRead: (body: { server: string; tool: string; args: Record<string, unknown> }) => call<SourceRead>("POST", "/api/mcp/read", body),
  mcpSignOut: (id: string) => call<McpRemoteServer>("POST", `/api/mcp/servers/${id}/signout`),
  keys: () => call<KeysResponse>("GET", "/api/keys"),
  saveKey: (provider: ProviderId, apiKey: string) => call<{ hint: string }>("PUT", `/api/keys/${provider}`, { apiKey }),
  deleteKey: (provider: ProviderId) => call<{ ok: true }>("DELETE", `/api/keys/${provider}`),
  models: (provider: ProviderId) => call<ModelsResponse>("GET", `/api/models/${provider}`),
  chatgptStart: () => call<ChatGptStartResponse>("POST", "/api/chatgpt/start", {}),
  openrouterUsage: (refresh = false) => call<OpenRouterUsage>("GET", `/api/openrouter/usage${refresh ? "?refresh=1" : ""}`),
  chatgptUsage: (refresh = false) => call<ChatGptUsage>("GET", `/api/chatgpt/usage${refresh ? "?refresh=1" : ""}`),
  chatgptPoll: (flow: string) => call<ChatGptPollResponse>("POST", "/api/chatgpt/poll", { flow }),

  /** Smart model selection: this person's switch and set of models for Auto (`check` also tests the OpenRouter key). */
  smart: (check = false) => call<SmartSettings>("GET", `/api/smart${check ? "?check=1" : ""}`),
  setSmart: (enabled: boolean) => call<SmartSettings>("PUT", "/api/smart/enabled", { enabled }),
  saveSmartSet: (models: string[]) => call<SmartSettings>("PUT", "/api/smart/set", { models }),

  createProject: (name: string) => call<{ id: string }>("POST", "/api/projects", { name }),
  renameProject: (id: string, name: string) => call<{ ok: true }>("PATCH", `/api/projects/${id}`, { name }),
  reorderProjects: (ids: string[]) => call<{ ok: true }>("PUT", "/api/projects/order", { ids }),
  deleteProject: (id: string) => call<{ ok: true }>("DELETE", `/api/projects/${id}`),
  keyStatus: (projectId: string) => call<{ hasKey: Record<string, boolean> }>("GET", `/api/projects/${projectId}/key-status`),
  setRole: (projectId: string, userId: string, role: AssignableRole) => call<{ ok: true }>("PATCH", `/api/projects/${projectId}/members/${userId}`, { role }),
  removeMember: (projectId: string, userId: string) => call<{ ok: true }>("DELETE", `/api/projects/${projectId}/members/${userId}`),
  inviteToProject: (projectId: string, email: string, role: AssignableRole) => call<InviteCreated>("POST", `/api/projects/${projectId}/invites`, { email, role }),
  projectInvites: (projectId: string) => call<{ invites: InviteRow[] }>("GET", `/api/projects/${projectId}/invites`),

  /** With `fromMessage`, the server has the AI retitle the note from that message's question and answer, using `provider`/`model`. */
  addNote: (projectId: string, body: { title: string; body: string; fromMessage?: string; provider?: string; model?: string }) => call<{ id: string }>("POST", `/api/projects/${projectId}/notes`, body),
  updateNote: (projectId: string, noteId: string, body: { title: string; body: string }) => call<{ ok: true }>("PATCH", `/api/projects/${projectId}/notes/${noteId}`, body),
  deleteNote: (projectId: string, noteId: string) => call<{ ok: true }>("DELETE", `/api/projects/${projectId}/notes/${noteId}`),

  /** The project's context: its spec files (.md) and sources (uploads and links). The list itself is read live from the database. */
  contextAddLink: (projectId: string, body: { url: string; name?: string }) => call<{ id: string; name: string }>("POST", `/api/projects/${projectId}/context/links`, body),
  contextUpload: (projectId: string, file: File) => sendFile<{ id: string; name: string; kind: ContextKind }>(`/api/projects/${projectId}/context/upload?${new URLSearchParams({ name: file.name })}`, file),
  contextRead: (projectId: string, id: string, version?: number) => call<ContextContent>("GET", `/api/projects/${projectId}/context/${id}${version ? `?version=${version}` : ""}`),
  /** Saves a spec. `baseVersion`: the version the text was made from. */
  contextSave: (projectId: string, id: string, body: string, baseVersion: number) => call<{ version: number }>("PUT", `/api/projects/${projectId}/context/${id}`, { body, baseVersion }),
  contextRename: (projectId: string, id: string, name: string) => call<{ name: string }>("PATCH", `/api/projects/${projectId}/context/${id}`, { name }),
  contextDelete: (projectId: string, id: string) => call<{ ok: true }>("DELETE", `/api/projects/${projectId}/context/${id}`),
  contextVersions: (projectId: string, id: string) => call<ContextVersionList>("GET", `/api/projects/${projectId}/context/${id}/versions`),
  contextRestore: (projectId: string, id: string, version: number, baseVersion: number) => call<{ version: number }>("POST", `/api/projects/${projectId}/context/${id}/restore`, { version, baseVersion }),
  contextDownload: (projectId: string, id: string) => call<{ url: string }>("GET", `/api/projects/${projectId}/context/${id}/download`),
  /** Takes back what the AI saved to one file in one answer. */
  /** Picks a side of a conflict card; the server updates Context when the source or other words win. */
  pickConflict: (messageId: string, body: { card: number; pick: ConflictPick; text?: string }) => call<{ ok: true }>("POST", `/api/messages/${messageId}/pick`, body),
  /** Takes back what an answer saved to one Context file. With `toTask` it moves to the chat's task. */
  undoContext: (messageId: string, file: string, toTask = false) => call<{ ok: true }>("POST", `/api/messages/${messageId}/undo-context`, { file, ...(toTask ? { task: true } : {}) }),
  startTask: (id: string, make: TaskMake) => call<{ ok: true }>("POST", `/api/tasks/${id}/start`, { make }),
  closeTask: (id: string) => call<{ ok: true }>("POST", `/api/tasks/${id}/close`),
  contextPicture: (projectId: string, id: string) => getFile(`/api/projects/${projectId}/context/${id}/picture`),

  /** The project's designs (they belong to the project; the server keeps them). */
  designList: (projectId: string) => call<DesignList>("GET", `/api/projects/${projectId}/designs`),
  /** A new design: empty with one board, or `content` copied from an older design file ("Move to project"). */
  designCreate: (projectId: string, body: { name: string; board?: "desktop" | "phone"; content?: string }) => call<DesignWriteResult>("POST", `/api/projects/${projectId}/designs`, body),
  designRead: (projectId: string, path: string) => call<DesignReadResult>("GET", `/api/projects/${projectId}/designs/${designSlugOf(path)}`),
  /** Saves a whole design. `baseVersion`: the version it was made from. */
  designSave: (projectId: string, path: string, content: string, baseVersion: number) => call<DesignWriteResult>("PUT", `/api/projects/${projectId}/designs/${designSlugOf(path)}`, { content, baseVersion }),
  designDelete: (projectId: string, path: string) => call<{ path: string }>("DELETE", `/api/projects/${projectId}/designs/${designSlugOf(path)}`),
  designVersions: (projectId: string, path: string) => call<DesignVersionList>("GET", `/api/projects/${projectId}/designs/${designSlugOf(path)}/versions`),
  designRestore: (projectId: string, path: string, version: number, baseVersion: number) => call<DesignWriteResult>("POST", `/api/projects/${projectId}/designs/${designSlugOf(path)}/restore`, { version, baseVersion }),

  /** The host or an admin answers a member's request to share something. */
  decideShare: (projectId: string, shareId: string, approve: boolean) => call<{ ok: true }>("POST", `/api/projects/${projectId}/shares/${shareId}/decision`, { approve }),
  /** Stops sharing one item: its owner, the host or an admin. */
  removeShare: (projectId: string, shareId: string) => call<{ ok: true }>("DELETE", `/api/projects/${projectId}/shares/${shareId}`),
  folderList: (projectId: string, path: string) => call<FolderListResult>("GET", `/api/projects/${projectId}/folder/list?${new URLSearchParams({ path })}`),
  /** Whether the AI can propose file edits in this project right now. */
  folderAi: (projectId: string) => call<{ edit: AiEditState }>("GET", `/api/projects/${projectId}/folder/ai`),
  /** An older design file in a shared folder, read whole (read-only). */
  folderDesignRead: (projectId: string, path: string) => call<FolderDesignResult>("GET", `/api/projects/${projectId}/folder/design?${new URLSearchParams({ path })}`),
  folderRead: (projectId: string, path: string) => call<FolderReadResult>("GET", `/api/projects/${projectId}/folder/read?${new URLSearchParams({ path })}`),

  /** Read-only git for the project (404 with code git_off when no owner has switched git on). */
  gitStatus: (projectId: string) => call<GitStatusResult>("GET", `/api/projects/${projectId}/folder/git/status`),
  gitDiff: (projectId: string, path: string, target: "worktree" | "staged" | "head" = "head") =>
    call<GitTextResult>("GET", `/api/projects/${projectId}/folder/git/diff?${new URLSearchParams({ path, target })}`),

  /** The Supabase tab: the project's link, this person's own Supabase connection, and one section read through it. */
  supabaseState: (projectId: string) => call<SupabaseState>("GET", `/api/projects/${projectId}/supabase`),
  supabaseProjects: (projectId: string) => call<{ projects: SupabaseProjectOption[] }>("GET", `/api/projects/${projectId}/supabase/projects`),
  supabaseLink: (projectId: string, ref: string) => call<{ link: SupabaseLink | null }>("PUT", `/api/projects/${projectId}/supabase`, { ref }),
  supabaseUnlink: (projectId: string) => call<{ ok: true }>("DELETE", `/api/projects/${projectId}/supabase`),
  supabaseData: <S extends SupabaseSection>(projectId: string, section: S, q: { source?: string; minutes?: number; errors?: boolean } = {}) => {
    const params = new URLSearchParams();
    if (q.source) params.set("source", q.source);
    if (q.minutes) params.set("minutes", String(q.minutes));
    if (q.errors) params.set("errors", "1");
    return call<{ data: SupabaseSectionData[S] }>("GET", `/api/projects/${projectId}/supabase/data/${section}${params.size ? `?${params}` : ""}`);
  },

  /** The Vercel tab: the project's link, this person's own Vercel connection, and one section read through it. */
  vercelState: (projectId: string) => call<VercelState>("GET", `/api/projects/${projectId}/vercel`),
  vercelProjects: (projectId: string) => call<{ projects: VercelProjectOption[] }>("GET", `/api/projects/${projectId}/vercel/projects`),
  vercelLink: (projectId: string, pick: { teamId: string; projectId: string }) => call<{ link: VercelLink | null }>("PUT", `/api/projects/${projectId}/vercel`, pick),
  vercelUnlink: (projectId: string) => call<{ ok: true }>("DELETE", `/api/projects/${projectId}/vercel`),
  vercelData: <S extends VercelSection>(projectId: string, section: S, q: { since?: string; minutes?: number; errors?: boolean; deployment?: string } = {}) => {
    const params = new URLSearchParams();
    if (q.since) params.set("since", q.since);
    if (q.minutes) params.set("minutes", String(q.minutes));
    if (q.errors) params.set("errors", "1");
    if (q.deployment) params.set("deployment", q.deployment);
    return call<{ data: VercelSectionData[S] }>("GET", `/api/projects/${projectId}/vercel/data/${section}${params.size ? `?${params}` : ""}`);
  },

  createChat: (projectId: string | null) => call<{ id: string }>("POST", "/api/chats", { projectId }),
  renameChat: (id: string, title: string) => call<{ title: string }>("PATCH", `/api/chats/${id}`, { title }),
  deleteChat: (id: string) => call<{ ok: true }>("DELETE", `/api/chats/${id}`),
  inviteToChat: (chatId: string, email: string) => call<InviteCreated>("POST", `/api/chats/${chatId}/invites`, { email }),
  chatInvites: (chatId: string) => call<{ invites: InviteRow[] }>("GET", `/api/chats/${chatId}/invites`),
  sendMessage: (chatId: string, body: SendMessageRequest) => call<SendMessageResponse>("POST", `/api/chats/${chatId}/messages`, body),
  /** Uploads one picture (the file itself). The id is the client's, so the message that carries it can show it at once. */
  uploadImage: (chatId: string, id: string, file: Blob) => sendFile<{ id: string }>(`/api/chats/${chatId}/images?${new URLSearchParams({ id })}`, file),
  imageUrls: (chatId: string, ids: string[]) => call<ImageUrlsResponse>("POST", `/api/chats/${chatId}/images/urls`, { ids }),
  summarize: (chatId: string, body: SummarizeRequest & { fromSeq?: number }) => call<{ id: string }>("POST", `/api/chats/${chatId}/summarize`, body),
  /** Folds the older messages of a chat into a summary card now. */
  compactNow: (chatId: string, body: { provider: ProviderId; model: string }) => call<{ compacted: number }>("POST", `/api/chats/${chatId}/compact`, body),
  /** Takes the newest summary card away, so the AI reads the original messages again. */
  undoCompact: (chatId: string) => call<{ ok: true }>("DELETE", `/api/chats/${chatId}/compact`),
  /** The AI offered a side chat in the Project chat and the person said yes. Returns the new side chat. */
  openSideChat: (messageId: string) => call<{ chatId: string }>("POST", `/api/messages/${messageId}/open-side-chat`, {}),
  dismissSideChat: (messageId: string) => call<{ ok: true }>("POST", `/api/messages/${messageId}/dismiss-side-chat`, {}),
  setAiSideChats: (projectId: string, mode: AiSideChatMode) => call<{ ok: true }>("PUT", `/api/projects/${projectId}/ai-side-chats`, { mode }),
  stop: (chatId: string) => call<{ stopped: boolean }>("POST", `/api/chats/${chatId}/stop`, {}),
  /** Changes the words of a message you wrote. With `regenerate` the AI answers the edited message again. */
  editMessage: (messageId: string, body: EditMessageRequest) => call<EditMessageResponse>("PATCH", `/api/messages/${messageId}`, body),
  retry: (messageId: string) => call<{ ok: true }>("POST", `/api/messages/${messageId}/retry`, {}),

  previewInvite: (token: string) => call<InvitePreview>("GET", `/api/invites/${token}`, undefined, { auth: false }),
  acceptInvite: (token: string) => call<AcceptInviteResponse>("POST", `/api/invites/${token}/accept`, {}),
  revokeInvite: (id: string) => call<{ ok: true }>("DELETE", `/api/invites/${id}`),
};
