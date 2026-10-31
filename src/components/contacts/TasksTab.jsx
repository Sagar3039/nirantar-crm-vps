import React from "react";
import GHLTasksView from "./tasks/GHLTasksView";

export default function TasksTab({ accountId, contacts }) {
  return <GHLTasksView accountId={accountId} contacts={contacts} />;
}
