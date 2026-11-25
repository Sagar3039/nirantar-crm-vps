import { useCallback, useMemo, useState } from "react";
import { sameName } from "@/lib/customFieldNames";

/**
 * The error of a name that can't be saved as it is (the server found a duplicate, or it is empty): shown until the name
 * or its object changes.
 *   const refused = useRefusedName();
 *   refused.refuse(message, name, object);   refused.messageFor(name, object);   refused.clear();
 */
export default function useRefusedName() {
  const [state, setState] = useState(null); // { message, name, object }
  const refuse = useCallback((message, name, object = "") => setState({ message, name, object }), []);
  const clear = useCallback(() => setState(null), []);
  return useMemo(() => ({
    refuse,
    clear,
    messageFor: (name, object = "") => (state && state.object === object && sameName(state.name, name) ? state.message : ""),
  }), [state, refuse, clear]);
}
