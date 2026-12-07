/**
 * The paper sheet: blocks in order, each selectable with a small action bar (drag, move up / down, duplicate, delete),
 * drag-and-drop reordering (@hello-pangea/dnd), and a "+" between blocks that opens the block menu.
 * Read-only renders the same blocks without any editing chrome.
 */
import { DragDropContext, Draggable, Droppable } from "@hello-pangea/dnd";
import { ArrowDown, ArrowUp, Copy, FileText, GripVertical, Plus, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { BLOCK_MENU, blockTypeLabel } from "./editorModel";
import { MENU_ICONS, ToolButton, blockIcon } from "./editorUi";
import BlockMenu from "./BlockMenu";
import { DividerBlock, HeadingBlock, PageBreakBlock } from "./blocks/SimpleBlocks";
import TextBlock from "./blocks/TextBlock";
import ImageBlock from "./blocks/ImageBlock";
import TableBlock from "./blocks/TableBlock";
import PricingBlock from "./blocks/PricingBlock";
import FieldBlock from "./blocks/FieldBlock";

const QUICK_START = ["heading", "text", "pricing", "field:signature"];

function BlockBody({ block, ctx, selected }) {
  const { t } = useTranslation("documents");
  const common = {
    block,
    selected,
    readOnly: ctx.readOnly,
    onChange: (patch, opts) => ctx.onBlockChange(block.id, patch, opts),
  };
  switch (block.type) {
    case "heading": return <HeadingBlock {...common} />;
    case "text": return <TextBlock {...common} />;
    case "image": return <ImageBlock {...common} canPickMedia={ctx.canPickMedia} onPickImage={() => ctx.onPickImage(block.id)} />;
    case "table": return <TableBlock {...common} />;
    case "pricing": return <PricingBlock {...common} currency={ctx.currency} accountId={ctx.accountId} products={ctx.products} />;
    case "field": return <FieldBlock {...common} roles={ctx.roles} />;
    case "divider": return <DividerBlock />;
    case "page_break": return <PageBreakBlock />;
    default: return <p data-block-content className="text-[13px] text-zinc-400">{t("editor.canvas.unknown", { type: String(block.type) })}</p>;
  }
}

function BlockFrame({ block, index, count, selected, ctx, dragHandleProps, dragging, children }) {
  const { t } = useTranslation("documents");
  const label = blockTypeLabel(block);
  const Icon = blockIcon(block);
  const { readOnly } = ctx;
  const showBar = selected || dragging;
  const select = () => { if (!selected && !readOnly) ctx.onSelect(block.id); };
  return (
    <div
      data-block-id={block.id}
      tabIndex={-1}
      role="group"
      aria-label={t("editor.canvas.position", { label, n: index + 1, count })}
      onFocusCapture={select}
      onMouseDown={select}
      className={cn(
        "group/block relative -mx-3 rounded-md px-3 py-2 outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-blue-500",
        selected ? "ring-2 ring-blue-500/70" : !readOnly && "hover:ring-1 hover:ring-zinc-300",
        dragging && "bg-white shadow-2xl ring-2 ring-blue-500/70"
      )}
    >
      {readOnly ? null : (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute -top-2.5 left-2 z-10 inline-flex items-center gap-1 rounded bg-blue-600 px-1.5 py-0.5 text-[10.5px] font-semibold leading-none text-white transition-opacity",
            showBar ? "opacity-100" : "opacity-0"
          )}
        >
          <Icon className="h-3 w-3" /> {label}
        </span>
      )}
      {children}
      {/* After the content in the DOM, so Tab reaches the block's own controls first; drawn at the top. */}
      {readOnly ? null : (
        <div
          role="group"
          aria-label={t("editor.canvas.actions", { label })}
          className={cn(
            "absolute -top-4 right-2 z-10 flex items-center gap-0.5 rounded-lg border border-line bg-surface-2 p-0.5 text-ink shadow-lg transition-opacity",
            showBar
              ? "opacity-100"
              : "pointer-events-none opacity-0 group-hover/block:pointer-events-auto group-hover/block:opacity-100 group-focus-within/block:pointer-events-auto group-focus-within/block:opacity-100"
          )}
        >
          <div
            {...dragHandleProps}
            aria-label={t("editor.canvas.drag", { label: label.toLowerCase() })}
            className="grid h-7 w-7 cursor-grab place-items-center rounded-md text-ink-3 hover:bg-surface-4 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary active:cursor-grabbing"
          >
            <GripVertical aria-hidden="true" className="h-3.5 w-3.5" />
          </div>
          <ToolButton data-action="up" aria-label={t("editor.canvas.up", { label: label.toLowerCase() })} disabled={index === 0} onClick={() => ctx.onMove(block.id, -1)}>
            <ArrowUp aria-hidden="true" />
          </ToolButton>
          <ToolButton data-action="down" aria-label={t("editor.canvas.down", { label: label.toLowerCase() })} disabled={index === count - 1} onClick={() => ctx.onMove(block.id, 1)}>
            <ArrowDown aria-hidden="true" />
          </ToolButton>
          <ToolButton data-action="duplicate" aria-label={t("editor.canvas.duplicate", { label: label.toLowerCase() })} onClick={() => ctx.onDuplicate(block.id)}>
            <Copy aria-hidden="true" />
          </ToolButton>
          <ToolButton data-action="delete" tone="danger" aria-label={t("editor.canvas.delete", { label: label.toLowerCase() })} onClick={() => ctx.onRemove(block.id)}>
            <Trash2 aria-hidden="true" />
          </ToolButton>
        </div>
      )}
    </div>
  );
}

/** The "+" between blocks (inserts at `index`). */
function InsertSlot({ index, onInsert }) {
  const { t } = useTranslation("documents");
  return (
    <div className="group/slot relative flex h-6 items-center justify-center">
      <span aria-hidden="true" className="absolute inset-x-0 top-1/2 h-px bg-blue-400 opacity-0 transition-opacity group-hover/slot:opacity-60 group-focus-within/slot:opacity-60" />
      <BlockMenu
        onPick={(key) => onInsert(index, key)}
        trigger={
          <button
            type="button"
            aria-label={t("editor.canvas.insert", { n: index + 1 })}
            className="relative z-[1] grid h-5 w-5 place-items-center rounded-full border border-blue-500 bg-white text-blue-600 opacity-0 shadow-sm transition-opacity hover:bg-blue-50 focus-visible:opacity-100 group-hover/slot:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100"
          >
            <Plus aria-hidden="true" className="h-3 w-3" />
          </button>
        }
      />
    </div>
  );
}

function EmptyDocument({ onInsert, readOnly }) {
  const { t } = useTranslation("documents");
  return (
    <div data-empty-doc="" className="flex flex-col items-center py-16 text-center">
      <FileText aria-hidden="true" className="h-8 w-8 text-zinc-300" />
      <p className="mt-3 text-[15px] font-semibold text-zinc-800">{readOnly ? t("editor.canvas.empty") : t("editor.canvas.start")}</p>
      {readOnly ? null : (
        <>
          <p className="mt-1 max-w-[42ch] text-[13px] text-zinc-500">{t("editor.canvas.startBody")}</p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            {QUICK_START.map((key) => {
              const Icon = MENU_ICONS[key];
              const item = BLOCK_MENU.find((m) => m.key === key);
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onInsert(0, key)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[13px] font-medium text-zinc-700 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700"
                >
                  <Icon aria-hidden="true" className="h-4 w-4" /> {item?.label}
                </button>
              );
            })}
            <BlockMenu
              onPick={(key) => onInsert(0, key)}
              trigger={
                <button type="button" className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-zinc-300 bg-white px-3 py-2 text-[13px] font-medium text-zinc-600 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700">
                  <Plus aria-hidden="true" className="h-4 w-4" /> {t("editor.canvas.more")}
                </button>
              }
            />
          </div>
        </>
      )}
    </div>
  );
}

/**
 * ctx: { blocks, roles, selectedId, readOnly, currency, accountId, products, canPickMedia,
 *        onSelect(id), onInsert(index, key), onMove(id, delta), onMoveTo(from, to), onDuplicate(id), onRemove(id),
 *        onBlockChange(id, patch, opts), onPickImage(id) }
 */
export default function BlockCanvas({ ctx }) {
  const { t } = useTranslation("documents");
  const { blocks, selectedId, readOnly } = ctx;
  const count = blocks.length;

  if (!count) return <EmptyDocument onInsert={ctx.onInsert} readOnly={readOnly} />;

  if (readOnly) {
    return (
      <div className="flex flex-col gap-3">
        {blocks.map((block, index) => (
          <BlockFrame key={block.id} block={block} index={index} count={count} selected={false} ctx={ctx}>
            <BlockBody block={block} ctx={ctx} selected={false} />
          </BlockFrame>
        ))}
      </div>
    );
  }

  return (
    <>
      <DragDropContext
        dragHandleUsageInstructions={t("editor.canvas.dnd.instructions")}
        onDragStart={(start, p) => p.announce(t("editor.canvas.dnd.lifted", { n: start.source.index + 1 }))}
        onDragUpdate={(update, p) => p.announce(update.destination ? t("editor.canvas.dnd.moved", { n: update.destination.index + 1 }) : t("editor.canvas.dnd.outside"))}
        onDragEnd={({ source, destination, reason }, p) => {
          p.announce(reason === "CANCEL" ? t("editor.canvas.dnd.cancelled", { n: source.index + 1 }) : destination ? t("editor.canvas.dnd.dropped", { from: source.index + 1, n: destination.index + 1 }) : t("editor.canvas.dnd.cancelled", { n: source.index + 1 }));
          if (destination && destination.index !== source.index) ctx.onMoveTo(source.index, destination.index);
        }}
      >
        <Droppable droppableId="document-blocks">
          {(drop) => (
            <div ref={drop.innerRef} {...drop.droppableProps}>
              {blocks.map((block, index) => (
                <Draggable key={block.id} draggableId={block.id} index={index}>
                  {(drag, snap) => (
                    <div ref={drag.innerRef} {...drag.draggableProps}>
                      <InsertSlot index={index} onInsert={ctx.onInsert} />
                      <BlockFrame
                        block={block}
                        index={index}
                        count={count}
                        selected={block.id === selectedId}
                        ctx={ctx}
                        dragHandleProps={drag.dragHandleProps}
                        dragging={snap.isDragging}
                      >
                        <BlockBody block={block} ctx={ctx} selected={block.id === selectedId} />
                      </BlockFrame>
                    </div>
                  )}
                </Draggable>
              ))}
              {drop.placeholder}
            </div>
          )}
        </Droppable>
      </DragDropContext>
      <BlockMenu
        onPick={(key) => ctx.onInsert(count, key)}
        trigger={
          <button
            type="button"
            className="mt-5 flex w-full items-center justify-center gap-1.5 rounded-lg border-2 border-dashed border-zinc-200 py-3 text-[13px] font-medium text-zinc-500 transition-colors hover:border-blue-300 hover:bg-blue-50/60 hover:text-blue-700 data-[state=open]:border-blue-300 data-[state=open]:text-blue-700"
          >
            <Plus aria-hidden="true" className="h-4 w-4" /> {t("editor.canvas.add")}
          </button>
        }
      />
    </>
  );
}
