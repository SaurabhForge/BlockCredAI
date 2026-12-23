import assert from "node:assert/strict";
import test from "node:test";
import { detectClaimContradiction, evaluateFraudRisk, extractManualClaimEmployers, parseResumeEntities } from "./resume";

test("parseResumeEntities extracts Role - Company headers, name, and M.Sc without false B.E.", () => {
  const sample = [
    "Rahul Verma",
    "rahul@example.com | Bangalore",
    "EXPERIENCE",
    "Senior Data Scientist - Amazon India",
    "March 2021 - Present",
    "Data Analyst - Flipkart",
    "August 2019 - February 2021",
    "EDUCATION",
    "M.Sc Statistics - Delhi University, 2019",
  ].join("\n");

  const profile = parseResumeEntities(sample);
  assert.equal(profile.candidateName, "Rahul Verma");
  assert.deepEqual(profile.detectedEmployers.sort(), ["amazon", "flipkart"]);
  assert.equal(profile.detectedEducation, "M.Sc. / Master of Science");

  const mbaSample = "Mike Anderson\nMBA - Unaccredited Online University, 2009\nSecurity clearance cannot be verified externally.";
  const mbaProfile = parseResumeEntities(mbaSample);
  assert.equal(mbaProfile.detectedEducation, "MBA");
  assert.notEqual(mbaProfile.primaryRole, "Undergraduate / Student");
});

test("parseResumeEntities ignores non-company words like age and data, and social URLs", () => {
  const profile = parseResumeEntities("CTO at age 18 with 20 years experience\nWorked with data team at startup");
  assert.deepEqual(profile.detectedEmployers, []);

  const headerProfile = parseResumeEntities(
    "John Smith\njohn.smith@email.com | linkedin.com/in/johnsmith | github.com/johnsmith\nSoftware Engineer - Google LLC"
  );
  assert.deepEqual(headerProfile.detectedEmployers, ["google"]);
});

test("evaluateFraudRisk never returns NaN when on-chain records exist and totalClaims is 0", () => {
  const res = evaluateFraudRisk({
    hasOnChainRecords: true,
    onChainCompanyNames: ["startupxyz"],
    claimedEmployersList: [],
    verifiedEmployers: new Set(),
    totalClaims: 0,
    verifiedClaims: 0,
    unverifiedClaims: 0,
    hasManualClaim: true,
    manualClaimedEmployers: new Set(),
    detectedEmployers: [],
    claimContradiction: false,
    resumeText: "CEO of multiple Fortune 500 companies simultaneously earned 10 billion dollars",
    aiResult: { fraud_probability: 1.0, explanation: "High fraud" },
  });

  assert.equal(Number.isFinite(res.fraudProbability), true);
  assert.ok(res.fraudProbability >= 0.75, `expected >= 0.75, got ${res.fraudProbability}`);
  assert.equal(res.riskLevel, "Critical Risk");
  assert.equal(res.blockchainStatus, "mismatch");
});

test("evaluateFraudRisk flags severe AI fraud even when employer matches on-chain", () => {
  const res = evaluateFraudRisk({
    hasOnChainRecords: true,
    onChainCompanyNames: ["startupxyz"],
    claimedEmployersList: ["startupxyz"],
    verifiedEmployers: new Set(["startupxyz"]),
    totalClaims: 1,
    verifiedClaims: 1,
    unverifiedClaims: 0,
    hasManualClaim: false,
    manualClaimedEmployers: new Set(),
    detectedEmployers: ["startupxyz"],
    claimContradiction: false,
    resumeText: "CTO at StartupXYZ at age 18 with 20 years experience",
    aiResult: { fraud_probability: 0.95, explanation: "Fabricated assertions" },
  });

  assert.ok(res.fraudProbability >= 0.55, `expected >= 0.55, got ${res.fraudProbability}`);
});

test("detectClaimContradiction catches fake full-time claim on entry-level resume mentioning Google tools/clubs", () => {
  const studentResume = [
    "SAURABH KUMAR",
    "B.E. Information Science - M.S. Engineering College (2027)",
    "ACTIVITIES",
    "Google Developer Student Club member",
    "SKILLS",
    "Google Cloud, React, Node.js",
  ].join("\n");

  const profile = parseResumeEntities(studentResume);
  assert.deepEqual(profile.detectedEmployers, []);

  const manualClaim = "software engineer at Google for 3years";
  const manualEmployers = extractManualClaimEmployers(manualClaim);
  assert.deepEqual(manualEmployers, ["google"]);
  assert.equal(detectClaimContradiction(studentResume, manualClaim, profile.detectedEmployers), true);

  const assessment = evaluateFraudRisk({
    hasOnChainRecords: false,
    onChainCompanyNames: [],
    claimedEmployersList: manualEmployers,
    verifiedEmployers: new Set(),
    totalClaims: manualEmployers.length,
    verifiedClaims: 0,
    unverifiedClaims: manualEmployers.length,
    hasManualClaim: true,
    manualClaimedEmployers: new Set(manualEmployers),
    detectedEmployers: profile.detectedEmployers,
    claimContradiction: true,
    resumeText: studentResume,
    aiResult: {
      fraud_probability: 0.09,
      explanation: "Clean text",
      risk_signals: ["✓ Chronological timeline and dates are coherent and plausible"],
    },
  });

  assert.ok(assessment.fraudProbability >= 0.75, `expected >= 0.75, got ${assessment.fraudProbability}`);
  assert.equal(assessment.riskLevel, "Critical Risk");
  assert.equal(assessment.riskSignals.some(s => s.startsWith("✓")), false);
  assert.equal(assessment.riskSignals.some(s => s.includes("Claim Contradiction")), true);
});

test("detectClaimContradiction allows matching internship claim on fresher resume", () => {
  const fresherResume = "Priya Sharma\nSoftware Developer Intern - Infosys (Jan 2024 - Apr 2024)";
  const profile = parseResumeEntities(fresherResume);
  assert.equal(
    detectClaimContradiction(fresherResume, "Recent graduate with internship experience at Infosys", profile.detectedEmployers),
    false
  );
});
