'use strict';
// ai-crashtest: evals and guardrail tests for AI agents.

const { defineSuite, defineTarget, loadSuite, loadCases, resolveCases } = require('./suite');
const { checks } = require('./checks');
const { packs, injectionPoison, injectionToken } = require('./packs');
const { judges } = require('./judge');
const { Trace, normalizeOutput } = require('./output');
const { runSuite, gradeOutput, loadRun, ConfigError } = require('./runner');
const { compareRuns } = require('./compare');
const { evaluateGate } = require('./gate');
const { doctor } = require('./doctor');
const { calibrate, calibrationGate } = require('./calibrate');
const { sampleCases } = require('./sample');
const { writeLock, checkLock, caseFingerprint } = require('./lock');
const { Cassette } = require('./cassette');
const { findPII } = require('./pii');
const { fingerprintFiles } = require('./util');
const { validate } = require('./schema');
const { runText, compareText, doctorText, calibrateText } = require('./report/text');
const { runMarkdown, compareMarkdown } = require('./report/markdown');
const { htmlReport } = require('./report/html');

module.exports = {
  defineSuite,
  defineTarget,
  loadSuite,
  loadCases,
  resolveCases,
  checks,
  packs,
  injectionPoison,
  injectionToken,
  judges,
  Trace,
  normalizeOutput,
  runSuite,
  gradeOutput,
  loadRun,
  compareRuns,
  evaluateGate,
  doctor,
  calibrate,
  calibrationGate,
  sampleCases,
  writeLock,
  checkLock,
  caseFingerprint,
  Cassette,
  findPII,
  fingerprintFiles,
  validateSchema: validate,
  ConfigError,
  reports: { runText, compareText, doctorText, calibrateText, runMarkdown, compareMarkdown, htmlReport },
};
