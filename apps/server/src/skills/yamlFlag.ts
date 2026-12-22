type Yaml = typeof import("yaml");

/** Up to a comment, which stays. */
const lineAt = (key: string) =>
  new RegExp(`^${key}[ \\t]*:[^#\\r\\n]*?(?=[ \\t]*(?:#[^\\r\\n]*)?$)`, "m");

/**
 * Sets one boolean in a YAML mapping by changing only its own text, so comments, order and
 * formatting stay. Returns undefined when the text has no place for it.
 */
export function setYamlFlag(
  yaml: Yaml,
  text: string,
  [parent, key]: readonly [parent: string | undefined, key: string],
  value: boolean,
): string | undefined {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const append = (block: string) =>
    text + (text === "" || text.endsWith("\n") ? "" : eol) + block + eol;
  const replace = (start: number, end: number, replacement: string) =>
    text.slice(0, start) + replacement + text.slice(end);

  const document = yaml.parseDocument(text);
  if (document.errors.length > 0) {
    // Agents also read frontmatter with an unquoted colon in a value, which strict YAML rejects.
    if (parent !== undefined) return undefined;
    const line = lineAt(key).exec(text);
    return line
      ? replace(line.index, line.index + line[0].length, `${key}: ${value}`)
      : append(`${key}: ${value}`);
  }

  const setIn = (
    map: unknown,
    whenAbsent: (flow: boolean, first: number | undefined) => string,
  ) => {
    if (!yaml.isMap(map)) return undefined;
    const pair = map.items.find((item) => yaml.isScalar(item.key) && item.key.value === key);
    if (pair === undefined) {
      const first = map.items[0]?.key;
      return whenAbsent(map.flow === true, yaml.isScalar(first) ? first.range?.[0] : undefined);
    }
    if (!yaml.isScalar(pair.value) || !pair.value.range) return undefined;
    const [start, end] = pair.value.range;
    if (start !== end) return replace(start, end, String(value));
    // An empty value sits right behind the colon, or right before a comment.
    const before = /\s/.test(text.charAt(start - 1)) ? "" : " ";
    return replace(start, end, `${before}${value}${text.charAt(end) === "#" ? " " : ""}`);
  };

  const root = document.contents;
  const empty = root === null || (yaml.isScalar(root) && root.value === null);
  if (parent === undefined) {
    if (empty) return append(`${key}: ${value}`);
    return setIn(root, (flow, first) =>
      flow && first !== undefined
        ? replace(first, first, `${key}: ${value}, `)
        : append(`${key}: ${value}`),
    );
  }

  const block = `${parent}:${eol}  ${key}: ${value}`;
  if (empty) return append(block);
  if (!yaml.isMap(root)) return undefined;
  const pair = root.items.find((item) => yaml.isScalar(item.key) && item.key.value === parent);
  if (pair === undefined) return root.flow ? undefined : append(block);
  if (pair.value === null || (yaml.isScalar(pair.value) && pair.value.value === null)) {
    const range = yaml.isScalar(pair.value) ? pair.value.range : undefined;
    if (!range || root.flow) return undefined;
    // Behind a comment on the same line.
    const rest = /^[^\r\n]*/.exec(text.slice(range[1]))?.[0] ?? "";
    return replace(range[0], range[1] + rest.length, `${rest}${eol}  ${key}: ${value}`);
  }
  return setIn(pair.value, (flow, first) => {
    if (first === undefined) {
      const range = yaml.isMap(pair.value) ? pair.value.range : undefined;
      return range ? replace(range[0], range[1], `{ ${key}: ${value} }`) : text;
    }
    if (flow) return replace(first, first, `${key}: ${value}, `);
    const indent = text.slice(text.lastIndexOf("\n", first - 1) + 1, first);
    return replace(first, first, `${key}: ${value}${eol}${indent}`);
  });
}
