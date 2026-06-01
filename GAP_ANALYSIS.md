# Gap Analysis: aiflux vs Pi SDK Documentation

## Summary
This document identifies gaps between the current aiflux implementation and the full capabilities of the Pi SDK (`@earendil-works/pi-coding-agent`).

---

## 1. Event Subscription System

### What Pi Supports
Pi extensions can subscribe to over 20 event types across multiple categories:

| Category | Events |
|----------|--------|
| **Resource** | `resources_discover` |
| **Session** | `session_start`, `session_shutdown`, `session_before_switch`, `session_before_fork`, `session_before_compact`, `session_compact`, `session_before_tree`, `session_tree` |
| **Agent** | `before_agent_start`, `agent_start`, `agent_end`, `turn_start`, `turn_end`, `message_start`, `message_update`, `message_end` |
| **Tool** | `tool_execution_start`, `tool_call`, `tool_execution_update`, `tool_result`, `tool_execution_end` |
| **Model** | `model_select`, `thinking_level_select` |
| **User Bash** | `user_bash` |
| **Input** | `input` |
| **Context** | `context` |
| **Provider** | `before_provider_request`, `after_provider_response` |

### Current aiflux Status
❌ **None of these events are subscribed**

### Implementation Required

```typescript
// In src/agent/pi-extension.ts, within createAifluxExtension():

// 1. Session lifecycle
pi.on("session_start", async (event, ctx) => {
  // Initialize extension state
});

pi.on("session_shutdown", async (event, ctx) => {
  // Cleanup state
});

// 2. Tool call interception (permission gates)
pi.on("tool_call", async (event, ctx) => {
  if (event.toolName === "bash" && event.input.command.includes("rm -rf")) {
    const ok = await ctx.ui.confirm("Confirm", "Run dangerous command?");
    if (!ok) return { block: true, reason: "Dangerous command blocked" };
  }
});

// 3. Model selection UI updates
pi.on("model_select", async (event, ctx) => {
  const prev = event.previousModel ? `${event.previousModel.provider}/${event.previousModel.id}` : "none";
  const next = `${event.model.provider}/${event.model.id}`;
  ctx.ui.notify(`Model changed: ${prev} -> ${next}`, "info");
});

// 4. Context augmentation
pi.on("context", async (event, ctx) => {
  // Filter or enhance messages
  const filtered = event.messages.filter(m => !isInternal(m));
  return { messages: filtered };
});

// 5. Tool execution progress
pi.on("tool_execution_start", async (event, ctx) => {
  ctx.ui.setStatus("tool", `Running ${event.toolName}...`);
});

pi.on("tool_execution_end", async (event, ctx) => {
  ctx.ui.setStatus("tool", "Ready");
});
```

---

## 2. ExtensionCommandContext Methods

### What Pi Supports

| Method | Purpose | Current aiflux Status |
|--------|---------|----------------------|
| `ctx.waitForIdle()` | Wait for agent to finish | ❌ Not used |
| `ctx.newSession()` | Create new session | ❌ Not used |
| `ctx.fork()` | Fork from entry | ❌ Not used |
| `ctx.navigateTree()` | Navigate session tree | ❌ Not used |
| `ctx.switchSession()` | Switch sessions | ❌ Not used |
| `ctx.reload()` | Reload runtime | ❌ Not used |

### Implementation Example

```typescript
// Add to pi-extension.ts

pi.registerCommand("handoff", {
  description: "Transfer context to a new focused session",
  handler: async (args, ctx) => {
    await ctx.waitForIdle(); // Wait for current work to finish
    
    const goal = args.trim();
    
    // Create new session with parent tracking
    const result = await ctx.newSession({
      parentSession: ctx.sessionManager.getSessionFile(),
      setup: (sm) => {
        // Pre-populate new session
        sm.appendMessage({
          role: "user",
          content: [{ type: "text", text: goal }],
          timestamp: Date.now(),
        });
      },
      withSession: async (replacementCtx) => {
        // Use fresh context for post-switch work
        replacementCtx.ui.notify("Handoff complete. Ready for next task.", "info");
      },
    });
  },
});
```

---

## 3. Tool Definition Options

### What Pi Supports

| Option | Purpose | Current aiflux Status |
|--------|---------|----------------------|
| `promptSnippet` | One-line tool description in available tools section | ❌ Not used |
| `promptGuidelines` | Tool-specific guidelines appended to system prompt | ❌ Not used |
| `prepareArguments()` | Compatibility shim for legacy arguments | ❌ Not used |
| `renderCall()` | Custom rendering for tool calls | ❌ Not used |
| `renderResult()` | Custom rendering for tool results | ❌ Not used |

### Implementation Example

```typescript
function toolFor(spec: CapabilitySpec, deps: AifluxExtensionDeps): ToolDefinition {
  return {
    name: spec.tool,
    label: spec.label,
    description: spec.description,
    
    // Add prompt snippet for better tool discovery
    promptSnippet: spec.label,
    
    // Add guidelines for LLM behavior
    promptGuidelines: [
      `Use ${spec.tool} when you need to ${spec.description.toLowerCase()}.`,
    ],
    
    parameters: Type.Object({}),
    
    // Prepare arguments (for future compatibility)
    prepareArguments(args) {
      return args; // No transformation needed currently
    },
    
    async execute(_toolCallId, _params, _signal, _onUpdate, _ctx) {
      const text = await spec.run(deps);
      return { content: [{ type: "text", text }], details: {} };
    },
    
    // Custom rendering for better UX
    renderCall(args, theme, context) {
      return {
        title: `🔧 ${spec.label}`,
        body: "Running deterministic capability...",
      };
    },
    
    renderResult(result, options, theme, context) {
      return {
        title: "📊 Result",
        body: result.content[0]?.text || "",
      };
    },
  };
}
```

---

## 4. Input Event Handling

### What Pi Supports

```typescript
pi.on("input", async (event, ctx) => {
  // event.text - raw input (before skill/template expansion)
  // event.images - attached images
  // event.source - "interactive" | "rpc" | "extension"
  // event.streamingBehavior - "steer" | "followUp" | undefined
  
  // Transform: rewrite input before expansion
  if (event.text.startsWith("/s")) {
    return { action: "transform", text: "/status" };
  }
  
  // Handle: respond without LLM
  if (event.text === "ping") {
    ctx.ui.notify("pong", "info");
    return { action: "handled" };
  }
  
  return { action: "continue" }; // Default
});
```

### Current aiflux Status
❌ No input event handling

### Implementation Example

```typescript
// Add to createAifluxExtension()
pi.on("input", async (event, ctx) => {
  // Command shortcuts
  const shortcuts: Record<string, string> = {
    "/s": "/status",
    "/v": "/validate",
    "/a": "/arch",
    "/c": "/commit",
    "/r": "/review",
  };
  
  const shortcut = shortcuts[event.text];
  if (shortcut) {
    return { action: "transform", text: shortcut };
  }
  
  // Quick help
  if (event.text === "/help") {
    ctx.ui.notify(
      "Available commands: status, validate, arch, commit, review, triage, pr-queue, change-*",
      "info"
    );
    return { action: "handled" };
  }
  
  // Skip processing for extension-injected messages
  if (event.source === "extension") {
    return { action: "continue" };
  }
  
  return { action: "continue" };
});
```

---

## 5. Session Persistence

### What Pi Supports

```typescript
// Store extension state (does NOT participate in LLM context)
pi.appendEntry("my-state", { count: 42 });

// Restore on session_start
pi.on("session_start", async (_event, ctx) => {
  for (const entry of ctx.sessionManager.getEntries()) {
    if (entry.type === "custom" && entry.customType === "my-state") {
      // Reconstruct from entry.data
      const state = entry.data as { count: number };
    }
  }
});
```

### Current aiflux Status
❌ Extension state is lost on restart

### Implementation Example

```typescript
// Add to createAifluxExtension()
pi.appendEntry("aiflux-extension-state", {
  lastCommitMessage: null,
  lastReviewId: null,
});

pi.on("session_start", async (_event, ctx) => {
  const stateEntry = ctx.sessionManager.getEntries().find(
    e => e.type === "custom" && e.customType === "aiflux-extension-state"
  );
  
  if (stateEntry) {
    // Restore state
    console.log("Restored state:", stateEntry.data);
  }
});

// Update state when tools are called
pi.on("tool_execution_end", async (event, ctx) => {
  if (event.toolName === "aiflux_draft_commit" && !event.isError) {
    const commitMsg = event.result?.content?.[0]?.text;
    pi.appendEntry("aiflux-extension-state", {
      lastCommitMessage: commitMsg,
      lastReviewId: null,
    });
  }
});
```

---

## 6. Context Event for Message Filtering

### What Pi Supports

```typescript
pi.on("context", async (event, ctx) => {
  // event.messages is a deep copy, safe to modify
  
  // Filter out internal messages
  const filtered = event.messages.filter(m => !isInternalMessage(m));
  
  return { messages: filtered };
});
```

### Current aiflux Status
❌ No context manipulation

### Implementation Example

```typescript
// Add to createAifluxExtension()
pi.on("context", async (event, ctx) => {
  // Remove verbose tool results that aren't needed
  const filtered = event.messages.filter(m => {
    if (m.role !== "toolResult") return true;
    const result = m.content[0]?.text || "";
    // Keep only if it contains important info
    return result.includes("violation") || result.includes("risk");
  });
  
  return { messages: filtered };
});
```

---

## 7. Tool Result Interception

### What Pi Supports

```typescript
pi.on("tool_result", async (event, ctx) => {
  // event.toolName, event.toolCallId, event.input
  // event.content, event.details, event.isError
  
  // Modify result
  return { content: [...], details: {...}, isError: false };
});
```

### Current aiflux Status
❌ No tool result modification

### Implementation Example

```typescript
// Add to createAifluxExtension()
pi.on("tool_result", async (event, ctx) => {
  // Enrich structure tool results with GitHub links
  if (event.toolName === "aiflux_validate_structure") {
    const content = Array.isArray(event.content) ? event.content : [{ type: "text", text: event.content }];
    
    // Add GitHub links to violations
    const enriched = content.map(c => {
      if (c.type === "text") {
        return { type: "text" as const, text: c.text + "\n\n[View documentation](https://github.com/...)" };
      }
      return c;
    });
    
    return { content: enriched };
  }
  
  // Default: pass through unchanged
});
```

---

## 8. User Bash Event Interception

### What Pi Supports

```typescript
pi.on("user_bash", (event, ctx) => {
  // event.command - the bash command
  // event.excludeFromContext - true if !! prefix
  // event.cwd - working directory
  
  // Option 1: Wrap pi's built-in local bash backend
  const local = createLocalBashOperations();
  return {
    operations: {
      exec(command, cwd, options) {
        return local.exec(`source ~/.profile\n${command}`, cwd, options);
      }
    }
  };
});
```

### Current aiflux Status
❌ No bash customization

### Implementation Example

```typescript
// Add to createAifluxExtension()
pi.on("user_bash", (event, ctx) => {
  // Add project-specific environment variables
  if (event.cwd.includes("aiflux")) {
    const local = createLocalBashOperations();
    return {
      operations: {
        exec(command, cwd, options) {
          const wrapped = `export AIFLUX_CONFIG=aiflux.config.json\n${command}`;
          return local.exec(wrapped, cwd, options);
        }
      }
    };
  }
  
  return undefined; // Use default bash
});
```

---

## 9. Provider Payload Hooks

### What Pi Supports

```typescript
pi.on("before_provider_request", (event, ctx) => {
  // event.payload - the full provider request payload
  console.log("Making LLM call:", JSON.stringify(event.payload, null, 2));
});

pi.on("after_provider_response", (event, ctx) => {
  // event.status - HTTP status code
  // event.headers - response headers
  if (event.status === 429) {
    console.log("Rate limited. Retry after:", event.headers["retry-after"]);
  }
});
```

### Current aiflux Status
❌ No LLM call visibility

### Implementation Example

```typescript
// Add to createAifluxExtension()
pi.on("after_provider_response", async (event, ctx) => {
  if (event.status === 429) {
    ctx.ui.notify("Rate limited. Retrying...", "warning");
  }
  
  // Log for debugging
  console.log(`LLM ${event.status} in ${event.headers["x-request-id"]}`);
});
```

---

## 10. Dynamic Tool Registration

### What Pi Supports

Tools can be registered at any time, not just at extension load:

```typescript
pi.on("agent_start", async (_event, ctx) => {
  // Register a tool based on session context
  if (ctx.sessionManager.getEntries().length > 100) {
    pi.registerTool({
      name: "compact_context",
      label: "Compact Context",
      description: "Compact the conversation history",
      parameters: Type.Object({}),
      execute: async () => ({
        content: [{ type: "text", text: "Compacting..." }],
        details: {},
      }),
    });
  }
});
```

### Current aiflux Status
❌ All tools registered at extension load

### Implementation Example

```typescript
// Add to createAifluxExtension()
pi.on("session_start", async (_event, ctx) => {
  const entries = ctx.sessionManager.getEntries();
  
  // Register a tool only if session is long
  if (entries.length > 50) {
    pi.registerTool({
      name: "session_summary",
      label: "Session Summary",
      description: "Summarize the current session",
      parameters: Type.Object({}),
      execute: async () => ({
        content: [{ type: "text", text: "Session summary..." }],
        details: {},
      }),
    });
  }
});
```

---

## Priority Matrix

| Gap | Priority | Effort | Impact |
|-----|----------|--------|--------|
| Event handlers | High | Low | High |
| Input handling | High | Low | Medium |
| Context event | High | Low | Medium |
| Tool execution events | High | Low | Medium |
| Session replacement | Medium | Medium | High |
| Dynamic tool registration | Medium | Low | Medium |
| Session persistence | Medium | Low | High |
| Tool result interception | Medium | Low | Low |
| Provider hooks | Low | Low | Low |
| Custom UI | Low | High | High |
| User bash | Low | Low | Low |

---

## Migration Plan

### Phase 1: Event System (1-2 days)
1. Add `session_start` and `session_shutdown` handlers
2. Add `tool_call` for permission gates
3. Add `model_select` for UI updates
4. Add `tool_execution_start/end` for progress tracking

### Phase 2: Input & Context (1 day)
1. Add `input` event for shortcuts and transformations
2. Add `context` event for message filtering

### Phase 3: Session Management (2-3 days)
1. Implement handoff pattern (`ctx.newSession`)
2. Add branch-aware session management
3. Add session persistence (`pi.appendEntry`)

### Phase 4: Advanced Features (1-2 days)
1. Add dynamic tool registration
2. Add tool result interception
3. Add custom rendering for tools

---

## Conclusion

The aiflux extension currently uses about **30%** of available Pi SDK capabilities. The gaps are primarily in event-driven programming patterns, session management, and advanced tool features.

**Recommendation:** Implement Phase 1 and 2 first to unlock immediate value with minimal effort. These additions will:
- Enable permission gates
- Improve user experience with shortcuts
- Allow session cleanup
- Provide progress tracking
