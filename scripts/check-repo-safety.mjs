#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ALLOWED_PDF_PREFIX = 'tests/fixtures/';
const FORBIDDEN_FILENAMES = new Set(['library.json', 'lock.json', 'recovery.json']);
const FORBIDDEN_EXTENSIONS = new Set(['.jsonl', '.pem', '.key', '.p12', '.pfx']);

const SECRET_PATTERNS = [
  { name: 'Private key header', regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: 'AWS access key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'GitHub token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/ },
  { name: 'GitHub fine-grained PAT', regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/ },
  { name: 'Slack token', regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { name: 'Personal macOS home path', regex: /\/Users\/[A-Za-z0-9._-]+\// },
  { name: 'Personal Windows home path', regex: /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\/ },
];

function getTrackedFiles() {
  const out = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' });
  return out.split('\0').filter(Boolean);
}

function isBinary(buffer) {
  const limit = Math.min(buffer.length, 8000);
  for (let i = 0; i < limit; i += 1) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

const tracked = getTrackedFiles();
const violations = [];

for (const relPath of tracked) {
  const lower = relPath.toLowerCase();
  const base = path.basename(relPath);
  const ext = path.extname(lower);

  if (ext === '.pdf' && !relPath.startsWith(ALLOWED_PDF_PREFIX)) {
    violations.push(`Disallowed PDF outside ${ALLOWED_PDF_PREFIX}: ${relPath}`);
    continue;
  }

  if (FORBIDDEN_FILENAMES.has(base) || FORBIDDEN_EXTENSIONS.has(ext)) {
    violations.push(`Disallowed private/library file tracked in Git: ${relPath}`);
    continue;
  }

  if (base === '.env' || (base.startsWith('.env.') && base !== '.env.example')) {
    violations.push(`Disallowed environment file tracked in Git: ${relPath}`);
    continue;
  }

  // Skip scanning this script itself for regex patterns and lockfile
  if (relPath === 'scripts/check-repo-safety.mjs' || relPath === 'package-lock.json') {
    continue;
  }

  if (!fs.existsSync(relPath)) continue;
  const buf = fs.readFileSync(relPath);
  if (isBinary(buf)) continue;

  const text = buf.toString('utf8');
  for (const { name, regex } of SECRET_PATTERNS) {
    if (regex.test(text)) {
      violations.push(`Potential secret or personal path (${name}) in ${relPath}`);
    }
  }
}

if (violations.length > 0) {
  console.error('Repository safety check FAILED:');
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log(`Repository safety check passed (${tracked.length} tracked files scanned).`);
