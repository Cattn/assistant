import { oneLine } from "./lib/text.ts";
import { ago } from "./lib/time.ts";
import type { MachineThreads } from "./t3/machines.ts";
import type { ProjectInfo, ThreadInfo } from "./t3/reader.ts";

export interface ThreadView {
  hide?: string | null;
  showIds?: boolean;
  settledHours?: number;
  cap?: number;
}

export const threadOverview = (threads: ThreadInfo[], projects: ProjectInfo[], view: ThreadView = {}): string => {
  const names = new Map(projects.map((project) => [project.id, project.title]));
  const visible = threads.filter((thread) => thread.threadId !== view.hide && names.has(thread.projectId));
  const open = visible.filter((thread) => !thread.settled && !thread.snoozed);
  const cutoff = Date.now() - (view.settledHours ?? 24) * 3_600_000;
  const line = (thread: ThreadInfo): string => {
    const prs = thread.prs.filter((pr) => pr.state === "open").map((pr) => pr.url);
    return `- ${oneLine(thread.title, 80)} · ${names.get(thread.projectId)}${thread.machine ? ` · on ${oneLine(thread.machine, 40)}` : ""} · ${ago(thread.settled && thread.settledAt ? thread.settledAt : thread.updatedAt)}${thread.state === "failed" ? " · failed" : ""}${prs.length ? ` · ${prs.join(" ")}` : ""}${view.showIds ? ` · ${thread.threadId}` : ""}`;
  };
  const section = (title: string, items: ThreadInfo[], cap: number): string[] => [
    `**${title}** (${items.length})`,
    ...(items.length ? items.slice(0, cap).map(line) : ["- none"]),
    ...(items.length > cap ? [`- and ${items.length - cap} more`] : []),
  ];
  const cap = view.cap ?? 15;
  return [
    ...section("needs you", open.filter((thread) => thread.state === "needs-you"), cap),
    ...section("working", open.filter((thread) => thread.state === "working"), cap),
    ...section("inactive", open.filter((thread) => thread.state !== "needs-you" && thread.state !== "working"), cap),
    ...section("recently settled", visible.filter((thread) => thread.settled && thread.settledAt && Date.parse(thread.settledAt) >= cutoff), 10),
  ].join("\n");
};

export const everywhere = (threads: ThreadInfo[], projects: ProjectInfo[], linked: MachineThreads, view: ThreadView = {}): string => {
  const all = [...threads, ...linked.threads].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const problems = [...new Set(linked.problems)].map((problem) => `- ${oneLine(problem, 200)}`);
  return [threadOverview(all, [...projects, ...linked.projects], { cap: linked.threads.length ? 40 : 15, ...view }), ...(problems.length ? ["**not included**", ...problems] : [])].join("\n");
};
