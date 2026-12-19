/** The categories with the most products, biggest first. `categoryMix` holds one row per category. */
export const topCategories = (categoryMix, count = 5) =>
  [...(categoryMix || [])]
    .filter((row) => row?.subject)
    .sort((a, b) => Number(b.A || 0) - Number(a.A || 0))
    .slice(0, count);

/** Long category names would run out of the chart. */
export const shortLabel = (text, max = 14) => {
  const label = String(text || "");
  return label.length > max ? `${label.slice(0, max - 1).trimEnd()}…` : label;
};
