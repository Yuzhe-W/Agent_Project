import "@std/dotenv/load";
import {
  createZypherContext,
  getSystemPrompt,
  LoopDecision,
  LoopInterceptorManager,
  MaxTokensInterceptor,
  McpServerManager,
  OpenAIModelProvider,
  ToolExecutionInterceptor,
  ZypherAgent,
  type FileAttachmentCacheMap,
  type FinalMessage,
  type InterceptorContext,
  type InterceptorResult,
  type LoopInterceptor,
  type Message,
  type ModelEvent,
  type ModelProvider,
  type ModelStream,
  type ProviderInfo,
  type StreamChatParams,
} from "@zypher/agent";
import { createFileSystemTools } from "@zypher/agent/tools";
import { Observable } from "npm:rxjs@^7.8.2";
import { eachValueFrom } from "rxjs-for-await";

const README_PATH = "E:/agent_Project/README.md";

function safeParseJson(value: string): unknown | null {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
// Helper func that scan the message history for a tool being used.
function hasToolUsage(messages: Message[], toolName: string) {
  for (const message of messages) {
    for (const block of message.content) {
      if (
        (block.type === "tool_use" || block.type === "tool_result") &&
        block.name === toolName
      ) {
        return true;
      }
    }
  }
  return false;
}

class ToolCallRepairProvider implements ModelProvider {
  readonly #inner: ModelProvider;

  constructor(inner: ModelProvider) {
    this.#inner = inner;
  }

  get info(): ProviderInfo {
    return this.#inner.info;
  }

  streamChat(
    params: StreamChatParams,
    fileAttachmentCacheMap?: FileAttachmentCacheMap,
  ): ModelStream {
    const innerStream = this.#inner.streamChat(params, fileAttachmentCacheMap);
    const toolCalls = new Map<string, { name: string; args: string }>();

    const events = new Observable<ModelEvent>((subscriber) => {
      const sub = innerStream.events.subscribe({
        next: (event) => {
          if (event.type === "tool_use") {
            toolCalls.set(event.toolUseId, {
              name: event.toolName,
              args: "",
            });
          } else if (event.type === "tool_use_input") {
            const existing = toolCalls.get(event.toolUseId) ?? {
              name: event.toolName,
              args: "",
            };
            existing.name = event.toolName;
            existing.args += event.partialInput;
            toolCalls.set(event.toolUseId, existing);
          }

          subscriber.next(event);
        },
        error: (error) => subscriber.error(error),
        complete: () => subscriber.complete(),
      });

      return () => sub.unsubscribe();
    });

    const finalMessage = async (): Promise<FinalMessage> => {
      const final = await innerStream.finalMessage();
      const hasToolUse = final.content.some((block) =>
        block.type === "tool_use"
      );
      if (hasToolUse) {
        return final;
      }

      const repairedCalls = Array.from(toolCalls.entries())
        .map(([toolUseId, entry]) => {
          const trimmed = entry.args.trim();
          const input = trimmed.length > 0
            ? (safeParseJson(trimmed) ?? {})
            : {};

          return {
            toolUseId,
            name: entry.name,
            input,
          };
        })
        .filter((entry) => entry.name.length > 0);

      if (repairedCalls.length === 0) {
        return final;
      }

      return {
        ...final,
        content: [
          ...final.content,
          ...repairedCalls.map((call) => ({
            type: "tool_use" as const,
            toolUseId: call.toolUseId,
            name: call.name,
            input: call.input,
          })),
        ],
        stop_reason: "tool_use",
      };
    };

    return { events, finalMessage };
  }
}

class RequireToolCallInterceptor implements LoopInterceptor {
  readonly name = "require-tool-call";
  readonly description = "Requires an edit_file tool call before completing.";

  readonly #toolName: string;
  readonly #maxAttempts: number;
  #attempts = 0;

  constructor(options: { toolName: string; maxAttempts?: number }) {
    this.#toolName = options.toolName;
    this.#maxAttempts = options.maxAttempts ?? 2;
  }

  async intercept(context: InterceptorContext): Promise<InterceptorResult> {
    if (!context.tools.some((tool) => tool.name === this.#toolName)) {
      return { decision: LoopDecision.COMPLETE };
    }

    if (hasToolUsage(context.messages, this.#toolName)) {
      return { decision: LoopDecision.COMPLETE };
    }

    if (context.stopReason === "max_tokens") {
      return { decision: LoopDecision.COMPLETE };
    }

    if (this.#attempts >= this.#maxAttempts) {
      return { decision: LoopDecision.COMPLETE };
    }

    this.#attempts += 1;
    context.messages.push({
      role: "user",
      content: [{
        type: "text",
        text:
          `You must call ${this.#toolName} to update README.md now. ` +
          "Do not describe the change; use the tool.",
      }],
      timestamp: new Date(),
    });

    return {
      decision: LoopDecision.CONTINUE,
      reasoning: `Re-prompted for ${this.#toolName}`,
    };
  }
}

async function buildSystemPrompt(workingDirectory: string): Promise<string> {
  const base = await getSystemPrompt(workingDirectory);
  return `${base}

You are a Web Research and Docs Updater.
Use MCP web crawling tools to research official docs/blogs.
When using Firecrawl, call mcp__firecrawl__firecrawl_search with sources like [{ type: "web" | "images" | "news" }].
Use grep_search to locate existing mentions in the repo.
Use edit_file to apply minimal, targeted doc updates.
Always update README.md with a "Last Checked" section containing today's date and a 2-bullet summary.
If a "Last Checked" section already exists, replace it in place (do not duplicate).
Preserve the current tone and formatting.
If no updates are needed, respond with "No updates needed." after the README update.`;
}

const zypherContext = await createZypherContext(Deno.cwd());
const mcpServerManager = new McpServerManager(zypherContext);
const loopInterceptorManager = new LoopInterceptorManager([
  new ToolExecutionInterceptor(mcpServerManager),
  new MaxTokensInterceptor(),
  new RequireToolCallInterceptor({ toolName: "edit_file", maxAttempts: 2 }),
]);

const apiKey = Deno.env.get("GEMINI_API_KEY");
const model = Deno.env.get("GEMINI_MODEL");
const baseUrl = Deno.env.get("GEMINI_BASE_URL");

const agent = new ZypherAgent(
  zypherContext,
  new ToolCallRepairProvider(
    new OpenAIModelProvider({
      apiKey,
      baseUrl,
      openaiClientOptions: {
        defaultHeaders: {
          "x-goog-api-key": apiKey,
        },
      },
    }),
  ),
  {
    tools: createFileSystemTools(),
    overrides: {
      systemPromptLoader: () => buildSystemPrompt(zypherContext.workingDirectory),
      mcpServerManager,
      loopInterceptorManager,
    },
  },
);

// Register and connect to an MCP server to give the agent web crawling capabilities
const firecrawlKey = Deno.env.get("FIRECRAWL_API_KEY");
if (firecrawlKey) {
  await agent.mcp.registerServer({
    id: "firecrawl",
    type: "command",
    command: {
      command: "npx",
      args: ["-y", "firecrawl-mcp"],
      env: {
        FIRECRAWL_API_KEY: firecrawlKey,
      },
    },
  });
} else {
  console.log("FIRECRAWL_API_KEY not set; skipping Firecrawl MCP registration.");
}

const topic = Deno.env.get("DOCS_RESEARCH_TOPIC");
const today = new Date().toISOString().slice(0, 10);

// Run a task - research and update docs via MCP + filesystem tools
const event$ = agent.runTask(
  [
    `Research updates from official docs/blogs about: ${topic}.`,
    "Use mcp__firecrawl__firecrawl_search to crawl/search authoritative sources.",
    `Use grep_search to locate existing mentions in ${README_PATH}.`,
    "Update docs/ai-agents.md using edit_file if anything changed.",
    `Update the "Last Checked" section in ${README_PATH} with date ${today} and a 2-bullet summary.`,
    "Replace the existing Last Checked section if present; otherwise append it to the end.",
    "Use edit_file for README.md updates.",
    'Format "Last Checked" exactly as:',
    "## Last Checked",
    "YYYY-MM-DD",
    "",
    "- bullet",
    "- bullet",
    "Make minimal, targeted edits and preserve tone.",
    'If nothing changes, respond with "No updates needed." after updating "Last Checked".',
  ].join(" "),
  model,
);

// Stream the results in real-time
for await (const event of eachValueFrom(event$)) {
  console.log(event);
}
