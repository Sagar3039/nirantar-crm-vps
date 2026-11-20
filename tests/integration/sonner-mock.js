// Records toasts instead of rendering them (billing integration test): toasts.list = [{ type, message }].
export const toasts = { list: [] };
const record = (type) => (message) => { toasts.list.push({ type, message: String(message) }); return toasts.list.length; };
export const toast = Object.assign(record('default'), {
  success: record('success'), error: record('error'), info: record('info'), warning: record('warning'), message: record('default'),
  loading: record('loading'), custom: record('custom'), promise: (p) => p, dismiss: () => {},
});
export const Toaster = () => null;
