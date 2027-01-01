import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { repoRoot } from "./config.ts";
import { exec } from "./lib/exec.ts";
import { oneLine } from "./lib/text.ts";
import { localDate } from "./lib/time.ts";

const template = join(repoRoot, "home-template");
const allowedTop = new Set([".git", ".gitignore", ".claude", ".codex", "AGENTS.md", "OWNER.md", "CLAUDE.md", "asst.mjs", "memory", "journal", "watchers", "inbox", "outbox", "scratch"]);
const budgets: [RegExp, number][] = [
  [/^memory\/goals\.md$/, 60],
  [/^memory\/preferences\.md$/, 60],
  [/^memory\/projects\/[a-z0-9-]+\.md$/, 80],
  [/^memory\/topics\/[a-z0-9-]+\.md$/, 80],
];
const maxFiles = 40;
const maxLine = 400;
const staleDays = 60;
const day = 86_400_000;

const walk = (directory: string): string[] =>
  existsSync(directory)
    ? readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const path = join(directory, entry.name);
        return entry.isDirectory() ? walk(path) : [path];
      })
    : [];

const render = (file: string, values: Record<string, string>): string => readFileSync(join(template, file), "utf8")
  .replace(/^\{\{if (\w+)\}\}(.*\r?\n)/gm, (_match, key: string, line: string) => (values[key] ? line : ""))
  .replace(/\{\{(\w+)\}\}/g, (_match, key: string) => values[key] ?? "");

const cliUrl = pathToFileURL(join(repoRoot, "src", "cli.ts")).href;

export const scaffoldLeads = (folder: string, values: Record<string, string>): void => {
  for (const name of ["notes", "scratch", "outbox", ".claude"]) mkdirSync(join(folder, name), { recursive: true });
  const command = join(folder, "asst.mjs");
  writeFileSync(join(folder, "AGENTS.md"), render("leads/AGENTS.md", values));
  writeFileSync(join(folder, "CLAUDE.md"), "@AGENTS.md\n");
  writeFileSync(command, `process.env.ASSISTANT_LEAD = "1";\nawait import(${JSON.stringify(cliUrl)});\n`);
  const hook = { type: "command", command: `node "${command.replaceAll("\\", "/")}" hook -`, timeout: 30 };
  writeFileSync(join(folder, ".claude", "settings.json"), `${JSON.stringify({ hooks: { PreToolUse: [{ matcher: "mcp__t3-code__.*", hooks: [hook] }] } }, null, 2)}\n`);
};

export const pruneFolders = (home: string, now = Date.now()): void => {
  for (const [folder, days] of [["inbox", 30], ["outbox", 14], ["scratch", 14]] as const) {
    for (const path of walk(join(home, folder))) if (now - statSync(path).mtimeMs > days * day) rmSync(path, { force: true });
  }
};

export class Memory {
  readonly home: string;

  private readonly watcherCommands: () => string[];

  constructor(home: string, watcherCommands: () => string[] = () => []) {
    this.home = home;
    this.watcherCommands = watcherCommands;
  }

  async scaffold(values: Record<string, string>): Promise<void> {
    for (const folder of ["memory/projects", "memory/topics", "watchers", "journal", "inbox", "outbox", "scratch"]) mkdirSync(join(this.home, folder), { recursive: true });
    cpSync(join(template, "memory"), join(this.home, "memory"), { recursive: true, force: false });
    cpSync(join(template, "OWNER.md"), join(this.home, "OWNER.md"), { force: false });
    writeFileSync(join(this.home, "AGENTS.md"), render("AGENTS.md", values));
    writeFileSync(join(this.home, "CLAUDE.md"), "@AGENTS.md\n@OWNER.md\n");
    writeFileSync(join(this.home, ".gitignore"), "inbox/\noutbox/\nscratch/\nwatchers/.state/\n");
    writeFileSync(join(this.home, "asst.mjs"), `import ${JSON.stringify(cliUrl)};\n`);
    if (!existsSync(join(this.home, ".git"))) await this.git("init", "-q");
  }

  lint(now = Date.now()): string[] {
    const issues: string[] = [];
    for (const name of readdirSync(this.home)) {
      if (!allowedTop.has(name)) issues.push(`${name} doesn't belong at the top level. move it to scratch/ or a memory file`);
    }
    const files = walk(join(this.home, "memory")).map((path) => ({ path, name: relative(this.home, path).replaceAll("\\", "/") }));
    if (files.length > maxFiles) issues.push(`memory/ has ${files.length} files, the cap is ${maxFiles}. merge or delete some`);
    for (const { path, name } of files) {
      const budget = budgets.find(([pattern]) => pattern.test(name))?.[1];
      if (!budget) {
        issues.push(`${name} isn't an allowed memory file. use goals.md, preferences.md, projects/<name>.md or topics/<name>.md`);
        continue;
      }
      const lines = readFileSync(path, "utf8").trimEnd().split(/\r?\n/);
      if (lines.length > budget) issues.push(`${name} is ${lines.length} lines, the cap is ${budget}. cut what's old or done`);
      if (lines.some((line) => line.length > maxLine)) issues.push(`${name} has a line over ${maxLine} characters. tighten it`);
      if (name.startsWith("memory/projects/") && now - statSync(path).mtimeMs > staleDays * day) issues.push(`${name} hasn't changed in ${staleDays} days. delete it if the project is over`);
    }
    const commands = this.watcherCommands().join("\n");
    for (const entry of readdirSync(join(this.home, "watchers"), { withFileTypes: true })) {
      if (entry.name !== ".state" && !commands.includes(entry.name)) issues.push(`watchers/${entry.name} isn't used by any watcher. delete it`);
    }
    return issues;
  }

  journal(text: string): void {
    const now = new Date();
    const file = join(this.home, "journal", `${localDate(now.getTime())}.md`);
    const time = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    if (!existsSync(file)) writeFileSync(file, `# ${localDate(now.getTime())}\n\n`);
    appendFileSync(file, `- ${time}: ${oneLine(text, 300)}\n`);
  }

  async commit(): Promise<void> {
    await this.git("add", "-A", "--", "memory", "journal", "watchers", "AGENTS.md", "CLAUDE.md", ".gitignore", "asst.mjs", ...(existsSync(join(this.home, "OWNER.md")) ? ["OWNER.md"] : []));
    const changed = await this.git("diff", "--cached", "--name-only");
    if (!changed.trim()) return;
    const names = changed.trim().split("\n");
    await this.git("commit", "-q", "-m", `update ${names.slice(0, 3).map((name) => basename(name)).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`);
  }

  prune(now = Date.now()): void {
    pruneFolders(this.home, now);
  }

  private ownerRules(): string[] {
    const owner = join(this.home, "OWNER.md");
    return existsSync(owner) ? [`<owner_rules file="OWNER.md">\n${readFileSync(owner, "utf8").trim()}\n</owner_rules>`] : [];
  }

  shared(): string {
    const preferences = join(this.home, "memory", "preferences.md");
    return [...this.ownerRules(), ...(existsSync(preferences) ? [`<memory file="memory/preferences.md">\n${readFileSync(preferences, "utf8").trim()}\n</memory>`] : [])].join("\n\n");
  }

  context(): string {
    const read = (name: string): string => readFileSync(join(this.home, "memory", name), "utf8").trim();
    const list = (folder: string): string[] => walk(join(this.home, "memory", folder)).map((path) => relative(this.home, path).replaceAll("\\", "/"));
    const journals = walk(join(this.home, "journal")).sort().slice(-2);
    return [
      ...this.ownerRules(),
      `<memory file="memory/goals.md">\n${read("goals.md")}\n</memory>`,
      `<memory file="memory/preferences.md">\n${read("preferences.md")}\n</memory>`,
      `other memory files: ${[...list("projects"), ...list("topics")].join(", ") || "none yet"}`,
      ...journals.map((path) => `<journal file="journal/${basename(path)}">\n${readFileSync(path, "utf8").trim().split("\n").slice(-40).join("\n")}\n</journal>`),
    ].join("\n\n");
  }

  private git(...args: string[]): Promise<string> {
    return exec("git", ["-c", "user.name=assistant", "-c", "user.email=assistant@localhost", "-c", "commit.gpgsign=false", "-c", "core.safecrlf=false", ...args], { cwd: this.home });
  }
}
