// Stand-in for src/hooks/useTwilioNumbers (power-dialer.integration.mjs): one number.
const value = { numbers: ["+15550009999"], availableNumbers: [], allNumbers: [], defaultNumber: "+15550009999", loading: false, error: null, refresh() {}, refetch() {} };
export default function useTwilioNumbers() { return value; }
