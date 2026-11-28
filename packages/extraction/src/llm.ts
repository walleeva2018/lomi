import { GoogleGenAI } from "@google/genai";
import type { Prompt } from "./prompt.js";

export interface LlmResult {
  /** The model's text output, verbatim. */
  text: string;
  /** Whole provider response, for the debug record. */
  raw: unknown;
}

/** Narrow seam so the worker can be tested without a network. */
export interface LlmClient {
  readonly model: string;
  generateJson(prompt: Prompt, schema: object): Promise<LlmResult>;
}

export class GeminiClient implements LlmClient {
  private readonly ai: GoogleGenAI;

  constructor(
    apiKey: string,
    readonly model: string,
    timeoutMs = 90_000,
  ) {
    this.ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: timeoutMs } });
  }

  async generateJson(prompt: Prompt, schema: object): Promise<LlmResult> {
    const res = await this.ai.models.generateContent({
      model: this.model,
      contents: prompt.user,
      // Temperature left at the default: Gemini 3 models are tuned for it.
      // Determinism comes from evidence validation, not sampling settings.
      config: {
        systemInstruction: prompt.system,
        responseMimeType: "application/json",
        responseJsonSchema: schema,
      },
    });
    const text = res.text;
    if (!text) throw new Error(`empty response from ${this.model} (finish reason: ${res.candidates?.[0]?.finishReason ?? "unknown"})`);
    return { text, raw: JSON.parse(JSON.stringify(res)) };
  }
}
