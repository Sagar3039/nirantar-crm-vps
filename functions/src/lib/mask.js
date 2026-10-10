/** "ACxxxxxxxxxxxx" -> "AC1234******7890" style masking for display only. */
function maskSecret(value) {
  if (!value || typeof value !== "string") return null;
  if (value.length <= 10) return "****";
  return `${value.slice(0, 6)}*****${value.slice(-4)}`;
}

module.exports = { maskSecret };
