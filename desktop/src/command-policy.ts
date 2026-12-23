import { classifyCommand, type CommandFlag } from "@mc/shared";
import { lstat, readdir, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { boundTexts, packageScriptOf } from "./folder-allow.ts";
import { isHiddenName } from "./folder-fs.ts";

// Which commands the AI may run without asking when the owner chose "Work freely" (Miguel, 2026-12-23): the command decides, not
// who asked. Plain work runs: looking at files, tests, lint, builds, staging, commits, new branches. What cannot be undone or
// reaches out asks: deleting or overwriting, the network and installs, extra rights, anything outside the folder, secrets, and
// code written inside a command.
//
// It is a list of what is known to be plain, never a list of what is bad: a command is split into its steps the way a shell
// would, and every step must be a known program with arguments that stay inside the folder. Anything the splitter does not fully
// understand (variables, substitution, redirects to files, escapes, subshells) asks. There is no sandbox: a test or a build runs
// the project's code with the owner's rights, and that includes code the AI just wrote. The owner accepts that when they choose it.

export type CommandVerdict = { free: true; kind: "read" | "check" } | { free: false; reason: string };

const ask = (why: string): CommandVerdict => ({ free: false, reason: `Asking because ${why}.` });

const WHY: Record<CommandFlag["kind"], string> = {
  destructive: "it deletes or overwrites files",
  network: "it uses the network or installs packages",
  privileged: "it runs with extra privileges",
  secrets: "it may read secrets or your environment",
  "shell-pipe": "it runs code it downloads or decodes",
  background: "it starts something that keeps running",
};

type Word = { text: string; glob: boolean };

/** The steps of a command, or null when it holds anything that is not plain words, quotes, `&&`, `||`, `;`, `|`, a line break, `2>&1` or `> /dev/null`. */
export function splitCommand(command: string): Word[][] | null {
  const steps: Word[][] = [[]];
  let word = null as Word | null;
  const endWord = () => {
    if (word) steps[steps.length - 1]!.push(word);
    word = null;
  };
  const endStep = () => {
    endWord();
    if (steps[steps.length - 1]!.length) steps.push([]);
  };
  for (let i = 0; i < command.length; ) {
    const c = command[i]!;
    if (!word) {
      const quiet = /^(?:2>&1|(?:[12&]?>)[ \t]?\/dev\/null)(?=[ \t\n;|&]|$)/.exec(command.slice(i, i + 40));
      if (quiet) {
        i += quiet[0].length;
        continue;
      }
    }
    if (c === " " || c === "\t") {
      endWord();
      i++;
    } else if (c === "\n" || c === ";" || c === "|" || c === "&") {
      const two = command.slice(i, i + 2);
      if (c === "&" && two !== "&&") return null; // in the background
      if (two === "|&") return null;
      endStep();
      i += two === "&&" || two === "||" ? 2 : 1;
    } else if (c === "'" || c === '"') {
      const end = command.indexOf(c, i + 1);
      if (end < 0) return null;
      const text = command.slice(i + 1, end);
      if (c === '"' && /[$`\\!]/.test(text)) return null;
      word = { text: (word?.text ?? "") + text, glob: word?.glob ?? false };
      i = end + 1;
    } else if (/[*?[\]]/.test(c)) {
      word = { text: (word?.text ?? "") + c, glob: true };
      i++;
    } else if (/[A-Za-z0-9_./:@=+,%^-]/.test(c) || c.charCodeAt(0) > 0xa0) {
      word = { text: (word?.text ?? "") + c, glob: word?.glob ?? false };
      i++;
    } else return null;
  }
  endStep();
  if (!steps[steps.length - 1]!.length) steps.pop();
  return steps.length ? steps : null;
}

/** Programs that only read, with the options that make them do more. */
const READERS: Record<string, RegExp | null> = {
  pwd: null, ls: null, cat: null, head: null, wc: null, cut: null, tr: null, echo: null, printf: null, true: null, which: null, basename: null, dirname: null, stat: null, du: null, cmp: null, jq: null,
  diff: /^(-[a-zA-Z]*r|--recursive|--to-file|--from-file)/,
  tail: /^(-[a-zA-Z0-9]*[fF]|--follow|--retry)/,
  // -r would read hidden files too (.env); the AI has its own search, which does not
  grep: /^(-[a-zA-Z]*[rR]|--recursive|--dereference-recursive|--directories|-d|-f|--file)/,
  rg: /^(--pre|--hostname-bin|--hidden|-\.|--no-ignore|-u|-f|--file|-L|--follow|--search-zip|-z)/,
  sort: /^(-[a-zA-Z]*[oT]|--output|--compress-program|--temporary-directory|--files0-from)/,
  file: /^(-f|--files-from|-C|--compile|-m|--magic-file)/,
  tree: /^(-o|-l|--fromfile)/,
  find: /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls|L|H|follow|files0-from)/,
};

/** Programs that check, test, format or build the project. They run its code and its configuration. */
const CHECKERS = new Set(["tsc", "vue-tsc", "eslint", "prettier", "vitest", "jest", "mocha", "ava", "biome", "stylelint", "pytest", "ruff", "mypy", "flake8", "black"]);
const SUBS: Record<string, Set<string>> = {
  cargo: new Set(["test", "check", "build", "clippy", "fmt"]),
  go: new Set(["test", "vet", "build", "fmt"]),
};
/** Scripts whose name says that they reach out or throw something away. */
const LOUD_SCRIPT = /(^|[:_.-])(deploy|publish|release|push|upload|clean|reset|wipe|drop|purge|delete|remove|prune|migrate|migration|seed|install|postinstall|prepare|prepublish\w*|uninstall|login|logout|stop|restart)($|[:_.-])/i;

const GIT: Record<string, RegExp | null> = {
  status: null, "rev-parse": null, "ls-files": null, "merge-base": null, describe: null, shortlog: null,
  log: null, diff: null, show: null, blame: null,
  branch: /^(-[a-zA-Z]*[dDmMcCfu]|--delete|--move|--copy|--force|--set-upstream|--unset-upstream|--edit-description)/,
  add: /^(-[a-zA-Z]*[fie]|--force|--interactive|--edit|--pathspec-from-file)/,
  commit: /^(-[a-zA-Z]*[nCcFtS]|--amend|--no-verify|--fixup|--squash|--reuse-message|--reedit-message|--file|--template|--gpg-sign|--pathspec-from-file)/,
  switch: /^(-[a-zA-Z]*[fC]|--force|--force-create|--discard-changes|--orphan)/,
};
/** Options that run a program, write a file or look elsewhere, whichever git command they are on. */
const GIT_LOUD = /^(--ext-diff|--textconv|--output|--no-index|--open-files-in-pager|-O|--exec|--upload-pack|--git-dir|--work-tree)/;

/** Whether a word that could name a file stays inside the folder and off the hidden names. */
async function pathVerdict(root: string, cwd: string, word: Word): Promise<string | null> {
  // `--config=x`, `HEAD:x` and `a=b` can carry a path behind a sign
  for (const piece of new Set([word.text, ...word.text.split(/[=:,]/)])) {
    if (!piece || /^-+$/.test(piece)) continue;
    // an option with its value attached (`-I/etc`, `-f.env`) hides a path from the checks below
    if (/^-[A-Za-z]\S*[/.]/.test(piece) && !/^--/.test(piece)) return "an option hides a path";
    if (piece.startsWith("/") || piece.startsWith("~")) return "it looks outside the shared folder";
    const parts = piece.split("/").filter((p) => p && p !== ".");
    if (parts.includes("..") || parts.some((p) => /^\.\.+$/.test(p))) return "it looks outside the shared folder";
    // a pattern that starts with a dot can match .env and other hidden files
    if (word.glob && parts.some((p) => /^[.[?]/.test(p))) return "its pattern can match hidden files";
    if (parts.some((p, i) => isHiddenName(p, false) || (i < parts.length - 1 && isHiddenName(p, true)))) return "it may read secrets or hidden files";
    if (word.glob && parts.some((p) => /(env|key|pem|secret|token|credential|id_)/i.test(p) && /[*?[]/.test(p))) return "its pattern can match hidden files";
    if (piece.startsWith("-")) continue;
    if (word.glob) {
      // only the last part may be a pattern, in a folder that holds no links: a pattern could pick one that leads out
      if (parts.slice(0, -1).some((p) => /[*?[]/.test(p))) return "its pattern can match files outside the shared folder";
      const dir = join(cwd, ...parts.slice(0, -1));
      const real = await realpath(dir).catch(() => null);
      if (real && real !== root && !real.startsWith(root.endsWith(sep) ? root : root + sep)) return "it looks outside the shared folder";
      if (real && (await readdir(real, { withFileTypes: true }).catch(() => [])).some((e) => e.isSymbolicLink())) return "its pattern can match files outside the shared folder";
      continue;
    }
    // a link in the folder can lead out of it
    try {
      const abs = join(cwd, ...parts);
      await lstat(abs);
      const real = await realpath(abs);
      if (real !== root && !real.startsWith(root.endsWith(sep) ? root : root + sep)) return "it looks outside the shared folder";
    } catch {
      // not a file: a plain word
    }
  }
  return null;
}

/** Whether an option is one of these. Long options may be shortened (`--outp` for `--output`), so a beginning of one counts too. */
function hits(re: RegExp, text: string): boolean {
  if (re.test(text)) return true;
  const long = /^--[A-Za-z][A-Za-z0-9-]*/.exec(text)?.[0];
  return !!long && (re.source.match(/--[a-z][a-z0-9-]+/g) ?? []).some((name) => name.startsWith(long));
}

const WRITES = /^(-o|--out|--output|--outfile|--outdir|--report-file)/i;

async function stepVerdict(root: string, cwd: string, step: Word[]): Promise<CommandVerdict> {
  const [first, ...args] = step;
  let program = first!.text;
  if (first!.glob || !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(program)) return ask("it is not a plain command");
  let rest = args;
  for (const w of args) {
    const why = await pathVerdict(root, cwd, w);
    if (why) return ask(why);
  }
  const loud = (re: RegExp | null) => !!re && rest.some((w) => hits(re, w.text));

  if (Object.hasOwn(READERS, program)) return loud(READERS[program]!) ? ask("one of its options does more than read") : { free: true, kind: "read" };

  if (program === "mkdir" || program === "touch") return rest.some((w) => w.text.startsWith("-") && w.text !== "-p") ? ask("it is not on the list of plain commands") : { free: true, kind: "check" };

  if (program === "git") {
    const sub = rest[0]?.text ?? "";
    rest = rest.slice(1);
    // `git checkout x` can throw away changes to a file named x: only the form that makes a branch is plain
    if (sub === "checkout") return rest.length === 2 && rest[0]!.text === "-b" && !rest[1]!.text.startsWith("-") ? { free: true, kind: "check" } : ask("it can throw away uncommitted work");
    if (!Object.hasOwn(GIT, sub)) return ask(/^(push|pull|fetch|clone|remote|submodule|ls-remote)$/.test(sub) ? "it uses the network" : /^(reset|clean|restore|rm|stash|rebase|revert|merge|cherry-pick)$/.test(sub) ? "it can throw away or rewrite work" : "it is not on the list of plain commands");
    return loud(GIT_LOUD) || loud(GIT[sub]!) ? ask("one of its options does more than the plain command") : { free: true, kind: /^(add|commit|switch|branch)$/.test(sub) ? "check" : "read" };
  }

  if (/^(npm|pnpm|yarn|bun)$/.test(program)) {
    const words = rest.map((w) => w.text);
    const short = `${program} ${words.slice(0, words[0] === "run" ? 2 : 1).join(" ")}`;
    const name = packageScriptOf(short);
    if (!name) return ask("it installs packages or changes the project's setup");
    if (LOUD_SCRIPT.test(name)) return ask(`the script "${name}" may reach out or throw something away`);
    const bound = await boundTexts(cwd, short);
    if (!bound[0]?.startsWith(`${name}: `)) return ask("package.json has no such script");
    const flags = classifyCommand(bound.join("\n"));
    if (flags.length) return ask(`in the script "${name}", ${WHY[flags[0]!.kind]}`);
    return { free: true, kind: "check" };
  }

  if (program === "npx") {
    // only a tool the project already has: npx downloads and runs one it cannot find
    program = rest[0]?.text ?? "";
    rest = rest.slice(1);
    if (!CHECKERS.has(program) || !(await lstat(join(cwd, "node_modules", ".bin", program)).catch(() => null))) return ask("it may download a program and run it");
  }
  if (CHECKERS.has(program)) return loud(WRITES) ? ask("it writes to a file you did not see") : { free: true, kind: "check" };
  if (Object.hasOwn(SUBS, program)) return SUBS[program]!.has(rest[0]?.text ?? "") && !loud(WRITES) && !loud(/^(-exec|-toolexec|--config|-C)/) ? { free: true, kind: "check" } : ask("it is not on the list of plain commands");
  if (/^(rm|rmdir|unlink|shred|truncate|dd)$/.test(program)) return ask("it deletes or overwrites files");
  if (/^(mv|cp|ln|chmod|chown|tee)$/.test(program)) return ask("it moves or changes files in a way that cannot be undone here");
  if (/^(sudo|su|doas)$/.test(program)) return ask(WHY.privileged);
  if (/^(curl|wget|ssh|scp|rsync|nc|gh|brew|apt|apt-get|pip3?|gem|docker)$/.test(program)) return ask(WHY.network);
  if (/^(node|deno|python3?|ruby|perl|php|sh|bash|zsh|osascript|awk|sed|xargs|env|make)$/.test(program)) return ask("it runs code that is not one of the project's scripts");
  return ask("it is not on the list of plain commands");
}

/** Whether a command may run now, in a shared folder (`root`, its real path) from `cwd` inside it. Never throws: anything unexpected asks. */
export async function commandVerdict(root: string, cwd: string, command: string): Promise<CommandVerdict> {
  const flags = classifyCommand(command);
  const flagged = () => ask(flags.length ? WHY[flags[0]!.kind] : "part of it is hidden from the check");
  try {
    if (process.platform === "win32") return ask("commands on Windows are not checked yet"); // another shell, with other rules
    const steps = splitCommand(command);
    if (!steps || steps.length > 12) return flagged();
    // `cd` would move the paths of the steps after it, so it is not on the list
    let kind: "read" | "check" = "read";
    for (const step of steps) {
      const v = await stepVerdict(root, cwd, step);
      if (!v.free) return v;
      if (v.kind === "check") kind = "check";
    }
    return { free: true, kind };
  } catch {
    return flagged();
  }
}
