import ts from "typescript";

/*
 * Static scan for duplicate form fields (docs/principles/process.md, "PR gabungan"): two elements with the
 * same literal `id` in one component, or two fields with the same literal `name` inside one <form>.
 * A duplicate id breaks <label htmlFor> and getElementById; a duplicate name sends two values for one
 * field, and the server reads one of them.
 *
 * Only literal values are compared (`id="x"`, `id={"x"}`, `id={`x`}`): an id built from a prop or a
 * useId() differs per instance and cannot collide in source. Two elements never render together, so they
 * may share a value, when they sit on different sides of one `? :` or `&&`/`||`, in two `return`
 * statements of one function, or under guards that contradict each other: `{x && …}` beside `{!x && …}`,
 * or `{x ? … : null}` beside `{x ? null : …}`. Guards are compared by their source text, one `!` at a
 * time, so `!x` contradicts `x` but `x === 1` does not contradict `x === 2`. Text says nothing about which
 * binding a name refers to, so only guards written in the same function are compared: a `.map()`
 * parameter that shadows an outer `x` is not taken as that `x`.
 *
 * Radio buttons, checkboxes, submit and image buttons share a name by design (one value is sent, or the
 * checked ones make a list), and so does a <select multiple> with bare `multiple` or `multiple={true}`,
 * so they are left out of the name check. A field rendered per row of a .map() repeats once per row by
 * design: it is compared with the fields of its own row and with fields outside any row, but not with
 * the fields of another .map(). Only hidden fields and grouped types (radio/checkbox/submit/image) are
 * exempt from cross-map comparison. A literal id inside a .map() row repeats on every row and is
 * reported on its own.
 *
 * A known exception is marked with a `form-fields-allow <reason>` comment on the reported line or the
 * line above it. The comment has to start the line or follow a `{`, `}` or `>`, so the marker inside a
 * string does not count, and it is not the visible text of an element (`<p>// form-fields-allow x</p>`).
 * The reason is required: a bare `form-fields-allow` is ignored and the problem stays.
 *
 * The scan reads one .tsx source at a time: fields a form gets from another component are not compared with it.
 */

export interface FormFieldProblem {
  file: string;
  line: number;
  kind: "id" | "name";
  value: string;
  /** Line of the first element with the same value. */
  firstLine: number;
}

interface Seen {
  node: ts.Node;
  line: number;
  /** For a name: the .map() callback the field is rendered in per row, if any. */
  row?: ts.Node;
}

/** Types whose fields share one name by design: one value is sent, or several make a list. */
const GROUPED_TYPES = new Set(["radio", "checkbox", "submit", "image"]);

function attribute(element: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined {
  for (const prop of element.attributes.properties) {
    if (ts.isJsxAttribute(prop) && prop.name.getText() === name) return prop;
  }
  return undefined;
}

/** A boolean attribute written bare or as `={true}`: any other expression may be false when it renders. */
function isSet(attr: ts.JsxAttribute | undefined): boolean {
  if (!attr) return false;
  const init = attr.initializer;
  if (!init) return true; // bare `multiple`
  return ts.isJsxExpression(init) && init.expression?.kind === ts.SyntaxKind.TrueKeyword;
}

function literalValue(attr: ts.JsxAttribute | undefined): string | null {
  const init = attr?.initializer;
  if (!init) return null;
  if (ts.isStringLiteral(init)) return init.text;
  if (ts.isJsxExpression(init) && init.expression) {
    const expr = init.expression;
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
  }
  return null;
}

/**
 * The outermost enclosing function: ids are compared per component, as one component renders one tree,
 * and a callback inside its JSX belongs to it.
 */
function componentOf(node: ts.Node): ts.Node {
  let current: ts.Node | undefined = node.parent;
  let found: ts.Node | undefined;
  while (current) {
    if (ts.isFunctionDeclaration(current) || ts.isFunctionExpression(current) || ts.isArrowFunction(current)) {
      found = current;
    }
    current = current.parent;
  }
  return found ?? node.getSourceFile();
}

/** A render guard: the source text of a condition and whether it must hold (true) or fail (false). */
interface Guard {
  text: string;
  holds: boolean;
  /** The function the condition is written in: the same text in another function may name another binding. */
  scope: ts.Node | undefined;
}

function unwrap(expr: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  return expr;
}

/** A condition as a guard, with each leading `!` flipping it. */
function guardOf(expr: ts.Expression, holds: boolean): Guard {
  let current = unwrap(expr);
  while (ts.isPrefixUnaryExpression(current) && current.operator === ts.SyntaxKind.ExclamationToken) {
    holds = !holds;
    current = unwrap(current.operand);
  }
  return { text: current.getText(), holds, scope: functionOf(expr) };
}

/** The terms of `a && b && c` (or of `a || b || c`), each of which holds when the whole one does (or fails). */
function terms(expr: ts.Expression, operator: ts.SyntaxKind): ts.Expression[] {
  const inner = unwrap(expr);
  if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === operator) return [...terms(inner.left, operator), ...terms(inner.right, operator)];
  return [inner];
}

/** The guards that must hold for a node to render, from every `? :`, `&&` and `||` above it. */
function guardsOf(node: ts.Node): Guard[] {
  const guards: Guard[] = [];
  let child = node;
  for (let parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (ts.isConditionalExpression(parent) && child !== parent.condition) {
      const holds = child === parent.whenTrue;
      // `a && b ? x : y`: x needs both; y only needs one to fail, which is a single guard on the whole.
      guards.push(...(holds ? terms(parent.condition, ts.SyntaxKind.AmpersandAmpersandToken).map((t) => guardOf(t, true)) : [guardOf(parent.condition, false)]));
    } else if (ts.isBinaryExpression(parent) && child === parent.right) {
      const kind = parent.operatorToken.kind;
      if (kind === ts.SyntaxKind.AmpersandAmpersandToken) guards.push(...terms(parent.left, kind).map((t) => guardOf(t, true)));
      else if (kind === ts.SyntaxKind.BarBarToken) guards.push(...terms(parent.left, kind).map((t) => guardOf(t, false)));
    }
  }
  return guards;
}

function contradicts(a: Guard[], b: Guard[]): boolean {
  return a.some((x) => b.some((y) => x.text === y.text && x.scope === y.scope && x.holds !== y.holds));
}

/**
 * Whether two nodes can never render together: they sit on different branches of the same conditional
 * expression or logical expression, in two returns of one function, or under contradicting guards.
 */
function exclusive(a: ts.Node, b: ts.Node): boolean {
  const branchesOf = (node: ts.Node) => {
    const path = new Map<ts.Node, ts.Node>();
    let child = node;
    let parent = node.parent;
    while (parent) {
      if (ts.isConditionalExpression(parent) || (ts.isBinaryExpression(parent) && isLogical(parent.operatorToken.kind))) path.set(parent, child);
      child = parent;
      parent = parent.parent;
    }
    return path;
  };
  const pathA = branchesOf(a);
  const pathB = branchesOf(b);
  for (const [split, branchA] of pathA) {
    const branchB = pathB.get(split);
    if (branchB && branchB !== branchA) return true;
  }
  if (contradicts(guardsOf(a), guardsOf(b))) return true;
  // An early return and the final return of the same function.
  const returnA = nearestReturn(a);
  const returnB = nearestReturn(b);
  return Boolean(returnA && returnB && returnA !== returnB && functionOf(returnA) === functionOf(returnB));
}

/** The nearest .map()/.flatMap() callback a node is rendered in, once per row. */
function rowCallbackOf(node: ts.Node): ts.Node | undefined {
  for (let current = node.parent; current; current = current.parent) {
    if (
      (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) &&
      ts.isCallExpression(current.parent) &&
      ts.isPropertyAccessExpression(current.parent.expression) &&
      ["map", "flatMap"].includes(current.parent.expression.name.text)
    )
      return current;
  }
  return undefined;
}

function inRowCallback(node: ts.Node): boolean {
  return rowCallbackOf(node) !== undefined;
}

function nearestReturn(node: ts.Node): ts.ReturnStatement | undefined {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isReturnStatement(current)) return current;
    if (isFunction(current)) return undefined;
  }
  return undefined;
}

function functionOf(node: ts.Node): ts.Node | undefined {
  for (let current = node.parent; current; current = current.parent) if (isFunction(current)) return current;
  return undefined;
}

function isFunction(node: ts.Node): boolean {
  return ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node);
}

function isLogical(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken;
}

/** Whether a line carries `form-fields-allow` followed by a reason, inside a `//` or a block comment.
 * The comment must start the line or follow a JSX brace or tag end (`>`, `}`, `{`).
 * This prevents markers inside visible text content from counting. */
export function hasAllowReason(line: string): boolean {
  // The comment must start the line or follow a JSX brace or tag end, so a `//` inside a string does not count.
  const match = /(?:^|[{}>])\s*(\/\/|\/\*)\s*form-fields-allow\b(.*)$/.exec(line);
  if (!match) return false;
  const reason = match[2].replace(/\*\/.*$/, "");
  if (!/\w/.test(reason)) return false;
  
  // Track tag depth and brace depth up to the match position
  // Include the character at match.index if it's a boundary char
  let endIndex = match.index;
  const boundaryChar = line[match.index];
  if (boundaryChar === '{' || boundaryChar === '}' || boundaryChar === '>') {
    endIndex = match.index + 1; // include the boundary char
  }
  
  let tagDepth = 0;
  let braceDepth = 0;
  let inTag = false;
  let inString = false;
  let stringChar = '';
  
  for (let i = 0; i < endIndex; i++) {
    const ch = line[i];
    const next = line[i+1];
    
    // Handle strings
    if (!inString && (ch === '"' || ch === "'" || ch === '`')) {
      inString = true;
      stringChar = ch;
      continue;
    }
    if (inString && ch === stringChar && (i === 0 || line[i-1] !== '\\')) {
      inString = false;
      continue;
    }
    if (inString) continue;
    
    // Handle tags
    if (ch === '<' && !inTag && !inString && braceDepth === 0) {
      inTag = true;
      if (next === '/') {
        // closing tag - decrement when we see the >
      } else if (next === '!' || next === '?') {
        // doctype or xml decl
      } else {
        tagDepth++;
      }
      continue;
    }
    if (ch === '>' && inTag) {
      inTag = false;
      if (i > 0 && line[i-1] === '/') {
        tagDepth--;
      }
      continue;
    }
    if (inTag) continue;
    
    // Handle braces
    if (ch === '{') {
      braceDepth++;
    } else if (ch === '}') {
      braceDepth--;
    }
  }
  
  // If we're inside a tag (tagDepth > 0) AND NOT inside braces (braceDepth === 0), 
  // the marker is in visible text content
  if (tagDepth > 0 && braceDepth === 0) return false;
  
  return true;
}

/** Check if a source position is inside JsxText (visible text content, not a comment). */
function inJsxText(sf: ts.SourceFile, pos: number): boolean {
  let found = false;
  const find = (node: ts.Node) => {
    if (pos < node.getFullStart() || pos >= node.getEnd()) return;
    if (ts.isJsxText(node)) found = true;
    else ts.forEachChild(node, find);
  };
  find(sf);
  return found;
}

/** Find the JSX element (opening or self-closing) that contains a source position. */
function containingJsxElement(sf: ts.SourceFile, pos: number): ts.JsxElement | ts.JsxSelfClosingElement | null {
  let found: ts.JsxElement | ts.JsxSelfClosingElement | null = null;
  const walk = (node: ts.Node) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (node.getFullStart() <= pos && pos <= node.getEnd()) {
        found = node;
        ts.forEachChild(node, walk);
      }
    } else {
      ts.forEachChild(node, walk);
    }
  };
  walk(sf);
  return found;
}

/** Check if a comment at a source position is "associated" with a target element:
 * - The comment is on the same line or the line above the target element, AND not inside JsxText, OR
 * - The comment is inside a sibling element that shares the same parent, AND not inside JsxText.
 */
function isCommentAssociated(sf: ts.SourceFile, commentPos: number, targetElement: ts.JsxOpeningLikeElement): boolean {
  // First, reject if the comment is inside visible text (JsxText)
  if (inJsxText(sf, commentPos)) return false;

  const commentLine = sf.getLineAndCharacterOfPosition(commentPos).line + 1;
  const targetLine = sf.getLineAndCharacterOfPosition(targetElement.getStart(sf)).line + 1;

  // Same line or line above
  if (commentLine === targetLine || commentLine === targetLine - 1) return true;

  // Inside a sibling element (same parent)
  const commentContainer = containingJsxElement(sf, commentPos);
  const targetContainer = containingJsxElement(sf, targetElement.getStart(sf));

  if (commentContainer && targetContainer) {
    const commentParent = commentContainer.parent;
    const targetParent = targetContainer.parent;
    if (commentParent === targetParent && commentParent !== undefined) return true;
  }

  return false;
}

/** Find all comment positions in the source. */
function findAllAllowComments(source: string): number[] {
  const positions: number[] = [];
  let index = source.indexOf("form-fields-allow");
  while (index !== -1) {
    positions.push(index);
    index = source.indexOf("form-fields-allow", index + 1);
  }
  return positions;
}

function openingOf(node: ts.Node): ts.JsxOpeningLikeElement | null {
  if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) return node;
  return null;
}

function tagName(element: ts.JsxOpeningLikeElement): string {
  return element.tagName.getText();
}

/** Scans one .tsx source and returns its duplicate ids and duplicate names within a form. */
export function scanFormFields(file: string, source: string): FormFieldProblem[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const problems: FormFieldProblem[] = [];
  const ids = new Map<ts.Node, Map<string, Seen[]>>();
  const forms: ts.JsxElement[] = [];

  const lines = source.split("\n");
  const commentPositions = findAllAllowComments(source);
  
  const allowed = (line: number, element: ts.JsxOpeningLikeElement) =>
    // Check the reported line, the line above, and two lines above
    [line, line - 1, line - 2].some((n) => {
      const text = lines[n - 1];
      if (text === undefined || !hasAllowReason(text)) return false;
      // Check if any comment position is associated with this element
      return commentPositions.some(pos => isCommentAssociated(sf, pos, element));
    });
  const report = (problem: FormFieldProblem, element: ts.JsxOpeningLikeElement) => {
    if (!allowed(problem.line, element)) problems.push(problem);
  };

  // Two fields compare unless they sit in different .map() rows: rows are separate lists of one value each.
  const record = (seen: Seen[], node: ts.Node, kind: "id" | "name", value: string, row?: ts.Node) => {
    const clash = seen.find((s) => (!s.row || !row || s.row === row) && !exclusive(s.node, node));
    if (clash) report({ file, line: lineOf(node), kind, value, firstLine: clash.line }, node as ts.JsxOpeningLikeElement);
    seen.push({ node, line: lineOf(node), row });
  };

  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) && tagName(node.openingElement) === "form") forms.push(node);
    const element = openingOf(node);
    if (element) {
      const id = literalValue(attribute(element, "id"));
      // A literal id on an element rendered per row of a .map() repeats on every row.
      if (id !== null && inRowCallback(element)) report({ file, line: lineOf(element), kind: "id", value: id, firstLine: lineOf(element) }, element);
      else if (id !== null) {
        const scope = componentOf(element);
        const byValue = ids.get(scope) ?? new Map<string, Seen[]>();
        ids.set(scope, byValue);
        const seen = byValue.get(id) ?? [];
        byValue.set(id, seen);
        record(seen, element, "id", id);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  for (const form of forms) {
    const names = new Map<string, Seen[]>();
    const walk = (node: ts.Node) => {
      // A nested <form> is invalid HTML; its fields are checked on their own pass.
      if (node !== form && ts.isJsxElement(node) && tagName(node.openingElement) === "form") return;
      const element = openingOf(node);
      if (element && /^[a-z]/.test(tagName(element))) {
        const name = literalValue(attribute(element, "name"));
        // A <button> submits by default, so it groups like type="submit" unless it says otherwise.
        const type = literalValue(attribute(element, "type")) ?? (tagName(element) === "button" ? "submit" : null);
        // A <select multiple> sends a list under one name. Only a bare `multiple` or `multiple={true}` counts:
        // `multiple={flag}` may be false, and an <input multiple> is not a list of its own.
        const grouped = (type !== null && GROUPED_TYPES.has(type)) || (tagName(element) === "select" && isSet(attribute(element, "multiple")));
        if (name !== null && !grouped) {
          const seen = names.get(name) ?? [];
          names.set(name, seen);
          // Only hidden fields and grouped types repeat per row by design (#516); visible fields in two lists still collide.
          const isHidden = type === "hidden";
          const isGrouped = type !== null && GROUPED_TYPES.has(type);
          record(seen, element, "name", name, (isHidden || isGrouped) ? rowCallbackOf(element) : undefined);
        }
      }
      ts.forEachChild(node, walk);
    };
    walk(form);
  }
  return problems.sort((x, y) => x.line - y.line);
}
