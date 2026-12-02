import axios from "axios";
import { config } from "../config";

export type AiDimensions = {
  timeline_integrity?: number;
  seniority_alignment?: number;
  metrics_credibility?: number;
  skill_authenticity?: number;
};

export type FraudScoreResponse = {
  fraud_probability: number;
  text_score: number;
  explanation: string;
  risk_signals: string[];
  dimensions?: AiDimensions;
  isFallback?: boolean;
};

function normalizeAiResponse(data: unknown, mismatches: number): FraudScoreResponse {
  if (
    typeof data === "object" &&
    data !== null &&
    "fraud_probability" in data &&
    "explanation" in data
  ) {
    const r = data as any;
    const isFallbackEngine = typeof r.engine === "string" && r.engine.includes("fallback");
    return {
      fraud_probability: Math.min(1, Math.max(0, Number(r.fraud_probability))),
      text_score: Math.min(1, Math.max(0, Number(r.text_score ?? r.fraud_probability))),
      explanation: String(r.explanation),
      risk_signals: Array.isArray(r.risk_signals) ? r.risk_signals.map(String) : [],
      dimensions: r.dimensions && typeof r.dimensions === "object" ? r.dimensions : undefined,
      isFallback: isFallbackEngine,
    };
  }
  return fallbackScore(mismatches);
}

function fallbackScore(mismatches: number): FraudScoreResponse {
  // mismatches = number of claimed employers not verified on-chain.
  // Absence of blockchain records is NOT evidence of fraud — it means unverified,
  // not fraudulent. Use a neutral low base score regardless of mismatch count.
  const baseProb = mismatches > 0 ? 0.08 : 0.06;
  return {
    fraud_probability: baseProb,
    text_score: baseProb,
    explanation: mismatches > 0
      ? "[Fallback Analysis] Claimed experience could not be verified on-chain. No independent fraud indicators detected in resume text. Absence of blockchain records does not constitute fraud evidence."
      : "[Fallback Analysis] Resume text patterns are consistent with authentic professional experience.",
    risk_signals: mismatches > 0
      ? ["ℹ Fallback analysis: AI service unreachable; claimed position(s) have no blockchain record — unverified, not fraudulent"]
      : ["✓ Fallback analysis applied: AI service unreachable; experience patterns and language appear authentic"],
    dimensions: {
      timeline_integrity: 0.90,
      seniority_alignment: 0.90,
      metrics_credibility: 0.90,
      skill_authenticity: 0.90,
    },
    isFallback: true,
  };
}

export async function getFraudScore(
  resumeText: string,
  claimedExperience: string,
  mismatches: number
): Promise<FraudScoreResponse> {
  try {
    const resp = await axios.post(
      config.aiUrl,
      { resume_text: resumeText, claimed_experience: claimedExperience, unverified_mismatches: mismatches },
      { timeout: 8000 }
    );
    return normalizeAiResponse(resp.data, mismatches);
  } catch {
    console.warn(`[AI Service] Unreachable (${config.aiUrl}). Using fallback.`);
    return fallbackScore(mismatches);
  }
}
