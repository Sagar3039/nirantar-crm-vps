import React from "react";
import GHLTasksView from "../tasks/GHLTasksView";

export default function TasksView({ accountId, contacts }) {
  return <GHLTasksView accountId={accountId} contacts={contacts} />;
}
