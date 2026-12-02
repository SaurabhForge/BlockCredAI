import { Router } from "express";
import multer from "multer";
import { AppError } from "../utils/errors";
import { requireWalletAddress } from "../utils/validation";
import { getEmployeeHistory } from "../services/blockchain";
import { getFraudScore } from "../services/aiClient";

const upload = multer({
  limits: { fileSize: 2 * 1024 * 1024 }, // 2 MB
  fileFilter: (_req, file, callback) => {
    if (file.mimetype !== "application/pdf") {
      callback(new AppError("Only PDF files are supported.", 400));
      return;
    }
    callback(null, true);
  }
});
const router = Router();

async function extractResumeText(file: Express.Multer.File): Promise<string> {
  try {
    const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("path");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { pathToFileURL } = require("url");
    const workerPath = pathToFileURL(
      path.resolve(__dirname, "../../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs")
    ).href;
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerPath;

    const uint8 = new Uint8Array(file.buffer);
    const loadingTask = pdfjsLib.getDocument({
      data: uint8,
      useSystemFonts: true,
    } as any);
    const pdfDoc = await loadingTask.promise;

    const pageTexts: string[] = [];
    for (let i = 1; i <= pdfDoc.numPages; i++) {
      const page = await pdfDoc.getPage(i);
      const content = await page.getTextContent();
      const pageText = (content.items as any[])
        .map((item: any) => item.str + (item.hasEOL ? "\n" : " "))
        .join("");
      pageTexts.push(pageText);
    }

    const text = pageTexts
      .join("\n")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    if (!text) throw new Error("No selectable text found in PDF.");
    return text.slice(0, 10000);
  } catch (error) {
    console.warn("Unable to extract text from the submitted resume PDF.", error);
    throw new AppError("Resume PDF could not be read. Please upload a text-based PDF.", 400);
  }
}

// Directory of recognized corporate employers with canonical display names
export const RECOGNIZED_COMPANY_MAP: Record<string, string> = {
  // Target employers
  "google": "Google",
  "yugabyte": "Yugabyte",
  "yugabytedb": "Yugabyte",
  "productiv": "Productiv",
  "gojek": "Gojek",
  // Tech & Cloud Giants
  "microsoft": "Microsoft",
  "amazon": "Amazon",
  "apple": "Apple",
  "meta": "Meta",
  "facebook": "Meta",
  "netflix": "Netflix",
  "openai": "OpenAI",
  "nvidia": "Nvidia",
  "intel": "Intel",
  "ibm": "IBM",
  "oracle": "Oracle",
  "cisco": "Cisco",
  "salesforce": "Salesforce",
  "adobe": "Adobe",
  "qualcomm": "Qualcomm",
  "amd": "AMD",
  "uber": "Uber",
  "airbnb": "Airbnb",
  "twitter": "Twitter",
  "spotify": "Spotify",
  "stripe": "Stripe",
  "coinbase": "Coinbase",
  "dropbox": "Dropbox",
  "palantir": "Palantir",
  "snowflake": "Snowflake",
  "databricks": "Databricks",
  // IT & Global Consulting
  "tcs": "TCS",
  "infosys": "Infosys",
  "wipro": "Wipro",
  "hcl": "HCL",
  "tech mahindra": "Tech Mahindra",
  "persistent": "Persistent Systems",
  "cognizant": "Cognizant",
  "accenture": "Accenture",
  "capgemini": "Capgemini",
  "deloitte": "Deloitte",
  "pwc": "PwC",
  "ey": "EY",
  "kpmg": "KPMG",
  "mckinsey": "McKinsey",
  "bcg": "BCG",
  "bain": "Bain",
  // Asian Tech / Consumer / Fintech
  "flipkart": "Flipkart",
  "swiggy": "Swiggy",
  "zomato": "Zomato",
  "razorpay": "Razorpay",
  "paytm": "Paytm",
  "grab": "Grab",
  "shopee": "Shopee",
  "cred": "CRED",
  // Banking & Finance
  "goldman sachs": "Goldman Sachs",
  "jp morgan": "JP Morgan",
  "jpmorgan": "JP Morgan",
  "morgan stanley": "Morgan Stanley",
  // Demo & Testing Companies Seeded on BlockCredAI
  "techcorp": "TechCorp",
  "innovatelabs": "InnovateLabs",
  "startupxyz": "StartupXYZ",
  "financehub": "FinanceHub",
  "acme corp": "Acme Corp"
};

export const RECOGNIZED_COMPANIES = new Set(Object.keys(RECOGNIZED_COMPANY_MAP));

// Student/club patterns that must NOT be counted as corporate employers
const STUDENT_ORG_PATTERNS = [
  /aws\s+student/i,
  /google\s+developer\s+student/i,
  /microsoft\s+student/i,
  /student\s+builder/i,
  /student\s+chapter/i,
  /student\s+club/i,
  /college\s+chapter/i,
  /university\s+club/i,
  /hackathon/i,
  /gdsc/i,
  /mlsa/i,
];

const NON_COMPANY_WORDS = new Set([
  "experience", "least", "most", "various", "multiple", "present", "current",
  "digital", "technical", "scale", "global", "startup", "internship", "intern",
  "developer", "engineer", "manager", "analyst", "lead", "team", "years", "months",
  "role", "work", "worked", "working", "position", "company", "firm", "client", "project",
  "school", "college", "university", "institute", "academy", "camp", "bootcamp",
  "solutions", "services", "technologies", "software", "development", "systems",
  "august", "september", "october", "november", "december", "january", "february", "march", "april", "may", "june", "july",
  "github", "linkedin", "twitter", "medium", "aws", "gcp", "azure", "docker", "kubernetes", "microservices"
]);

// Negative patterns: mentions from achievements, skills, mentorship, or student programs
const EXCLUDED_NON_EMPLOYER_REGEX = /\b(?:amazon web services|aws|microsoft imagine cup|imagine cup|azure|microsoft azure|cncf|cloud native computing foundation|google summer of code|gsoc|joplin|smart india hackathon|hackathon|competition|contest|finalist|winner|runner[\s-]*up|nominee|medal|prize|mentorship|mentee|fellowship|fellow|student developer|student program|campus ambassador)\b/i;

const INTERN_REGEX = /\b(?:intern|internship|interned|trainee|fresher|class of|batch of)\b/i;

const JOB_ROLE_REGEX = /\b(?:software engineer|member of technical staff|mts|senior engineer|staff engineer|principal engineer|backend engineer|frontend engineer|full stack engineer|systems engineer|cloud engineer|devops engineer|site reliability engineer|sre|software developer|developer|data scientist|data engineer|ml engineer|machine learning engineer|ai engineer|product manager|engineering manager|tech lead|technical lead|solutions architect|software architect|systems architect|qa engineer|security engineer|analyst|associate|consultant|sde(?:\s+[i|v|x]+|\s+\d)?)\b/i;

const DATE_RANGE_REGEX = /\b(?:(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,?\s+)?\d{4}\s*[-–—to]+\s*(?:(?:(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,?\s+)?\d{4}|present|current)\b/i;

interface ParsedSection {
  type: "experience" | "education" | "skills" | "projects" | "achievements" | "mentorship" | "certifications" | "other";
  title: string;
  lines: string[];
}

function parseResumeSections(resumeText: string): ParsedSection[] {
  const rawLines = resumeText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const sections: ParsedSection[] = [];
  let currentSection: ParsedSection = {
    type: "other",
    title: "Header",
    lines: [],
  };

  const sectionPatterns: Array<{ type: ParsedSection["type"]; regex: RegExp }> = [
    {
      type: "experience",
      regex: /^(?:work\s+|professional\s+|relevant\s+|corporate\s+|employment\s+)?(?:experience|employment|work\s+history|career\s+history|career\s+summary)$/i,
    },
    {
      type: "education",
      regex: /^(?:education|academic\s+background|academics|educational\s+qualifications|qualifications)$/i,
    },
    {
      type: "skills",
      regex: /^(?:technical\s+skills|skills(?:\s+(&|and)\s+(?:expertise|tools|abilities))?|technical\s+exposure|technologies|tools(?:\s+(&|and)\s+technologies)?|core\s+competencies|technical\s+proficiencies)$/i,
    },
    {
      type: "projects",
      regex: /^(?:projects|personal\s+projects|academic\s+projects|key\s+projects|featured\s+projects|selected\s+projects)$/i,
    },
    {
      type: "achievements",
      regex: /^(?:achievements|competitions|competition\s+achievements|awards|honors|honours|awards\s+(&|and)\s+achievements|accomplishments|hackathons)$/i,
    },
    {
      type: "mentorship",
      regex: /^(?:mentorship(?:s)?|open\s*source(?:\s+contributions)?|community(?:\s+involvement)?|fellowships|student\s+programs|volunteering)$/i,
    },
    {
      type: "certifications",
      regex: /^(?:certifications|certificates|licenses)$/i,
    },
  ];

  for (const line of rawLines) {
    const cleanHeader = line
      .replace(/^[\d#.\-–—\s*]+/, "")
      .replace(/[:\-–—\s*]+$/, "")
      .trim();

    let matchedType: ParsedSection["type"] | null = null;
    if (cleanHeader.length >= 3 && cleanHeader.length <= 45) {
      for (const { type, regex } of sectionPatterns) {
        if (regex.test(cleanHeader)) {
          matchedType = type;
          break;
        }
      }
    }

    if (matchedType) {
      if (currentSection.lines.length > 0 || currentSection.title !== "Header") {
        sections.push(currentSection);
      }
      currentSection = {
        type: matchedType,
        title: cleanHeader,
        lines: [],
      };
    } else {
      currentSection.lines.push(line);
    }
  }

  if (currentSection.lines.length > 0 || currentSection.title !== "Header") {
    sections.push(currentSection);
  }

  return sections;
}

function extractEmployersFromExperienceLines(lines: string[]): string[] {
  const detected = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Skip bullet points (descriptions of responsibilities or tools)
    if (/^[-*•–—\d.)]/.test(line.trim())) {
      continue;
    }

    // Skip lines with explicit non-employer phrases (e.g. AWS, Imagine Cup, CNCF, GSoC) or student orgs
    if (EXCLUDED_NON_EMPLOYER_REGEX.test(line) || STUDENT_ORG_PATTERNS.some(p => p.test(line))) {
      continue;
    }

    // Skip internship or trainee roles from corporate employment
    if (INTERN_REGEX.test(line)) {
      continue;
    }

    // Check adjacent context (prev, current, next 1-2 lines) for date ranges or role
    const contextWindow = [
      lines[i - 1] || "",
      line,
      lines[i + 1] || "",
      lines[i + 2] || "",
    ].join(" ");

    // Check against recognized companies
    for (const [key, canonical] of Object.entries(RECOGNIZED_COMPANY_MAP)) {
      const compRegex = new RegExp(`\\b${key}\\b`, "i");
      if (!compRegex.test(line)) {
        continue;
      }

      // Context validation:
      // 1. Role is on same line or in window
      // 2. Dates are on same line or in window
      // 3. Explicit employment preposition: "at Google", "with Google"
      // 4. Standalone company heading: line contains company name
      const hasRole = JOB_ROLE_REGEX.test(contextWindow);
      const hasDate = DATE_RANGE_REGEX.test(contextWindow);
      const hasPreposition = new RegExp(`(?:at|for|with|in)\\s+${key}\\b`, "i").test(line);
      const isStandaloneHeader = line.toLowerCase().replace(/[^a-z0-9]/g, "") === key.replace(/[^a-z0-9]/g, "");

      if (hasRole || hasDate || hasPreposition || isStandaloneHeader) {
        if (!EXCLUDED_NON_EMPLOYER_REGEX.test(line)) {
          detected.add(canonical);
        }
      }
    }

    // Generic pattern: "Role at Company" or "worked at Company"
    const genericRoleAt = line.match(/(?:worked|employed|working|serving)\s+(?:at|for|with|in)\s+([A-Za-z0-9&.\-_]{3,25})/i);
    if (genericRoleAt) {
      const raw = genericRoleAt[1].toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!NON_COMPANY_WORDS.has(raw) && !EXCLUDED_NON_EMPLOYER_REGEX.test(raw) && raw.length >= 3) {
        const canonical = RECOGNIZED_COMPANY_MAP[raw] || (raw.charAt(0).toUpperCase() + raw.slice(1));
        detected.add(canonical);
      }
    }
  }

  return Array.from(detected);
}

function extractCompanyFromJobDetails(jobDetails: string): string | null {
  if (!jobDetails) return null;

  const lower = jobDetails.toLowerCase();
  for (const [key, canonical] of Object.entries(RECOGNIZED_COMPANY_MAP)) {
    if (new RegExp(`\\b${key}\\b`, "i").test(lower)) {
      return canonical;
    }
  }

  const m = jobDetails.match(/(?:at|for|with|in|@)\s+([A-Za-z0-9&.\-_]+)/i);
  if (m) {
    const raw = m[1].toLowerCase().replace(/[^a-z0-9]/g, "");
    if (raw.length >= 3 && !NON_COMPANY_WORDS.has(raw)) {
      return RECOGNIZED_COMPANY_MAP[raw] || (raw.charAt(0).toUpperCase() + raw.slice(1));
    }
  }

  const m2 = jobDetails.match(/^([A-Za-z0-9&.\-_]{3,25})\s*[-–—|:]\s*/i);
  if (m2) {
    const raw = m2[1].toLowerCase().replace(/[^a-z0-9]/g, "");
    if (raw.length >= 3 && !NON_COMPANY_WORDS.has(raw)) {
      return RECOGNIZED_COMPANY_MAP[raw] || (raw.charAt(0).toUpperCase() + raw.slice(1));
    }
  }

  return null;
}

export type ExtractedProfile = {
  candidateName: string;
  primaryRole: string;
  detectedEmployers: string[];
  detectedEducation: string;
  estimatedExperienceYears: number;
  manualClaim?: string;
};

/**
 * Parses structured candidate profile entities from raw resume text.
 */
export function parseResumeEntities(resumeText: string): ExtractedProfile {
  // 1. Candidate Name — scan first 8 non-empty lines, broader filters
  const lines = resumeText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  let candidateName = "";
  for (const line of lines.slice(0, 8)) {
    const lLower = line.toLowerCase();
    if (
      !lLower.includes("resume") &&
      !lLower.includes("curriculum") &&
      !lLower.includes("@") &&
      !lLower.includes("phone") &&
      !lLower.includes("http") &&
      !lLower.includes("experience") &&
      !lLower.includes("summary") &&
      !lLower.includes("education") &&
      !lLower.includes("objective") &&
      !lLower.includes("profile") &&
      !lLower.includes("|") &&
      !/\d{4}/.test(line) &&
      line.length >= 3 &&
      line.length <= 45 &&
      /^[A-Za-z\s.'-]+$/.test(line)
    ) {
      candidateName = line;
      break;
    }
  }
  if (!candidateName) candidateName = "Candidate";

  // 2. Primary Role — includes student/academic roles
  const roles = [
    "Staff Software Engineer", "Senior Software Engineer", "Software Engineer III",
    "Software Engineer II", "Software Engineer", "Full Stack Engineer",
    "Member of Technical Staff", "Frontend Developer", "Backend Developer", "DevOps Engineer",
    "Data Scientist", "Machine Learning Engineer", "AI Engineer",
    "Product Manager", "Project Manager", "QA Engineer", "Security Analyst",
    "Cloud Architect", "Systems Architect", "Mobile Developer", "UI/UX Designer",
    "Information Science", "Computer Science", "Electronics Engineering",
  ];
  let primaryRole = "";
  for (const r of roles) {
    if (new RegExp(`\\b${r}\\b`, "i").test(resumeText)) {
      primaryRole = r;
      break;
    }
  }
  // Fallback: student / undergraduate profile
  if (!primaryRole) {
    if (/\b(undergraduate|student|fresher|b\.?tech|b\.?e\.?|pursuing|semester)\b/i.test(resumeText)) {
      primaryRole = "Undergraduate / Student";
    } else {
      primaryRole = "Professional";
    }
  }

  // 3. Education — fix M.S. false-positive from institution names like "M. S. Engineering College"
  // Strip college/institute name patterns before degree matching so they don't trigger M.S.
  const eduSanitized = resumeText
    .replace(/M\.?\s*S\.?\s*Engineering\s*(College|University|Institute)[^\n.]*/gi, " ")
    .replace(/M\.?\s*S\.?\s*(College|Institute|University|School)[^\n.]*/gi, " ");

  // Prioritise undergraduate degrees first
  const eduKeywords: Array<[RegExp, string]> = [
    [/\b(Bachelor of Engineering)\b/i, "B.E. / Bachelor of Engineering"],
    [/\bB\.?\s*E\.?\s+(in\s+)?[A-Z]/i, "B.E. / Bachelor of Engineering"],
    [/\b(Bachelor of Technology)\b/i, "B.Tech / Bachelor of Technology"],
    [/\bB\.?\s*Tech\.?\b/i, "B.Tech / Bachelor of Technology"],
    [/\b(Bachelor of Science)\b/i, "B.S. / Bachelor of Science"],
    [/\b(Master of Technology|M\.?\s*Tech\.?)\b/i, "M.Tech / Master of Technology"],
    [/\b(Master of Science)\b/i, "Master of Science"],
    [/\bMBA\b/i, "MBA"],
    [/\bMCA\b/i, "MCA"],
    [/\bBCA\b/i, "BCA"],
    [/\bPh\.?D\.?\b/i, "Ph.D."],
    [/\bDiploma in Engineering\b/i, "Diploma in Engineering"],
  ];
  let detectedEducation = "Higher Education Degree";
  for (const [pattern, label] of eduKeywords) {
    if (pattern.test(eduSanitized)) {
      detectedEducation = label;
      break;
    }
  }

  // 4. Detected Corporate Employers (from PDF text only — section-aware extraction)
  const sections = parseResumeSections(resumeText);
  const experienceSections = sections.filter(s => s.type === "experience");
  let experienceLines: string[] = [];

  if (experienceSections.length > 0) {
    experienceLines = experienceSections.flatMap(s => s.lines);
  } else {
    // If no distinct Experience header, exclude sections explicitly identified as non-employment
    const nonExpSections = sections.filter(s =>
      ["education", "skills", "projects", "achievements", "mentorship", "certifications"].includes(s.type)
    );
    const nonExpLines = new Set(nonExpSections.flatMap(s => s.lines));
    experienceLines = resumeText
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(l => Boolean(l) && !nonExpLines.has(l));
  }

  const detectedEmployers = extractEmployersFromExperienceLines(experienceLines);

  // 5. Estimated Years from date spans
  const years = (resumeText.match(/\b(19\d\d|20\d\d)\b/g) || []).map(Number);
  let estimatedYears = 0;
  if (years.length >= 2) {
    const validYears = years.filter(y => y >= 2000 && y <= 2026);
    if (validYears.length >= 2) {
      estimatedYears = Math.min(25, Math.max(0, Math.max(...validYears) - Math.min(...validYears)));
    }
  }

  return {
    candidateName,
    primaryRole,
    detectedEmployers,
    detectedEducation,
    estimatedExperienceYears: estimatedYears,
  };
}

/**
 * POST /api/scanResume
 * Multi-part form: walletAddress, resume (PDF file), claimedExperience (optional string)
 */
router.post(
  "/",
  upload.single("resume"),
  async (req, res, next) => {
    try {
      const walletAddress = requireWalletAddress(req.body.walletAddress, "walletAddress");

      if (!req.file) {
        throw new AppError("Resume PDF is required.", 400);
      }

      // Extract text from PDF
      const resumeText = await extractResumeText(req.file);

      // Parse candidate profile entities directly from resume PDF
      const extractedProfile = parseResumeEntities(resumeText);

      // Track whether the user manually provided a claim
      const rawManualClaim = typeof req.body.claimedExperience === "string" ? req.body.claimedExperience.trim() : "";
      const hasManualClaim = rawManualClaim.length >= 5;

      // Claimed experience: user-provided text OR auto-synthesized from PDF profile
      let claimedExperience = rawManualClaim;
      if (!hasManualClaim) {
        if (extractedProfile.detectedEmployers.length > 0) {
          claimedExperience = `Professional experience in ${extractedProfile.primaryRole} at ${extractedProfile.detectedEmployers.join(", ")}.`;
        } else {
          claimedExperience = `Entry-level candidate profile in ${extractedProfile.primaryRole} with background in ${extractedProfile.detectedEducation}.`;
        }
      }

      // Attach the manual claim to the profile so the frontend can display it
      if (hasManualClaim) {
        extractedProfile.manualClaim = rawManualClaim;
      }

      // Fetch on-chain history for candidate wallet
      const onChainHistory = await getEmployeeHistory(walletAddress);

      // Extract on-chain company names
      const onChainCompanyNames: string[] = [];
      for (const job of onChainHistory) {
        const comp = extractCompanyFromJobDetails(job.jobDetails);
        if (comp && !onChainCompanyNames.includes(comp)) {
          onChainCompanyNames.push(comp);
        }
      }

      // Build claimed employers set:
      // PDF-detected employers + any recognized companies in the MANUAL claim
      const allClaimedEmployers = new Set<string>(extractedProfile.detectedEmployers);

      if (hasManualClaim) {
        const userClaimLower = rawManualClaim.toLowerCase();
        for (const [key, canonical] of Object.entries(RECOGNIZED_COMPANY_MAP)) {
          if (new RegExp(`\\b${key}\\b`, "i").test(userClaimLower)) {
            // Check not disqualified by non-employer expressions
            if (
              (key === "amazon" && /\b(?:amazon web services|aws)\b/i.test(userClaimLower) && !/(?:at|for|with|in)\s+amazon\b/i.test(userClaimLower)) ||
              (key === "microsoft" && /\b(?:microsoft imagine cup|imagine cup|azure|microsoft azure|hackathon|competition)\b/i.test(userClaimLower) && !/(?:at|for|with|in)\s+microsoft\b/i.test(userClaimLower)) ||
              (key === "google" && /\b(?:google summer of code|gsoc)\b/i.test(userClaimLower) && !/(?:at|for|with|in)\s+google\b/i.test(userClaimLower))
            ) {
              continue;
            }
            const hasEmploymentSignal = /(?:at|for|with|in|engineer|developer|manager|staff|lead|architect|mts|analyst|specialist)\b/i.test(userClaimLower);
            if (hasEmploymentSignal) {
              allClaimedEmployers.add(canonical);
            }
          }
        }
      }

      const claimedEmployersList = Array.from(allClaimedEmployers);
      const totalClaims = claimedEmployersList.length;

      // ── Resume-claim evidence classification ──────────────────────────────
      // Determine which claimed employers are actually evidenced in the resume
      // PDF text, and which were only typed in the user's manual claim field.
      const combinedClaimText = `${claimedExperience} ${resumeText}`.toLowerCase();
      const resumeEvidencedEmployerNames = new Set(
        extractedProfile.detectedEmployers.map(e => e.toLowerCase())
      );
      const claimsFromUserInput = claimedEmployersList.filter(e =>
        hasManualClaim &&
        new RegExp(`\\b${e.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(rawManualClaim)
      );
      const claimsNotInResume = claimsFromUserInput.filter(
        e => !resumeEvidencedEmployerNames.has(e.toLowerCase())
      );
      const claimsInResume = claimsFromUserInput.filter(
        e => resumeEvidencedEmployerNames.has(e.toLowerCase())
      );

      // Cross-reference claims against on-chain records
      const verifiedEmployers = new Set<string>();
      for (const onComp of onChainCompanyNames) {
        const normOnComp = onComp.toLowerCase().replace(/[^a-z0-9]/g, "");
        if (
          claimedEmployersList.some(c => c.toLowerCase().replace(/[^a-z0-9]/g, "") === normOnComp) ||
          combinedClaimText.includes(normOnComp)
        ) {
          verifiedEmployers.add(onComp);
        }
      }

      const hasOnChainRecords = onChainHistory.length > 0;
      const verifiedClaims = totalClaims === 0 ? 0 : Math.min(totalClaims, verifiedEmployers.size);
      const unverifiedClaims = Math.max(0, totalClaims - verifiedClaims);

      // Determine Blockchain Verification Status & Diagnostics
      let blockchainStatus: "verified" | "partial" | "mismatch" | "no_records";
      let blockchainSignal = 0.0;
      const riskSignals: string[] = [];
      const explanationParts: string[] = [];

      if (hasOnChainRecords) {
        if (totalClaims === 0) {
          blockchainStatus = "verified";
          blockchainSignal = 0.05;
          const comps = onChainCompanyNames.join(", ") || "verified employer";
          riskSignals.unshift(`✓ Verified on-chain credentials held (${comps})`);
          explanationParts.push(`Candidate wallet holds ${onChainHistory.length} employer-signed on-chain record(s) (${comps}). Profile is consistent with entry-level or junior credentials.`);
        } else if (verifiedClaims === totalClaims && totalClaims > 0) {
          blockchainStatus = "verified";
          blockchainSignal = 0.05;
          const comps = Array.from(verifiedEmployers).join(", ");
          riskSignals.unshift(`✓ All claimed employer(s) verified on-chain (${comps})`);
          explanationParts.push(`All ${totalClaims} claimed employment position(s) are cryptographically verified by employer-signed blockchain credentials.`);
        } else if (verifiedClaims > 0) {
          blockchainStatus = "partial";
          blockchainSignal = 0.40;
          const vComps = Array.from(verifiedEmployers).join(", ");
          riskSignals.push(`⚠ Partial verification: ${verifiedClaims} of ${totalClaims} claimed employer(s) verified on-chain (${vComps}). ${unverifiedClaims} position(s) unverified.`);
          explanationParts.push(`Partial on-chain verification: ${verifiedClaims} of ${totalClaims} claimed employer(s) confirmed on-chain, but ${unverifiedClaims} position(s) have no blockchain record.`);
        } else {
          blockchainStatus = "mismatch";
          blockchainSignal = 0.82;
          const onChainStr = onChainCompanyNames.join(", ") || "different employer";
          const claimedStr = claimedEmployersList.join(", ") || "claimed positions";
          riskSignals.push(`⚠ Blockchain Mismatch: Resume claims (${claimedStr}), but wallet only holds records for (${onChainStr})`);
          explanationParts.push(`Blockchain mismatch: Candidate claims experience at ${claimedStr}, but the provided wallet only holds records for ${onChainStr}.`);
        }
      } else {
        blockchainStatus = "no_records";
        if (totalClaims === 0) {
          blockchainSignal = 0.0;
          explanationParts.push("No on-chain records exist for this wallet.");
        } else {
          // Absence of blockchain records is NOT fraud evidence — the employment
          // is simply unverified on-chain. Keep blockchainSignal at 0.0 so the
          // composite score is driven by AI text analysis.
          blockchainSignal = 0.0;
          riskSignals.push(`ℹ ${totalClaims} claimed employer(s) (${claimedEmployersList.join(", ")}) have no on-chain verification for this wallet. Unverified — not fraudulent.`);
          explanationParts.push(`No on-chain records exist for this wallet. The candidate claims experience at ${claimedEmployersList.join(", ")}. Blockchain verification is absent — this alone does not indicate fraud.`);

          // If some claimed employers are also absent from the resume PDF, classify as Not Evidenced in Resume
          if (claimsNotInResume.length > 0) {
            riskSignals.push(`ℹ Not Evidenced in Resume: ${claimsNotInResume.length} claimed employer(s) (${claimsNotInResume.join(", ")}) are not evidenced in the uploaded resume document.`);
            explanationParts.push(`Claimed employer(s) ${claimsNotInResume.join(", ")} are not evidenced in the uploaded resume document.`);
          }
          if (claimsInResume.length > 0) {
            riskSignals.push(`✓ Claimed employer(s) (${claimsInResume.join(", ")}) are present in the uploaded resume document.`);
          }
        }
      }

      // Query AI Fraud Detection Service
      const aiResult = await getFraudScore(resumeText, claimedExperience, unverifiedClaims);
      const aiScore = aiResult.fraud_probability;

      // Only add positive entry-level message if AI confirms clean profile
      if (!hasOnChainRecords && totalClaims === 0 && aiScore < 0.25) {
        riskSignals.push("✓ Profile evaluated as entry-level / academic background with no unverified corporate claims");
        explanationParts.unshift("Candidate profile is consistent with an entry-level or fresher applicant with project and academic credentials.");
      }

      // If AI service fallback is active, clearly label the result
      if (aiResult.isFallback) {
        riskSignals.push("ℹ Fallback analysis active: AI fraud detection service offline or in fallback mode; evaluated using local rule-based heuristics.");
      }

      // Merge AI risk signals
      if (Array.isArray(aiResult.risk_signals)) {
        for (const sig of aiResult.risk_signals) {
          if (!riskSignals.includes(sig)) riskSignals.push(sig);
        }
      }

      // ── Hard Risk Floor + Evidence-Based Scoring ──────────────────────────
      let finalFraudProbability: number;

      if (hasOnChainRecords) {
        if (verifiedClaims === totalClaims && totalClaims > 0) {
          // Case D: 100% verified — reward with low score, AI as minor factor
          finalFraudProbability = Math.max(0.04, Math.round(aiScore * 0.4 * 100) / 100);
        } else if (verifiedClaims === 0 && totalClaims > 0) {
          // Case A: 100% mismatch — hard blockchain penalty, AI as minor factor
          const mismatchRatio = unverifiedClaims / totalClaims;
          const blockchainPenalty = mismatchRatio * 0.82;
          finalFraudProbability = Math.min(0.98, blockchainPenalty + aiScore * 0.20);
        } else {
          // Partial match
          const mismatchRatio = unverifiedClaims / totalClaims;
          const blockchainPenalty = mismatchRatio * 0.60;
          finalFraudProbability = Math.min(0.98, blockchainPenalty * 0.70 + aiScore * 0.30);
        }
      } else if (totalClaims > 0) {
        // No blockchain records + claims present.
        // blockchainSignal = 0.0 (absence of records ≠ fraud).
        // AI text analysis is the primary signal.
        // Add a small informational weight only when claimed employers are
        // absent from the resume PDF (mild claim-document discrepancy).
        const claimResumeDiscrepancy = claimsNotInResume.length > 0 ? 0.05 : 0.0;

        // If resume text indicates a career gap without explanation, note slight review factor
        const careerGapFactor = (/career break|career gap|sabbatical/i.test(resumeText)) ? 0.05 : 0.0;

        finalFraudProbability = aiScore + claimResumeDiscrepancy + careerGapFactor;
      } else {
        // Case C: Entry-level / no corporate claims — AI text is sole signal
        finalFraudProbability = aiScore;
      }

      finalFraudProbability = Math.round(Math.min(0.98, Math.max(0.02, finalFraudProbability)) * 100) / 100;

      // Risk level categorization
      let riskLevel: string;
      if (finalFraudProbability < 0.25)      riskLevel = "Low Risk";
      else if (finalFraudProbability < 0.50) riskLevel = "Moderate Risk";
      else if (finalFraudProbability < 0.75) riskLevel = "High Risk";
      else                                    riskLevel = "Critical Risk";

      if (aiResult.explanation) {
        if (aiResult.isFallback) {
          explanationParts.push(`AI Analysis (Fallback Analysis): ${aiResult.explanation.replace(/^\[Fallback Analysis\]\s*/i, "")}`);
        } else {
          explanationParts.push(`AI Analysis: ${aiResult.explanation}`);
        }
      }

      res.json({
        fraudProbability: finalFraudProbability,
        riskLevel,
        blockchainStatus,
        aiTextScore: Math.round(aiScore * 100) / 100,
        verifiedClaims,
        totalClaims,
        riskSignals,
        explanation: explanationParts.join(" "),
        onChainJobs: onChainHistory,
        extractedProfile,
        aiDimensions: aiResult.dimensions,
        isFallback: !!aiResult.isFallback,
      });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
