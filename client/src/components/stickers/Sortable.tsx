/** Sortable — a list whose items are dragged into another order. A press that does not move stays a click. */

import type { ReactNode } from "react";
import { closestCenter, DndContext, MouseSensor, TouchSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, rectSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

/** How far the mouse moves before it is a drag, in px. */
const DRAG_DISTANCE = 6;
/** A finger that moves at once scrolls; one that rests first drags. In ms, and px it may tremble meanwhile. */
const HOLD = { delay: 250, tolerance: 8 };

/** The library's own texts are English and name items by id. Moving without a pointer is in each item's menu instead. */
const nothing = () => undefined;
const SILENT = {
  announcements: { onDragStart: nothing, onDragOver: nothing, onDragEnd: nothing, onDragCancel: nothing },
  screenReaderInstructions: { draggable: "" },
};

export function Sortable({ ids, onOrder, children }: { ids: string[]; onOrder: (ids: string[]) => void; children: ReactNode }) {
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: DRAG_DISTANCE } }),
    useSensor(TouchSensor, { activationConstraint: HOLD }),
  );

  function handleDragEnd({ active, over }: DragEndEvent) {
    const from = ids.indexOf(String(active.id));
    const to = over ? ids.indexOf(String(over.id)) : -1;
    if (from >= 0 && to >= 0 && from !== to) onOrder(arrayMove(ids, from, to));
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} accessibility={SILENT} onDragEnd={handleDragEnd}>
      <SortableContext items={ids} strategy={rectSortingStrategy}>{children}</SortableContext>
    </DndContext>
  );
}

export function SortableItem({ id, disabled = false, children }: { id: string; disabled?: boolean; children: ReactNode }) {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id, disabled });
  return (
    <div ref={setNodeRef} className="sticker-sortable" data-dragging={isDragging || undefined}
      style={{ transform: CSS.Translate.toString(transform), transition }} {...listeners}>
      {children}
    </div>
  );
}
