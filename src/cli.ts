import { readFileSync } from "node:fs";
import { tokenFile } from "./api.ts";
import { usageText } from "./commands.ts";
import { config } from "./config.ts";
import { leadUsage } from "./lead-commands.ts";
import { upload } from "./upload.ts";

const readStdin = async (): Promise<string> => {
  process.stdin.setEncoding("utf8");
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text;
};

const ask = async (argv: string[], stdin = ""): Promise<string> => {
  const response = await fetch(`http://127.0.0.1:${config.apiPort}/command`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(tokenFile(config.dataDir), "utf8").trim()}` },
    body: JSON.stringify({ argv, stdin, cwd: process.cwd(), thread: process.env.T3CODE_THREAD_ID }),
  }).catch(() => {
    throw new Error("The assistant isn't running.");
  });
  const result = (await response.json()) as { output?: string; error?: string };
  if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status}).`);
  return result.output ?? "";
};

const argv = process.argv.slice(2);
if (!argv.length || argv[0] === "help" || argv[0] === "--help") {
  console.log(process.env.ASSISTANT_LEAD ? leadUsage : usageText(config.upload !== null, config.decisions.uses.includes("guests"), config.decisions.uses.includes("handoff")));
} else if (argv[0] === "upload" && config.upload) {
  try {
    if (process.env.T3CODE_THREAD_ID || process.env.ASSISTANT_LEAD) await ask(["may-upload"]);
    console.log(await upload(config.upload, argv.slice(1), process.cwd()));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
} else {
  try {
    console.log(await ask(argv, argv.includes("-") ? await readStdin() : ""));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    // Claude Code only blocks a tool when its hook exits with 2.
    process.exitCode = argv[0] === "hook" ? 2 : 1;
  }
}
