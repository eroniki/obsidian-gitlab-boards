/** One day: longer intervals overflow the browser timer (about 24.8 days) and would fire at once, nonstop. */
export const MAX_REFRESH_MINUTES = 24 * 60;

/** 0 turns auto refresh off; anything else is kept between 1 minute and a day. */
export function clampRefreshMinutes(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.min(MAX_REFRESH_MINUTES, Math.max(1, n)) : 0;
}
