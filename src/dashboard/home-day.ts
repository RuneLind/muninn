/** Whether `/` shows the day here. The menu asks on every page, and Playwright's specs load the menu in Node,
 *  so this module imports nothing: `createDashboardRoutes` sets the answer. */
let ask: () => boolean = () => false;

export const setHomeShowsDay = (answer: () => boolean): void => void (ask = answer);

export const homeShowsDay = (): boolean => ask();
