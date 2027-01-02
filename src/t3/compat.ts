import { existsSync } from "node:fs";
import { errorText } from "../lib/log.ts";
import { cliPath } from "./control.ts";
import type { T3Reader } from "./reader.ts";

export const testedVersion = "0.1.19-nightly.20270101.7146";

export const t3Warnings = (t3Home: string, reader: Pick<T3Reader, "file" | "version" | "missingColumns">): string[] => {
  const warnings: string[] = [];
  const cli = cliPath(t3Home);
  if (!existsSync(cli)) warnings.push(`T3 Code's command isn't at ${cli}, so messages can't be delivered. ${process.platform === "win32" ? "Open the T3 Code desktop app once, it writes that file." : "Open the T3 Code desktop app once, or put t3 on PATH."}`);
  try {
    const version = reader.version();
    if (version && version !== testedVersion) warnings.push(`T3 Code is ${version}, but this bot was tested with ${testedVersion}. If something breaks, look at src/t3 first.`);
    if (!existsSync(reader.file)) warnings.push(`T3 Code has no database at ${reader.file} yet. Open T3 Code once.`);
    else {
      const missing = reader.missingColumns();
      if (missing.length) warnings.push(`T3 Code changed its database layout, src/t3/reader.ts needs updating. Missing: ${missing.join(", ")}`);
    }
  } catch (error) {
    warnings.push(`Couldn't check T3 Code: ${errorText(error)}`);
  }
  return warnings;
};
