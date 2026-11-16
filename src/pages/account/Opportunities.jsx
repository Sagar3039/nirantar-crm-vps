import { useParams } from "react-router-dom";
import PipelineBoard from "@/components/pipeline/PipelineBoard";

export default function Opportunities() {
  const { accountId } = useParams();

  // Keyed by sub-account so switching accounts starts fresh (live listeners, saved filters, selection).
  return <PipelineBoard key={accountId || "none"} accountId={accountId} title="Opportunities" />;
}
