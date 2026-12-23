import type { ContextSave } from "./context.ts";
// Types and constants shared by the server and both clients.

export const PROVIDER_IDS = ["anthropic", "openai", "openrouter", "chatgpt", "claudecode"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  chatgpt: "ChatGPT plan",
  claudecode: "Claude Code login",
};

/** Where a user creates an API key for each provider. ChatGPT plan has no key: the user signs in instead. */
export const PROVIDER_KEY_URLS: Record<ProviderId, string> = {
  anthropic: "https://console.anthropic.com/settings/keys",
  openai: "https://platform.openai.com/api-keys",
  openrouter: "https://openrouter.ai/keys",
  chatgpt: "https://chatgpt.com/",
  claudecode: "https://code.claude.com/docs/en/quickstart",
};

/** Where a user adds credit (or checks plan usage), for the "out of credit" error. */
export const PROVIDER_BILLING_URLS: Record<ProviderId, string> = {
  anthropic: "https://console.anthropic.com/settings/billing",
  openai: "https://platform.openai.com/settings/organization/billing/overview",
  openrouter: "https://openrouter.ai/settings/credits",
  chatgpt: "https://chatgpt.com/",
  claudecode: "https://claude.ai/settings/usage",
};

export function isProvider(value: unknown): value is ProviderId {
  return typeof value === "string" && (PROVIDER_IDS as readonly string[]).includes(value);
}

/** Providers the user connects by signing in to their own subscription, not by pasting an API key. */
export const isPlanProvider = (provider: ProviderId): boolean => provider === "chatgpt";

/**
 * A provider that runs on the asker's own computer through a program they signed in to themselves (see claude-code.ts).
 * It has no key and nothing is stored on the server; it is available only while the asker's desktop app is online and has it on.
 */
export const isLocalProvider = (provider: ProviderId): boolean => provider === "claudecode";

/** The providers a person connects with an API key or a plan sign-in in Settings > Keys. */
export const KEY_PROVIDER_IDS: readonly ProviderId[] = PROVIDER_IDS.filter((p) => !isLocalProvider(p));

// Lowest to highest. Which of these a model offers comes from the provider (see ModelInfo.reasoning).
export const REASONING_LEVELS = ["off", "on", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Reasoning = (typeof REASONING_LEVELS)[number];
export const REASONING_LABELS: Record<Reasoning, string> = { off: "Off", on: "On", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
export function isReasoning(value: unknown): value is Reasoning {
  return typeof value === "string" && (REASONING_LEVELS as readonly string[]).includes(value);
}
/** Shown only until a model's real levels are known, or when the provider does not say. */
export const FALLBACK_REASONING: readonly Reasoning[] = ["off", "low", "medium", "high"];
// "on" stands for a model that can think but has no levels, so it sits where a default level would.
const RANK: Record<Reasoning, number> = { off: 0, minimal: 1, low: 2, on: 3, medium: 3, high: 4, xhigh: 5, max: 6 };
/** The level to use on a model that offers `levels`: the wanted one, else the closest. Null when the model cannot think. */
export function fitReasoning(levels: readonly Reasoning[], wanted: Reasoning): Reasoning | null {
  if (levels.length === 0) return null;
  if (levels.includes(wanted)) return wanted;
  let best = levels[0]!;
  for (const l of levels) if (Math.abs(RANK[l] - RANK[wanted]) < Math.abs(RANK[best] - RANK[wanted])) best = l;
  return best;
}
export const DEFAULT_REASONING: Reasoning = "medium";

/** What a chat is called until its first message names it. The database default is the same text. */
export const DEFAULT_CHAT_TITLE = "New chat";
/** The one chat every project starts with (ChatSummary.is_main). Its name is fixed. */
export const MAIN_CHAT_TITLE = "Project chat";

/** Limits enforced by both the server and the database. */
export const LIMITS = {
  messageChars: 16_000,
  /** A highlighted excerpt kept with a reply. Small: it lives in the 1 KB meta column. */
  quoteChars: 200,
  titleChars: 80,
  projectNameChars: 60,
  displayNameChars: 60,
  /** People in one project (or one shared chat). Pending invites count toward it. */
  maxPeople: 10,
  inviteDays: 7,
  passwordMin: 8,
  modelIdPattern: /^[A-Za-z0-9._:/@-]{1,200}$/,
  /** Models in one person's Smart set: the router needs a choice, and a long list only slows it down. */
  smartMin: 2,
  smartMax: 12,
} as const;

/**
 * Smart model selection. The model the app stores on a message when the person picked "Auto". It is only the app's own
 * marker, never sent to OpenRouter: Jev chooses, from the person's Smart set, the model that answers, and the answer stores
 * the model that really answered.
 */
export const SMART_MODEL_ID = "typesafe/jev-router";
export const isSmartModel = (model: string | null | undefined): boolean => model === SMART_MODEL_ID;

/**
 * Auto compaction: when the AI's view of a chat (the newest summary card plus the messages after it) grows past
 * COMPACT_TRIGGER_CHARS, everything but the newest COMPACT_KEEP_MESSAGES messages is folded into one summary card.
 * A chat needs at least COMPACT_MIN_MESSAGES messages after its newest card before that happens on its own.
 */
export const COMPACT_TRIGGER_CHARS = 70_000;
export const COMPACT_KEEP_MESSAGES = 20;
export const COMPACT_MIN_MESSAGES = 30;
/** What the AI sends to the model with each answer, newest first: at most this many messages (the card, when there is one, comes first). */
export const AI_HISTORY_MESSAGES = 60;

/** Whether the AI in the Project chat may open side chats by itself. */
export const AI_SIDE_CHAT_MODES = ["auto", "ask", "off"] as const;
export type AiSideChatMode = (typeof AI_SIDE_CHAT_MODES)[number];
export const AI_SIDE_CHAT_LABELS: Record<AiSideChatMode, { label: string; help: string }> = {
  auto: { label: "Automatically", help: "The AI opens a side chat when a topic needs its own space, using the key of the person it was talking to." },
  ask: { label: "Ask first", help: "The AI offers a side chat and the person it was talking to decides." },
  off: { label: "Off", help: "The AI never opens side chats." },
};
/** The limits on side chats the AI opens. The database enforces them. */
export const SIDE_CHAT_LIMITS = {
  /** The most side chats the AI opens (or offers) for one person in a rolling hour. */
  perPersonPerHour: 3,
  /** The most AI-opened side chats that are busy at once in a project. */
  workingPerProject: 5,
  /** What the AI writes as the brief for the side chat. */
  briefChars: 2000,
} as const;

/** Pictures attached to a message. The same numbers are enforced by the browser, the server and the storage bucket. */
export const IMAGE_LIMITS = {
  perMessage: 4,
  /** Bytes per picture, after the browser has shrunk it. Under every provider's own limit. */
  bytes: 5 * 1024 * 1024,
  /** The browser shrinks bigger pictures to this many pixels on the long side, to keep storage small. */
  maxSide: 1280,
  /** Quality (0-1) when the browser saves a shrunk picture as WebP or JPEG. */
  quality: 0.8,
  types: ["image/jpeg", "image/png", "image/webp", "image/gif"],
  /** The AI sees this many of the newest pictures of a chat on each turn; older ones are left out to keep long chats cheap. */
  sentToAi: 4,
  /** Pictures a person can have uploaded without sending them yet. */
  waitingPerPerson: 12,
} as const;
export type ImageType = (typeof IMAGE_LIMITS.types)[number];
/** What a message with pictures and no text is saved as, so lists and the AI have something to show. Clients hide it. */
export const IMAGE_ONLY_TEXT = "(image)";
/** Signed addresses for pictures: id -> address, valid for a while. Ids the person can't see are left out. */
export type ImageUrlsResponse = { urls: Record<string, string> };

export type Role = "host" | "admin" | "member";
export const ROLE_LABELS: Record<Role, string> = { host: "Host", admin: "Admin", member: "Member" };
/** Roles an invite or a role change can assign. The host is whoever created the project. */
export const ASSIGNABLE_ROLES = ["admin", "member"] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];
export const canManagePeople = (role: Role | null | undefined) => role === "host" || role === "admin";

export type MessageStatus = "pending" | "processing" | "streaming" | "done" | "error";
/**
 * `compact`: the AI's summary of the older part of a chat (see COMPACT_*). It is not a message people wrote.
 * `side_chat`: in a Project chat, a card for a side chat the AI opened (or offered to open); in the side chat itself, the note it
 * starts with. `report`: a card in the Project chat with what a side chat decided and made. None of them is a message people wrote.
 */
export type MessageKind = "message" | "summary_request" | "summary" | "compact" | "side_chat" | "report";
export type SkipReason = "mention" | "no_key";
export type SummaryScope = "unread" | "day" | "all";

/** Why an AI answer failed, so the chat can offer the right next step. */
export type AiErrorCode = "invalid_key" | "no_credit" | "rate_limit" | "timeout" | "no_key" | "model" | "stopped" | "other";

export type MessageMeta = {
  // summary_request: what to summarize. summary (answer): what it covered.
  scope?: SummaryScope;
  from_seq?: number;
  count?: number;
  since?: string;
  // compact (answer): the messages it replaces for the AI, from_seq to to_seq, how many, and the time of the first and last one.
  // Rolling: a newer card covers what the card before it covered, so from_seq, count and since run from the start of the chat.
  to_seq?: number;
  until?: string;
  // side_chat and report: which side chat, and what it was called when the card was written.
  chat_id?: string;
  title?: string;
  /** side_chat: where the card is. `proposed`: the AI offered it and waits for the person it was for. `dismissed`: they said not now.
   *  `origin`: the first note inside the side chat. A `report` in the Project chat is `reported`; its confirmation inside the
   *  side chat is `sent`. The other cards use working | open | reported. */
  status?: "proposed" | "dismissed" | "origin" | "working" | "open" | "reported" | "sent";
  /** Whose AI key pays for the side chat (the person who was asking when the AI opened it). */
  paid_by?: string;
  /** The message in the Project chat that led to the side chat. */
  source?: string;
  // error answers
  error?: AiErrorCode;
  // a reply to a highlighted part of an answer: the excerpt
  quote?: string;
  // answers: files the AI read from the project's shared folder (paths, as many as fit)
  files?: string[];
  /** The shared folder could not be reached while this answer was written. */
  folder_offline?: boolean;
  /** answers: changes the AI proposed to files (path, and whether the host approved it). Shares the column's 1 KB with `files`. */
  edits?: { p: string; ok: boolean }[];
  /** answers: how many files in shared folders the AI changed, and the lines added and removed. Shares the column's 1 KB. */
  changed?: { n: number; a: number; r: number };
  /** answers: connected tools (MCP) the AI used, as "server: tool", distinct, as many as fit. Shares the column's 1 KB. */
  mcp?: string[];
  /** answers: skills the AI followed, as the name typed after "/", distinct, as many as fit. Shares the column's 1 KB. */
  skills?: string[];
  /** answers: what the AI saved to the project's Context, one entry for each file. Shares the column's 1 KB. On a compact card or a
   *  report: what the second look saved (server/src/second-look.ts). */
  context?: ContextSave[];
  /** answers: the model was chosen by Smart model selection (the answer's `model` is the one that really answered). */
  smart?: boolean;
  /** With `smart`: the choice could not be made (this is the short reason), so the cheapest model of the person's set answered. */
  smart_fallback?: string;
};

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * True when the words of `quote` appear in `source` in the same order. Loose on purpose: the quote is picked from the
 * rendered answer, so list numbers, link addresses and markdown marks of the raw text may sit between its words.
 */
export function isExcerptOf(quote: string, source: string): boolean {
  const q = words(quote.replace(/…$/, ""));
  if (q.length === 0) return false;
  let i = 0;
  for (const w of words(source)) if (w === q[i] && ++i === q.length) return true;
  return false;
}

export type ChatMessage = {
  id: string;
  chat_id: string;
  author_id: string | null;
  role: "user" | "assistant";
  kind: MessageKind;
  content: string;
  status: MessageStatus;
  seq: number;
  created_at: string;
  provider: ProviderId | null;
  model: string | null;
  reasoning: Reasoning | null;
  reply_to: string | null;
  mentions: string[];
  skip_reason: SkipReason | null;
  for_user_id: string | null;
  key_user_id: string | null;
  run_id: string | null;
  meta: MessageMeta;
  /** Ids of the pictures attached to this message (see IMAGE_LIMITS). */
  images: string[];
  /** When the author last changed the words (null: never edited). */
  edited_at: string | null;
};

/** Columns the clients select. Keep in step with ChatMessage. */
export const MESSAGE_COLUMNS =
  "id, chat_id, author_id, role, kind, content, status, seq, created_at, provider, model, reasoning, reply_to, mentions, skip_reason, for_user_id, key_user_id, run_id, meta, images, edited_at";

export type ChatSummary = {
  id: string;
  title: string;
  project_id: string | null;
  created_by: string;
  created_at: string;
  last_message_at: string;
  preview: string | null;
  preview_role: "user" | "assistant" | null;
  preview_author: string | null;
  /** Rows in chat_members: 1 for a private home chat, more once someone was invited. Always 0 for project chats. */
  member_count: number;
  pinned: boolean;
  unread_people: number;
  unread_ai: number;
  /** The project's own chat ("Project chat"): everyone and the AI, one per project. It can't be renamed, deleted or pinned. */
  is_main: boolean;
  /** A side chat the AI opened from the Project chat: the Project chat it came from (otherwise null). */
  parent_chat_id: string | null;
  created_by_ai: boolean;
  /** Only for a side chat opened from the Project chat: `working` while the AI is writing or a message waits, `reported` once
   *  the AI sent its report and nothing was said since, else `open`. Null for other chats. */
  side_status: "working" | "open" | "reported" | null;
};

export type ProjectSummary = {
  id: string;
  name: string;
  created_by: string;
  created_at: string;
  my_role: Role;
  member_count: number;
  unread_people: number;
  unread_ai: number;
};

/** `avatar_url` is the person's Google profile picture (a link on Google's servers), when they signed in with Google. */
export type Person = { id: string; display_name: string; avatar_url?: string | null };
export type ProjectMember = Person & { email: string; role: Role; joined_at: string };
export type ModelChoice = { provider: ProviderId; model: string; reasoning: Reasoning };
/** `reasoning` lists the thinking levels the model accepts, lowest first. Empty: it does not think (or cannot be told how). */
export type ModelInfo = {
  id: string;
  name: string;
  pricing?: { input: number; output: number };
  reasoning?: Reasoning[];
  /** Whether the model can look at pictures. Missing: the provider does not say, so pictures are allowed and it may refuse. */
  vision?: boolean;
  /** Whether the model can call tools. Missing: the provider does not say. */
  tools?: boolean;
};

/** Short label for a model id: "claude-sonnet-4-5-20250929" -> "Sonnet 4.5". Falls back to the id. */
export function modelLabel(model: string | null | undefined): string {
  if (!model) return "AI";
  if (isSmartModel(model)) return "Auto";
  const id = model.includes("/") ? model.slice(model.lastIndexOf("/") + 1) : model;
  const claude = id.match(/^claude-(?:(opus|sonnet|haiku|fable)-)?(\d+(?:[.-]\d+)?)?(?:-(opus|sonnet|haiku|fable))?/i);
  if (claude && (claude[1] || claude[3])) {
    const family = (claude[1] ?? claude[3])!;
    const version = claude[2]?.replace("-", ".");
    return `${family[0]!.toUpperCase()}${family.slice(1)}${version ? ` ${version}` : ""}`;
  }
  return id.length > 24 ? `${id.slice(0, 23)}…` : id;
}

/** What the AI is called in the chat: "Claude Sonnet 4.5" for Anthropic models, the short id for the rest, "AI" when unknown. */
export function modelName(model: string | null | undefined): string {
  const short = modelLabel(model);
  return model && /claude/i.test(model) && !/^claude/i.test(short) ? `Claude ${short}` : short;
}

// ---- Server HTTP API (all routes need `Authorization: Bearer <supabase access token>` unless noted)

export type SendMessageRequest = {
  id: string;
  content: string;
  provider?: ProviderId;
  model?: string;
  reasoning?: Reasoning;
  /** People tagged with @. A message that tags someone is not answered by the AI. */
  mentions?: string[];
  replyTo?: string;
  /** With replyTo: the part of that answer the reply is about. */
  quote?: string;
  /** Pictures already uploaded to this chat by the sender (up to IMAGE_LIMITS.perMessage). With pictures the text may be empty. */
  images?: string[];
};
export type SendMessageResponse = { id: string; skipped: SkipReason | null };
export type SummarizeRequest = { id: string; scope: SummaryScope; provider: ProviderId; model: string; reasoning?: Reasoning };
export type KeyHint = { provider: ProviderId; hint: string };
export type KeysResponse = { keys: KeyHint[] };
export type SaveKeyRequest = { apiKey: string };
export type ModelsResponse = { models: ModelInfo[] };
/** ChatGPT plan sign-in (device flow): the user types `userCode` at `verificationUri`, the client polls with `flow`. */
export type ChatGptStartResponse = { flow: string; userCode: string; verificationUri: string; intervalSeconds: number; expiresInSeconds: number };
/** How much of one rate limit window a ChatGPT plan has used. `resetsAt` is a Unix time in seconds. */
export type UsageWindow = { label: string; usedPercent: number | null; resetsAt: number | null };
export type UsageLimit = { name: string | null; reached: boolean | null; windows: UsageWindow[] };
/** What ChatGPT says about the signed-in plan's limits. `main` is the ordinary limit, `extra` are model or feature specific ones. */
export type ChatGptUsage = { plan: string | null; main: UsageLimit; extra: UsageLimit[]; fetchedAt: number };
/**
 * How much of an OpenRouter key is used, in USD credits. `budget` is the cap that stops requests first (null: the key
 * has no cap, so only spend is shown). `credits` is the account balance, known only when OpenRouter allows reading it.
 * `resetsAt` is a Unix time in seconds.
 */
export type OpenRouterUsage = {
  budget: { limit: number; spent: number; remaining: number | null; resetInterval: string | null; resetsAt: number | null } | null;
  spend: { day: number; week: number; month: number; total: number };
  credits: { total: number; used: number } | null;
  fetchedAt: number;
};
export type ChatGptPollResponse ={ status: "pending" } | { status: "connected"; hint: string };
export type ApiError = { error: string };

/** Whether this person's OpenRouter key can run Smart model selection. `no_credits` only when OpenRouter says the key has none left. */
export type SmartKeyStatus = "ok" | "no_key" | "invalid_key" | "no_credits" | "unreachable";
/** This person's own Smart model selection: the switch, and the OpenRouter models they let Auto choose from (`key` only when asked for). */
export type SmartSettings = { enabled: boolean; models: string[]; key?: SmartKeyStatus };

export type InviteScope = "project" | "chat";
export type PendingInvite = { id: string; email: string; role: AssignableRole; token: string; created_at: string; expires_at: string };
export type InviteStatus = "valid" | "expired" | "used" | "full" | "invalid";
export type InvitePreview = {
  status: InviteStatus;
  scope: InviteScope | null;
  name: string | null;
  inviter: string | null;
  role: AssignableRole | null;
  /** Full address when the caller is signed out or is that account; otherwise a masked hint like "d•••@example.com". */
  email: string | null;
  emailMasked: boolean;
  members: { name: string; role: Role; avatar?: string | null }[];
};
export type AcceptInviteResponse = { projectId: string | null; chatId: string | null };

// ---- Shared folder: folders and files on the project host's computer that project members and the AI can read.
// The host's desktop app serves them through the chat server; the server only relays and checks permissions.
// The AI's tools follow opencode's read / glob / grep (names, inputs, limits and output shape).

export const FOLDER_LIMITS = {
  nameChars: 80,
  /** Longest path a request may carry, in characters. */
  pathChars: 400,
  /** Entries returned for one directory. */
  listEntries: 500,
  /** Text returned by one read. Longer files are read in parts with an offset. */
  readBytes: 50 * 1024,
  readLines: 2000,
  lineChars: 2000,
  /** Files above this are refused outright. */
  fileBytes: 2 * 1024 * 1024,
  /** Search skips files above this. */
  searchFileBytes: 1024 * 1024,
  /** Longest grep / glob pattern. */
  patternChars: 200,
  /** Default and largest number of grep matches or glob paths returned (opencode's DEFAULT_SEARCH_LIMIT). */
  searchLimit: 100,
  searchLineChars: 200,
  /** Files a glob or grep looks at before it stops and says the results are cut. */
  searchFiles: 20_000,
  /** A grep or glob that runs longer than this is stopped. */
  searchMs: 10_000,
  /** Folders and files one project can share at once. */
  items: 20,
  /** How long the server waits for the host's app to answer one request. */
  requestMs: 20_000,
  /** AI changes: how long the host has to decide before a proposal is dropped. */
  approvalMs: 5 * 60_000,
  /** Open proposals per project at once. */
  proposals: 3,
  /** Longest oldString / newString of one edit, and longest content of one whole-file write, in characters. */
  editChars: 200_000,
  writeChars: 500_000,
  /** Longest diff shown on an approval card, in characters. */
  diffChars: 40_000,
  /** Output of one git read, in characters, and how long it may run. */
  gitChars: 50_000,
  gitMs: 10_000,
  /** Status entries returned, paths in one add / restore, commit message length. */
  gitFiles: 500,
  gitPaths: 50,
  gitMessageChars: 4_000,
  /** Commands: longest command, default and largest time limit, and the output kept (start + end). */
  /** Short enough that the whole command fits in the confirmation window the host sees. */
  execChars: 2_500,
  execDefaultSec: 120,
  execMaxSec: 600,
  /** What the owner may write with a "no". */
  denyNoteChars: 400,
  execHeadChars: 30_000,
  execTailChars: 20_000,
  /** Scripts from package.json: biggest package.json read, scripts listed per folder, shown length of a script's body, scripts running at once in a project. */
  packageJsonBytes: 256 * 1024,
  scriptsListed: 40,
  scriptBodyChars: 200,
  scriptsRunning: 3,
  /** The log kept for each script (lines and characters), and how long a stopped script has to end on its own before it is killed. */
  scriptLogLines: 500,
  scriptLogChars: 50_000,
  scriptStopMs: 3_000,
} as const;

export type FolderEntry = { name: string; type: "file" | "dir"; size?: number };
export type FolderListResult = { path: string; entries: FolderEntry[]; truncated: boolean };
export type FolderReadResult = { path: string; text: string; startLine: number; endLine: number; totalLines: number; truncated: boolean };
export type FolderMatch = { path: string; line: number; text: string };
export type FolderSearchResult = { matches: FolderMatch[]; truncated: boolean };
export type FolderGlobResult = { paths: string[]; truncated: boolean };

/** Why the host's app refused a request. The messages are written to be shown. */
export type FolderErrorCode =
  | "invalid_path"
  | "not_found"
  | "excluded"
  | "too_large"
  | "binary"
  | "not_a_file"
  | "not_a_directory"
  | "bad_request"
  | "timeout"
  | "busy"
  | "failed"
  // AI changes
  | "disabled" // the host has not allowed AI changes
  | "no_match" // the text to replace was not found
  | "ambiguous" // it was found more than once
  | "secrets" // the file holds a masked secret, so the AI cannot rewrite it
  | "stale" // the file changed after the diff was made
  | "denied" // the host said no
  | "expired" // nobody decided in time, or the request was cancelled
  | "exists" // write to a path that already holds a file
  // git
  | "no_repo" // the shared folder is not a git repository
  | "git_unsafe" // the repository's own config runs programs, so git is not used on it
  | "git_failed" // git refused; the message says why in words that hold no paths from the host's computer
  | "nothing" // nothing to add, commit or restore
  | "exec_failed" // the command could not be started
  | "long_running" // a command that keeps running (a dev server, a watcher): not started from chat, the Scripts tab does that
  // connected tools (MCP); these travel on their own relay (see MCP_LIMITS below) but share the error type
  | "mcp_unavailable" // the server is off, not running, or does not have that tool
  | "mcp_failed"; // the tool server failed or did not answer

/** What the host allows the AI to propose in this project. Off by default; kept on the host's computer. */
export type FolderCaps = {
  /** Propose edits and new files (each approved by the host). */
  edit: boolean;
  /** Use git: status, diff, log and show freely; add, commit, restore and new branches as proposals the host approves. */
  git: boolean;
  /** Propose shell commands. Every single command asks the host, in a window the page cannot click. */
  exec: boolean;
};

/**
 * What the AI may do in what a person shares, per project, chosen by that person and kept on their computer.
 *  read  look at the files only.
 *  free  edit files, stage and commit, run commands. Asks for what cannot be undone (desktop/src/folder-auto.ts).
 *  ask   the same reach, but every single change and command asks.
 */
export const FOLDER_MODES = ["read", "free", "ask"] as const;
export type FolderMode = (typeof FOLDER_MODES)[number];

/** What one answer changed in the files shared from this computer, for "See changes" and "Undo". `undone`: put back. `kept`: changed by someone since, so it is left alone. */
export type AnswerChange = { path: string; created: boolean; added: number; removed: number; diff: string; cut: boolean; state: "changed" | "kept" | "undone" };

/** Why the AI can or cannot propose file changes in a project right now: some owner's app allows it, no connected app does, or every owner's app is closed. */
export type AiEditState = "edit" | "off" | "offline";

/** One proposed change as everybody sees it: a unified diff and who asked. The host decides in the desktop app. */
export type ChangePreview = {
  id: string;
  kind: "edit" | "write" | "git" | "exec";
  /** Path inside the shared folder; for git, the short name of the action ("git commit"). */
  path: string;
  /** git only: the exact command that will run on the host's computer. */
  command?: string;
  /** git only: the action throws work away (restore). */
  destructive?: boolean;
  /** exec only: the folder it runs in (relative to the shared folder), the time limit, and what the AI says it is for. */
  workdir?: string;
  timeoutSec?: number;
  note?: string;
  /** exec only: the person clicked Run on a package.json script. `body` is what the script runs, as written in package.json. There is no time limit: it runs until it ends or is stopped. */
  script?: { name: string; body: string; /** The hooks npm runs around it (`predev: ...`), shown whole too. */ around?: string[] };
  /** true when the file does not exist yet. */
  created: boolean;
  added: number;
  removed: number;
  diff: string;
  /** The diff was cut for size. */
  cut: boolean;
  /** The host's app ran or saved it without asking, because the host let the AI work freely in this project. */
  auto?: boolean;
};

/**
 * Files that run by themselves: on a push (CI), on a commit (git hooks), when packages are installed or a folder is opened in
 * an editor. A change there always asks: nobody types the command that runs it.
 */
export const RUNS_BY_ITSELF =
  /(^|\/)(\.github\/|\.gitlab-ci|\.circleci\/|\.vscode\/|\.husky\/|\.githooks\/|git-?hooks\/|\.claude\/|\.cursor\/|\.pre-commit-config|jenkinsfile|azure-pipelines|bitbucket-pipelines|\.?lefthook|package\.json$|binding\.gyp$|\.npmrc$|\.yarnrc|\.pnpmfile|(?:pre|post|prepare)-(?:commit|commit-msg|push|merge|checkout|rewrite|rebase|receive)$|(?:pre-applypatch|commit-msg)$)/i;

/** Files that run code when a project is built, installed, committed or pushed. A change there deserves a slower look. */
export const RISKY_FILE = /(^|\/)(\.github\/|\.gitlab-ci|\.vscode\/|\.husky\/|package\.json$|Makefile$|Dockerfile|[^/]+\.(sh|bash|zsh|bat|cmd|ps1)$|pre-commit$|pre-push$)/i;

/** Broadcast on `chat:<id>`: a proposal is waiting for the host. Informational only: the decision happens on the host's computer. */
export type ApprovalEvent = { messageId: string; change: ChangePreview; askedBy: string; readFiles: number };
/** Broadcast when a proposal is settled. */
export type ApprovalDoneEvent = { messageId: string; id: string; outcome: "applied" | "denied" | "expired" | "failed" };

/** What the server asks the host's app to do. `id` pairs the answer with the request. */
export type FolderRequest =
  | { id: string; op: "list"; path: string }
  | { id: string; op: "read"; path: string; offset?: number; limit?: number }
  | { id: string; op: "glob"; pattern: string; path?: string; hidden?: boolean; limit?: number }
  | { id: string; op: "grep"; pattern: string; path?: string; include?: string; literal?: boolean; caseSensitive?: boolean; limit?: number }
  | { id: string; op: "edit"; path: string; oldString: string; newString: string; replaceAll?: boolean; askedBy: string; readFiles: number; /** The answer it belongs to, so its changes can be undone together. */ answer?: string }
  | { id: string; op: "write"; path: string; content: string; hadRead: boolean; askedBy: string; readFiles: number; answer?: string }
  | { id: string; op: "git"; sub: "status" }
  | { id: string; op: "git"; sub: "diff"; target?: "worktree" | "staged" | "head"; path?: string }
  | { id: string; op: "git"; sub: "log"; path?: string; limit?: number }
  | { id: string; op: "git"; sub: "show"; rev: string; path?: string }
  | { id: string; op: "git_change"; action: "add" | "restore"; paths: string[]; askedBy: string; readFiles: number }
  | { id: string; op: "git_change"; action: "commit"; message: string; askedBy: string; readFiles: number }
  | { id: string; op: "git_change"; action: "branch"; name: string; askedBy: string; readFiles: number }
  | { id: string; op: "exec"; command: string; description?: string; workdir?: string; timeoutSec?: number; askedBy: string; readFiles: number }
  // An older design file (*.design.html) in a shared folder, read whole (read-only) to show it and copy it into the project.
  | { id: string; op: "design_read"; path: string };

export type GitStatusFile = { path: string; /** index column of `git status --porcelain` */ index: string; /** worktree column */ worktree: string };
export type GitStatusResult = { branch: string | null; files: GitStatusFile[]; truncated: boolean };
export type GitTextResult = { text: string; truncated: boolean };
/** What an approved command did. `output` is stdout and stderr together, cut to the start and the end when long. */
export type ExecResult = { command: string; exitCode: number | null; signal: string | null; timedOut: boolean; output: string; truncated: boolean; ms: number; /** Ran without asking (the host lets the AI work freely). */ auto?: boolean };
/** A script from the package.json of a folder shared from this computer, for the Scripts tab. `command` is what runs (npm, pnpm, yarn or bun, by the lock file). */
export type ScriptInfo = { key: string; folder: string; name: string; body: string; command: string };
export type ScriptState = "wait" | "run" | "stopping" | "stopped" | "ok" | "crash";
/** What became of one script. `key` is the shared item's key. `ms` counts from the start to the end, or to now while it runs. */
export type ScriptRun = { key: string; name: string; state: ScriptState; startedAt: number | null; endedAt: number | null; exitCode: number | null; /** A crash the person has not seen yet. */ unseen: boolean; /** Why it could not be started, when that is why it shows as crashed. */ note: string | null };
export type ScriptsInfo = { scripts: ScriptInfo[]; runs: ScriptRun[] };
/** What a host-approved git action did. */
export type GitChangeResult = { command: string; output: string };

export type FolderResponse = { id: string; ok: true; result: unknown } | { id: string; ok: false; code: FolderErrorCode; message: string; /** What the owner wrote with a "no". */ note?: string };

// ---- Connected tools (MCP). Tool servers are the USER's own: each person sets them up in the desktop app's settings
// and they run on that person's computer, with that person's credentials. They are not tied to a project. When that
// person asks the AI something, in any chat, the AI may use their connected tools; when someone else asks, it never
// does (nobody borrows another person's tools). The chat server only relays: the app keeps its own connection to the
// server (/api/mcp-host) and reports which tools exist; the server checks the list again. Once a server is added and
// on, the AI uses its tools without asking each time: the person decided when they added it.

export { MCP_LIMITS } from "./mcp-limits.ts";
export * from "./claude-code.ts";

export type McpToolInfo = { name: string; description: string; inputSchema: Record<string, unknown> };
/** What the host's app reports once a server is running: its name and the tools the host left switched on. */
export type McpServerState = { name: string; tools: McpToolInfo[] };
export type McpState = { servers: McpServerState[] };
/** What a tool returned, as text. `isError` is the tool's own error flag. */
export type McpCallResult = {
  text: string;
  isError: boolean;
  truncated: boolean;
  /** Every https address the tool's text held, as the tool wrote it (before secrets are masked). Used by the server only, never shown. */
  links?: string[];
  /** Real files the tool returned (pictures, audio, binary resources). Only remote servers pass these on; the chat server stores them. */
  files?: McpFile[];
};
/** A file inside a tool result: its name, its type and its bytes as base64. */
export type McpFile = { name: string; mimeType: string; data: string };

// ---- Remote MCP servers: tool servers at an https address, called by the chat server for the person who added them, so
// they work in the web and desktop apps alike. The server holds their sign-in (a header value or OAuth tokens), encrypted
// and write-only: the page only gets this view.

export type McpRemoteAuthInput = { kind: "none" } | { kind: "header"; name: string; value: string } | { kind: "oauth" };
export type McpRemoteStatus = "connecting" | "ready" | "needs_sign_in" | "failed" | "off";
export type McpToolView = { name: string; description: string; enabled: boolean; usable: boolean; note?: string };
export type McpRemoteServer = {
  id: string;
  name: string;
  url: string;
  authKind: "none" | "header" | "oauth";
  /** header: the header's name and the last 4 characters of its value. */
  headerName?: string;
  secretHint?: string;
  enabled: boolean;
  status: McpRemoteStatus;
  /** One plain sentence when status is failed or needs_sign_in. */
  error?: string;
  tools: McpToolView[];
  /** Set for servers Nido knows (Vercel): the AI gets `offered` of the server's `total` tools unless `all` is on. */
  preset?: { name: string; offered: number; total: number; all: boolean };
};
export type McpRemoteList = {
  servers: McpRemoteServer[];
  /** false when this chat server has no public address configured, so OAuth sign-in cannot work. */
  oauthAvailable: boolean;
};

/** One folder or file someone shares in a project. Never the path: only the name the project sees and who shares it. `pending` until the host or an admin approves a member's request. */
export type ProjectShare = { id: string; project_id: string; owner_id: string; name: string; kind: "dir" | "file"; status: "pending" | "active"; created_at: string };
/** One row per person who shares in a project: whether their desktop app is connected, so their items can be read right now. */
export type ProjectShareHost = { project_id: string; owner_id: string; online: boolean; linked_at: string };

/** A short note shared with everyone in a project. `by_ai`: the AI wrote it for `created_by`, who asked. */
export type ProjectNote = {
  id: string;
  project_id: string;
  title: string;
  body: string;
  created_by: string | null;
  by_ai: boolean;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
};
export const NOTE_LIMITS = { titleChars: 120, bodyChars: 8000, perProject: 200 } as const;

// ---- Realtime broadcast events on the private channel `chat:<id>`

/** Full text so far of an assistant message that is still streaming (sent by the server). */
export type StreamEvent = { messageId: string; content: string };
/** Sent by a client while its user types. Broadcasts aren't signed: treat as a hint only. */
export type TypingEvent = { userId: string };

// ---- Commands: what a shell command is likely to do, shown to the host as warnings. Display only: nothing here ever
// approves, blocks or changes a command. A pattern that does not match means nothing; the host reads the command.

export type CommandFlag = { kind: "destructive" | "network" | "privileged" | "secrets" | "shell-pipe" | "background"; label: string };

const FLAGS: { kind: CommandFlag["kind"]; label: string; re: RegExp }[] = [
  { kind: "destructive", label: "Deletes or overwrites files", re: /(^|[\s;&|(])(rm|rmdir|shred|truncate|mv|dd|mkfs[.\w]*|wipefs|diskutil|format|del|rd)\s|(^|\s)>\s*[^\s&|]|git\s+(reset\s+--hard|clean|checkout\s+--|restore|push\s+.*--force|push\s+-f)|chmod\s+-R|chown\s+-R|find\s.*-delete/ },
  { kind: "network", label: "Uses the network or installs packages", re: /(^|[\s;&|(])(curl|wget|ssh|scp|sftp|rsync|nc|ncat|telnet|ftp|brew|apt|apt-get|yum|dnf|pacman|apk|choco|winget|pip3?|pipx|gem|cargo\s+install|go\s+install|docker|podman|kubectl|terraform)\s|(npm|pnpm|yarn|bun)\s+(i|add|install|ci|publish|login|exec|dlx)|npx\s|git\s+(push|pull|fetch|clone|remote)|https?:\/\// },
  { kind: "privileged", label: "Runs with extra privileges", re: /(^|[\s;&|(])(sudo|su|doas|runas|pkexec)(\s|$)/ },
  { kind: "secrets", label: "May read secrets or your environment", re: /(\.env\b|\.ssh|\.aws|\.npmrc|\.netrc|\.git-credentials|id_rsa|id_ed25519|keychain|security\s+find|(^|[\s;&|(])(env|printenv|export)(\s|$)|\$\{?[A-Z_]*(KEY|TOKEN|SECRET|PASSWORD)\b)/i },
  { kind: "shell-pipe", label: "Runs code it downloads or decodes", re: /\|\s*(sh|bash|zsh|python3?|node|perl|ruby)\b|(^|[\s;&|(])(eval|source)\s|base64\s+(-d|--decode)|\$\(\s*(curl|wget)/ },
  { kind: "background", label: "Starts something that keeps running", re: /(^|[\s;])(nohup|disown|setsid|screen|tmux|launchctl|systemctl|crontab|at)\s|&\s*$|&\s*(disown)?\s*;/ },
];

export function classifyCommand(command: string): CommandFlag[] {
  return FLAGS.filter((f) => f.re.test(command)).map(({ kind, label }) => ({ kind, label }));
}

// Commands that never end by themselves: dev servers, watchers, followers. They are not run from chat (the AI's bash tool
// refuses them before asking the host): the host starts them from the Scripts tab, where they stay visible and can be stopped.
// A pattern list, so an odd command can slip through; the time limit still stops those. A pattern that does not match means nothing.
/** What may come before the program: NAME=value settings, and npx / yarn / pnpm exec / bunx. */
const LEAD = String.raw`^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:(?:npx|bunx|yarn|pnpm\s+(?:exec|dlx)|npm\s+exec\s+--)\s+)?`;
const lead = (program: string) => new RegExp(LEAD + program);
const LONG_RUNNING: RegExp[] = [
  // package scripts that are servers by convention
  lead(String.raw`(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|watch|storybook|preview)(?=\s|$)`),
  lead(String.raw`(?:vite(?=\s*$|\s+-|\s+(?:dev|serve|preview)(?:\s|$))|next\s+(?:dev|start)|nuxt\s+(?:dev|preview)|astro\s+(?:dev|preview)|remix\s+dev|ng\s+serve|expo\s+start|react-scripts\s+start|storybook\s+dev|webpack\s+serve|webpack-dev-server|nodemon|ts-node-dev|tsx\s+watch|node\s+--watch|cargo\s+watch|http-server|live-server|serve(?=\s|$)|php\s+-S|flask\s+run|uvicorn|gunicorn|rails\s+(?:s|server)|(?:python3?|py)\s+(?:-m\s+http\.server|\S*manage\.py\s+runserver))(?=\s|$)`),
  // watch mode and following output, wherever they appear
  /(?:^|\s)--watch(?:All)?(?=[\s=]|$)/,
  /(?:^|\s)tsc\s+(?:-w|--watch)(?=\s|$)/,
  /(?:^|\s)tail\s+(?:-\w*[fF]\w*|--follow(?:=\w+)?)(?=\s|$)/,
  /(?:^|\s)docker(?:-|\s+)compose\s+up(?!.*(?:\s-d\b|--detach))/,
  /(?:^|\s)sleep\s+infinity(?=\s|$)/,
];

/** Whether a command (or a step of a chain) keeps running until someone stops it. */
export function keepsRunning(command: string): boolean {
  return command
    .split(/&&|\|\||[;|\n]/)
    .map((step) => step.trim())
    .some((step) => LONG_RUNNING.some((re) => re.test(step)));
}

/**
 * Whether a command is plain enough to be "always allowed": single words made of letters, digits and `_ . / : @ = + , -`,
 * separated by single spaces. Anything that chains, pipes, redirects, quotes, substitutes or expands (`; & | < > ` $ ( ) " ' * ? ~ # ! % ^ \`,
 * line breaks), starts with a `NAME=value` prefix or trips one of the warnings above is refused: it asks every time.
 */
const PLAIN_COMMAND = /^[A-Za-z0-9_./:@=+,-]+( [A-Za-z0-9_./:@=+,-]+)*$/;
export const ALWAYS_ALLOW_MAX_CHARS = 200;
export function alwaysAllowable(command: string): boolean {
  return command.length <= ALWAYS_ALLOW_MAX_CHARS && PLAIN_COMMAND.test(command) && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(command) && classifyCommand(command).length === 0;
}

/** A command the owner chose to always allow, as the page lists it. Never carries a path. */
export type AllowedCommand = { id: string; command: string; folder: string; script: boolean; createdAt: number; lastRunAt: number | null; expiresAt: number };

export * from "./mcp-text.ts";
export * from "./preview-url.ts";
export * from "./genui.ts";
export * from "./supabase.ts";
export * from "./vercel.ts";
export * from "./mcp-presets.ts";
export * from "./design.ts";
export * from "./edit-match.ts";
export * from "./files.ts";
export * from "./panels.ts";
export * from "./panel-check.ts";
export * from "./skills.ts";
export * from "./message-edit.ts";
export * from "./context.ts";
export * from "./merge3.ts";
export * from "./cards.ts";
export * from "./tasks.ts";
