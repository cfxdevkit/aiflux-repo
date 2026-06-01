import { afterEach, describe, expect, it, vi } from "vitest";
import { sanitizeCommitMessage } from "../src/capabilities/commit.js";
import { OpenAICompatProvider } from "../src/providers/openai-compat.js";

afterEach(() => {
  vi.restoreAllMocks();
});

function mockFetch(body: unknown): { captured: () => Record<string, unknown> } {
  let payload: Record<string, unknown> = {};
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    payload = JSON.parse(String((init as RequestInit).body));
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return { captured: () => payload };
}

describe("OpenAICompatProvider", () => {
  it("raises max_tokens to the provider floor so thinking models have room", async () => {
    const { captured } = mockFetch({
      choices: [{ message: { content: "feat: add thing" } }],
    });
    const provider = new OpenAICompatProvider("local", {
      kind: "openai-compat",
      baseUrl: "http://localhost:1234/",
      minOutputTokens: 4096,
    });
    const result = await provider.complete({
      model: "m",
      system: "s",
      messages: [{ role: "user", content: "hi" }],
      maxOutputTokens: 512,
    });
    expect(captured().max_tokens).toBe(4096);
    expect(result.text).toBe("feat: add thing");
  });

  it("falls back to reasoning_content when content is empty", async () => {
    mockFetch({
      choices: [{ message: { content: "", reasoning_content: "fix: handle empty body" } }],
    });
    const provider = new OpenAICompatProvider("local", {
      kind: "openai-compat",
      baseUrl: "http://localhost:1234/",
    });
    const result = await provider.complete({
      model: "m",
      system: "s",
      messages: [{ role: "user", content: "hi" }],
      maxOutputTokens: 256,
    });
    expect(result.text).toBe("fix: handle empty body");
  });
});

describe("sanitizeCommitMessage", () => {
  it("strips thinking blocks, fences, and quotes to a single subject line", () => {
    const raw = '<think>let me reason</think>\n```\n"feat: add rate limiter"\n```\n';
    expect(sanitizeCommitMessage(raw)).toBe("feat: add rate limiter");
  });

  it("returns empty string when nothing usable remains", () => {
    expect(sanitizeCommitMessage("   \n  \n")).toBe("");
    expect(sanitizeCommitMessage("<think>only thoughts</think>")).toBe("");
  });
});
