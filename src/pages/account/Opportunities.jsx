import { useParams } from "react-router-dom";
import PipelineBoard from "@/components/pipeline/PipelineBoard";

export default function Opportunities() {
  const { accountId } = useParams();

  return (
    <PipelineBoard
      accountId={accountId}
      title="Opportunities"
      subtitle="Track leads, manage pipeline stages, and close opportunities"
    />
  );
}