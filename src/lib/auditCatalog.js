/**
 * The audit log catalog (modules, actions, actor types) the Cloud Functions write with: functions/src/audit/catalog.json.
 * Imported here once so the screens and src/lib/auditLogModel.js (which takes it as an argument, for Node tests) agree.
 */
import catalog from "../../functions/src/audit/catalog.json";

export default catalog;
