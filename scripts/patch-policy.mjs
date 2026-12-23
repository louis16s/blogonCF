import { isDeepStrictEqual } from "node:util";

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

// Exact pins only. Changes to ranges, prereleases or the dependency set need review.
export function patchNames(base, head) {
  const expected = structuredClone(base);
  const names = [];
  for (const section of ["dependencies", "devDependencies"]) {
    for (const [name, from] of Object.entries(base[section] ?? {})) {
      const to = head[section]?.[name];
      if (from === to) continue;
      if (typeof from !== "string" || typeof to !== "string") return [];
      const a = stable.exec(from);
      const b = stable.exec(to);
      if (!a || !b || a[1] !== b[1] || a[2] !== b[2] || BigInt(b[3]) <= BigInt(a[3])) return [];
      expected[section][name] = to;
      names.push(name);
    }
  }
  return isDeepStrictEqual(expected, head) ? names : [];
}

export function eligible(run, pr, repo, base) {
  return run.path === ".github/workflows/ci.yml" && run.event === "pull_request"
    && run.conclusion === "success" && run.head_repository?.full_name === repo
    && run.pull_requests?.length === 1 && run.pull_requests[0].number === pr.number
    && run.pull_requests[0].base.sha === base && run.pull_requests[0].head.sha === run.head_sha
    && pr.user.login === "dependabot[bot]" && pr.state === "open" && pr.draft === false
    && pr.base.repo.full_name === repo && pr.base.ref === "main" && pr.base.sha === base
    && pr.head.repo?.full_name === repo && pr.head.ref === run.head_branch
    && pr.head.ref.startsWith("dependabot/npm_and_yarn/") && pr.head.sha === run.head_sha
    && pr.commits === 1 && pr.changed_files === 2;
}

export function verifiedPatch(commit, base, head) {
  return commit.sha === head && commit.parents.length === 1 && commit.parents[0].sha === base
    && commit.author?.login === "dependabot[bot]" && commit.commit.verification?.verified === true
    && commit.files?.length === 2 && commit.files.every(file => file.status === "modified")
    && ["package.json", "pnpm-lock.yaml"].every(path => commit.files.some(f => f.filename === path));
}

// Inspect only the package keys of the frozen pnpm v9 lock. Unknown formats,
// new package families and new prereleases stay with a reviewer.
function packageKeys(lock) {
  if (!lock.startsWith("lockfileVersion: '9.0'\n")) return null;
  const section = lock.split("\npackages:\n")[1]?.split("\nsnapshots:\n");
  if (section?.length !== 2) return null;
  const keys = new Set();
  for (const line of section[0].split("\n")) {
    if (line === "ignoredOptionalDependencies:") break;
    if (!line.trim() || line.startsWith("    ")) continue;
    const match = /^  '?([^' ]+@[^' ]+)'?:$/.exec(line);
    if (!match) return null;
    keys.add(match[1]);
  }
  return keys.size ? keys : null;
}

export function patchLock(before, after) {
  const oldKeys = packageKeys(before);
  const newKeys = packageKeys(after);
  if (!oldKeys || !newKeys) return false;
  for (const key of newKeys) {
    if (oldKeys.has(key)) continue;
    const prefix = key.slice(0, key.lastIndexOf("@") + 1);
    const version = stable.exec(key.slice(prefix.length));
    if (!version) return false;
    const family = prefix + version[1] + "." + version[2] + ".";
    if (![...oldKeys].some(previous => previous.startsWith(family) &&
        /^\d+$/.test(previous.slice(family.length)) && BigInt(previous.slice(family.length)) < BigInt(version[3]))) return false;
  }
  return true;
}

export function completeCI(jobs) {
  const verify = jobs.find(job => job.name === "verify");
  return verify?.conclusion === "success" && Boolean(verify.steps?.length) &&
    verify.steps.every(step => step.conclusion === "success") &&
    ["pnpm run audit:ci", "pnpm run typecheck", "pnpm run lint", "pnpm run build",
      "node --test tests/*.test.mjs", "pnpm wrangler d1 migrations apply", "pnpm wrangler d1 execute",
      "pnpm run test:e2e"].every(command => verify.steps.some(step => step.name.startsWith("Run " + command)));
}
