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
      const lines: string[] = [];
      let currentLine = "";
      let lastY: number | null = null;

      for (const item of content.items as Array<{ str?: string; hasEOL?: boolean; transform?: number[] }>) {
        const chunk = typeof item.str === "string" ? item.str : "";
        const y = Array.isArray(item.transform) && item.transform.length >= 6 ? item.transform[5] : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) {
          if (currentLine.trim()) lines.push(currentLine.trim());
          currentLine = chunk;
        } else {
          if (currentLine && chunk && !currentLine.endsWith(" ") && !chunk.startsWith(" ")) {
            currentLine += " ";
          }
          currentLine += chunk;
        }
        if (item.hasEOL) {
          if (currentLine.trim()) lines.push(currentLine.trim());
          currentLine = "";
          lastY = null;
        } else if (y !== null) {
          lastY = y;
        }
      }
      if (currentLine.trim()) lines.push(currentLine.trim());
      pageTexts.push(lines.join("\n"));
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

// Directory of recognized corporate employers
const RECOGNIZED_COMPANIES = new Set([
  // Tech & Cloud Giants
  "google", "microsoft", "amazon", "apple", "meta", "facebook", "netflix", "openai", "nvidia", "intel",
  "ibm", "oracle", "cisco", "salesforce", "adobe", "qualcomm", "amd", "uber", "airbnb", "twitter",
  "linkedin", "spotify", "stripe", "coinbase", "dropbox", "github", "palantir", "snowflake", "databricks",
  // IT & Global Consulting
  "tcs", "infosys", "wipro", "hcl", "tech mahindra", "persistent", "cognizant", "accenture", "capgemini",
  "deloitte", "pwc", "ey", "kpmg", "mckinsey", "bcg", "bain", "slalom",
  // Consumer, FMCG & Asian Tech / Fintech
  "unilever", "coca-cola",
  "flipkart", "swiggy", "zomato", "razorpay", "paytm", "grab", "gojek", "shopee", "sea limited", "byju", "cred",
  // Banking & Finance
  "goldman sachs", "jp morgan", "morgan stanley", "citigroup", "hsbc", "barclays", "standard chartered",
  // Demo & Testing Companies Seeded on BlockCredAI
  "techcorp", "innovatelabs", "startupxyz", "financehub", "acme corp"
]);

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
  "experience", "least", "most", "various", "multiple", "several", "present", "current",
  "digital", "technical", "scale", "global", "startup", "internship", "intern",
  "developer", "engineer", "manager", "analyst", "lead", "team", "years", "year", "months", "month", "day", "week",
  "role", "work", "worked", "working", "position", "company", "firm", "client", "project",
  "school", "college", "university", "institute", "academy", "camp", "bootcamp",
  "solutions", "services", "technologies", "software", "development", "systems",
  "age", "data", "all", "any", "one", "two", "top", "new", "own", "per", "home", "office", "remote",
  "scratch", "anonymous", "confidential", "secret", "stealth", "self", "unknown", "undisclosed",
  "enterprise", "agency", "government", "india", "singapore", "usa", "bangalore", "pune", "mumbai", "delhi",
  "august", "september", "october", "november", "december", "january", "february", "march", "april", "may", "june", "july"
]);

function extractCompanyFromJobDetails(jobDetails: string): string | null {
  if (!jobDetails) return null;

  const lower = jobDetails.toLowerCase();
  for (const comp of RECOGNIZED_COMPANIES) {
    if (new RegExp(`\\b${comp}\\b`, "i").test(lower)) {
      return comp.replace(/[\s-]+/g, "");
    }
  }

  const m = jobDetails.match(/(?:at|for|with|in|@)\s+([A-Za-z0-9&.\-_]+)/i);
  if (m) {
    const raw = m[1].toLowerCase().replace(/[^a-z0-9]/g, "");
    if (raw.length >= 3 && !NON_COMPANY_WORDS.has(raw)) {
      return raw;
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
const EMPLOYMENT_CONTEXT = [
  "at", "for", "with", "joined", "worked", "working", "employed",
  "engineer at", "developer at", "analyst at", "manager at", "director at",
  "intern at", "consultant at", "lead at", "associate at", "architect at",
];
const CTX_PATTERN = EMPLOYMENT_CONTEXT.map(w => w.replace(/\s/g, "\\s+")).join("|");

function isEmployerContext(text: string, company: string): boolean {
  const esc = company.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    new RegExp(`(?:${CTX_PATTERN})\\s{0,3}${esc}\\b`, "i").test(text) ||
    new RegExp(`[a-z0-9)]\\s+[-–—@]\\s*(?:hindustan\\s+)?${esc}\\b`, "i").test(text) ||
    new RegExp(`[a-z0-9)]\\s+[-–—@][^\\n]{0,40}\\(\\s*${esc}\\s*\\)`, "i").test(text) ||
    new RegExp(`\\b${esc}\\s{0,3}(?:employee|team|corp|technologies|inc|ltd|llc)`, "i").test(text)
  );
}

function extractEmployersFromText(rawText: string): string[] {
  const sanitized = rawText
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/(?:www\.)?(?:linkedin|github|twitter|gitlab|medium)\.com\b[^\n,|]*/gi, " ")
    .replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, " ");

  const employers = new Set<string>();
  for (const comp of RECOGNIZED_COMPANIES) {
    if (comp === "sea limited") continue; // Handled via parenthetical/brand ("shopee") to avoid double-counting
    if (isEmployerContext(sanitized, comp)) {
      employers.add(comp.replace(/[\s-]+/g, ""));
    }
  }

  const regexes = [
    /(?:worked|employed|working|serving)\s+(?:at|for|with|in)\s+([a-z0-9&.\-_]{3,20})/gi,
    /(?:software engineer|developer|manager|analyst|architect|designer|svp|vp|director|ceo|cto|cfo)\s+(?:at|for|with|in)\s+([a-z0-9&.\-_]{3,20})/gi,
    /(?:company|employer|organization)\s*[:=\-\u2013]\s*([a-z0-9&.\-_]{3,20})/gi,
  ];
  for (const reg of regexes) {
    let m: RegExpExecArray | null;
    while ((m = reg.exec(sanitized)) !== null) {
      const cleaned = m[1].toLowerCase().replace(/[^a-z0-9]/g, "");
      if (cleaned.length >= 3 && !NON_COMPANY_WORDS.has(cleaned) && cleaned !== "github" && cleaned !== "linkedin") {
        employers.add(cleaned);
      }
    }
  }

  return Array.from(employers);
}

function extractInternshipEmployers(resumeText: string): string[] {
  const internshipSegments = resumeText
    .toLowerCase()
    .split(/[.;,\n]/)
    .filter(seg => /\b(intern|internship|interned|trainee)\b/.test(seg) && !STUDENT_ORG_PATTERNS.some(p => p.test(seg)));
  return extractEmployersFromText(internshipSegments.join("\n"));
}

export function extractManualClaimEmployers(rawManualClaim: string): string[] {
  const claimed = new Set<string>(extractEmployersFromText(rawManualClaim));
  const lower = rawManualClaim.toLowerCase();
  for (const comp of RECOGNIZED_COMPANIES) {
    if (comp === "sea limited") continue;
    if (new RegExp(`\\b${comp}\\b`, "i").test(lower)) {
      claimed.add(comp.replace(/[\s-]+/g, ""));
    }
  }
  return Array.from(claimed);
}

export function detectClaimContradiction(
  resumeText: string,
  rawManualClaim: string,
  detectedEmployers: string[]
): boolean {
  const manualEmployers = extractManualClaimEmployers(rawManualClaim);
  if (manualEmployers.length === 0) return false;

  const manualMentionsIntern = /\b(intern|internship|interned|trainee)\b/i.test(rawManualClaim);
  const allowedEmployers = new Set<string>(
    manualMentionsIntern
      ? [...detectedEmployers, ...extractInternshipEmployers(resumeText)]
      : detectedEmployers
  );
  return manualEmployers.some(comp => !allowedEmployers.has(comp));
}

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

  // 2. Primary Role — check professional titles before academic majors
  const roles = [
    "Chief Technology Officer", "Chief Executive Officer", "Chief Financial Officer",
    "VP Engineering", "Senior Vice President",
    "Full Stack Engineer", "Senior Software Engineer", "Software Engineer", "Software Developer",
    "Frontend Developer", "Backend Developer", "DevOps Engineer",
    "Senior Data Scientist", "Data Scientist", "Data Analyst", "Machine Learning Engineer", "AI Engineer",
    "Associate Product Manager", "Product Manager", "Project Manager", "QA Engineer", "Security Analyst",
    "Digital Marketing Manager", "Marketing Manager", "Marketing Executive",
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
  // Fallback: student / undergraduate profile (case-sensitive B.E. so "be" doesn't match)
  if (!primaryRole) {
    if (/\b(undergraduate|student|fresher|pursuing|semester|b\.?\s*tech)\b/i.test(resumeText) || /\bB\.?\s*E\.?\b/.test(resumeText)) {
      primaryRole = "Undergraduate / Student";
    } else {
      primaryRole = "Professional";
    }
  }

  // 3. Education — fix M.S. false-positive from institution names like "M. S. Engineering College"
  const eduSanitized = resumeText
    .replace(/M\.?\s*S\.?\s*Engineering\s*(College|University|Institute)[^\n.]*/gi, " ")
    .replace(/M\.?\s*S\.?\s*(College|Institute|University|School)[^\n.]*/gi, " ");

  // Prioritise undergraduate degrees first; B.E. is case-sensitive so English "be" never matches
  const eduKeywords: Array<[RegExp, string]> = [
    [/\b(Bachelor of Engineering)\b/i, "B.E. / Bachelor of Engineering"],
    [/\bB\.?\s*E\.?(?:\s+in\b|\s+[A-Z])/, "B.E. / Bachelor of Engineering"],
    [/\b(Bachelor of Technology|B\.?\s*Tech\.?)\b/i, "B.Tech / Bachelor of Technology"],
    [/\b(Bachelor of Computing)\b/i, "Bachelor of Computing"],
    [/\b(Bachelor of Science|B\.?\s*Sc\.?)\b/i, "B.S. / Bachelor of Science"],
    [/\b(Master of Technology|M\.?\s*Tech\.?)\b/i, "M.Tech / Master of Technology"],
    [/\b(Master of Science|M\.?\s*Sc\.?)\b/i, "M.Sc. / Master of Science"],
    [/\bMBA\b/i, "MBA"],
    [/\bBBA\b/i, "BBA"],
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

  // 4. Detected Corporate Employers (from PDF text only — excluding student clubs, skills, and internships)
  const lower = resumeText.toLowerCase();
  const segments = lower.split(/[.;,\n]/);
  const corporateSegments = segments.filter(seg => {
    if (/\b(intern|internship|interned|trainee|fresher|student|class of)\b/.test(seg)) return false;
    if (STUDENT_ORG_PATTERNS.some(p => p.test(seg))) return false;
    return true;
  });
  const detectedEmployers = extractEmployersFromText(corporateSegments.join("\n"));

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

export type RiskAssessmentInput = {
  hasOnChainRecords: boolean;
  onChainCompanyNames: string[];
  claimedEmployersList: string[];
  verifiedEmployers: Set<string>;
  totalClaims: number;
  verifiedClaims: number;
  unverifiedClaims: number;
  hasManualClaim: boolean;
  manualClaimedEmployers: Set<string>;
  detectedEmployers: string[];
  claimContradiction: boolean;
  resumeText: string;
  aiResult: { fraud_probability: number; explanation?: string; risk_signals?: string[] };
};

export function evaluateFraudRisk(input: RiskAssessmentInput) {
  const {
    hasOnChainRecords,
    onChainCompanyNames,
    claimedEmployersList,
    verifiedEmployers,
    totalClaims,
    verifiedClaims,
    unverifiedClaims,
    hasManualClaim,
    manualClaimedEmployers,
    detectedEmployers,
    claimContradiction,
    resumeText,
    aiResult,
  } = input;

  const rawAiScore = aiResult.fraud_probability;
  const unverifiedContradiction = claimContradiction && (!hasOnChainRecords || unverifiedClaims > 0);
  let aiScore = rawAiScore;

  // Boost AI score when manual claim contradicts PDF content
  if (unverifiedContradiction) {
    aiScore = Math.min(0.98, Math.max(0.75, aiScore + 0.65));
  } else if (claimContradiction && aiScore < 0.60) {
    aiScore = Math.min(0.98, aiScore + 0.50);
  }

  let blockchainStatus: "verified" | "partial" | "mismatch" | "no_records";
  let blockchainSignal = 0.0;
  const riskSignals: string[] = [];
  const explanationParts: string[] = [];
  let finalFraudProbability: number;

  if (hasOnChainRecords) {
    if (totalClaims === 0) {
      const comps = onChainCompanyNames.map(c => c.toUpperCase()).join(", ") || "verified employer";
      if (aiScore >= 0.35) {
        blockchainStatus = "mismatch";
        blockchainSignal = 0.55;
        riskSignals.unshift(`⚠ Resume contains anomalous assertions not corroborated by on-chain records (${comps})`);
        explanationParts.push(`Candidate wallet holds on-chain record(s) for ${comps}, but the resume text exhibits elevated anomaly indicators without matching employer claims.`);
        finalFraudProbability = aiScore;
      } else {
        blockchainStatus = "verified";
        blockchainSignal = 0.05;
        riskSignals.unshift(`✓ Verified on-chain credentials held (${comps})`);
        explanationParts.push(`Candidate wallet holds ${onChainCompanyNames.length || 1} employer-signed on-chain record(s) (${comps}). Profile is consistent with entry-level or junior credentials.`);
        finalFraudProbability = Math.max(0.04, Math.round(aiScore * 0.8 * 100) / 100);
      }
    } else if (verifiedClaims === totalClaims) {
      blockchainStatus = "verified";
      blockchainSignal = 0.05;
      const comps = Array.from(verifiedEmployers).map(c => c.toUpperCase()).join(", ");
      riskSignals.unshift(`✓ All claimed employer(s) verified on-chain (${comps})`);
      explanationParts.push(`All ${totalClaims} claimed employment position(s) are cryptographically verified by employer-signed blockchain credentials.`);
      finalFraudProbability = rawAiScore >= 0.50
        ? Math.max(0.55, Math.round(rawAiScore * 0.85 * 100) / 100)
        : Math.max(0.04, Math.round(aiScore * 0.4 * 100) / 100);
    } else if (verifiedClaims > 0) {
      blockchainStatus = "partial";
      blockchainSignal = 0.40;
      const vComps = Array.from(verifiedEmployers).map(c => c.toUpperCase()).join(", ");
      riskSignals.push(`⚠ Partial verification: ${verifiedClaims} of ${totalClaims} claimed employer(s) verified on-chain (${vComps}). ${unverifiedClaims} position(s) unverified.`);
      explanationParts.push(`Partial on-chain verification: ${verifiedClaims} of ${totalClaims} claimed employer(s) confirmed on-chain, but ${unverifiedClaims} position(s) have no blockchain record.`);
      const mismatchRatio = unverifiedClaims / totalClaims;
      const basePartial = mismatchRatio * 0.65 + aiScore * 0.30;
      finalFraudProbability = Math.min(0.98, unverifiedContradiction ? Math.max(basePartial, 0.68) : basePartial);
    } else {
      blockchainStatus = "mismatch";
      blockchainSignal = 0.82;
      const onChainStr = onChainCompanyNames.map(c => c.toUpperCase()).join(", ") || "different employer";
      const claimedStr = claimedEmployersList.map(c => c.toUpperCase()).join(", ") || "claimed positions";
      riskSignals.push(`⚠ Blockchain Mismatch: Resume claims (${claimedStr}), but wallet only holds records for (${onChainStr})`);
      explanationParts.push(`Blockchain mismatch: Candidate claims experience at ${claimedStr}, but the provided wallet only holds records for ${onChainStr}.`);
      const mismatchRatio = unverifiedClaims / totalClaims;
      finalFraudProbability = Math.min(0.98, mismatchRatio * 0.82 + aiScore * 0.20);
    }
  } else {
    blockchainStatus = "no_records";
    if (totalClaims === 0) {
      blockchainSignal = 0.0;
      explanationParts.push("No on-chain records exist for this wallet.");
      finalFraudProbability = aiScore;
    } else {
      blockchainSignal = Math.min(0.65, 0.28 + totalClaims * 0.05);
      riskSignals.push(`⚠ ${totalClaims} corporate employment claim(s) found with zero blockchain verification on this wallet`);
      explanationParts.push(`No on-chain records exist for this wallet. The candidate makes ${totalClaims} specific corporate employment claim(s) that cannot be cryptographically verified via blockchain.`);
      const careerGapFactor = (/career break|career gap|sabbatical/i.test(resumeText)) ? 0.08 : 0.0;
      const vagueManualClaimFactor = (hasManualClaim && manualClaimedEmployers.size === 0 && detectedEmployers.length > 0) ? 0.05 : 0.0;
      const weighted = 0.45 * blockchainSignal + 0.55 * aiScore + careerGapFactor + vagueManualClaimFactor;
      finalFraudProbability = Math.min(
        0.98,
        claimContradiction
          ? Math.max(weighted, 0.78)
          : aiScore >= 0.70
            ? Math.max(weighted, aiScore * 0.90)
            : weighted
      );
    }
  }

  if (claimContradiction) {
    riskSignals.push("⚠ Claim Contradiction: Manual experience claim mentions employers not found in the uploaded PDF resume's employment history");
  }

  if (!hasOnChainRecords && totalClaims === 0 && aiScore < 0.25) {
    riskSignals.push("✓ Profile evaluated as entry-level / academic background with no unverified corporate claims");
    explanationParts.unshift("Candidate profile is consistent with an entry-level or fresher applicant with project and academic credentials.");
  }

  if (Array.isArray(aiResult.risk_signals)) {
    for (const sig of aiResult.risk_signals) {
      if (claimContradiction && sig.startsWith("✓")) continue;
      if (!riskSignals.includes(sig)) riskSignals.push(sig);
    }
  }

  finalFraudProbability = Math.round(Math.min(0.98, Math.max(0.04, finalFraudProbability)) * 100) / 100;

  let riskLevel: string;
  if (finalFraudProbability < 0.25)      riskLevel = "Low Risk";
  else if (finalFraudProbability < 0.50) riskLevel = "Moderate Risk";
  else if (finalFraudProbability < 0.75) riskLevel = "High Risk";
  else                                    riskLevel = "Critical Risk";

  if (aiResult.explanation) {
    explanationParts.push(`AI Analysis: ${aiResult.explanation}`);
  }

  return {
    fraudProbability: finalFraudProbability,
    riskLevel,
    blockchainStatus,
    aiTextScore: Math.round(aiScore * 100) / 100,
    riskSignals,
    explanation: explanationParts.join(" "),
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
          claimedExperience = `Professional experience in ${extractedProfile.primaryRole} at ${extractedProfile.detectedEmployers.map(c => c.toUpperCase()).join(", ")}.`;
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
        if (comp) onChainCompanyNames.push(comp);
      }

      const manualEmployers = hasManualClaim ? extractManualClaimEmployers(rawManualClaim) : [];
      const allClaimedEmployers = new Set<string>([...extractedProfile.detectedEmployers, ...manualEmployers]);
      const manualClaimedEmployers = new Set<string>(manualEmployers);

      const claimedEmployersList = Array.from(allClaimedEmployers);
      const totalClaims = claimedEmployersList.length;

      // Detect claim contradiction against actual PDF employment history (not clubs/skills mentions)
      const combinedClaimText = `${claimedExperience} ${resumeText}`.toLowerCase().replace(/[\s-]+/g, "");
      const claimContradiction = hasManualClaim && detectClaimContradiction(
        resumeText,
        rawManualClaim,
        extractedProfile.detectedEmployers
      );

      // Cross-reference claims against on-chain records
      const verifiedEmployers = new Set<string>();
      for (const onComp of onChainCompanyNames) {
        const normOnComp = onComp.replace(/[\s-]+/g, "");
        if (claimedEmployersList.includes(normOnComp) || combinedClaimText.includes(normOnComp)) {
          verifiedEmployers.add(normOnComp);
        }
      }

      const hasOnChainRecords = onChainHistory.length > 0;
      const verifiedClaims = totalClaims === 0 ? 0 : Math.min(totalClaims, verifiedEmployers.size);
      const unverifiedClaims = Math.max(0, totalClaims - verifiedClaims);

      // Query AI Fraud Detection Service
      const aiResult = await getFraudScore(resumeText, claimedExperience, unverifiedClaims);

      const assessment = evaluateFraudRisk({
        hasOnChainRecords,
        onChainCompanyNames,
        claimedEmployersList,
        verifiedEmployers,
        totalClaims,
        verifiedClaims,
        unverifiedClaims,
        hasManualClaim,
        manualClaimedEmployers,
        detectedEmployers: extractedProfile.detectedEmployers,
        claimContradiction,
        resumeText,
        aiResult,
      });

      res.json({
        ...assessment,
        verifiedClaims,
        totalClaims,
        onChainJobs: onChainHistory,
        extractedProfile,
        aiDimensions: aiResult.dimensions,
      });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
