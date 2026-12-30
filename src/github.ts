import { exec } from "./lib/exec.ts";
import { oneLine } from "./lib/text.ts";
import { ago } from "./lib/time.ts";
import type { ProjectInfo } from "./t3/reader.ts";

export interface Commit {
  repo: string;
  sha: string;
  subject: string;
  at: string;
  local: boolean;
}

export interface PullRequest {
  repo: string;
  number: number;
  title: string;
  state: string;
  url: string;
  at: string;
}

const since = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

const gh = async <T>(args: string[]): Promise<T> => JSON.parse((await exec("gh", args, { timeoutMs: 20_000 })) || "[]") as T;

const visibility = (publicOnly: boolean): string[] => (publicOnly ? ["--visibility", "public"] : []);

export const pullRequests = async (days: number, publicOnly = false): Promise<PullRequest[]> => {
  const rows = await gh<{ repository: { nameWithOwner: string }; number: number; title: string; state: string; url: string; updatedAt: string }[]>([
    "search", "prs", "--author", "@me", "--updated", `>=${since(days).slice(0, 10)}`, "--sort", "updated", "--limit", "30",
    "--json", "repository,number,title,state,url,updatedAt", ...visibility(publicOnly),
  ]);
  return rows.map((row) => ({ repo: row.repository.nameWithOwner, number: row.number, title: row.title, state: row.state, url: row.url, at: row.updatedAt }));
};

export const pushedCommits = async (days: number, publicOnly = false): Promise<Commit[]> => {
  const rows = await gh<{ repository: { fullName: string }; sha: string; commit: { message: string; author: { date: string } } }[]>([
    "search", "commits", "--author", "@me", "--author-date", `>=${since(days).slice(0, 10)}`, "--sort", "author-date", "--limit", "50",
    "--json", "repository,sha,commit", ...visibility(publicOnly),
  ]);
  return rows.map((row) => ({ repo: row.repository.fullName, sha: row.sha, subject: row.commit.message.split("\n")[0]!, at: row.commit.author.date, local: false }));
};

const localCommits = async (projects: ProjectInfo[], days: number): Promise<Commit[]> => {
  const results = await Promise.all(projects.map(async (project) => {
    try {
      const email = (await exec("git", ["-C", project.root, "config", "user.email"], { timeoutMs: 5_000 })).trim();
      const output = await exec("git", ["-C", project.root, "log", "--branches", "--not", "--remotes", `--since=${since(days)}`, `--author=${email}`, "--format=%H%x09%aI%x09%s", "-n", "30"], { timeoutMs: 10_000 });
      return output.trim().split("\n").filter(Boolean).map((line): Commit => {
        const [sha = "", at = "", ...subject] = line.split("\t");
        return { repo: project.title, sha, subject: subject.join("\t"), at, local: true };
      });
    } catch {
      return [];
    }
  }));
  return results.flat();
};

export const activity = async (projects: ProjectInfo[], days: number, publicOnly = false): Promise<string> => {
  const failures: string[] = [];
  const attempt = async <T>(name: string, work: Promise<T[]>): Promise<T[]> => work.catch((error: Error) => {
    failures.push(`${name} unavailable: ${oneLine(error.message, 120)}`);
    return [];
  });
  const [prs, pushed, unpushed] = await Promise.all([
    attempt("prs", pullRequests(days, publicOnly)),
    attempt("pushed commits", pushedCommits(days, publicOnly)),
    publicOnly ? [] : attempt("local commits", localCommits(projects, days)),
  ]);
  const seen = new Set<string>();
  const commits = [...unpushed, ...pushed].filter((commit) => !seen.has(commit.sha) && seen.add(commit.sha)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return [
    `prs, last ${days}d:`,
    ...(prs.length ? prs.map((pr) => `- ${pr.state} ${pr.repo}#${pr.number} ${oneLine(pr.title, 100)} (${ago(pr.at)}) ${pr.url}`) : ["- none"]),
    `commits, last ${days}d:`,
    ...(commits.length ? commits.map((commit) => `- ${commit.repo} ${commit.sha.slice(0, 7)} ${oneLine(commit.subject, 100)} (${ago(commit.at)}${commit.local ? ", not pushed" : ""})`) : ["- none"]),
    ...failures,
  ].join("\n");
};

const publicCache = new Map<string, { value: boolean; at: number }>();

export const isPublicProject = async (project: ProjectInfo): Promise<boolean> => {
  const cached = publicCache.get(project.id);
  if (cached && Date.now() - cached.at < 3_600_000) return cached.value;
  let value = false;
  try {
    const output = await exec("gh", ["repo", "view", "--json", "visibility", "--jq", ".visibility"], { cwd: project.root, timeoutMs: 10_000 });
    value = output.trim() === "PUBLIC";
  } catch {}
  publicCache.set(project.id, { value, at: Date.now() });
  return value;
};
