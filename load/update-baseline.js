#!/usr/bin/env node
'use strict';

/**
 * Promote a k6 summary into load/baseline.json. Run against a reviewed
 * staging-like environment and commit the result; do not promote a smoke run
 * without updating the source field.
 *
 * The promoted baseline records the commit, environment, scenario sizes and
 * storage mode so that mock and full-stack baselines stay distinguishable.
 * A summary missing any of those fields is refused.
 */

const fs = require('node:fs');
const path = require('node:path');

const summaryPath = process.argv[2] || 'load/last-run-summary.json';
const baselinePath = process.argv[3] || path.join(__dirname, 'baseline.json');

const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
const meta = summary.meta || {};

const environment = meta.environment;
const commit = meta.commit;
const storageMode = meta.storageMode;
const scenarioSizes = meta.scenarioSizes;

const missing = [];
if (!environment || typeof environment !== 'string') missing.push('meta.environment');
if (!commit || typeof commit !== 'string') missing.push('meta.commit');
if (!storageMode || typeof storageMode !== 'string') missing.push('meta.storageMode');
if (!scenarioSizes || typeof scenarioSizes !== 'object' || Array.isArray(scenarioSizes)) {
  missing.push('meta.scenarioSizes');
}

if (missing.length > 0) {
  console.error(
    `Refusing to promote ${summaryPath}: missing required metadata (${missing.join(', ')}).`,
  );
  console.error(
    'Baselines must record commit, environment, scenario sizes and storage mode so mock and full-stack runs remain distinguishable.',
  );
  process.exit(1);
}

const scenarios = {};

for (const [name, values] of Object.entries(summary.scenarios || {})) {
  scenarios[name] = {
    p95_ms: values.p95_ms,
    p99_ms: values.p99_ms,
    error_rate: values.error_rate,
    success_rate: values.success_rate,
    rps: values.rps,
  };
}

const baseline = {
  version: 1,
  source: process.env.BASELINE_SOURCE || `${environment} k6 run`,
  generatedAt: meta.generatedAt || new Date().toISOString(),
  commit,
  environment,
  storageMode,
  scenarioSizes,
  scenarios,
};

fs.writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
console.log(
  `Wrote ${baselinePath} from ${summaryPath} (${Object.keys(scenarios).length} scenarios, ${environment}, ${storageMode}, commit ${commit}).`,
);