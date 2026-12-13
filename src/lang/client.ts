import type {
  LangCompletion,
  LangDiagnostic,
  LangOutlineEntry,
  LangReply,
  LangRequest,
} from "./protocol";

/** The main-thread handle for debounced type checking and completion. */
export interface LangClient {
  check(source: string): Promise<{ diagnostics: LangDiagnostic[]; outline: LangOutlineEntry[] }>;
  complete(source: string, position: number): Promise<LangCompletion[]>;
  format(source: string): Promise<string>;
  hover(source: string, position: number): Promise<string | null>;
  destroy(): void;
}

/**
 * Creates a language-service worker and multiplexes requests by id. The worker
 * is disposable so HMR and tests never leak a second compiler.
 */
export function createLangClient(): LangClient {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), {
    type: "module",
  });
  let nextId = 1;
  const pending = new Map<
    number,
    (reply: LangReply) => void
  >();

  /** Resolves the waiter for one language-worker reply, if it is still active. */
  worker.onmessage = (event: MessageEvent<LangReply>): void => {
    const reply = event.data;
    const resolveReply = pending.get(reply.id);
    if (resolveReply !== undefined) {
      pending.delete(reply.id);
      resolveReply(reply);
    }
  };

  /**
   * Sends one language-worker request and resolves with the reply carrying the
   * same id. A monotonically increasing id keeps concurrent checks independent.
   */
  const sendRequest = (
    message:
      | { type: "check"; source: string }
      | { type: "complete"; source: string; position: number }
      | { type: "format"; source: string }
      | { type: "hover"; source: string; position: number }
  ): Promise<LangReply> =>
    new Promise((resolve) => {
      const id = nextId;
      nextId += 1;
      pending.set(id, resolve);
      worker.postMessage({ ...message, id } as LangRequest);
    });

  return {
    /** Requests syntax and type diagnostics plus the function outline. */
    async check(source: string) {
      const reply = await sendRequest({ type: "check", source });
      if (reply.type !== "checked") {
        return { diagnostics: [], outline: [] };
      }
      return { diagnostics: reply.diagnostics, outline: reply.outline };
    },
    /** Requests completion entries at one source offset. */
    async complete(source: string, position: number) {
      const reply = await sendRequest({ type: "complete", source, position });
      return reply.type === "completed" ? reply.entries : [];
    },
    /** Formats a source file with the language service's document formatter. */
    async format(source: string) {
      const reply = await sendRequest({ type: "format", source });
      return reply.type === "formatted" ? reply.source : source;
    },
    /** Returns the hover documentation at one source offset. */
    async hover(source: string, position: number) {
      const reply = await sendRequest({ type: "hover", source, position });
      return reply.type === "hovered" ? reply.documentation : null;
    },
    /** Terminates the language worker and drops pending requests. */
    destroy(): void {
      worker.terminate();
      pending.clear();
    },
  };
}
