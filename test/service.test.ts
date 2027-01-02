import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "../src/config.ts";
import { cliPath } from "../src/t3/control.ts";
import { lastingPath, pickNode, unitName, unitText } from "../scripts/systemd.ts";
import { tempDir } from "./helpers.ts";

const linuxOnly = { skip: process.platform !== "linux" };

test("the unit survives odd paths and stops on setup mistakes", linuxOnly, () => {
  const text = unitText({ repo: "/home/sam/my $bot 100%", node: "/usr/bin/node", path: "/usr/bin:/opt/a b" });
  assert.match(text, /^WorkingDirectory=\/home\/sam\/my \$bot 100%%$/m);
  assert.match(text, /^ExecStart="\/usr\/bin\/node" "\/home\/sam\/my \$\$bot 100%%\/src\/main\.ts"$/m);
  assert.match(text, /^Environment="PATH=\/usr\/bin:\/opt\/a b"$/m);
  assert.match(text, /^RestartPreventExitStatus=2$/m);
  assert.throws(() => unitText({ repo: "/a\nExecStart=/bad", node: "/usr/bin/node", path: "" }), /line break/);
});

test("the unit doesn't point at paths that go away", linuxOnly, () => {
  assert.equal(lastingPath("/repo/node_modules/.bin:/nix/store/abc-node/bin:/run/current-system/sw/bin:relative:/usr/bin:/usr/bin"), "/run/current-system/sw/bin:/usr/bin");
  const profile = tempDir();
  symlinkSync(process.execPath, join(profile, "node"));
  assert.equal(pickNode(process.execPath, profile), join(profile, "node"));
  assert.equal(pickNode(process.execPath, tempDir()), process.execPath);
});

test("t3 comes from the running version, then its home, then PATH", linuxOnly, () => {
  const [home, bin] = [tempDir(), tempDir()];
  writeFileSync(join(bin, "t3"), "#!/bin/sh\n", { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = bin;
  try {
    assert.equal(cliPath(home), join(bin, "t3"));
    mkdirSync(join(home, "bin"));
    writeFileSync(join(home, "bin", "t3"), "");
    assert.equal(cliPath(home), join(home, "bin", "t3"));
    mkdirSync(join(home, "userdata"));
    writeFileSync(join(home, "userdata", "server-runtime.json"), JSON.stringify({ serverVersion: "0.2.0-nightly.1" }));
    assert.equal(cliPath(home), join(home, "bin", "t3"));
    const installed = join(home, "runtime", "versions", "0.2.0-nightly.1");
    mkdirSync(installed, { recursive: true });
    writeFileSync(join(installed, "t3"), "");
    assert.equal(cliPath(home), join(installed, "t3"));
  } finally {
    process.env.PATH = path;
  }
});

test("the linux service is installed and removed through systemd", linuxOnly, () => {
  const [bin, home] = [tempDir(), tempDir()];
  const calls = join(home, "calls");
  writeFileSync(join(bin, "systemctl"), `#!/bin/sh
echo "$*" >> "${calls}"
case "$*" in *show*) printf 'LoadState=loaded\\nActiveState=active\\nSubState=running\\nMainPID=42\\nUnitFileState=enabled\\n';; esac
`);
  writeFileSync(join(bin, "loginctl"), "#!/bin/sh\necho no\n");
  for (const name of ["systemctl", "loginctl"]) chmodSync(join(bin, name), 0o755);
  const run = (action: string) => spawnSync(process.execPath, [join(repoRoot, "scripts", "service.ts"), action], {
    encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_CONFIG_HOME: home, DATA_DIR: home },
  });
  const unit = join(home, "systemd", "user", unitName);
  const installed = run("install");
  assert.equal(installed.status, 0, installed.stderr);
  assert.match(installed.stdout, /enable-linger[\s\S]*starts by itself[\s\S]*running \(pid 42\)/);
  assert.ok(readFileSync(unit, "utf8").includes(join(repoRoot, "src", "main.ts")));
  assert.match(readFileSync(calls, "utf8"), /daemon-reload\n--user enable .*\n--user restart /);
  assert.equal(run("uninstall").status, 0);
  assert.ok(!existsSync(unit));
  assert.match(readFileSync(calls, "utf8"), /disable --now/);
  assert.equal(run("nonsense").status, 1);
});
