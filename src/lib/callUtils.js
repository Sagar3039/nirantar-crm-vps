/**
 * Call utility functions for duration calculation, timer formatting, and labeling.
 */

/**
 * Formats a duration in seconds into standard "00 hr, 00 min, 00 sec" format.
 * Ensures hours, minutes, and seconds are always properly calculated and padded.
 * 
 * @param {number|string} totalSeconds - Total elapsed seconds.
 * @returns {string} e.g. "00 hr, 02 min, 15 sec"
 */
export function formatCallDuration(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const secs = sec % 60;
  const pad = (n) => String(n).padStart(2, "0");

  return `${pad(hrs)} hr, ${pad(mins)} min, ${pad(secs)} sec`;
}

/**
 * Formats a duration in seconds for digital timer display "00:00:00".
 * 
 * @param {number|string} totalSeconds - Total elapsed seconds.
 * @returns {string} e.g. "00:02:15"
 */
export function formatCallTimer(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const secs = sec % 60;
  const pad = (n) => String(n).padStart(2, "0");

  return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
}
