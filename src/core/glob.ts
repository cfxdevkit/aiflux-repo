/**
 * Tiny, dependency-free glob matcher supporting `*`, `**`, and `?`.
 * Matches POSIX-style paths. Sufficient for path/branch policy gates.
 */

function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        // `**` matches across path separators
        re += ".*";
        i++;
        // swallow a following slash so `**/foo` matches `foo`
        if (glob[i + 1] === "/") i++;
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else if (".+^${}()|[]\\".includes(c as string)) {
      re += `\\${c}`;
    } else {
      re += c;
    }
  }
  return new RegExp(`^${re}$`);
}

const cache = new Map<string, RegExp>();

export function matchGlob(glob: string, value: string): boolean {
  let re = cache.get(glob);
  if (!re) {
    re = globToRegExp(glob);
    cache.set(glob, re);
  }
  return re.test(value);
}

export function matchAny(globs: readonly string[], value: string): boolean {
  return globs.some((g) => matchGlob(g, value));
}
