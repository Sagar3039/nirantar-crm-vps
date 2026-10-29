import { useState, useEffect } from "react";
import {
  Share2,
  Plus,
  Calendar,
  List,
  CheckCircle2,
  Clock,
  Trash2,
  X,
  Facebook,
  Instagram,
  Linkedin,
  Twitter,
} from "lucide-react";
import { collection, query, where, getDocs, addDoc,
  updateDoc, deleteDoc, doc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

// Posting to a network needs an approved developer app and an OAuth login per network, which this CRM does not have yet.
// So nothing here is "connected": the planner is a content calendar. The team posts by hand and marks the post as posted.
const CONNECTED_CHANNELS = [
  { id: "facebook", name: "Facebook Page", icon: Facebook, color: "text-blue-600", connected: false },
  { id: "instagram", name: "Instagram Business", icon: Instagram, color: "text-pink-600", connected: false },
  { id: "linkedin", name: "LinkedIn Company", icon: Linkedin, color: "text-sky-700", connected: false },
  { id: "twitter", name: "X (Twitter)", icon: Twitter, color: "text-foreground", connected: false },
];

export default function SocialPlannerView({ accountId }) {
  const [posts, setPosts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState("list"); // "list" | "calendar"
  const [showModal, setShowModal] = useState(false);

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
    <div className="space-y-6">
      {/* Connected Accounts Ribbon */}
      <div className="bg-card border border-border rounded-2xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <Share2 className="w-4 h-4 text-primary" /> Content calendar
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Plan posts per channel and keep your caption and date in one place. Automatic publishing is not connected - post manually, then tap “Mark as posted”.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {CONNECTED_CHANNELS.map((ch) => {
            const Icon = ch.icon;
            return (
              <div
                key={ch.id}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-medium ${
                  ch.connected
                    ? "bg-muted/70 border-border text-foreground"
                    : "bg-muted/20 border-dashed border-border text-muted-foreground"
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${ch.color}`} />
                <span>{ch.name}</span>
                {ch.connected ? (
                  <CheckCircle2 className="w-3 h-3 text-emerald-500 ml-1" />
                ) : (
                  <span className="text-[10px] text-muted-foreground ml-1">(plan only)</span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Action Header & View Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-muted rounded-xl border border-border w-fit">
          <button
            type="button"
            onClick={() => setViewMode("list")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              viewMode === "list"
                ? "bg-card text-foreground shadow-xs font-semibold"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <List className="w-3.5 h-3.5" />
            <span>List View</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode("calendar")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              viewMode === "calendar"
                ? "bg-card text-foreground shadow-xs font-semibold"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Calendar className="w-3.5 h-3.5" />
            <span>Calendar View</span>
          </button>
        </div>

        <Button
          onClick={() => setShowModal(true)}
          size="sm"
          className="rounded-xl text-xs font-medium gap-1.5 self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" /> Create Post
        </Button>
      </div>

      {/* Main Content Area */}
      {loading ? (
        <div className="py-16 text-center text-muted-foreground text-sm">
          Loading social planner...
        </div>
      ) : posts.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground bg-card border border-border rounded-2xl p-6">
          <Share2 className="w-12 h-12 mx-auto opacity-20 mb-3" />
          <h4 className="text-sm font-semibold text-foreground">No social posts scheduled</h4>
          <p className="text-xs text-muted-foreground mt-1 max-w-sm mx-auto">
            Schedule announcements, educational content, or promotion campaigns across Facebook, Instagram, and LinkedIn.
          </p>
          <Button
            onClick={() => setShowModal(true)}
            size="sm"
            variant="outline"
            className="mt-4 rounded-xl text-xs gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" /> Plan Your First Post
          </Button>
        </div>
      ) : viewMode === "list" ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {posts.map((post) => (
            <div
              key={post.id}
              className="bg-card border border-border rounded-2xl p-5 hover:shadow-xs transition-shadow flex flex-col justify-between"
            >
              <div>
                <div className="flex items-start justify-between gap-2 mb-2">
                  <h4 className="font-semibold text-sm text-foreground line-clamp-1">{post.name}</h4>
                  <span
                    className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                      (post.status === "scheduled" || post.status === "planned")
                        ? "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300"
                        : post.status === "posted"
                        ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
                        : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {post.status || "draft"}
                  </span>
                </div>
                {post.caption && (
                  <p className="text-xs text-muted-foreground line-clamp-3 mb-4 bg-muted/40 p-2.5 rounded-xl border border-border/50">
                    {post.caption}
                  </p>
                )}
                {post.scheduled_at && (
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-3">
                    <Clock className="w-3.5 h-3.5" />
                    <span>{new Date(post.scheduled_at).toLocaleDateString()} at {new Date(post.scheduled_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-border flex items-center justify-between">
                <div className="flex items-center gap-1">
                  {(post.channels || ["facebook"]).map((c) => (
                    <span
                      key={c}
                      className="text-[10px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded bg-muted text-muted-foreground"
                    >
                      {c.slice(0, 2)}
                    </span>
                  ))}
                </div>
                <div className="flex items-center gap-1">
                  {post.caption && (
                    <button type="button" onClick={() => { navigator.clipboard.writeText(post.caption).then(() => toast.success("Caption copied"), () => toast.error("Could not copy")); }} className="text-[11px] text-muted-foreground hover:text-primary px-1.5 py-0.5 rounded-lg">Copy caption</button>
                  )}
                  {post.status !== "posted" && (
                    <button type="button" onClick={() => handleMarkPosted(post)} className="text-[11px] text-emerald-700 hover:underline px-1.5 py-0.5 rounded-lg">Mark as posted</button>
                  )}
                <button
                  type="button"
                  onClick={() => handleDeletePost(post.id)}
                  className="text-muted-foreground hover:text-destructive p-1 rounded-lg transition-colors"
                  aria-label="Delete post"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        /* Calendar Grid Simulation */
        <div className="bg-card border border-border rounded-2xl p-5">
          <div className="grid grid-cols-7 gap-2 text-center text-xs font-semibold text-muted-foreground mb-3 pb-2 border-b border-border">
            <span>Sun</span>
            <span>Mon</span>
            <span>Tue</span>
            <span>Wed</span>
            <span>Thu</span>
            <span>Fri</span>
            <span>Sat</span>
          </div>
          <div className="grid grid-cols-7 gap-2 min-h-[300px]">
            {Array.from({ length: 28 }).map((_, idx) => {
              const day = idx + 1;
              const hasPost = posts.find((p) => {
                const date = new Date(p.scheduled_at || p.created_at);
                return date.getDate() === day;
              });
              return (
                <div
                  key={idx}
                  className="p-2 border border-border/60 rounded-xl min-h-[75px] bg-muted/20 flex flex-col justify-between"
                >
                  <span className="text-[11px] font-medium text-muted-foreground">{day}</span>
                  {hasPost && (
                    <div className="bg-primary/10 text-primary text-[10px] font-medium p-1 rounded border border-primary/20 truncate">
                      {hasPost.name}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Create Modal */}
      {showModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-card w-full max-w-lg rounded-2xl p-6 shadow-xl border border-border animate-in fade-in zoom-in-95">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-base font-semibold text-foreground">Schedule Social Post</h3>
              <button
                onClick={() => setShowModal(false)}
                className="text-muted-foreground hover:text-foreground p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreatePost} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Post Title / Campaign</label>
                <input
                  type="text"
                  required
                  value={postName}
                  onChange={(e) => setPostName(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                  placeholder="e.g. Autumn Product Drop Announcement"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Channels to post on</label>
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
                            : "bg-muted border-border text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {ch.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Post Content & Hashtags</label>
                <textarea
                  rows={4}
                  value={postCaption}
                  onChange={(e) => setPostCaption(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                  placeholder="Write your social post content, call-to-actions, and #hashtags..."
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Schedule Date & Time</label>
                <input
                  type="datetime-local"
                  value={scheduledDate}
                  onChange={(e) => setScheduledDate(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-border">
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
                  {submitting ? "Saving..." : "Schedule Post"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
