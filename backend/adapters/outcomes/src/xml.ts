// A strict, minimal XML event reader for JUnit reports (B8, ADR 0018). Supports what JUnit XML uses: the XML
// declaration, comments, processing instructions, CDATA, elements with attributes, and the five predefined entities
// plus numeric character references. DOCTYPE (and with it any custom entity) is rejected, so nothing is ever expanded
// beyond the input: no XXE, no billion laughs. Text content is skipped (reports' output and messages are not kept).

export class XmlError extends Error {
  constructor(
    message: string,
    readonly offset: number,
  ) {
    super(`${message} at offset ${offset}`);
    this.name = 'XmlError';
  }
}

export interface XmlHandler {
  open(name: string, attrs: Readonly<Record<string, string>>): void;
  close(name: string): void;
}

const NAME = /^[A-Za-z_:][-A-Za-z0-9_:.]*$/;
const PREDEFINED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decode(raw: string, offset: number): string {
  return raw.replace(/&([^;&\s]*);?/g, (m, ent: string) => {
    if (!m.endsWith(';')) throw new XmlError('unterminated entity reference', offset);
    if (ent in PREDEFINED) return PREDEFINED[ent]!;
    const num = /^#(?:x([0-9a-fA-F]{1,6})|([0-9]{1,7}))$/.exec(ent);
    if (num) {
      const code = num[1] !== undefined ? parseInt(num[1], 16) : Number(num[2]);
      if (code > 0x10ffff || code === 0) throw new XmlError('invalid character reference', offset);
      return String.fromCodePoint(code);
    }
    throw new XmlError(`undefined entity &${ent};`, offset);
  });
}

function parseAttributes(src: string, offset: number): Record<string, string> {
  const attrs: Record<string, string> = Object.create(null) as Record<string, string>;
  const re = /\s*([^\s=/>]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
  let i = 0;
  while (i < src.length) {
    if (/\s/.test(src[i]!)) {
      i++;
      continue;
    }
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m) throw new XmlError('malformed attribute', offset + i);
    const name = m[1]!;
    if (!NAME.test(name)) throw new XmlError(`invalid attribute name ${name}`, offset + i);
    if (name in attrs) throw new XmlError(`duplicate attribute ${name}`, offset + i);
    attrs[name] = decode(m[2] ?? m[3] ?? '', offset + i);
    i = re.lastIndex;
  }
  return attrs;
}

/** The index of the '>' ending a start tag, skipping quoted attribute values (which may contain '>'). */
function tagEnd(xml: string, from: number): number {
  let quote: string | null = null;
  for (let j = from; j < xml.length; j++) {
    const c = xml[j]!;
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return j;
    else if (c === '<') return -1;
  }
  return -1;
}

/** Reads `xml` and reports elements in document order. Throws XmlError on anything malformed or unsupported. */
export function readXml(xml: string, handler: XmlHandler): void {
  const stack: string[] = [];
  let i = xml.charCodeAt(0) === 0xfeff ? 1 : 0;
  let root = false;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) {
      if (xml.slice(i).trim() && !stack.length) throw new XmlError('text outside the root', i);
      break;
    }
    if (!stack.length && xml.slice(i, lt).trim()) throw new XmlError('text outside the root', i);
    i = lt;
    if (xml.startsWith('<!--', i)) {
      const end = xml.indexOf('-->', i + 4);
      if (end < 0) throw new XmlError('unterminated comment', i);
      i = end + 3;
    } else if (xml.startsWith('<![CDATA[', i)) {
      if (!stack.length) throw new XmlError('CDATA outside the root', i);
      const end = xml.indexOf(']]>', i + 9);
      if (end < 0) throw new XmlError('unterminated CDATA', i);
      i = end + 3;
    } else if (xml.startsWith('<!', i)) {
      // <!DOCTYPE …> and anything else declared: refused (no DTDs, no custom entities).
      throw new XmlError('DOCTYPE and declarations are not allowed', i);
    } else if (xml.startsWith('<?', i)) {
      const end = xml.indexOf('?>', i + 2);
      if (end < 0) throw new XmlError('unterminated processing instruction', i);
      i = end + 2;
    } else if (xml.startsWith('</', i)) {
      const end = xml.indexOf('>', i);
      if (end < 0) throw new XmlError('unterminated end tag', i);
      const name = xml.slice(i + 2, end).trim();
      const open = stack.pop();
      if (open !== name) throw new XmlError(`</${name}> does not close <${open ?? ''}>`, i);
      handler.close(name);
      i = end + 1;
    } else {
      const end = tagEnd(xml, i + 1);
      if (end < 0) throw new XmlError('unterminated start tag', i);
      let body = xml.slice(i + 1, end);
      const selfClosing = body.endsWith('/');
      if (selfClosing) body = body.slice(0, -1);
      const nameEnd = body.search(/[\s]/);
      const name = nameEnd < 0 ? body : body.slice(0, nameEnd);
      if (!NAME.test(name)) throw new XmlError(`invalid element name ${name}`, i);
      if (!stack.length) {
        if (root) throw new XmlError('more than one root element', i);
        root = true;
      }
      const attrs = parseAttributes(nameEnd < 0 ? '' : body.slice(nameEnd), i);
      handler.open(name, attrs);
      if (selfClosing) handler.close(name);
      else stack.push(name);
      i = end + 1;
    }
  }
  if (stack.length) throw new XmlError(`<${stack[stack.length - 1]!}> is not closed`, xml.length);
  if (!root) throw new XmlError('no root element', 0);
}
