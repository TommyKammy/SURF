// Run every repository check and fail together at the end.
// Usage: node checks/run.mjs
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
if (process.argv.length > 2) {
  console.error("使い方: node checks/run.mjs");
  process.exit(2);
}
const root = resolve(join(here, ".."));
const names = ["deps", "static", "secrets", "samples"];

function runCheck(name) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [join(here, `${name}.mjs`)], {
      cwd: root, env: process.env, stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
    let settled = false;
    const settle = (status) => {
      if (settled) return;
      settled = true;
      resolveRun({
        name, status,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      });
    };
    child.once("error", () => settle(null));
    child.once("close", (code) => settle(code));
  });
}

const results = await Promise.all(names.map(runCheck));
const failed = [];
for (const result of results) {
  if (result.stdout.length) process.stdout.write(result.stdout);
  if (result.stderr.length) process.stderr.write(result.stderr);
  if (result.status !== 0) failed.push(result.name);
}
if (failed.length) process.exitCode = 1;
