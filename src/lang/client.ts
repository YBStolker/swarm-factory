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

  worker.onmessage = (event: MessageEvent<LangReply>): void => {
    const reply = event.data;
    const resolve = pending.get(reply.id);
    if (resolve !== undefined) {
      pending.delete(reply.id);
      resolve(reply);
    }
  };

  /** Sends one request and resolves when the matching reply arrives. */
  const request = (
    message:
      | { type: "check"; source: string }
      | { type: "complete"; source: string; position: number }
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
      const reply = await request({ type: "check", source });
      if (reply.type !== "checked") {
        return { diagnostics: [], outline: [] };
      }
      return { diagnostics: reply.diagnostics, outline: reply.outline };
    },
    /** Requests completion entries at one source offset. */
    async complete(source: string, position: number) {
      const reply = await request({ type: "complete", source, position });
      return reply.type === "completed" ? reply.entries : [];
    },
    /** Terminates the language worker and drops pending requests. */
    destroy(): void {
      worker.terminate();
      pending.clear();
    },
  };
}
