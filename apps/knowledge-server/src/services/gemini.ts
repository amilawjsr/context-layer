import type { Env } from "../types";

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";

export class GeminiClient {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly embeddingModel: string;

  constructor(env: Env) {
    this.apiKey = env.GEMINI_API_KEY;
    this.model = env.GEMINI_MODEL || "gemini-2.5-flash";
    this.embeddingModel = env.GEMINI_EMBEDDING_MODEL || "gemini-embedding-001";
  }

  async generateText(
    systemInstruction: string,
    userPrompt: string,
    options: { temperature?: number; jsonMode?: boolean; maxOutputTokens?: number } = {}
  ): Promise<string> {
    if (!this.apiKey) {
      throw new Error("GEMINI_API_KEY is not configured");
    }

    const url = `${GEMINI_BASE}/models/${this.model}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
    const body: Record<string, unknown> = {
      system_instruction: {
        parts: [{ text: systemInstruction }],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig: {
        temperature: options.temperature ?? 0.2,
        maxOutputTokens: options.maxOutputTokens ?? 4096,
        ...(options.jsonMode ? { responseMimeType: "application/json" } : {}),
      },
    };

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini generateContent failed (${res.status}): ${errText}`);
    }

    const data = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };

    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    if (!text) {
      throw new Error("Gemini returned empty response");
    }
    return text;
  }

  async generateJson<T>(systemInstruction: string, userPrompt: string): Promise<T> {
    const raw = await this.generateText(systemInstruction, userPrompt, {
      temperature: 0.15,
      jsonMode: true,
      maxOutputTokens: 8192,
    });
    const cleaned = raw
      .replace(/^```json\s*/i, "")
      .replace(/```\s*$/i, "")
      .trim();
    return JSON.parse(cleaned) as T;
  }

  /**
   * Generates a 768-dimensional normalized Matryoshka embedding using gemini-embedding-001.
   */
  async embedText(
    text: string,
    taskType: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY" = "RETRIEVAL_DOCUMENT"
  ): Promise<number[]> {
    if (!this.apiKey) {
      throw new Error("GEMINI_API_KEY is not configured");
    }

    const url = `${GEMINI_BASE}/models/${this.embeddingModel}:embedContent?key=${encodeURIComponent(this.apiKey)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: `models/${this.embeddingModel}`,
        content: {
          parts: [{ text: text.slice(0, 8000) }],
        },
        taskType,
        outputDimensionality: 768,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini embedContent failed (${res.status}): ${errText}`);
    }

    const data = (await res.json()) as {
      embedding?: { values?: number[] };
    };
    const values = data.embedding?.values;
    if (!values || values.length !== 768) {
      throw new Error(`Unexpected embedding length: ${values?.length ?? 0}`);
    }
    return values;
  }
}
