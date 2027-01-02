/**
 * json-pointer — RFC 6901 with two extensions: a `*` segment fans out over an array's indices or
 * an object's keys, and a `[key=value]` segment selects the children whose member `key` equals
 * that value.
 *
 * A version number that lives in "every entry of the listing" is one pointer,
 * `/plugins/*\/version`, rather than a loop the caller has to write and the config cannot express;
 * a number that lives in "the one entry named demo" is `/plugins/[name=demo]/version`, which the
 * `*` form cannot say without writing every sibling too. The reader returns one entry per leaf
 * with the concrete pointer it came from, so a disagreement can be named; the writer refuses to
 * create structure, because a missing key is a judgement call.
 */

/** RFC 6901 array indices: decimal, no leading zeros, and no `-` (there is nothing to append to). */
const INDEX = /^(?:0|[1-9][0-9]*)$/;

/** Re-escape a key on the way into a concrete pointer, so the result parses back to itself. */
function escapeSegment(segment) {
  return String(segment).replace(/~/g, '~0').replace(/\//g, '~1');
}

function isRecord(node) {
  return typeof node === 'object' && node !== null && !Array.isArray(node);
}

function hasMember(node, segment) {
  if (Array.isArray(node)) return INDEX.test(segment) && Number(segment) < node.length;
  if (isRecord(node)) return Object.hasOwn(node, segment);
  return false;
}

/** The keys `*` fans out over, in `Object.keys` order for an object and index order for an array. */
function childKeys(node) {
  if (Array.isArray(node)) return node.map((_, index) => String(index));
  if (isRecord(node)) return Object.keys(node);
  return [];
}

/** `[key=value]`: the selector form. A key may not contain `=` or `]`; the value may contain both. */
const KEYED = /^\[([^=\]]+)=(.*)\]$/;

/** `{ key, value }` when the segment is a `[key=value]` selector, else null. */
function keyedSelector(segment) {
  const match = KEYED.exec(segment);
  return match === null ? null : { key: match[1], value: match[2] };
}

/** The child keys of `node` whose child is a record with `child[key]` equal to `value`. */
function selectedKeys(node, { key, value }) {
  return childKeys(node).filter((childKey) => {
    const child = node[childKey];
    return isRecord(child) && String(child[key]) === value;
  });
}

/**
 * Segments of a pointer, unescaped (`~1` → `/`, `~0` → `~`). `''` → `[]`.
 * Throws when the pointer is neither empty nor starting with `/`.
 * @param {string} pointer
 * @returns {string[]}
 */
export function splitPointer(pointer) {
  if (pointer === '') return [];
  if (typeof pointer !== 'string' || !pointer.startsWith('/')) {
    throw new Error('JSON pointer must start with "/"');
  }
  return pointer
    .slice(1)
    .split('/')
    .map((segment) => segment.replace(/~1/g, '/').replace(/~0/g, '~'));
}

/**
 * Every leaf the pointer reaches. A missing non-`*` segment ends its branch with one entry whose
 * `value` is `undefined` (the caller must see a hole, never an empty list); `*` over a
 * non-container yields nothing for that branch; a `[key=value]` segment that selects nothing is a
 * hole too, because the caller asked for one named entry and it is not there.
 * @param {unknown} obj
 * @param {string} pointer
 * @returns {{ pointer: string, value: unknown }[]}
 */
export function getAll(obj, pointer) {
  const segments = splitPointer(pointer);
  const found = [];
  const walk = (node, index, prefix) => {
    if (index === segments.length) {
      found.push({ pointer: prefix, value: node });
      return;
    }
    const segment = segments[index];
    if (segment === '*') {
      for (const key of childKeys(node)) {
        walk(node[key], index + 1, `${prefix}/${escapeSegment(key)}`);
      }
      return;
    }
    const selector = keyedSelector(segment);
    if (selector !== null) {
      const keys = selectedKeys(node, selector);
      if (keys.length === 0) {
        found.push({ pointer: `${prefix}/${escapeSegment(segment)}`, value: undefined });
        return;
      }
      for (const key of keys) walk(node[key], index + 1, `${prefix}/${escapeSegment(key)}`);
      return;
    }
    const here = `${prefix}/${escapeSegment(segment)}`;
    if (!hasMember(node, segment)) {
      found.push({ pointer: here, value: undefined });
      return;
    }
    walk(node[segment], index + 1, here);
  };
  walk(obj, 0, '');
  return found;
}

/**
 * Set `value` on every leaf the pointer reaches; returns how many. Throws, naming the segment,
 * when a non-`*` segment is missing or a `[key=value]` segment selects nothing — this never
 * creates structure.
 * @param {object} obj
 * @param {string} pointer
 * @param {unknown} value
 * @returns {number}
 */
export function setAll(obj, pointer, value) {
  const segments = splitPointer(pointer);
  if (segments.length === 0) throw new Error('Cannot set the whole document');
  const walk = (node, index, prefix) => {
    const segment = segments[index];
    const isLast = index === segments.length - 1;
    const selector = keyedSelector(segment);
    const fanOut = (keys) => {
      let count = 0;
      for (const key of keys) {
        if (isLast) {
          node[key] = value;
          count += 1;
        } else {
          count += walk(node[key], index + 1, `${prefix}/${escapeSegment(key)}`);
        }
      }
      return count;
    };
    if (segment === '*') return fanOut(childKeys(node));
    if (selector !== null) {
      const keys = selectedKeys(node, selector);
      if (keys.length === 0) {
        throw new Error(`No entry with ${selector.key}="${selector.value}" at "${prefix}"`);
      }
      return fanOut(keys);
    }
    if (!hasMember(node, segment)) throw new Error(`No "${segment}" at "${prefix}"`);
    if (isLast) {
      node[segment] = value;
      return 1;
    }
    return walk(node[segment], index + 1, `${prefix}/${escapeSegment(segment)}`);
  };
  return walk(obj, 0, '');
}
