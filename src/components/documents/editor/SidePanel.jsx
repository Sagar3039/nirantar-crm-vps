/**
 * The editor's side panel: document name + kind, roles (add / rename / recolour / remove with reassignment), the fields
 * each role fills, and plain-language checks. Clicking a field or a check jumps to its block.
 */
import { useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Info, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FormDialog, NativeSelect } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { DOCUMENT_KINDS } from "../documentModel";
import { fieldKindLabel, fieldsSummary, isHexColor, kindSummary, roleFieldCounts } from "./editorModel";
import { FIELD_ICONS, RoleDot, ToolButton } from "./editorUi";

function PanelSection({ title, description, actions, children, className }) {
  return (
    <section className={cn("border-b border-line px-4 py-4 last:border-b-0", className)}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="eyebrow">{title}</h3>
          {description ? <p className="mt-1 text-[12px] text-ink-3">{description}</p> : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

function RemoveRoleDialog({ role, roles, count, onCancel, onConfirm }) {
  const { t } = useTranslation("documents");
  const others = roles.filter((r) => r.id !== role.id);
  const [target, setTarget] = useState(others[0]?.id || "");
  if (!others.length) {
    return (
      <FormDialog
        open
        onOpenChange={(o) => { if (!o) onCancel(); }}
        size="sm"
        title={role.label ? t("editor.side.removeTitle", { name: role.label }) : t("editor.side.removeThis")}
        description={t("editor.side.onlyRole", { name: role.label || t("editor.side.thisRole"), count })}
        cancelText={t("common:actions.close")}
      >
        <p className="text-[13px] text-ink-2">{t("editor.side.onlyRoleBody")}</p>
      </FormDialog>
    );
  }
  return (
    <FormDialog
      open
      onOpenChange={(o) => { if (!o) onCancel(); }}
      size="sm"
      title={role.label ? t("editor.side.removeTitle", { name: role.label }) : t("editor.side.removeThis")}
      description={t("editor.side.chooseOther", { name: role.label || t("editor.side.thisRole"), count })}
      onSubmit={() => onConfirm(target)}
      submitText={t("editor.side.moveAndRemove")}
      submitDisabled={!target}
      danger
    >
      <Field label={t("editor.side.moveTo")}>
        <NativeSelect value={target} onChange={(e) => setTarget(e.target.value)}>
          {others.map((r) => <option key={r.id} value={r.id}>{r.label || t("editor.unnamedRole")}</option>)}
        </NativeSelect>
      </Field>
    </FormDialog>
  );
}

function RolesSection({ roles, blocks, readOnly, onAddRole, onUpdateRole, onRemoveRole }) {
  const { t } = useTranslation("documents");
  const counts = useMemo(() => roleFieldCounts(blocks), [blocks]);
  const [removing, setRemoving] = useState(null);
  const listRef = useRef(null);
  const addRef = useRef(null);
  // New role: straight into its name box. Removed role: back to "Add role" (its row and button are gone).
  const add = () => {
    onAddRole();
    window.setTimeout(() => {
      const input = listRef.current?.querySelector("li:last-child input[data-role-name]");
      input?.focus();
      input?.select();
    }, 0);
  };
  const removeNow = (id, target) => {
    onRemoveRole(id, target);
    window.setTimeout(() => addRef.current?.focus(), 0);
  };
  return (
    <PanelSection
      title={t("editor.side.roles")}
      description={t("editor.side.rolesBody")}
      actions={readOnly ? null : (
        <Button ref={addRef} type="button" size="sm" variant="outline" className="h-7 px-2 text-[12px]" onClick={add}>
          <Plus aria-hidden="true" /> {t("editor.side.addRole")}
        </Button>
      )}
    >
      {roles.length ? (
        <ul ref={listRef} className="space-y-2">
          {roles.map((role, i) => {
            const n = counts[role.id] || 0;
            const name = role.label || t("editor.side.roleN", { n: i + 1 });
            return (
              <li key={role.id} className="flex items-center gap-2">
                {readOnly ? (
                  <>
                    <RoleDot color={role.color} />
                    <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{name}</span>
                  </>
                ) : (
                  <>
                    <label
                      className="relative h-8 w-8 shrink-0 cursor-pointer overflow-hidden rounded-md border border-line-2 focus-within:ring-2 focus-within:ring-primary/60"
                      style={{ backgroundColor: isHexColor(role.color) ? role.color : "#71717a" }}
                    >
                      <span className="sr-only">{t("editor.side.color", { name })}</span>
                      <input
                        type="color"
                        value={isHexColor(role.color) ? role.color : "#71717a"}
                        onChange={(e) => onUpdateRole(role.id, { color: e.target.value }, `role-color:${role.id}`)}
                        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                      />
                    </label>
                    <Input
                      aria-label={t("editor.side.nameOf", { n: i + 1 })}
                      data-role-name=""
                      value={role.label || ""}
                      placeholder={t("editor.side.roleName")}
                      autoComplete="off"
                      className="h-8 min-w-0 flex-1 text-[13px]"
                      onChange={(e) => onUpdateRole(role.id, { label: e.target.value }, `role-label:${role.id}`)}
                    />
                  </>
                )}
                <span className="shrink-0 text-[11.5px] tabular-nums text-ink-3" title={t("editor.doc.fields", { count: n })}>
                  {t("editor.doc.fields", { count: n })}
                </span>
                {readOnly ? null : (
                  <ToolButton aria-label={t("editor.side.removeRole", { name })} tone="danger" onClick={() => (n ? setRemoving(role) : removeNow(role.id, null))}>
                    <Trash2 aria-hidden="true" />
                  </ToolButton>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-[12.5px] text-ink-3">{t("editor.side.noRoles")}{readOnly ? "" : ` ${t("editor.side.noRolesHint")}`}</p>
      )}
      {removing ? (
        <RemoveRoleDialog
          role={removing}
          roles={roles}
          count={counts[removing.id] || 0}
          onCancel={() => setRemoving(null)}
          onConfirm={(target) => { removeNow(removing.id, target); setRemoving(null); }}
        />
      ) : null}
    </PanelSection>
  );
}

function FieldsSection({ blocks, roles, onJump }) {
  const { t } = useTranslation("documents");
  const groups = useMemo(() => fieldsSummary(blocks, roles), [blocks, roles]);
  const total = groups.reduce((n, g) => n + g.fields.length, 0);
  return (
    <PanelSection title={t("editor.side.fields")} description={total ? t("editor.side.toFill", { count: total }) : t("editor.side.noFields")}>
      <div className="space-y-4">
        {groups.map((g) => {
          const name = g.role ? g.role.label || t("editor.unnamedRole") : t("editor.noRole");
          return (
            <div key={g.role?.id || "__none"}>
              <div className="flex items-center gap-2">
                <RoleDot color={g.role?.color || "#f59e0b"} />
                <span className={cn("min-w-0 flex-1 truncate text-[13px] font-medium", g.role ? "text-ink" : "text-amber-300")}>{name}</span>
                <span className="shrink-0 text-[11.5px] tabular-nums text-ink-3">
                  {g.fields.length ? t("editor.side.required", { n: g.required, count: g.fields.length }) : t("editor.side.none")}
                </span>
              </div>
              {g.fields.length ? (
                <>
                  <p className="mt-0.5 pl-[18px] text-[11.5px] text-ink-3">{kindSummary(g.kinds)}</p>
                  <ul className="mt-1.5 space-y-0.5 pl-3">
                    {g.fields.map(({ blockId, field }) => {
                      const Icon = FIELD_ICONS[field.kind] || FIELD_ICONS.text;
                      const label = String(field.label || "").trim() || fieldKindLabel(field.kind);
                      return (
                        <li key={blockId}>
                          <button
                            type="button"
                            onClick={() => onJump(blockId)}
                            className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[12.5px] text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
                          >
                            <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                            <span className="min-w-0 flex-1 truncate">{label}</span>
                            <span className="sr-only">{field.required ? t("editor.side.goToRequired", { kind: fieldKindLabel(field.kind) }) : t("editor.side.goTo", { kind: fieldKindLabel(field.kind) })}</span>
                            {field.required ? <span aria-hidden="true" className="text-[11px] text-ink-4">{t("editor.side.requiredTag")}</span> : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              ) : null}
            </div>
          );
        })}
      </div>
    </PanelSection>
  );
}

function ChecksSection({ hints, onJump }) {
  const { t } = useTranslation("documents");
  const warnings = hints.filter((h) => h.tone === "warn").length;
  return (
    <PanelSection title={t("editor.side.checks")} description={warnings ? t("editor.side.toFix", { count: warnings }) : undefined}>
      {hints.length ? (
        <ul className="space-y-1.5">
          {hints.map((h) => {
            const Icon = h.tone === "warn" ? AlertTriangle : Info;
            const body = (
              <>
                <Icon aria-hidden="true" className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", h.tone === "warn" ? "text-amber-400" : "text-ink-3")} />
                <span className="min-w-0 flex-1">{h.text}</span>
              </>
            );
            return (
              <li key={h.id}>
                {h.blockId ? (
                  <button
                    type="button"
                    onClick={() => onJump(h.blockId)}
                    className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
                  >
                    {body}
                    <span className="sr-only">{t("editor.side.goToBlock")}</span>
                  </button>
                ) : (
                  <div className="flex items-start gap-2 px-2 py-1.5 text-[12.5px] text-ink-2">{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="flex items-center gap-2 text-[12.5px] text-emerald-300">
          <CheckCircle2 aria-hidden="true" className="h-4 w-4" /> {t("editor.side.allGood")}
        </p>
      )}
    </PanelSection>
  );
}

/**
 * props: { doc, readOnly, hints, onPatch(patch, key), onAddRole(), onUpdateRole(id, patch, key), onRemoveRole(id, reassignTo),
 *          onJump(blockId) }
 */
export default function SidePanel({ doc, readOnly, hints, onPatch, onAddRole, onUpdateRole, onRemoveRole, onJump }) {
  const { t } = useTranslation("documents");
  const kindLabel = DOCUMENT_KINDS.find((k) => k.value === doc.kind)?.label || t("editor.side.other");
  return (
    <div>
      <PanelSection title={t("editor.doc.document")}>
        {readOnly ? (
          <dl className="space-y-2 text-[13px]">
            <div><dt className="text-[12px] text-ink-3">{t("editor.side.name")}</dt><dd className="text-ink">{doc.name || t("editor.side.untitled")}</dd></div>
            <div><dt className="text-[12px] text-ink-3">{t("editor.side.type")}</dt><dd className="text-ink">{kindLabel}</dd></div>
          </dl>
        ) : (
          <div className="space-y-3">
            <Field label={t("editor.side.name")} required>
              <Input value={doc.name} placeholder={t("editor.side.namePlaceholder")} autoComplete="off" onChange={(e) => onPatch({ name: e.target.value }, "name")} />
            </Field>
            <Field label={t("editor.side.type")}>
              <NativeSelect value={doc.kind} onChange={(e) => onPatch({ kind: e.target.value })}>
                {DOCUMENT_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
              </NativeSelect>
            </Field>
          </div>
        )}
      </PanelSection>
      <RolesSection
        roles={doc.roles}
        blocks={doc.blocks}
        readOnly={readOnly}
        onAddRole={onAddRole}
        onUpdateRole={onUpdateRole}
        onRemoveRole={onRemoveRole}
      />
      <FieldsSection blocks={doc.blocks} roles={doc.roles} onJump={onJump} />
      {readOnly ? null : <ChecksSection hints={hints} onJump={onJump} />}
    </div>
  );
}
