import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import CanvasSurface from "@/components/automation/CanvasSurface";
import { StepPicker } from "@/components/automation/panels";
import * as M from "@/components/automation/workflowModel";

const tag = (name) => ({ ...M.createStep("add_tag"), name, config: { tag: name } });
const ie = { ...M.createStep("if_else"), name: "Branch?" };
ie.branches[0].name = "Yes";
const long = Array.from({ length: 14 }, (_, i) => tag(`L${i + 1}`));
const mode = new URLSearchParams(location.search).get("v");
const initial = mode === "long"
  ? { id: "w", triggers: [M.createTrigger("contact_created")], steps: long }
  : { id: "w", triggers: [M.createTrigger("contact_created")], steps: [tag("A"), tag("B"), tag("C"), ie, tag("D")] };
const lookups = { smsTemplates: [], emailTemplates: [], workflows: [], triggerLinks: [], pipelines: [], staff: [] };

function App() {
  const [workflow, setWorkflow] = useState(initial);
  const [selected, setSelected] = useState(null);
  const [picker, setPicker] = useState(null);
  const ref = useRef(null);
  window.__wf = workflow; window.__sel = selected; window.__surface = ref;
  const set = (steps) => setWorkflow((w) => ({ ...w, steps }));
  return (
    <div style={{ display: "flex", height: "100vh" }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <CanvasSurface
          ref={ref} resetKey="w" workflow={workflow} selected={selected} issues={[]} lookups={lookups}
          onBackgroundClick={() => { setSelected(null); setPicker(null); }}
          onSelect={setSelected} onAddTrigger={() => {}} onAddStep={(loc) => setPicker({ loc })}
          onAddAtEnd={() => setPicker({ loc: { parentId: null, slot: "root", index: workflow.steps.length } })}
          onMoveStep={(id, loc) => set(M.moveStep(workflow.steps, id, loc))}
          onInsertNew={(type, loc) => { setPicker(null); set(M.insertStep(workflow.steps, loc, { ...M.createStep(type), name: `NEW-${type}` })); }}
          onDuplicate={() => {}} onDelete={() => {}} onDeleteTrigger={() => {}}
        />
      </div>
      {picker && <StepPicker onPick={(type) => { set(M.insertStep(workflow.steps, picker.loc, { ...M.createStep(type), name: `CLICK-${type}` })); setPicker(null); }} onClose={() => setPicker(null)} dragApi={{ start: (e, t, l, i) => ref.current.startNewDrag(e, t, l, i), wasDragged: () => ref.current.wasDragged() }} />}
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
