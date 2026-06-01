/** Episodic memory surface used by the agent. Implementations are optional and
 * pluggable; the deterministic capability trunk never depends on memory being
 * present. */

export interface MemoryRecord {
  id: string;
  text: string;
  /** Similarity score from the vector store, when available. */
  score?: number;
}

export interface RememberOptions {
  metadata?: Record<string, unknown>;
}

export interface RecallOptions {
  limit?: number;
}

export interface MemoryStore {
  /** Persist a note/observation for later recall. */
  remember(text: string, opts?: RememberOptions): Promise<void>;
  /** Recall the most relevant prior notes for a query. */
  recall(query: string, opts?: RecallOptions): Promise<MemoryRecord[]>;
}

/** A no-op store used when memory is disabled. Keeps callers branch-free. */
export const nullMemoryStore: MemoryStore = {
  async remember() {},
  async recall() {
    return [];
  },
};
