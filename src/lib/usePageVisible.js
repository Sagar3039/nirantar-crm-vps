import { useEffect, useState } from "react";

/** true while the browser tab is visible; flips with the Page Visibility API. */
export default function usePageVisible() {
  const read = () => (typeof document === "undefined" ? true : document.visibilityState !== "hidden");
  const [visible, setVisible] = useState(read);
  useEffect(() => {
    const onChange = () => setVisible(read());
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return visible;
}
