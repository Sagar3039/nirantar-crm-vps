/**
 * @sendgrid/mail, loaded on first use. Every function instance loads the whole codebase at cold start and most never
 * send email; the SendGrid client (with axios) is about 240 ms of that. Same singleton as require("@sendgrid/mail").
 */
module.exports = {
  setApiKey: (...args) => require("@sendgrid/mail").setApiKey(...args),
  send: (...args) => require("@sendgrid/mail").send(...args),
};
