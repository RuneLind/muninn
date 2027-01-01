/**
 * Which names the next picture has. While the map moves, those that stand keep
 * their spot or go. When it rests there are two pictures to choose from: what
 * stands with what is missing, and the same view laid out as if one came to it
 * directly. This is the only place that compares them. No DOM.
 */
import { namesOf, type Laid, type NamesAsked } from "./map-names.ts";
import type { View } from "./map-view.ts";

export interface NextAsked extends Omit<NamesAsked, "before"> {
  /** What was opened or found and what lies over the map: the same text for the same things. */
  open: string;
  /** The whole map with nothing open, when it stands there or is on its way there: it always has the same names. */
  whole: View | null;
}

interface Rest extends Laid {
  view: View;
  open: string;
}
/** What one picture has to know of the one before, and of the last rest. */
export interface Kept extends Laid {
  view: View;
  /** The map has had another zoom since the last rest. */
  zoomed: boolean;
  rest: Rest;
  /** On the way to the whole map: the names it has there. */
  there?: Laid & { view: View };
}

/** After a zoom what stands may have this many names of areas fewer than the view has directly: one name less is seldom seen, and names that move are. */
const FEWER = 1;
/** Is what stands, with what is missing, as good as the same view come to directly? After a drag alone only the areas with neither name nor number count. */
export const asGood = (stands: Pick<Laid, "bare" | "named">, direct: Pick<Laid, "bare" | "named">, zoomed: boolean): boolean =>
  stands.bare <= direct.bare && (!zoomed || stands.named >= direct.named - FEWER);
/** Less than this is no zoom: where a flight ends the zoom is rounded. */
const SAME_ZOOM = 0.001;

export function nextNames(asked: NextAsked, was: Kept | null): Kept {
  const { view, open, whole } = asked;
  const lay = (before: NamesAsked["before"], at: Partial<NamesAsked> = {}) => namesOf({ ...asked, ...at, before });
  const rests = (laid: Laid): Kept => ({ ...laid, view, zoomed: false, rest: { ...laid, view, open } });
  if (!was) return rests(lay(null));

  const { rest } = was, zoomed = was.zoomed || Math.abs(view.k / rest.view.k - 1) > SAME_ZOOM;
  if (asked.moves) {
    let { names } = was, there: Kept["there"];
    if (whole) {
      there = was.there?.view === whole ? was.there : { ...lay(null, { view: whole, moves: false }), view: whole };
      // One that has another spot there goes now, or it would jump at the end.
      const then = new Map(there.names.map((n) => [n.key, n]));
      names = names.filter((n) => { const to = then.get(n.key); return to && to.form === n.form && to.spot === n.spot && to.push === n.push && String(to.anchor) === String(n.anchor); });
    }
    return { ...lay({ ...was, names, first: false }), view, zoomed, rest, there };
  }

  const changed = open !== rest.open;
  // The same rest drawn again is the same picture.
  if (!changed && view.x === rest.view.x && view.y === rest.view.y && view.k === rest.view.k) return rests(rest);
  const stands = lay({ ...was, first: changed });
  if (!whole && !zoomed && !stands.bare) return rests(stands);
  const direct = lay(null);
  return rests(!whole && asGood(stands, direct, zoomed) ? stands : direct);
}
