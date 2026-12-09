/**
 * Split an order line's total pair quantity across the slots in a multi-pair pack.
 * The website (and the order line) sends how many pairs are needed, not how many packs.
 * StyleCodePairs.styleCodes repeats a colour once per pair inside the pack, so each
 * slot is one share of that total. The shares sum back to the line quantity.
 * Extra pairs from a remainder go to the earliest slots.
 * @param {number} lineQuantity - Total pairs requested on the order line
 * @param {number} slotCount - styleCodes length (one entry per pair in the pack)
 * @returns {number[]}
 */
export function quantitiesForPackSlots(lineQuantity, slotCount) {
  const qty = Math.max(0, Math.round(Number(lineQuantity) || 0));
  const slots = Math.max(0, Math.floor(Number(slotCount) || 0));
  if (slots === 0) return [];

  const base = Math.floor(qty / slots);
  let remainder = qty % slots;
  const quantities = [];
  for (let i = 0; i < slots; i += 1) {
    const extra = remainder > 0 ? 1 : 0;
    if (remainder > 0) remainder -= 1;
    quantities.push(base + extra);
  }
  return quantities;
}
