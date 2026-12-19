/**
 * Closed-Loop Self-Learning & Procedural Skill Distillation ("Reflexion").
 *
 * 1. Scrubs PII/secrets before queuing feedback events (`up` | `down` | `edit` | `copy`)
 *    for leak-free 5-fold StratifiedGroupKFold ONNX retraining.
 * 2. Formats verified procedural lessons for persistent memory storage.
 */

import { redactSensitiveTokens } from "@/lib/intelligence/rustBridge";

export type FeedbackSignal = "up" | "down" | "edit" | "copy";

export interface LearningEventInput {
  userId: string;
  prompt: string;
  response: string;
  signal: FeedbackSignal;
  modelTier?: string;
  predictedIntent?: string;
  correctedIntent?: string;
  isSystem2?: boolean;
}

export interface SanitizedLearningRecord {
  ts: number;
  sessionGroup: string;
  prompt: string;
  signal: FeedbackSignal;
  modelTier: string;
  predictedIntent: string;
  correctedIntent?: string;
  isSystem2: boolean;
}

export function scrubPiiAndSecrets(text: string): string {
  return redactSensitiveTokens(text || "")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[REDACTED_EMAIL]")
    .replace(/\b(?:\+?\d[\d\s-]{8,14}\d)\b/g, "[REDACTED_PHONE]");
}

export function buildLearningRecord(input: LearningEventInput): SanitizedLearningRecord {
  const shortHash = (input.userId || "anon").replace(/[^a-zA-Z0-9]/g, "").slice(0, 8) || "anon";
  return {
    ts: Math.floor(Date.now() / 1000),
    sessionGroup: `u_${shortHash}`,
    prompt: scrubPiiAndSecrets(input.prompt).slice(0, 1200),
    signal: input.signal,
    modelTier: input.modelTier || "",
    predictedIntent: input.predictedIntent || "",
    correctedIntent: input.correctedIntent,
    isSystem2: Boolean(input.isSystem2),
  };
}
