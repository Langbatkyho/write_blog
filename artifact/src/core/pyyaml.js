// Port của yaml.safe_dump(data, allow_unicode=True, sort_keys=False) (PyYAML 6, emitter
// thuần Python) cho dữ liệu skill: mapping, danh sách, chuỗi, số nguyên, số thực, bool, null.
// Dùng để dựng YAML skill đã vá khi chạy thử bản vá (ART-5.1), khớp từng byte với
// YAML mà artifact/build_bundle.py tạo sau khi bản vá vào repo (golden test).
//
// Số thực: JSON làm mất dạng 3.0, nên dữ liệu đi kèm danh sách `floatPaths` (do Python
// tính); `tagFloats` bọc các vị trí đó thành PyFloat trước khi vá hoặc xuất YAML.
import { pyCompare, pyFloatRepr } from "./pycompat.js";

export class PyFloat {
  constructor(value) {
    this.value = value;
  }
}

/** Bản sao sâu của dữ liệu, với số tại các vị trí floatPaths được bọc thành PyFloat. */
export function tagFloats(data, floatPaths = []) {
  const copy = cloneData(data);
  for (const path of floatPaths) {
    if (!path.length) return new PyFloat(copy);
    let node = copy;
    for (const key of path.slice(0, -1)) node = node[key];
    const last = path[path.length - 1];
    node[last] = new PyFloat(node[last]);
  }
  return copy;
}

export function cloneData(value) {
  if (value instanceof PyFloat) return new PyFloat(value.value);
  if (Array.isArray(value)) return value.map(cloneData);
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = cloneData(item);
    return out;
  }
  return value;
}

/** json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":")) của Python. */
export function canonicalJson(value) {
  if (value instanceof PyFloat) return representFloat(value.value, true);
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return jsonString(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort(pyCompare);
  return `{${keys.map((key) => `${jsonString(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

function jsonString(text) {
  let out = '"';
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (code < 0x20) out += `\\u${code.toString(16).padStart(4, "0")}`;
    else if (code >= 0xd800 && code <= 0xdfff) out += `\\u${code.toString(16).padStart(4, "0")}`;
    else out += ch;
  }
  return `${out}"`;
}

/** sha256 hex của canonicalJson, giống stable_skill_hash của engine/voice_lab/compiler.py. */
export async function stableSkillHash(data) {
  const bytes = new TextEncoder().encode(canonicalJson(data));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// --- Resolver (yaml/resolver.py): chuỗi nào nếu viết trần sẽ bị đọc thành kiểu khác.
// `$` của Python khớp cả trước "\n" cuối chuỗi, nên dùng `\n?$`.
const RESOLVERS = [
  { first: "yYnNtTfFoO", re: /^(?:yes|Yes|YES|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF)\n?$/ },
  {
    first: "-+0123456789.",
    re: /^(?:[-+]?(?:[0-9][0-9_]*)\.[0-9_]*(?:[eE][-+][0-9]+)?|\.[0-9][0-9_]*(?:[eE][-+][0-9]+)?|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))\n?$/,
  },
  { first: "-+0123456789", re: /^(?:[-+]?0b[0-1_]+|[-+]?0[0-7_]+|[-+]?(?:0|[1-9][0-9_]*)|[-+]?0x[0-9a-fA-F_]+|[-+]?[1-9][0-9_]*(?::[0-5]?[0-9])+)\n?$/ },
  { first: "<", re: /^(?:<<)\n?$/ },
  { first: "~nN", re: /^(?:~|null|Null|NULL|)\n?$/, empty: true },
  {
    first: "0123456789",
    re: /^(?:[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]|[0-9][0-9][0-9][0-9]-[0-9][0-9]?-[0-9][0-9]?(?:[Tt]|[ \t]+)[0-9][0-9]?:[0-9][0-9]:[0-9][0-9](?:\.[0-9]*)?(?:[ \t]*(?:Z|[-+][0-9][0-9]?(?::[0-9][0-9])?))?)\n?$/,
  },
];

function plainResolvesToStr(value) {
  if (value === "") return !RESOLVERS.some((r) => r.empty && r.re.test(value));
  const first = value[0];
  return !RESOLVERS.some((r) => r.first.includes(first) && r.re.test(value));
}

function representFloat(value, json = false) {
  if (Number.isNaN(value)) return json ? "NaN" : ".nan";
  if (value === Infinity) return json ? "Infinity" : ".inf";
  if (value === -Infinity) return json ? "-Infinity" : "-.inf";
  let text = pyFloatRepr(value);
  if (json) return text;
  text = text.toLowerCase();
  if (!text.includes(".") && text.includes("e")) text = text.replace("e", ".0e");
  return text;
}

// --- Emitter (yaml/emitter.py), chỉ phần block style mà safe_dump dùng.
const BREAKS = "\n\x85  ";
const SPACE_OR_BREAK = "\0 \t\r\n\x85  ";
const ESCAPES = { "\0": "0", "\x07": "a", "\b": "b", "\t": "t", "\n": "n", "\v": "v", "\f": "f", "\r": "r", "\x1b": "e", '"': '"', "\\": "\\", "\x85": "N", "\xa0": "_", " ": "L", " ": "P" };

function inRange(ch, lo, hi) {
  const c = ch.codePointAt(0);
  return c >= lo && c <= hi;
}

function analyzeScalar(text) {
  const chars = Array.from(text);
  if (!chars.length) {
    return { chars, empty: true, multiline: false, allowFlowPlain: false, allowBlockPlain: true, allowSingle: true };
  }
  let blockIndicators = false;
  let flowIndicators = false;
  let lineBreaks = false;
  let special = false;
  let leadingSpace = false, leadingBreak = false, trailingSpace = false, trailingBreak = false, breakSpace = false, spaceBreak = false;
  if (text.startsWith("---") || text.startsWith("...")) blockIndicators = flowIndicators = true;
  let precededByWhitespace = true;
  let followedByWhitespace = chars.length === 1 || SPACE_OR_BREAK.includes(chars[1]);
  let previousSpace = false;
  let previousBreak = false;
  for (let index = 0; index < chars.length; index += 1) {
    const ch = chars[index];
    if (index === 0) {
      if ("#,[]{}&*!|>'\"%@`".includes(ch)) flowIndicators = blockIndicators = true;
      if ("?:".includes(ch)) {
        flowIndicators = true;
        if (followedByWhitespace) blockIndicators = true;
      }
      if (ch === "-" && followedByWhitespace) flowIndicators = blockIndicators = true;
    } else {
      if (",?[]{}".includes(ch)) flowIndicators = true;
      if (ch === ":") {
        flowIndicators = true;
        if (followedByWhitespace) blockIndicators = true;
      }
      if (ch === "#" && precededByWhitespace) flowIndicators = blockIndicators = true;
    }
    if (BREAKS.includes(ch)) lineBreaks = true;
    if (!(ch === "\n" || inRange(ch, 0x20, 0x7e))) {
      const unicodeOk = (ch === "\x85" || inRange(ch, 0xa0, 0xd7ff) || inRange(ch, 0xe000, 0xfffd) || (ch.codePointAt(0) >= 0x10000 && ch.codePointAt(0) < 0x10ffff)) && ch !== "﻿";
      if (!unicodeOk) special = true;
    }
    if (ch === " ") {
      if (index === 0) leadingSpace = true;
      if (index === chars.length - 1) trailingSpace = true;
      if (previousBreak) breakSpace = true;
      previousSpace = true;
      previousBreak = false;
    } else if (BREAKS.includes(ch)) {
      if (index === 0) leadingBreak = true;
      if (index === chars.length - 1) trailingBreak = true;
      if (previousSpace) spaceBreak = true;
      previousSpace = false;
      previousBreak = true;
    } else {
      previousSpace = false;
      previousBreak = false;
    }
    precededByWhitespace = SPACE_OR_BREAK.includes(ch);
    followedByWhitespace = index + 2 >= chars.length || SPACE_OR_BREAK.includes(chars[index + 2]);
  }
  let allowFlowPlain = true, allowBlockPlain = true, allowSingle = true;
  if (leadingSpace || leadingBreak || trailingSpace || trailingBreak) allowFlowPlain = allowBlockPlain = false;
  if (breakSpace) allowFlowPlain = allowBlockPlain = allowSingle = false;
  if (spaceBreak || special) allowFlowPlain = allowBlockPlain = allowSingle = false;
  if (lineBreaks) allowFlowPlain = allowBlockPlain = false;
  if (flowIndicators) allowFlowPlain = false;
  if (blockIndicators) allowBlockPlain = false;
  return { chars, empty: false, multiline: lineBreaks, allowFlowPlain, allowBlockPlain, allowSingle };
}

class Emitter {
  constructor() {
    this.out = [];
    this.indents = [];
    this.indent = null;
    this.column = 0;
    this.whitespace = true;
    this.indention = true;
    this.bestIndent = 2;
    this.bestWidth = 80;
  }

  write(data) {
    this.out.push(data);
  }

  increaseIndent(flow = false, indentless = false) {
    this.indents.push(this.indent);
    if (this.indent === null) this.indent = flow ? this.bestIndent : 0;
    else if (!indentless) this.indent += this.bestIndent;
  }

  writeIndicator(indicator, needWhitespace, whitespace = false, indention = false) {
    const data = this.whitespace || !needWhitespace ? indicator : ` ${indicator}`;
    this.whitespace = whitespace;
    this.indention = this.indention && indention;
    this.column += Array.from(data).length;
    this.write(data);
  }

  writeIndent() {
    const indent = this.indent || 0;
    if (!this.indention || this.column > indent || (this.column === indent && !this.whitespace)) this.writeLineBreak();
    if (this.column < indent) {
      this.whitespace = true;
      this.write(" ".repeat(indent - this.column));
      this.column = indent;
    }
  }

  writeLineBreak(data = "\n") {
    this.whitespace = true;
    this.indention = true;
    this.column = 0;
    this.write(data);
  }

  writeText(chars, start, end) {
    this.column += end - start;
    this.write(chars.slice(start, end).join(""));
  }

  node(value, ctx) {
    if (Array.isArray(value)) {
      if (!value.length) return this.flowEmpty("[", "]");
      return this.blockSequence(value, ctx);
    }
    if (value !== null && typeof value === "object" && !(value instanceof PyFloat)) {
      const keys = Object.keys(value);
      if (!keys.length) return this.flowEmpty("{", "}");
      return this.blockMapping(value, keys);
    }
    this.increaseIndent(true);
    this.scalar(value, ctx);
    this.indent = this.indents.pop();
  }

  flowEmpty(open, close) {
    this.writeIndicator(open, true, true);
    this.increaseIndent(true);
    this.indent = this.indents.pop();
    this.writeIndicator(close, false);
  }

  blockSequence(items, ctx) {
    const indentless = ctx.mapping && !this.indention;
    this.increaseIndent(false, indentless);
    for (const item of items) {
      this.writeIndent();
      this.writeIndicator("-", true, false, true);
      this.node(item, { sequence: true });
    }
    this.indent = this.indents.pop();
  }

  blockMapping(mapping, keys) {
    this.increaseIndent(false);
    for (const key of keys) {
      this.writeIndent();
      const analysis = analyzeScalar(key);
      if (analysis.chars.length < 128 && !analysis.empty && !analysis.multiline) {
        this.node(key, { mapping: true, simpleKey: true });
        this.writeIndicator(":", false);
      } else {
        this.writeIndicator("?", true, false, true);
        this.node(key, { mapping: true });
        this.writeIndent();
        this.writeIndicator(":", true, false, true);
      }
      this.node(mapping[key], { mapping: true });
    }
    this.indent = this.indents.pop();
  }

  scalar(value, ctx) {
    let text;
    let implicitPlain = true;
    if (value === null) text = "null";
    else if (typeof value === "boolean") text = value ? "true" : "false";
    else if (value instanceof PyFloat) text = representFloat(value.value);
    else if (typeof value === "number") {
      if (!Number.isInteger(value)) throw new Error("Số thực cần được đánh dấu bằng floatPaths.");
      text = String(value);
    } else if (typeof value === "string") {
      text = value;
      implicitPlain = plainResolvesToStr(value);
    } else throw new Error(`Kiểu dữ liệu YAML chưa hỗ trợ: ${typeof value}`);
    const analysis = analyzeScalar(text);
    const simpleKey = Boolean(ctx.simpleKey);
    let style = '"';
    if (implicitPlain && !(simpleKey && (analysis.empty || analysis.multiline)) && analysis.allowBlockPlain) style = "";
    else if (analysis.allowSingle && !(simpleKey && analysis.multiline)) style = "'";
    const split = !simpleKey;
    if (style === "") this.writePlain(analysis.chars, split);
    else if (style === "'") this.writeSingleQuoted(analysis.chars, split);
    else this.writeDoubleQuoted(analysis.chars, split);
  }

  writePlain(chars, split) {
    if (!chars.length) return;
    if (!this.whitespace) {
      this.column += 1;
      this.write(" ");
    }
    this.whitespace = false;
    this.indention = false;
    let spaces = false, breaks = false, start = 0, end = 0;
    while (end <= chars.length) {
      const ch = end < chars.length ? chars[end] : null;
      if (spaces) {
        if (ch !== " ") {
          if (start + 1 === end && this.column > this.bestWidth && split) {
            this.writeIndent();
            this.whitespace = false;
            this.indention = false;
          } else this.writeText(chars, start, end);
          start = end;
        }
      } else if (breaks) {
        if (ch === null || !BREAKS.includes(ch)) {
          if (chars[start] === "\n") this.writeLineBreak();
          for (const br of chars.slice(start, end)) this.writeLineBreak(br === "\n" ? "\n" : br);
          this.writeIndent();
          this.whitespace = false;
          this.indention = false;
          start = end;
        }
      } else if (ch === null || (" " + BREAKS).includes(ch)) {
        this.writeText(chars, start, end);
        start = end;
      }
      if (ch !== null) {
        spaces = ch === " ";
        breaks = BREAKS.includes(ch);
      }
      end += 1;
    }
  }

  writeSingleQuoted(chars, split) {
    this.writeIndicator("'", true);
    let spaces = false, breaks = false, start = 0, end = 0;
    while (end <= chars.length) {
      const ch = end < chars.length ? chars[end] : null;
      if (spaces) {
        if (ch === null || ch !== " ") {
          if (start + 1 === end && this.column > this.bestWidth && split && start !== 0 && end !== chars.length) this.writeIndent();
          else this.writeText(chars, start, end);
          start = end;
        }
      } else if (breaks) {
        if (ch === null || !BREAKS.includes(ch)) {
          if (chars[start] === "\n") this.writeLineBreak();
          for (const br of chars.slice(start, end)) this.writeLineBreak(br === "\n" ? "\n" : br);
          this.writeIndent();
          start = end;
        }
      } else if (ch === null || (" " + BREAKS).includes(ch) || ch === "'") {
        if (start < end) {
          this.writeText(chars, start, end);
          start = end;
        }
      }
      if (ch === "'") {
        this.column += 2;
        this.write("''");
        start = end + 1;
      }
      if (ch !== null) {
        spaces = ch === " ";
        breaks = BREAKS.includes(ch);
      }
      end += 1;
    }
    this.writeIndicator("'", false);
  }

  writeDoubleQuoted(chars, split) {
    this.writeIndicator('"', true);
    let start = 0, end = 0;
    while (end <= chars.length) {
      const ch = end < chars.length ? chars[end] : null;
      if (ch === null || '"\\\x85  ﻿'.includes(ch) || !(inRange(ch, 0x20, 0x7e) || inRange(ch, 0xa0, 0xd7ff) || inRange(ch, 0xe000, 0xfffd))) {
        if (start < end) {
          this.writeText(chars, start, end);
          start = end;
        }
        if (ch !== null) {
          const code = ch.codePointAt(0);
          let data;
          if (Object.prototype.hasOwnProperty.call(ESCAPES, ch)) data = `\\${ESCAPES[ch]}`;
          else if (code <= 0xff) data = `\\x${code.toString(16).toUpperCase().padStart(2, "0")}`;
          else if (code <= 0xffff) data = `\\u${code.toString(16).toUpperCase().padStart(4, "0")}`;
          else data = `\\U${code.toString(16).toUpperCase().padStart(8, "0")}`;
          this.column += data.length;
          this.write(data);
          start = end + 1;
        }
      }
      if (end > 0 && end < chars.length - 1 && (ch === " " || start >= end) && this.column + (end - start) > this.bestWidth && split) {
        const data = `${chars.slice(start, end).join("")}\\`;
        if (start < end) start = end;
        this.column += Array.from(data).length;
        this.write(data);
        this.writeIndent();
        this.whitespace = false;
        this.indention = false;
        if (chars[start] === " ") {
          this.column += 1;
          this.write("\\");
        }
      }
      end += 1;
    }
    this.writeIndicator('"', false);
  }
}

/** yaml.safe_dump(data, allow_unicode=True, sort_keys=False) cho một mapping gốc. */
export function safeDump(data) {
  if (data === null || typeof data !== "object" || Array.isArray(data) || data instanceof PyFloat) {
    throw new Error("safeDump chỉ hỗ trợ mapping gốc.");
  }
  const emitter = new Emitter();
  emitter.node(data, { root: true });
  emitter.writeIndent();
  return emitter.out.join("");
}
