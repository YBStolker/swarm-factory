/** One type-check diagnostic from the language worker. */
export interface LangDiagnostic {
  message: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  severity: "error" | "warning" | "info";
}

/** One function shown in the editor outline. */
export interface LangOutlineEntry {
  name: string;
  line: number;
  kind: "main" | "function";
}

/** One autocomplete suggestion. */
export interface LangCompletion {
  label: string;
  kind: string;
  detail: string;
}

/** Requests the worker accepts. */
export type LangRequest =
  | { id: number; type: "check"; source: string }
  | { id: number; type: "complete"; source: string; position: number }
  | { id: number; type: "format"; source: string }
  | { id: number; type: "hover"; source: string; position: number };

/** Replies the worker sends back. */
export type LangReply =
  | {
      id: number;
      type: "checked";
      diagnostics: LangDiagnostic[];
      outline: LangOutlineEntry[];
    }
  | { id: number; type: "completed"; entries: LangCompletion[] }
  | { id: number; type: "formatted"; source: string }
  | { id: number; type: "hovered"; documentation: string | null };
