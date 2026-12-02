"use client";

import { play as playCue, unlock, type PlayOptions, type SoundName } from "cuelume";
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCenter, pointerWithin, rectIntersection, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";
import { animate, AnimatePresence, motion, motionValue, useMotionValue, useReducedMotion, type MotionValue } from "motion/react";
import { ArrowDown, ArrowRightLeft, CalendarDays, ChevronDown, LogOut, Pencil, Plus, Star, Trash2 } from "lucide-react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { AlertDialog, Popover } from "radix-ui";
import {
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { Toaster, toast } from "sonner";
import { NoteComposerInput } from "@/components/note-composer-input";
import { CheckIcon as Check, CrossIcon as X, SearchIcon as Search, UpArrowIcon } from "@/components/icons";
import { NoteDragHandle, NoteDropRow, NoteDropTarget, TopThreeDropRow, type NoteDragData } from "@/components/note-drag";
import { NoteLinkText } from "@/components/note-link-text";
import { parseStoredNote } from "@/lib/note";
import { calendarEventEndTime, hasCalendarEventEnded, type CalendarEvent } from "@/lib/calendar-events";
import { groupNotesByPeriod, localDateKey } from "@/lib/timeline";
import { noteMatchesSearch, searchTerms } from "@/lib/note-search";
import { reorderGroup } from "@/lib/note-order";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import type { NoteFeed, Reminder } from "@/lib/types";
import type { CustomFeed } from "@/lib/repositories/feeds";

function play(sound: SoundName, options?: PlayOptions) {
  playCue(sound, { ...options, volume: Math.min(1, (options?.volume ?? 1) * 1.4) });
}

type CalendarAccount = { id: string; email: string };

type NoteContextMenu = {
  noteId: string;
  x: number;
  y: number;
};

type PendingDeletion = {
  note: Reminder;
  originalIndex: number;
  timerId: number;
};

type LongPressGesture = {
  noteId: string;
  pointerId: number;
  timerId: number;
  x: number;
  y: number;
};

const dayFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric"
});

function sortChronologically(notes: Reminder[]) {
  return [...notes].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
}

function TodayEvents({ events }: { events: CalendarEvent[] }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let timer: number | undefined;
    function updateTime() {
      const current = Date.now();
      setNow(current);
      if (timer !== undefined) window.clearTimeout(timer);
      const nextEnd = events.map(calendarEventEndTime).filter((time): time is number => time !== null && time > current).sort((a, b) => a - b)[0];
      if (nextEnd !== undefined) timer = window.setTimeout(updateTime, Math.min(nextEnd - current + 1, 2_147_483_647));
    }
    updateTime();
    document.addEventListener("visibilitychange", updateTime);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", updateTime);
    };
  }, [events]);

  return (
    <div className="notes-today">
      <div className="notes-week__heading"><h2 className="notes-today__label" aria-label={`Today, ${dayFormatter.format(new Date())}`}><span>Today</span><span className="notes-today__badge" aria-hidden="true"><span>{new Intl.DateTimeFormat("en-US", { month: "short" }).format(new Date()).toUpperCase()}</span><span>{new Date().getDate()}</span></span></h2></div>
      {[...events].sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start)).map((event) => {
        const ended = hasCalendarEventEnded(event, now);
        return (
          <div className="calendar-event" key={event.id}>
            <span className={`note-check calendar-event__check${ended ? " is-checked" : ""}`} role="img" aria-label={ended ? "Event ended" : "Event not ended"}><span className="note-check__circle">{ended ? <Check size={16} strokeWidth={2.4} aria-hidden="true" /> : null}</span></span>
            <div>{event.url ? <a href={event.url} target="_blank" rel="noreferrer">{event.title}</a> : <span>{event.title}</span>}<small>{event.allDay ? "All day" : new Date(event.start).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} · {event.account}</small></div>
          </div>
        );
      })}
    </div>
  );
}

const OPTIMISTIC_NOTE_PREFIX = "optimistic:";
const DELETE_TOAST_DURATION = 4000;

function deleteToastId(noteId: string) {
  return `note-deleted:${noteId}`;
}

function createOptimisticNote(text: string, feed: NoteFeed): Reminder {
  const timestamp = new Date().toISOString();
  return {
    id: `${OPTIMISTIC_NOTE_PREFIX}${crypto.randomUUID()}`,
    userId: "optimistic",
    feed,
    note: text,
    pinned: false,
    checked: false,
    status: "upcoming",
    archiveReason: null,
    remindAt: null,
    archivedAt: null,
    completedAt: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    attachments: []
  };
}

function isOptimisticNote(note: Reminder) {
  return note.id.startsWith(OPTIMISTIC_NOTE_PREFIX);
}

function resizeNoteEditor(element: HTMLTextAreaElement) {
  element.style.height = "0px";
  element.style.height = `${element.scrollHeight}px`;
}

export function NotesApp({ userEmail = null }: { userEmail?: string | null }) {
  const router = useRouter();
  const reduceMotion = useReducedMotion();
  const [horizontalTabs, setHorizontalTabs] = useState(false);
  const [movingTab, setMovingTab] = useState(false);
  const ideasOffset = useMotionValue(0);
  const allOffset = useMotionValue(0);
  const customOffsetsRef = useRef(new Map<string, MotionValue<number>>());
  const creatingFeedRef = useRef(false);
  const cancelFeedRef = useRef(false);
  const tabDragRef = useRef<{ pointerId: number; feed: NoteFeed; horizontal: boolean; start: number; startOffset: number; last: number; lastTime: number; velocity: number; dragged: boolean } | null>(null);
  const suppressTabClickRef = useRef<NoteFeed | null>(null);
  const [notes, setNotes] = useState<Reminder[]>([]);
  const [topThreeIds, setTopThreeIds] = useState<string[]>([]);
  const [topThreeError, setTopThreeError] = useState<string | null>(null);
  const [topThreeSaving, setTopThreeSaving] = useState(false);
  const [topThreeOpen, setTopThreeOpen] = useState(false);
  const [draggingNote, setDraggingNote] = useState<NoteDragData | null>(null);
  const [reorderSaving, setReorderSaving] = useState(false);
  const dragSensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor));
  const [activeFeed, setActiveFeed] = useState<NoteFeed>("all");
  const [uncompletedOnly, setUncompletedOnly] = useState(true);
  useEffect(() => {
    const media = window.matchMedia("(min-width: 961px)");
    const update = () => setHorizontalTabs(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const [drafts, setDrafts] = useState<Record<NoteFeed, string>>({ all: "", ideas: "" });
  const [feedMenuOpen, setFeedMenuOpen] = useState(false);
  const [customFeeds, setCustomFeeds] = useState<CustomFeed[]>([]);
  const [createFeedOpen, setCreateFeedOpen] = useState(false);
  const [editingFeedId, setEditingFeedId] = useState<string | null>(null);
  const [feedContextMenu, setFeedContextMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [feedToDelete, setFeedToDelete] = useState<CustomFeed | null>(null);
  const [deletingFeed, setDeletingFeed] = useState(false);
  const [newFeedName, setNewFeedName] = useState("");
  const [feedError, setFeedError] = useState<string | null>(null);
  const [creatingFeed, setCreatingFeed] = useState(false);
  const allFeeds = [{ id: "all", name: "All" }, { id: "ideas", name: "Ideas" }, ...customFeeds];
  const activeFeedName = allFeeds.find((feed) => feed.id === activeFeed)?.name ?? "All";
  const draft = drafts[activeFeed] ?? "";
  function setDraft(value: string) { setDrafts((current) => ({ ...current, [activeFeed]: value })); }
  function selectFeed(feed: NoteFeed) {
    if (feed === activeFeed) return;
    shouldScrollToLatestRef.current = true;
    setActiveFeed(feed);
    setContextMenu(null);
    setEditingNoteId(null);
    setError(null);
  }
  const [todayKey, setTodayKey] = useState(() => localDateKey(new Date()));
  const [profileOpen, setProfileOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [calendarAccounts, setCalendarAccounts] = useState<CalendarAccount[]>([]);
  const [calendarEvents, setCalendarEvents] = useState<CalendarEvent[]>([]);
  const [calendarError, setCalendarError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);
  function closeSearch() {
    setSearchQuery("");
    setSearchOpen(false);
    searchTriggerRef.current?.focus();
  }
  const searching = searchQuery.trim().length > 0;
  const highlightTerms = searchTerms(searchQuery);
  const [contextMenu, setContextMenu] = useState<NoteContextMenu | null>(null);
  const [checkingNoteIds, setCheckingNoteIds] = useState<Set<string>>(() => new Set());
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteText, setEditingNoteText] = useState("");
  const [savingNoteIds, setSavingNoteIds] = useState<Set<string>>(() => new Set());
  const scrollRef = useRef<HTMLDivElement>(null);
  const filterScrollFrameRef = useRef<number | null>(null);
  const composerAreaRef = useRef<HTMLElement>(null);
  const textareaRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const feedContextMenuRef = useRef<HTMLDivElement>(null);
  const longPressRef = useRef<LongPressGesture | null>(null);
  const suppressLongPressClickRef = useRef<string | null>(null);
  const noteRenderKeysRef = useRef(new Map<string, string>());
  const pendingDeletionRef = useRef<PendingDeletion | null>(null);
  const shouldScrollToLatestRef = useRef(true);
  const scrollBehaviorRef = useRef<ScrollBehavior>("auto");
  const calendarShouldScrollRef = useRef(false);

  useEffect(() => () => {
    if (filterScrollFrameRef.current !== null) window.cancelAnimationFrame(filterScrollFrameRef.current);
  }, []);

  function toggleCompletionFilter() {
    play("select", { theme: "mech", emphasis: "subtle", volume: 0.4 });
    setUncompletedOnly((current) => !current);
    setContextMenu(null);
    if (filterScrollFrameRef.current !== null) window.cancelAnimationFrame(filterScrollFrameRef.current);
    const start = performance.now();
    let previousHeight = 0;
    let stableFrames = 0;
    const keepAtBottom = (time: number) => {
      const scroller = scrollRef.current;
      if (!scroller) { filterScrollFrameRef.current = null; return; }
      scroller.scrollTop = scroller.scrollHeight;
      stableFrames = scroller.scrollHeight === previousHeight ? stableFrames + 1 : 0;
      previousHeight = scroller.scrollHeight;
      if (time - start < (reduceMotion ? 50 : 300) || (stableFrames < 8 && time - start < 3000)) filterScrollFrameRef.current = window.requestAnimationFrame(keepAtBottom);
      else filterScrollFrameRef.current = null;
    };
    filterScrollFrameRef.current = window.requestAnimationFrame(keepAtBottom);
  }

  useEffect(() => {
    const footer = composerAreaRef.current;
    const app = footer?.parentElement;
    if (!footer || !app) return;
    const updateHeight = () => app.style.setProperty("--composer-overlay-height", `${footer.offsetHeight}px`);
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(footer);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/feeds", { cache: "no-store" }).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not load tabs");
      if (!cancelled) setCustomFeeds(body.feeds);
    }).catch((error) => { if (!cancelled) setError(error instanceof Error ? error.message : "Could not load tabs"); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadTopThree() {
      try {
        const response = await fetch("/api/top-three", { cache: "no-store" });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Could not load Top 3");
        if (!cancelled) { setTopThreeIds(body.noteIds); setTopThreeError(null); }
      } catch {
        if (!cancelled) setTopThreeError("Could not load Top 3. Try refreshing.");
      }
    }
    void loadTopThree();
    window.addEventListener("focus", loadTopThree);
    return () => { cancelled = true; window.removeEventListener("focus", loadTopThree); };
  }, []);

  async function updateTopThree(noteId: string, remove: boolean) {
    if (topThreeSaving) return;
    setContextMenu(null);
    setTopThreeSaving(true);
    try {
      const response = await fetch("/api/top-three", { method: remove ? "DELETE" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ noteId }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not update Top 3");
      setTopThreeIds(body.noteIds);
      setTopThreeError(null);
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not update Top 3"); }
    finally { setTopThreeSaving(false); }
  }

  function showTopThreeNote(note: Reminder) {
    setTopThreeOpen(false);
    if (note.checked) setUncompletedOnly(false);
    setSearchQuery("");
    setSearchOpen(false);
    selectFeed(note.feed ?? "all");
    shouldScrollToLatestRef.current = false;
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      const scroller = scrollRef.current;
      const row = Array.from(scroller?.querySelectorAll<HTMLElement>("[data-note-id]") ?? []).find((item) => item.dataset.noteId === note.id);
      if (!row || !scroller) return;
      const top = scroller.scrollTop + row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 28;
      scroller.scrollTo({ top, behavior: reduceMotion ? "auto" : "smooth" });
      row.focus({ preventScroll: true });
    }));
  }

  function topThreeContent() {
    const topNotes = topThreeIds.map((id) => notes.find((note) => note.id === id)).filter((note): note is Reminder => Boolean(note));
    return <div className="top-three__content">
      <Image className="top-three__paper-clip" src="/top-three-paper-clip-hires.png" width={56} height={98} alt="" aria-hidden="true" />
      <Image className="top-three__paper-clip top-three__paper-clip--pink" src="/top-three-pink-clip.png" width={50} height={82} alt="" aria-hidden="true" />
      <div className="top-three__main">
      <div className="top-three__heading"><h2>Top 3</h2><span className="sr-only">{topThreeIds.length} of 3 notes</span></div>
      <div className="top-three__divider" aria-hidden="true"><Image src="/top-three-divider.svg" width={257} height={4} alt="" /></div>
      {topThreeError ? <p className="top-three__empty" role="status">{topThreeError}</p> : topNotes.length === 0 ? <p className="top-three__empty">Add important notes from the note menu.</p> : <ol className="top-three__list">{topNotes.map((note) => <TopThreeDropRow key={note.id} noteId={note.id}>
        <button type="button" className={`top-three__check ${note.checked ? "is-checked" : ""}`} aria-label={note.checked ? "Uncheck note" : "Check note"} aria-pressed={note.checked} disabled={checkingNoteIds.has(note.id)} onClick={() => void toggleNoteChecked(note)}>{note.checked ? <Check size={14} strokeWidth={2.4} aria-hidden="true" /> : null}</button>
        <button type="button" className="top-three__note" onClick={() => showTopThreeNote(note)}><span>{parseStoredNote(note.note).plainText || "Untitled note"}</span></button>
        <NoteDragHandle noteId={note.id} source="top-three" disabled={topThreeSaving || reorderSaving} />
        <button type="button" className="top-three__remove" aria-label={`Remove ${parseStoredNote(note.note).plainText || "note"} from Top 3`} disabled={topThreeSaving} onClick={() => void updateTopThree(note.id, true)}><X size={15} aria-hidden="true" /></button>
      </TopThreeDropRow>)}</ol>}
      </div>
      <p className="top-three__footer">Try to complete these tasks by EOD. You can do it!</p>
    </div>;
  }

  function beginCreateFeed() {
    cancelFeedRef.current = false;
    setNewFeedName("");
    setFeedError(null);
    setCreateFeedOpen(true);
  }

  async function saveNewFeed(value: string) {
    if (cancelFeedRef.current || creatingFeedRef.current) return;
    const name = value.trim();
    if (!name) { setCreateFeedOpen(false); setFeedError(null); return; }
    creatingFeedRef.current = true;
    setCreatingFeed(true);
    setFeedError(null);
    try {
      const response = await fetch("/api/feeds", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
      const body = await response.json();
      if (!response.ok || !body.feed) throw new Error(body.error || "Could not create tab");
      setCustomFeeds((current) => [...current, body.feed]);
      setNewFeedName("");
      setCreateFeedOpen(false);
    } catch (error) { setFeedError(error instanceof Error ? error.message : "Could not create tab"); }
    finally { creatingFeedRef.current = false; setCreatingFeed(false); }
  }

  async function renameFeed(id: string, value: string) {
    if (cancelFeedRef.current || creatingFeedRef.current) return;
    const name = value.trim();
    const existing = customFeeds.find((feed) => feed.id === id);
    if (!existing) { setEditingFeedId(null); return; }
    if (!name || name === existing.name) { setEditingFeedId(null); setFeedError(null); return; }
    creatingFeedRef.current = true;
    setCreatingFeed(true);
    setFeedError(null);
    try {
      const response = await fetch(`/api/feeds/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
      const body = await response.json();
      if (!response.ok || !body.feed) throw new Error(body.error || "Could not rename tab");
      setCustomFeeds((current) => current.map((feed) => feed.id === id ? body.feed : feed));
      setEditingFeedId(null);
    } catch (error) { setFeedError(error instanceof Error ? error.message : "Could not rename tab"); }
    finally { creatingFeedRef.current = false; setCreatingFeed(false); }
  }

  async function deleteFeed() {
    if (!feedToDelete || deletingFeed) return;
    const id = feedToDelete.id;
    if (notes.some((note) => note.feed === id && (isOptimisticNote(note) || savingNoteIds.has(note.id) || checkingNoteIds.has(note.id)))) {
      setError("Wait for notes to finish saving before deleting this tab.");
      setFeedToDelete(null);
      return;
    }
    setDeletingFeed(true);
    try {
      const response = await fetch(`/api/feeds/${id}`, { method: "DELETE" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not delete tab");
      setNotes((current) => current.map((note) => note.feed === id ? { ...note, feed: "all" } : note));
      setCustomFeeds((current) => current.filter((feed) => feed.id !== id));
      setDrafts((current) => {
        if (!current[id]) return current;
        return { ...current, all: current.all ? `${current.all}\n${current[id]}` : current[id], [id]: "" };
      });
      if (activeFeed === id) selectFeed("all");
      setFeedToDelete(null);
    } catch (error) { setError(error instanceof Error ? error.message : "Could not delete tab"); setFeedToDelete(null); }
    finally { setDeletingFeed(false); }
  }

  useEffect(() => {
    if (!feedContextMenu) return;
    const frame = window.requestAnimationFrame(() => feedContextMenuRef.current?.querySelector<HTMLButtonElement>("button")?.focus());
    function close(event: PointerEvent) { if (!feedContextMenuRef.current?.contains(event.target as Node)) setFeedContextMenu(null); }
    function keydown(event: globalThis.KeyboardEvent) { if (event.key === "Escape") setFeedContextMenu(null); }
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", keydown);
    return () => { window.cancelAnimationFrame(frame); window.removeEventListener("pointerdown", close); window.removeEventListener("keydown", keydown); };
  }, [feedContextMenu]);

  function openFeedMenu(event: ReactMouseEvent<HTMLButtonElement>, id: string) {
    if (id === "all" || id === "ideas") return;
    event.preventDefault();
    setFeedContextMenu({ id, x: Math.max(10, Math.min(event.clientX, window.innerWidth - 186)), y: Math.max(10, Math.min(event.clientY, window.innerHeight - 110)) });
  }

  function feedOffset(feed: NoteFeed) {
    if (feed === "all") return allOffset;
    if (feed === "ideas") return ideasOffset;
    let offset = customOffsetsRef.current.get(feed);
    if (!offset) { offset = motionValue(0); customOffsetsRef.current.set(feed, offset); }
    return offset;
  }

  function tabNameInput(className: string, feedId?: string) {
    return <input
      className={className}
      aria-label={feedId ? "Edit tab name" : "New tab name"}
      aria-invalid={Boolean(feedError)}
      value={newFeedName}
      onChange={(event) => { setNewFeedName(event.target.value); setFeedError(null); }}
      onBlur={(event) => { if (feedId) void renameFeed(feedId, event.currentTarget.value); else void saveNewFeed(event.currentTarget.value); }}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
        if (event.key === "Escape") { event.preventDefault(); cancelFeedRef.current = true; setCreateFeedOpen(false); setEditingFeedId(null); setFeedError(null); }
      }}
      placeholder="Name"
      maxLength={30}
      disabled={creatingFeed}
      autoFocus
    />;
  }

  const tabGap = 12;

  function startTabDrag(event: ReactPointerEvent<HTMLButtonElement>, feed: NoteFeed) {
    if (reduceMotion || event.button !== 0 || !event.isPrimary || tabDragRef.current) return;
    void unlock();
    const stack = [...allFeeds, { id: "__add__", name: "Create tab" }];
    const draggedOffset = feedOffset(feed);
    draggedOffset.stop();
    for (const item of stack) {
      if (item.id === feed) continue;
      const offset = feedOffset(item.id);
      offset.stop();
      if (offset.get() !== 0) animate(offset, 0, { type: "spring", stiffness: 450, damping: 24 });
    }
    suppressTabClickRef.current = null;
    event.currentTarget.setPointerCapture(event.pointerId);
    const coordinate = horizontalTabs ? event.clientX : event.clientY;
    tabDragRef.current = {
      feed, pointerId: event.pointerId, horizontal: horizontalTabs, start: coordinate, startOffset: draggedOffset.get(),
      last: coordinate, lastTime: event.timeStamp, velocity: 0, dragged: false
    };
  }

  function moveTabDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    const gesture = tabDragRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const coordinate = gesture.horizontal ? event.clientX : event.clientY;
    const delta = coordinate - gesture.start;
    if (!gesture.dragged && Math.abs(delta) <= 6) return;
    if (!gesture.dragged) setMovingTab(true);
    gesture.dragged = true;
    const elapsed = event.timeStamp - gesture.lastTime;
    if (elapsed > 0) gesture.velocity = (coordinate - gesture.last) / elapsed * 1000;
    gesture.last = coordinate;
    gesture.lastTime = event.timeStamp;
    feedOffset(gesture.feed).set(gesture.startOffset + delta);
  }

  function endTabDrag(event: ReactPointerEvent<HTMLButtonElement>, cancelled = false) {
    const gesture = tabDragRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    tabDragRef.current = null;
    if (!gesture.dragged) return;
    suppressTabClickRef.current = cancelled ? null : gesture.feed;
    const stack = [...allFeeds, { id: "__add__", name: "Create tab" }];
    const index = stack.findIndex((item) => item.id === gesture.feed);
    const draggedOffset = feedOffset(gesture.feed);
    const direction = Math.sign(draggedOffset.get());
    const neighborIndex = index - direction;
    const neighbor = stack[neighborIndex];
    const releaseVelocity = event.timeStamp - gesture.lastTime < 100 ? gesture.velocity : 0;
    const finishDrag = () => { if (!tabDragRef.current) setMovingTab(false); };
    if (cancelled || !neighbor || Math.abs(draggedOffset.get()) < 12) {
      animate(draggedOffset, 0, { type: "spring", stiffness: 480, damping: 24, velocity: releaseVelocity, onComplete: finishDrag });
      return;
    }
    let collided = false;
    function impact() {
      if (collided) return;
      collided = true;
      // Transfer some of the incoming velocity to the other tab.
      const speed = Math.max(0, Math.min(1600, -draggedOffset.getVelocity() * direction));
      const impactVelocity = -direction * speed;
      const soundStrength = Math.min(1, speed / 1000);
      play("tap", {
        theme: "mech",
        emphasis: soundStrength >= 0.7 ? "strong" : "normal",
        volume: 0.12 + soundStrength * 0.73
      });
      draggedOffset.stop();
      draggedOffset.set(-tabGap * direction);
      function propagate(targetIndex: number, velocity: number) {
        if (targetIndex < 0 || targetIndex >= stack.length) return;
        const target = feedOffset(stack[targetIndex].id);
        const step = velocity < 0 ? -1 : 1;
        const nextIndex = targetIndex + step;
        const next = stack[nextIndex] ? feedOffset(stack[nextIndex].id) : null;
        let transferred = false;
        target.stop();
        animate(target, 0, {
          type: "spring", stiffness: 500, damping: 10, velocity,
          onUpdate: (value) => {
            if (transferred || !next || step * (value - next.get()) < tabGap) return;
            const nextVelocity = target.getVelocity();
            if (nextVelocity * step <= 0) return;
            transferred = true;
            target.stop();
            target.set(next.get() + step * tabGap);
            propagate(nextIndex, nextVelocity * 0.9);
            animate(target, 0, { type: "spring", stiffness: 500, damping: 18, velocity: -nextVelocity * 0.2 });
          }
        });
      }
      propagate(neighborIndex, impactVelocity * 0.95);
      animate(draggedOffset, 0, { type: "spring", stiffness: 500, damping: 18, velocity: -impactVelocity * 0.3, onComplete: finishDrag });
    }
    animate(draggedOffset, -(tabGap + 4) * direction, {
      type: "spring", stiffness: 500, damping: 30, velocity: releaseVelocity,
      onUpdate: (value) => { if (value * direction <= -tabGap) impact(); },
      onComplete: impact
    });
  }

  const timelineGroups = useMemo(() => {
    const [year, month, day] = todayKey.split("-").map(Number);
    const feedNotes = notes.filter((note) => searching ? noteMatchesSearch(note, searchQuery) : (note.feed ?? "all") === activeFeed);
    return groupNotesByPeriod(feedNotes, new Date(year, month - 1, day), !searching && activeFeed === "all" && calendarEvents.length > 0);
  }, [notes, todayKey, activeFeed, calendarEvents.length, searching, searchQuery]);
  const noUncompletedNotes = uncompletedOnly && !timelineGroups.some((group) => group.notes.some((note) => !note.checked));

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const update = () => setShowScrollToBottom(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 100);
    const frame = window.requestAnimationFrame(update);
    const observer = new ResizeObserver(update);
    observer.observe(scroller);
    const list = scroller.firstElementChild;
    if (list) observer.observe(list);
    return () => { window.cancelAnimationFrame(frame); observer.disconnect(); };
  }, [timelineGroups, loading]);

  useEffect(() => {
    let timer: number;
    function updateToday() {
      const now = new Date();
      setTodayKey(localDateKey(now));
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      window.clearTimeout(timer);
      timer = window.setTimeout(updateToday, midnight.getTime() - now.getTime() + 50);
    }
    updateToday();
    document.addEventListener("visibilitychange", updateToday);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", updateToday); };
  }, []);

  async function loadCalendar() {
    try {
      const accountsResponse = await fetch("/api/calendar/accounts", { cache: "no-store" });
      const accountsBody = await accountsResponse.json();
      if (!accountsResponse.ok) throw new Error(accountsBody.error || "Could not load calendar accounts");
      setCalendarAccounts(accountsBody.accounts);
      if (!accountsBody.accounts.length) { setCalendarEvents([]); return; }
      const start = new Date(); start.setHours(0, 0, 0, 0);
      const end = new Date(start); end.setDate(end.getDate() + 1);
      const response = await fetch(`/api/calendar/events?start=${encodeURIComponent(start.toISOString())}&end=${encodeURIComponent(end.toISOString())}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not load calendar events");
      const scroller = scrollRef.current;
      calendarShouldScrollRef.current = !!scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 32;
      setCalendarEvents(body.events);
      setCalendarError(body.errors?.join(" ") || null);
    } catch (error) { setCalendarError(error instanceof Error ? error.message : "Could not load calendar"); }
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has("calendar_error")) { setProfileOpen(true); setCalendarOpen(true); setCalendarError(params.get("calendar_error")); }
    if (params.has("calendar") || params.has("calendar_error")) window.history.replaceState(null, "", window.location.pathname);
    let timer: number | undefined;
    let running = false;
    let stopped = false;

    async function refreshWhenVisible() {
      if (timer !== undefined) window.clearTimeout(timer);
      if (stopped || document.visibilityState !== "visible" || running) return;
      running = true;
      try {
        await loadCalendar();
      } finally {
        running = false;
        if (!stopped && document.visibilityState === "visible") {
          timer = window.setTimeout(() => void refreshWhenVisible(), 15_000);
        }
      }
    }

    function handleVisibilityChange() {
      if (document.visibilityState === "visible") void refreshWhenVisible();
      else if (timer !== undefined) window.clearTimeout(timer);
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", refreshWhenVisible);
    void refreshWhenVisible();
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", refreshWhenVisible);
    };
  }, []);

  useEffect(() => {
    if (loading || !calendarShouldScrollRef.current) return;
    calendarShouldScrollRef.current = false;
    const frame = window.requestAnimationFrame(() => {
      const scroller = scrollRef.current;
      if (scroller) scroller.scrollTo({ top: scroller.scrollHeight, behavior: "auto" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [calendarEvents, loading]);

  async function disconnectCalendar(id: string) {
    const response = await fetch(`/api/calendar/accounts/${id}`, { method: "DELETE" });
    if (!response.ok) { setCalendarError("Could not disconnect this account."); return; }
    setCalendarError(null);
    await loadCalendar();
  }

  useEffect(() => {
    let cancelled = false;

    async function loadNotes() {
      try {
        const response = await fetch("/api/notes", { cache: "no-store" });
        const body = (await response.json()) as { notes?: Reminder[]; error?: string };
        if (!response.ok) throw new Error(body.error || "Could not load notes");
        if (!cancelled) setNotes(sortChronologically(body.notes ?? []));
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Could not load notes");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadNotes();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;

    const channel = supabase
      .channel("notes-sync")
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "reminders" },
        (payload) => {
          const changedNote = payload.new as {
            id?: unknown;
            checked?: unknown;
            feed?: unknown;
            note?: unknown;
            sort_position?: unknown;
            updated_at?: unknown;
          };
          if (typeof changedNote.id !== "string") {
            return;
          }

          setNotes((current) =>
            current.map((note) => {
              if (note.id !== changedNote.id) return note;
              const nextNote = { ...note };
              if (typeof changedNote.feed === "string") {
                nextNote.feed = changedNote.feed;
              }
              if (typeof changedNote.checked === "boolean") {
                nextNote.checked = changedNote.checked;
              }
              if (typeof changedNote.sort_position === "number" || changedNote.sort_position === null) {
                nextNote.sortPosition = changedNote.sort_position;
              }
              if (typeof changedNote.note === "string" || changedNote.note === null) {
                nextNote.note = changedNote.note;
              }
              if (typeof changedNote.updated_at === "string") {
                nextNote.updatedAt = changedNote.updated_at;
              }
              return nextNote;
            })
          );
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, []);

  useEffect(() => {
    if (loading || !shouldScrollToLatestRef.current) return;
    const frame = window.requestAnimationFrame(() => {
      const scroller = scrollRef.current;
      if (!scroller) return;
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: scrollBehaviorRef.current });
      shouldScrollToLatestRef.current = false;
      scrollBehaviorRef.current = "auto";
    });
    return () => window.cancelAnimationFrame(frame);
  }, [loading, notes.length, activeFeed]);


  useEffect(() => {
    if (!contextMenu) return;

    const focusFrame = window.requestAnimationFrame(() => {
      contextMenuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    });
    function closeOnPointerDown(event: PointerEvent) {
      if (!contextMenuRef.current?.contains(event.target as Node)) setContextMenu(null);
    }
    function closeOnKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") setContextMenu(null);
    }
    function closeMenu() {
      setContextMenu(null);
    }

    window.addEventListener("pointerdown", closeOnPointerDown);
    window.addEventListener("keydown", closeOnKeyDown);
    window.addEventListener("resize", closeMenu);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      window.removeEventListener("pointerdown", closeOnPointerDown);
      window.removeEventListener("keydown", closeOnKeyDown);
      window.removeEventListener("resize", closeMenu);
    };
  }, [contextMenu]);

  useEffect(
    () => () => {
      const longPress = longPressRef.current;
      if (longPress) window.clearTimeout(longPress.timerId);
      const pending = pendingDeletionRef.current;
      if (!pending) return;
      window.clearTimeout(pending.timerId);
      void fetch(`/api/notes/${pending.note.id}`, { method: "DELETE", keepalive: true });
    },
    []
  );

  async function createNote(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    const text = draft.trim();
    if (!text) return;

    const feed = activeFeed;
    const optimisticNote = createOptimisticNote(text, feed);
    shouldScrollToLatestRef.current = true;
    scrollBehaviorRef.current = "auto";
    setNotes((current) => [...current, optimisticNote]);
    setDraft("");
    setError(null);
    textareaRef.current?.focus();

    try {
      const response = await fetch("/api/notes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, feed })
      });
      const body = (await response.json()) as { note?: Reminder; error?: string };
      if (!response.ok || !body.note) throw new Error(body.error || "Could not save note");

      const savedNote = body.note;
      noteRenderKeysRef.current.set(savedNote.id, optimisticNote.id);
      setNotes((current) =>
        sortChronologically(
          current.map((note) => (note.id === optimisticNote.id ? savedNote : note))
        )
      );
    } catch (saveError) {
      setNotes((current) => current.filter((note) => note.id !== optimisticNote.id));
      setDrafts((current) => ({ ...current, [feed]: current[feed] || text }));
      setError(saveError instanceof Error ? saveError.message : "Could not save note");
    }
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void createNote();
  }

  function beginEditingNote(note: Reminder) {
    if (isOptimisticNote(note) || savingNoteIds.has(note.id)) return;
    cancelLongPress();
    setContextMenu(null);
    setError(null);
    setEditingNoteId(note.id);
    setEditingNoteText(parseStoredNote(note.note).plainText);
  }

  async function finishEditingNote(note: Reminder, nextValue: string) {
    if (editingNoteId !== note.id) return;

    const nextText = nextValue.trim();
    const previousText = note.note;
    const previousPlainText = parseStoredNote(previousText).plainText.trim();
    setEditingNoteId(null);
    setEditingNoteText("");

    if (!nextText) {
      setError("Note cannot be empty");
      return;
    }
    if (nextText === previousPlainText) return;

    setError(null);
    setSavingNoteIds((current) => new Set(current).add(note.id));
    setNotes((current) =>
      current.map((item) => (item.id === note.id ? { ...item, note: nextText } : item))
    );

    try {
      const response = await fetch(`/api/notes/${note.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ note: nextText })
      });
      const body = (await response.json()) as { note?: Reminder; error?: string };
      if (!response.ok || !body.note) {
        throw new Error(body.error || "Could not update note");
      }

      const savedNote = body.note;
      setNotes((current) =>
        current.map((item) => (item.id === note.id ? savedNote : item))
      );
    } catch (updateError) {
      setNotes((current) =>
        current.map((item) =>
          item.id === note.id ? { ...item, note: previousText } : item
        )
      );
      setError(updateError instanceof Error ? updateError.message : "Could not update note");
    } finally {
      setSavingNoteIds((current) => {
        const next = new Set(current);
        next.delete(note.id);
        return next;
      });
    }
  }

  async function toggleNoteChecked(note: Reminder) {
    const previousChecked = note.checked;
    const nextChecked = !previousChecked;
    if (nextChecked) play("success");

    setError(null);
    setCheckingNoteIds((current) => new Set(current).add(note.id));
    setNotes((current) =>
      current.map((item) => (item.id === note.id ? { ...item, checked: nextChecked } : item))
    );

    try {
      const response = await fetch(`/api/notes/${note.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ checked: nextChecked })
      });
      const body = (await response.json()) as { note?: Reminder; error?: string };
      if (!response.ok || !body.note) {
        throw new Error(body.error || "Could not update note");
      }

      const savedNote = body.note;
      setNotes((current) =>
        current.map((item) => (item.id === note.id ? savedNote : item))
      );
    } catch (updateError) {
      setNotes((current) =>
        current.map((item) =>
          item.id === note.id ? { ...item, checked: previousChecked } : item
        )
      );
      setError(updateError instanceof Error ? updateError.message : "Could not update note");
    } finally {
      setCheckingNoteIds((current) => {
        const next = new Set(current);
        next.delete(note.id);
        return next;
      });
    }
  }

  async function moveNote(note: Reminder, feed: NoteFeed) {
    const previousFeed = note.feed ?? "all";
    setContextMenu(null);
    setError(null);
    setSavingNoteIds((current) => new Set(current).add(note.id));
    setNotes((current) => current.map((item) => item.id === note.id ? { ...item, feed } : item));
    try {
      const response = await fetch(`/api/notes/${note.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ feed })
      });
      const body = (await response.json()) as { note?: Reminder; error?: string };
      if (!response.ok || !body.note) throw new Error(body.error || "Could not move note");
      return true;
    } catch (moveError) {
      setNotes((current) => current.map((item) => item.id === note.id ? { ...item, feed: previousFeed } : item));
      setError(moveError instanceof Error ? moveError.message : "Could not move note");
      return false;
    } finally {
      setSavingNoteIds((current) => {
        const next = new Set(current);
        next.delete(note.id);
        return next;
      });
    }
  }

  function handleNoteDragStart(event: DragStartEvent) {
    const data = event.active.data.current as NoteDragData | undefined;
    if (data?.kind === "note") { setDraggingNote(data); setContextMenu(null); cancelLongPress(); }
  }

  async function handleNoteDragEnd(event: DragEndEvent) {
    setDraggingNote(null);
    const source = event.active.data.current as NoteDragData | undefined;
    const target = event.over?.data.current as { kind?: string; id?: string; noteId?: string; groupKey?: string } | undefined;
    if (!source || !target) return;
    const note = notes.find((item) => item.id === source.noteId);
    if (!note || isOptimisticNote(note)) return;

    if (target.kind === "top-three-row" && target.noteId) {
      if (source.source === "feed") {
        if (!topThreeIds.includes(note.id)) await updateTopThree(note.id, false);
      } else if (target.noteId !== note.id) {
        const next = topThreeIds.filter((id) => id !== note.id);
        const targetIndex = next.indexOf(target.noteId);
        if (targetIndex < 0) return;
        const after = topThreeIds.indexOf(note.id) < topThreeIds.indexOf(target.noteId);
        next.splice(targetIndex + (after ? 1 : 0), 0, note.id);
        if (next.every((id, index) => id === topThreeIds[index])) return;
        setTopThreeSaving(true);
        setTopThreeIds(next);
        try {
          const response = await fetch("/api/top-three", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ noteIds: next }) });
          const body = await response.json();
          if (!response.ok) throw new Error(body.error || "Could not save Top 3 order");
          setTopThreeIds(body.noteIds);
        } catch (error) {
          setTopThreeIds(topThreeIds);
          toast.error(error instanceof Error ? error.message : "Could not save Top 3 order");
        } finally { setTopThreeSaving(false); }
      }
      return;
    }
    if (target.kind === "top-three") {
      if (source.source === "feed" && !topThreeIds.includes(note.id)) await updateTopThree(note.id, false);
      return;
    }
    if (target.kind === "feed" && target.id) {
      const feed = target.id;
      const moved = (note.feed ?? "all") === feed || await moveNote(note, feed);
      if (moved && source.source === "top-three") await updateTopThree(note.id, true);
      return;
    }
    if (target.kind !== "row" || !target.noteId || !target.groupKey) return;
    if (source.source === "top-three") {
      const destination = notes.find((item) => item.id === target.noteId)?.feed ?? "all";
      const moved = (note.feed ?? "all") === destination || await moveNote(note, destination);
      if (moved) await updateTopThree(note.id, true);
      return;
    }
    if (searching) { toast("Clear search to reorder notes."); return; }
    if (uncompletedOnly) { toast("Show all notes to reorder them."); return; }
    if (source.groupKey !== target.groupKey) { toast("Notes can only be reordered within the same date group."); return; }
    const group = timelineGroups.find((item) => item.key === target.groupKey);
    if (!group) return;
    const after = group.notes.findIndex((item) => item.id === note.id) < group.notes.findIndex((item) => item.id === target.noteId);
    const items = reorderGroup(group.notes, note.id, target.noteId, after);
    if (!items) return;
    const positions = new Map(items.map((item) => [item.id, item.position]));
    const previous = new Map(group.notes.map((item) => [item.id, item.sortPosition ?? null]));
    setReorderSaving(true);
    setNotes((current) => current.map((item) => positions.has(item.id) ? { ...item, sortPosition: positions.get(item.id)! } : item));
    try {
      const response = await fetch("/api/notes/reorder", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ items }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not save note order");
    } catch (error) {
      setNotes((current) => current.map((item) => previous.has(item.id) ? { ...item, sortPosition: previous.get(item.id)! } : item));
      toast.error(error instanceof Error ? error.message : "Could not save note order");
    } finally { setReorderSaving(false); }
  }

  function showNoteMenu(noteId: string, x: number, y: number) {
    if (savingNoteIds.has(noteId) || checkingNoteIds.has(noteId)) return;
    const menuWidth = 176;
    const menuHeight = Math.min(window.innerHeight - 20, 56 + allFeeds.length * 44);
    const gutter = 10;
    setContextMenu({
      noteId,
      x: Math.max(gutter, Math.min(x, window.innerWidth - menuWidth - gutter)),
      y: Math.max(gutter, Math.min(y, window.innerHeight - menuHeight - gutter))
    });
  }

  function openNoteMenu(event: ReactMouseEvent<HTMLElement>, noteId: string) {
    event.preventDefault();
    showNoteMenu(noteId, event.clientX, event.clientY);
  }

  function openNoteMenuFromKeyboard(event: KeyboardEvent<HTMLElement>, noteId: string) {
    const isContextMenuKey = event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
    if (!isContextMenuKey) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    showNoteMenu(noteId, rect.right - 176, rect.top + 16);
  }

  function cancelLongPress(pointerId?: number) {
    const gesture = longPressRef.current;
    if (!gesture || (pointerId != null && gesture.pointerId !== pointerId)) return;
    window.clearTimeout(gesture.timerId);
    longPressRef.current = null;
  }

  function startLongPress(event: ReactPointerEvent<HTMLElement>, noteId: string) {
    if (event.pointerType !== "touch") return;
    suppressLongPressClickRef.current = null;
    if ((event.target as HTMLElement).closest("a")) return;
    cancelLongPress();
    const gesture: LongPressGesture = {
      noteId,
      pointerId: event.pointerId,
      timerId: 0,
      x: event.clientX,
      y: event.clientY
    };
    gesture.timerId = window.setTimeout(() => {
      if (longPressRef.current?.pointerId !== gesture.pointerId) return;
      longPressRef.current = null;
      suppressLongPressClickRef.current = gesture.noteId;
      showNoteMenu(gesture.noteId, gesture.x, gesture.y);
    }, 550);
    longPressRef.current = gesture;
  }

  function moveLongPress(event: ReactPointerEvent<HTMLElement>) {
    const gesture = longPressRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 10) {
      cancelLongPress(event.pointerId);
    }
  }

  async function persistDeletion(pending: PendingDeletion) {
    try {
      const response = await fetch(`/api/notes/${pending.note.id}`, { method: "DELETE" });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error || "Could not delete note");
      setTopThreeIds((current) => current.filter((id) => id !== pending.note.id));
    } catch (deleteError) {
      setNotes((current) => {
        if (current.some((note) => note.id === pending.note.id)) return current;
        return sortChronologically([...current, pending.note]);
      });
      setError(deleteError instanceof Error ? deleteError.message : "Could not delete note");
    }
  }

  function beginDelete(note: Reminder) {
    const previous = pendingDeletionRef.current;
    if (previous) {
      window.clearTimeout(previous.timerId);
      pendingDeletionRef.current = null;
      toast.dismiss(deleteToastId(previous.note.id));
      void persistDeletion(previous);
    }

    const originalIndex = notes.findIndex((item) => item.id === note.id);
    const pending: PendingDeletion = {
      note,
      originalIndex: Math.max(0, originalIndex),
      timerId: 0
    };
    pending.timerId = window.setTimeout(() => {
      if (pendingDeletionRef.current?.note.id !== note.id) return;
      pendingDeletionRef.current = null;
      toast.dismiss(deleteToastId(note.id));
      void persistDeletion(pending);
    }, DELETE_TOAST_DURATION);

    pendingDeletionRef.current = pending;
    setNotes((current) => current.filter((item) => item.id !== note.id));
    setContextMenu(null);
    setError(null);

    toast("Note deleted", {
      id: deleteToastId(note.id),
      duration: DELETE_TOAST_DURATION,
      dismissible: false,
      action: {
        label: "Undo",
        onClick: () => undoDelete(note.id)
      }
    });
  }

  function undoDelete(noteId: string) {
    const pending = pendingDeletionRef.current;
    if (!pending || pending.note.id !== noteId) return;
    window.clearTimeout(pending.timerId);
    pendingDeletionRef.current = null;
    toast.dismiss(deleteToastId(noteId));
    setNotes((current) => {
      if (current.some((note) => note.id === pending.note.id)) return current;
      const next = [...current];
      next.splice(Math.min(pending.originalIndex, next.length), 0, pending.note);
      return sortChronologically(next);
    });
  }

  async function logOut() {
    const supabase = getSupabaseBrowserClient();
    if (supabase) await supabase.auth.signOut();
    router.push("/auth/sign-in");
    router.refresh();
  }

  const draggedNote = draggingNote ? notes.find((note) => note.id === draggingNote.noteId) : undefined;
  const draggedWords = (parseStoredNote(draggedNote?.note ?? null).plainText.trim() || "Note").split(/\s+/);
  const dragPreviewText = draggedWords.slice(0, 2).join(" ") + (draggedWords.length > 2 ? "…" : "");

  return (
    <DndContext sensors={dragSensors} collisionDetection={(args) => {
      if (args.pointerCoordinates) return pointerWithin(args);
      const hits = rectIntersection(args);
      const rows = hits.filter((hit) => hit.data?.droppableContainer?.data.current?.kind === "row" || hit.data?.droppableContainer?.data.current?.kind === "top-three-row");
      return rows.length ? rows : hits.length ? hits : closestCenter(args);
    }} onDragStart={handleNoteDragStart} onDragEnd={(event) => void handleNoteDragEnd(event)} onDragCancel={() => setDraggingNote(null)}>
    <main className="notes-app">
      <header className="notes-header">
        <div className="notes-header__inner">
          <div className="notes-brand">
            <Image className="notes-brand__wordmark" src="/later-logo.svg" alt="Later" width={100} height={35} priority />
            <Popover.Root open={feedMenuOpen} onOpenChange={(open) => { if (!open && createFeedOpen) void saveNewFeed(newFeedName); setFeedMenuOpen(open); }}>
              <Popover.Trigger asChild>
                <button type="button" className="feed-mobile-trigger" aria-label="Choose feed">
                  <span className="feed-mobile-trigger__label">{activeFeedName}</span><ChevronDown size={16} aria-hidden="true" />
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content className="feed-popover" align="start" sideOffset={8} collisionPadding={16} aria-label="Choose feed">
                  {allFeeds.map((feed) => <button type="button" key={feed.id} className="feed-popover__item" aria-current={activeFeed === feed.id ? "page" : undefined} onClick={() => { play("select", { theme: "mech", emphasis: "subtle", volume: 0.4 }); selectFeed(feed.id); setFeedMenuOpen(false); }}>{feed.name}{activeFeed === feed.id ? <Check size={16} aria-hidden="true" /> : null}</button>)}
                  {createFeedOpen ? tabNameInput("feed-popover__input") : <button type="button" className="feed-popover__item feed-add" onClick={beginCreateFeed}><Plus size={16} aria-hidden="true" /> New tab</button>}
                  {feedError ? <p className="feed-inline-error" role="alert">{feedError}</p> : null}
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          </div>
          <div className="notes-header__actions">
            <button type="button" className={`completion-filter ${uncompletedOnly ? "is-active" : ""}`} aria-label="Show uncompleted tasks only" aria-pressed={uncompletedOnly} title={uncompletedOnly ? "Showing uncompleted tasks" : "Showing all notes"} onClick={toggleCompletionFilter}><span className="completion-filter__icon"><Check size={16} strokeWidth={2.5} aria-hidden="true" /></span></button>
            <Popover.Root open={topThreeOpen} onOpenChange={setTopThreeOpen}>
              <NoteDropTarget id="mobile" kind="top-three" className="top-three__mobile-drop-target"><Popover.Trigger asChild><button type="button" className="top-three__mobile-trigger" aria-label="Open Top 3"><Star size={18} aria-hidden="true" /></button></Popover.Trigger></NoteDropTarget>
              <Popover.Portal><Popover.Content className="top-three__popover" align="end" sideOffset={48} collisionPadding={16} aria-label="Top 3 important notes">{topThreeContent()}</Popover.Content></Popover.Portal>
            </Popover.Root>
            <div className={`notes-search ${searchOpen ? "is-open" : ""}`} role="search">
              <div className="notes-search__surface" aria-hidden="true" />
              <button ref={searchTriggerRef} type="button" className="notes-search-trigger" aria-label="Search notes" aria-expanded={searchOpen} aria-controls="notes-search-input" onClick={() => { play("select", { theme: "mech", emphasis: "subtle", volume: 0.4 }); setSearchOpen(true); searchInputRef.current?.focus(); }}><Search size={20} aria-hidden="true" /></button>
              <input ref={searchInputRef} id="notes-search-input" type="search" aria-label="Search notes" placeholder="Search notes or date" disabled={!searchOpen} value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") closeSearch(); }} />
              <button type="button" className="notes-search__close" aria-label="Close search" tabIndex={searchOpen ? 0 : -1} disabled={!searchOpen} onClick={closeSearch}><X size={16} aria-hidden="true" /></button>
            </div>
          <Popover.Root open={profileOpen} onOpenChange={(open) => {
            setProfileOpen(open);
            if (!open) setCalendarOpen(false);
          }}>
            <Popover.Trigger asChild>
              <button type="button" className="profile-trigger" aria-label="Profile menu" onClick={() => play("select", { theme: "mech", emphasis: "subtle", volume: 0.4 })}>
                <Image src="/default-avatar.png?v=2" alt="" width={40} height={40} className="profile-trigger__avatar" />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content className="profile-popover" align="end" sideOffset={8} collisionPadding={16} aria-label="Profile menu">
                {userEmail ? <p className="profile-menu-email"><span className="sr-only">Signed in as </span>{userEmail}</p> : null}
                <button type="button" className="profile-menu-item" aria-expanded={calendarOpen} aria-controls="profile-calendar" onClick={() => setCalendarOpen((open) => !open)}>
                  <CalendarDays size={17} strokeWidth={1.8} aria-hidden="true" />
                  <span>Calendar</span>
                  <ChevronDown className={`profile-menu-item__chevron ${calendarOpen ? "is-open" : ""}`} size={15} aria-hidden="true" />
                </button>
                {calendarOpen ? <div id="profile-calendar" className="calendar-panel" role="region" aria-label="Google Calendar accounts">
                  <strong>Google Calendar</strong>
                  <p>Show events from up to two Google accounts in today’s list.</p>
                  {calendarAccounts.map((account) => <div className="calendar-account" key={account.id}><span>{account.email}</span><button type="button" onClick={() => void disconnectCalendar(account.id)}>Disconnect</button></div>)}
                  {calendarAccounts.length < 2 ? <a className="calendar-connect" href="/api/calendar/connect">Connect Google Calendar</a> : null}
                  {calendarError ? <p className="calendar-error" role="status">{calendarError}</p> : null}
                </div> : null}
                <button type="button" className="profile-menu-item" onClick={logOut}>
                  <LogOut size={17} strokeWidth={1.8} aria-hidden="true" />
                  <span>Log out</span>
                </button>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          </div>
        </div>
      </header>

      <nav className={`feed-tabs ${customFeeds.length > 7 ? "feed-tabs--scrollable" : ""} ${draggingNote ? "feed-tabs--dragging-note" : ""} ${movingTab ? "feed-tabs--moving-tab" : ""}`} aria-label="Feeds">
        {allFeeds.map((feed) => editingFeedId === feed.id ? <div key={feed.id}>{tabNameInput("feed-tab feed-tab--input", feed.id)}{feedError ? <span className="feed-inline-error" role="alert">{feedError}</span> : null}</div> : (
          <NoteDropTarget key={feed.id} id={feed.id} kind="feed" className="feed-drop-target">
          <motion.button
            type="button"
            key={feed.id}
            title={feed.name}
            className={`feed-tab ${activeFeed === feed.id ? "is-active" : ""} ${!reduceMotion ? "feed-tab--draggable" : ""}`}
            aria-current={activeFeed === feed.id ? "page" : undefined}
            style={horizontalTabs ? { x: feedOffset(feed.id) } : { y: feedOffset(feed.id) }}
            onContextMenu={(event) => openFeedMenu(event, feed.id)}
            onPointerDown={(event) => startTabDrag(event, feed.id)}
            onPointerMove={moveTabDrag}
            onPointerUp={(event) => endTabDrag(event)}
            onPointerCancel={(event) => endTabDrag(event, true)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") suppressTabClickRef.current = null;
              if ((event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) && feed.id !== "all" && feed.id !== "ideas") {
                event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect();
                setFeedContextMenu({ id: feed.id, x: Math.min(rect.right, window.innerWidth - 186), y: Math.min(rect.top, window.innerHeight - 110) });
              }
            }}
            onClick={() => {
              if (feed.id === suppressTabClickRef.current) { suppressTabClickRef.current = null; return; }
              play("select", { theme: "mech", emphasis: "subtle", volume: 0.4 });
              selectFeed(feed.id);
            }}
          >{feed.name}</motion.button>
          </NoteDropTarget>
        ))}
        {createFeedOpen && !feedMenuOpen ? tabNameInput("feed-tab feed-tab--input") : null}
        {feedError && !feedMenuOpen && !editingFeedId ? <span className="feed-inline-error" role="alert">{feedError}</span> : null}
        {!createFeedOpen ? <motion.button type="button" className={`feed-add-button ${!reduceMotion ? "feed-tab--draggable" : ""}`} aria-label="Create tab" style={horizontalTabs ? { x: feedOffset("__add__") } : { y: feedOffset("__add__") }} onPointerDown={(event) => startTabDrag(event, "__add__")} onPointerMove={moveTabDrag} onPointerUp={(event) => endTabDrag(event)} onPointerCancel={(event) => endTabDrag(event, true)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") suppressTabClickRef.current = null; }} onClick={() => { if (suppressTabClickRef.current === "__add__") { suppressTabClickRef.current = null; return; } beginCreateFeed(); }}><span aria-hidden="true">+</span></motion.button> : null}
      </nav>
      <aside className="top-three" aria-label="Top 3 important notes"><NoteDropTarget id="desktop" kind="top-three" className="top-three__drop-target">{topThreeContent()}</NoteDropTarget></aside>
      <div className="notes-stage">
        <motion.section
          ref={scrollRef}
          layoutScroll
          className="notes-scroll"
          aria-label={activeFeed === "all" ? "All notes" : activeFeedName}
          aria-busy={loading}
          onScroll={() => {
            cancelLongPress();
            setContextMenu(null);
            const scroller = scrollRef.current;
            if (scroller) setShowScrollToBottom(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 100);
          }}
        >
          <motion.div
            key={activeFeed}
            className="notes-list"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
          >
              {loading ? (
                <motion.div key="loading" layout="position" className="notes-state" role="status">
                  <span className="notes-state__pulse" aria-hidden="true" />
                  Loading notes
                </motion.div>
              ) : searching && timelineGroups.length === 0 ? (
                <motion.div key="no-results" className="notes-state notes-state--empty" role="status"><p>No notes found</p><span>Try a different keyword or date.</span></motion.div>
              ) : (
                <>
                {timelineGroups.map((group) => (
                  <section
                    key={group.key}
                    id={`period-${group.key}`}
                    data-period-key={group.key}
                    className={`notes-week ${uncompletedOnly && !group.notes.some((note) => !note.checked) ? "notes-week--filtered" : ""}`}
                    aria-hidden={uncompletedOnly && !group.notes.some((note) => !note.checked) || undefined}
                    inert={uncompletedOnly && !group.notes.some((note) => !note.checked) || undefined}
                    aria-labelledby={`period-label-${group.key}`}
                  >
                    <motion.div className="notes-week__heading-wrap" initial={false} animate={{ height: uncompletedOnly && !group.notes.some((note) => !note.checked) ? 0 : "auto", opacity: uncompletedOnly && !group.notes.some((note) => !note.checked) ? 0 : 1 }} transition={{ duration: reduceMotion ? 0 : 0.3, ease: [0.32, 0.72, 0, 1] }}>
                    {group.key === "today" ? (
                      <span className="sr-only" id={`period-label-${group.key}`}>{group.label}</span>
                    ) : (
                      <div className="notes-week__heading"><h2 id={`period-label-${group.key}`}>{group.label}</h2></div>
                    )}
                    </motion.div>
                    <div className="notes-week__items">
                      {group.key === "today" ? <TodayEvents events={!uncompletedOnly && !searching && activeFeed === "all" ? calendarEvents : []} /> : null}
                      <AnimatePresence initial={false} mode="popLayout">
                        {group.notes.map((note) => {
                          const text = parseStoredNote(note.note).plainText;
                          const isSaving = isOptimisticNote(note);
                          const isEditing = editingNoteId === note.id;
                          const isSavingEdit = savingNoteIds.has(note.id);
                          const isChecked = note.checked;
                          const isChecking = checkingNoteIds.has(note.id);
                          return (
                            <motion.div key={noteRenderKeysRef.current.get(note.id) ?? note.id} className="note-row-slot" initial={false} animate={{ height: uncompletedOnly && isChecked ? 0 : "auto" }} transition={{ duration: reduceMotion ? 0 : 0.3, ease: [0.32, 0.72, 0, 1] }} aria-hidden={uncompletedOnly && isChecked || undefined} inert={uncompletedOnly && isChecked || undefined}>
                            <NoteDropRow
                              noteId={note.id}
                              groupKey={group.key}
                              data-note-id={note.id}
                              initial={false}
                              animate={uncompletedOnly && isChecked ? { opacity: 0, y: reduceMotion ? 0 : 12 } : { opacity: 1, y: 0 }}
                              exit={{ opacity: 0 }}
                              transition={{ duration: reduceMotion ? 0 : 0.3, ease: [0.32, 0.72, 0, 1] }}
                              className={`note-row ${isEditing ? "is-editing" : ""} ${contextMenu?.noteId === note.id ? "has-open-menu" : ""}`}
                              tabIndex={isSaving || isEditing ? -1 : 0}
                              aria-label={isSaving || isSavingEdit ? "Saving note" : undefined}
                              aria-busy={isSaving || isSavingEdit}
                              onClickCapture={(event) => {
                                if (suppressLongPressClickRef.current === note.id) {
                                  suppressLongPressClickRef.current = null;
                                  event.preventDefault();
                                  event.stopPropagation();
                                  return;
                                }
                                if (event.button !== 0 || isSaving || isSavingEdit || isEditing) return;
                                if (event.target instanceof Element && event.target.closest(".note-drag-handle")) return;
                                if (event.target instanceof Element && event.target.closest("a")) return;
                                const checkbox = event.currentTarget.querySelector<HTMLButtonElement>(".note-check");
                                if (checkbox) {
                                  if (checkbox.contains(event.target as Node)) return;
                                  const bounds = checkbox.getBoundingClientRect();
                                  if (event.detail > 0 &&
                                      event.clientX >= bounds.left - 8 && event.clientX <= bounds.right + 8 &&
                                      event.clientY >= bounds.top - 8 && event.clientY <= bounds.bottom + 8) {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    return;
                                  }
                                }
                                event.preventDefault();
                                event.stopPropagation();
                                beginEditingNote(note);
                              }}
                              onContextMenu={isSaving || isEditing ? undefined : (event) => openNoteMenu(event, note.id)}
                              onKeyDown={isSaving || isEditing ? undefined : (event) => openNoteMenuFromKeyboard(event, note.id)}
                              onPointerDown={isSaving || isEditing ? undefined : (event) => startLongPress(event, note.id)}
                              onPointerMove={moveLongPress}
                              onPointerUp={(event) => cancelLongPress(event.pointerId)}
                              onPointerCancel={(event) => cancelLongPress(event.pointerId)}
                              onPointerLeave={(event) => cancelLongPress(event.pointerId)}
                            >
                              <button
                                type="button"
                                className={`note-check ${isChecked ? "is-checked" : ""}`}
                                aria-label={isChecked ? "Uncheck note" : "Check note"}
                                aria-pressed={isChecked}
                                disabled={isSaving || isChecking}
                                onClick={() => void toggleNoteChecked(note)}
                                onContextMenu={(event) => event.stopPropagation()}
                                onPointerDown={(event) => {
                                  event.stopPropagation();
                                  cancelLongPress();
                                }}
                              >
                                <span className="note-check__circle" aria-hidden="true">
                                  <AnimatePresence initial={false}>
                                    {isChecked ? (
                                      <motion.span
                                        key="check"
                                        className="note-check__icon"
                                        initial={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
                                        animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
                                        exit={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
                                        transition={{ type: "spring", duration: 0.3, bounce: 0 }}
                                      >
                                        <Check size={16} strokeWidth={2.4} />
                                      </motion.span>
                                    ) : null}
                                  </AnimatePresence>
                                </span>
                              </button>
                              {isEditing ? (
                                <textarea
                                  autoFocus
                                  className="note-row__editor"
                                  value={editingNoteText}
                                  maxLength={5000}
                                  aria-label="Edit note"
                                  rows={1}
                                  onChange={(event) => setEditingNoteText(event.target.value)}
                                  onInput={(event) => resizeNoteEditor(event.currentTarget)}
                                  onFocus={(event) => {
                                    resizeNoteEditor(event.currentTarget);
                                    const end = event.currentTarget.value.length;
                                    event.currentTarget.setSelectionRange(end, end);
                                  }}
                                  onBlur={(event) => void finishEditingNote(note, event.currentTarget.value)}
                                  onContextMenu={(event) => event.stopPropagation()}
                                  onPointerDown={(event) => {
                                    event.stopPropagation();
                                    cancelLongPress();
                                  }}
                                />
                              ) : (
                                <div className="note-row__text">
                                  <NoteLinkText text={text} disabled={isSaving || isSavingEdit} searchTerms={searching ? highlightTerms : []} onEdit={() => beginEditingNote(note)} />
                                  {searching ? <span className="note-search-feed">{allFeeds.find((feed) => feed.id === (note.feed ?? "all"))?.name ?? "All"}</span> : null}
                                </div>
                              )}
                              <NoteDragHandle noteId={note.id} source="feed" groupKey={group.key} disabled={isSaving || isSavingEdit || isEditing || reorderSaving} />
                              <span className="sr-only">Right-click or press and hold for note actions.</span>
                            </NoteDropRow>
                            </motion.div>
                          );
                        })}
                      </AnimatePresence>
                    </div>
                  </section>
                ))}
                {noUncompletedNotes ? <motion.div key="no-uncompleted" className="notes-state notes-state--empty" role="status"><p>No uncompleted tasks</p><span>Show all notes to see completed tasks.</span></motion.div> : null}
                </>
              )}
          </motion.div>
        </motion.section>
        <AnimatePresence initial={false}>
          {showScrollToBottom ? (
            <motion.button
              key="scroll-bottom"
              type="button"
              className="notes-scroll-bottom"
              aria-label="Scroll to newest notes"
              initial={{ opacity: 0, transform: reduceMotion ? "none" : "scale(0.96)" }}
              animate={{ opacity: 1, transform: "scale(1)" }}
              exit={{ opacity: 0, transform: reduceMotion ? "none" : "scale(0.96)" }}
              transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
              onClick={() => scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: reduceMotion ? "auto" : "smooth" })}
            >
              <ArrowDown size={16} aria-hidden="true" />
            </motion.button>
          ) : null}
        </AnimatePresence>
      </div>

      <AnimatePresence initial={false}>
        {contextMenu ? (
          <motion.div
            ref={contextMenuRef}
            role="menu"
            aria-label="Note actions"
            className="note-context-menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            initial={{ opacity: 0, y: -4, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -3, scale: 0.98 }}
            transition={{ type: "spring", duration: 0.22, bounce: 0 }}
            onContextMenu={(event) => event.preventDefault()}
          >
            <button type="button" role="menuitem" className="note-context-menu__move" disabled={topThreeSaving || Boolean(topThreeError)} onClick={() => void updateTopThree(contextMenu.noteId, topThreeIds.includes(contextMenu.noteId))}>
              <Star size={16} strokeWidth={1.8} aria-hidden="true" /> {topThreeIds.includes(contextMenu.noteId) ? "Remove from Top 3" : "Add to Top 3"}
            </button>
            {allFeeds.filter((feed) => feed.id !== (notes.find((item) => item.id === contextMenu.noteId)?.feed ?? "all")).map((feed) => (
              <button key={feed.id} type="button" role="menuitem" className="note-context-menu__move" onClick={() => {
                const note = notes.find((item) => item.id === contextMenu.noteId);
                if (note) void moveNote(note, feed.id);
              }}><ArrowRightLeft size={16} strokeWidth={1.8} aria-hidden="true" /> <span>Move to {feed.name}</span></button>
            ))}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const note = notes.find((item) => item.id === contextMenu.noteId);
                if (note) beginDelete(note);
              }}
            >
              <Trash2 size={16} strokeWidth={1.8} aria-hidden="true" />
              Delete note
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {feedContextMenu ? <div ref={feedContextMenuRef} role="menu" aria-label="Tab actions" className="note-context-menu" style={{ left: feedContextMenu.x, top: feedContextMenu.y }} onContextMenu={(event) => event.preventDefault()}>
        <button type="button" role="menuitem" className="note-context-menu__move" onClick={() => { const feed = customFeeds.find((item) => item.id === feedContextMenu.id); if (!feed) return; cancelFeedRef.current = false; setNewFeedName(feed.name); setFeedError(null); setEditingFeedId(feed.id); setFeedContextMenu(null); }}><Pencil size={16} aria-hidden="true" /> Rename tab</button>
        <button type="button" role="menuitem" onClick={() => { setFeedToDelete(customFeeds.find((item) => item.id === feedContextMenu.id) ?? null); setFeedContextMenu(null); }}><Trash2 size={16} aria-hidden="true" /> Delete tab</button>
      </div> : null}
      <AlertDialog.Root open={Boolean(feedToDelete)} onOpenChange={(open) => { if (!open && !deletingFeed) setFeedToDelete(null); }}>
        <AlertDialog.Portal><AlertDialog.Overlay className="feed-dialog-overlay" /><AlertDialog.Content className="feed-dialog">
          <AlertDialog.Title className="feed-dialog__title">Delete {feedToDelete?.name}?</AlertDialog.Title>
          <AlertDialog.Description className="feed-dialog__description">Notes in this tab will move to All.</AlertDialog.Description>
          <div className="feed-dialog__actions"><AlertDialog.Cancel asChild><button type="button" disabled={deletingFeed}>Cancel</button></AlertDialog.Cancel><button type="button" className="feed-dialog__delete" disabled={deletingFeed} onClick={() => void deleteFeed()}>{deletingFeed ? "Deleting…" : "Delete tab"}</button></div>
        </AlertDialog.Content></AlertDialog.Portal>
      </AlertDialog.Root>

      <Toaster
        position="bottom-right"
        offset={{ bottom: 108 }}
        mobileOffset={{ right: 16, bottom: 104 }}
        visibleToasts={1}
        toastOptions={{
          duration: DELETE_TOAST_DURATION,
          unstyled: true,
          classNames: {
            toast: "note-delete-toast",
            actionButton: "note-delete-toast__action"
          }
        }}
        style={{ "--width": "244px" } as CSSProperties}
      />

      <footer ref={composerAreaRef} className="notes-composer-area">
        <form className="notes-composer" onSubmit={createNote}>
          <NoteComposerInput
            inputRef={textareaRef}
            value={draft}
            onChange={setDraft}
            onKeyDown={handleComposerKeyDown}
          />
          <span className="notes-send-slot">
            <AnimatePresence initial={false}>
              {draft.trim() ? (
                <motion.button
                  key="send"
                  type="submit"
                  className="notes-send"
                  aria-label="Add note"
                  initial={{ opacity: 0, transform: reduceMotion ? "none" : "scale(0.95)" }}
                  animate={{ opacity: 1, transform: "scale(1)" }}
                  exit={{ opacity: 0, transform: reduceMotion ? "none" : "scale(0.95)" }}
                  transition={{ duration: 0.15, ease: [0.23, 1, 0.32, 1] }}
                >
                  <UpArrowIcon size={24} />
                </motion.button>
              ) : null}
            </AnimatePresence>
          </span>
        </form>
        {error ? (
          <div className="notes-composer__meta">
            <span className="is-visible" role="status">
              {error}
            </span>
          </div>
        ) : null}
      </footer>
    </main>
    <DragOverlay dropAnimation={null}>{draggingNote ? <div className="note-drag-preview" aria-hidden="true"><span className={`note-drag-preview__check${draggedNote?.checked ? " is-checked" : ""}`}>{draggedNote?.checked ? <Check size={11} strokeWidth={2.4} /> : null}</span><span className="note-drag-preview__text">{dragPreviewText}</span></div> : null}</DragOverlay>
    </DndContext>
  );
}
