import ts from "typescript";
import {
  MEMORY_LIMIT,
  STRING_LIMIT,
  fromPlain,
  serializedSize,
  toPlain,
} from "./serialize";
import {
  ScriptArray,
  ScriptFunction,
  ScriptHalt,
  ScriptIntent,
  ScriptMap,
  ScriptNative,
  ScriptObject,
  ScriptSet,
  Scope,
  strictEquals,
  toNumber,
  toStringValue,
  truthy,
  typeName,
  type Binding,
  type NativeCaller,
  type ScriptValue,
} from "./value";
import { readGlobal, readProperty, writeProperty } from "./builtins";
import type { CompiledProgram, ScriptDiagnostic } from "./validate";

/** The maximum number of AST visits allowed in one evaluation. */
export const STEP_LIMIT = 5_000;
/** The maximum user-function call depth in one evaluation. */
export const CALL_DEPTH_LIMIT = 200;

/** The outcome of one module instantiation or evaluation. */
export interface RunOutcome {
  intent: ScriptIntent | null;
  logs: string[];
  error: ScriptDiagnostic | null;
  halted: boolean;
  line: number;
  steps: number;
}

/** A completion raised while executing a statement. */
type Completion =
  | { type: "normal" }
  | { type: "return"; value: ScriptValue }
  | { type: "break" }
  | { type: "continue" };

/** A successful normal completion shared by all statements. */
const NORMAL: Completion = { type: "normal" };

/**
 * One robot's module instance. Holds the per-robot top-level bindings, memory,
 * and PRNG state; compiling the same source twice still produces isolated
 * instances.
 */
export class ModuleInstance {
  readonly globals = new Scope();
  memory = new ScriptObject();
  randomState: number;
  logs: string[] = [];
  error: ScriptDiagnostic | null = null;
  lastLine = 0;
  steps = 0;
  private logWindow = -1;
  private logCount = 0;

  /** Builds the module, hoists helpers, initializes state, and restores a save. */
  constructor(
    readonly program: CompiledProgram,
    seed: number,
    memory?: unknown,
    globals?: Record<string, unknown>
  ) {
    this.randomState = (seed ^ 0x9e3779b9) >>> 0;
    this.hoistFunctions(program.sourceFile.statements, this.globals);
    this.initialize(program, globals);
    if (memory !== undefined && memory !== null) {
      this.memory = asObject(fromPlain(memory));
    }
  }

  /** Restores saved top-level bindings after the normal initializer pass. */
  private initialize(program: CompiledProgram, saved?: Record<string, unknown>): void {
    try {
      const interpreter = new Interpreter(this, undefined);
      for (const binding of program.topLevel) {
        let value: ScriptValue = undefined;
        if (binding.initializer !== null) {
          value = interpreter.evalExpression(binding.initializer, this.globals);
        }
        this.globals.define(binding.name, value, binding.constant);
      }
      this.steps = interpreter.steps;
      if (saved !== undefined) {
        for (const [name, plain] of Object.entries(saved)) {
          const owner = this.globals.owner(name);
          if (owner !== null) {
            owner.define(name, fromPlain(plain), owner.find(name)?.constant ?? false);
          }
        }
      }
    } catch (error) {
      this.error = toDiagnostic(error, 1);
    }
  }

  /** Hoists function declarations so helpers can be called in any order. */
  private hoistFunctions(statements: readonly ts.Statement[], scope: Scope): void {
    for (const statement of statements) {
      if (!ts.isFunctionDeclaration(statement) || statement.name === undefined) {
        continue;
      }
      const fn = this.makeFunction(statement, scope);
      scope.define(statement.name.text, fn, true);
    }
  }

  /** Builds one closure from a function declaration or expression. */
  makeFunction(
    node: ts.FunctionLikeDeclaration,
    closure: Scope
  ): ScriptFunction {
    const params: string[] = [];
    for (const parameter of node.parameters) {
      if (!ts.isIdentifier(parameter.name)) {
        continue;
      }
      params.push(parameter.name.text);
    }
    const body = node.body;
    if (body === undefined) {
      throw new ScriptHalt("Function has no body", 1, 1);
    }
    return new ScriptFunction(
      ts.isFunctionDeclaration(node) && node.name !== undefined ? node.name.text : "function",
      params,
      body,
      closure,
      node
    );
  }

  /** Serializes top-level user state for a save file. */
  serializeGlobals(): Record<string, unknown> {
    const record: Record<string, unknown> = {};
    for (const [name, value] of this.globals.ownBindings(false)) {
      try {
        record[name] = toPlain(value);
      } catch {
        // Unsupported values reset instead of breaking the save.
      }
    }
    return record;
  }

  /** Serializes memory for a save file. */
  serializeMemory(): unknown {
    try {
      return toPlain(this.memory);
    } catch {
      return {};
    }
  }

  /** Runs main once against a frozen context and returns its intent. */
  run(context: ScriptObject): RunOutcome {
    this.logs = [];
    this.lastLine = 0;
    if (this.error !== null) {
      return {
        intent: null,
        logs: [],
        error: this.error,
        halted: true,
        line: this.error.line,
        steps: 0,
      };
    }

    const interpreter = new Interpreter(this, context);
    try {
      const main = this.globals.find("main")?.value;
      if (!(main instanceof ScriptFunction)) {
        throw new ScriptHalt("No main function", 1, 1);
      }
      const result = interpreter.callFunction(main, [context], context);
      if (result !== null && result !== undefined && !(result instanceof ScriptIntent)) {
        throw new ScriptHalt(
          `main must return Intent | null, got ${typeName(result)}`,
          interpreter.currentLine,
          1
        );
      }
      this.steps = interpreter.steps;
      this.checkLimits();
      return {
        intent: (result as ScriptIntent | null | undefined) ?? null,
        logs: [...this.logs],
        error: null,
        halted: false,
        line: interpreter.currentLine,
        steps: interpreter.steps,
      };
    } catch (error) {
      this.error = toDiagnostic(error, interpreter.currentLine);
      this.steps = interpreter.steps;
      return {
        intent: null,
        logs: [...this.logs],
        error: this.error,
        halted: true,
        line: interpreter.currentLine,
        steps: interpreter.steps,
      };
    }
  }

  /** Appends one rate-limited log line from user code. */
  pushLog(message: string, tick: number): void {
    if (this.logWindow < 0 || tick - this.logWindow >= 20) {
      this.logWindow = tick;
      this.logCount = 0;
    }
    if (this.logCount >= 20) {
      return;
    }
    this.logCount += 1;
    if (message.length > STRING_LIMIT) {
      throw new ScriptHalt(`Log line exceeds ${STRING_LIMIT} characters`, this.lastLine, 1);
    }
    this.logs.push(message);
    if (this.logs.length > 50) {
      this.logs.shift();
    }
  }

  /** Advances the per-robot PRNG with a deterministic mulberry32 step. */
  nextRandom(): number {
    this.randomState = (this.randomState + 0x6d2b79f5) >>> 0;
    let value = this.randomState;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  }

  /** Enforces the memory and top-level-state caps after a call. */
  private checkLimits(): void {
    if (serializedSize(this.memory) > MEMORY_LIMIT) {
      throw new ScriptHalt("ctx.memory exceeds the 1 KB limit", this.lastLine, 1);
    }
    const state = new ScriptObject();
    for (const [name, value] of this.globals.ownBindings(false)) {
      state.props.set(name, value);
    }
    if (serializedSize(state) > MEMORY_LIMIT) {
      throw new ScriptHalt("Top-level state exceeds the 1 KB limit", this.lastLine, 1);
    }
  }
}

/**
 * Tree-walking interpreter over the validated TypeScript AST. It never calls
 * host JavaScript on behalf of user code except through explicit native
 * functions, and it counts every node against a hard per-call budget.
 */
class Interpreter implements NativeCaller {
  steps = 0;
  callDepth = 0;
  currentLine = 1;

  /** Creates an evaluator for one module and one frozen context snapshot. */
  constructor(
    readonly module: ModuleInstance,
    readonly context: ScriptObject | undefined
  ) {}

  /** Raises a halt at the current source line. */
  halt(message: string): never {
    throw new ScriptHalt(message, this.currentLine, 1);
  }

  /** Converts a value to a number or halts with a friendly message. */
  number(value: ScriptValue, where: string): number {
    const result = toNumber(value);
    if (Number.isNaN(result) && value !== "NaN") {
      this.halt(`${where} expected a number, got ${typeName(value)}`);
    }
    return result;
  }

  /** Converts a value to a string or halts with a friendly message. */
  string(value: ScriptValue, where: string): string {
    if (value === null || value === undefined) {
      this.halt(`${where} expected a string, got ${typeName(value)}`);
    }
    return toStringValue(value);
  }

  /** Counts one AST node and halts when the per-call budget is exhausted. */
  private step(node: ts.Node): void {
    this.steps += 1;
    if (this.steps > STEP_LIMIT) {
      throw new ScriptHalt(
        `Execution budget exceeded (${STEP_LIMIT} AST nodes)`,
        this.currentLine,
        1
      );
    }
    const line = this.module.program.sourceFile.getLineAndCharacterOfPosition(
      node.getStart(this.module.program.sourceFile)
    );
    this.currentLine = line.line + 1;
    this.module.lastLine = this.currentLine;
  }

  /** Evaluates one expression against a lexical scope. */
  evalExpression(node: ts.Expression, scope: Scope): ScriptValue {
    this.step(node);

    if (ts.isNumericLiteral(node)) {
      return Number(node.text);
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      return this.checkString(node.text);
    }
    if (node.kind === ts.SyntaxKind.TrueKeyword) {
      return true;
    }
    if (node.kind === ts.SyntaxKind.FalseKeyword) {
      return false;
    }
    if (node.kind === ts.SyntaxKind.NullKeyword) {
      return null;
    }
    if (ts.isIdentifier(node)) {
      const binding = scope.find(node.text);
      if (binding !== undefined) {
        return binding.value;
      }
      const global = readGlobal(node.text);
      if (global !== undefined || node.text === "undefined") {
        return global;
      }
      return this.halt(`\`${node.text}\` is not defined`);
    }
    if (ts.isParenthesizedExpression(node)) {
      return this.evalExpression(node.expression, scope);
    }
    if (ts.isTemplateExpression(node)) {
      let text = node.head.text;
      for (const span of node.templateSpans) {
        text += toStringValue(this.evalExpression(span.expression, scope)) + span.literal.text;
      }
      return this.checkString(text);
    }
    if (ts.isPropertyAccessExpression(node)) {
      const target = this.evalExpression(node.expression, scope);
      return readProperty(this, target, node.name.text, node.questionDotToken !== undefined);
    }
    if (ts.isElementAccessExpression(node)) {
      const target = this.evalExpression(node.expression, scope);
      const key = toStringValue(this.evalExpression(node.argumentExpression, scope));
      return readProperty(this, target, key, node.questionDotToken !== undefined);
    }
    if (ts.isCallExpression(node)) {
      return this.evalCall(node, scope);
    }
    if (ts.isTypeOfExpression(node)) {
      if (ts.isIdentifier(node.expression)) {
        const binding = scope.find(node.expression.text);
        if (binding === undefined && !isKnownGlobal(node.expression.text)) {
          return "undefined";
        }
      }
      return typeName(this.evalExpression(node.expression, scope));
    }
    if (ts.isPrefixUnaryExpression(node)) {
      return this.evalPrefix(node, scope);
    }
    if (ts.isPostfixUnaryExpression(node)) {
      return this.evalPostfix(node, scope);
    }
    if (ts.isBinaryExpression(node)) {
      return this.evalBinary(node, scope);
    }
    if (ts.isConditionalExpression(node)) {
      return truthy(this.evalExpression(node.condition, scope))
        ? this.evalExpression(node.whenTrue, scope)
        : this.evalExpression(node.whenFalse, scope);
    }
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      return this.module.makeFunction(node, scope);
    }
    if (ts.isObjectLiteralExpression(node)) {
      return this.evalObject(node, scope);
    }
    if (ts.isArrayLiteralExpression(node)) {
      return this.evalArray(node, scope);
    }
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) {
      return this.evalExpression(node.expression, scope);
    }
    if (ts.isNonNullExpression(node)) {
      return this.evalExpression(node.expression, scope);
    }
    if (ts.isNewExpression(node)) {
      return this.evalNew(node, scope);
    }
    return this.halt(`Unsupported expression: ${ts.SyntaxKind[node.kind]}`);
  }

  /** Evaluates a call, preserving the receiver for method-style natives. */
  private evalCall(node: ts.CallExpression, scope: Scope): ScriptValue {
    let callee: ScriptValue;
    let thisValue: ScriptValue = undefined;
    if (ts.isPropertyAccessExpression(node.expression)) {
      const base = this.evalExpression(node.expression.expression, scope);
      if ((base === null || base === undefined) && node.expression.questionDotToken !== undefined) {
        return undefined;
      }
      thisValue = base;
      callee = readProperty(this, base, node.expression.name.text, node.expression.questionDotToken !== undefined);
    } else if (ts.isElementAccessExpression(node.expression)) {
      const base = this.evalExpression(node.expression.expression, scope);
      if ((base === null || base === undefined) && node.expression.questionDotToken !== undefined) {
        return undefined;
      }
      const key = toStringValue(this.evalExpression(node.expression.argumentExpression, scope));
      thisValue = base;
      callee = readProperty(this, base, key, node.expression.questionDotToken !== undefined);
    } else {
      callee = this.evalExpression(node.expression, scope);
    }

    if ((callee === null || callee === undefined) && node.questionDotToken !== undefined) {
      return undefined;
    }
    const args = node.arguments.map((argument) => this.evalExpression(argument, scope));
    if (callee instanceof ScriptFunction) {
      return this.callFunction(callee, args, thisValue);
    }
    if (callee instanceof ScriptNative) {
      return callee.impl(this, args, thisValue);
    }
    return this.halt(`Value is not callable (${typeName(callee)})`);
  }

  /** Calls a player closure with a fresh scope and the shared call-depth cap. */
  callFunction(
    fn: ScriptFunction,
    args: readonly ScriptValue[],
    _thisValue: ScriptValue
  ): ScriptValue {
    this.callDepth += 1;
    if (this.callDepth > CALL_DEPTH_LIMIT) {
      this.halt(`Call depth exceeded (${CALL_DEPTH_LIMIT})`);
    }
    const scope = new Scope(fn.closure);
    this.hoistBlock(fn.body, scope);
    for (let index = 0; index < fn.params.length; index += 1) {
      scope.define(fn.params[index], args[index]);
    }
    try {
      if (ts.isBlock(fn.body)) {
        const completion = this.execStatements(fn.body.statements, scope);
        return completion.type === "return" ? completion.value : undefined;
      }
      return this.evalExpression(fn.body, scope);
    } finally {
      this.callDepth -= 1;
    }
  }

  /** Hoists function declarations from a block into a scope. */
  private hoistBlock(body: ts.Block | ts.Expression, scope: Scope): void {
    if (!ts.isBlock(body)) {
      return;
    }
    for (const statement of body.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
        scope.define(statement.name.text, this.module.makeFunction(statement, scope), true);
      }
    }
  }

  /** Evaluates a prefix unary operator. */
  private evalPrefix(node: ts.PrefixUnaryExpression, scope: Scope): ScriptValue {
    if (node.operator === ts.SyntaxKind.ExclamationToken) {
      return !truthy(this.evalExpression(node.operand, scope));
    }
    if (node.operator === ts.SyntaxKind.MinusToken) {
      return -this.number(this.evalExpression(node.operand, scope), "unary -");
    }
    if (node.operator === ts.SyntaxKind.PlusToken) {
      return this.number(this.evalExpression(node.operand, scope), "unary +");
    }
    if (node.operator === ts.SyntaxKind.TildeToken) {
      return ~this.number(this.evalExpression(node.operand, scope), "unary ~");
    }
    if (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken) {
      const current = this.number(this.readTarget(node.operand, scope), "++");
      const next = node.operator === ts.SyntaxKind.PlusPlusToken ? current + 1 : current - 1;
      this.writeTarget(node.operand, next, scope);
      return next;
    }
    return this.halt("Unsupported unary operator");
  }

  /** Evaluates a postfix increment or decrement. */
  private evalPostfix(node: ts.PostfixUnaryExpression, scope: Scope): ScriptValue {
    const current = this.number(this.readTarget(node.operand, scope), "++");
    const next = node.operator === ts.SyntaxKind.PlusPlusToken ? current + 1 : current - 1;
    this.writeTarget(node.operand, next, scope);
    return current;
  }

  /** Evaluates binary operators, including short-circuit logic. */
  private evalBinary(node: ts.BinaryExpression, scope: Scope): ScriptValue {
    const operator = node.operatorToken.kind;
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
      const left = this.evalExpression(node.left, scope);
      return truthy(left) ? this.evalExpression(node.right, scope) : left;
    }
    if (operator === ts.SyntaxKind.BarBarToken) {
      const left = this.evalExpression(node.left, scope);
      return truthy(left) ? left : this.evalExpression(node.right, scope);
    }
    if (operator === ts.SyntaxKind.QuestionQuestionToken) {
      const left = this.evalExpression(node.left, scope);
      return left === null || left === undefined ? this.evalExpression(node.right, scope) : left;
    }
    if (operator === ts.SyntaxKind.EqualsToken) {
      const value = this.evalExpression(node.right, scope);
      this.writeTarget(node.left, value, scope);
      return value;
    }
    if (
      operator === ts.SyntaxKind.PlusEqualsToken ||
      operator === ts.SyntaxKind.MinusEqualsToken ||
      operator === ts.SyntaxKind.AsteriskEqualsToken ||
      operator === ts.SyntaxKind.SlashEqualsToken ||
      operator === ts.SyntaxKind.PercentEqualsToken
    ) {
      const left = this.evalExpression(node.left, scope);
      const right = this.evalExpression(node.right, scope);
      const value = this.applyBinary(operator, left, right);
      this.writeTarget(node.left, value, scope);
      return value;
    }
    const left = this.evalExpression(node.left, scope);
    const right = this.evalExpression(node.right, scope);
    return this.applyBinary(operator, left, right);
  }

  /** Applies a non-short-circuit binary operator. */
  private applyBinary(operator: ts.SyntaxKind, left: ScriptValue, right: ScriptValue): ScriptValue {
    switch (operator) {
      case ts.SyntaxKind.PlusToken:
      case ts.SyntaxKind.PlusEqualsToken:
        if (typeof left === "string" || typeof right === "string") {
          return this.checkString(toStringValue(left) + toStringValue(right));
        }
        return this.number(left, "+") + this.number(right, "+");
      case ts.SyntaxKind.MinusToken:
      case ts.SyntaxKind.MinusEqualsToken:
        return this.number(left, "-") - this.number(right, "-");
      case ts.SyntaxKind.AsteriskToken:
      case ts.SyntaxKind.AsteriskEqualsToken:
        return this.number(left, "*") * this.number(right, "*");
      case ts.SyntaxKind.SlashToken:
      case ts.SyntaxKind.SlashEqualsToken:
        return this.number(left, "/") / this.number(right, "/");
      case ts.SyntaxKind.PercentToken:
      case ts.SyntaxKind.PercentEqualsToken:
        return this.number(left, "%") % this.number(right, "%");
      case ts.SyntaxKind.AsteriskAsteriskToken:
        return Math.pow(this.number(left, "**"), this.number(right, "**"));
      case ts.SyntaxKind.LessThanToken:
        return this.number(left, "<") < this.number(right, "<");
      case ts.SyntaxKind.LessThanEqualsToken:
        return this.number(left, "<=") <= this.number(right, "<=");
      case ts.SyntaxKind.GreaterThanToken:
        return this.number(left, ">") > this.number(right, ">");
      case ts.SyntaxKind.GreaterThanEqualsToken:
        return this.number(left, ">=") >= this.number(right, ">=");
      case ts.SyntaxKind.EqualsEqualsEqualsToken:
        return strictEquals(left, right);
      case ts.SyntaxKind.ExclamationEqualsEqualsToken:
        return !strictEquals(left, right);
      case ts.SyntaxKind.EqualsEqualsToken:
        return left === right || (left === null && right === undefined) || (left === undefined && right === null);
      case ts.SyntaxKind.ExclamationEqualsToken:
        return !(left === right || (left === null && right === undefined) || (left === undefined && right === null));
      case ts.SyntaxKind.AmpersandToken:
        return this.number(left, "&") & this.number(right, "&");
      case ts.SyntaxKind.BarToken:
        return this.number(left, "|") | this.number(right, "|");
      case ts.SyntaxKind.CaretToken:
        return this.number(left, "^") ^ this.number(right, "^");
      case ts.SyntaxKind.LessThanLessThanToken:
        return this.number(left, "<<") << this.number(right, "<<");
      case ts.SyntaxKind.GreaterThanGreaterThanToken:
        return this.number(left, ">>") >> this.number(right, ">>");
      case ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken:
        return this.number(left, ">>>") >>> this.number(right, ">>>");
      default:
        return this.halt(`Unsupported operator: ${ts.SyntaxKind[operator]}`);
    }
  }

  /** Builds an object literal with null-prototype semantics. */
  private evalObject(node: ts.ObjectLiteralExpression, scope: Scope): ScriptValue {
    const object = new ScriptObject();
    for (const property of node.properties) {
      if (ts.isPropertyAssignment(property)) {
        const key = propertyName(property.name);
        if (key === null) {
          this.halt("Unsupported object property name");
        }
        object.props.set(key, this.evalExpression(property.initializer, scope));
      } else if (ts.isShorthandPropertyAssignment(property)) {
        const binding = scope.find(property.name.text);
        if (binding === undefined) {
          this.halt(`\`${property.name.text}\` is not defined`);
        }
        object.props.set(property.name.text, binding.value);
      }
    }
    return object;
  }

  /** Builds an array literal and enforces the array budget. */
  private evalArray(node: ts.ArrayLiteralExpression, scope: Scope): ScriptValue {
    const array = new ScriptArray();
    for (const element of node.elements) {
      if (ts.isOmittedExpression(element)) {
        array.items.push(undefined);
        continue;
      }
      array.items.push(this.evalExpression(element, scope));
      if (array.items.length > 10_000) {
        this.halt("Array length exceeds 10000");
      }
    }
    return array;
  }

  /** Builds a Map or Set, the only whitelisted use of `new`. */
  private evalNew(node: ts.NewExpression, _scope: Scope): ScriptValue {
    if (ts.isIdentifier(node.expression)) {
      if (node.expression.text === "Map") {
        return new ScriptMap();
      }
      if (node.expression.text === "Set") {
        return new ScriptSet();
      }
    }
    return this.halt("`new` is only supported for Map and Set");
  }

  /** Reads the current value of an assignment target. */
  private readTarget(node: ts.Expression, scope: Scope): ScriptValue {
    if (ts.isIdentifier(node)) {
      const binding = scope.find(node.text);
      if (binding === undefined) {
        this.halt(`\`${node.text}\` is not defined`);
      }
      return binding.value;
    }
    if (ts.isPropertyAccessExpression(node)) {
      return readProperty(
        this,
        this.evalExpression(node.expression, scope),
        node.name.text,
        node.questionDotToken !== undefined
      );
    }
    if (ts.isElementAccessExpression(node)) {
      return readProperty(
        this,
        this.evalExpression(node.expression, scope),
        toStringValue(this.evalExpression(node.argumentExpression, scope)),
        false
      );
    }
    return this.halt("Invalid assignment target");
  }

  /** Writes a value to an identifier or member target. */
  private writeTarget(node: ts.Expression, value: ScriptValue, scope: Scope): void {
    if (ts.isIdentifier(node)) {
      const owner = scope.owner(node.text);
      if (owner === null) {
        this.halt(`\`${node.text}\` is not defined`);
      }
      const binding = owner.find(node.text) as Binding;
      if (binding.constant) {
        this.halt(`Cannot assign to constant \`${node.text}\``);
      }
      owner.assign(node.text, value);
      return;
    }
    if (ts.isPropertyAccessExpression(node)) {
      const target = this.evalExpression(node.expression, scope);
      writeProperty(this, target, node.name.text, value);
      return;
    }
    if (ts.isElementAccessExpression(node)) {
      const target = this.evalExpression(node.expression, scope);
      const key = toStringValue(this.evalExpression(node.argumentExpression, scope));
      writeProperty(this, target, key, value);
      return;
    }
    this.halt("Invalid assignment target");
  }

  /** Executes a statement and returns its completion. */
  execStatement(node: ts.Statement, scope: Scope): Completion {
    this.step(node);
    if (ts.isBlock(node)) {
      return this.execStatements(node.statements, new Scope(scope));
    }
    if (ts.isVariableStatement(node)) {
      const constant = (node.declarationList.flags & ts.NodeFlags.Const) !== 0;
      for (const declaration of node.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) {
          continue;
        }
        const value =
          declaration.initializer === undefined
            ? undefined
            : this.evalExpression(declaration.initializer, scope);
        scope.define(declaration.name.text, value, constant);
      }
      return NORMAL;
    }
    if (ts.isExpressionStatement(node)) {
      this.evalExpression(node.expression, scope);
      return NORMAL;
    }
    if (ts.isIfStatement(node)) {
      if (truthy(this.evalExpression(node.expression, scope))) {
        return this.execStatement(node.thenStatement, scope);
      }
      if (node.elseStatement !== undefined) {
        return this.execStatement(node.elseStatement, scope);
      }
      return NORMAL;
    }
    if (ts.isWhileStatement(node)) {
      while (truthy(this.evalExpression(node.expression, scope))) {
        const completion = this.execStatement(node.statement, scope);
        if (completion.type === "break") {
          break;
        }
        if (completion.type === "return" || completion.type === "continue") {
          if (completion.type === "return") {
            return completion;
          }
        }
      }
      return NORMAL;
    }
    if (ts.isDoStatement(node)) {
      do {
        const completion = this.execStatement(node.statement, scope);
        if (completion.type === "break") {
          break;
        }
        if (completion.type === "return") {
          return completion;
        }
      } while (truthy(this.evalExpression(node.expression, scope)));
      return NORMAL;
    }
    if (ts.isForStatement(node)) {
      const loopScope = new Scope(scope);
      if (node.initializer !== undefined) {
        if (ts.isVariableDeclarationList(node.initializer)) {
          const constant = (node.initializer.flags & ts.NodeFlags.Const) !== 0;
          for (const declaration of node.initializer.declarations) {
            if (!ts.isIdentifier(declaration.name)) {
              continue;
            }
            loopScope.define(
              declaration.name.text,
              declaration.initializer === undefined
                ? undefined
                : this.evalExpression(declaration.initializer, loopScope),
              constant
            );
          }
        } else {
          this.evalExpression(node.initializer, loopScope);
        }
      }
      while (node.condition === undefined || truthy(this.evalExpression(node.condition, loopScope))) {
        const completion = this.execStatement(node.statement, loopScope);
        if (completion.type === "break") {
          break;
        }
        if (completion.type === "return") {
          return completion;
        }
        if (node.incrementor !== undefined) {
          this.evalExpression(node.incrementor, loopScope);
        }
      }
      return NORMAL;
    }
    if (ts.isForOfStatement(node)) {
      const iterable = this.evalExpression(node.expression, scope);
      let items: readonly ScriptValue[];
      if (iterable instanceof ScriptArray) {
        items = iterable.items.slice();
      } else if (typeof iterable === "string") {
        items = [...iterable];
      } else {
        return this.halt("for...of expects an array or string");
      }
      for (const item of items) {
        const loopScope = new Scope(scope);
        if (ts.isVariableDeclarationList(node.initializer)) {
          const declaration = node.initializer.declarations[0];
          if (declaration !== undefined && ts.isIdentifier(declaration.name)) {
            loopScope.define(
              declaration.name.text,
              item,
              (node.initializer.flags & ts.NodeFlags.Const) !== 0
            );
          }
        } else {
          this.writeTarget(node.initializer, item, loopScope);
        }
        const completion = this.execStatement(node.statement, loopScope);
        if (completion.type === "break") {
          break;
        }
        if (completion.type === "return") {
          return completion;
        }
      }
      return NORMAL;
    }
    if (ts.isSwitchStatement(node)) {
      const value = this.evalExpression(node.expression, scope);
      let matched = false;
      for (const clause of node.caseBlock.clauses) {
        if (!matched && ts.isCaseClause(clause)) {
          matched = strictEquals(value, this.evalExpression(clause.expression, scope));
        }
        if (!matched && ts.isDefaultClause(clause)) {
          matched = true;
        }
        if (matched) {
          const completion = this.execStatements(clause.statements, scope);
          if (completion.type === "break") {
            return NORMAL;
          }
          if (completion.type !== "normal") {
            return completion;
          }
        }
      }
      return NORMAL;
    }
    if (ts.isBreakStatement(node)) {
      return { type: "break" };
    }
    if (ts.isContinueStatement(node)) {
      return { type: "continue" };
    }
    if (ts.isReturnStatement(node)) {
      return {
        type: "return",
        value: node.expression === undefined ? undefined : this.evalExpression(node.expression, scope),
      };
    }
    if (ts.isFunctionDeclaration(node)) {
      return NORMAL;
    }
    if (ts.isEmptyStatement(node)) {
      return NORMAL;
    }
    return this.halt(`Unsupported statement: ${ts.SyntaxKind[node.kind]}`);
  }

  /** Executes a list of statements until one produces a non-normal completion. */
  private execStatements(statements: readonly ts.Statement[], scope: Scope): Completion {
    for (const statement of statements) {
      const completion = this.execStatement(statement, scope);
      if (completion.type !== "normal") {
        return completion;
      }
    }
    return NORMAL;
  }

  /** Enforces the string budget after concatenation or template expansion. */
  private checkString(value: string): string {
    if (value.length > STRING_LIMIT) {
      this.halt(`String length exceeds ${STRING_LIMIT} characters`);
    }
    return value;
  }
}

/** Reads an object/array literal property name without computed expressions. */
function propertyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return null;
}

/** True when a name is one of the interpreter's built-in globals. */
function isKnownGlobal(name: string): boolean {
  return readGlobal(name) !== undefined || name === "undefined";
}

/** Converts any thrown value into a user-facing diagnostic. */
function toDiagnostic(error: unknown, fallbackLine: number): ScriptDiagnostic {
  if (error instanceof ScriptHalt) {
    return { message: error.message, line: error.line, column: error.column };
  }
  if (error instanceof Error) {
    return { message: error.message, line: fallbackLine, column: 1 };
  }
  return { message: String(error), line: fallbackLine, column: 1 };
}

/** Narrows a restored value to an object, creating one when the save is odd. */
function asObject(value: ScriptValue): ScriptObject {
  return value instanceof ScriptObject ? value : new ScriptObject();
}
