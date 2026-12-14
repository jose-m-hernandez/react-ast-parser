'use strict';

// Shared helpers for the characterization tests.
// CLI tests use temporary working directories to keep generated files out of the repo.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const MAIN = path.join(ROOT, 'main.js');
const FIXTURES = path.join(__dirname, 'fixtures');

function fixture(...parts) {
  return path.join(FIXTURES, ...parts);
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
}

function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

// Run `node main.js ...args`, using a fresh temp directory by default.
// env adds to (and overrides) the test's own environment.
function runCli(t, args, cwd, env) {
  if (!cwd) {
    cwd = makeTempDir();
    t.after(() => removeDir(cwd));
  }
  const result = spawnSync(process.execPath, [MAIN, ...args], {
    cwd,
    encoding: 'utf8',
    ...(env && { env: { ...process.env, ...env } }),
  });
  return { ...result, cwd };
}

// Without --quiet the CLI prints the component tree and headings before the
// JSON, so stdout is not pure JSON. The document starts at the first line that
// is exactly "{". (With --json-only --quiet, plain JSON.parse(stdout) works.)
function extractJson(stdout) {
  const start = stdout.startsWith('{\n') ? 0 : stdout.indexOf('\n{\n') + 1;
  if (start === 0 && !stdout.startsWith('{\n')) {
    throw new Error(`no JSON document found in stdout:\n${stdout}`);
  }
  return JSON.parse(stdout.slice(start));
}

// Make machine-specific absolute paths relative to the fixtures directory.
function normalizePaths(data) {
  const relative = (file) => path.relative(FIXTURES, file).split(path.sep).join('/');
  const relativeValues = (object) => object && Object.fromEntries(Object.entries(object).map(([key, value]) => [key, relative(value)]));
  return {
    ...data,
    components: data.components.map((component) => ({
      ...component,
      filePath: relative(component.filePath),
      ...(component.id && { id: relative(component.id) }),
      ...(component.childIds && { childIds: relativeValues(component.childIds) }),
      ...(component.renderTargets && { renderTargets: relativeValues(component.renderTargets) }),
    })),
  };
}

module.exports = { FIXTURES, fixture, runCli, extractJson, normalizePaths };
