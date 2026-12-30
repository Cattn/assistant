import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { uploadTarget } from "../src/config.ts";
import { upload, uploadName } from "../src/upload.ts";
import { tempDir } from "./helpers.ts";

test("upload: names stay safe for the shell and the link", () => {
  assert.equal(uploadName("my holiday video.mp4"), "my-holiday-video.mp4");
  for (const bad of ["", ".env", "../x.mp4", "a/b.mp4", "a'b.mp4", "$(id).mp4", "a;b", "-rf"]) assert.throws(() => uploadName(bad), bad);
});

test("upload: stops before connecting when something's missing", async () => {
  const folder = tempDir();
  writeFileSync(join(folder, "a.mp4"), "x");
  const target = { host: "nowhere.invalid", dir: "/x", url: "https://example.com" };
  for (const dir of ["~/files", "files", "/a'b"]) await assert.rejects(upload({ ...target, dir }, ["a.mp4"], folder), /full path/);
  await assert.rejects(upload(target, [], folder), /one file/);
  await assert.rejects(upload(target, ["b.mp4"], folder), /isn't a file/);
  await assert.rejects(upload(target, ["a.mp4", "--name", "../a.mp4"], folder), /doesn't work/);
});

test("upload: off unless all three settings are there", () => {
  assert.equal(uploadTarget(undefined, undefined, undefined), null);
  assert.equal(uploadTarget("host", undefined, "https://example.com"), null);
  assert.deepEqual(uploadTarget("host", "/srv/files/", "https://example.com/files/"), { host: "host", dir: "/srv/files", url: "https://example.com/files" });
});
