/**
 * Wave module "calendars": Cloud Functions added by the calendars build agent. Every export here is
 * re-exported from functions/index.js automatically (see the wave block at the bottom of index.js).
 *
 *  getAppointmentByToken      public  { token } -> booking details for /appointment/:token
 *  getRescheduleAvailability  public  { token, from, to } -> { timezone, duration_minutes, slots:[{start,end}] }
 *  rescheduleAppointment      public  { token, start } -> updated booking view
 *  cancelAppointment          public  { token, reason } -> updated booking view
 *  appointmentReminders       schedule (every 5 minutes) email / SMS reminders per calendar settings
 */
const booking = require("../calendarBooking");
const { appointmentReminders } = require("../calendar/reminders");

module.exports = {
  getAppointmentByToken: booking.getAppointmentByToken,
  getRescheduleAvailability: booking.getRescheduleAvailability,
  rescheduleAppointment: booking.rescheduleAppointment,
  cancelAppointment: booking.cancelAppointment,
  appointmentReminders,
};
