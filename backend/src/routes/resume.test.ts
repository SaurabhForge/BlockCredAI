import assert from "node:assert/strict";
import test from "node:test";
import { parseResumeEntities } from "./resume";

// ── Bug 1 Regression: Fraud Scoring ───────────────────────────────────────────
// When a user submits claimedExperience = "Software Engineer at Google for 2 years"
// but the uploaded resume does NOT mention Google as an employer, the system should:
// 1. Report detectedEmployers = [] (not in resume)
// 2. Drive claimsNotInResume = ["Google"], claimResumeDiscrepancy = 0.05
// 3. With fallback aiScore = 0.08: finalFraudProbability = 0.08 + 0.05 = 0.13 → Low Risk
// Verified here by confirming parseResumeEntities returns no employers
// for a resume that does not contain employment experience.
test("Bug 1: Resume with no employment experience reports zero detectedEmployers", () => {
  const resumeText = `
Jane Doe
jane@example.com

EDUCATION
B.Tech in Computer Science, Delhi University (2020 - 2024)

PROJECTS
Built a personal blog using React and Node.js.
Completed Coursera Machine Learning certificate.

SKILLS
Python, JavaScript, SQL, Git
`;

  const profile = parseResumeEntities(resumeText);

  assert.equal(
    profile.detectedEmployers.length,
    0,
    "Resume with no experience section must have zero detectedEmployers"
  );
});

test("Bug 1: Claimed employer not in resume does not appear in detectedEmployers", () => {
  // Resume mentions an unrecognized company; user claims Google — Google must not leak in
  const resumeText = `
Alex Smith
alex@example.com

EXPERIENCE
Software Engineer - Acme Corp
June 2021 - Present
- Built internal tooling

EDUCATION
B.Sc Computer Science, 2021
`;

  const profile = parseResumeEntities(resumeText);

  assert.equal(
    profile.detectedEmployers.includes("Google"),
    false,
    "Google must not appear in detectedEmployers when resume only mentions Acme Corp"
  );
});

test("Correctly extracts employers from employment context while excluding non-employers", () => {
  const resumeText = `
Aditya Kumar
aditya@example.com | linkedin.com/in/aditya | github.com/aditya

EXPERIENCE
Google
Software Engineer III | July 2022 - Present
- Architected distributed backend pipelines serving 10M+ queries
Software Engineer II | June 2020 - June 2022
- Maintained high-throughput microservices in Go and C++

Productiv
Senior Software Engineer | August 2021 - May 2022
- Engineered SaaS engagement analytics dashboard

Yugabyte
Member of Technical Staff | Jan 2020 - August 2020
- Contributed to distributed consensus replication in YugabyteDB core

Gojek
Software Engineer | June 2019 - Dec 2019
- Built allocation service for ride-hailing transport platform

COMPETITION ACHIEVEMENTS
- Microsoft Imagine Cup - World Finalist (2020)
- Smart India Hackathon Winner (2019)

TECHNICAL EXPOSURE
- Languages: Go, Java, Python, C++, TypeScript
- Cloud & Infrastructure: Amazon Web Services (AWS), Google Cloud Platform (GCP), Kubernetes, Docker

MENTORSHIP & OPEN SOURCE
- CNCF Mentorship Program - Mentee on Kubernetes SIG Storage
- Google Summer of Code / Joplin - Student Developer

EDUCATION
B.Tech in Computer Science, IIT Bombay (2016 - 2020)
`;

  const profile = parseResumeEntities(resumeText);

  // 1. Candidate Name
  assert.equal(profile.candidateName, "Aditya Kumar");

  // 2. Expected employers present
  assert.ok(profile.detectedEmployers.includes("Google"), "Google should be detected as employer");
  assert.ok(profile.detectedEmployers.includes("Yugabyte"), "Yugabyte should be detected as employer");
  assert.ok(profile.detectedEmployers.includes("Productiv"), "Productiv should be detected as employer");
  assert.ok(profile.detectedEmployers.includes("Gojek"), "Gojek should be detected as employer");

  // 3. Excluded non-employers must NOT be detected
  assert.equal(
    profile.detectedEmployers.includes("Microsoft"),
    false,
    "Microsoft from Imagine Cup achievement must not be detected as employer"
  );
  assert.equal(
    profile.detectedEmployers.includes("Amazon"),
    false,
    "Amazon Web Services from technical exposure must not be detected as employer"
  );
  assert.equal(
    profile.detectedEmployers.includes("CNCF"),
    false,
    "CNCF mentorship program must not be detected as employer"
  );
  assert.equal(
    profile.detectedEmployers.includes("Joplin"),
    false,
    "Joplin / GSoC student program must not be detected as employer"
  );

  // 4. Google's multiple roles should remain under one organization (no duplicate Google)
  const googleOccurrences = profile.detectedEmployers.filter((e) => e === "Google");
  assert.equal(googleOccurrences.length, 1, "Google should only appear once in detectedEmployers");

  // 5. Total recognized employers must be exactly 4
  assert.equal(profile.detectedEmployers.length, 4);
});

test("Handles inline 'Role - Company' format with dates and exclusions", () => {
  const resumeText = `
Aditya Kumar
Software Engineer

Work Experience:
Software Engineer III - Google (July 2022 - Present)
Software Engineer II - Google (June 2020 - June 2022)
Member of Technical Staff - Yugabyte (Jan 2020 - Aug 2020)
Senior Software Engineer - Productiv (Aug 2021 - May 2022)
Software Engineer - Gojek (June 2019 - Dec 2019)

Achievements & Competitions:
Microsoft Imagine Cup Finalist

Technical Skills:
AWS (Amazon Web Services), Kubernetes, Terraform

Mentorships:
CNCF Mentorship Program
Google Summer of Code with Joplin
`;

  const profile = parseResumeEntities(resumeText);

  assert.ok(profile.detectedEmployers.includes("Google"));
  assert.ok(profile.detectedEmployers.includes("Yugabyte"));
  assert.ok(profile.detectedEmployers.includes("Productiv"));
  assert.ok(profile.detectedEmployers.includes("Gojek"));
  assert.equal(profile.detectedEmployers.includes("Microsoft"), false);
  assert.equal(profile.detectedEmployers.includes("Amazon"), false);
  assert.equal(profile.detectedEmployers.length, 4);
});

test("Excludes student internships from corporate employment (legit_swe_google)", () => {
  const resumeText = `
John Smith
john.smith@email.com

EXPERIENCE
Software Engineer - Google LLC
June 2020 - August 2023 (3 years 2 months)
- Designed distributed storage systems

Software Engineering Intern - Microsoft
May 2019 - August 2019 (3 months)
- Built REST API for dashboard

EDUCATION
B.Tech Computer Science - IIT Bombay, 2020
`;

  const profile = parseResumeEntities(resumeText);
  assert.deepEqual(profile.detectedEmployers, ["Google"]);
});

