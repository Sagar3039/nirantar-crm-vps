/** Opaque keyset cursors: base64url of [sort key, sort value, direction, id]. A cursor from another sort is refused. */
export function encodeCursor(sort, direction, value, id) {
  return Buffer.from(JSON.stringify([sort, direction, value, id])).toString("base64url");
}

export function decodeCursor(cursor, sort, direction) {
  if (!cursor) return null;
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(String(cursor), "base64url").toString("utf8"));
  } catch {
    return { error: "The cursor is not valid." };
  }
  if (!Array.isArray(parsed) || parsed.length !== 4 || typeof parsed[3] !== "string") return { error: "The cursor is not valid." };
  if (parsed[0] !== sort || parsed[1] !== direction) return { error: "The cursor belongs to another sort order." };
  return { value: parsed[2], id: parsed[3] };
}
