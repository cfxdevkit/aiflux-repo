import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { enrichStructureDoc, scaffoldStructureDoc } from "../src/capabilities/structure-doc.js";
import { loadConfig } from "../src/config.js";
import { MockProvider } from "../src/providers/mock.js";
import { ProviderRegistry } from "../src/providers/registry.js";
import type {
  CompletionRequest,
  CompletionResult,
  ModelInfo,
  Provider,
} from "../src/providers/types.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoDir = join(here, "fixtures/arch-repo");
const configPath = join(here, "..", "aiflux.config.json");

/** A fake model that echoes the skeleton (preserving facts) with new prose. */
class EchoEnricher implements Provider {
  readonly id = "echo";
  async listModels(): Promise<ModelInfo[]> {
    return [{ id: "echo" }];
  }
  async health(): Promise<boolean> {
    return true;
  }
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const user = req.messages.at(-1)?.content ?? "";
    const skeleton = user.split("---SKELETON START---")[1]?.split("---SKELETON END---")[0] ?? "";
    const text = skeleton.replace("_Pending enrichment._", "A real human overview of the package.");
    return { text: text.trim(), model: req.model, provider: this.id };
  }
}

describe("structure-doc capability", () => {
  it("scaffolds a deterministic skeleton for a package", async () => {
    const loaded = await loadConfig(configPath);
    const res = await scaffoldStructureDoc({ repoDir, packageDir: "packages/lib" }, loaded);
    expect(res.name).toBe("@fix/lib");
    expect(res.content).toContain("src/index.ts");
    expect(res.content).toContain("structure-status: deterministic");
    expect(res.docPath.endsWith("packages/lib/STRUCTURE.md")).toBe(true);
  });

  it("enriches when the model preserves the authoritative facts", async () => {
    const loaded = await loadConfig(configPath);
    const registry = new ProviderRegistry(loaded.config);
    registry.set("lemonade", new EchoEnricher());
    const res = await enrichStructureDoc(
      { repoDir, packageDir: "packages/lib", localAvailable: true },
      loaded,
      registry,
    );
    expect(res.enriched).toBe(true);
    expect(res.content).toContain("A real human overview");
    expect(res.content).toContain("structure-status: enriched");
    expect(res.content).toContain("src/index.ts");
  });

  it("rejects enrichment that drops the authoritative facts", async () => {
    const loaded = await loadConfig(configPath);
    const registry = new ProviderRegistry(loaded.config);
    registry.set("lemonade", new MockProvider());
    const res = await enrichStructureDoc(
      { repoDir, packageDir: "packages/lib", localAvailable: true },
      loaded,
      registry,
    );
    expect(res.enriched).toBe(false);
    expect(res.rejection).toBeDefined();
    // Falls back to the deterministic skeleton.
    expect(res.content).toContain("structure-status: deterministic");
  });
});
