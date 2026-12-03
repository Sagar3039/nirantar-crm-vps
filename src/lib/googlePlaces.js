/**
 * Google Places autocomplete for the create wizard ("Search Google by business name and city"). Only when the build
 * has a browser key (VITE_GOOGLE_PLACES_API_KEY, restricted to this site's referrer in the Google Cloud console);
 * without one the wizard hides the search box.
 *   placesEnabled()                -> boolean
 *   attachPlaces(input, onPlace)   -> Promise<detach()>; onPlace(place) with name, address, phone, website, types
 */
const KEY = (import.meta.env && import.meta.env.VITE_GOOGLE_PLACES_API_KEY) || "";
let loading = null;

export const placesEnabled = () => Boolean(KEY);

function load() {
  if (window.google?.maps?.places) return Promise.resolve(window.google);
  loading ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(KEY)}&libraries=places&loading=async&callback=__placesReady`;
    s.async = true;
    window.__placesReady = () => resolve(window.google);
    s.onerror = () => { loading = null; reject(new Error("Google Places could not be loaded.")); };
    document.head.appendChild(s);
  });
  return loading;
}

export async function attachPlaces(input, onPlace) {
  if (!KEY || !input) return () => {};
  const google = await load();
  const ac = new google.maps.places.Autocomplete(input, {
    types: ["establishment"],
    fields: ["name", "address_components", "international_phone_number", "formatted_phone_number", "website", "types"],
  });
  const l = ac.addListener("place_changed", () => onPlace(ac.getPlace() || {}));
  return () => { try { l.remove(); } catch { /* gone */ } };
}
