import { parse } from "acorn";
import { GoroSyntaxError } from "./errors.js";

/** Parse source with Acorn into an ESTree Program. */
export function parseSource(source, options = {}) {
  try {
    return parse(source, {
      ecmaVersion: "latest",
      sourceType: "script",
      locations: true,
      allowHashBang: true,
    });
  } catch (error) {
    if (error && error.loc) {
      const reason = String(error.message).replace(/\s*\(\d+:\d+\)$/, "");
      throw new GoroSyntaxError(reason, error.loc.line, error.loc.column + 1);
    }
    throw error;
  }
}

/** Compile a Program AST into the root bytecode unit. */
export function compileProgram(ast) {
  const compiler = new Compiler("<main>");
  compiler.isProgram = true;
  compiler.compileStatements(ast.body);
  compiler.emit("PUSH_UNDEFINED");
  compiler.emit("RETURN");
  return compiler.unit();
}

export function compileSource(source) {
  return compileProgram(parseSource(source));
}

/**
 * Stack-bytecode compiler. Operand stacks live in VM frames; the compiler owns
 * only lexical scope depth, jump fixups and try-handler depth for clean exits.
 */
export class Compiler {
  constructor(name = "anonymous") {
    this.name = name;
    this.code = [];
    this.constants = [];
    this.children = [];
    this.scopeDepth = 0;
    this.tryDepth = 0;
    this.loopStack = [];
    this.tempCounter = 0;
    this.isArrow = false;
    this.isProgram = false;
    this.arity = 0;
    this.ast = null;
  }

  unit() {
    return {
      name: this.name,
      code: this.code,
      constants: this.constants,
      children: this.children,
      isArrow: this.isArrow,
      isProgram: this.isProgram,
      arity: this.arity,
      ast: this.ast,
    };
  }

  error(node, message) {
    const line = node?.loc?.start?.line ?? null;
    const column = node?.loc?.start?.column == null ? null : node.loc.start.column + 1;
    throw new GoroSyntaxError(message, line, column);
  }

  emit(op, a, b) {
    const instruction = { op };
    if (a !== undefined) instruction.a = a;
    if (b !== undefined) instruction.b = b;
    this.code.push(instruction);
    return instruction;
  }

  patch(instruction, target = this.code.length) {
    instruction.a = target;
    return instruction;
  }

  addConst(value) {
    this.constants.push(value);
    return this.constants.length - 1;
  }

  emitConst(value) {
    this.emit("LOAD_CONST", this.addConst(value));
  }

  addChild(unit) {
    this.children.push(unit);
    return this.children.length - 1;
  }

  temp(prefix = "tmp") {
    return `__goro_${prefix}_${this.tempCounter++}`;
  }

  compileStatements(statements) {
    for (const statement of statements) this.compileStatement(statement);
  }

  compileFunction(node, explicitName = null) {
    if (node.async) this.error(node, "async functions are not supported yet");
    if (node.generator) this.error(node, "generator functions are not supported yet");
    const child = new Compiler(explicitName || node.id?.name || "anonymous");
    child.isArrow = node.type === "ArrowFunctionExpression";
    child.arity = node.params.length;
    child.ast = node;
    child.compileParams(node.params);
    if (node.body.type === "BlockStatement") {
      child.emit("PUSH_SCOPE");
      child.scopeDepth++;
      child.compileStatements(node.body.body);
      child.scopeDepth--;
      child.emit("POP_SCOPE", 1);
      child.emit("PUSH_UNDEFINED");
      child.emit("RETURN");
    } else {
      child.compileExpr(node.body);
      child.emit("RETURN");
    }
    return child.unit();
  }

  compileParams(params) {
    for (let i = 0; i < params.length; i++) {
      const param = params[i];
      if (param.type === "RestElement") {
        this.emit("ARG_REST", i);
        this.bindPattern(param.argument, "let");
        break;
      }
      this.emit("ARG", i);
      this.bindPattern(param, "let");
    }
  }

  /**
   * Bind the value on top of the stack to a binding pattern and consume it.
   * Supports identifiers, defaults, array/object destructuring and rest arrays.
   */
  bindPattern(pattern, kind = "let") {
    switch (pattern.type) {
      case "Identifier":
        this.emit("DEFINE", { name: pattern.name, kind });
        return;
      case "AssignmentPattern": {
        this.emit("DUP");
        this.emit("PUSH_UNDEFINED");
        this.emit("BINARY", "===");
        const definedJump = this.emit("JUMP_IF_FALSE", null);
        this.emit("POP");
        this.compileExpr(pattern.right);
        this.patch(definedJump);
        this.bindPattern(pattern.left, kind);
        return;
      }
      case "ArrayPattern": {
        const temp = this.temp("array");
        this.emit("DEFINE", { name: temp, kind: "let" });
        pattern.elements.forEach((element, index) => {
          if (!element) return;
          if (element.type === "RestElement") {
            this.emit("LOAD", temp);
            this.emit("ARRAY_SLICE_FROM", index);
            this.bindPattern(element.argument, kind);
          } else {
            this.emit("LOAD", temp);
            this.emitConst(index);
            this.emit("GET_INDEX");
            this.bindPattern(element, kind);
          }
        });
        return;
      }
      case "ObjectPattern": {
        const temp = this.temp("object");
        this.emit("DEFINE", { name: temp, kind: "let" });
        for (const property of pattern.properties) {
          if (property.type === "RestElement") this.error(property, "object rest patterns are not supported yet");
          this.emit("LOAD", temp);
          if (property.computed) {
            this.compileExpr(property.key);
            this.emit("GET_INDEX");
          } else {
            this.emit("GET_PROP", this.propertyKeyName(property.key));
          }
          this.bindPattern(property.value, kind);
        }
        return;
      }
      case "RestElement":
        this.bindPattern(pattern.argument, kind);
        return;
      case "MemberExpression":
        this.error(pattern, "member expressions cannot be binding targets");
        return;
      default:
        this.error(pattern, `Unsupported binding pattern: ${pattern.type}`);
    }
  }

  propertyKeyName(keyNode) {
    if (keyNode.type === "Identifier") return keyNode.name;
    if (keyNode.type === "PrivateIdentifier") this.error(keyNode, "private fields are not supported");
    if (keyNode.type === "Literal") {
      if (keyNode.value === null) return "null";
      if (typeof keyNode.value === "string" || typeof keyNode.value === "number") return String(keyNode.value);
    }
    this.error(keyNode, "Unsupported property key");
  }

  compileVariableDeclaration(node) {
    const kind = node.kind === "const" ? "const" : "let";
    for (const declarator of node.declarations) {
      if (declarator.init) this.compileExpr(declarator.init);
      else {
        if (node.kind === "const") this.error(declarator, "Missing initializer in const declaration");
        this.emit("PUSH_UNDEFINED");
      }
      this.bindPattern(declarator.id, kind);
    }
  }

  emitLeave(targetScopeDepth, targetTryDepth) {
    const tryCount = this.tryDepth - targetTryDepth;
    if (tryCount > 0) this.emit("POP_TRY", tryCount);
    const scopeCount = this.scopeDepth - targetScopeDepth;
    if (scopeCount > 0) this.emit("POP_SCOPE", scopeCount);
  }

  makeLoopContext(extra = {}) {
    return {
      breakJumps: [],
      continueJumps: [],
      breakScope: this.scopeDepth,
      breakTry: this.tryDepth,
      continueScope: this.scopeDepth,
      continueTry: this.tryDepth,
      canContinue: true,
      ...extra,
    };
  }

  patchLoopJumps(ctx, continueTarget, breakTarget) {
    for (const jump of ctx.continueJumps) this.patch(jump, continueTarget);
    for (const jump of ctx.breakJumps) this.patch(jump, breakTarget);
  }

  currentLoop(canContinue = false) {
    for (let i = this.loopStack.length - 1; i >= 0; i--) {
      if (!canContinue || this.loopStack[i].canContinue) return this.loopStack[i];
    }
    return null;
  }

  compileStatement(node) {
    switch (node.type) {
      case "ExpressionStatement":
        this.compileExpr(node.expression);
        this.emit("POP");
        return;
      case "EmptyStatement":
      case "DebuggerStatement":
        return;
      case "BlockStatement":
        this.emit("PUSH_SCOPE");
        this.scopeDepth++;
        this.compileStatements(node.body);
        this.scopeDepth--;
        this.emit("POP_SCOPE", 1);
        return;
      case "VariableDeclaration":
        this.compileVariableDeclaration(node);
        return;
      case "FunctionDeclaration": {
        if (!node.id) this.error(node, "Function declarations need a name");
        const index = this.addChild(this.compileFunction(node, node.id.name));
        this.emit("CLOSURE", index);
        this.emit("DEFINE", { name: node.id.name, kind: "let" });
        return;
      }
      case "IfStatement": {
        this.compileExpr(node.test);
        const alternateJump = this.emit("JUMP_IF_FALSE", null);
        this.compileStatement(node.consequent);
        if (node.alternate) {
          const endJump = this.emit("JUMP", null);
          this.patch(alternateJump);
          this.compileStatement(node.alternate);
          this.patch(endJump);
        } else {
          this.patch(alternateJump);
        }
        return;
      }
      case "WhileStatement": {
        const ctx = this.makeLoopContext();
        this.loopStack.push(ctx);
        const testIp = this.code.length;
        this.compileExpr(node.test);
        const endJump = this.emit("JUMP_IF_FALSE", null);
        this.compileStatement(node.body);
        this.emit("JUMP", testIp);
        const breakTarget = this.code.length;
        this.patch(endJump, breakTarget);
        this.patchLoopJumps(ctx, testIp, breakTarget);
        this.loopStack.pop();
        return;
      }
      case "DoWhileStatement": {
        const ctx = this.makeLoopContext();
        this.loopStack.push(ctx);
        const bodyIp = this.code.length;
        this.compileStatement(node.body);
        const testIp = this.code.length;
        this.compileExpr(node.test);
        this.emit("JUMP_IF_TRUE", bodyIp);
        const breakTarget = this.code.length;
        this.patchLoopJumps(ctx, testIp, breakTarget);
        this.loopStack.pop();
        return;
      }
      case "ForStatement": {
        const outerScope = this.scopeDepth;
        const outerTry = this.tryDepth;
        this.emit("PUSH_SCOPE");
        this.scopeDepth++;
        if (node.init) {
          if (node.init.type === "VariableDeclaration") this.compileVariableDeclaration(node.init);
          else {
            this.compileExpr(node.init);
            this.emit("POP");
          }
        }
        const ctx = this.makeLoopContext({ breakScope: outerScope, breakTry: outerTry, continueScope: this.scopeDepth });
        this.loopStack.push(ctx);
        const testIp = this.code.length;
        // `for (let i = ...)` gets a fresh per-iteration binding (closures keep it).
        this.emit("CLONE_ENV");
        let endJump = null;
        if (node.test) {
          this.compileExpr(node.test);
          endJump = this.emit("JUMP_IF_FALSE", null);
        }
        this.compileStatement(node.body);
        const continueIp = this.code.length;
        // Copy again before update: closures keep the iteration's old binding.
        this.emit("CLONE_ENV");
        if (node.update) {
          this.compileExpr(node.update);
          this.emit("POP");
        }
        this.emit("JUMP", testIp);
        const normalExit = this.code.length;
        this.emit("POP_SCOPE", 1);
        const breakTarget = this.code.length;
        if (endJump) this.patch(endJump, normalExit);
        this.patchLoopJumps(ctx, continueIp, breakTarget);
        this.loopStack.pop();
        this.scopeDepth--;
        return;
      }
      case "ForOfStatement": {
        if (node.await) this.error(node, "for-await is not supported yet");
        if (node.left.type !== "VariableDeclaration") this.error(node, "for-of currently requires a declaration on the left");
        const declaration = node.left;
        if (declaration.declarations.length !== 1) this.error(node, "for-of requires exactly one declarator");
        const outerScope = this.scopeDepth;
        const outerTry = this.tryDepth;
        this.emit("PUSH_SCOPE");
        this.scopeDepth++;
        const iterTemp = this.temp("iter");
        const indexTemp = this.temp("index");
        this.compileExpr(node.right);
        this.emit("DEFINE", { name: iterTemp, kind: "let" });
        this.emitConst(0);
        this.emit("DEFINE", { name: indexTemp, kind: "let" });
        const testIp = this.code.length;
        this.emit("LOAD", indexTemp);
        this.emit("LOAD", iterTemp);
        this.emit("GET_PROP", "length");
        this.emit("BINARY", "<");
        const endJump = this.emit("JUMP_IF_FALSE", null);
        const ctx = this.makeLoopContext({
          breakScope: outerScope,
          breakTry: outerTry,
          continueScope: this.scopeDepth,
          continueTry: this.tryDepth,
        });
        this.loopStack.push(ctx);
        this.emit("PUSH_SCOPE");
        this.scopeDepth++;
        this.emit("LOAD", iterTemp);
        this.emit("LOAD", indexTemp);
        this.emit("GET_INDEX");
        this.bindPattern(declaration.declarations[0].id, declaration.kind === "const" ? "const" : "let");
        this.compileStatement(node.body);
        this.scopeDepth--;
        this.emit("POP_SCOPE", 1);
        const continueIp = this.code.length;
        this.emit("LOAD", indexTemp);
        this.emitConst(1);
        this.emit("BINARY", "+");
        this.emit("STORE", indexTemp);
        this.emit("POP");
        this.emit("JUMP", testIp);
        const normalExit = this.code.length;
        this.emit("POP_SCOPE", 1);
        const breakTarget = this.code.length;
        this.patch(endJump, normalExit);
        this.patchLoopJumps(ctx, continueIp, breakTarget);
        this.loopStack.pop();
        this.scopeDepth--;
        return;
      }
      case "ForInStatement":
        this.error(node, "for-in is not supported yet");
        return;
      case "BreakStatement": {
        if (node.label) this.error(node, "labeled break is not supported yet");
        const ctx = this.currentLoop(false);
        if (!ctx) this.error(node, "Illegal break statement");
        this.emitLeave(ctx.breakScope, ctx.breakTry);
        ctx.breakJumps.push(this.emit("JUMP", null));
        return;
      }
      case "ContinueStatement": {
        if (node.label) this.error(node, "labeled continue is not supported yet");
        const ctx = this.currentLoop(true);
        if (!ctx) this.error(node, "Illegal continue statement");
        this.emitLeave(ctx.continueScope, ctx.continueTry);
        ctx.continueJumps.push(this.emit("JUMP", null));
        return;
      }
      case "ReturnStatement":
        if (node.argument) this.compileExpr(node.argument);
        else this.emit("PUSH_UNDEFINED");
        this.emit("RETURN");
        return;
      case "ThrowStatement":
        this.compileExpr(node.argument);
        this.emit("THROW");
        return;
      case "TryStatement": {
        if (node.finalizer) this.error(node, "try/finally is not supported yet");
        if (!node.handler) this.error(node, "try without catch is not supported yet");
        const tryInstruction = this.emit("PUSH_TRY", null);
        this.tryDepth++;
        this.compileStatement(node.block);
        this.tryDepth--;
        this.emit("POP_TRY", 1);
        const endJump = this.emit("JUMP", null);
        this.patch(tryInstruction);
        this.emit("PUSH_SCOPE");
        this.scopeDepth++;
        if (node.handler.param) this.bindPattern(node.handler.param, "let");
        else this.emit("POP");
        this.compileStatements(node.handler.body.body);
        this.scopeDepth--;
        this.emit("POP_SCOPE", 1);
        this.patch(endJump);
        return;
      }
      case "SwitchStatement": {
        this.emit("PUSH_SCOPE");
        this.scopeDepth++;
        const outerScope = this.scopeDepth - 1;
        const outerTry = this.tryDepth;
        const discriminantTemp = this.temp("switch");
        this.compileExpr(node.discriminant);
        this.emit("DEFINE", { name: discriminantTemp, kind: "let" });
        const ctx = this.makeLoopContext({
          breakScope: outerScope,
          breakTry: outerTry,
          canContinue: false,
        });
        this.loopStack.push(ctx);
        const caseJumps = new Array(node.cases.length).fill(null);
        let defaultIndex = -1;
        for (let i = 0; i < node.cases.length; i++) {
          const switchCase = node.cases[i];
          if (switchCase.test === null) {
            defaultIndex = i;
            continue;
          }
          this.emit("LOAD", discriminantTemp);
          this.compileExpr(switchCase.test);
          this.emit("BINARY", "===");
          caseJumps[i] = this.emit("JUMP_IF_TRUE", null);
        }
        const fallbackJump = this.emit("JUMP", null);
        for (let i = 0; i < node.cases.length; i++) {
          const caseIp = this.code.length;
          if (caseJumps[i]) this.patch(caseJumps[i], caseIp);
          if (i === defaultIndex) this.patch(fallbackJump, caseIp);
          for (const statement of node.cases[i].consequent) this.compileStatement(statement);
        }
        const normalExit = this.code.length;
        if (defaultIndex < 0) this.patch(fallbackJump, normalExit);
        this.emit("POP_SCOPE", 1);
        this.scopeDepth--;
        this.patchLoopJumps(ctx, -1, this.code.length);
        this.loopStack.pop();
        return;
      }
      case "LabeledStatement":
        this.error(node, "labeled statements are not supported yet");
        return;
      case "ClassDeclaration":
        this.error(node, "classes are not supported yet");
        return;
      case "WithStatement":
        this.error(node, "with statements are not supported");
        return;
      default:
        this.error(node, `Unsupported statement: ${node.type}`);
    }
  }

  compileExpr(node) {
    switch (node.type) {
      case "Literal": {
        if (node.regex) this.error(node, "regular expression literals are not supported yet");
        if (typeof node.value === "bigint") this.error(node, "BigInt literals are not supported yet");
        this.emitConst(node.value);
        return;
      }
      case "Identifier":
        this.emit("LOAD", node.name);
        return;
      case "ThisExpression":
        this.emit("LOAD_THIS");
        return;
      case "ArrayExpression": {
        let count = 0;
        for (const element of node.elements) {
          if (!element) {
            this.emit("PUSH_UNDEFINED");
            count++;
          } else if (element.type === "SpreadElement") {
            this.error(element, "spread syntax is not supported yet");
          } else {
            this.compileExpr(element);
            count++;
          }
        }
        this.emit("MAKE_ARRAY", count);
        return;
      }
      case "ObjectExpression": {
        const keys = [];
        for (const property of node.properties) {
          if (property.type === "SpreadElement") this.error(property, "object spread is not supported yet");
          if (property.kind !== "init") this.error(property, "getters and setters are not supported yet");
          if (property.computed) this.error(property, "computed object keys are not supported yet");
          keys.push(this.propertyKeyName(property.key));
          this.compileExpr(property.value);
        }
        this.emit("MAKE_OBJECT", keys);
        return;
      }
      case "FunctionExpression":
      case "ArrowFunctionExpression": {
        const index = this.addChild(this.compileFunction(node));
        this.emit("CLOSURE", index);
        return;
      }
      case "TemplateLiteral": {
        if (node.expressions.length === 0) {
          this.emitConst(node.quasis[0].value.cooked ?? "");
          return;
        }
        this.emitConst(node.quasis[0].value.cooked ?? "");
        for (let i = 0; i < node.expressions.length; i++) {
          this.compileExpr(node.expressions[i]);
          this.emit("BINARY", "+");
          this.emitConst(node.quasis[i + 1].value.cooked ?? "");
          this.emit("BINARY", "+");
        }
        return;
      }
      case "TaggedTemplateExpression":
        this.error(node, "tagged templates are not supported yet");
        return;
      case "UnaryExpression": {
        const operator = node.operator;
        if (operator === "delete") this.error(node, "delete is not supported yet");
        if (operator === "typeof" && node.argument.type === "Identifier") {
          this.emit("TYPEOF_NAME", node.argument.name);
          return;
        }
        if (operator === "void") {
          this.compileExpr(node.argument);
          this.emit("POP");
          this.emit("PUSH_UNDEFINED");
          return;
        }
        this.compileExpr(node.argument);
        this.emit("UNARY", operator);
        return;
      }
      case "UpdateExpression": {
        if (node.argument.type !== "Identifier") this.error(node, "update expressions currently support identifiers only");
        const delta = node.operator === "++" ? 1 : -1;
        this.emit("LOAD", node.argument.name);
        this.emit("UNARY", "+");
        if (node.prefix) {
          this.emitConst(delta);
          this.emit("BINARY", "+");
          this.emit("STORE", node.argument.name);
        } else {
          this.emit("DUP");
          this.emitConst(delta);
          this.emit("BINARY", "+");
          this.emit("STORE", node.argument.name);
          this.emit("POP");
        }
        return;
      }
      case "BinaryExpression": {
        this.compileExpr(node.left);
        this.compileExpr(node.right);
        this.emit("BINARY", node.operator);
        return;
      }
      case "LogicalExpression": {
        this.compileExpr(node.left);
        this.emit("DUP");
        let jump;
        if (node.operator === "&&") jump = this.emit("JUMP_IF_FALSE", null);
        else if (node.operator === "||") jump = this.emit("JUMP_IF_TRUE", null);
        else if (node.operator === "??") {
          this.emit("IS_NULLISH");
          jump = this.emit("JUMP_IF_FALSE", null);
        } else {
          this.error(node, `Unsupported logical operator: ${node.operator}`);
        }
        this.emit("POP");
        this.compileExpr(node.right);
        this.patch(jump);
        return;
      }
      case "ConditionalExpression": {
        this.compileExpr(node.test);
        const alternateJump = this.emit("JUMP_IF_FALSE", null);
        this.compileExpr(node.consequent);
        const endJump = this.emit("JUMP", null);
        this.patch(alternateJump);
        this.compileExpr(node.alternate);
        this.patch(endJump);
        return;
      }
      case "AssignmentExpression":
        this.compileAssignment(node);
        return;
      case "SequenceExpression": {
        for (let i = 0; i < node.expressions.length; i++) {
          this.compileExpr(node.expressions[i]);
          if (i < node.expressions.length - 1) this.emit("POP");
        }
        return;
      }
      case "MemberExpression": {
        if (node.optional) this.error(node, "optional chaining is not supported yet");
        this.compileExpr(node.object);
        if (node.computed) {
          this.compileExpr(node.property);
          this.emit("GET_INDEX");
        } else {
          this.emit("GET_PROP", this.propertyKeyName(node.property));
        }
        return;
      }
      case "CallExpression": {
        if (node.optional) this.error(node, "optional chaining is not supported yet");
        for (const argument of node.arguments) {
          if (argument.type === "SpreadElement") this.error(argument, "spread syntax is not supported yet");
        }
        this.compileCallLike(node);
        return;
      }
      case "NewExpression": {
        if (node.optional) this.error(node, "optional chaining is not supported yet");
        for (const argument of node.arguments) {
          if (argument.type === "SpreadElement") this.error(argument, "spread syntax is not supported yet");
        }
        this.compileExpr(node.callee);
        for (const argument of node.arguments) this.compileExpr(argument);
        this.emit("NEW", node.arguments.length);
        return;
      }
      case "ChainExpression":
        this.error(node, "optional chaining is not supported yet");
        return;
      case "AwaitExpression":
        this.error(node, "await is not supported yet");
        return;
      case "YieldExpression":
        this.error(node, "yield is not supported yet");
        return;
      case "ClassExpression":
        this.error(node, "classes are not supported yet");
        return;
      case "Super":
        this.error(node, "super is not supported yet");
        return;
      case "MetaProperty":
        this.error(node, "meta properties are not supported yet");
        return;
      case "SpreadElement":
        this.error(node, "spread syntax is not supported yet");
        return;
      default:
        this.error(node, `Unsupported expression: ${node.type}`);
    }
  }

  compileCallLike(node) {
    const callee = node.callee;
    if (callee.type === "MemberExpression") {
      if (callee.optional) this.error(callee, "optional chaining is not supported yet");
      this.compileExpr(callee.object);
      this.emit("DUP");
      if (callee.computed) {
        this.compileExpr(callee.property);
        this.emit("GET_INDEX");
      } else {
        this.emit("GET_PROP", this.propertyKeyName(callee.property));
      }
      for (const argument of node.arguments) this.compileExpr(argument);
      this.emit("CALL", node.arguments.length);
      return;
    }
    this.compileExpr(callee);
    this.emit("PUSH_UNDEFINED");
    this.emit("SWAP");
    for (const argument of node.arguments) this.compileExpr(argument);
    this.emit("CALL", node.arguments.length);
  }

  compileAssignment(node) {
    const left = node.left;
    if (left.type !== "Identifier" && left.type !== "MemberExpression") {
      this.error(node, "destructuring assignment is not supported yet");
    }
    const operator = node.operator;
    if (operator.endsWith("=") && !["=", "==", "===", "!=", "!==", "<=", ">="].includes(operator) &&
        !["+=", "-=", "*=", "/=", "%=", "**=", "<<=", ">>=", ">>>=", "&=", "|=", "^="].includes(operator)) {
      this.error(node, `Assignment operator ${operator} is not supported yet`);
    }
    const compound = operator !== "=";
    const binaryOperator = compound ? operator.slice(0, -1) : operator;
    if (left.type === "Identifier") {
      if (compound) this.emit("LOAD", left.name);
      this.compileExpr(node.right);
      if (compound) this.emit("BINARY", binaryOperator);
      this.emit("STORE", left.name);
      return;
    }
    if (left.optional) this.error(left, "optional chaining is not supported yet");
    this.compileExpr(left.object);
    if (left.computed) {
      this.compileExpr(left.property);
      if (compound) {
        this.emit("DUP2");
        this.emit("GET_INDEX");
        this.compileExpr(node.right);
        this.emit("BINARY", binaryOperator);
        this.emit("SET_INDEX");
      } else {
        this.compileExpr(node.right);
        this.emit("SET_INDEX");
      }
      return;
    }
    const name = this.propertyKeyName(left.property);
    if (compound) {
      this.emit("DUP");
      this.emit("GET_PROP", name);
      this.compileExpr(node.right);
      this.emit("BINARY", binaryOperator);
      this.emit("SET_PROP", name);
    } else {
      this.compileExpr(node.right);
      this.emit("SET_PROP", name);
    }
  }
}
