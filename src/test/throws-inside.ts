/** Throws from two frames down, so that the stack has two places in muninn's source. */
function inside(text: string): never {
  throw Object.assign(new TypeError(`no code for ${text}`), { code: "ERR_X" });
}

export function throwsInside(text: string): unknown {
  return [inside(text)]; // in a list: a tail call would leave this frame out of the stack
}
