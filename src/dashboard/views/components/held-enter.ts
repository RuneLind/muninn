/**
 * Enter held down presses only the button it went down on. The browser repeats
 * the key on whatever has the focus, so a button that moves the focus to
 * another one would press that too, and often undo itself. Fields keep every
 * Enter. Space needs no rule: it presses when it comes up.
 *
 * Browser JS for a page's own script, once per page (`docPanelFocusScript`).
 */
export function heldEnterScript(): string {
  return `
    (function() {
      var wentDownOn = null;
      document.addEventListener('keydown', function(e) {
        if (e.key !== 'Enter') return;
        if (!e.repeat) wentDownOn = e.target;
        else if (e.target !== wentDownOn && e.target.closest && e.target.closest('button, a[href], summary')) e.preventDefault();
      }, true);
    })();
  `;
}
