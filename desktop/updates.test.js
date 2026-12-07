"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), cp = require("node:child_process");
const { promisify } = require("node:util"), exec = promisify(cp.execFile);
test("native app update checker handles version ordering, incomplete releases, network failures and cancellation", { skip: process.platform !== "win32" }, async t => {
  const verification = path.join(__dirname, "..", "verification");
  await fs.mkdir(verification, { recursive: true });
  const directory = await fs.mkdtemp(path.join(verification, "update-tests-"));
  const executable = path.join(directory, "UpdateCheckerTests.exe");
  const compiler = path.join(process.env.WINDIR, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  await exec(compiler, ["/nologo", "/target:exe", "/reference:System.Net.Http.dll", "/reference:System.Runtime.Serialization.dll",
    "/out:" + executable, ...["AppVersion.cs", "UpdateChecker.cs", "UpdateCheckerTests.cs"].map(f => path.join(__dirname, f))],
  { windowsHide: true });
  const result = await exec(executable, [], { windowsHide: true, timeout: 15000 });
  assert.match(result.stdout, /Update checks passed: \d+/);
  t.diagnostic(result.stdout.trim());
});
