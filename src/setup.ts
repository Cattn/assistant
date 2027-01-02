import { existsSync } from "node:fs";
import type { Config } from "./config.ts";
import { exec } from "./lib/exec.ts";

export interface SetupReport {
  missing: string[];
  warnings: string[];
}

const runs = (command: string): Promise<boolean> => exec(command, ["--version"], { timeoutMs: 15_000 }).then(() => true, () => false);

export const checkSetup = async (config: Pick<Config, "t3Home" | "guest" | "upload" | "uploadUnfinished"> & Partial<Pick<Config, "decisions">>, works: (command: string) => Promise<boolean> = runs): Promise<SetupReport> => {
  const [git, gh] = await Promise.all([works("git"), works("gh")]);
  const missing = [
    git ? "" : "Git isn't installed or isn't on PATH. Get it from https://git-scm.com, then start this again.",
    existsSync(config.t3Home) ? "" : `No T3 Code data in ${config.t3Home}. Install T3 Code and open it once, or set T3CODE_HOME in .env if it's somewhere else.`,
  ];
  const warnings = [
    gh ? "" : "The GitHub CLI (gh) isn't installed or isn't on PATH, so recent PRs and pushed commits won't show. Get it from https://cli.github.com and run gh auth login.",
    existsSync(config.guest.claudeHome) ? "" : `No Claude sign-in folder at ${config.guest.claudeHome}, so the guest agent can't answer. Sign in with Claude Code, or set GUEST_CLAUDE_HOME in .env.`,
    config.uploadUnfinished ? "Upload is off. It needs UPLOAD_HOST, UPLOAD_DIR and UPLOAD_URL all set in .env." : "",
    config.decisions?.problem ?? "",
  ];
  return { missing: missing.filter(Boolean), warnings: warnings.filter(Boolean) };
};
