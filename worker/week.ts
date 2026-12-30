/** Whole weeks since 1970. The only time that is stored with a game. */
export const currentWeek = (): number => Math.floor(Date.now() / (7 * 24 * 60 * 60 * 1000));
