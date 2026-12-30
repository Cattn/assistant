import { readFileSync } from "node:fs";
import { tokenFile } from "./api.ts";
import { usageText } from "./commands.ts";
import { config } from "./config.ts";
import { upload } from "./upload.ts";

const readStdin = async (): Promise<string> => {
  process.stdin.setEncoding("utf8");
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text;
};

const argv = process.argv.slice(2);
if (!argv.length || argv[0] === "help" || argv[0] === "--help") {
  console.log(usageText(config.upload !== null));
} else if (argv[0] === "upload" && config.upload) {
  try {
    console.log(await upload(config.upload, argv.slice(1), process.cwd()));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
} else {
  try {
    const response = await fetch(`http://127.0.0.1:${config.apiPort}/command`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(tokenFile(config.dataDir), "utf8").trim()}` },
      body: JSON.stringify({ argv, stdin: argv.includes("-") ? await readStdin() : "", cwd: process.cwd() }),
    }).catch(() => {
      throw new Error("The assistant isn't running.");
    });
    const result = (await response.json()) as { output?: string; error?: string };
    if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status}).`);
    console.log(result.output);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
