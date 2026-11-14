export const EntitlementsProvider = ({ children }) => children;
const ent = { ready: true, permissive: true, state: 'active', error: false, hasFeature: () => true, hasModule: () => true, limit: () => -1, limits: {}, usage: null, addons: [], refresh() {} };
export const useEntitlements = () => ent;
export const usePlanCatalog = () => ({ plans: [], loading: false });
