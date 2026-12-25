/**
 * A small, dependency-free parser for the YAML subset factory.yaml uses.
 *
 * Supported: block mappings and sequences, `- key: value` items, flow
 * collections (`[a, b]`, `{ a: b }`, across lines too), plain, single-quoted,
 * and double-quoted scalars, plain scalars continued on more-indented lines,
 * block scalars (`|`, `>`, with `-`/`+` chomping and an indentation digit),
 * comments, and one optional leading `---`.
 *
 * Not supported (rejected with an error): anchors, aliases, tags, complex
 * keys, and multiple documents.
 *
 * Like YAML itself, a plain (unquoted) value containing `: ` is rejected:
 * `description: a docs: sync b` must be quoted.
 *
 * Plain scalars stay strings, except `true`, `false`, `null`, and `~`.
 * `1.10` is the string "1.10", so versions and similar values never change.
 */

export class YamlError extends Error {
  constructor(message, line) {
    super(line ? `line ${line}: ${message}` : message);
    this.line = line ?? null;
  }
}

export function parseYaml(text) {
  const lines = String(text ?? '').replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const parser = new Parser(lines);
  return parser.document();
}

function indentOf(line) {
  const match = line.match(/^ */);
  return match[0].length;
}

function isBlank(line) {
  const trimmed = line.trim();
  return trimmed === '' || trimmed.startsWith('#');
}

function isSequenceItem(content) {
  return content === '-' || content.startsWith('- ');
}

/** Position of `#` that starts a comment in plain text, or -1. */
function commentStart(text) {
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '#' && (i === 0 || /\s/.test(text[i - 1]))) return i;
  }
  return -1;
}

function plainValue(raw) {
  const value = raw.trim();
  if (value === '' || value === '~' || value === 'null') return null;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

/**
 * Split `key: rest`. Returns null when the content is not a mapping entry.
 * Quoted keys are supported; plain keys end at the first `:` followed by a
 * space or the end of the line.
 */
function splitKey(content, lineNo) {
  const first = content[0];
  if (first === '"' || first === "'") {
    const { value, end } = readQuoted(content, 0, lineNo);
    const after = content.slice(end);
    const colon = after.match(/^\s*:(\s|$)/);
    if (!colon) return null;
    return { key: value, rest: after.slice(colon[0].length).trim() };
  }
  if (first === '{' || first === '[' || first === '#') return null;
  for (let i = 0; i < content.length; i += 1) {
    if (content[i] === '#' && i > 0 && /\s/.test(content[i - 1])) return null;
    if (content[i] === ':' && (i + 1 === content.length || /\s/.test(content[i + 1]))) {
      const key = content.slice(0, i).trim();
      if (key === '') return null;
      return { key, rest: content.slice(i + 1).trim() };
    }
  }
  return null;
}

function readQuoted(text, start, lineNo) {
  const quote = text[start];
  let i = start + 1;
  let out = '';
  while (i < text.length) {
    const ch = text[i];
    if (quote === "'") {
      if (ch === "'") {
        if (text[i + 1] === "'") {
          out += "'";
          i += 2;
          continue;
        }
        return { value: out, end: i + 1 };
      }
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '\\') {
      const next = text[i + 1];
      const escapes = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', '/': '/', 0: '\0', ' ': ' ' };
      if (next in escapes) {
        out += escapes[next];
        i += 2;
        continue;
      }
      if (next === 'u') {
        const hex = text.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new YamlError('bad \\u escape in double-quoted string', lineNo);
        out += String.fromCharCode(parseInt(hex, 16));
        i += 6;
        continue;
      }
      throw new YamlError(`unsupported escape \\${next ?? ''} in double-quoted string`, lineNo);
    }
    if (ch === '"') return { value: out, end: i + 1 };
    out += ch;
    i += 1;
  }
  throw new YamlError(`unterminated ${quote === '"' ? 'double' : 'single'}-quoted string`, lineNo);
}

/**
 * Scan flow-collection text. A quote opens a quoted scalar only where a
 * scalar starts (after `[`, `{`, `,`, `:`, or at the start), so the
 * apostrophe in `doesn't` stays plain text. Returns the bracket depth, whether
 * a quote is still open, and where a comment starts (or -1).
 */
function scanFlow(text) {
  let depth = 0;
  let quote = null;
  let last = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (quote === '"' && ch === '\\') i += 1;
      else if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'") i += 1;
        else quote = null;
      }
      last = 'x';
      continue;
    }
    if ((ch === '"' || ch === "'") && (last === '' || '[{,:'.includes(last))) quote = ch;
    else if (ch === '#' && (i === 0 || /\s/.test(text[i - 1]))) return { depth, quote, comment: i };
    else if (ch === '[' || ch === '{') depth += 1;
    else if (ch === ']' || ch === '}') depth -= 1;
    if (!/\s/.test(ch)) last = ch;
  }
  return { depth, quote, comment: -1 };
}

/** True when brackets opened in `text` are all closed (quotes respected). */
function flowBalanced(text) {
  const { depth, quote } = scanFlow(text);
  return depth <= 0 && quote === null;
}

/** Flow text with any trailing comment removed. */
function stripFlowComment(text) {
  const { comment } = scanFlow(text);
  return (comment === -1 ? text : text.slice(0, comment)).trimEnd();
}

class FlowParser {
  constructor(text, lineNo) {
    this.text = text;
    this.pos = 0;
    this.lineNo = lineNo;
  }

  error(message) {
    return new YamlError(message, this.lineNo);
  }

  skipSpace() {
    while (this.pos < this.text.length && /\s/.test(this.text[this.pos])) this.pos += 1;
  }

  parseAll() {
    const value = this.value();
    this.skipSpace();
    if (this.pos < this.text.length && this.text[this.pos] !== '#') {
      throw this.error(`unexpected text after flow value: ${this.text.slice(this.pos)}`);
    }
    return value;
  }

  value() {
    this.skipSpace();
    const ch = this.text[this.pos];
    if (ch === '[') return this.sequence();
    if (ch === '{') return this.mapping();
    if (ch === '"' || ch === "'") {
      const { value, end } = readQuoted(this.text, this.pos, this.lineNo);
      this.pos = end;
      return value;
    }
    if (ch === '&' || ch === '*' || ch === '!') throw this.error('anchors, aliases, and tags are not supported');
    return plainValue(this.plain(false));
  }

  plain(isKey) {
    const start = this.pos;
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      if (ch === ',' || ch === ']' || ch === '}') break;
      if (ch === '#' && this.pos > start && /\s/.test(this.text[this.pos - 1])) break;
      if (isKey && ch === ':' && (this.pos + 1 >= this.text.length || /[\s,\]}]/.test(this.text[this.pos + 1]))) break;
      this.pos += 1;
    }
    return this.text.slice(start, this.pos);
  }

  sequence() {
    this.pos += 1;
    const out = [];
    for (;;) {
      this.skipSpace();
      if (this.pos >= this.text.length) throw this.error('unterminated flow sequence');
      if (this.text[this.pos] === ']') {
        this.pos += 1;
        return out;
      }
      out.push(this.value());
      this.skipSpace();
      const ch = this.text[this.pos];
      if (ch === ',') this.pos += 1;
      else if (ch !== ']') throw this.error('expected , or ] in flow sequence');
    }
  }

  mapping() {
    this.pos += 1;
    const out = {};
    for (;;) {
      this.skipSpace();
      if (this.pos >= this.text.length) throw this.error('unterminated flow mapping');
      if (this.text[this.pos] === '}') {
        this.pos += 1;
        return out;
      }
      let key;
      const ch = this.text[this.pos];
      if (ch === '"' || ch === "'") {
        const quoted = readQuoted(this.text, this.pos, this.lineNo);
        key = quoted.value;
        this.pos = quoted.end;
      } else {
        key = this.plain(true).trim();
      }
      if (key === '') throw this.error('empty key in flow mapping');
      if (Object.hasOwn(out, key)) throw this.error(`duplicate key "${key}"`);
      this.skipSpace();
      let value = null;
      if (this.text[this.pos] === ':') {
        this.pos += 1;
        this.skipSpace();
        const next = this.text[this.pos];
        if (next !== ',' && next !== '}') value = this.value();
      }
      out[key] = value;
      this.skipSpace();
      const sep = this.text[this.pos];
      if (sep === ',') this.pos += 1;
      else if (sep !== '}') throw this.error('expected , or } in flow mapping');
    }
  }
}

class Parser {
  constructor(lines) {
    this.lines = lines;
    this.i = 0;
  }

  error(message, index = this.i) {
    return new YamlError(message, index + 1);
  }

  skipBlank() {
    while (this.i < this.lines.length && isBlank(this.lines[this.i])) this.i += 1;
  }

  checkLine(index) {
    const line = this.lines[index];
    const lead = line.match(/^[ \t]*/)[0];
    if (lead.includes('\t')) throw this.error('tabs are not allowed in indentation', index);
  }

  document() {
    this.skipBlank();
    if (this.i < this.lines.length && /^---\s*(#.*)?$/.test(this.lines[this.i])) {
      this.i += 1;
      this.skipBlank();
    }
    if (this.i >= this.lines.length) return null;
    this.checkLine(this.i);
    const indent = indentOf(this.lines[this.i]);
    const value = this.node(indent);
    this.skipBlank();
    if (this.i < this.lines.length && /^\.\.\.\s*(#.*)?$/.test(this.lines[this.i])) {
      this.i += 1;
      this.skipBlank();
    }
    if (this.i < this.lines.length) {
      const line = this.lines[this.i];
      if (/^(---|\.\.\.)\s*$/.test(line)) throw this.error('multiple documents are not supported');
      throw this.error(`unexpected content: ${line.trim()}`);
    }
    return value;
  }

  node(indent) {
    this.skipBlank();
    if (this.i >= this.lines.length) return null;
    this.checkLine(this.i);
    const line = this.lines[this.i];
    const content = line.slice(indent);
    if (isSequenceItem(content)) return this.sequence(indent);
    if (content.startsWith('? ')) throw this.error('complex keys are not supported');
    if (splitKey(content, this.i + 1)) return this.mapping(indent);
    return this.standaloneValue(indent);
  }

  standaloneValue(indent) {
    const startIndex = this.i;
    const content = this.lines[this.i].slice(indent).trim();
    this.i += 1;
    return this.inline(content, startIndex, indent);
  }

  /** Parse the text after `key:` or `- ` on line `index` (block-scalar headers excluded). */
  inline(rest, index, parentIndent) {
    const lineNo = index + 1;
    const first = rest[0];
    if (first === '&' || first === '*' || first === '!') throw this.error('anchors, aliases, and tags are not supported', index);
    if (first === '[' || first === '{') {
      let text = stripFlowComment(rest);
      while (!flowBalanced(text)) {
        if (this.i >= this.lines.length) throw this.error('unterminated flow collection', index);
        text += ` ${stripFlowComment(this.lines[this.i].trim())}`;
        this.i += 1;
      }
      return new FlowParser(text, lineNo).parseAll();
    }
    if (first === '"' || first === "'") {
      const { value, end } = readQuoted(rest, 0, lineNo);
      const tail = rest.slice(end).trim();
      if (tail !== '' && !tail.startsWith('#')) throw this.error(`unexpected text after quoted string: ${tail}`, index);
      return value;
    }
    const comment = commentStart(rest);
    let text = (comment === -1 ? rest : rest.slice(0, comment)).trim();
    // Plain scalar continued on more-indented lines (folded with spaces).
    if (comment === -1) {
      while (this.i < this.lines.length && !isBlank(this.lines[this.i]) && indentOf(this.lines[this.i]) > parentIndent) {
        const next = this.lines[this.i].trim();
        if (splitKey(next, this.i + 1) || isSequenceItem(next)) break;
        const nextComment = commentStart(next);
        text += ` ${(nextComment === -1 ? next : next.slice(0, nextComment)).trim()}`;
        this.i += 1;
        if (nextComment !== -1) break;
      }
    }
    // As in YAML itself: `: ` (or a trailing `:`) cannot appear inside a plain scalar value. Quote the value instead.
    if (/:(\s|$)/.test(text)) throw this.error(`a plain value cannot contain ": "; quote it: ${text}`, index);
    return plainValue(text);
  }

  blockScalar(header, index, parentIndent) {
    const match = header.match(/^([|>])([+-]?)([1-9]?)([+-]?)\s*(#.*)?$/);
    if (!match) throw this.error(`bad block scalar header: ${header}`, index);
    const style = match[1];
    const chomp = match[2] || match[4] || '';
    let contentIndent = match[3] ? parentIndent + Number(match[3]) : null;
    const body = [];
    while (this.i < this.lines.length) {
      const line = this.lines[this.i];
      if (line.trim() === '') {
        body.push('');
        this.i += 1;
        continue;
      }
      const lineIndent = indentOf(line);
      if (contentIndent === null) {
        if (lineIndent <= parentIndent) break;
        contentIndent = lineIndent;
      }
      if (lineIndent < contentIndent) break;
      body.push(line.slice(contentIndent));
      this.i += 1;
    }
    let trailing = 0;
    while (body.length && body[body.length - 1] === '') {
      body.pop();
      trailing += 1;
    }
    let text;
    if (style === '|') {
      text = body.join('\n');
    } else {
      text = '';
      for (let k = 0; k < body.length; k += 1) {
        const piece = body[k];
        if (k === 0) text = piece;
        else if (piece === '') text += '\n';
        else if (/^\s/.test(piece) || /^\s/.test(body[k - 1]) || body[k - 1] === '') text += (text.endsWith('\n') ? '' : '\n') + piece;
        else text += ` ${piece}`;
      }
    }
    if (body.length === 0) return '';
    if (chomp === '-') return text;
    if (chomp === '+') return `${text}\n${'\n'.repeat(trailing)}`;
    return `${text}\n`;
  }

  value(rest, index, indent) {
    if (rest === '' || rest.startsWith('#')) {
      this.skipBlank();
      if (this.i >= this.lines.length) return null;
      this.checkLine(this.i);
      const nextIndent = indentOf(this.lines[this.i]);
      const nextContent = this.lines[this.i].slice(nextIndent);
      if (nextIndent > indent) return this.node(nextIndent);
      if (nextIndent === indent && isSequenceItem(nextContent)) return this.sequence(indent);
      return null;
    }
    if (rest[0] === '|' || rest[0] === '>') return this.blockScalar(rest, index, indent);
    return this.inline(rest, index, indent);
  }

  mapping(indent) {
    const out = {};
    for (;;) {
      this.skipBlank();
      if (this.i >= this.lines.length) break;
      this.checkLine(this.i);
      const line = this.lines[this.i];
      const lineIndent = indentOf(line);
      if (lineIndent < indent) break;
      if (lineIndent > indent) throw this.error('unexpected indentation');
      const content = line.slice(indent);
      if (isSequenceItem(content)) break;
      if (indent === 0 && /^(---|\.\.\.)\s*$/.test(content)) break;
      const entry = splitKey(content, this.i + 1);
      if (!entry) throw this.error(`expected "key: value", got: ${content.trim()}`);
      if (Object.hasOwn(out, entry.key)) throw this.error(`duplicate key "${entry.key}"`);
      const index = this.i;
      this.i += 1;
      out[entry.key] = this.value(entry.rest, index, indent);
    }
    return out;
  }

  sequence(indent) {
    const out = [];
    for (;;) {
      this.skipBlank();
      if (this.i >= this.lines.length) break;
      this.checkLine(this.i);
      const line = this.lines[this.i];
      const lineIndent = indentOf(line);
      if (lineIndent < indent) break;
      if (lineIndent > indent) throw this.error('unexpected indentation');
      const content = line.slice(indent);
      if (!isSequenceItem(content)) break;
      const afterDash = content.slice(1);
      const rest = afterDash.trim();
      const index = this.i;
      if (rest === '' || rest.startsWith('#')) {
        this.i += 1;
        out.push(this.value('', index, indent));
        continue;
      }
      if (rest[0] === '|' || rest[0] === '>') {
        this.i += 1;
        out.push(this.blockScalar(rest, index, indent));
        continue;
      }
      if (isSequenceItem(rest) || splitKey(rest, index + 1)) {
        // Re-read the item as a nested block at the column after "- ".
        const column = indent + 1 + (afterDash.length - afterDash.trimStart().length);
        this.lines[this.i] = ' '.repeat(column) + rest;
        out.push(this.node(column));
        continue;
      }
      this.i += 1;
      out.push(this.inline(rest, index, indent));
    }
    return out;
  }
}
