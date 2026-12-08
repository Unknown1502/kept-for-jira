#!/usr/bin/env node
// Fails early with an actionable message when the local Node is too old for the Forge CLI.
// Forge CLI 16.1.0 requires: ^22.23.4 || ^24.22.1 || >=26.12.1
const [major = 0, minor = 0, patch = 0] = process.versions.node.split('.').map(Number);
const v = [major, minor, patch];
const atLeast = (m, n, p) => major === m && (minor > n || (minor === n && patch >= p));
const ok = atLeast(22, 23, 4) || atLeast(24, 22, 1) || major >= 27 || atLeast(26, 12, 1);

if (!ok) {
  console.error(
    `Node ${v.join('.')} is too old for the Forge CLI (needs ^22.23.4, ^24.22.1 or >=26.12.1).\n` +
      'Domain tests, lint and typecheck still run on Node >=22.12; only `forge` commands are blocked.',
  );
  process.exit(1);
}
console.log(`Node ${v.join('.')} satisfies the Forge CLI requirement.`);
