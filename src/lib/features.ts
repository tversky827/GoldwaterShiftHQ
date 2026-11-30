/**
 * Optional features, switched with environment settings (on unless set to "off").
 *   FEATURE_SWAPS=off  hides employee shift swaps everywhere (Goldwater, 2026-11-30).
 */
export const swapsEnabled = () => (process.env.FEATURE_SWAPS ?? "on").toLowerCase() !== "off";
