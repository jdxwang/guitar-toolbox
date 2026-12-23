#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

/**
 * Temporarily accepted dev-only advisories.
 * Any other high or critical advisory will fail this check.
 */
const ACCEPTED_DEV_ADVISORIES = new Map([
  [
    'GHSA-rwwr-mcmf-whxp',
    {
      package: 'plist',
      reason:
        'Dev-only electron-builder dependency (not shipped in packaged app); accepted temporarily by owner on 2026-12-23 until electron-builder uses plist >= 5.0.1.',
    },
  ],
]);

function runNpmAuditJson(extraArgs = []) {
  // npm is a .cmd script on Windows, which can only be started through a shell
  const result = spawnSync(['npm', 'audit', '--json', ...extraArgs].join(' '), {
    shell: true,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.error) {
    throw result.error;
  }
  const stdout = (result.stdout || '').trim();
  if (!stdout) {
    throw new Error(`npm audit returned no JSON output: ${result.stderr || ''}`);
  }
  const parsed = JSON.parse(stdout);
  if (parsed.error) {
    throw new Error(`npm audit error: ${parsed.error.summary || JSON.stringify(parsed.error)}`);
  }
  return parsed;
}

function extractRootAdvisories(auditJson) {
  const found = new Map();
  const vulns = auditJson.vulnerabilities || {};
  for (const vuln of Object.values(vulns)) {
    for (const via of vuln.via || []) {
      if (typeof via === 'object' && via !== null && via.url) {
        const match = String(via.url).match(/GHSA-[a-z0-9-]+/i);
        const id = match ? match[0] : String(via.source || via.url);
        if (!found.has(id)) {
          found.set(id, {
            id,
            package: via.name || vuln.name,
            severity: via.severity || vuln.severity,
            title: via.title || '(no title)',
            url: via.url,
          });
        }
      }
    }
  }
  return Array.from(found.values());
}

// 1. Production runtime dependencies must have zero high/critical advisories
const prodAudit = runNpmAuditJson(['--omit=dev']);
const prodHighCrit = extractRootAdvisories(prodAudit).filter(
  (a) => a.severity === 'high' || a.severity === 'critical'
);
if (prodHighCrit.length > 0) {
  console.error('Dependency audit FAILED: high/critical advisories in runtime dependencies:');
  for (const a of prodHighCrit) {
    console.error(`  - [${a.severity}] ${a.package} (${a.id}): ${a.title} (${a.url})`);
  }
  process.exit(1);
}

// 2. Full dependency tree (including devDependencies)
const fullAudit = runNpmAuditJson();
const highCrit = extractRootAdvisories(fullAudit).filter(
  (a) => a.severity === 'high' || a.severity === 'critical'
);

const unaccepted = [];
const accepted = [];

for (const a of highCrit) {
  const exception = ACCEPTED_DEV_ADVISORIES.get(a.id);
  if (exception && exception.package === a.package) {
    accepted.push({ ...a, reason: exception.reason });
  } else {
    unaccepted.push(a);
  }
}

if (unaccepted.length > 0) {
  console.error('Dependency audit FAILED: unaccepted high/critical advisories found:');
  for (const a of unaccepted) {
    console.error(`  - [${a.severity}] ${a.package} (${a.id}): ${a.title} (${a.url})`);
  }
  process.exit(1);
}

console.log('Dependency audit passed (0 runtime high/critical advisories).');
if (accepted.length > 0) {
  console.log('Temporarily accepted dev-only advisories (recheck regularly):');
  for (const a of accepted) {
    console.log(`  - [${a.severity}] ${a.package} (${a.id}): ${a.reason}`);
  }
}
