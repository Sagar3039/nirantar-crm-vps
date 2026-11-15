import { useState, useEffect } from "react";
import {
  Share2,
  Plus,
  CheckCircle2,
  Clock,
  Trash2,
  X,
  Facebook,
  Instagram,
  Linkedin,
  Twitter,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { collection, query, where, getDocs, addDoc,
  updateDoc, deleteDoc, doc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, StatusPill, Toolbar, Segmented } from "@/components/app/kit";

// Posting to a network needs an approved developer app and an OAuth login per network, which this CRM does not have yet.
// So nothing here is "connected": the planner is a content calendar. The team posts by hand and marks the post as posted.
const CONNECTED_CHANNELS = [
  { id: "facebook", name: "Facebook Page", icon: Facebook, color: "text-blue-400", connected: false },
  { id: "instagram", name: "Instagram Business", icon: Instagram, color: "text-ink-2", connected: false },
  { id: "linkedin", name: "LinkedIn Company", icon: Linkedin, color: "text-sky-300", connected: false },
  { id: "twitter", name: "X (Twitter)", icon: Twitter, color: "text-ink", connected: false },
];

export default function SocialPlannerView({ accountId }) {
  const [posts, setPosts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState("list"); // "list" | "calendar"
  const [showModal, setShowModal] = useState(false);
  // First day of the month shown in the calendar view.
  const [calMonth, setCalMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  // Form State
  const [postName, setPostName] = useState("");
  const [postCaption, setPostCaption] = useState("");
  const [scheduledDate, setScheduledDate] = useState("");
  const [selectedChannels, setSelectedChannels] = useState(["facebook", "instagram"]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    fetchPosts();
  }, [accountId]);

  const fetchPosts = async () => {
    setLoading(true);
    try {
      const q = query(
        collection(db, "Campaign"),
        where("sub_account_id", "==", accountId)
      );
      const snap = await getDocs(q);
      const items = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((c) => c.type === "social");
      setPosts(items);
    } catch (err) {
      console.error("Failed to load social posts:", err);
      toast.error("Failed to load social posts");
    } finally {
      setLoading(false);
    }
  };

  const handleCreatePost = async (e) => {
    e.preventDefault();
    if (!postName.trim()) {
      toast.error("Please enter a post name");
      return;
    }
    setSubmitting(true);
    try {
      await addDoc(collection(db, "Campaign"), {
        sub_account_id: accountId,
        name: postName.trim(),
        caption: postCaption.trim(),
        type: "social",
        channels: selectedChannels,
        scheduled_at: scheduledDate ? new Date(scheduledDate).toISOString() : new Date().toISOString(),
        status: scheduledDate ? "planned" : "draft", // never "scheduled": that status is what the email scheduler sends
        sent_count: 0,
        click_count: 0,
        created_at: new Date().toISOString(),
      });
      toast.success("Post added to the calendar");
      setPostName("");
      setPostCaption("");
      setScheduledDate("");
      setShowModal(false);
      fetchPosts();
    } catch (err) {
      console.error("Error creating social post:", err);
      toast.error("Could not create post");
    } finally {
      setSubmitting(false);
    }
  };

  const handleMarkPosted = async (post) => {
    try {
      await updateDoc(doc(db, "Campaign", post.id), { status: "posted", posted_at: new Date().toISOString() });
      setPosts((prev) => prev.map((p) => (p.id === post.id ? { ...p, status: "posted" } : p)));
      toast.success("Marked as posted");
    } catch (err) {
      console.error(err);
      toast.error("Could not update the post");
    }
  };

  const handleDeletePost = async (id) => {
    try {
      await deleteDoc(doc(db, "Campaign", id));
      toast.success("Post removed");
      setPosts((prev) => prev.filter((p) => p.id !== id));
    } catch (err) {
      console.error(err);
      toast.error("Could not delete post");
    }
  };

  const toggleChannel = (channelId) => {
    setSelectedChannels((prev) =>
      prev.includes(channelId)
        ? prev.filter((c) => c !== channelId)
        : [...prev, channelId]
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <Toolbar>
        <Segmented
          items={[
            { key: "list", label: "List" },
            { key: "calendar", label: "Calendar" },
          ]}
          value={viewMode}
          onChange={setViewMode}
        />
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Channels">
          {CONNECTED_CHANNELS.map((ch) => {
            const Icon = ch.icon;
            return (
              <span
                key={ch.id}
                title={ch.connected ? "Connected" : `${ch.name}: not connected - posts are planned here and published by hand`}
                className="inline-flex h-7 items-center gap-1.5 rounded-full border border-line bg-surface-1 px-2.5 text-[12px] text-ink-3"
              >
                <Icon aria-hidden="true" className="w-3.5 h-3.5 text-ink-4" />
                {ch.name}
                {ch.connected ? <CheckCircle2 aria-hidden="true" className="w-3 h-3 text-emerald-400" /> : <span className="text-ink-4">Not connected</span>}
              </span>
            );
          })}
        </div>
        <div className="ml-auto">
          <Button onClick={() => setShowModal(true)} size="sm">
            <Plus aria-hidden="true" /> Create Post
          </Button>
        </div>
      </Toolbar>
      <p className="-mt-3 text-[12.5px] text-ink-3">
        Plan posts here; connect accounts to auto-publish. Auto-publishing needs an approved Meta / LinkedIn / X developer app with
        an account login per network, which is not set up for this workspace, so no channel is connected: publish each post yourself,
        then mark it as posted.
      </p>

      {/* Main Content Area */}
      {loading ? (
        <div className="py-16 text-center text-[13px] text-ink-3">Loading social planner…</div>
      ) : posts.length === 0 ? (
        <section className="panel">
          <EmptyState
            icon={Share2}
            title="No posts planned"
            body="Plan a post with its caption, channels and date so your team knows what goes out when."
            action={
              <Button onClick={() => setShowModal(true)} size="sm" variant="outline">
                <Plus aria-hidden="true" /> Create Post
              </Button>
            }
          />
        </section>
      ) : viewMode === "list" ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {posts.map((post) => (
            <div
              key={post.id}
              className="panel flex flex-col justify-between p-4"
            >
              <div>
                <div className="flex items-start justify-between gap-2 mb-2">
                  <h4 className="font-semibold text-sm text-ink line-clamp-1">{post.name}</h4>
                  <StatusPill className="capitalize" tone={(post.status === "scheduled" || post.status === "planned") ? "blue" : post.status === "posted" ? "green" : "neutral"}>{post.status || "draft"}</StatusPill>
                </div>
                {post.caption && (
                  <p className="mb-3 line-clamp-3 text-[13px] text-ink-2">
                    {post.caption}
                  </p>
                )}
                {post.scheduled_at && (
                  <div className="flex items-center gap-1.5 text-xs text-ink-3 mb-3">
                    <Clock aria-hidden="true" className="w-3.5 h-3.5" />
                    <span>{new Date(post.scheduled_at).toLocaleDateString()} at {new Date(post.scheduled_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-line flex items-center justify-between">
                <div className="flex items-center gap-1">
                  {(post.channels || ["facebook"]).map((c) => (
                    <span
                      key={c}
                      className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] capitalize text-ink-3"
                    >
                      {c}
                    </span>
                  ))}
                </div>
                <div className="flex items-center gap-1">
                  {post.caption && (
                    <button type="button" onClick={() => { navigator.clipboard.writeText(post.caption).then(() => toast.success("Caption copied"), () => toast.error("Could not copy")); }} className="rounded-md px-1.5 py-1 text-[12px] text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink">Copy Caption</button>
                  )}
                  {post.status !== "posted" && (
                    <button type="button" onClick={() => handleMarkPosted(post)} className="rounded-md px-1.5 py-1 text-[12px] text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink">Mark Posted</button>
                  )}
                <button
                  type="button"
                  onClick={() => handleDeletePost(post.id)}
                  className="rounded-md p-1 text-ink-3 transition-colors hover:bg-red-500/10 hover:text-red-300"
                  aria-label="Delete post"
                >
                  <Trash2 aria-hidden="true" className="w-4 h-4" />
                </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        /* Month calendar: whole weeks of the selected month, each post on its real date. */
        (() => {
          const year = calMonth.getFullYear();
          const month = calMonth.getMonth();
          const lead = new Date(year, month, 1).getDay();
          const daysInMonth = new Date(year, month + 1, 0).getDate();
          const total = Math.ceil((lead + daysInMonth) / 7) * 7;
          const cells = Array.from({ length: total }, (_, i) => new Date(year, month, 1 - lead + i));
          const keyOf = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
          const byDay = new Map();
          for (const p of posts) {
            const d = new Date(p.scheduled_at || p.created_at);
            if (Number.isNaN(d.getTime())) continue;
            const k = keyOf(d);
            if (!byDay.has(k)) byDay.set(k, []);
            byDay.get(k).push(p);
          }
          for (const list of byDay.values()) list.sort((a, b) => new Date(a.scheduled_at || a.created_at) - new Date(b.scheduled_at || b.created_at));
          const todayKey = keyOf(new Date());
          const lastRowStart = total - 7;
          return (
            <div className="panel overflow-hidden">
              <div className="flex items-center gap-2 border-b border-line px-3 py-2">
                <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Previous month" onClick={() => setCalMonth(new Date(year, month - 1, 1))}>
                  <ChevronLeft aria-hidden="true" />
                </Button>
                <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Next month" onClick={() => setCalMonth(new Date(year, month + 1, 1))}>
                  <ChevronRight aria-hidden="true" />
                </Button>
                <h3 className="text-[14px] font-semibold text-ink" aria-live="polite">
                  {calMonth.toLocaleDateString("en-US", { month: "long", year: "numeric" })}
                </h3>
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-auto h-7"
                  onClick={() => {
                    const now = new Date();
                    setCalMonth(new Date(now.getFullYear(), now.getMonth(), 1));
                  }}
                >
                  Today
                </Button>
              </div>
              <div className="overflow-x-auto">
                <div className="min-w-[640px]">
                  <div className="grid grid-cols-7 border-b border-line py-2 text-[12px] font-medium text-ink-3">
                    {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                      <span key={d} className="px-2.5">{d}</span>
                    ))}
                  </div>
                  <div className="grid grid-cols-7">
                    {cells.map((date, idx) => {
                      const inMonth = date.getMonth() === month;
                      const dayPosts = byDay.get(keyOf(date)) || [];
                      const isToday = keyOf(date) === todayKey;
                      return (
                        <div
                          key={keyOf(date)}
                          className={`flex min-h-[96px] min-w-0 flex-col gap-1 p-1.5 ${(idx + 1) % 7 !== 0 ? "border-r border-line" : ""} ${idx < lastRowStart ? "border-b border-line" : ""} ${inMonth ? "" : "bg-canvas/50"}`}
                        >
                          <span
                            className={`grid h-6 min-w-6 place-self-start place-items-center rounded-full px-1 text-[12px] tabular-nums ${isToday ? "bg-primary font-semibold text-white" : inMonth ? "text-ink-3" : "text-ink-4/70"}`}
                          >
                            {date.getDate()}
                          </span>
                          {dayPosts.slice(0, 3).map((p) => (
                            <div
                              key={p.id}
                              title={p.name}
                              className={`truncate rounded-md border border-line-2 bg-surface-3 px-1.5 py-[3px] text-[11.5px] text-ink-2 ${inMonth ? "" : "opacity-60"}`}
                            >
                              {p.name}
                            </div>
                          ))}
                          {dayPosts.length > 3 && (
                            <span className="px-1.5 text-[11px] text-ink-3">{dayPosts.length - 3} more</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          );
        })()
      )}

      {/* Create Modal */}
      {showModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-surface-1 w-full max-w-lg rounded-xl p-6 border border-line animate-in fade-in zoom-in-95">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-[15px] font-semibold text-ink">Schedule Social Post</h3>
              <button aria-label="Close"
                onClick={() => setShowModal(false)}
                className="text-ink-3 hover:text-ink p-1 rounded-lg"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreatePost} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-ink mb-1">Post Title / Campaign</label>
                <input
                  type="text"
                  required
                  value={postName}
                  onChange={(e) => setPostName(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                  placeholder="e.g. Autumn Product Drop Announcement"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-ink mb-1">Channels to post on</label>
                <div className="flex items-center gap-2 flex-wrap">
                  {CONNECTED_CHANNELS.map((ch) => {
                    const isSelected = selectedChannels.includes(ch.id);
                    return (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => toggleChannel(ch.id)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors ${
                          isSelected
                            ? "bg-primary text-primary-foreground border-primary"
                            : "bg-surface-3 border-line text-ink-3 hover:text-ink"
                        }`}
                      >
                        {ch.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-ink mb-1">Post Content & Hashtags</label>
                <textarea
                  rows={4}
                  value={postCaption}
                  onChange={(e) => setPostCaption(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                  placeholder="Write your social post content, call-to-actions, and #hashtags…"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-ink mb-1">Schedule Date & Time</label>
                <input
                  type="datetime-local"
                  value={scheduledDate}
                  onChange={(e) => setScheduledDate(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-line">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowModal(false)}
                  className="rounded-xl"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={submitting}
                  size="sm"
                  className="rounded-xl"
                >
                  {submitting ? "Saving…" : "Schedule Post"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
