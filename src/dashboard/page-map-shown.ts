/** Whether the wiki that `/wiki` opens has a page map, and so the menu its row. As `home-day.ts`: the menu asks on every
 *  page and is loaded in Node, so this module imports nothing, and `createDashboardRoutes` sets the answer. */
let ask: () => boolean = () => false;

export const setPageMapShown = (answer: () => boolean): void => void (ask = answer);

export const pageMapShown = (): boolean => ask();
