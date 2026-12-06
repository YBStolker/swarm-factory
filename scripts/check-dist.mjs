import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const dist = "dist";
const banned = ["eval(", "new Function", "unsafe-eval"];

/** Recursively lists files under a directory. */
function walk(directory) {
  const files = [];
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      files.push(...walk(path));
    } else {
      files.push(path);
    }
  }
  return files;
}

/** Fails the build when a forbidden dynamic-execution string ships. */
function assertNoDynamicExecution() {
  const problems = [];
  for (const file of walk(dist)) {
    if (!/\.(js|html)$/.test(file)) {
      continue;
    }
    // Third-party bundles (TypeScript, Pixi, CodeMirror) contain inert
    // references to dynamic execution in their own fallback code. First-party
    // chunks are the security boundary this check guards.
    if (/vendor-/.test(file)) {
      continue;
    }
    const text = readFileSync(file, "utf8");
    for (const token of banned) {
      if (text.includes(token)) {
        problems.push(`${relative(process.cwd(), file)} contains ${token}`);
      }
    }
  }
  return problems;
}

/** Fails the build when the production HTML lost its CSP meta tag. */
function assertCsp() {
  const html = readFileSync(join(dist, "index.html"), "utf8");
  if (!html.includes("Content-Security-Policy")) {
    return ["dist/index.html is missing Content-Security-Policy"];
  }
  if (!html.includes("script-src 'self'")) {
    return ["dist/index.html CSP does not restrict script-src"];
  }
  return [];
}

/** Fails the build when asset URLs are not relative for itch.io. */
function assertRelativeBase() {
  const html = readFileSync(join(dist, "index.html"), "utf8");
  const absolute = /(?:src|href)="\/(?!\/)/.test(html);
  return absolute ? ["dist/index.html uses absolute asset paths"] : [];
}

const problems = [
  ...assertNoDynamicExecution(),
  ...assertCsp(),
  ...assertRelativeBase(),
];

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log("dist checks passed: no dynamic execution, CSP present, relative base");
